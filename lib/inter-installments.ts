import { createClient } from '@supabase/supabase-js';
import { createInterBank, interBankConfig, interCode, interDate, interMoney, interObject, type InterBank, type InterEnvironment } from './inter-bank';

export type InterInstallment = {
  id: string; user_id: string; contact_id: string; due_date: string; amount: string | number;
  inter_reference: string; inter_environment: InterEnvironment | null; inter_code: string | null;
  inter_issue_started_at: string | null; payment_id: string | null;
};

export function createInterCrm(url: string, key: string) {
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }) } });
}

type InterRuntime = { environment: InterEnvironment; bank: InterBank; crm: ReturnType<typeof createInterCrm>; account?: string };
let runtime: InterRuntime | undefined;

export function interRuntime(): InterRuntime | undefined {
  if (runtime) return runtime;
  const config = interBankConfig();
  if (!config) return;
  const sandbox = config.environment === 'sandbox';
  const url = sandbox ? process.env.INTER_SANDBOX_SUPABASE_URL : process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = sandbox ? process.env.INTER_SANDBOX_SUPABASE_SERVICE_ROLE_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || (sandbox && key === process.env.SUPABASE_SERVICE_ROLE_KEY)) return;
  const origin = new URL(url);
  if (origin.protocol !== 'https:' && !(sandbox && origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))) return;
  runtime = { environment: config.environment, bank: createInterBank(config), crm: createInterCrm(url, key), account: config.account };
  return runtime;
}

export function interChargeObservation(expectedCode: string, response: unknown, observedAt: string) {
  const charge = interObject(interObject(response).cobranca);
  if (interCode(charge.codigoSolicitacao) !== expectedCode) throw new Error('Inter returned a different charge code');
  return {
    p_code: expectedCode,
    p_reference: typeof charge.seuNumero === 'string' ? charge.seuNumero.slice(0, 100) : null,
    p_status: typeof charge.situacao === 'string' && /^[A-Z_]{1,30}$/.test(charge.situacao) ? charge.situacao : null,
    p_due_date: interDate(charge.dataVencimento),
    p_nominal: interMoney(charge.valorNominal),
    p_received: interMoney(charge.valorTotalRecebido),
    p_bank_date: interDate(charge.dataSituacao),
    p_origin: charge.origemRecebimento === 'BOLETO' || charge.origemRecebimento === 'PIX' ? charge.origemRecebimento : null,
    p_observed_at: observedAt,
  };
}

export async function reconcileInterCode({ bank, crm, environment }: InterRuntime, code: string): Promise<string> {
  const { data: installment, error: lookupError } = await crm.from('client_installments').select('id')
    .eq('inter_environment', environment).eq('inter_code', code).maybeSingle();
  if (lookupError) throw new Error('CRM lookup unavailable');
  if (!installment) return 'unknown_charge';
  const observedAt = new Date().toISOString();
  const observation = interChargeObservation(code, await bank.get(code), observedAt);
  const { data, error } = await crm.rpc('crm_reconcile_inter_charge', { p_environment: environment, ...observation });
  if (error || typeof data !== 'string') throw new Error('CRM settlement unavailable');
  return data;
}

type IssueInput = { numDiasAgenda: number; pagador: Record<string, string> };
const states = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));

export function interIssueInput(value: unknown): IssueInput {
  const input = interObject(value);
  const days = input.numDiasAgenda;
  const raw = interObject(input.pagador);
  const text = (name: string) => typeof raw[name] === 'string' ? String(raw[name]).trim() : '';
  const pagador = { cpfCnpj: text('cpfCnpj').replace(/[./-]/g, ''), tipoPessoa: text('tipoPessoa'),
    nome: text('nome'), cep: text('cep').replace('-', ''), endereco: text('endereco'), numero: text('numero'),
    bairro: text('bairro'), cidade: text('cidade'), uf: text('uf') };
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 60 ||
    !((pagador.tipoPessoa === 'FISICA' && /^\d{11}$/.test(pagador.cpfCnpj)) ||
      (pagador.tipoPessoa === 'JURIDICA' && /^\d{14}$/.test(pagador.cpfCnpj))) ||
    !/^\d{8}$/.test(pagador.cep) || !states.has(pagador.uf) ||
    !pagador.nome || pagador.nome.length > 100 || !pagador.endereco || pagador.endereco.length > 100 ||
    !pagador.cidade || pagador.cidade.length > 60 || pagador.bairro.length > 60 || pagador.numero.length > 10) {
    throw new Error('Invalid payer or bank expiration setting');
  }
  return { numDiasAgenda: days, pagador };
}

