import {stripe,object,uuid,receipt,signedStripeEvent,checkoutForm} from '@/lib/stripe-services';
import {readLimitedJson,receiverConfig,serviceClient} from '@/lib/brevo-receiver';

export const runtime='nodejs';
const reply=(status:number,body:object={})=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const crm=()=>serviceClient(receiverConfig());
type DB=ReturnType<typeof crm>;
const fields='id,installment_id,checkout,link,expires_at,state,created_at,installment:client_installments!inner(user_id,contact_id,amount,competence)';
const table='stripe_service_orders';

async function issue(db:DB,id:string,month:string,cents:number) {
  const s=await stripe('checkout/sessions',checkoutForm(id,month,cents),'crm-services-'+id);
  if(s.livemode!==true || typeof s.id!=='string'||!/^cs_live_[a-zA-Z0-9]+$/.test(s.id) ||
    s.client_reference_id!==id||s.amount_total!==cents||s.currency!=='brl'||s.status!=='open'||
    typeof s.url!=='string'||!s.url.startsWith('https://checkout.stripe.com/')||typeof s.expires_at!=='number') throw Error('Checkout divergente');
  const bound=await db.from(table).update({checkout:s.id,link:s.url,state:'pending',expires_at:new Date(s.expires_at*1000).toISOString()})
    .eq('id',id).is('checkout',null).select('id').single();
  if(bound.error) throw bound.error;
}

async function reconcile(db:DB,account:string,id:string) {
  const {data:o,error}=await db.from(table).select(fields).eq('account',account).eq('id',id).maybeSingle();
  if(error||!o?.checkout) throw Error('Pedido indisponível');
  const s=await stripe('checkout/sessions/'+o.checkout+'?expand[]=payment_intent.latest_charge');
  const cents=Math.round(Number(object(o.installment).amount)*100);
  const r=receipt(s,id,o.checkout,cents);
  if(typeof r==='string') {
    if(r==='expired') {
      const update=await db.from(table).update({state:'expired',link:null}).eq('id',id).eq('state','pending');
      if(update.error)throw update.error;
    }
    return r;
  }
  const applied=await db.rpc('apply_stripe_service',{p_order:id,p_account:account,p_checkout:o.checkout,p_amount:cents/100,...r});
  if(applied.error || !['confirmed','refunded','partially_refunded','chargeback'].includes(applied.data)) throw Error('Conflito');
  return applied.data;
}

export async function POST(req:Request) {
  const account=process.env.STRIPE_SERVICES_ACCOUNT||'';
  const secret=process.env.STRIPE_SERVICES_SIGNING||'';
  const configured=/^acct_[a-zA-Z0-9]+$/.test(account)&&process.env.STRIPE_SERVICES_KEY?.startsWith('rk_live_')&&secret.startsWith('whsec_');
  const enabled=Boolean(configured && process.env.STRIPE_SERVICES_ISSUE==='enabled');
  let b;
  try { b=object(await readLimitedJson(req)); } catch { return reply(400); }
  try {
    if(typeof b.raw==='string') {
      const event=signedStripeEvent(b.raw,req.headers.get('stripe-signature')||'',secret);
      if(!event)return reply(401);
      if(!configured)return reply(503);
      const item=object(object(event.data).object);
      let id=object(item.metadata).crm_service;
      if(event.type==='charge.dispute.created'||event.type==='charge.refunded') {
        if(typeof item.payment_intent!=='string'||!/^pi_[a-zA-Z0-9]+$/.test(item.payment_intent)) return reply(200);
        id=object((await stripe('payment_intents/'+item.payment_intent)).metadata).crm_service;
      } else if(!['checkout.session.completed','checkout.session.expired','payment_intent.succeeded'].includes(String(event.type)))return reply(200);
      if(typeof id!=='string'||!uuid.test(id))return reply(200);
      const state=await reconcile(crm(),account,id);
      if(state==='pending' && event.type!=='checkout.session.expired')return reply(503);
      if(event.type==='charge.refunded'&&state==='confirmed')return reply(503);
      if(event.type==='charge.dispute.created'&&!['chargeback','refunded'].includes(state))return reply(503);
      return reply(200);
    }
    const auth=/^Bearer (\S+)$/.exec(req.headers.get('authorization')||'');
    if(!auth)return reply(401);
    const db=crm();
    const {data:{user},error}=await db.auth.getUser(auth[1]);
    if(error||!user)return reply(401);
    if(typeof b.contact!=='string'||!uuid.test(b.contact))return reply(400);
    const contact=await db.from('contacts').select('status').eq('id',b.contact).eq('user_id',user.id).maybeSingle();
    if(contact.error || !contact.data)return reply(403);
    const eligible=contact.data.status==='Cliente';
    const orders=()=>db.from(table).select(fields).eq('account',account).eq('installment.user_id',user.id).eq('installment.contact_id',b.contact);
    if(b.action==='list'){
      if(!configured)return reply(200,{enabled:false,orders:[]});
      if(!Array.isArray(b.ids)||b.ids.length>12||b.ids.some(x=>typeof x!=='string'||!uuid.test(x)))return reply(400);
      const list=await orders().in('installment_id',b.ids);
      if(list.error)throw list.error;
      return reply(200,{eligible,enabled,orders:list.data.map(o=>{
        const state=o.state==='pending'&&Date.parse(o.expires_at)<=Date.now()?'expired':o.state;
        return {installment:o.installment_id,state,expires:o.expires_at,link:state==='pending'&&eligible&&enabled?o.link:null};
      })});
    }
    if(!configured)return reply(423);
    if(b.action==='refresh'&&typeof b.installment==='string'&&uuid.test(b.installment)){
      const {data:o,error}=await orders().eq('installment_id',b.installment).maybeSingle();
      if(error||!o)return reply(404);
      if(!o.checkout)return reply(409);
      await reconcile(db,account,o.id);
      return reply(200);
    }
    if(b.action!=='issue'||!enabled||!eligible)return reply(423);
    const {month,due,cents}=b;
    if(typeof month!=='string'||!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)||
      typeof due!=='string'||!/^20\d\d-\d\d-\d\d$/.test(due)||!Number.isFinite(Date.parse(due))||
      new Date(due).toISOString().slice(0,10)!==due||typeof cents!=='number'||!Number.isSafeInteger(cents)||cents<500||cents>99999999)return reply(400);
    const reservation=await db.rpc('reserve_stripe_service',{p_user:user.id,p_contact:b.contact,p_month:month+'-01',p_due:due,p_amount:cents/100,p_account:account});
    if(reservation.error)throw reservation.error;
    if(!reservation.data)return reply(409);
    await issue(db,reservation.data,month,cents);
    return reply(201);
  } catch {return reply(503);}
}
