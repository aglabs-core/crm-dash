import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const admin = '10000000-0000-4000-8000-000000000003';
const client = '20000000-0000-4000-8000-000000000001';
const foreign = '20000000-0000-4000-8000-000000000002';
const currentCode = '30000000-0000-4000-8000-000000000001';
const overdueCode = '30000000-0000-4000-8000-000000000002';
const retiredCode = '30000000-0000-4000-8000-000000000004';
const currentRef = '123456789abc001';
const overdueRef = '123456789abc002';
const issueRef = '123456789abc003';
const retiredRef = '123456789abc004';

test('Inter settles one installment atomically and derives outstanding status under RLS', async () => {
  const db = new PGlite();
  const scalar = async (sql: string, args: unknown[] = []) => (await db.query<{ result: unknown }>(sql, args)).rows[0]?.result;
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      INSERT INTO auth.users VALUES ('${owner}'), ('${other}'), ('${admin}');
      CREATE TABLE public.admin_users(id uuid PRIMARY KEY);
      INSERT INTO public.admin_users VALUES ('${admin}');
      GRANT SELECT ON public.admin_users TO authenticated;
      CREATE TABLE public.contacts (id uuid PRIMARY KEY, user_id uuid REFERENCES auth.users(id), produto text,
        status text, account_status text, amount numeric, created_at timestamptz DEFAULT now(), closed_at timestamptz,
        gateway text, external_id text);
      INSERT INTO public.contacts(id,user_id,produto,status,account_status,amount) VALUES
        ('${client}','${owner}','Serviço sintético','Inativo','cancelado',250),
        ('${foreign}','${other}','Outro serviço','Cliente','ativo',500);
      GRANT SELECT ON public.contacts TO service_role;
      GRANT USAGE ON SCHEMA auth TO authenticated, service_role;`);
    for (const name of ['20260926005113_create_payment_transactions', '20261006213652_support_direct_pix_ledger',
      '20261009052133_support_marketplace_ledger', '20261204173828_inter_client_installments', '20261204173828_inter_client_installments']) {
      await db.exec(await readFile(`supabase/migrations/${name}.sql`, 'utf8'));
    }
    await db.exec(`INSERT INTO client_installments (user_id,contact_id,competence,due_date,amount,inter_reference,inter_environment,inter_issue_started_at,inter_code) VALUES
      ('${owner}','${client}','2026-10-01','2026-10-05',100,'${currentRef}','sandbox',now(),'${currentCode}'),
      ('${owner}','${client}','2026-09-01','2026-09-05',100,'${overdueRef}','sandbox',now(),'${overdueCode}');
      INSERT INTO client_installments (id,user_id,contact_id,competence,due_date,amount,inter_reference) VALUES
      ('40000000-0000-4000-8000-000000000003','${owner}','${client}','2099-02-01','2099-02-05',100,'${issueRef}');
      INSERT INTO client_installments (user_id,contact_id,competence,due_date,amount,inter_reference,inter_environment,inter_issue_started_at,inter_code) VALUES
      ('${other}','${foreign}','2026-09-01','2026-09-05',100,'${retiredRef}','sandbox',now(),'${retiredCode}');`);
    await assert.rejects(db.exec(`INSERT INTO client_installments(user_id,contact_id,competence,due_date,amount) VALUES
      ('${other}','${client}','2026-11-01','2026-11-05',100)`), /foreign key/);
    await assert.rejects(db.exec(`INSERT INTO client_installments(user_id,contact_id,competence,due_date,amount) VALUES
      ('${owner}','${client}','2026-10-01','2026-10-06',100)`), /duplicate key/);

    const reserve = (tenant: string, amount = 100) => scalar("SELECT crm_reserve_inter_issue('40000000-0000-4000-8000-000000000003',$1,'sandbox',$2,$3,'2099-02-05') AS result", [tenant, issueRef, amount]);
    const reconcile = (options: { code?: string; status?: string; reference?: string; due?: string; nominal?: string;
      received?: string; environment?: string; observed?: string; origin?: string; bankDate?: string } = {}) =>
      scalar('SELECT crm_reconcile_inter_charge($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result', [
        options.environment ?? 'sandbox', options.code ?? currentCode, options.reference ?? currentRef,
        options.status ?? 'RECEBIDO', options.due ?? '2026-10-05', options.nominal ?? '100.00', options.received ?? '100.00',
        options.bankDate ?? '2026-10-06', options.origin ?? 'PIX', options.observed ?? '2026-10-06T13:00:00Z',
      ]);
    const summary = () => scalar('SELECT to_jsonb(s) - ARRAY[\'user_id\',\'contact_id\'] AS result FROM client_installment_status s WHERE contact_id = $1', [client]);

    await db.exec('SET ROLE service_role');
    assert.equal(await reserve(other), false);
    assert.equal(await reserve(owner, 99), false);
    assert.equal(await reserve(owner), true);
    assert.equal(await reserve(owner), false);
    assert.equal(await scalar("SELECT crm_bind_inter_charge('40000000-0000-4000-8000-000000000003',$1,'production',$2,'30000000-0000-4000-8000-000000000003',100,'2099-02-05') AS result", [owner, issueRef]), false);
    assert.equal(await reconcile({ environment: 'production' }), 'unknown_charge');
    assert.equal(await reconcile({ status: 'MARCADO_RECEBIDO' }), 'manually_marked');
    assert.equal(await reconcile({ received: '99.99' }), 'received_mismatch');
    assert.equal(await reconcile({ nominal: '101.00' }), 'nominal_mismatch');
    assert.equal(await reconcile({ reference: overdueRef }), 'reference_mismatch');
    assert.equal(await reconcile({ due: '2026-09-05' }), 'due_date_mismatch');
    assert.equal(await reconcile({ origin: 'OTHER' }), 'receipt_incomplete');
    assert.equal(await reconcile({ status: 'ATRASADO' }), 'open');
    assert.equal(await reconcile({ status: 'EXPIRADO' }), 'bank_exception');
    assert.equal(await reconcile({ observed: '2026-10-06T12:00:00Z' }), 'stale_observation');
    assert.equal(await scalar('SELECT count(*)::int AS result FROM payment_transactions'), 0);
    assert.equal(await reconcile(), 'settled');
    assert.equal(await reconcile(), 'duplicate');
    assert.equal(await reconcile({ status: 'A_RECEBER', observed: '2026-10-05T09:00:00Z' }), 'already_settled');
    assert.deepEqual(await summary(), {
      installment_count: 3, open_count: 2, overdue_count: 1, review_count: 0,
      oldest_open_due_date: '2026-09-05', billing_status: 'em_atraso',
    });
    assert.equal(await reconcile({ code: overdueCode, reference: overdueRef, due: '2026-09-05', origin: 'BOLETO' }), 'settled');
    assert.equal((await summary() as { billing_status: string }).billing_status, 'a_vencer');
    assert.equal(await scalar('SELECT count(*)::int AS result FROM payment_transactions WHERE gateway=\'inter\' AND contact_id=$1', [client]), 2);
    assert.equal(await scalar(`SELECT status || '/' || account_status || '/' || amount AS result FROM contacts WHERE id=$1`, [client]), 'Inativo/cancelado/250');
    assert.equal(await scalar('SELECT count(*)::int AS result FROM contacts'), 2);
    await db.exec('RESET ROLE');
    await db.exec(`INSERT INTO payment_transactions (user_id,contact_id,gateway,external_id,status,amount)
      VALUES ('${other}',NULL,'inter','${retiredCode}','paid',100); SET ROLE service_role`);
    assert.equal(await reconcile({ code: retiredCode, reference: retiredRef, due: '2026-09-05' }), 'ledger_conflict');
    assert.equal(await scalar('SELECT payment_id AS result FROM client_installments WHERE inter_code=$1', [retiredCode]), null);

    await db.exec(`SET ROLE authenticated; SET request.jwt.claim.sub='${other}'`);
    assert.equal(await summary(), undefined);
    await assert.rejects(reconcile(), /permission denied/);
    await db.exec(`SET request.jwt.claim.sub='${owner}'`);
    assert.equal((await summary() as { open_count: number }).open_count, 1);
    await db.exec(`SET request.jwt.claim.sub='${admin}'`);
    assert.equal((await summary() as { open_count: number }).open_count, 1);

    await db.exec('SET ROLE service_role');
    const issueCode = '30000000-0000-4000-8000-000000000003';
    assert.equal(await scalar("SELECT crm_bind_inter_charge('40000000-0000-4000-8000-000000000003',$1,'sandbox',$2,$3,100,'2099-02-05') AS result", [owner, issueRef, issueCode]), true);
    assert.equal(await reconcile({ code: issueCode, reference: issueRef, due: '2099-02-05' }), 'settled');
    assert.equal((await summary() as { billing_status: string }).billing_status, 'quitadas');

    await db.exec('RESET ROLE');
    await db.exec(await readFile('supabase/migrations/20261216013738_inter_pix_avulso.sql', 'utf8'));
    await db.exec('SET ROLE service_role');
    await assert.rejects(db.exec("INSERT INTO inter_pix_charges(user_id,contact_id,environment,amount,description) VALUES ('"+other+"','"+client+"','sandbox',120,'Sintética')"), /foreign key/);
    const addPix = (payOwner: string, contact: string) => scalar(
      "INSERT INTO inter_pix_charges(user_id,contact_id,environment,amount,description) VALUES ($1,$2,'sandbox',120,'Teste') RETURNING txid AS result", [payOwner, contact]);
    const firstPix = await addPix(owner, client);
    const secondPix = await addPix(other, foreign);
    const e2e = 'E' + '1'.repeat(31);
    const settle = (txid: unknown, amount = 120, environment = 'sandbox') => scalar(
      "SELECT crm_settle_inter_pix($1,$2,$3,$4,'2026-12-15T15:29:04Z') AS result", [environment, txid, e2e, amount]);
    assert.equal(await settle(firstPix, 119.99), 'amount_mismatch');
    assert.equal(await settle(firstPix, 120, 'production'), 'unknown_charge');
    assert.equal(await settle(firstPix), 'settled');
    assert.equal(await settle(firstPix), 'duplicate');
    assert.equal(await settle(secondPix), 'ledger_conflict');
    assert.equal(await scalar("SELECT count(*)::int AS result FROM payment_transactions WHERE external_id LIKE 'pix:sandbox:%'"), 1);
    assert.equal(await scalar('SELECT payment_id AS result FROM inter_pix_charges WHERE txid=$1', [secondPix]), null);
    assert.equal(await scalar('SELECT contact_id AS result FROM payment_transactions WHERE external_id=$1', ['pix:sandbox:' + e2e]), client);
    assert.equal(await scalar("SELECT count(*)::int AS result FROM crm_claim_inter_pix('production')"), 0);
    assert.equal(await scalar("SELECT txid AS result FROM crm_claim_inter_pix('sandbox')"), secondPix);
    assert.equal(await scalar("SELECT count(*)::int AS result FROM crm_claim_inter_pix('sandbox')"), 0);
    await db.exec("UPDATE inter_pix_charges SET next_check_at=now()-interval '1 hour'");
    assert.equal(await scalar("SELECT txid AS result FROM crm_claim_inter_pix('sandbox')"), secondPix);

    await db.exec("SET ROLE authenticated; SET request.jwt.claim.sub='"+other+"'");
    assert.equal(await scalar('SELECT count(*)::int AS result FROM inter_pix_charges WHERE txid=$1', [firstPix]), 0);
    await assert.rejects(settle(secondPix), /permission denied/);
    await assert.rejects(db.exec("SELECT * FROM crm_claim_inter_pix('sandbox')"), /permission denied/);

  } finally { await db.close(); }
});