async function bindInter(runtime: InterRuntime, installment: InterInstallment, code: string) {
  const { data, error } = await runtime.crm.rpc('crm_bind_inter_charge', {
    p_installment: installment.id, p_user: installment.user_id, p_environment: runtime.environment,
    p_code: code, p_reference: installment.inter_reference, p_amount: installment.amount, p_due_date: installment.due_date,
  });
  if (error || data !== true) throw new Error('Charge binding pending');
}

export async function issueInterInstallment(runtime: InterRuntime, installment: InterInstallment, input: IssueInput) {
  if (installment.inter_code && installment.inter_environment === runtime.environment) return 'already_bound';
  if (installment.inter_issue_started_at) return 'recover_required';
  const { data: contact, error: contactError } = await runtime.crm.from('contacts').select('documento')
    .eq('id', installment.contact_id).eq('user_id', installment.user_id).single();
  if (contactError || !contact) throw new Error('Contact unavailable');
  const document = typeof contact.documento === 'string' ? contact.documento.replace(/\D/g, '') : '';
  if (document && document !== input.pagador.cpfCnpj) throw new Error('Payer differs from selected CRM contact');
  await runtime.bank.prepareIssue();
  const { data: reserved, error } = await runtime.crm.rpc('crm_reserve_inter_issue', {
    p_installment: installment.id, p_user: installment.user_id, p_environment: runtime.environment,
    p_reference: installment.inter_reference, p_amount: installment.amount, p_due_date: installment.due_date,
  });
  if (error) throw new Error('Reservation unavailable');
  if (reserved !== true) return 'not_reserved';
  try {
    const body = { ...input, pagador: Object.fromEntries(Object.entries(input.pagador).filter(([, value]) => value)),
      seuNumero: installment.inter_reference, valorNominal: Number(installment.amount), dataVencimento: installment.due_date,
      formasRecebimento: ['BOLETO', 'PIX'] };
    const code = interCode(interObject(await runtime.bank.issue(body)).codigoSolicitacao);
    if (!code) return 'recover_required';
    await bindInter(runtime, installment, code);
    return 'accepted';
  } catch {
    return 'recover_required';
  }
}

export async function recoverInterInstallment(runtime: InterRuntime, installment: InterInstallment) {
  if (installment.inter_environment !== runtime.environment || !installment.inter_issue_started_at) return 'no_reserved_attempt';
  if (installment.inter_code) return reconcileInterCode(runtime, installment.inter_code);
  const { cobrancas, ultimaPagina } = interObject(await runtime.bank.findByReference(installment.inter_reference, installment.due_date));
  if (!Array.isArray(cobrancas) || ultimaPagina !== true) return 'lookup_incomplete';
  const matches = cobrancas.map(item => interObject(interObject(item).cobranca))
    .filter(charge => charge.seuNumero === installment.inter_reference);
  if (matches.length !== 1) return matches.length ? 'ambiguous_charge' : 'charge_not_visible';
  const code = interCode(matches[0].codigoSolicitacao);
  if (!code) return 'charge_mismatch';
  const confirmed = interChargeObservation(code, await runtime.bank.get(code), new Date().toISOString());
  if (confirmed.p_reference !== installment.inter_reference || confirmed.p_due_date !== installment.due_date ||
      confirmed.p_nominal !== interMoney(installment.amount)) return 'charge_mismatch';
  await bindInter(runtime, installment, code);
  return reconcileInterCode(runtime, code);
}
