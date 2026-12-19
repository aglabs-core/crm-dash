-- Separate one-off Pix receivables from monthly invoices and app checkouts.
-- Bind the bank txid to the CRM contact before issue and settle only once.

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.inter_pix_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  txid text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '')
    CHECK (txid ~ '^[A-Za-z0-9]{26,35}$'),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0.01 AND amount < 'Infinity'::numeric),
  expires_in integer NOT NULL DEFAULT 3600 CHECK (expires_in BETWEEN 60 AND 86400),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 140),
  created_at timestamptz NOT NULL DEFAULT now(),
  payment_id uuid UNIQUE REFERENCES public.payment_transactions(id) DEFERRABLE INITIALLY DEFERRED,
  end_to_end_id text CHECK (end_to_end_id ~ '^E[A-Za-z0-9]{31}$'),
  UNIQUE (environment, txid),
  FOREIGN KEY (contact_id, user_id) REFERENCES public.contacts(id, user_id) ON DELETE CASCADE,
  CHECK ((payment_id IS NULL) = (end_to_end_id IS NULL))
);

CREATE INDEX IF NOT EXISTS inter_pix_charges_owner_idx ON public.inter_pix_charges(user_id, contact_id);
CREATE UNIQUE INDEX IF NOT EXISTS inter_pix_charges_e2e_key ON public.inter_pix_charges(environment, end_to_end_id)
  WHERE end_to_end_id IS NOT NULL;
ALTER TABLE public.inter_pix_charges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inter_pix_charges_read ON public.inter_pix_charges;
CREATE POLICY inter_pix_charges_read ON public.inter_pix_charges FOR SELECT TO authenticated
USING (user_id = (SELECT auth.uid()) OR EXISTS (
  SELECT 1 FROM public.admin_users WHERE id = (SELECT auth.uid())
));
REVOKE ALL ON public.inter_pix_charges FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.inter_pix_charges TO authenticated, service_role;
GRANT INSERT (user_id, contact_id, environment, amount, expires_in, description)
  ON public.inter_pix_charges TO service_role;
GRANT UPDATE (payment_id, end_to_end_id) ON public.inter_pix_charges TO service_role;

CREATE OR REPLACE FUNCTION public.crm_settle_inter_pix(
  p_environment text, p_txid text, p_e2e text, p_amount numeric, p_paid_at timestamptz
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET lock_timeout = '5s' AS $$
DECLARE
  charge public.inter_pix_charges%ROWTYPE;
  receipt uuid;
  receipt_key text;
BEGIN
  SELECT * INTO charge FROM public.inter_pix_charges
  WHERE environment = p_environment AND txid = p_txid FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_charge'; END IF;
  IF p_amount IS DISTINCT FROM charge.amount THEN RETURN 'amount_mismatch'; END IF;
  IF p_e2e IS NULL OR p_e2e !~ '^E[A-Za-z0-9]{31}$' OR p_paid_at IS NULL THEN RETURN 'receipt_invalid'; END IF;

  receipt_key := 'pix:' || p_environment || ':' || p_e2e;
  IF charge.payment_id IS NOT NULL THEN
    IF charge.end_to_end_id = p_e2e AND EXISTS (
      SELECT 1 FROM public.payment_transactions p WHERE p.id = charge.payment_id
        AND p.user_id = charge.user_id AND p.contact_id = charge.contact_id
        AND p.gateway = 'inter' AND p.external_id = receipt_key
        AND p.status = 'paid' AND p.currency = 'BRL' AND p.net_amount = charge.amount AND p.paid_at = p_paid_at
    ) THEN RETURN 'duplicate'; END IF;
    RETURN 'ledger_conflict';
  END IF;

  BEGIN
    INSERT INTO public.payment_transactions (user_id, contact_id, gateway, external_id, status, currency, amount, paid_at, product)
    SELECT charge.user_id, charge.contact_id, 'inter', receipt_key, 'paid', 'BRL',
      charge.amount, p_paid_at, contacts.produto
    FROM public.contacts WHERE id = charge.contact_id AND user_id = charge.user_id
    ON CONFLICT (user_id, gateway, external_id) DO NOTHING RETURNING id INTO receipt;
    IF receipt IS NULL THEN RETURN 'ledger_conflict'; END IF;

    UPDATE public.inter_pix_charges SET payment_id = receipt, end_to_end_id = p_e2e WHERE id = charge.id;
  EXCEPTION WHEN unique_violation THEN
    -- If the same bank receipt already belongs to another charge, undo this insert too.
    RETURN 'ledger_conflict';
  END;
  RETURN 'settled';
END;
$$;

REVOKE ALL ON FUNCTION public.crm_settle_inter_pix(text, text, text, numeric, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_settle_inter_pix(text, text, text, numeric, timestamptz) TO service_role;

-- Lease a small batch before contacting Inter. A crashed worker cannot strand
-- a payment. Rotate old, expired or never-issued rows on a slower cadence.
ALTER TABLE public.inter_pix_charges ADD COLUMN IF NOT EXISTS next_check_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS inter_pix_due_checks ON public.inter_pix_charges(environment, next_check_at, id)
  WHERE payment_id IS NULL;
GRANT UPDATE (next_check_at) ON public.inter_pix_charges TO service_role;

CREATE OR REPLACE FUNCTION public.crm_claim_inter_pix(p_environment text)
RETURNS TABLE(txid text) LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog SET lock_timeout = '3s' AS $$
  WITH due AS (
    SELECT id FROM public.inter_pix_charges
    WHERE environment = p_environment AND payment_id IS NULL AND next_check_at <= now()
    ORDER BY next_check_at, id LIMIT 8 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.inter_pix_charges c
  SET next_check_at = now() + CASE
    WHEN c.created_at < now() - interval '48 hours' THEN interval '1 day'
    ELSE interval '9 minutes' END
  FROM due WHERE c.id = due.id
  RETURNING c.txid;
$$;
REVOKE ALL ON FUNCTION public.crm_claim_inter_pix(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_claim_inter_pix(text) TO service_role;
