import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { deliveryState, failedDelivery, hasDatedDelivery, hasDelivery, receiptQuery } from './email-delivery';

const first = '2026-08-01T09:00:00Z';
const at = '2026-08-01T10:00:00.000001Z';
const next = '2026-08-01T10:00:00.000002Z';
const temporary = [{ occurred_at: at }];
const receipt = [{ occurred_at: next }];

test('recibos por ocorrência com precisão de microssegundos e precedência da falha em empate', () => {
  const row = { status: 'clicked', delivered_at: first, bounced_at: first, temporary };
  assert.equal(deliveryState(row), 'temporary');
  assert.equal(deliveryState({ ...row, receipt: temporary }), 'temporary');
  assert.equal(deliveryState({ ...row, receipt }), 'dated');
  assert.equal(deliveryState({ ...row, receipt, permanent: temporary }), 'failed');
  assert.equal(deliveryState({ status: 'bounced', receipt }), 'failed');
  assert.equal(deliveryState({ status: 'soft_bounced' }), 'temporary');
  assert.equal(deliveryState({ status: 'opened', bounced_at: 'inválido' }), 'failed');
  assert.equal(deliveryState({ status: 'opened' }), 'legacy');
  assert.equal(deliveryState({ status: 'accepted', receipt: [] }), 'pending');
  assert.equal(deliveryState({ status: 'complained', permanent: temporary }), 'failed');
  assert.equal(deliveryState({ status: 'unsubscribed', temporary, receipt }), 'dated');
  assert.equal(hasDatedDelivery({ ...row, receipt }), true);
  assert.equal(hasDelivery(row), false);
  assert.equal(failedDelivery(row), true);
});

test('SDK filtra só as relações filhas em uma consulta, sem endereços, chaves, nem assunto', async () => {
  let calls = 0;
  const client = createClient('https://crm.example.invalid', 'fixture-only', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      calls++;
      const url = new URL(String(input));
      const args = url.searchParams;
      assert.equal(url.pathname, '/rest/v1/email_messages');
      assert.equal(args.get('order'), 'id.asc');
      assert.equal(args.get('limit'), '250');
      assert.equal(args.get('offset'), '250');
      assert.equal(args.get('temporary.event_type'), 'eq.soft_bounced');
      assert.equal(args.get('receipt.event_type'), 'eq.delivered');
      assert.equal(args.get('permanent.event_type'), 'in.(failed,bounced)');
      assert.doesNotMatch(args.get('select')!, /!inner|address|subject|body|event_key/);
      for (const alias of ['temporary','receipt','permanent']) {
        assert.ok(args.get('select')!.includes(alias + ':email_message_events(occurred_at)'));
        assert.equal(args.get(alias + '.order'), 'occurred_at.desc');
        assert.equal(args.get(alias + '.limit'), '1');
      }
      return Response.json([]);
    } },
  });
  const { error } = await receiptQuery(client,'status').order('id').range(250,499);
  assert.equal(error, null);
  assert.equal(calls, 1);
});
