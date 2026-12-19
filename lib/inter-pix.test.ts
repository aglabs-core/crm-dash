import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { pixBankConfig, pixSettlement } from './inter-pix';
import { receiveInterPix, sweepPix } from './inter-pix-receiver';

test('one Inter application requires explicit sharing, matching environments and no mixed credential sets', () => {
  const base = { INTER_ENVIRONMENT: 'production', INTER_CLIENT_ID: 'synthetic', INTER_CLIENT_SECRET: 'synthetic',
    INTER_CERT_PEM: 'BEGIN CERTIFICATE', INTER_KEY_PEM: 'PRIVATE KEY', INTER_ACCOUNT_NUMBER: '123',
    INTER_PIX_ENVIRONMENT: 'production' };
  assert.equal(pixBankConfig(base), null);
  const shared = { ...base, INTER_PIX_CREDENTIAL_SOURCE: 'shared' };
  assert.equal(pixBankConfig(shared)?.clientId, 'synthetic');
  assert.equal(pixBankConfig(shared)?.account, '123');
  assert.equal(pixBankConfig({ ...shared, INTER_PIX_ENVIRONMENT: 'sandbox' }), null);
  assert.equal(pixBankConfig({ ...shared, INTER_PIX_KEY_PEM: 'PRIVATE KEY' }), null);
  assert.equal(pixBankConfig({ ...shared, INTER_PIX_ACCOUNT_NUMBER: '456' }), null);
  const dedicated = { ...base, INTER_PIX_CLIENT_ID: 'other', INTER_PIX_CLIENT_SECRET: 'synthetic',
    INTER_PIX_CERT_PEM: 'BEGIN CERTIFICATE', INTER_PIX_KEY_PEM: 'PRIVATE KEY' };
  assert.equal(pixBankConfig(dedicated)?.clientId, 'other');
  assert.equal(pixBankConfig({ ...dedicated, INTER_PIX_CREDENTIAL_SOURCE: 'typo' }), null);
});

const txid = 'SandboxPix01234567890123456789';
const token = 'synthetic-pix-token-is-longer-than-32';
const charge = { txid, amount: '120.00', expires_in: 3600, payment_id: null };
const paid = { endToEndId: 'E' + '1'.repeat(31), txid, valor: '120.00', horario: '2026-12-15T15:29:04Z' };

test('scheduled Pix checks authenticate before claiming and isolate failed checks', async () => {
  const req = new Request('https://crm.invalid', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
  let runs = 0;
  const claim = async () => { runs++; return [txid, 'a'.repeat(32)]; };
  const check = async (id: string) => { if (id === txid) return 'settled'; throw Error('private'); };
  assert.equal((await sweepPix(req, token + 'x', claim, check)).status, 401);
  assert.equal(runs, 0);
  assert.deepEqual(await (await sweepPix(req, token, async () => [], check)).json(), { checked: 0, outcomes: {} });
  const response = await sweepPix(req, token, claim, check);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { checked: 2, outcomes: { settled: 1, unavailable: 1 } });
  assert.equal((await sweepPix(req, token, claim, async () => 'amount_mismatch')).status, 503);
});

test('Pix settlement requires one matching receipt from the bank', () => {
  const confirm = (...pix: unknown[]) => pixSettlement({ status: 'CONCLUIDA', pix }, charge);
  assert.equal(pixSettlement({ status: 'ATIVA', pix: [paid] }, charge).outcome, 'open');
  assert.equal(confirm().outcome, 'receipt_count_mismatch');
  assert.equal(confirm(paid, paid).outcome, 'receipt_count_mismatch');
  assert.equal(confirm({ ...paid, txid: 'wrong' }).outcome, 'receipt_invalid');
  assert.equal(confirm({ ...paid, txid: undefined }).outcome, 'confirmed');
  assert.equal(confirm({ ...paid, valor: '119.99' }).outcome, 'amount_mismatch');
  assert.equal(confirm({ ...paid, devolucoes: [{ status: 'DEVOLVIDO' }] }).outcome, 'refund_review');
  assert.deepEqual(confirm(paid), { outcome: 'confirmed', endToEndId: paid.endToEndId, paidAt: paid.horario });
});

test('n8n forwards only txids and CRM authenticates, deduplicates, and requests retry', async () => {
  const sdk = await readFile('integrations/n8n/inter-pix-reconciliation.sdk.mjs', 'utf8');
  const code = sdk.match(/jsCode: `([\s\S]+?)`/)?.[1];
  assert.ok(code);
  const data = { body: { pix: [paid, paid] }, headers: { 'x-conta-corrente': '123456' } };
  const filter = runInNewContext('(function(){' + code + '})()', { $input: { first: () => ({ json: data }) } });
  const filtered = JSON.parse(JSON.stringify(filter[0].json));
  assert.deepEqual(filtered, { account: '123456', pix: [{ txid }, { txid }] });
  const extract = (body: unknown) => runInNewContext('(function(){' + code + '})()', {
    $input: { first: () => ({ json: { body, headers: data.headers } }) },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(extract([paid, paid])[0].json)), filtered);
  assert.throws(() => extract({ wrong: [paid] }), /Lote Pix inválido/);
  assert.throws(() => extract(Array(11).fill(paid)), /Lote Pix inválido/);
  const post = (value: unknown, auth = token) => new Request('https://crm.invalid', {
    method: 'POST', body: JSON.stringify(value), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
  });
  const reconciled: string[] = [];
  const reconcile = async (id: string) => { reconciled.push(id); return 'settled'; };
  assert.equal((await receiveInterPix(post(filtered, 'wrong'), token, '123456', reconcile)).status, 401);
  assert.equal((await receiveInterPix(post(filtered), token, '222222', reconcile)).status, 400);
  assert.equal((await receiveInterPix(post({ ...filtered, pix: [{ txid: 'invalid' }] }), token, '123456', reconcile)).status, 400);
  assert.deepEqual(await (await receiveInterPix(post(filtered), token, '123456', reconcile)).json(), { outcomes: { settled: 1 } });
  assert.deepEqual(reconciled, [txid]);
  const retry = await receiveInterPix(post(filtered), token, '123456', async () => { throw new Error('bank unavailable'); });
  assert.equal(retry.status, 503);
});
