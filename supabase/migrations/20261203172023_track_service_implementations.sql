-- A commercial stage and recent notes cannot identify the current delivery of
-- each contracted service. Store a contract and its append-only progress here.

CREATE SCHEMA IF NOT EXISTS crm_delivery_private;
REVOKE ALL ON SCHEMA crm_delivery_private FROM PUBLIC;
GRANT USAGE ON SCHEMA crm_delivery_private TO authenticated;

CREATE TABLE IF NOT EXISTS public.service_implementations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  contract_ref text NOT NULL CHECK (length(btrim(contract_ref)) BETWEEN 1 AND 120),
  service_name text NOT NULL CHECK (length(btrim(service_name)) BETWEEN 1 AND 100),
  payment_transaction_id uuid UNIQUE REFERENCES public.payment_transactions(id) ON DELETE SET NULL,
  technical_agent text CHECK (technical_agent ~ '^[a-z0-9-]{2,40}$'),
  UNIQUE (contact_id, contract_ref)
);

CREATE TABLE IF NOT EXISTS public.service_implementation_updates (
  implementation_id uuid NOT NULL REFERENCES public.service_implementations(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  request_id uuid NOT NULL,
  stage smallint NOT NULL CHECK (stage BETWEEN 1 AND 5),
  customer_summary text CHECK (length(btrim(customer_summary)) BETWEEN 1 AND 500),
  next_milestone text CHECK (length(btrim(next_milestone)) BETWEEN 1 AND 300),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 500),
  source_activity_id uuid REFERENCES public.activities(id) ON DELETE SET NULL,
  recorded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  technical_agent text,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (implementation_id, revision),
  UNIQUE (implementation_id, request_id),
  CHECK ((customer_summary IS NULL) = (next_milestone IS NULL))
);

CREATE INDEX IF NOT EXISTS service_implementations_owner_idx ON public.service_implementations(user_id);
CREATE INDEX IF NOT EXISTS implementation_updates_activity_idx ON public.service_implementation_updates(source_activity_id)
  WHERE source_activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS implementation_updates_recorder_idx ON public.service_implementation_updates(recorded_by)
  WHERE recorded_by IS NOT NULL;

ALTER TABLE public.service_implementations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_implementation_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.service_implementations, public.service_implementation_updates FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.service_implementations, public.service_implementation_updates TO authenticated, service_role;
GRANT UPDATE (technical_agent) ON public.service_implementations TO service_role;
GRANT INSERT ON public.service_implementation_updates TO service_role;

DROP POLICY IF EXISTS implementations_read ON public.service_implementations;
CREATE POLICY implementations_read ON public.service_implementations FOR SELECT TO authenticated
USING ((user_id = (SELECT auth.uid()) AND EXISTS (
  SELECT 1 FROM public.contacts c WHERE c.id = contact_id AND c.user_id = (SELECT auth.uid())
)) OR EXISTS (
  SELECT 1 FROM public.admin_users a WHERE a.id = (SELECT auth.uid())
));

DROP POLICY IF EXISTS implementation_updates_read ON public.service_implementation_updates;
CREATE POLICY implementation_updates_read ON public.service_implementation_updates FOR SELECT TO authenticated
USING (EXISTS (
  SELECT 1 FROM public.service_implementations i WHERE i.id = implementation_id
));

