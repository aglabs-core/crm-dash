-- Problema: o CRM sabia se a conta do produto estava em teste, encerrada ou
-- assinando, mas não em que ponto do uso ela parou. Os marcos "configuração
-- inicial concluída" e "primeiro agendamento recebido" chegavam só como nota na
-- linha do tempo, sem campo que a Órbita ou o painel pudessem filtrar. Para
-- retomar testes encerrados por grau de ativação era preciso cruzar o painel do
-- produto com o CRM à mão (Barberias #162).
--
-- Esta migration:
-- 1. cria contacts.account_activation (cadastrada < configurada <
--    primeira_reserva) e contacts.account_activation_at;
-- 2. faz o receptor de eventos de conta avançar a etapa, nunca recuar;
-- 3. preenche a etapa a partir do histórico já gravado em account_events.
--
-- Só toca contacts e a função do receptor. As tabelas do site institucional
-- (blog_posts, blog_comments, admin_users, leads_institucional) não mudam.
-- Colunas novas são anuláveis e sem default: não reescrevem a tabela.
-- Idempotente: pode ser aplicada de novo sem efeito.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS account_activation text,
  ADD COLUMN IF NOT EXISTS account_activation_at timestamptz;
UPDATE public.contacts SET account_activation = NULL
  WHERE account_activation IS NOT NULL AND account_activation NOT IN ('cadastrada', 'configurada', 'primeira_reserva');
ALTER TABLE public.contacts DROP CONSTRAINT IF EXISTS contacts_account_activation_check;
ALTER TABLE public.contacts ADD CONSTRAINT contacts_account_activation_check
  CHECK (account_activation IS NULL OR account_activation IN ('cadastrada', 'configurada', 'primeira_reserva'));
COMMENT ON COLUMN public.contacts.account_activation IS
  'Etapa de uso da conta no produto, alimentada pelos eventos de conta: cadastrada, configurada (agenda pronta) ou primeira_reserva. Só avança. Não é etapa do funil.';

CREATE OR REPLACE FUNCTION crm_ledger_private.activation_rank(stage text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE stage WHEN 'cadastrada' THEN 1 WHEN 'configurada' THEN 2 WHEN 'primeira_reserva' THEN 3 ELSE 0 END
$$;
CREATE OR REPLACE FUNCTION crm_ledger_private.activation_stage(ev text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE ev WHEN 'account.created' THEN 'cadastrada' WHEN 'trial.started' THEN 'cadastrada'
    WHEN 'onboarding.completed' THEN 'configurada' WHEN 'first_appointment' THEN 'primeira_reserva' ELSE NULL END
$$;
REVOKE ALL ON FUNCTION crm_ledger_private.activation_rank(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION crm_ledger_private.activation_stage(text) FROM PUBLIC, anon, authenticated;

-- Mesmo receptor de 20261022130000, com a etapa de ativação no fim.
CREATE OR REPLACE FUNCTION public.crm_ingest_account_event(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE addr text := lower(btrim(p->>'owner_email')); at timestamptz := (p->>'occurred_at')::timestamptz;
  ev text := p->>'event'; cid uuid; account text; promote text; label text; product text := coalesce(nullif(p->>'product', ''), 'barberias');
  stage text := crm_ledger_private.activation_stage(p->>'event');
BEGIN
  IF NOT crm_ledger_private.valid_address(addr) OR at IS NULL OR at > now() + interval '5 minutes'
    OR coalesce(p->>'event_key', '') = '' OR length(p->>'event_key') > 300 THEN RAISE EXCEPTION 'invalid account event'; END IF;
  account := CASE ev WHEN 'account.created' THEN 'trial' WHEN 'trial.started' THEN 'trial'
    WHEN 'trial.ended' THEN 'trial_encerrado' WHEN 'subscription.active' THEN 'ativo'
    WHEN 'subscription.canceled' THEN 'cancelado'
    WHEN 'account.access_granted' THEN 'ativo' WHEN 'account.access_revoked' THEN 'cancelado' ELSE NULL END;
  promote := CASE ev WHEN 'account.created' THEN 'Lead' WHEN 'trial.started' THEN 'Lead'
    WHEN 'subscription.active' THEN 'Cliente' WHEN 'subscription.canceled' THEN 'Inativo' ELSE NULL END;
  label := CASE ev WHEN 'account.created' THEN 'conta criada, teste grátis iniciado'
    WHEN 'trial.started' THEN 'teste grátis iniciado' WHEN 'onboarding.completed' THEN 'configuração inicial concluída'
    WHEN 'first_appointment' THEN 'primeiro agendamento recebido' WHEN 'trial.ended' THEN 'teste grátis encerrado'
    WHEN 'subscription.active' THEN 'assinatura ativa' WHEN 'subscription.canceled' THEN 'assinatura cancelada'
    WHEN 'account.access_granted' THEN 'acesso ativo por cortesia/vitalício (não representa pagamento)'
    WHEN 'account.access_revoked' THEN 'acesso de cortesia encerrado' ELSE NULL END;
  IF label IS NULL THEN RAISE EXCEPTION 'unknown account event'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('email-ledger:' || addr, 0));
  IF EXISTS (SELECT 1 FROM crm_ledger_private.account_events WHERE event_key = p->>'event_key') THEN
    RETURN jsonb_build_object('ok', true, 'status', 'duplicate');
  END IF;
  cid := crm_ledger_private.resolve_contact(addr, NULL, jsonb_build_object(
    'name', coalesce(nullif(p->>'owner_name', ''), p->>'account_name'), 'company', p->>'account_name',
    'status', CASE promote WHEN 'Cliente' THEN 'Cliente' WHEN 'Inativo' THEN 'Inativo' ELSE 'Lead' END, 'origin', 'cadastro', 'product', product, 'account_status', account,
    'account_ref', p->>'account_ref', 'account_authoritative', 'true', 'promote_status', promote));
  INSERT INTO crm_ledger_private.account_events(event_key, contact_id, event, occurred_at) VALUES (p->>'event_key', cid, ev, at);
  INSERT INTO public.activities(user_id, contact_id, type, channel, content)
  VALUES (crm_ledger_private.tenant(), cid, 'note', 'sistema',
    initcap(product) || ': ' || label || coalesce(' — ' || nullif(left(p->>'account_name', 120), ''), '') || '.');
  -- Marcos chegam fora de ordem (reenvio, rede): a etapa só avança.
  IF stage IS NOT NULL THEN
    UPDATE public.contacts SET account_activation = stage, account_activation_at = at
      WHERE id = cid AND crm_ledger_private.activation_rank(account_activation) < crm_ledger_private.activation_rank(stage);
  END IF;
  PERFORM crm_ledger_private.bind_email_identity(cid, addr);
  RETURN jsonb_build_object('ok', true, 'status', 'recorded', 'contact_id', cid);
END
$$;

REVOKE ALL ON FUNCTION public.crm_ingest_account_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.crm_ingest_account_event(jsonb) TO service_role;

-- Histórico: a etapa mais avançada já registrada para cada contato.
WITH best AS (
  SELECT DISTINCT ON (contact_id) contact_id, crm_ledger_private.activation_stage(event) AS stage, occurred_at
  FROM crm_ledger_private.account_events
  WHERE crm_ledger_private.activation_stage(event) IS NOT NULL
  ORDER BY contact_id, crm_ledger_private.activation_rank(crm_ledger_private.activation_stage(event)) DESC, occurred_at ASC
)
UPDATE public.contacts c SET account_activation = best.stage, account_activation_at = best.occurred_at
  FROM best
  WHERE c.id = best.contact_id
    AND crm_ledger_private.activation_rank(c.account_activation) < crm_ledger_private.activation_rank(best.stage);

NOTIFY pgrst, 'reload schema';
COMMIT;
