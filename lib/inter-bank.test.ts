import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createClient } from '@supabase/supabase-js';
import { createInterBank, interBankConfig } from './inter-bank';
import { interChargeObservation, interIssueInput, issueInterInstallment, recoverInterInstallment, type InterInstallment } from './inter-installments';
import { receiveInterNotice } from './inter-receiver';

const code = '9e829ed2-de17-4495-87d8-9d05216d65bd';
const secondCode = '9e829ed2-de17-4495-87d8-9d05216d65be';
const reference = '123456789abcdef';
const bankConfig = { environment: 'sandbox' as const, clientId: 'synthetic-client', clientSecret: 'synthetic-secret', cert: 'unused', key: 'unused' };
const charge = { cobranca: { codigoSolicitacao: code, seuNumero: reference, dataVencimento: '2026-12-10',
  situacao: 'RECEBIDO', dataSituacao: '2026-12-11', valorNominal: 100.01, valorTotalRecebido: '100.01', origemRecebimento: 'PIX' } };

test('Inter uses the sandbox host, single-flight OAuth tokens per scope, and GET-only 401 retry', async () => {
  const scopes: string[] = [];
  let reads = 0;
  let writes = 0;
  const bank = createInterBank(bankConfig, async (url, request) => {
    assert.equal(url.hostname, 'cdpj-sandbox.partners.uatinter.co');
    if (url.pathname === '/oauth/v2/token') {
      const body = new URLSearchParams(request.body);
      assert.equal(body.get('grant_type'), 'client_credentials');
      scopes.push(body.get('scope') ?? '');
      return { status: 200, data: { access_token: `test-token-${scopes.length}`, expires_in: 3600 } };
    }
    assert.match(request.headers.authorization, /^Bearer test-token-/);
    if (request.method === 'GET') {
      assert.equal(url.pathname, `/cobranca/v3/cobrancas/${code}`);
      return ++reads === 1 ? { status: 401, data: null } : { status: 200, data: charge };
    }
    assert.equal(url.pathname, '/cobranca/v3/cobrancas');
    writes++;
    return { status: 401, data: null };
  });
  assert.deepEqual(await Promise.all([bank.get(code), bank.get(code)]), [charge, charge]);
  await bank.get(code);
  await bank.prepareIssue();
  await assert.rejects(bank.issue({ seuNumero: reference }), /Inter HTTP 401/);
  assert.equal(writes, 1);
  assert.deepEqual(scopes, ['boleto-cobranca.read', 'boleto-cobranca.read', 'boleto-cobranca.write']);
  assert.throws(() => bank.get('../etc'), /Invalid charge code/);
  assert.equal(interBankConfig({}), null);
});

test('n8n extracts a deduplicated list of IDs and the CRM ignores financial data from the callback', async () => {
  const source = await readFile('integrations/n8n/inter-reconciliation.sdk.mjs', 'utf8');
  const script = source.split('jsCode: `')[1].split('`,')[0];
  const pulse = (body: unknown) => runInNewContext(`(function () { ${script} })()`, { $input: {
    first: () => ({ json: { body, headers: { 'x-conta-corrente': '123456' } } }),
  } })[0].json;
  const payload = pulse([{ codigoSolicitacao: code.toUpperCase(), situacao: 'RECEBIDO', valorTotalRecebido: '9999' },
    { codigoSolicitacao: code }, { codigoSolicitacao: secondCode, pagador: { nome: 'Pessoa sintética' } }]);
  assert.equal(JSON.stringify(payload), JSON.stringify({ codes: [code, secondCode], account: '123456' }));
  assert.equal(JSON.stringify(pulse({})), JSON.stringify({ codes: [], account: '123456' }));
  assert.throws(() => pulse([{ codigoSolicitacao: 'bad-id' }]), /Identificador/);

  const visited: string[] = [];
  const token = 'test-token-123456789-test-token-123456789';
  const receiver = { token, account: '123456', reconcile: async (id: string) => {
    visited.push(id);
    return id === code ? 'settled' : 'unknown_charge';
  } };
  const post = (body: unknown, secret = token) => new Request('https://crm.test', { method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await receiveInterNotice(post(payload, 'bad-secret'), receiver)).status, 401);
  assert.equal((await receiveInterNotice(post({ codes: [] }, 'bad-secret'), { token })).status, 401);
  assert.deepEqual(await (await receiveInterNotice(post({ codes: [] }), { token })).json(), { outcomes: {} });
  assert.equal((await receiveInterNotice(post(payload), { token })).status, 503);
  assert.equal((await receiveInterNotice(post({ ...payload, account: '000001' }), receiver)).status, 400);
  assert.equal((await receiveInterNotice(post({ ...payload, codes: [code, 'invalid'] }), receiver)).status, 400);
  assert.deepEqual(visited, []);
  assert.deepEqual(await (await receiveInterNotice(post(payload), receiver)).json(), { outcomes: { settled: 1, unknown_charge: 1 } });
  assert.deepEqual(visited, [code, secondCode]);
  assert.equal((await receiveInterNotice(post(payload), { ...receiver, reconcile: async () => { throw new Error('synthetic private data'); } })).status, 503);

  const observation = interChargeObservation(code, charge, '2026-12-11T15:00:00Z');
  assert.equal(observation.p_received, '100.01');
  assert.equal(observation.p_bank_date, '2026-12-11');
  assert.equal(observation.p_origin, 'PIX');
  assert.throws(() => interChargeObservation(secondCode, charge, '2026-12-11T15:00:00Z'), /different charge code/);
  assert.equal(interChargeObservation(code, { cobranca: { ...charge.cobranca, valorTotalRecebido: '100.010' } }, '').p_received, null);
});

