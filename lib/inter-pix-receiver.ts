import { timingSafeEqual } from 'node:crypto';
import { readLimitedJson } from './brevo-receiver';
import { interObject } from './inter-bank';
import { interPixRuntime, pixBankConfig, pixTxid, reconcileInterPix } from './inter-pix';

const json = (status: number, body: object) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function denied(request: Request, token: string) {
  if (token.length < 32) return json(503, { error: 'Receiver unavailable' });
  const expected = Buffer.from('Bearer ' + token);
  const actual = Buffer.from(request.headers.get('authorization') ?? '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return json(401, { error: 'Unauthorized' });
}

export async function receiveInterPix(request: Request, token: string, account: string | undefined,
  reconcile: (txid: string) => Promise<string>) {
  const error = denied(request, token);
  if (error) return error;

  let body: Record<string, unknown>;
  try { body = interObject(await readLimitedJson(request)); }
  catch (error) {
    const code = (error as Error).message;
    return json(code === '413' ? 413 : code === '415' ? 415 : 400, { error: 'Invalid notice' });
  }
  if (!Array.isArray(body.pix) || body.pix.length > 10 || (account && account !== body.account && body.pix.length)) {
    return json(400, { error: 'Invalid Pix notice' });
  }
  const ids = new Set<string>();
  for (const receipt of body.pix) {
    const raw = interObject(receipt).txid;
    if (raw === undefined || raw === '' || raw === '***') continue;
    const txid = pixTxid(raw);
    if (!txid) return json(400, { error: 'Invalid Pix identifier' });
    ids.add(txid);
  }
  try {
    const outcomes: Record<string, number> = {};
    const verified = await Promise.all([...ids].map(reconcile));
    for (const outcome of verified) {
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    return json(200, { outcomes });
  } catch {
    return json(503, { error: 'Pix reconciliation unavailable' });
  }
}

let shared: ReturnType<typeof interPixRuntime>;
function runtime() {
  shared ??= interPixRuntime();
  if (!shared) throw new Error('Pix runtime not configured');
  return shared;
}

export function handleInterPixNotice(request: Request) {
  const token = process.env.INTER_PIX_RECONCILE_TOKEN ?? '';
  return receiveInterPix(request, token, pixBankConfig()?.account, async txid => {
    return reconcileInterPix(runtime(), txid);
  });
}

export async function sweepPix(request: Request, token: string, claim: () => Promise<string[]>,
  reconcile: (id: string) => Promise<string>) {
  const error = denied(request, token);
  if (error) return error;
  try {
    const ids = await claim();
    if (ids.length > 8 || ids.some(id => !pixTxid(id))) throw new Error('Invalid batch');
    const results = await Promise.allSettled(ids.map(reconcile));
    const outcomes: Record<string, number> = {};
    let failed = false;
    for (const result of results) {
      const key = result.status === 'fulfilled' ? result.value : 'unavailable';
      outcomes[key] = (outcomes[key] ?? 0) + 1;
      if (!['open', 'settled', 'duplicate'].includes(key)) failed = true;
    }
    return json(failed ? 503 : 200, { checked: ids.length, outcomes });
  } catch {
    return json(503, { error: 'Pix sweep unavailable' });
  }
}

export function handleInterPixSweep(request: Request) {
  return sweepPix(request, process.env.INTER_PIX_RECONCILE_TOKEN ?? '', async () => {
    const { crm, environment } = runtime();
    const { data, error } = await crm.rpc('crm_claim_inter_pix', { p_environment: environment });
    if (error || !Array.isArray(data)) throw new Error('CRM Pix queue unavailable');
    return data.map(row => row.txid);
  }, id => reconcileInterPix(runtime(), id));
}