-- Private implementation behind the authenticated API. The row lock and the
-- receipt are shared with the technical path, so stale saves cannot undo work.
CREATE OR REPLACE FUNCTION crm_delivery_private.record_update(
  p_id uuid, p_contact_id uuid, p_contract_ref text, p_service_name text,
  p_payment_transaction_id uuid, p_technical_agent text, p_expected_revision integer,
  p_request_id uuid, p_stage integer, p_customer_summary text, p_next_milestone text,
  p_evidence text, p_source_activity_id uuid, p_confirmed_setup boolean, p_confirmed_acceptance boolean
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  contact_owner uuid;
  implementation public.service_implementations%ROWTYPE;
  current_update public.service_implementation_updates%ROWTYPE;
  recorded_revision integer;
  revision_number integer;
  selected_payment uuid;
BEGIN
  SELECT c.user_id INTO contact_owner FROM public.contacts c
  WHERE c.id = p_contact_id AND (c.user_id = actor OR EXISTS (
    SELECT 1 FROM public.admin_users a WHERE a.id = actor
  ));
  IF contact_owner IS NULL THEN RAISE EXCEPTION 'Contato indisponível' USING ERRCODE = '42501'; END IF;

  IF p_expected_revision = 0 THEN
    INSERT INTO public.service_implementations (id, user_id, contact_id, contract_ref, service_name)
    VALUES (p_id, contact_owner, p_contact_id, lower(btrim(p_contract_ref)), btrim(p_service_name))
    ON CONFLICT (id) DO NOTHING;
  END IF;

  SELECT * INTO implementation FROM public.service_implementations i
  WHERE i.id = p_id AND i.contact_id = p_contact_id AND i.user_id = contact_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Implantação indisponível' USING ERRCODE = '42501'; END IF;

  SELECT u.revision INTO recorded_revision FROM public.service_implementation_updates u
  WHERE u.implementation_id = p_id AND u.request_id = p_request_id;
  IF FOUND THEN RETURN recorded_revision; END IF;

  SELECT * INTO current_update FROM public.service_implementation_updates u
  WHERE u.implementation_id = p_id ORDER BY u.revision DESC LIMIT 1;
  revision_number := coalesce(current_update.revision, 0);
  IF p_expected_revision IS DISTINCT FROM revision_number THEN
    RAISE EXCEPTION 'Andamento atualizado por outra pessoa. Recarregue a ficha.' USING ERRCODE = '40001';
  END IF;

  IF p_source_activity_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.activities a
    WHERE a.id = p_source_activity_id AND a.contact_id = p_contact_id AND a.user_id = contact_owner
  ) THEN RAISE EXCEPTION 'Atividade de evidência incompatível' USING ERRCODE = '23514'; END IF;

  IF p_stage IS NULL OR p_stage NOT BETWEEN 1 AND 5
    OR (revision_number = 0 AND (p_stage = 5 OR (p_stage > 1 AND p_source_activity_id IS NULL)))
    OR (revision_number > 0 AND p_stage NOT BETWEEN current_update.stage AND current_update.stage + 1)
  THEN RAISE EXCEPTION 'Transição de implantação inválida' USING ERRCODE = '23514'; END IF;

  IF implementation.payment_transaction_id IS NOT NULL
    AND p_payment_transaction_id IS NOT NULL
    AND p_payment_transaction_id <> implementation.payment_transaction_id
  THEN RAISE EXCEPTION 'O pagamento de implantação já foi vinculado' USING ERRCODE = '23514'; END IF;

  selected_payment := coalesce(implementation.payment_transaction_id, p_payment_transaction_id);
  -- A human classifies the approved setup payment. Check the ledger only
  -- when establishing the link or first releasing a contracted implementation.
  IF (p_stage > 1 AND (revision_number = 0 OR current_update.stage = 1))
    OR selected_payment IS DISTINCT FROM implementation.payment_transaction_id
  THEN
    IF p_confirmed_setup IS NOT TRUE THEN
      RAISE EXCEPTION 'Confirme contrato, escopo e finalidade do pagamento de implantação' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM public.payment_transactions t
    WHERE t.id = selected_payment AND t.contact_id = p_contact_id
      AND t.user_id = contact_owner AND t.status = 'paid'
    FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pagamento de implantação confirmado é obrigatório' USING ERRCODE = '23514'; END IF;
  END IF;

  IF p_stage = 5 AND current_update.stage = 4 AND (p_source_activity_id IS NULL OR p_confirmed_acceptance IS NOT TRUE) THEN
    RAISE EXCEPTION 'Vincule a atividade existente com o aceite escrito' USING ERRCODE = '23514';
  END IF;

  UPDATE public.service_implementations SET payment_transaction_id = selected_payment,
    technical_agent = nullif(btrim(p_technical_agent), '') WHERE id = p_id;
  INSERT INTO public.service_implementation_updates (
    implementation_id, revision, request_id, stage, customer_summary, next_milestone, evidence,
    source_activity_id, recorded_by
  ) VALUES (
    p_id, revision_number + 1, p_request_id, p_stage, nullif(btrim(p_customer_summary), ''),
    nullif(btrim(p_next_milestone), ''), btrim(p_evidence), p_source_activity_id, actor
  );
  RETURN revision_number + 1;
