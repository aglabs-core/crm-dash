-- Customer reminders are independent of internal D30/D31 tasks. No enrollment
-- is implicit. An operator verifies the recipient and installment before use.
CREATE TABLE IF NOT EXISTS crm_arrears.whatsapp_permissions (
  installment_id uuid PRIMARY KEY REFERENCES public.client_installments(id) ON DELETE CASCADE,
  recipient text NOT NULL CHECK (recipient ~ '^55[1-9][0-9]9[0-9]{8}$'),
  approved_at timestamptz NOT NULL DEFAULT now(),
  paused boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS crm_arrears.whatsapp_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installment_id uuid NOT NULL REFERENCES public.client_installments(id) ON DELETE CASCADE,
  milestone int NOT NULL CHECK (milestone IN (-3,0,5,25)),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  UNIQUE(installment_id,milestone)
);
ALTER TABLE crm_arrears.whatsapp_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_arrears.whatsapp_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON crm_arrears.whatsapp_permissions,crm_arrears.whatsapp_attempts FROM PUBLIC,anon,authenticated,service_role;

-- At most one transmission per execution. A lost response stays reserved.
CREATE OR REPLACE FUNCTION crm_arrears.reserve_whatsapp()
RETURNS TABLE(attempt uuid, recipient text, milestone int, due text, competence text)
LANGUAGE sql SET search_path = pg_catalog AS $$
  WITH clock AS (SELECT now() AT TIME ZONE 'America/Sao_Paulo' AS local_now),
  eligible AS (
    SELECT i.id,p.recipient,local_now::date-i.due_date AS milestone,i.due_date,i.competence
    FROM public.client_installments i
    JOIN crm_arrears.owners o USING(user_id)
    JOIN public.contacts c ON c.id=i.contact_id AND c.user_id=i.user_id
    JOIN crm_arrears.whatsapp_permissions p ON p.installment_id=i.id
    CROSS JOIN clock
    WHERE NOT p.paused AND p.approved_at<=now() AND local_now::time >= time '09:00'
      AND local_now::time < time '18:00' AND local_now::date-i.due_date IN (-3,0,5,25)
      AND c.status='Cliente' AND (c.account_status IS NULL OR c.account_status='ativo')
      AND regexp_replace(c.whatsapp,'[^0-9]','','g') IN (p.recipient,substr(p.recipient,3))
      AND i.inter_environment='production' AND i.inter_code IS NOT NULL
      AND i.inter_status IN ('A_RECEBER','ATRASADO') AND i.inter_review IS NULL AND i.payment_id IS NULL
      AND i.inter_observed_at BETWEEN now()-interval '24 hours' AND now()
      AND NOT EXISTS (SELECT FROM crm_arrears.whatsapp_attempts a
        WHERE a.installment_id=i.id AND (a.milestone=local_now::date-i.due_date OR a.accepted_at IS NULL))
    ORDER BY i.due_date,i.id LIMIT 1 FOR UPDATE OF i,p,c SKIP LOCKED
  ), claimed AS (
    INSERT INTO crm_arrears.whatsapp_attempts(installment_id,milestone)
    SELECT e.id,e.milestone FROM eligible e ON CONFLICT DO NOTHING RETURNING id,installment_id
  )
  SELECT a.id,e.recipient,e.milestone,to_char(e.due_date,'DD/MM/YYYY'),to_char(e.competence,'MM/YYYY')
  FROM eligible e JOIN claimed a ON a.installment_id=e.id
$$;
CREATE OR REPLACE FUNCTION crm_arrears.accept_whatsapp(p_attempt uuid)
RETURNS boolean LANGUAGE sql SET search_path = pg_catalog AS $$
  UPDATE crm_arrears.whatsapp_attempts SET accepted_at=now()
  WHERE id=p_attempt AND accepted_at IS NULL RETURNING true
$$;
REVOKE ALL ON FUNCTION crm_arrears.reserve_whatsapp(),crm_arrears.accept_whatsapp(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
