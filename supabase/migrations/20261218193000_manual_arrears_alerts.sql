-- A paid ledger entry alone has no due date. Use issued monthly installments
-- and route only internal tasks through the existing Antonio alert sender.
CREATE SCHEMA IF NOT EXISTS crm_arrears;
REVOKE ALL ON SCHEMA crm_arrears FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS crm_arrears.owners (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS crm_arrears.receipts (
  installment_id uuid NOT NULL REFERENCES public.client_installments(id) ON DELETE CASCADE,
  milestone smallint NOT NULL CHECK (milestone IN (30,31)),
  task_id uuid UNIQUE REFERENCES public.tasks(id) ON DELETE SET NULL,
  PRIMARY KEY (installment_id,milestone)
);
ALTER TABLE crm_arrears.owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_arrears.receipts ENABLE ROW LEVEL SECURITY;

-- Keep receipts even if an operator completes or deletes a task.
CREATE OR REPLACE FUNCTION crm_arrears.refresh_tasks()
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  item record;
  new_task uuid;
BEGIN
  IF NOT pg_try_advisory_xact_lock(18122026,3031) THEN RETURN; END IF;
  -- Serialize with reconciliation. A payment committed afterwards closes the
  -- pending task in the same transaction as the payment.
  PERFORM i.id FROM public.client_installments i
    JOIN crm_arrears.owners o USING(user_id)
    WHERE i.payment_id IS NULL AND i.due_date <= today - 30
    ORDER BY i.id FOR UPDATE OF i;

  FOR item IN
    WITH candidates AS (
      SELECT i.id,i.user_id,i.contact_id,i.due_date,i.competence,
        coalesce(nullif(trim(c.produto),''),'Serviço contratado') AS service,
        coalesce(nullif(trim(c.company),''),nullif(trim(c.name),''),'Cliente') AS customer,
        row_number() OVER (PARTITION BY i.user_id,i.contact_id ORDER BY i.due_date,i.id) AS seq
      FROM public.client_installments i
      JOIN crm_arrears.owners o USING(user_id)
      JOIN public.contacts c ON c.id=i.contact_id AND c.user_id=i.user_id
      WHERE c.status='Cliente' AND (c.account_status IS NULL OR c.account_status='ativo')
        AND i.payment_id IS NULL AND i.due_date <= today - 30
        AND i.inter_environment='production' AND i.inter_code IS NOT NULL
        AND i.inter_review IS NULL AND i.inter_status IN ('A_RECEBER','ATRASADO')
    )
    SELECT *, least(today-due_date,31) AS stage FROM candidates WHERE seq=1
  LOOP
    UPDATE public.tasks t SET status='completed'
    FROM crm_arrears.receipts r JOIN public.client_installments i ON i.id=r.installment_id
    WHERE t.id=r.task_id AND t.status='pending' AND t.user_id=item.user_id
      AND t.contact_id=item.contact_id AND i.contact_id=item.contact_id
      AND (r.installment_id<>item.id OR r.milestone<>item.stage);
    INSERT INTO crm_arrears.receipts(installment_id,milestone)
      VALUES(item.id,item.stage) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN CONTINUE; END IF;

    -- No due date and medium priority keep these out of the 8am digest.
    INSERT INTO public.tasks(user_id,contact_id,title,description,assigned_to,status,priority,due_date)
    VALUES(item.user_id,item.contact_id,
      CASE WHEN item.stage=30 THEN '30 dias em atraso'
           ELSE 'Avaliar suspensão manual' END
        || ' · ' || left(item.customer,40) || ' · ' || left(item.service,40),
      format('%s dias sem baixa no CRM. Competência %s, vencimento %s. ',today-item.due_date,
        to_char(item.competence,'MM/YYYY'),to_char(item.due_date,'DD/MM/YYYY')) ||
      CASE WHEN item.stage=30 THEN
        'Confira o banco, os acordos e a notificação ao cliente. Amanhã, revise a suspensão. Nenhum corte automático.'
      ELSE
        'Só suspenda manualmente após conferir o banco, eventuais acordos e o prazo contratual após notificação. Se faltar aviso ou prazo, aguarde.'
      END,
      'antonio','pending','Média',NULL) RETURNING id INTO new_task;
    UPDATE crm_arrears.receipts SET task_id=new_task
      WHERE installment_id=item.id AND milestone=item.stage;
  END LOOP;

  UPDATE public.tasks t SET status='completed'
  FROM crm_arrears.receipts r JOIN public.client_installments i ON i.id=r.installment_id
  JOIN public.contacts c ON c.id=i.contact_id AND c.user_id=i.user_id
  WHERE t.id=r.task_id AND t.user_id=i.user_id AND t.contact_id=i.contact_id AND t.status='pending'
    AND (i.payment_id IS NOT NULL OR c.status IS DISTINCT FROM 'Cliente'
      OR coalesce(c.account_status,'ativo')<>'ativo' OR i.inter_review IS NOT NULL
      OR coalesce(i.inter_status,'') NOT IN ('A_RECEBER','ATRASADO')
      OR i.inter_environment IS DISTINCT FROM 'production' OR i.inter_code IS NULL
      OR i.due_date>today-30 OR NOT EXISTS (SELECT 1 FROM crm_arrears.owners o WHERE o.user_id=i.user_id));
END $$;
REVOKE ALL ON FUNCTION crm_arrears.refresh_tasks() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION crm_arrears.close_alert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.tasks t SET status='completed'
    FROM crm_arrears.receipts r
    WHERE r.installment_id=NEW.id AND t.id=r.task_id AND t.user_id=NEW.user_id
      AND t.contact_id=NEW.contact_id AND t.status='pending';
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION crm_arrears.close_alert() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS close_arrears_alert ON public.client_installments;
CREATE TRIGGER close_arrears_alert AFTER UPDATE OF payment_id,inter_review,inter_status ON public.client_installments
  FOR EACH ROW WHEN (NEW.payment_id IS NOT NULL OR NEW.inter_review IS NOT NULL
    OR coalesce(NEW.inter_status,'') NOT IN ('A_RECEBER','ATRASADO'))
  EXECUTE FUNCTION crm_arrears.close_alert();
