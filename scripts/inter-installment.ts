import { readFile } from 'node:fs/promises';
import { interCode } from '../lib/inter-bank';
import { interIssueInput, interRuntime, issueInterInstallment, recoverInterInstallment, type InterInstallment } from '../lib/inter-installments';

async function run() {
  const [action, contactOwner, installmentId, ...flags] = process.argv.slice(2);
  if ((action !== 'issue' && action !== 'recover') || !interCode(contactOwner) || !interCode(installmentId) ||
      flags.some(flag => flag !== '--confirm-production')) {
    console.error('Uso: inter-installment.ts <issue|recover> <id-do-responsável> <id-da-mensalidade> [--confirm-production]');
    return 1;
  }
  const runtime = interRuntime();
  if (!runtime) { console.error('Integração Inter indisponível neste ambiente.'); return 1; }
  if (action === 'issue' && runtime.environment === 'production' && !flags.includes('--confirm-production')) {
    console.error('A emissão em produção exige confirmação explícita.');
    return 1;
  }

  const { data, error } = await runtime.crm.from('client_installments')
    .select('id,user_id,contact_id,due_date,amount,inter_reference,inter_environment,inter_code,inter_issue_started_at,payment_id')
    .eq('id', installmentId).eq('user_id', contactOwner).single();
  if (error || !data) { console.error('Mensalidade indisponível.'); return 1; }
  const installment = data as InterInstallment;
  // The issuer reads payer details from a private file defined on the host.
  const result = action === 'issue'
    ? await issueInterInstallment(runtime, installment, interIssueInput(JSON.parse(await readFile(process.env.INTER_PAYER_FILE ?? '', 'utf8'))))
    : await recoverInterInstallment(runtime, installment);
  console.log(result);
  return ['accepted', 'already_bound', 'settled', 'duplicate', 'already_settled', 'open'].includes(result) ? 0 : 2;
}

run().then(code => { process.exitCode = code; }).catch(() => {
  console.error('Operação indisponível. Confira a configuração e a situação da mensalidade antes de continuar.');
  process.exitCode = 1;
});
