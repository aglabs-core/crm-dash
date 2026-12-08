import { timingSafeEqual } from 'node:crypto';
import { readLimitedJson } from './brevo-receiver';
import { interCode, interObject } from './inter-bank';
import { interRuntime, reconcileInterCode } from './inter-installments';

type Receiver = { token: string; account?: string; reconcile?: (code: string) => Promise<string> };
const response = (status: number, body: object) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function receiveInterNotice(request: Request, receiver: Receiver) {
  if (receiver.token.length < 32) return response(503, { error: 'Receiver unavailable' });
  const expected = Buffer.from(`Bearer ${receiver.token}`);
  const actual = Buffer.from(request.headers.get('authorization') ?? '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return response(401, { error: 'Unauthorized' });

  let body: Record<string, unknown>;
  try { body = interObject(await readLimitedJson(request)); }
  catch (error) {
    const code = (error as Error).message;
    return response(code === '413' ? 413 : code === '415' ? 415 : 400, { error: 'Invalid notice' });
  }
  if (!Array.isArray(body.codes) || body.codes.length > 50 ||
      (body.codes.length > 0 && receiver.account && body.account !== receiver.account)) return response(400, { error: 'Invalid notice' });
  const codes = [...new Set(body.codes.map(interCode))];
  if (!codes.every(code => code !== null)) return response(400, { error: 'Invalid notice' });
  if (codes.length === 0) return response(200, { outcomes: {} });
  if (!receiver.reconcile) return response(503, { error: 'Reconciliation unavailable' });

  try {
    const outcomes: Record<string, number> = {};
    for (const code of codes) {
      const outcome = await receiver.reconcile(code);
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    return response(200, { outcomes });
  } catch {
    return response(503, { error: 'Reconciliation unavailable' });
  }
}

export async function handleInterNotice(request: Request) {
  let config: ReturnType<typeof interRuntime>;
  try { config = interRuntime(); }
  catch { config = undefined; }
  return receiveInterNotice(request, {
    token: process.env.INTER_RECONCILE_TOKEN ?? '',
    account: config?.account,
    reconcile: config && (code => reconcileInterCode(config, code)),
  });
}