test('a lost Inter response keeps the reservation and recovers via reference without sending another boleto', async () => {
  let reserved = false;
  let bound = false;
  let posts = 0;
  let ambiguous = true;
  const installment: InterInstallment = { id: code, user_id: code, contact_id: code, due_date: '2026-12-10', amount: '100.01',
    inter_environment: null, inter_reference: reference, inter_code: null, inter_issue_started_at: null, payment_id: null };
  const bank = createInterBank(bankConfig, async (url, req) => {
    if (url.pathname === '/oauth/v2/token') return { status: 200, data: { access_token: 'test', expires_in: 3600 } };
    if (req.method === 'POST') {
      assert.equal(reserved, true);
      const sent = JSON.parse(req.body ?? '{}');
      assert.equal(sent.seuNumero, reference);
      assert.equal(sent.valorNominal, 100.01);
      assert.deepEqual(sent.formasRecebimento, ['BOLETO', 'PIX']);
      assert.ok(!('multa' in sent) && !('mora' in sent));
      posts++;
      throw new Error('synthetic timeout after send');
    }
    if (url.search) {
      assert.equal(url.searchParams.get('seuNumero'), reference);
      assert.equal(url.searchParams.get('dataInicial'), installment.due_date);
      return { status: 200, data: { cobrancas: ambiguous ? [charge, charge] : [charge], ultimaPagina: true } };
    }
    return { status: 200, data: charge };
  });
  const crm = createClient('https://crm.test', 'synthetic-service-key', { global: { fetch: async (input, init) => {
    const path = new URL(String(input)).pathname;
    let value: unknown;
    switch (path.split('/').at(-1)) {
      case 'contacts': value = { documento: '12345678901' }; break;
      case 'crm_reserve_inter_issue': value = !reserved; reserved = true; break;
      case 'crm_bind_inter_charge': {
        assert.equal(JSON.parse(String(init?.body)).p_code, code);
        value = true; bound = true; break;
      }
      case 'client_installments': value = [{ id: installment.id }]; break;
      case 'crm_reconcile_inter_charge': {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.p_status, 'RECEBIDO');
        assert.equal(body.p_received, '100.01');
        value = 'settled'; break;
      }
      default: throw new Error('Unexpected synthetic CRM request');
    }
    return Response.json(value);
  } } });
  const runtime = { environment: 'sandbox' as const, bank, crm };
  const payer = { cpfCnpj: '12345678901', tipoPessoa: 'FISICA', nome: 'Pessoa sintética', cep: '00000000', endereco: 'Rua sintética', cidade: 'Cidade sintética', uf: 'GO' };
  assert.throws(() => interIssueInput({ pagador: payer }), /expiration setting/);
  await assert.rejects(issueInterInstallment(runtime, installment, interIssueInput({ numDiasAgenda: 0, pagador: { ...payer, cpfCnpj: '11111111111' } })), /Payer differs/);
  assert.equal(reserved, false);
  const input = interIssueInput({ numDiasAgenda: 0, pagador: payer });
  assert.equal(await issueInterInstallment(runtime, installment, input), 'recover_required');
  assert.equal(await issueInterInstallment(runtime, installment, input), 'not_reserved');
  const pending: InterInstallment = { ...installment, inter_environment: 'sandbox', inter_issue_started_at: '2026-12-04T12:00:00Z' };
  assert.equal(await recoverInterInstallment(runtime, pending), 'ambiguous_charge');
  assert.equal(bound, false);
  ambiguous = false;
  assert.equal(await recoverInterInstallment(runtime, pending), 'settled');
  assert.equal(bound, true);
  assert.equal(posts, 1);
});
