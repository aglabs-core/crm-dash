import { writeFile } from 'node:fs/promises';
import { interCode } from '../lib/inter-bank';
import { interPixRuntime, issueInterPix, reconcileInterPix } from '../lib/inter-pix';

async function run() {
  const [action, owner, chargeId, ...flags] = process.argv.slice(2);
  if (!interCode(owner) || !interCode(chargeId) || !['issue', 'reconcile'].includes(action) ||
    flags.some(flag => flag !== '--confirm-production')) {
    throw new Error('Uso: inter-pix.ts <issue|reconcile> <id-do-responsável> <id-da-cobrança> [--confirm-production]');
  }
  const runtime = interPixRuntime();
  if (!runtime) throw new Error('Pix do Inter indisponível neste ambiente.');
  if (action === 'issue' && runtime.environment === 'production' && !flags.includes('--confirm-production')) {
    throw new Error('Emissão em produção exige --confirm-production.');
  }
  const out = process.env.INTER_PIX_OUTPUT_FILE;
  if (action === 'issue' && !out) throw new Error('Defina INTER_PIX_OUTPUT_FILE em uma pasta privada.');
  const { data, error } = await runtime.crm.from('inter_pix_charges')
    .select('txid,amount,expires_in,payment_id').eq('id', chargeId).eq('user_id', owner)
    .eq('environment', runtime.environment).single();
  if (error || !data) throw new Error('Cobrança Pix indisponível.');
  if (action === 'reconcile') {
    console.log(await reconcileInterPix(runtime, data.txid));
    return;
  }
  const result = await issueInterPix(runtime, data);
  if (out && result.pixCopiaECola) await writeFile(out, result.pixCopiaECola, { flag: 'wx', mode: 0o600 });
  console.log(result.outcome);
}

run().catch(() => {
  console.error('Operação Pix indisponível. Confira ambiente, parâmetros e situação do Pix antes de tentar novamente.');
  process.exitCode = 1;
});
