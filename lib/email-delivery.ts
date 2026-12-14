/** Aberturas e cliques podem ser automáticos e chegar depois de uma devolução. */
type Receipt = { status: string; delivered_at?: string | null; bounced_at?: string | null };
const failedStatuses = new Set(['failed', 'bounced', 'soft_bounced']);
const legacyDeliveries = new Set(['delivered', 'opened', 'clicked', 'replied']);

export function failedDelivery(row: Receipt): boolean {
  if (failedStatuses.has(row.status)) return true;
  if (!row.bounced_at) return false;
  // Só um recibo de entrega estritamente posterior resolve uma falha anterior.
  return !(row.delivered_at && Date.parse(row.delivered_at) > Date.parse(row.bounced_at));
}

export function hasDelivery(row: Receipt): boolean {
  if (failedDelivery(row)) return false;
  return (row.delivered_at != null && Number.isFinite(Date.parse(row.delivered_at))) || legacyDeliveries.has(row.status);
}

export function hasDatedDelivery(row: Receipt): boolean {
  return !!row.delivered_at && Number.isFinite(Date.parse(row.delivered_at)) && !failedDelivery(row);
}
