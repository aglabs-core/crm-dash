-- The payment ledger records receipts but has no installment or due date to match.
-- Link each monthly installment to the existing contact before issuing at Inter.
-- Reconcile into the ledger atomically, without invoking sales onboarding.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '45s';

ALTER TABLE public.payment_transactions DROP CONSTRAINT IF EXISTS payment_transactions_gateway_check;
ALTER TABLE public.payment_transactions ADD CONSTRAINT payment_transactions_gateway_check
  CHECK (gateway IN ('stripe', 'asaas', 'mercadopago', 'cakto', 'pix', '99freelas', 'inter'));
COMMENT ON COLUMN public.payment_transactions.gateway IS
  'Origem do recebimento. Inter é conciliado pela mensalidade vinculada, fora do RPC de onboarding.';

CREATE UNIQUE INDEX IF NOT EXISTS contacts_id_user_id_key ON public.contacts(id, user_id);

CREATE TABLE IF NOT EXISTS public.client_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL,
  competence date NOT NULL CHECK (extract(day FROM competence) = 1),
  due_date date NOT NULL,
  amount numeric(15,2) NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  payment_id uuid UNIQUE REFERENCES public.payment_transactions(id) DEFERRABLE INITIALLY DEFERRED,
  inter_reference text NOT NULL UNIQUE DEFAULT substr(replace(gen_random_uuid()::text, '-', ''), 1, 15)
    CHECK (inter_reference ~ '^[a-f0-9]{15}$'),
  inter_environment text CHECK (inter_environment IN ('sandbox', 'production')),
  inter_issue_started_at timestamptz,
  inter_code uuid,
  inter_status text,
  inter_observed_at timestamptz,
  inter_receipt_origin text CHECK (inter_receipt_origin IN ('BOLETO', 'PIX')),
  inter_review text,
  UNIQUE (contact_id, competence),
  UNIQUE (inter_environment, inter_code),
  FOREIGN KEY (contact_id, user_id) REFERENCES public.contacts(id, user_id) ON DELETE CASCADE,
  CHECK ((inter_environment IS NULL) = (inter_issue_started_at IS NULL)),
  CHECK (inter_code IS NULL OR inter_environment IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS client_installments_user_idx ON public.client_installments(user_id);
ALTER TABLE public.client_installments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS client_installments_read ON public.client_installments;
CREATE POLICY client_installments_read ON public.client_installments FOR SELECT TO authenticated
USING (user_id = (SELECT auth.uid()) OR EXISTS (
  SELECT 1 FROM public.admin_users WHERE id = (SELECT auth.uid())
));
REVOKE ALL ON public.client_installments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.client_installments TO authenticated;
GRANT SELECT, INSERT ON public.client_installments TO service_role;
GRANT UPDATE (inter_environment, inter_issue_started_at, inter_code, inter_status,
  inter_observed_at, inter_receipt_origin, inter_review, payment_id) ON public.client_installments TO service_role;

-- Compute on read so the date rolls over even without an Inter event.
CREATE OR REPLACE VIEW public.client_installment_status WITH (security_invoker = true) AS
SELECT i.user_id, i.contact_id,
  count(*) AS installment_count,
  count(*) FILTER (WHERE NOT balance.settled) AS open_count,
  count(*) FILTER (WHERE NOT balance.settled AND i.due_date < (now() AT TIME ZONE 'America/Sao_Paulo')::date) AS overdue_count,
  count(*) FILTER (WHERE i.inter_review IS NOT NULL) AS review_count,
  min(i.due_date) FILTER (WHERE NOT balance.settled) AS oldest_open_due_date,
  CASE
    WHEN bool_or(NOT balance.settled AND i.due_date < (now() AT TIME ZONE 'America/Sao_Paulo')::date) THEN 'em_atraso'
    WHEN bool_or(NOT balance.settled AND i.due_date = (now() AT TIME ZONE 'America/Sao_Paulo')::date) THEN 'vence_hoje'
    WHEN bool_or(NOT balance.settled) THEN 'a_vencer'
    ELSE 'quitadas'
  END AS billing_status
FROM public.client_installments i
LEFT JOIN public.payment_transactions p ON p.id = i.payment_id AND p.user_id = i.user_id AND p.contact_id = i.contact_id
CROSS JOIN LATERAL (SELECT coalesce(p.status = 'paid' AND p.currency = 'BRL' AND p.net_amount = i.amount, false) AS settled) balance
GROUP BY i.user_id, i.contact_id;

REVOKE ALL ON public.client_installment_status FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.client_installment_status TO authenticated, service_role;

-- Claim the single send attempt before any outbound request. A lost response
-- can only be recovered by looking up the existing bank charge.
CREATE OR REPLACE FUNCTION public.crm_reserve_inter_issue(
  p_installment uuid, p_user uuid, p_environment text, p_reference text, p_amount numeric, p_due_date date
)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.client_installments
  SET inter_environment = p_environment, inter_issue_started_at = now()
  WHERE id = p_installment AND user_id = p_user
    AND p_environment IN ('sandbox', 'production')
    AND inter_issue_started_at IS NULL AND payment_id IS NULL
    AND inter_reference = p_reference AND amount = p_amount AND due_date = p_due_date
    AND amount BETWEEN 2.50 AND 99999999.99
    AND due_date >= (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_bind_inter_charge(
  p_installment uuid, p_user uuid, p_environment text, p_reference text, p_code uuid,
  p_amount numeric, p_due_date date
)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.client_installments SET inter_code = p_code
  WHERE id = p_installment AND user_id = p_user AND inter_environment = p_environment
    AND inter_reference = p_reference AND p_code IS NOT NULL
    AND amount = p_amount AND due_date = p_due_date AND payment_id IS NULL
    AND (inter_code IS NULL OR inter_code = p_code);
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.crm_reconcile_inter_charge(
  p_environment text, p_code uuid, p_reference text, p_status text, p_due_date date,
  p_nominal numeric, p_received numeric, p_bank_date date, p_origin text, p_observed_at timestamptz
)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET lock_timeout = '5s' AS $$
DECLARE
  installment public.client_installments%ROWTYPE;
  receipt uuid;
  review text;
BEGIN
  SELECT * INTO installment FROM public.client_installments
  WHERE inter_environment = p_environment AND inter_code = p_code FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_charge'; END IF;
  IF p_observed_at IS NULL THEN RETURN 'invalid_observation'; END IF;
  IF installment.payment_id IS NULL AND p_observed_at < installment.inter_observed_at THEN RETURN 'stale_observation'; END IF;

  review := CASE
    WHEN p_reference IS DISTINCT FROM installment.inter_reference THEN 'reference_mismatch'
    WHEN p_due_date IS DISTINCT FROM installment.due_date THEN 'due_date_mismatch'
    WHEN p_nominal IS DISTINCT FROM installment.amount THEN 'nominal_mismatch'
    WHEN p_status IS NULL OR p_status NOT IN ('RECEBIDO', 'A_RECEBER', 'ATRASADO', 'MARCADO_RECEBIDO',
      'EM_PROCESSAMENTO', 'CANCELADO', 'EXPIRADO', 'FALHA_EMISSAO', 'PROTESTO') THEN 'unknown_status'
    WHEN p_status = 'MARCADO_RECEBIDO' THEN 'manually_marked'
    WHEN p_status IN ('CANCELADO', 'EXPIRADO', 'FALHA_EMISSAO', 'PROTESTO') THEN 'bank_exception'
    WHEN p_status = 'RECEBIDO' AND p_received IS DISTINCT FROM installment.amount THEN 'received_mismatch'
    WHEN p_status = 'RECEBIDO' AND (p_bank_date IS NULL OR p_origin IS NULL OR p_origin NOT IN ('BOLETO', 'PIX')) THEN 'receipt_incomplete'
  END;

  IF installment.payment_id IS NOT NULL THEN
    IF p_status <> 'RECEBIDO' THEN RETURN 'already_settled'; END IF;
    IF review IS NULL AND EXISTS (
      SELECT 1 FROM public.payment_transactions p WHERE p.id = installment.payment_id
        AND p.user_id = installment.user_id AND p.contact_id = installment.contact_id
        AND p.gateway = 'inter' AND p.external_id = p_code::text
        AND p.status = 'paid' AND p.currency = 'BRL' AND p.net_amount = installment.amount
        AND p.paid_at = (p_bank_date::timestamp AT TIME ZONE 'America/Sao_Paulo')
        AND installment.inter_receipt_origin = p_origin
    ) THEN RETURN 'duplicate'; END IF;
    review := coalesce(review, 'ledger_conflict');
  ELSIF review IS NULL AND p_status = 'RECEBIDO' THEN
    INSERT INTO public.payment_transactions (user_id, contact_id, gateway, external_id, status, currency, amount, paid_at, product)
    SELECT installment.user_id, installment.contact_id, 'inter', p_code::text, 'paid', 'BRL',
      installment.amount, p_bank_date::timestamp AT TIME ZONE 'America/Sao_Paulo', contacts.produto
    FROM public.contacts WHERE id = installment.contact_id AND user_id = installment.user_id
    ON CONFLICT (user_id, gateway, external_id) DO NOTHING RETURNING id INTO receipt;
    IF receipt IS NOT NULL THEN
      UPDATE public.client_installments SET payment_id = receipt, inter_status = p_status,
        inter_receipt_origin = p_origin, inter_observed_at = p_observed_at, inter_review = NULL
      WHERE id = installment.id;
      RETURN 'settled';
    END IF;
    review := 'ledger_conflict';
  END IF;

  UPDATE public.client_installments
  SET inter_status = CASE WHEN payment_id IS NULL AND length(p_status) <= 30 THEN p_status ELSE inter_status END,
    inter_observed_at = p_observed_at, inter_review = review
  WHERE id = installment.id AND (inter_observed_at IS NULL OR inter_observed_at <= p_observed_at);
  RETURN coalesce(review, 'open');
END;
$$;

REVOKE ALL ON FUNCTION public.crm_reserve_inter_issue(uuid, uuid, text, text, numeric, date),
  public.crm_bind_inter_charge(uuid, uuid, text, text, uuid, numeric, date),
  public.crm_reconcile_inter_charge(text, uuid, text, text, date, numeric, numeric, date, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_reserve_inter_issue(uuid, uuid, text, text, numeric, date),
  public.crm_bind_inter_charge(uuid, uuid, text, text, uuid, numeric, date),
  public.crm_reconcile_inter_charge(text, uuid, text, text, date, numeric, numeric, date, text, timestamptz)
  TO service_role;
