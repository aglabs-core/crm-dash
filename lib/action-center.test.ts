import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionCoverage, buildActions, type ActionEmail } from './action-center';
import type { Contact, Task } from './types';
const contact = (id: string, extra: Partial<Contact> = {}): Contact => ({ id, name: 'Teste sintético', status: 'Lead', produto: 'barberias', ...extra });
const task = (extra: Partial<Task>): Task => ({ id: 't', title: 'Revisar', status: 'pending', due_date: '2026-10-24', contact_id: 'c', ...extra } as Task);
const email = (extra: Partial<ActionEmail>): ActionEmail => ({ id: 'e', contact_id: 'c', product: 'barberias', direction: 'inbound', category: 'atendimento', status: 'received', sent_at: '2026-10-24T10:00:00Z', created_at: '2026-10-24T10:00:00Z', subject: null, ...extra });
const now = new Date(2026, 9, 25, 12);
test('lifecycle delivery is evidence of email contact, not absence of all next steps', () => {
  const actions = buildActions([contact('c', { account_status: 'trial_encerrado' })], [], [email({ direction: 'outbound', category: 'automacao', status: 'delivered', source_key: 'barberias.trial.recuperacao' })], now);
  assert.equal(actions.find((a) => a.kind === 'next_step')?.detail, 'Lead · sem tarefa manual pendente · e-mail do ciclo de teste entregue; conferir histórico antes de nova abordagem');
});

test('cold pool, clients and archived contacts never create acquisition next steps', () => {
  const actions = buildActions([contact('cold', { prospecting_pool: true }), contact('client', { status: 'Cliente', account_status: 'trial_encerrado' }), contact('archived', { status: 'Arquivado' }), contact('active')], [], [], now);
  assert.deepEqual(actions.map((a) => a.id), ['next:active']);
});
test('pending tasks prevent a false missing next step; today and completed are not overdue', () => {
  const actions = buildActions([contact('c')], [task({}), task({ id: 'today', due_date: '2026-10-25' }), task({ id: 'done', status: 'completed' })], [], now);
  assert.deepEqual(actions.map((a) => a.id), ['task:t']);
});
test('only explicit ended trial creates a trial review, independently of commercial stage', () => {
  const actions = buildActions([contact('trial', { account_status: 'trial' }), contact('ended', { account_status: 'trial_encerrado' })], [], [], now);
  assert.deepEqual(actions.filter((a) => a.kind === 'trial').map((a) => a.id), ['trial:ended']);
});
test('automatic sends cannot hide a reply, human outbound can, and products stay separate', () => {
  const inbound = email({});
  const automatic = email({ id: 'auto', direction: 'outbound', category: 'transacional', sent_at: '2026-10-25T11:00:00Z' });
  assert.equal(buildActions([contact('c')], [], [inbound, automatic], now).filter((a) => a.kind === 'reply').length, 1);
  const outbound = email({ id: 'human', direction: 'outbound', status: 'sent', sent_at: '2026-10-25T11:00:00Z' });
  assert.equal(buildActions([contact('c')], [], [inbound, outbound], now).filter((a) => a.kind === 'reply').length, 0);
  assert.equal(buildActions([contact('c')], [], [inbound, { ...outbound, product: 'mecard' }], now).filter((a) => a.kind === 'reply').length, 1);
  for (const status of ['scheduled', 'failed', 'bounced']) assert.equal(buildActions([contact('c')], [], [inbound, { ...outbound, status }], now).filter((a) => a.kind === 'reply').length, 1);
});
test('trial review names the activation stage only when the product reported it', () => {
  const [ready] = buildActions([contact('r', { status: 'Arquivado' }), contact('t', { status: 'Contato', account_status: 'trial_encerrado', account_activation: 'configurada' })], [], [], now).filter((a) => a.kind === 'trial');
  assert.equal(ready.detail, 'Encerramento confirmado pelo aplicativo · Agenda pronta, sem reserva · revisar conta e histórico');
  const [unknown] = buildActions([contact('u', { status: 'Contato', account_status: 'trial_encerrado' })], [], [], now).filter((a) => a.kind === 'trial');
  assert.equal(unknown.detail, 'Encerramento confirmado pelo aplicativo · revisar conta e histórico');
});

test('abertura isolada após uma falha não dá recibo ao aviso de teste', () => {
  const row = { ...email({ direction:'outbound', category:'automacao', status:'opened', source_key:'barberias.trial.d1' }), bounced_at:'2026-10-24T10:02:00Z' };
  const actions = buildActions([contact('c')], [], [row], now);
  assert.equal(actions[0].detail.includes('entregue'), false);
});

test('não esconde resposta anterior quando a tentativa posterior foi devolvida', () => {
  const failure = email({ direction: 'outbound', status: 'opened', sent_at:'2026-10-24T10:04:00Z', bounced_at:'2026-10-24T10:05:00Z' });
  const rows = buildActions([contact('c', { account_status: 'trial_encerrado' })], [], [email({}), failure], now);
  assert.equal(rows.filter(item => item.kind === 'reply').length, 1);
  assert.equal(rows.filter(item => item.trialStage === 'sem_registro').length, 1);
});

test('devolução posterior ao primeiro recibo não esconde a resposta recebida', () => {
  const latest = email({ direction: 'outbound', status: 'clicked', sent_at:'2026-10-24T10:01:00Z', delivered_at:'2026-10-24T10:02:00Z',
    temporary: [{ occurred_at:'2026-10-24T10:04:00Z' }] });
  const responses = (e:ActionEmail) => buildActions([contact('c')], [], [email({}), e], now).filter((a) => a.kind === 'reply');
  assert.equal(responses(latest).length, 1);
  assert.equal(responses({ ...latest, receipt: [{ occurred_at: '2026-10-24T10:05:00Z' }] }).length, 0);
});

test('an ended trial and a missing task remain separate actions for one record, even across pages', () => {
  const rows = Array.from({ length: 29 }, (_, i) => contact(String(i), {
    account_status: i < 27 ? 'trial_encerrado' : 'ativo',
  }));
  const actions = buildActions(rows, [], [], now);
  const summary = actionCoverage(actions);
  assert.equal(actions.length, 56);
  assert.equal(summary.byContact.size, 29);
  assert.equal(summary.multiple, 27);
  assert.equal(summary.unlinked, 0);
  assert.equal(actionCoverage(actions.filter(a => a.kind === 'trial')).multiple, 0);
  assert.equal(summary.byContact.get('28'), 1);
});
test('a third action on the same record does not increase the number of overlapping records', () => {
  const actions = buildActions([contact('c', { account_status: 'trial_encerrado' })], [task({})], [email({})], now);
  const summary = actionCoverage(actions);
  assert.equal(summary.multiple, 1);
  assert.equal(summary.byContact.get('c'), 3);
  assert.equal(summary.unlinked, 0);
});
test('unlinked tasks and namesakes are not merged', () => {
  const actions = buildActions([contact('a'), contact('b')], [
    task({ id: 'i', contact_id: null }), task({ id: 'j', contact_id: null }),
  ], [], now);
  const summary = actionCoverage(actions);
  assert.equal(actions.length, 4);
  assert.equal(summary.unlinked, 2);
  assert.equal(summary.byContact.size, 2);
  assert.equal(summary.multiple, 0);
  assert.equal(actionCoverage([]).byContact.size, 0);
});
