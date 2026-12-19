import type { SupabaseClient } from '@supabase/supabase-js';

// Cada relação embutida fornece só a data mais recente de um tipo de evidência.
// Sem !inner, uma mensagem legada continua presente mesmo quando não tem eventos.
// Só ordenamos as relações filhas. A paginação das mensagens continua com o chamador.
export function receiptQuery(client: SupabaseClient, columns: string) {
  const relations = ['receipt', 'temporary', 'permanent'];
  const select = [columns, ...relations.map(alias => alias + ':email_message_events(occurred_at)')].join(',');
  const query = client.from('email_messages').select(select)
    .eq('receipt.event_type', 'delivered')
    .eq('temporary.event_type', 'soft_bounced')
    .in('permanent.event_type', ['failed', 'bounced']);
  for (const referencedTable of relations) {
    query.order('occurred_at', { ascending: false, referencedTable }).limit(1, { referencedTable });
  }
  return query;
}

type EventTime = { occurred_at: string };
export type Receipt = {
  status: string; delivered_at?: string | null; bounced_at?: string | null;
  receipt?: EventTime[]; temporary?: EventTime[]; permanent?: EventTime[];
};
const legacyDeliveries = new Set(['delivered', 'opened', 'clicked', 'replied']);

// O PostgreSQL preserva microssegundos. Date.parse sozinho empata eventos distintos.
export function instant(iso?: string | null) {
  if (!iso) return -Infinity;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return -Infinity;
  const fraction = iso.match(/\.(\d{1,6})/)?.[1] ?? '';
  return ms * 1000 + Number(fraction.padEnd(6, '0').slice(3));
}

// O registro preserva a primeira ocorrência e o status de maior prioridade.
// A decisão de entrega consulta também o último evento, por data de ocorrência.
export function deliveryState(row: Receipt) {
  if (row.status === 'failed' || row.status === 'bounced' || row.permanent?.length) return 'failed';
  const received = Math.max(instant(row.delivered_at), instant(row.receipt?.[0]?.occurred_at));
  const soft = instant(row.temporary?.[0]?.occurred_at);
  const legacy = instant(row.bounced_at);
  const lastFailure = Math.max(legacy, soft);
  if ((row.bounced_at && !Number.isFinite(legacy)) || (row.status === 'soft_bounced' && lastFailure === -Infinity)) {
    return row.status === 'soft_bounced' ? 'temporary' : 'failed';
  }
  if (Number.isFinite(lastFailure) && lastFailure >= received) {
    return soft === lastFailure || row.status === 'soft_bounced' ? 'temporary' : 'failed';
  }
  if (Number.isFinite(received)) return 'dated';
  return legacyDeliveries.has(row.status) ? 'legacy' : 'pending';
}

export function failedDelivery(row: Receipt): boolean {
  const state = deliveryState(row);
  return state === 'failed' || state === 'temporary';
}
export function hasDelivery(row: Receipt): boolean {
  const state = deliveryState(row);
  return state === 'dated' || state === 'legacy';
}
export function hasDatedDelivery(row: Receipt): boolean {
  return deliveryState(row) === 'dated';
}