END;
$$;
REVOKE ALL ON FUNCTION crm_delivery_private.record_update(uuid, uuid, text, text, uuid, text, integer, uuid, integer, text, text, text, uuid, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION crm_delivery_private.record_update(uuid, uuid, text, text, uuid, text, integer, uuid, integer, text, text, text, uuid, boolean, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.record_implementation_update(
  p_id uuid, p_contact_id uuid, p_contract_ref text, p_service_name text,
  p_payment_transaction_id uuid, p_technical_agent text, p_expected_revision integer,
  p_request_id uuid, p_stage integer, p_customer_summary text, p_next_milestone text,
  p_evidence text, p_source_activity_id uuid, p_confirmed_setup boolean, p_confirmed_acceptance boolean
)
RETURNS integer LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT crm_delivery_private.record_update(
    p_id, p_contact_id, p_contract_ref, p_service_name, p_payment_transaction_id, p_technical_agent,
    p_expected_revision, p_request_id, p_stage, p_customer_summary, p_next_milestone, p_evidence, p_source_activity_id,
    p_confirmed_setup, p_confirmed_acceptance
  );
$$;
REVOKE ALL ON FUNCTION public.record_implementation_update(uuid, uuid, text, text, uuid, text, integer, uuid, integer, text, text, text, uuid, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_implementation_update(uuid, uuid, text, text, uuid, text, integer, uuid, integer, text, text, text, uuid, boolean, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.read_technical_implementation(p_id uuid, p_agent text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('etapa', u.stage, 'revisao', u.revision)
  FROM public.service_implementations i
  JOIN public.service_implementation_updates u ON u.implementation_id = i.id
  WHERE i.id = p_id AND i.technical_agent = p_agent AND u.stage BETWEEN 2 AND 4
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = i.contact_id AND c.user_id = i.user_id)
    AND u.revision = (SELECT max(v.revision) FROM public.service_implementation_updates v WHERE v.implementation_id = i.id);
$$;
REVOKE ALL ON FUNCTION public.read_technical_implementation(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_technical_implementation(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.record_technical_implementation(
  p_id uuid, p_agent text, p_expected_revision integer, p_request_id uuid, p_stage integer, p_evidence text
)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  current_update public.service_implementation_updates%ROWTYPE;
  recorded_revision integer;
BEGIN
  PERFORM 1 FROM public.service_implementations i WHERE i.id = p_id AND i.technical_agent = p_agent
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = i.contact_id AND c.user_id = i.user_id)
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT u.revision INTO recorded_revision FROM public.service_implementation_updates u
  WHERE u.implementation_id = p_id AND u.request_id = p_request_id AND u.technical_agent = p_agent;
  IF FOUND THEN RETURN recorded_revision; END IF;
  SELECT * INTO current_update FROM public.service_implementation_updates u
  WHERE u.implementation_id = p_id ORDER BY u.revision DESC LIMIT 1;
  IF NOT FOUND OR p_expected_revision IS DISTINCT FROM current_update.revision
    OR current_update.stage NOT BETWEEN 2 AND 4
    OR p_stage IS NULL OR p_stage NOT BETWEEN current_update.stage AND least(4, current_update.stage + 1)
  THEN RETURN NULL; END IF;

  INSERT INTO public.service_implementation_updates (
    implementation_id, revision, request_id, stage, customer_summary, next_milestone, evidence, technical_agent
  ) VALUES (
    p_id, current_update.revision + 1, p_request_id, p_stage,
    CASE WHEN p_stage = current_update.stage THEN current_update.customer_summary END,
    CASE WHEN p_stage = current_update.stage THEN current_update.next_milestone END,
    btrim(p_evidence), p_agent
  );
  RETURN current_update.revision + 1;
END;
$$;
REVOKE ALL ON FUNCTION public.record_technical_implementation(uuid, text, integer, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_technical_implementation(uuid, text, integer, uuid, integer, text) TO service_role;

-- Called only by the authenticated Maia workflow using its bound sender and
-- owner. Match independently of the legacy lookup and fail closed on ambiguity.
CREATE OR REPLACE FUNCTION public.lookup_customer_implementation(p_owner uuid, p_sender text, p_contact uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  contacts uuid[];
  implementations uuid[];
  selected_service text;
  latest public.service_implementation_updates%ROWTYPE;
BEGIN
  IF p_sender IS NULL OR p_sender !~ '^[0-9]{10,13}$' THEN
    RETURN jsonb_build_object('estado', 'confirmacao_necessaria');
  END IF;
  SELECT array_agg(id) INTO contacts FROM (
    SELECT c.id FROM public.contacts c WHERE c.user_id = p_owner
      AND (c.whatsapp = p_sender OR c.phone IN (p_sender,
        CASE WHEN left(p_sender, 2) = '55' THEN '+' || p_sender ELSE '+55' || p_sender END))
    LIMIT 2
  ) matched;
  IF coalesce(cardinality(contacts), 0) <> 1 OR contacts[1] IS DISTINCT FROM p_contact THEN
    RETURN jsonb_build_object('estado', 'confirmacao_necessaria');
  END IF;
  SELECT array_agg(id) INTO implementations FROM (
    SELECT i.id FROM public.service_implementations i WHERE i.contact_id = p_contact AND i.user_id = p_owner
    LIMIT 2
  ) matched;
  IF implementations IS NULL THEN RETURN jsonb_build_object('estado', 'sem_andamento'); END IF;
  IF cardinality(implementations) > 1 THEN RETURN jsonb_build_object('estado', 'confirmar_servico'); END IF;

  SELECT i.service_name INTO selected_service FROM public.service_implementations i WHERE i.id = implementations[1];
  SELECT * INTO latest FROM public.service_implementation_updates u
  WHERE u.implementation_id = implementations[1] ORDER BY u.revision DESC LIMIT 1;
  IF latest.customer_summary IS NULL THEN RETURN jsonb_build_object('estado', 'em_revisao'); END IF;
  RETURN jsonb_build_object('estado', 'disponivel', 'servico', selected_service, 'etapa', latest.stage,
    'resumo', latest.customer_summary, 'proximo_marco', latest.next_milestone);
END;
$$;
REVOKE ALL ON FUNCTION public.lookup_customer_implementation(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_customer_implementation(uuid, text, uuid) TO service_role;
