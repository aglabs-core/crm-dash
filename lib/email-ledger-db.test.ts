import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { normalizeBrevoEvent } from './brevo-events';

const tenant = '0af00833-c1f7-42f4-9543-a5e0ff6f55fc';
const admin = 'c14f0f92-ac71-47d8-a1b6-52da1d83aba9';
const other = '22222222-2222-4222-8222-222222222222';
const connection = '33333333-3333-4333-8333-333333333333';
const prospect = '44444444-4444-4444-8444-444444444444';
const campaign = '55555555-5555-4555-8555-555555555555';
const recipient = '77777777-7777-4777-8777-777777777777';
const brevoId = '<202610160422.80461624219@smtp-relay.example.invalid>';
const resendId = '9b0d6a52-6f1e-4d3a-9a51-0e8d2f6f1a10';

async function setup() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); INSERT INTO auth.users VALUES('${tenant}'),('${other}'),('${admin}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public,auth TO authenticated,anon,service_role;
    CREATE TABLE public.admin_users(id uuid PRIMARY KEY); INSERT INTO public.admin_users VALUES('${admin}'); GRANT SELECT ON public.admin_users TO authenticated;
    CREATE TABLE public.contacts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,name text,company text,email text,
      phone text,status text NOT NULL DEFAULT 'Contato',origin text,produto text,notes text,prospecting_pool boolean NOT NULL DEFAULT false,
      outreach_status text NOT NULL DEFAULT 'unreviewed',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz DEFAULT now());
    ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
    CREATE POLICY owner_contacts ON public.contacts TO authenticated USING(user_id=auth.uid()) WITH CHECK(user_id=auth.uid());
    GRANT ALL ON public.contacts TO authenticated,service_role;
    CREATE TABLE public.activities(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,contact_id uuid,type text,channel text,content text,created_at timestamptz DEFAULT now());
    ALTER TABLE public.activities ADD COLUMN maia_pending_id uuid;
    GRANT ALL ON public.activities TO service_role;
    CREATE TABLE public.tasks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),contact_id uuid,title text,status text,due_date date,assigned_to text,created_at timestamptz DEFAULT now());
    CREATE FUNCTION public.clear_pool() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.prospecting_pool AND NEW.status IS DISTINCT FROM OLD.status AND NEW.status<>'Arquivado' THEN NEW.prospecting_pool:=false; END IF; RETURN NEW; END $$;
    CREATE TRIGGER clear_pool BEFORE UPDATE OF status ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.clear_pool();
    CREATE SCHEMA maia_intake_private;
    CREATE TABLE maia_intake_private.events(user_id uuid,channel text,scope text,event_id text,subject text,contact_id uuid,pending_id uuid,
      PRIMARY KEY(user_id,channel,scope,event_id));
    CREATE FUNCTION maia_intake_private.pending_email(text,text,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"status":"pending"}'::jsonb $$;

    CREATE TABLE maia_intake_private.identities(user_id uuid NOT NULL,channel text NOT NULL,subject text NOT NULL,contact_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,channel,subject));
    CREATE TABLE maia_intake_private.threads(user_id uuid NOT NULL,mailbox text NOT NULL,thread_id text NOT NULL,subject text NOT NULL,PRIMARY KEY(user_id,mailbox,thread_id));
    CREATE TABLE maia_intake_private.interactions(user_id uuid NOT NULL,mailbox text NOT NULL,event_id text NOT NULL,thread_id text NOT NULL,
      subject text NOT NULL,summary text NOT NULL,activity_id uuid NOT NULL REFERENCES public.activities(id),identity_pending boolean NOT NULL,
      PRIMARY KEY(user_id,mailbox,event_id),FOREIGN KEY(user_id,mailbox,thread_id) REFERENCES maia_intake_private.threads(user_id,mailbox,thread_id));
    INSERT INTO public.contacts(id,user_id,name,email,status,origin,produto,prospecting_pool,outreach_status)
      VALUES('${prospect}','${admin}','Barbearia Sintética','dono@barbearia.example.invalid','Arquivado','prospeccao','barberias',true,'contactable');`);
  for (const file of ['20261016052215_email_campaign_observability.sql', '20261017034819_guided_campaign_preparation.sql',
    '20261017160727_brevo_event_receiver.sql', '20261022120000_unified_email_ledger.sql', '20261022130000_account_access_reconciliation.sql']) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  // Reapplying must be harmless.
  await db.exec(await readFile('supabase/migrations/20261022120000_unified_email_ledger.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261022130000_account_access_reconciliation.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261022184326_maia_email_ledger_bridge_v1.sql', 'utf8'));
  await db.exec(`INSERT INTO public.email_provider_connections(id,user_id,name) VALUES('${connection}','${admin}','Brevo');
    INSERT INTO public.email_campaigns(id,user_id,name,product,provider,sender_email,subject,audience_basis,status)
      VALUES('${campaign}','${admin}','Prospecção sintética','barberias','brevo','sender@example.invalid','Personalizado','individual_review','completed');
    INSERT INTO public.email_campaign_recipients(id,campaign_id,user_id,contact_id,email_snapshot,review_note,provider_message_id)
      VALUES('${recipient}','${campaign}','${admin}','${prospect}','dono@barbearia.example.invalid','Revisão sintética','${brevoId}');`);
  await db.exec(await readFile('supabase/migrations/20261102203246_guard_email_ledger_bindings_20261102183000.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261102203246_guard_email_ledger_bindings_20261102183000.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261102203544_campaign_followup_review_20261102183500.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261202190000_account_activation_stage.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261202190000_account_activation_stage.sql', 'utf8'));
  const deliveryEvidence = await readFile('supabase/migrations/20261214163403_email_summary_delivery_evidence.sql', 'utf8');
  await db.exec(deliveryEvidence);
  await db.exec(deliveryEvidence);
  const latestEvidence = await readFile('supabase/migrations/20261216015750_latest_email_delivery_evidence.sql', 'utf8');
  await db.exec(latestEvidence);
  await db.exec(latestEvidence);
  const service = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => {
    await db.exec('SET ROLE service_role');
    try { return await db.query<T>(sql, args); } finally { await db.exec('RESET ROLE'); }
  };
  const asUser = async <T = Record<string, unknown>>(user: string, sql: string, args: unknown[] = []) => {
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${user}',false)`);
    try { return await db.query<T>(sql, args); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false)`); }
  };
  return { db, service, asUser };
}

const prospectMessage = {
  provider: 'brevo', provider_message_id: brevoId, category: 'prospeccao', source_key: 'prospeccao.barberias.lote-sintetico',
  product: 'barberias', campaign_id: campaign, recipient_id: recipient, address: 'Dono@Barbearia.example.invalid',
  from_address: 'sender@example.invalid', reply_to: 'suporte@example.invalid', subject: 'Uma pergunta sobre a agenda da Sintética',
  summary: 'Abordagem individual: pergunta como organizam os horários e apresenta o Barberias.',
  body_html: '<p>Olá</p>', sent_at: '2026-10-16T12:00:00Z', contact_id: prospect,
};

test('follow-up preparation has an authenticated read-only review contract', async () => {
  const { db } = await setup();
  try {
    assert.equal((await db.query<{ ready: boolean }>("SELECT to_regprocedure('public.review_email_campaign_followup(uuid,integer)') IS NOT NULL ready")).rows[0].ready, true);
  } finally { await db.close(); }
});

test('follow-up wait starts at confirmed delivery, not the earlier send', async () => {
  const { db, service, asUser } = await setup();
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS public.payment_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),contact_id uuid,user_id uuid,product text,status text,net_amount numeric);`);
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    await db.exec(`UPDATE public.email_messages SET sent_at=now()-interval '10 days',delivered_at=now()-interval '2 days',status='delivered'`);
    const result = await asUser<{ r: { recipients: { reasons: string[] }[] } }>(admin,
      'SELECT public.review_email_campaign_followup($1,168) r', [campaign]);
    assert.ok(result.rows[0].r.recipients[0].reasons.includes('Intervalo ainda não cumprido'));
  } finally { await db.close(); }
});

