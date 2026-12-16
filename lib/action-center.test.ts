import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionCoverage, readActionPages, buildActions, type ActionEmail } from './action-center';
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

const synthetic = (n: number) => Array.from({ length: n }, (_, i) => ({id: 'r' + i}));
test('pagination covers short and capped sources without losing the boundary or inflating counts', async () => {
  for (const cap of [100, 500]) {
    for (const n of [0, 1, 2, 99, 100, 101, 499, 500, 501, 998, 999, 1000, 4999, 5000, 5001]) {
      const data = synthetic(n);
      let calls = 0;
      const result = await readActionPages(async (from, to) => {
        assert.ok(++calls < 60);
        assert.ok(from >= 0 && to < 5000 && to - from < 500);
        return data.slice(from, Math.min(from + cap, to + 1));
      });
      assert.equal(result.limited, n >= 5000);
      assert.deepEqual(result.rows, data.slice(0, 5000));
    }
  }
});
test('one shifted source restarts once on insertion, deletion or duplicate IDs', async () => {
  for (const n of [500, 501, 999, 1000, 1350, 4999, 5000, 5001]) {
    for (const change of ['insert', 'delete', 'duplicate']) {
      let list = synthetic(n);
      let calls = 0;
      const result = await readActionPages(async (from, to) => {
        const first = calls++ === 0;
        assert.ok(calls < 17);
        const page = list.slice(from, to + 1);
        if (first) {
          if (change === 'insert') list = [{id:'extra'}, ...list];
          if (change === 'delete') list = list.slice(1);
          if (change === 'duplicate') page[4] = page[1];
        }
        return page;
      });
      assert.equal(result.limited, list.length >= 5000);
      assert.deepEqual(result.rows, list.slice(0, 5000));
    }
  }
});
test('a second shift, a repetition away from the boundary or missing IDs cannot certify coverage', async () => {
  for (const fault of ['shift', 'duplicate', 'missing']) {
    let restarts = 0;
    const list = synthetic(550);
    await assert.rejects(readActionPages(async (from, to) => {
      if (from === 0) restarts++;
      const page = list.slice(from, to + 1);
      if (from && fault === 'shift') return page.slice(1);
      if (from && fault === 'duplicate') page[1] = list[7];
      if (from && fault === 'missing') page[2] = {id: ''};
      return page;
    }), /changed during pagination/);
    assert.equal(restarts, 2);
  }
  let calls = 0;
  await assert.rejects(readActionPages(async () => { calls++; throw new Error('read failed'); }), /read failed/);
  assert.equal(calls, 1);
});
test('a late shift on a later page discards the original result including its previous full pages', async () => {
  let list = synthetic(1640);
  let calls = 0;
  const result = await readActionPages(async (from, to) => {
    const page = list.slice(from, to + 1);
    if (++calls === 3) list = list.slice(1);
    return page;
  });
  assert.deepEqual(result.rows, list);
});
test('same title and date are allowed for two distinct pending tasks on the same record', async () => {
  const rows = [task({ id: 'a' }), task({ id: 'b' })];
  const data = await readActionPages(async (a,b) => rows.slice(a, b + 1));
  const visible = buildActions([contact('c')], data.rows, [], now);
  assert.equal(visible.length, 2);
  assert.equal(actionCoverage(visible).byContact.get('c'), 2);
});
test('microseconds decide whether an inbound message still needs review, never arrival order', () => {
  const inbound = email({id:'in',sent_at:'2026-10-24T10:00:00.111201Z'});
  for (const [when, count] of [['111200',1],['111201',1],['111202',0]] as const) {
    const out = email({id:'out',direction:'outbound',status:'sent',sent_at:'2026-10-24T07:00:00.'+when+'-03:00'});
    for (const messages of [[out,inbound],[inbound,out]]) {
      assert.equal(buildActions([contact('c')],[],messages,now).filter(a => a.kind === 'reply').length,count);
    }
  }
});

test('a single row is verified but a real one-row cap never proves the absence of more data', async () => {
  const one = synthetic(1), two = synthetic(2);
  const single = await readActionPages(async (from, to) => one.slice(from, to+1));
  assert.deepEqual(single.rows, one);
  const positions: number[] = [];
  await assert.rejects(readActionPages(async (from) => {
    positions.push(from);
    return two.slice(from, from + 1);
  }), /changed during pagination/);
  assert.deepEqual(positions,[0,0,1,0,0,1]);
});
test('two inbound subjects at the exact same time display the same one in either order', () => {
  const received = [email({id:'b', subject:'B'}),email({id:'a',subject:'A'})];
  const action = (data: ActionEmail[]) => buildActions([contact('c')],[],data,now).filter(a=>a.kind==='reply');
  assert.deepEqual(action(received),action(received.slice().reverse()));
  assert.equal(action(received).length,1);
});

test('a one-row cap after any full page must not hide the next task', async () => {
  for (const cap of [2, 3, 7, 50, 100, 250, 500]) {
    for (const end of [cap, 2 * cap - 1]) {
      const data = synthetic(end + 1);
      let probes = 0;
      await assert.rejects(readActionPages(async (from, to) => {
        if (from === end && to === end) probes++;
        return data.slice(from, Math.min(to + 1, from + (from >= end - 1 ? 1 : cap)));
      }), /changed during pagination/);
      assert.equal(probes, 2);
    }
  }
});

test('one transient cap recovers all rows and does not invent a missing manual task', async () => {
  const tasks = Array.from({ length: 501 }, (_, n) => task({
    id: 'task' + n, contact_id: n === 500 ? 'c' : null, due_date: null,
  }));
  let starts = 0;
  const result = await readActionPages(async (from, to) => {
    if (from === 0) starts++;
    return tasks.slice(from, from === 499 && starts === 1 ? from + 1 : to + 1);
  });
  assert.equal(starts, 2);
  assert.deepEqual(result.rows, tasks);
  assert.equal(result.limited, false);
  assert.deepEqual(buildActions([contact('c')], result.rows, [], now), []);
});

test('an end probe propagates a failure and a real empty source costs one request', async () => {
  const full = synthetic(500);
  let probes = 0;
  await assert.rejects(readActionPages(async (from, to) => {
    if (from === 500 && to === 500) {
      probes++;
      throw new Error('probe failed');
    }
    return full.slice(from, to + 1);
  }), /probe failed/);
  assert.equal(probes, 1);
  let calls = 0;
  assert.deepEqual(await readActionPages(async () => { calls++; return []; }), {rows: [], limited: false});
  assert.equal(calls, 1);
});
