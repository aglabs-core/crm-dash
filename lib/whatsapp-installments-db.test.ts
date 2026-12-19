import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('WhatsApp requires an approved recipient, a current open boleto and an unclaimed date', async () => {
  const db = new PGlite();
  try {
    await db.exec(`create schema crm_arrears; create role anon; create role authenticated; create role service_role;
    create table crm_arrears.owners(user_id int primary key);
    create table public.contacts(id int primary key,user_id int,whatsapp text,status text,account_status text);
    create table public.client_installments(id uuid primary key default gen_random_uuid(),contact_id int,user_id int,
      due_date date,competence date,inter_environment text,inter_code uuid,inter_review text,
      inter_status text,inter_observed_at timestamptz,payment_id uuid);
    set timezone='America/Sao_Paulo';
    insert into crm_arrears.owners values(1);
    insert into contacts values(1,1,'(11) 90000-0000','Cliente','ativo');
    insert into client_installments(contact_id,user_id,due_date,competence,inter_environment,inter_code,inter_status,inter_observed_at)
      values(1,1,current_date+3,current_date,'production',gen_random_uuid(),'A_RECEBER',now());`);
    const sql = await readFile('supabase/migrations/20261219001500_whatsapp_installment_reminders.sql','utf8');
    await db.exec(sql);
    const reserve = async () => (await db.query<{attempt:string;milestone:number}>('select * from crm_arrears.reserve_whatsapp()')).rows;
    await db.exec(sql.replace("now() AT TIME ZONE 'America/Sao_Paulo'", "current_date + time '10:00'"));
    assert.deepEqual(await reserve(),[]);
    await db.exec("insert into crm_arrears.whatsapp_permissions(installment_id,recipient) select id,'5511900000001' from client_installments");
    assert.deepEqual(await reserve(),[]);
    await db.exec("update crm_arrears.whatsapp_permissions set recipient='5511900000000'; update client_installments set inter_observed_at=now()-interval '26 hours'");
    assert.deepEqual(await reserve(),[]);
    await db.exec("update client_installments set inter_observed_at=now(),payment_id=gen_random_uuid()");
    assert.deepEqual(await reserve(),[]);
    await db.exec("update client_installments set payment_id=null,inter_review='divergence'");
    assert.deepEqual(await reserve(),[]);
    await db.exec("update client_installments set inter_review=null, inter_environment='sandbox'");
    assert.deepEqual(await reserve(),[]);
    await db.exec("update client_installments set inter_environment='production'");
    for(const day of [-3,0,5,25]) {
      await db.query('update client_installments set due_date=current_date-$1::int',[day]);
      const rows = await reserve();
      assert.equal(rows.length,1);
      assert.equal(rows[0].milestone,day);
      assert.deepEqual(await reserve(),[]);
      await db.exec('update client_installments set due_date=current_date-25');
      assert.deepEqual(await reserve(),[]);
      await db.query('select crm_arrears.accept_whatsapp($1)',[rows[0].attempt]);
    }
    await db.exec('update client_installments set due_date=current_date-30');
    assert.deepEqual(await reserve(),[]);
    await db.exec('set role authenticated');
    await assert.rejects(reserve(),/permission denied/);
  } finally { await db.close(); }
});
