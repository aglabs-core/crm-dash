-- O histórico guarda a primeira ocorrência e o estado da interação mais forte.
-- Uma segunda devolução temporária pode suceder o primeiro recibo de entrega.
-- Manter o acesso do chamador, a assinatura da visão e todos os eventos originais.
-- Mesma regra de lib/email-delivery.ts. Nenhuma autorização ou decisão de envio.
SET LOCAL lock_timeout = '2s';
CREATE OR REPLACE VIEW public.email_source_summary WITH (security_invoker = true) AS
WITH evidence AS (
  SELECT m.user_id, m.category, m.source_key, m.product, m.status, m.sent_at,
         m.opened_at, m.clicked_at, m.replied_at,
         greatest(m.delivered_at, events.latest_receipt) AS receipt_at,
         greatest(m.bounced_at, events.latest_temporary) AS failure_at,
         (m.status IN ('bounced', 'failed') OR coalesce(events.permanent, false)) AS terminal
  FROM public.email_messages m
  LEFT JOIN (
    SELECT e.message_id,
           max(e.occurred_at) FILTER (WHERE e.event_type = 'delivered') AS latest_receipt,
           max(e.occurred_at) FILTER (WHERE e.event_type = 'soft_bounced') AS latest_temporary,
           count(*) FILTER (WHERE e.event_type IN ('failed', 'bounced')) > 0 AS permanent
    FROM public.email_message_events e
    WHERE e.event_type IN ('delivered','soft_bounced','bounced','failed')
    GROUP BY e.message_id
  ) events ON events.message_id = m.id
  WHERE m.direction = 'outbound' AND m.status <> 'scheduled' AND m.sent_at <= now()
), outbound AS (
  SELECT evidence.*,
         terminal OR (status = 'soft_bounced' AND failure_at IS NULL) OR
           (failure_at IS NOT NULL AND (receipt_at IS NULL OR receipt_at <= failure_at)) AS delivery_failed
  FROM evidence
)
SELECT user_id, category, source_key, product,
  count(*) AS sent,
  count(*) FILTER (WHERE NOT delivery_failed AND
    (receipt_at IS NOT NULL OR status IN ('delivered', 'opened', 'clicked', 'replied'))) AS delivered,
  count(*) FILTER (WHERE opened_at IS NOT NULL) AS opened,
  count(*) FILTER (WHERE clicked_at IS NOT NULL) AS clicked,
  count(*) FILTER (WHERE replied_at IS NOT NULL OR status = 'replied') AS replied,
  count(*) FILTER (WHERE delivery_failed) AS failed,
  count(*) FILTER (WHERE status IN ('complained', 'unsubscribed')) AS opted_out,
  max(sent_at) AS last_sent_at
FROM outbound
GROUP BY user_id, category, source_key, product;
