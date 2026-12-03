import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { mapAsaasPayment } from '../integrations/n8n/asaas-payment.js';

const loadIntegration = createRequire(import.meta.url);
const { prepare, respond, lookupParameters } = loadIntegration('../integrations/n8n/maia-implementation-response.cjs');
const loadMigration = (name: string) => readFile(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, other, admin, contact, otherContact, milestone, accepted, implementation, otherService] =
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const sender = '5511999999800';

test('implantação: pagamento verificado, importação, replay, atribuição, timeline e aceite são independentes', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE admin_users(id uuid PRIMARY KEY REFERENCES auth.users);
      CREATE TABLE contacts(
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, name text,
        whatsapp text, phone text, email text, documento text, company text, status text, origin text,
        produto text, amount numeric, gateway text, external_id text, closed_at timestamptz,
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE activities(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, contact_id uuid REFERENCES contacts, content text, created_at timestamptz DEFAULT now());
      CREATE TABLE tasks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, contact_id uuid REFERENCES contacts,
        title text, description text, due_date date, status text, priority text, assigned_to text);
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT SELECT ON contacts, admin_users TO authenticated;
      GRANT ALL ON contacts, tasks TO service_role;
      INSERT INTO auth.users VALUES ('${owner}'), ('${other}'), ('${admin}');
      INSERT INTO admin_users VALUES ('${admin}');
      INSERT INTO contacts (id, user_id, status, whatsapp, email) VALUES
        ('${contact}', '${owner}', 'Cliente', '${sender}', 'owner@example.test'),
        ('${otherContact}', '${other}', 'Cliente', '${sender}', 'other@example.test');
      INSERT INTO activities(id,user_id,contact_id,content,created_at) VALUES
        ('${milestone}', '${owner}', '${contact}', 'Controle técnico privado', '2026-11-24'),
        ('${accepted}', '${owner}', '${contact}', 'Aceite por escrito simulado', '2026-12-10');
    `);
    for (const filename of [
      '20260926005113_create_payment_transactions',
      '20260926195414_idempotent_web_onboarding',
      '20260926205500_route_web_onboarding_to_maia',
      '20261203172023_track_service_implementations',
      '20261203172023_track_service_implementations',
    ]) await db.exec(await loadMigration(filename));

    async function as(role: string, user = '') {
      await db.exec(`RESET ROLE; SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${user}', false);`);
    }
    type Result = Record<string, unknown> | number | null;
    async function query(sql: string, params: unknown[] = []) {
      return (await db.query<{ value: Result }>(sql, params)).rows[0]?.value;
    }
    async function pay(externalId: string, description: string, subscription?: string) {
      const mapped = mapAsaasPayment(
        { value: 50, status: 'RECEIVED', description, subscription, paymentDate: '2026-11-24' },
        { external_id: externalId, event: 'PAYMENT_RECEIVED' },
        { name: 'Loja fictícia', email: 'owner@example.test' },
      );
      return await query(`SELECT ingest_payment_with_onboarding($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,null,null,null) AS value`,
        [owner, mapped.gateway, mapped.external_id, mapped.status, mapped.valor, mapped.refunded_amount, mapped.moeda,
          mapped.produto, mapped.data, mapped.nome, mapped.email]) as Record<string, unknown>;
    }
    const setupDescription = 'Cobrança gerada automaticamente a partir de Pix recebido';
    await as('service_role');
    const setup = await pay('test-setup', setupDescription);
    assert.equal((await pay('test-setup', setupDescription)).transaction_id, setup.transaction_id);
    const monthly = await pay('test-monthly', 'Mensalidade fictícia', 'test-subscription');
    assert.notEqual(monthly.transaction_id, setup.transaction_id);
    assert.equal(setup.onboarding_task_id, undefined);
    assert.equal(monthly.onboarding_task_id, undefined);
    const lookup = (boundContact = contact, verifiedSender = sender) =>
      query('SELECT lookup_customer_implementation($1,$2,$3) AS value', [owner, verifiedSender, boundContact]);
    assert.deepEqual(await lookup(), { estado: 'sem_andamento' });

    function record(overrides: Record<string, unknown> = {}) {
      const request = { id: implementation, contact, contract: 'ref-implantacao', service: 'Atendente de IA',
        payment: setup.transaction_id, agent: 'hermes-tecnico', current: 0, request: id(10), stage: 2,
        summary: 'Configurando a base.', next: 'Conectar ferramentas.', evidence: 'Referência técnica interna',
        activity: milestone, setup: true, accept: false, ...overrides };
      return query(`SELECT record_implementation_update($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) AS value`, Object.values(request));
    }
    const tech = (revision: number, stage: number, agent = 'hermes-tecnico', receipt = id(11)) =>
      query('SELECT record_technical_implementation($1,$2,$3,$4,$5,$6) AS value',
        [implementation, agent, revision, receipt, stage, 'Evidência técnica que deve ficar interna']);

    await as('anon');
    await assert.rejects(lookup(), /permission denied/);
    await as('authenticated', other);
    await assert.rejects(record(), /Contato indisponível/);
    await as('authenticated', admin);
    await assert.rejects(record({ payment: monthly.transaction_id, setup: false }), /finalidade do pagamento/);
    await assert.rejects(record({ activity: null }), /Transição/);
    await assert.rejects(record({ payment: id(99) }), /Pagamento/);
    assert.equal(await record(), 1);
    assert.equal(await record(), 1);
    await assert.rejects(tech(1, 3), /permission denied/);
    await assert.rejects(db.exec('UPDATE service_implementations SET technical_agent = NULL'), /permission denied/);
    await as('authenticated', other);
    assert.equal(await query('SELECT count(*)::int AS value FROM service_implementation_updates'), 0);
    await as('authenticated', owner);
    assert.equal(await query('SELECT count(*)::int AS value FROM service_implementation_updates'), 1);

    await as('service_role');
    assert.deepEqual(await lookup(), { estado: 'disponivel', servico: 'Atendente de IA', etapa: 2,
      resumo: 'Configurando a base.', proximo_marco: 'Conectar ferramentas.' });
    assert.deepEqual(await lookup(otherContact), { estado: 'confirmacao_necessaria' });
    assert.deepEqual(await lookup(contact, '5511999999801'), { estado: 'confirmacao_necessaria' });
    assert.equal(await tech(1, 3, 'outro-hermes'), null);
    assert.equal(await tech(1, 4), null);
    assert.equal(await tech(1, 3), 2);
    assert.equal(await tech(1, 3), 2);
    assert.equal(await tech(1, 3, 'hermes-tecnico', id(12)), null);
    assert.deepEqual(await lookup(), { estado: 'em_revisao' });
    assert.equal(await tech(2, 4, 'hermes-tecnico', id(12)), 3);
    assert.equal(await tech(3, 5, 'hermes-tecnico', id(13)), null);

    await as('authenticated', owner);
    await assert.rejects(record({ stage: 4, current: 2, request: id(14) }), /atualizado por outra pessoa/);
    await assert.rejects(record({ stage: 5, current: 3, request: id(14), activity: accepted }), /aceite escrito/);
    assert.equal(await record({ stage: 4, current: 3, request: id(14), summary: 'Testes finais com a equipe.', next: 'Retorno e aceite.' }), 4);
    await as('postgres');
    await db.exec(`INSERT INTO activities(user_id,contact_id,content,created_at)
      SELECT '${owner}', '${contact}', 'Nota posterior ' || n, '2026-12-12' FROM generate_series(1,6) n`);
    assert.equal(await query(`SELECT count(*)::int AS value FROM
      (SELECT id FROM activities WHERE contact_id = '${contact}' ORDER BY created_at DESC LIMIT 5) a WHERE a.id = '${milestone}'`), 0);
    await as('service_role');
    assert.deepEqual(await lookup(), { estado: 'disponivel', servico: 'Atendente de IA', etapa: 4,
      resumo: 'Testes finais com a equipe.', proximo_marco: 'Retorno e aceite.' });

    await as('authenticated', owner);
    assert.equal(await record({ stage: 5, current: 4, request: id(15), activity: accepted, accept: true,
      summary: 'Atendimento em operação.', next: 'Suporte pelo canal oficial.' }), 5);
    await assert.rejects(record({ id: otherService, contract: 'outra', request: id(16), stage: 1 }), /unique constraint/);
    assert.equal(await record({ id: otherService, contract: 'outra', request: id(16), stage: 1, payment: null }), 1);

    await as('service_role');
    assert.deepEqual(await lookup(), { estado: 'confirmar_servico' });
    await db.exec(`INSERT INTO contacts(user_id,status,phone) VALUES ('${owner}', 'Lead', '+${sender}')`);
    assert.deepEqual(await lookup(), { estado: 'confirmacao_necessaria' });
    assert.equal(await query('SELECT count(*)::int AS value FROM tasks'), 0);
    assert.equal(await query(`SELECT status AS value FROM contacts WHERE id = '${contact}'`), 'Cliente');
    await as('postgres');
    assert.equal(await query('SELECT count(*)::int AS value FROM payment_transactions'), 2);
  } finally {
    await db.close();
  }
});

