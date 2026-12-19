import { createInterRequester, interBankConfig, InterHttpError, interMoney, interObject } from './inter-bank';
import { createInterCrm } from './inter-installments';

export function pixTxid(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9]{26,35}$/.test(value) ? value : null;
}

export function createInterPixBank(config: NonNullable<ReturnType<typeof interBankConfig>>) {
  const { api } = createInterRequester(config);
  const path = (txid: string) => {
    if (!pixTxid(txid)) throw new Error('Invalid Pix identifier');
    return '/pix/v2/cob/' + txid;
  };

  return {
    find: async (txid: string) => {
      try { return await api(path(txid), 'cob.read', 'GET'); }
      catch (error) {
        if (error instanceof InterHttpError && error.status === 404) return null;
        throw error;
      }
    },
    issue: (txid: string, body: object) => api(path(txid), 'cob.write', 'PUT', body, [200, 201]),
  };
}

export type InterPixCharge = {
  txid: string;
  amount: string | number;
  expires_in: number;
  payment_id: string | null;
};

export function pixBankConfig(env: Record<string, string | undefined> = process.env) {
  if (env.INTER_PIX_CREDENTIAL_SOURCE === 'shared') {
    // One application, never a mixture of keys from two applications.
    if (env.INTER_PIX_ENVIRONMENT !== env.INTER_ENVIRONMENT ||
      ['CLIENT_ID', 'CLIENT_SECRET', 'CERT_PEM', 'KEY_PEM', 'ACCOUNT_NUMBER'].some(k => env['INTER_PIX_' + k])) return null;
    return interBankConfig(env);
  }
  if (env.INTER_PIX_CREDENTIAL_SOURCE && env.INTER_PIX_CREDENTIAL_SOURCE !== 'dedicated') return null;
  return interBankConfig({
    INTER_ENVIRONMENT: env.INTER_PIX_ENVIRONMENT,
    INTER_CLIENT_ID: env.INTER_PIX_CLIENT_ID,
    INTER_CLIENT_SECRET: env.INTER_PIX_CLIENT_SECRET,
    INTER_CERT_PEM: env.INTER_PIX_CERT_PEM,
    INTER_KEY_PEM: env.INTER_PIX_KEY_PEM,
    INTER_ACCOUNT_NUMBER: env.INTER_PIX_ACCOUNT_NUMBER,
  });
}

export function interPixRuntime() {
  const config = pixBankConfig();
  const key = process.env.INTER_PIX_RECEIVER_KEY;
  if (!config || !key || !/^[!-~]{1,77}$/.test(key)) return;
  const sandbox = config.environment === 'sandbox';
  const crmUrl = sandbox ? process.env.INTER_SANDBOX_SUPABASE_URL : process.env.NEXT_PUBLIC_SUPABASE_URL;
  const crmKey = sandbox ? process.env.INTER_SANDBOX_SUPABASE_SERVICE_ROLE_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!crmUrl || !crmKey) return;
  const url = new URL(crmUrl);
  // Sandbox payments can only write to the isolated local Supabase.
  if (url.username || url.password || (sandbox
    ? !['127.0.0.1', 'localhost'].includes(url.hostname) || url.protocol !== 'http:' ||
      crmKey === process.env.SUPABASE_SERVICE_ROLE_KEY
    : url.protocol !== 'https:')) return;
  return { environment: config.environment, account: config.account, key,
    bank: createInterPixBank(config), crm: createInterCrm(crmUrl, crmKey) };
}

type Runtime = NonNullable<ReturnType<typeof interPixRuntime>>;

function checkBankCharge(expected: InterPixCharge, receiverKey: string, value: unknown) {
  const charge = interObject(value);
  if (charge.txid !== expected.txid || charge.chave !== receiverKey ||
    interMoney(interObject(charge.valor).original) !== interMoney(expected.amount)) {
    throw new Error('Pix charge identity does not match the CRM');
  }
  return charge;
}

export async function issueInterPix(runtime: Runtime, charge: InterPixCharge) {
  if (charge.payment_id) return { outcome: 'already_settled' };
  const original = interMoney(charge.amount);
  if (!original || original === '0.00') throw new Error('Invalid amount');
  const existing = await runtime.bank.find(charge.txid);
  const response = existing ?? await runtime.bank.issue(charge.txid, {
    calendario: { expiracao: charge.expires_in },
    chave: runtime.key,
    valor: { original, modalidadeAlteracao: 0 },
  });
  const confirmed = checkBankCharge(charge, runtime.key, response);
  if (confirmed.status === 'CONCLUIDA') return { outcome: 'already_received' };
  const calendar = interObject(confirmed.calendario);
  const created = typeof calendar.criacao === 'string' ? Date.parse(calendar.criacao) : NaN;
  if (confirmed.status !== 'ATIVA' || calendar.expiracao !== charge.expires_in ||
    !Number.isFinite(created) || created + charge.expires_in * 1000 <= Date.now()) {
    return { outcome: 'not_payable' };
  }
  if (typeof confirmed.pixCopiaECola !== 'string' || !confirmed.pixCopiaECola || confirmed.pixCopiaECola.length > 2048) {
    throw new Error('Pix payment code unavailable');
  }
  return { outcome: existing ? 'resumed' : 'issued', pixCopiaECola: confirmed.pixCopiaECola };
}

export function pixSettlement(charge: Record<string, unknown>, expected: InterPixCharge) {
  if (charge.status !== 'CONCLUIDA') return { outcome: 'open' } as const;
  if (!Array.isArray(charge.pix) || charge.pix.length !== 1) return { outcome: 'receipt_count_mismatch' } as const;
  const receipt = interObject(charge.pix[0]);
  const endToEndId = receipt.endToEndId;
  const paidAt = receipt.horario;
  if ((receipt.txid !== undefined && receipt.txid !== expected.txid) || typeof endToEndId !== 'string' || !/^E[A-Za-z0-9]{31}$/.test(endToEndId) ||
    typeof paidAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(paidAt) ||
    !Number.isFinite(Date.parse(paidAt))) return { outcome: 'receipt_invalid' } as const;
  if (interMoney(receipt.valor) !== interMoney(expected.amount)) return { outcome: 'amount_mismatch' } as const;
  if (receipt.devolucoes !== undefined && (!Array.isArray(receipt.devolucoes) || receipt.devolucoes.length !== 0)) {
    return { outcome: 'refund_review' } as const;
  }
  return { outcome: 'confirmed', endToEndId, paidAt } as const;
}

export async function reconcileInterPix(runtime: Runtime, txid: string): Promise<string> {
  const { data: charge, error } = await runtime.crm.from('inter_pix_charges')
    .select('txid,amount,expires_in,payment_id').eq('environment', runtime.environment).eq('txid', txid).maybeSingle();
  if (error) throw new Error('CRM Pix lookup unavailable');
  if (!charge) return 'unknown_charge';
  const remote = await runtime.bank.find(txid);
  // If the provider temporarily can't find a charge we already know, ask for redelivery.
  if (remote === null) throw new Error('Inter Pix confirmation unavailable');
  const settlement = pixSettlement(checkBankCharge(charge, runtime.key, remote), charge);
  if (settlement.outcome !== 'confirmed') return settlement.outcome;
  const { data, error: failure } = await runtime.crm.rpc('crm_settle_inter_pix', {
    p_environment: runtime.environment, p_txid: txid, p_e2e: settlement.endToEndId,
    p_amount: charge.amount, p_paid_at: settlement.paidAt,
  });
  if (failure || typeof data !== 'string') throw new Error('CRM Pix settlement unavailable');
  return data;
}
