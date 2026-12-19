import {createHmac,timingSafeEqual} from 'node:crypto';

export const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function object(value: unknown): Record<string,unknown>{
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
export function signedStripeEvent(raw:string, signature:string, secret:string, now=Date.now()) {
  if (!secret.startsWith('whsec_') || !raw || raw.length>120000) return null;
  const fields=signature.split(',').map(s=>s.trim());
  const t=fields.find(part=>/^t=\d+$/.test(part))?.slice(2);
  if(!t || Math.abs(now/1000-Number(t))>300) return null;
  const hash=createHmac('sha256',secret).update(t+'.'+raw).digest();
  if(!fields.some(part=>/^v1=[a-f0-9]{64}$/.test(part) && timingSafeEqual(hash,Buffer.from(part.slice(3),'hex')))) return null;
  try { const e=object(JSON.parse(raw)); return e.livemode===true && e.object==='event' && !e.account ? e : null; }
  catch { return null; }
}
export async function stripe(path:string, form?:URLSearchParams, key?:string) {
  const token=process.env.STRIPE_SERVICES_KEY;
  if(!token?.startsWith('rk_live_')) throw Error('Stripe indisponível');
  const res=await fetch('https://api.stripe.com/v1/'+path,{method:form?'POST':'GET',body:form,
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{Authorization:'Bearer '+token,...(key?{'Idempotency-Key':key}:{})}});
  if(!res.ok) throw Error('Stripe indisponível');
  return object(await res.json());
}
export function receipt(s:Record<string,unknown>,order:string,checkout:string,cents:number) {
  const p=object(s.payment_intent), c=object(p.latest_charge);
  if(s.livemode!==true || s.id!==checkout || s.client_reference_id!==order || s.mode!=='payment' ||
    s.amount_total!==cents || s.currency!=='brl' || object(s.metadata).crm_service!==order) throw Error('Divergência');
  if(s.status==='expired' && s.payment_status==='unpaid') return 'expired';
  if(s.status==='open' && s.payment_status==='unpaid') return 'pending';
  if(s.status!=='complete'||s.payment_status!=='paid'||p.status!=='succeeded'||p.livemode!==true||
    typeof p.id!=='string'||!/^pi_[a-zA-Z0-9]+$/.test(p.id)||object(p.metadata).crm_service!==order||
    p.amount_received!==cents||p.amount!==cents||p.currency!=='brl'||c.payment_intent!==p.id||
    c.livemode!==true||c.paid!==true||c.captured!==true||c.amount_captured!==cents||c.currency!=='brl'||
    typeof c.disputed!=='boolean'||typeof c.amount_refunded!=='number'||!Number.isSafeInteger(c.amount_refunded)||
    c.amount_refunded<0||c.amount_refunded>cents||typeof c.created!=='number'||!Number.isSafeInteger(c.created)) throw Error('Divergência');
  return {p_intent:p.id,p_paid:new Date(c.created*1000).toISOString(),p_refund:c.amount_refunded/100,p_disputed:c.disputed};
}
export function checkoutForm(order:string,month:string,cents:number) {
  return new URLSearchParams({mode:'payment','payment_method_types[0]':'card',client_reference_id:order,
    'metadata[crm_service]':order,'payment_intent_data[metadata][crm_service]':order,
    'line_items[0][price_data][currency]':'brl','line_items[0][price_data][unit_amount]':String(cents),
    'line_items[0][price_data][product_data][name]':'AG LABS · Mensalidade '+month.slice(5)+'/'+month.slice(0,4),
    'line_items[0][quantity]':'1',success_url:'https://crm.aglabs.api.br/retorno-cartao'});
}
