import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('internal D30/D31 reminders follow unpaid production installments only', async () => {
  const db = new PGlite();
  const refresh = 'select crm_arrears.refresh_tasks();';
  const count = async (filter = 'true') => (await db.query<{ n: number }>(
    `select count(*)::int n from tasks where ${filter}`)).rows[0].n;
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users(id uuid primary key);
      create table contacts(id uuid primary key,user_id uuid,name text,company text,produto text,status text,account_status text);
      create table client_installments(id uuid primary key default gen_random_uuid(),user_id uuid,contact_id uuid,
        competence date,due_date date, payment_id uuid,inter_environment text,inter_code uuid,inter_status text,inter_review text);
      create table tasks(id uuid primary key default gen_random_uuid(), user_id uuid,contact_id uuid,
        title text,description text,assigned_to text,status text,priority text,due_date date);
      set timezone='America/Sao_Paulo';`);
    const sql = await readFile('supabase/migrations/20261218193000_manual_arrears_alerts.sql','utf8');
    await db.exec(sql);
    await db.exec(sql);
    await db.exec(`insert into auth.users values(gen_random_uuid());
      insert into crm_arrears.owners select id from auth.users;
      insert into contacts select gen_random_uuid(),id,'Teste','Loja','Atendente','Cliente','ativo' from auth.users;
      insert into auth.users values(gen_random_uuid());
      insert into contacts select gen_random_uuid(),id,'Outro','Outro','Outro','Cliente','ativo' from auth.users
        where id not in (select user_id from crm_arrears.owners);
      insert into client_installments(user_id,contact_id,competence,due_date,inter_environment,inter_code,inter_status)
        select user_id,id,'2026-01-01',current_date-29,'production',gen_random_uuid(),'ATRASADO' from contacts;
      ${refresh}`);
    assert.equal(await count(),0);
    await db.exec(`update client_installments set due_date=current_date-30,inter_environment='sandbox'; ${refresh}
      update client_installments set inter_environment='production',inter_review='conflict'; ${refresh}
      update client_installments set inter_review=null,inter_status='MARCADO_RECEBIDO'; ${refresh}`);
    assert.equal(await count(),0);
    await db.exec(`update client_installments set inter_status='ATRASADO'; ${refresh}${refresh}`);
    assert.equal(await count(),1);
    assert.equal(await count("title like '30 dias%Loja%Atendente' and assigned_to='antonio' and priority='Média' and due_date is null"),1);
    await db.exec(`update client_installments set payment_id=gen_random_uuid();`);
    assert.equal(await count("status='pending'"),0);
    await db.exec(`update client_installments set due_date=current_date-31; ${refresh}
      insert into client_installments(user_id,contact_id,competence,due_date,inter_environment,inter_code,inter_status)
        select user_id,id,'2026-02-01',current_date-30,'production',gen_random_uuid(),'ATRASADO' from contacts; ${refresh}`);
    assert.equal(await count(),2);
    await db.exec(`update client_installments set due_date=current_date-31;
      insert into client_installments(user_id,contact_id,competence,due_date,inter_environment,inter_code,inter_status)
        select user_id,id,'2026-03-01',current_date-30,'production',gen_random_uuid(),'ATRASADO' from contacts;
      ${refresh}${refresh}`);
    assert.equal(await count(),3);
    assert.equal(await count("status='pending' and title like 'Avaliar suspensão manual%'"),1);
    await db.exec(`delete from tasks where status='pending'; ${refresh}`);
    assert.equal(await count(),2);
    await db.exec(`update client_installments set payment_id=gen_random_uuid() where competence='2026-02-01'; ${refresh}`);
    assert.equal(await count("status='pending' and title like '30 dias%'"),1);
    await db.exec(`set role authenticated;`);
    await assert.rejects(db.exec(refresh),/permission denied/);
  } finally {
    await db.close();
  }
});
