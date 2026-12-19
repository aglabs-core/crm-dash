import { Agent, request } from 'node:https';

export type InterEnvironment = 'sandbox' | 'production';
type Scope = 'boleto-cobranca.read' | 'boleto-cobranca.write' | 'cob.read' | 'cob.write' | 'pix.write';
export type BankConfig = { environment: InterEnvironment; clientId: string; clientSecret: string; cert: string; key: string; account?: string };
type Transport = (url: URL, options: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; data: unknown }>;
type Token = { value: string; expiresAt: number };

const hosts = {
  sandbox: 'cdpj-sandbox.partners.uatinter.co',
  production: 'cdpj.partners.bancointer.com.br',
};

export class InterHttpError extends Error {
  constructor(readonly status: number) { super(`Inter HTTP ${status}`); }
}

export function interObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function interCode(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}

export function interDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export function interMoney(value: unknown): string | null {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '');
  return match ? `${Number(match[1])}.${(match[2] ?? '').padEnd(2, '0')}` : null;
}

function mtls(config: BankConfig): Transport {
  const agent = new Agent({ cert: config.cert, key: config.key, keepAlive: true });
  return (url, options) => new Promise((resolve, reject) => {
    const req = request(url, { agent, method: options.method, headers: options.headers, signal: AbortSignal.timeout(10_000) }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_048_576) res.destroy(new Error('Inter response too large'));
        else chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        const status = res.statusCode ?? 502;
        if (status < 200 || status >= 300) return resolve({ status, data: null });
        try { resolve({ status, data: size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null }); }
        catch { reject(new Error('Invalid Inter response')); }
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

export function createInterRequester(config: BankConfig, send: Transport = mtls(config)) {
  const base = `https://${hosts[config.environment]}`;
  const tokens = new Map<Scope, Promise<Token>>();

  async function token(scope: Scope): Promise<Token> {
    const existing = tokens.get(scope);
    if (existing) {
      const cached = await existing;
      if (cached.expiresAt > Date.now() + 60_000) return cached;
      if (tokens.get(scope) !== existing) return token(scope);
    }
    const grant = new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret,
      grant_type: 'client_credentials', scope });
    const pending = (async () => {
      const res = await send(new URL('/oauth/v2/token', base), { method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: grant.toString() });
      if (res.status !== 200) throw new InterHttpError(res.status);
      const payload = interObject(res.data);
      if (typeof payload.access_token !== 'string' || !/^[\w.~+/-]+=*$/.test(payload.access_token) ||
          typeof payload.expires_in !== 'number' || !Number.isFinite(payload.expires_in) || payload.expires_in <= 0) {
        throw new Error('Invalid Inter token response');
      }
      return { value: payload.access_token, expiresAt: Date.now() + payload.expires_in * 1000 };
    })();
    tokens.set(scope, pending);
    try { return await pending; }
    catch (error) {
      if (tokens.get(scope) === pending) tokens.delete(scope);
      throw error;
    }
  }

  async function api(path: string, scope: Scope, method: 'GET' | 'POST' | 'PUT', body?: object, expectedStatus: number | number[] = 200) {
    const call = (access: Token) => send(new URL(path, base), {
      method,
      headers: { authorization: `Bearer ${access.value}`, accept: 'application/json',
        ...(config.account && { 'x-conta-corrente': config.account }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const access = await token(scope);
    let response = await call(access);
    if (response.status === 401 && method === 'GET') {
      const current = tokens.get(scope);
      if (current && await current === access && tokens.get(scope) === current) tokens.delete(scope);
      response = await call(await token(scope));
    }
    if (![expectedStatus].flat().includes(response.status)) throw new InterHttpError(response.status);
    return response.data;
  }

  return { api, token };
}

export function createInterBank(config: BankConfig, send: Transport = mtls(config)) {
  const { api, token } = createInterRequester(config, send);
  const charges = '/cobranca/v3/cobrancas';
  return {
    prepareIssue: async () => { await token('boleto-cobranca.write'); },
    issue: (body: object) => api(charges, 'boleto-cobranca.write', 'POST', body),
    get: (code: string) => {
      if (!interCode(code)) throw new Error('Invalid charge code');
      return api(charges + '/' + code, 'boleto-cobranca.read', 'GET');
    },
    findByReference: (reference: string, dueDate: string) => {
      const query = new URLSearchParams({ seuNumero: reference, tipoCobranca: 'SIMPLES', filtrarDataPor: 'VENCIMENTO',
        dataInicial: dueDate, dataFinal: dueDate, 'paginacao.itensPorPagina': '10' });
      return api(charges + '?' + query, 'boleto-cobranca.read', 'GET');
    },
  };
}

export function interBankConfig(env: Record<string, string | undefined> = process.env): BankConfig | null {
  const environment = env.INTER_ENVIRONMENT;
  const clientId = env.INTER_CLIENT_ID;
  const clientSecret = env.INTER_CLIENT_SECRET;
  const cert = env.INTER_CERT_PEM?.replace(/\\n/g, '\n');
  const key = env.INTER_KEY_PEM?.replace(/\\n/g, '\n');
  const account = env.INTER_ACCOUNT_NUMBER;
  if ((environment !== 'sandbox' && environment !== 'production') || !clientId || !clientSecret ||
    !cert?.includes('BEGIN CERTIFICATE') || !key?.includes('PRIVATE KEY') || (account && !/^[1-9]\d*$/.test(account))) return null;
  return { environment, clientId, clientSecret, cert, key, account };
}

export type InterBank = ReturnType<typeof createInterBank>;
