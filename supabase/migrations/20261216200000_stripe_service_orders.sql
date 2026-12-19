-- Um checkout por competência evita cobrança em duplicidade com o Inter.
SET LOCAL lock_timeout='3s';
ALTER TABLE public.client_installments ADD COLUMN IF NOT EXISTS stripe_reserved boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_installments DROP CONSTRAINT IF EXISTS stripe_single_issuer;
ALTER TABLE public.client_installments ADD CONSTRAINT stripe_single_issuer CHECK (NOT stripe_reserved OR inter_issue_started_at IS NULL);
GRANT UPDATE(stripe_reserved) ON public.client_installments TO service_role;
CREATE TABLE IF NOT EXISTS public.stripe_service_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 installment_id uuid UNIQUE NOT NULL REFERENCES public.client_installments(id) ON DELETE RESTRICT,
 account text NOT NULL CHECK(account ~ '^acct_[a-zA-Z0-9]+$'),
 checkout text UNIQUE CHECK(checkout ~ '^cs_live_[a-zA-Z0-9]+$'),
 intent text UNIQUE CHECK(intent ~ '^pi_[a-zA-Z0-9]+$'),
 link text, expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','pending','expired','confirmed','partially_refunded','refunded','chargeback'))
);
ALTER TABLE public.stripe_service_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stripe_service_orders FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.stripe_service_orders TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_stripe_service(p_user uuid,p_contact uuid,p_month date,p_due date,p_amount numeric,p_account text)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE i public.client_installments%ROWTYPE; oid uuid;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.contacts WHERE id=p_contact AND user_id=p_user AND status='Cliente')
 OR p_amount IS NULL OR p_amount NOT BETWEEN 5 AND 999999.99 OR round(p_amount,2)<>p_amount THEN RETURN NULL; END IF;
 INSERT INTO public.client_installments(user_id,contact_id,competence,due_date,amount)
 VALUES(p_user,p_contact,p_month,p_due,p_amount) ON CONFLICT(contact_id,competence) DO NOTHING;
 SELECT * INTO STRICT i FROM public.client_installments WHERE contact_id=p_contact AND competence=p_month FOR UPDATE;
 IF i.user_id<>p_user OR i.payment_id IS NOT NULL OR i.inter_issue_started_at IS NOT NULL OR i.inter_review IS NOT NULL
    OR i.stripe_reserved OR i.amount<>p_amount OR i.due_date<>p_due THEN RETURN NULL; END IF;
 UPDATE public.client_installments SET stripe_reserved=true WHERE id=i.id;
 INSERT INTO public.stripe_service_orders(installment_id,account) VALUES(i.id,p_account) RETURNING id INTO oid;
 RETURN oid;
END $$;

CREATE OR REPLACE FUNCTION public.apply_stripe_service(p_order uuid,p_account text,p_checkout text,p_intent text,p_amount numeric,p_refund numeric,p_disputed boolean,p_paid timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE o public.stripe_service_orders%ROWTYPE; i public.client_installments%ROWTYPE; receipt uuid; st text;
BEGIN
 SELECT * INTO o FROM public.stripe_service_orders WHERE id=p_order AND account=p_account AND checkout=p_checkout FOR UPDATE;
 IF NOT FOUND THEN RETURN 'unknown'; END IF;
 SELECT * INTO STRICT i FROM public.client_installments WHERE id=o.installment_id FOR UPDATE;
 IF NOT i.stripe_reserved OR i.inter_issue_started_at IS NOT NULL OR i.amount IS DISTINCT FROM p_amount
 OR p_intent IS NULL OR (o.intent IS NOT NULL AND o.intent<>p_intent) OR p_paid IS NULL OR p_disputed IS NULL
 OR p_refund IS NULL OR p_refund NOT BETWEEN 0 AND i.amount THEN RETURN 'conflict'; END IF;
 IF o.state IN ('refunded','chargeback') THEN RETURN o.state; END IF;
 IF p_disputed THEN p_refund:=i.amount; END IF;
 st:=CASE WHEN p_disputed THEN 'chargeback' WHEN p_refund=i.amount THEN 'refunded' WHEN p_refund>0 THEN 'partially_refunded' ELSE 'paid' END;
 IF i.payment_id IS NULL THEN
   INSERT INTO public.payment_transactions(user_id,contact_id,gateway,external_id,amount,currency,status,paid_at,product,refunded_amount)
   VALUES(i.user_id,i.contact_id,'stripe',p_intent,i.amount,'BRL',st,p_paid,'AG LABS · Mensalidade '||to_char(i.competence,'MM/YYYY'),p_refund)
   ON CONFLICT(user_id,gateway,external_id) DO NOTHING RETURNING id INTO receipt;
   IF receipt IS NULL THEN RETURN 'conflict'; END IF;
   UPDATE public.client_installments SET payment_id=receipt WHERE id=i.id;
 ELSE
   IF NOT EXISTS(SELECT 1 FROM public.payment_transactions WHERE id=i.payment_id AND user_id=i.user_id
     AND contact_id=i.contact_id AND gateway='stripe' AND external_id=p_intent AND amount=i.amount) THEN RETURN 'conflict'; END IF;
   UPDATE public.payment_transactions SET status=st,refunded_amount=p_refund
     WHERE id=i.payment_id AND refunded_amount<p_refund;
   IF NOT FOUND THEN RETURN o.state; END IF;
 END IF;
 IF st='paid' THEN st:='confirmed'; END IF;
 UPDATE public.stripe_service_orders SET state=st,intent=p_intent,link=NULL WHERE id=o.id;
 RETURN st;
END $$;
REVOKE ALL ON FUNCTION public.reserve_stripe_service(uuid,uuid,date,date,numeric,text),public.apply_stripe_service(uuid,text,text,text,numeric,numeric,boolean,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_stripe_service(uuid,uuid,date,date,numeric,text),public.apply_stripe_service(uuid,text,text,text,numeric,numeric,boolean,timestamptz) TO service_role;