test('follow-up review recognizes delivered cross-owner bridge, stops trials, replies, failures and paid accounts without writes', async () => {
  const { db, service, asUser } = await setup();
  type Review = { mode: string; executor_available: boolean; recipients: { reasons: string[] }[] };
  const review = async (actor = admin, wait: number | null = 1) => (await asUser<{ r: Review }>(actor, 'SELECT public.review_email_campaign_followup($1,$2) r', [campaign, wait])).rows[0].r;
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS public.payment_transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),contact_id uuid,user_id uuid,product text,status text,net_amount numeric);`);
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    await service('SELECT public.crm_apply_email_event($1,$2,$3,$4,$5,$6::timestamptz)', ['brevo', brevoId, 'delivered', 'delivered', 'delivery', '2026-10-16T12:01:00Z']);
    assert.deepEqual((await review()).recipients[0].reasons, []);
    assert.equal((await review()).executor_available, false);
    assert.ok((await review(admin, null)).recipients[0].reasons.includes('Intervalo não definido'));
    await assert.rejects(review(other));
    await assert.rejects(review(admin, 0));
    await db.query(`INSERT INTO public.email_provider_suppressions(connection_id,address_key,reason,last_event_at) VALUES($1,public.brevo_address_key($1,$2),'unsubscribed',now())`, [connection, 'dono@barbearia.example.invalid']);
    assert.ok((await review()).recipients[0].reasons.includes('Supressão do provedor'));
    await db.exec('DELETE FROM public.email_provider_suppressions');
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, provider_message_id: '<duplicate-step@example.invalid>', sent_at: '2026-10-17T12:00:00Z', recipient_id: null, campaign_id: null })]);
    assert.ok((await review()).recipients[0].reasons.includes('Outra abordagem já registrada; revisar duplicidade'));
    await db.query('DELETE FROM public.email_messages WHERE provider_message_id=$1', ['duplicate-step@example.invalid']);
    for (const [column, value, reason] of [['account_status','trial_encerrado','Conta já cadastrada no produto'], ['status','Cliente','Relacionamento não é prospecção fria'], ['outreach_status','blocked','Contato sem revisão ou bloqueado']] as const) {
      await db.query(`UPDATE public.contacts SET ${column}=$1 WHERE id=$2`, [value, prospect]);
      assert.ok((await review()).recipients[0].reasons.includes(reason));
      await db.query(`UPDATE public.contacts SET ${column}=$1 WHERE id=$2`, [column === 'account_status' ? null : column === 'status' ? 'Arquivado' : 'contactable', prospect]);
    }
    await db.query(`INSERT INTO public.payment_transactions(contact_id,user_id,product,status,net_amount) VALUES($1,$2,'barberias','paid',49)`, [prospect, tenant]);
    assert.ok((await review()).recipients[0].reasons.includes('Pagamento registrado'));
    await db.exec('DELETE FROM public.payment_transactions');
    await service('SELECT public.crm_apply_email_event($1,$2,$3,$4,$5,$6::timestamptz)', ['brevo', brevoId, 'soft_bounced', 'soft_bounce', 'soft', '2026-10-17T12:00:00Z']);
    assert.ok((await review()).recipients[0].reasons.includes('Falha de entrega; revisar endereço'));
    await service('SELECT public.maia_email_reply_record($1,$2,$3,$4,$5,$6::timestamptz)', ['dono@barbearia.example.invalid', [brevoId], '<reply-stop@example.invalid>', 'Re: Synthetic', 'Não tenho interesse.', '2026-10-18T12:00:00Z']);
    assert.ok((await review()).recipients[0].reasons.includes('Resposta recebida; atendimento deve revisar'));
    assert.equal((await db.query('SELECT 1 FROM public.email_campaigns')).rows.length, 1);
    assert.equal((await db.query('SELECT 1 FROM public.email_messages')).rows.length, 2);
  } finally { await db.close(); }
});

test('campaign deletion preserves linked messages and clears both nullable references', async () => {
  const { db, service } = await setup();
  try {
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    const before = (await db.query('SELECT id,user_id,contact_id,address,product,subject,summary FROM public.email_messages')).rows;
    await db.query('DELETE FROM public.email_campaigns WHERE id=$1', [campaign]);
    assert.equal((await db.query('SELECT id FROM public.email_campaigns')).rows.length, 0);
    assert.equal((await db.query('SELECT id FROM public.email_campaign_recipients')).rows.length, 0);
    assert.deepEqual((await db.query('SELECT id,user_id,contact_id,address,product,subject,summary FROM public.email_messages')).rows, before);
    assert.deepEqual((await db.query('SELECT campaign_id,recipient_id FROM public.email_messages')).rows, [{ campaign_id: null, recipient_id: null }]);
  } finally { await db.close(); }
});

test('recipient deletion preserves the message campaign and exact replay can no longer restore the deleted recipient', async () => {
  const { db, service } = await setup();
  try {
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    const id = (await db.query<{ id: string }>('SELECT id FROM public.email_messages')).rows[0].id;
    await db.query('DELETE FROM public.email_campaign_recipients WHERE id=$1', [recipient]);
    assert.deepEqual((await db.query('SELECT id,campaign_id,recipient_id FROM public.email_messages')).rows,
      [{ id, campaign_id: campaign, recipient_id: null }]);
    await assert.rejects(service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]), /recipient\/campaign binding conflict/);
    const detached = { ...prospectMessage, recipient_id: null };
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(detached)]);
    assert.deepEqual((await db.query('SELECT id,campaign_id,recipient_id FROM public.email_messages')).rows,
      [{ id, campaign_id: campaign, recipient_id: null }]);
  } finally { await db.close(); }
});

test('manual unlink and crossbinding fail even inside another trigger, while exact replay remains idempotent', async () => {
  const { db, service, asUser } = await setup();
  try {
    const record = () => service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    await record();
    const before = (await db.query<{ id: string }>('SELECT * FROM public.email_messages')).rows;
    await assert.rejects(db.exec('UPDATE public.email_messages SET campaign_id=NULL'), /recipient\/campaign binding conflict/);
    await db.exec(`CREATE FUNCTION public.probe_nested_unlink() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      UPDATE public.email_messages SET campaign_id=NULL; RETURN NEW; END $$;
      CREATE TRIGGER probe_nested_unlink AFTER UPDATE OF notes ON public.contacts
        FOR EACH ROW EXECUTE FUNCTION public.probe_nested_unlink();`);
    await assert.rejects(db.query('UPDATE public.contacts SET notes=$1 WHERE id=$2', ['Synthetic', prospect]), /recipient\/campaign binding conflict/);
    await db.exec('DROP TRIGGER probe_nested_unlink ON public.contacts; DROP FUNCTION public.probe_nested_unlink()');
    const anotherCampaign = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const anotherRecipient = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    await db.query(`INSERT INTO public.email_campaigns(id,user_id,name,product,provider,sender_email,subject,audience_basis)
      VALUES($1,$2,'Other synthetic campaign','barberias','brevo','sender@example.invalid','Synthetic','individual_review')`, [anotherCampaign, admin]);
    await db.query(`INSERT INTO public.email_campaign_recipients(id,campaign_id,user_id,contact_id,email_snapshot,review_note)
      VALUES($1,$2,$3,$4,'dono@barbearia.example.invalid','Synthetic')`, [anotherRecipient, anotherCampaign, admin, prospect]);
    await assert.rejects(db.query('UPDATE public.email_messages SET recipient_id=$1', [anotherRecipient]), /recipient\/campaign binding conflict/);
    await assert.rejects(db.query('UPDATE public.email_messages SET campaign_id=$1', [anotherCampaign]), /recipient\/campaign binding conflict/);
    await assert.rejects(db.query("UPDATE public.email_messages SET product='viajeki'"), /campaign\/contact binding conflict/);
    await assert.rejects(db.query('UPDATE public.email_messages SET user_id=$1', [other]), /ledger\/contact binding conflict/);
    await assert.rejects(asUser(other, 'DELETE FROM public.email_campaigns WHERE id=$1', [campaign]));
    await record();
    assert.deepEqual((await db.query('SELECT * FROM public.email_messages')).rows, before);
    await db.query('DELETE FROM public.email_campaigns WHERE id=$1', [campaign]);
    await assert.rejects(record(), /campaign\/contact binding conflict/);
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, campaign_id: null, recipient_id: null })]);
    assert.deepEqual((await db.query('SELECT id,campaign_id,recipient_id FROM public.email_messages')).rows,
      [{ id: before[0].id, campaign_id: null, recipient_id: null }]);
    assert.equal((await asUser(admin, 'SELECT id FROM public.email_messages')).rows.length, 1);
    assert.equal((await asUser(other, 'SELECT id FROM public.email_messages')).rows.length, 0);
  } finally { await db.close(); }
});

test('outbound linkage preserves the technical tenant bridge but rejects a foreign campaign owner', async () => {
  const { db, service, asUser } = await setup();
  try {
    // The canonical prospect belongs to admin, while the ledger intentionally belongs to Maia.
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    const owners = (await db.query<{ user_id: string; contact_owner: string }>('SELECT m.user_id,c.user_id contact_owner FROM public.email_messages m JOIN public.contacts c ON c.id=m.contact_id')).rows[0];
    assert.deepEqual(owners, { user_id: tenant, contact_owner: admin });
    const audit = await db.query<{ category: string; approved_bridge_shape: number; requires_review: number }>(await readFile('scripts/audit-email-ledger-bindings.sql', 'utf8'));
    assert.equal(audit.rows[0].category, 'prospeccao');
    assert.equal(Number(audit.rows[0].approved_bridge_shape), 1);
    assert.equal(Number(audit.rows[0].requires_review), 0);
    const foreignCampaign = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await db.query(`INSERT INTO public.email_campaigns(id,user_id,name,product,provider,sender_email,subject,audience_basis) VALUES($1,$2,'Synthetic foreign','barberias','brevo','sender@example.invalid','Synthetic','individual_review')`, [foreignCampaign, other]);
    await assert.rejects(service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, provider_message_id: '<foreign-campaign@example.invalid>', campaign_id: foreignCampaign, recipient_id: null })]), /campaign\/contact binding conflict/);
    await assert.rejects(service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, provider_message_id: '<wrong-recipient@example.invalid>', campaign_id: null })]), /recipient\/campaign binding conflict/);
    assert.equal((await db.query('SELECT id FROM public.email_messages')).rows.length, 1);
    // Existing administrator visibility is deliberate; no RLS policy is widened.
    const visible = await asUser(admin, 'SELECT id FROM public.email_messages');
    assert.equal(visible.rows.length, 1);
    assert.equal((await asUser(other, 'SELECT id FROM public.email_messages')).rows.length, 0);
    await assert.rejects(service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, provider_message_id: '<replay-binding@example.invalid>', campaign_id: null, recipient_id: null })]).then(async () => {
      await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, provider_message_id: '<replay-binding@example.invalid>', campaign_id: foreignCampaign, recipient_id: null })]);
    }), /campaign\/contact binding conflict/);
  } finally { await db.close(); }
});

test('restricted Maia ledger bridge requires admitted identity and registered interaction', async () => {
  const { db, service, asUser } = await setup();
  const sender = 'dono@barbearia.example.invalid';
  const mailbox = 'support@example.invalid';
  const thread = 'thread-fixture';
  const event = 'message-fixture';
  const summary = 'Solicitou informações sobre o produto.';
  const context = (senderValue: string, eventValue: string, references: string[]) => service<{ r: Record<string, unknown> }>(
    'SELECT public.maia_email_ledger_context_v1($1,$2,$3,$4,$5) r', [senderValue, mailbox, thread, eventValue, references]);
  const replyArgs = [sender, mailbox, thread, event, [brevoId], '<fixture-reply@example.invalid>', 'Re: agenda', summary, '2026-10-17T10:00:00Z'];
  const replySql = 'SELECT public.maia_email_ledger_reply_v1($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz) r';
  try {
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]);
    await assert.rejects(context(sender, event, [brevoId]), /ledger scope not authorized/);
    await service('SELECT public.maia_contact_intake($1,$2,$3,$4)', ['email', sender, mailbox, event]);
    const found = (await context(sender, event, [brevoId])).rows[0].r;
    assert.equal(found.status, 'found');
    assert.equal(found.match, 'thread');
    assert.equal(JSON.stringify(found).includes('<p>'), false);
    assert.equal((await context(sender, event, ['<missing@example.invalid>'])).rows[0].r.status, 'unknown');
    await assert.rejects(context('outro@example.invalid', event, [brevoId]), /ledger scope not authorized/);
    const otherContact = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    await db.query('INSERT INTO public.contacts(id,user_id,name,email) VALUES($1,$2,$3,$4)', [otherContact, admin, 'Contato sintético', 'outro@example.invalid']);
    const otherMessage = { ...prospectMessage, provider_message_id: '<other-contact@example.invalid>', address: 'outro@example.invalid', contact_id: otherContact, campaign_id: null, recipient_id: null };
    await service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(otherMessage)]);
    assert.equal((await context(sender, event, ['<other-contact@example.invalid>'])).rows[0].r.status, 'unknown');
    await assert.rejects(asUser(admin, 'SELECT public.maia_email_ledger_context_v1($1,$2,$3,$4,$5)', [sender, mailbox, thread, event, [brevoId]]));
    await assert.rejects(service(replySql, replyArgs), /successful interaction required/);
    const activityId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await db.query('INSERT INTO public.activities(id,user_id,contact_id,type,channel,content) VALUES($1,$2,$3,$4,$5,$6)', [activityId, tenant, prospect, 'note', 'email', summary]);
    await db.query('INSERT INTO maia_intake_private.threads VALUES($1,$2,$3,$4)', [tenant, mailbox, thread, sender]);
    await db.query('INSERT INTO maia_intake_private.interactions VALUES($1,$2,$3,$4,$5,$6,$7,false)', [tenant, mailbox, event, thread, sender, summary, activityId]);
    const first = (await service<{ r: { status: string } }>(replySql, replyArgs)).rows[0].r;
    assert.equal(first.status, 'recorded');
    assert.equal((await service<{ r: { status: string } }>(replySql, replyArgs)).rows[0].r.status, 'duplicate');
    const messages = await db.query<{ direction: string; in_reply_to_message_id: string | null }>("SELECT direction,in_reply_to_message_id FROM public.email_messages WHERE rfc_message_id=$1", [replyArgs[5]]);
    assert.equal(messages.rows.length, 1);
    assert.equal(messages.rows[0].direction, 'inbound');
    assert.ok(messages.rows[0].in_reply_to_message_id);
    await assert.rejects(service(replySql, [...replyArgs.slice(0, 6), 'Outra resposta', ...replyArgs.slice(7)]), /immutable ledger reply conflict/);
    const otherEvent = 'message-without-reference';
    const otherActivity = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await service('SELECT public.maia_contact_intake($1,$2,$3,$4)', ['email', sender, mailbox, otherEvent]);
    await db.query('INSERT INTO public.activities(id,user_id,contact_id,type,channel,content) VALUES($1,$2,$3,$4,$5,$6)', [otherActivity, tenant, prospect, 'note', 'email', summary]);
    await db.query('INSERT INTO maia_intake_private.interactions VALUES($1,$2,$3,$4,$5,$6,$7,false)', [tenant, mailbox, otherEvent, thread, sender, summary, otherActivity]);
    const unmatched = [sender, mailbox, thread, otherEvent, [], '<unmatched@example.invalid>', 'Sem referência', summary, '2026-10-17T10:00:00Z'];
    assert.equal((await service<{ r: { status: string } }>(replySql, unmatched)).rows[0].r.status, 'unmatched');
    assert.equal((await service<{ r: { status: string } }>(replySql, unmatched)).rows[0].r.status, 'unmatched');
    assert.equal((await db.query('SELECT 1 FROM public.email_messages WHERE rfc_message_id=$1', [unmatched[5]])).rows.length, 0);
    await assert.rejects(service(replySql, [...unmatched.slice(0, 4), [brevoId], ...unmatched.slice(5)]), /immutable ledger reply conflict/);
  } finally { await db.close(); }
});

test('ledger records prospecting, mirrors Brevo events, binds identity and gives Maia the thread context', async (t) => {
  const { db, service, asUser } = await setup();
  try {
    await t.test('outbound prospect is recorded once with RFC id and identity binding', async () => {
      const first = await service<{ r: { message_id: string; contact_id: string } }>('SELECT public.crm_record_outbound_email($1::jsonb) r', [JSON.stringify(prospectMessage)]);
      const again = await service<{ r: { message_id: string } }>('SELECT public.crm_record_outbound_email($1::jsonb) r', [JSON.stringify(prospectMessage)]);
      assert.equal(first.rows[0].r.message_id, again.rows[0].r.message_id);
      assert.equal(first.rows[0].r.contact_id, prospect);
      const row = (await db.query<{ rfc_message_id: string; provider_message_id: string; status: string }>('SELECT rfc_message_id,provider_message_id,status FROM public.email_messages')).rows;
      assert.equal(row.length, 1);
      assert.equal(row[0].rfc_message_id, brevoId);
      assert.equal(row[0].provider_message_id, brevoId.slice(1, -1));
      assert.equal(row[0].status, 'accepted');
      const bound = await db.query('SELECT contact_id FROM maia_intake_private.identities WHERE subject=$1', ['dono@barbearia.example.invalid']);
      assert.equal(bound.rows.length, 1);
    });

    await t.test('legacy Maia intake reuses the admin-owned prospect and rejects unrelated ownership', async () => {
      const args = ['email', 'dono@barbearia.example.invalid', 'support@example.invalid', 'mail-1'];
      const intake = await service<{ r: { contact_id: string } }>('SELECT public.maia_contact_intake($1,$2,$3,$4) r', args);
      assert.equal(intake.rows[0].r.contact_id, prospect);
      const replay = await service<{ r: { contact_id: string } }>('SELECT public.maia_contact_intake($1,$2,$3,$4) r', args);
      assert.equal(replay.rows[0].r.contact_id, prospect);
      assert.equal((await db.query(`SELECT 1 FROM public.contacts WHERE email='dono@barbearia.example.invalid'`)).rows.length, 1);
      await db.exec(`UPDATE public.contacts SET user_id='${other}' WHERE id='${prospect}'`);
      const refused = await service<{ r: { status: string } }>('SELECT public.maia_contact_intake($1,$2,$3,$4) r', args);
      assert.equal(refused.rows[0].r.status, 'pending');
      await assert.rejects(service('SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify({ ...prospectMessage, provider_message_id: '<unrelated@example.invalid>' })]));
      await db.exec(`UPDATE public.contacts SET user_id='${admin}' WHERE id='${prospect}'`);
    });

    await t.test('webhook inbox events update ledger status forward only and keep campaign metrics', async () => {
      const ingest = (event: string, ts: number) => service('SELECT public.ingest_brevo_events($1,$2::jsonb)', [connection,
        JSON.stringify([normalizeBrevoEvent({ event, email: 'dono@barbearia.example.invalid', 'message-id': brevoId, ts_event: ts })])]);
      await ingest('request', 1760616000);
      await ingest('delivered', 1760616010);
      await ingest('delivered', 1760616010);
      await ingest('opened', 1760616100);
      await ingest('deferred', 1760616200);
      const m = (await db.query<{ status: string; delivered_at: string | null; opened_at: string | null }>('SELECT status,delivered_at,opened_at FROM public.email_messages')).rows[0];
      assert.equal(m.status, 'opened');
      assert.ok(m.delivered_at && m.opened_at);
      assert.equal((await db.query('SELECT 1 FROM public.email_message_events')).rows.length, 4);
      assert.equal((await db.query('SELECT 1 FROM public.email_campaign_events')).rows.length, 4);
    });

    await t.test('anonymized click is attributed only by a unique recent subject', async () => {
      const matched = await service<{ n: number }>('SELECT public.crm_apply_brevo_anonymized_events($1,$2::jsonb) n', [connection, JSON.stringify([
        { subject: prospectMessage.subject, event_type: 'clicked', provider_type: 'click', occurred_at: '2026-10-16T13:00:00Z', event_key: 'a'.repeat(64) },
        { subject: 'Assunto que não existe', event_type: 'opened', provider_type: 'opened', occurred_at: '2026-10-16T13:00:00Z', event_key: 'b'.repeat(64) },
      ])]);
      assert.equal(matched.rows[0].n, 1);
      assert.equal((await db.query<{ status: string }>('SELECT status FROM public.email_messages')).rows[0].status, 'clicked');
    });

    await t.test('Maia context matches the thread by In-Reply-To and never exposes bodies', async () => {
      const ctx = (await service<{ c: Record<string, unknown> }>('SELECT public.maia_email_context($1,$2) c', ['dono@barbearia.example.invalid', [brevoId]])).rows[0].c;
      assert.equal(ctx.status, 'found');
      assert.equal(ctx.match, 'thread');
      assert.equal((ctx.replying_to as { subject: string }).subject, prospectMessage.subject);
      assert.equal(JSON.stringify(ctx).includes('<p>'), false);
      const unknown = (await service<{ c: { status: string } }>('SELECT public.maia_email_context($1,NULL) c', ['nobody@example.invalid'])).rows[0].c;
      assert.equal(unknown.status, 'unknown');
    });

    await t.test('reply marks replied on message and campaign, is idempotent', async () => {
      const args = ['dono@barbearia.example.invalid', [brevoId], '<reply-1@mail.example.invalid>', 'Re: agenda', 'Respondeu que tem interesse em testar.', '2026-10-17T10:00:00Z'];
      const r = (await service<{ r: { status: string; match: string } }>('SELECT public.maia_email_reply_record($1,$2,$3,$4,$5,$6::timestamptz) r', args)).rows[0].r;
      assert.equal(r.status, 'recorded'); assert.equal(r.match, 'thread');
      assert.equal((await service<{ r: { status: string } }>('SELECT public.maia_email_reply_record($1,$2,$3,$4,$5,$6::timestamptz) r', args)).rows[0].r.status, 'duplicate');
      const out = (await db.query<{ status: string; replied_at: string | null }>(`SELECT status,replied_at FROM public.email_messages WHERE direction='outbound'`)).rows[0];
      assert.equal(out.status, 'replied'); assert.ok(out.replied_at);
      assert.equal((await db.query(`SELECT 1 FROM public.email_campaign_events WHERE event_type='replied'`)).rows.length, 1);
      await assert.rejects(service('SELECT public.maia_email_reply_record($1,$2,$3,$4,$5,$6::timestamptz)',
        ['dono@barbearia.example.invalid', [], '<reply-2@mail.example.invalid>', 'Re', 'Meu cartão 4111 1111 1111 1111', '2026-10-17T10:00:00Z']));
    });

    await t.test('hard bounce blocks outreach', async () => {
      await service('SELECT public.crm_apply_email_event($1,$2,$3,$4,$5,$6::timestamptz)', ['brevo', brevoId, 'bounced', 'hard_bounce', 'hb-1', '2026-10-18T10:00:00Z']);
      assert.equal((await db.query<{ outreach_status: string }>(`SELECT outreach_status FROM public.contacts WHERE id='${prospect}'`)).rows[0].outreach_status, 'blocked');
    });

    await t.test('Resend trial e-mail creates a Lead with account status; unknown customer e-mail is ignored', async () => {
      const record = { category: 'automacao', source_key: 'barberias.trial.inicio', product: 'barberias', subject: 'Bem-vindo ao Barberias — Nova',
        summary: 'Boas-vindas ao teste grátis.', sent_at: '2026-10-19T14:00:00Z', rfc_message_id: '<abc@resend.example.invalid>',
        contact: { name: 'Nova', company: 'Nova', status: 'Lead', origin: 'cadastro', product: 'barberias', account_status: 'trial', promote_status: 'Lead' } };
      const sent = { email_id: resendId, address: 'novo@dono.example.invalid', event_type: 'accepted', provider_event_type: 'email.sent', event_key: 'msg_1', occurred_at: '2026-10-19T14:00:00Z', record };
      await service('SELECT public.crm_ingest_resend_event($1::jsonb)', [JSON.stringify(sent)]);
      await service('SELECT public.crm_ingest_resend_event($1::jsonb)', [JSON.stringify({ ...sent, event_type: 'delivered', provider_event_type: 'email.delivered', event_key: 'msg_2', occurred_at: '2026-10-19T14:00:05Z' })]);
      const c = (await db.query<{ status: string; account_status: string; origin: string }>(`SELECT status,account_status,origin FROM public.contacts WHERE email='novo@dono.example.invalid'`)).rows;
      assert.deepEqual(c, [{ status: 'Lead', account_status: 'trial', origin: 'cadastro' }]);
      assert.equal((await db.query<{ status: string }>(`SELECT status FROM public.email_messages WHERE provider='resend'`)).rows[0].status, 'delivered');
      const ignored = await service<{ r: { status: string } }>('SELECT public.crm_ingest_resend_event($1::jsonb) r', [JSON.stringify({ email_id: '1b0d6a52-6f1e-4d3a-9a51-0e8d2f6f1a11', address: 'cliente@final.example.invalid', event_type: 'accepted', event_key: 'msg_3', occurred_at: '2026-10-19T14:00:00Z' })]);
      assert.equal(ignored.rows[0].r.status, 'ignored');
      assert.equal((await db.query(`SELECT 1 FROM public.contacts WHERE email='cliente@final.example.invalid'`)).rows.length, 0);
      // A later stage advances the account; a late earlier-stage e-mail never regresses it.
      await service('SELECT public.crm_ingest_resend_event($1::jsonb)', [JSON.stringify({ ...sent, email_id: '2b0d6a52-6f1e-4d3a-9a51-0e8d2f6f1a12', event_key: 'msg_4',
        record: { ...record, source_key: 'barberias.trial.encerrado', rfc_message_id: '<def@resend.example.invalid>', contact: { ...record.contact, account_status: 'trial_encerrado' } } })]);
      await service('SELECT public.crm_ingest_resend_event($1::jsonb)', [JSON.stringify({ ...sent, email_id: '3b0d6a52-6f1e-4d3a-9a51-0e8d2f6f1a13', event_key: 'msg_5',
        record: { ...record, source_key: 'barberias.trial.meio', rfc_message_id: '<ghi@resend.example.invalid>' } })]);
      assert.equal((await db.query<{ account_status: string }>(`SELECT account_status FROM public.contacts WHERE email='novo@dono.example.invalid'`)).rows[0].account_status, 'trial_encerrado');
    });

    await t.test('account events promote prospects, set lifecycle and deduplicate', async () => {
      const ev = { event_key: 'acc-1', event: 'account.created', occurred_at: '2026-10-20T10:00:00Z', product: 'barberias', account_ref: 'shop-1',
        account_name: 'Barbearia Sintética', owner_email: 'dono@barbearia.example.invalid' };
      await service('SELECT public.crm_ingest_account_event($1::jsonb)', [JSON.stringify(ev)]);
      assert.equal((await service<{ r: { status: string } }>('SELECT public.crm_ingest_account_event($1::jsonb) r', [JSON.stringify(ev)])).rows[0].r.status, 'duplicate');
      let c = (await db.query<{ status: string; account_status: string; prospecting_pool: boolean }>(`SELECT status,account_status,prospecting_pool FROM public.contacts WHERE id='${prospect}'`)).rows[0];
      assert.deepEqual(c, { status: 'Lead', account_status: 'trial', prospecting_pool: false });
      await service('SELECT public.crm_ingest_account_event($1::jsonb)', [JSON.stringify({ ...ev, event_key: 'acc-2', event: 'subscription.active' })]);
      c = (await db.query<{ status: string; account_status: string; prospecting_pool: boolean }>(`SELECT status,account_status,prospecting_pool FROM public.contacts WHERE id='${prospect}'`)).rows[0];
      assert.equal(c.status, 'Cliente'); assert.equal(c.account_status, 'ativo');
      // A late trial e-mail never regresses an active account.
      await service('SELECT public.crm_ingest_resend_event($1::jsonb)', [JSON.stringify({ email_id: '4b0d6a52-6f1e-4d3a-9a51-0e8d2f6f1a14', address: 'dono@barbearia.example.invalid',
        event_type: 'accepted', event_key: 'msg_6', occurred_at: '2026-10-20T11:00:00Z', record: { category: 'automacao', source_key: 'barberias.trial.encerrado',
          subject: 'Seu teste terminou', sent_at: '2026-10-20T11:00:00Z', contact: { account_status: 'trial_encerrado' } } })]);
      assert.equal((await db.query<{ account_status: string }>(`SELECT account_status FROM public.contacts WHERE id='${prospect}'`)).rows[0].account_status, 'ativo');
      assert.ok((await db.query(`SELECT 1 FROM public.activities WHERE channel='sistema'`)).rows.length >= 2);
    });

    await t.test('activation stage only advances and is rebuilt from history', async () => {
      const base = { occurred_at: '2026-10-25T10:00:00Z', product: 'barberias', account_ref: 'shop-act', account_name: 'Ativação sintética', owner_email: 'ativacao@example.invalid' };
      const send = (event_key: string, event: string, occurred_at = base.occurred_at) =>
        service('SELECT public.crm_ingest_account_event($1::jsonb)', [JSON.stringify({ ...base, event_key, event, occurred_at })]);
      const stage = async () => (await db.query<{ account_activation: string | null; account_activation_at: string | null }>(
        `SELECT account_activation, account_activation_at FROM public.contacts WHERE email='ativacao@example.invalid'`)).rows[0];
      await send('act-1', 'account.created');
      assert.equal((await stage()).account_activation, 'cadastrada');
      await send('act-2', 'first_appointment', '2026-10-26T12:00:00Z');
      // A late or re-sent earlier milestone never moves the stage back.
      await send('act-3', 'onboarding.completed', '2026-12-02T12:00:00Z');
      await send('act-4', 'trial.ended', '2026-11-08T12:00:00Z');
      let row = await stage();
      assert.equal(row.account_activation, 'primeira_reserva');
      assert.equal(new Date(row.account_activation_at!).toISOString(), '2026-10-26T12:00:00.000Z');
      // Reapplying the migration rebuilds a lost stage from account_events without regressing others.
      await db.exec(`UPDATE public.contacts SET account_activation = NULL, account_activation_at = NULL WHERE email='ativacao@example.invalid'`);
      await db.exec(await readFile('supabase/migrations/20261202190000_account_activation_stage.sql', 'utf8'));
      row = await stage();
      assert.equal(row.account_activation, 'primeira_reserva');
      assert.equal(new Date(row.account_activation_at!).toISOString(), '2026-10-26T12:00:00.000Z');
      await assert.rejects(db.query(`UPDATE public.contacts SET account_activation = 'outra' WHERE email='ativacao@example.invalid'`));
      // Browser roles cannot call the private helpers.
      await assert.rejects(asUser(tenant, `SELECT crm_ledger_private.activation_rank('cadastrada')`));
    });

    await t.test('gifted/lifetime access is active but never creates a paid customer', async () => {
      const ev = { event_key: 'gifted-1', event: 'account.access_granted', occurred_at: '2026-10-22T07:00:00Z', product: 'barberias', account_ref: 'gifted-shop',
        account_name: 'Cortesia sintética', owner_email: 'cortesia@example.invalid' };
      await service('SELECT public.crm_ingest_account_event($1::jsonb)', [JSON.stringify(ev)]);
      const row = (await db.query<{ status: string; account_status: string }>(`SELECT status,account_status FROM public.contacts WHERE email='cortesia@example.invalid'`)).rows[0];
      assert.equal(row.account_status, 'ativo');
      assert.equal(row.status, 'Lead');
      await service('SELECT public.crm_ingest_account_event($1::jsonb)', [JSON.stringify({ ...ev, event_key: 'gifted-2', event: 'account.access_revoked' })]);
      assert.equal((await db.query<{ account_status: string }>(`SELECT account_status FROM public.contacts WHERE email='cortesia@example.invalid'`)).rows[0].account_status, 'cancelado');
    });

    await t.test('browser reads own ledger only and cannot write or call service RPCs', async () => {
      assert.ok((await asUser(tenant, 'SELECT id FROM public.email_messages')).rows.length >= 3);
      assert.equal((await asUser(other, 'SELECT id FROM public.email_messages')).rows.length, 0);
      assert.ok((await asUser(tenant, 'SELECT * FROM public.email_source_summary')).rows.length >= 2);
      assert.equal((await asUser(other, 'SELECT * FROM public.email_source_summary')).rows.length, 0);
      await assert.rejects(asUser(tenant, `UPDATE public.email_messages SET status='replied'`));
      await assert.rejects(asUser(tenant, 'SELECT public.crm_record_outbound_email($1::jsonb)', [JSON.stringify(prospectMessage)]));
      await assert.rejects(asUser(tenant, 'SELECT public.maia_email_context($1,NULL)', ['dono@barbearia.example.invalid']));
    });
  } finally {
    await db.close();
  }
});

test('o resumo por origem separa recibo, devolução e agendamento, com o acesso original', async () => {
  const { db, asUser } = await setup();
  try {
    await db.exec(`INSERT INTO public.email_messages(user_id, contact_id, direction, provider, category, source_key, product,
        address, subject, status, sent_at, delivered_at, bounced_at, opened_at)
      SELECT '${tenant}', '${prospect}', direction, 'mailbox', 'prospeccao', 'teste.recibos', 'barberias',
        'dono@barbearia.example.invalid', 'Teste', status, now()+delay, delivered, bounced, opened
      FROM (VALUES
        ('outbound','opened',   interval '-1 day', null, now(), now()),
        ('outbound','delivered',interval '-1 day', now(), null, null),
        ('outbound','clicked',  interval '-1 day', now(), now()-interval '1 hour', null),
        ('outbound','opened',   interval '-1 day', now(), now(), now()),
        ('outbound','replied',  interval '-1 day', null, null, null),
        ('outbound','soft_bounced', interval '-1 day', null, null, null),
        ('outbound','failed',interval '-1 day', now(), null, null),
        ('outbound','deferred',interval '-1 day', null, null, null),
        ('outbound','scheduled', interval '-1 day', null, null, null),
        ('outbound','accepted', interval '1 day', null, null, null),
        ('inbound','received', interval '-1 day', null, null, null)
      ) AS t(direction,status,delay,delivered,bounced,opened);`);
    const query = "SELECT sent::int, delivered::int, failed::int, opened::int, replied::int FROM public.email_source_summary WHERE source_key='teste.recibos'";
    assert.deepEqual((await asUser(tenant,query)).rows, [{sent:8, delivered:3, failed:4, opened:2, replied:1}]);
    assert.equal((await asUser(other,query)).rows.length, 0);
    assert.equal((await db.query<{ok:boolean}>("SELECT NOT has_table_privilege('anon', 'public.email_source_summary', 'SELECT') AS ok")).rows[0].ok,true);
  } finally { await db.close(); }
});

test('o último recibo ou erro efetivo vale por ocorrência sem apagar a primeira data nem misturar contas', async () => {
  const { db, asUser } = await setup();
  try {
    const { rows: [{ id }] } = await db.query<{id:string}>(`INSERT INTO public.email_messages(user_id, contact_id, direction, provider,
      category, source_key, product, address, subject, status, sent_at)
      VALUES ('${tenant}', '${prospect}', 'outbound', 'mailbox', 'prospeccao', 'teste.ordem', 'barberias',
      'dono@barbearia.example.invalid', 'Teste', 'accepted', '2026-04-01T03:00:00Z') RETURNING id`);
    const query = "select sent::int, delivered::int, failed::int, clicked::int from public.email_source_summary where source_key='teste.ordem'";
    const event = async (type: string, time: number, delivered: number) => {
      const stamp = '2026-04-01T04:00:00.' + String(time).padStart(6,'0') + 'Z';
      await db.query('select crm_ledger_private.apply_event($1,$2,null,$3,$4)', [id, type, type + '-' + time, stamp]);
      assert.deepEqual((await asUser(tenant,query)).rows, [{ sent:1, clicked: type === 'soft_bounced' && time === 1 ? 0 : 1,
        delivered, failed: 1-delivered }]);
      assert.equal((await asUser(other,query)).rows.length, 0);
    };
    await event('soft_bounced', 1, 0);
    await event('clicked', 5, 0);
    await event('delivered', 2, 1);
    await event('soft_bounced', 3, 0);
    await event('delivered', 3, 0);
    await event('delivered', 6, 1);
    await event('soft_bounced', 4, 1);
    await event('soft_bounced', 4, 1); // mesmo evento já aplicado
    await event('bounced', 2, 0);
    await event('delivered', 8, 0);
    await event('unsubscribed', 9, 0);
    const original = await db.query(`select delivered_at='2026-04-01T04:00:00.000002Z' as entrega,
        bounced_at='2026-04-01T04:00:00.000001Z' as falha from public.email_messages where id=$1`, [id]);
    assert.deepEqual(original.rows, [{ entrega:true, falha:true }]);
  } finally { await db.close(); }
});