test('n8n usa a identidade do transporte, mantém resposta antiga e projeta só campos compartilháveis', () => {
  const run = (source: string, row: object, items: Record<string, object>) =>
    runInNewContext(`(() => { ${source} })()`, {
      $json: row, $: (name: string) => ({ item: { json: items[name] } }),
    })[0].json;
  const clone = (x: unknown) => JSON.parse(JSON.stringify(x));
  const identity = {
    whatsapp: sender, user_id: owner, identity_url: 'https://supplement.test/rest/v1/contacts?select=id',
  };
  const sample = { id: contact, status: 'Cliente', email: 'private@example.test' };
  const input = { 'Validar consulta': identity,
    'Webhook consulta CRM': { body: { escopo: 'implantacao', contact_id: otherContact, phone: '5511980000000', name: 'Terceiro' } } };
  const prepared = run(prepare, { body: [sample] }, input);
  assert.equal(lookupParameters.method, 'POST');
  assert.match(lookupParameters.jsonBody, /implementation_args/);
  assert.equal(prepared.implementation_url, 'https://supplement.test/rest/v1/rpc/lookup_customer_implementation');
  assert.deepEqual(clone(prepared.implementation_args), { p_owner: owner, p_sender: sender, p_contact: contact });
  assert.ok(!prepared.activities_url.includes(contact));
  const items = { 'Preparar continuidade': prepared, 'Buscar atividades recentes': { body: [{ content: 'nota interna' }] },
    'Buscar tarefas abertas': { body: [{ description: 'dado interno' }] } };
  const allowed = { estado: 'disponivel', etapa: 4, servico: 'Atendente', resumo: 'Em teste.', proximo_marco: 'Aceite.' };
  const untrusted = { ...allowed, payment: 'privado', document: 'privado', evidence: 'privado' };
  assert.deepEqual(clone(run(respond, { body: untrusted }, items)), { ok: true, found: true, implementation: allowed });
  assert.deepEqual(clone(run(respond, { body: { estado: 'confirmar_servico', servicos: ['privado'] } }, items)).implementation,
    { estado: 'confirmar_servico' });
  const ambiguous = run(prepare, { body: [sample, { id: otherContact }] }, input);
  const changed = { ...items, 'Preparar continuidade': ambiguous };
  assert.deepEqual(clone(run(respond, { body: untrusted }, changed)), {
    ok: true, found: false, implementation: { estado: 'confirmacao_necessaria' },
  });
  const legacy = run(respond, { statusCode: 404 }, { ...items, 'Preparar continuidade': { ...prepared, lookup: undefined } });
  assert.equal(legacy.contact.status, 'Cliente');
  assert.equal(legacy.recent_activities[0].summary, 'nota interna');
  assert.equal(legacy.implementation.estado, 'indisponivel');
});
