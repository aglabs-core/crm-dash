-- Um sinal de interação pode chegar depois de uma devolução. Não contar a
-- mensagem simultaneamente como falha e entrega. Alinhar com lib/email-delivery.ts.
-- Não reclassifica o histórico, não inicia seguimento e não altera permissões.
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE VIEW public.email_source_summary WITH (security_invoker = true) AS
WITH outbound AS (
  SELECT user_id, category, source_key, product, status, sent_at, delivered_at,
         opened_at, clicked_at, replied_at,
         (status IN ('failed', 'bounced', 'soft_bounced') OR
          (bounced_at IS NOT NULL AND (delivered_at IS NULL OR delivered_at <= bounced_at))) AS delivery_failed
  FROM public.email_messages
  WHERE direction = 'outbound' AND status <> 'scheduled' AND sent_at <= now()
)
SELECT user_id, category, source_key, product,
  count(*) AS sent,
  count(*) FILTER (WHERE NOT delivery_failed AND
    (delivered_at IS NOT NULL OR status IN ('delivered', 'opened', 'clicked', 'replied'))) AS delivered,
  count(*) FILTER (WHERE opened_at IS NOT NULL) AS opened,
  count(*) FILTER (WHERE clicked_at IS NOT NULL) AS clicked,
  count(*) FILTER (WHERE replied_at IS NOT NULL OR status = 'replied') AS replied,
  count(*) FILTER (WHERE delivery_failed) AS failed,
  count(*) FILTER (WHERE status IN ('complained', 'unsubscribed')) AS opted_out,
  max(sent_at) AS last_sent_at
FROM outbound
GROUP BY user_id, category, source_key, product;
