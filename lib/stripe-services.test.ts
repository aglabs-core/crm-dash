import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const admin = '10000000-0000-4000-8000-000000000003';
const client = '20000000-0000-4000-8000-000000000001';
const foreign = '20000000-0000-4000-8000-000000000002';
import {createHmac} from 'node:crypto';
import {signedStripeEvent,receipt} from './stripe-services';

test('Stripe signature binds time, mode and bytes',()=>{
 const raw=JSON.stringify({object:'event',livemode:true}), secret='whsec_fixture';
 const sig='t=1000,v1='+createHmac('sha256',secret).update('1000.'+raw).digest('hex');
 assert.ok(signedStripeEvent(raw,sig,secret,1000000));
 assert.equal(signedStripeEvent(raw+' ',sig,secret,1000000),null);
 assert.equal(signedStripeEvent(raw,sig,secret,1400000),null);
 const metadata={crm_service:client};
 const s={id:'cs_live_test',mode:'payment',client_reference_id:client,metadata,livemode:true,currency:'brl',amount_total:500,
 status:'complete',payment_status:'paid',payment_intent:{id:'pi_test',metadata,livemode:true,currency:'brl',amount:500,amount_received:500,status:'succeeded',
 latest_charge:{payment_intent:'pi_test',paid:true,captured:true,livemode:true,currency:'brl',amount_captured:500,disputed:false,amount_refunded:0,created:1000}}};
 assert.equal(typeof receipt(s,client,s.id,500),'object');
 assert.throws(()=>receipt(s,foreign,s.id,500));
 assert.throws(()=>receipt(s,client,s.id,600));
});

test('Stripe settles one month exactly once and keeps refunds', async () => {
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
    const migration=await readFile('supabase/migrations/20261216200000_stripe_service_orders.sql','utf8');
    await db.exec(migration);
    await db.exec(migration);
    await db.exec("SET ROLE service_role");
    const reserve="SELECT reserve_stripe_service($1,$2,'2026-10-01','2026-10-05',100,'acct_test') result";
    assert.equal(await scalar(reserve,[owner,foreign]),null);
    const order=await scalar(reserve,[other,foreign]);
    assert.ok(order);
    assert.equal(await scalar(reserve,[other,foreign]),null);
    await db.exec(`UPDATE stripe_service_orders SET checkout='cs_live_test',state='pending';
      INSERT INTO client_installments(user_id,contact_id,competence,due_date,amount)
      VALUES('${other}','${foreign}','2026-09-01','2026-09-05',100)`);
    const apply=(amount:number,refund:number)=>scalar("SELECT apply_stripe_service($1,'acct_test','cs_live_test','pi_test',$2,$3,false,now()) result",[order,amount,refund]);
    assert.equal(await apply(99,0),'conflict');
    assert.equal(await apply(100,0),'confirmed');
    assert.equal(await apply(100,0),'confirmed');
    assert.equal(await scalar("SELECT count(*)::int result FROM payment_transactions"),1);
    assert.equal(await scalar("SELECT payment_id result FROM client_installments WHERE competence='2026-09-01'"),null);
    assert.equal(await apply(100,10),'partially_refunded');
    assert.equal(await apply(100,0),'partially_refunded');
    assert.equal(await apply(100,100),'refunded');
    assert.equal(await apply(100,0),'refunded');
  } finally {await db.close();}
});
