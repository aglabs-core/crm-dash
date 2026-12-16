/** Contagens locais agregadas. Nunca usar este bloco para liberar acesso ou dar baixa. */
export type SubscriptionEvidence = {
  version: 1;
  basis: 'current_active_status_and_local_history';
  statusActive: number;
  withReferences: number;
  withInvoiceHistory: number;
  withBoth: number;
};

export function projectSubscriptionEvidence(
  input: unknown, product: string, accounts: number | null, classified: number | null,
): SubscriptionEvidence {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Evidência de assinatura inválida');
  const { version, basis, statusActive, withReferences, withInvoiceHistory, withBoth } = input as SubscriptionEvidence;
  if (product !== 'barberias' || version !== 1 || basis !== 'current_active_status_and_local_history'
    || [statusActive, withReferences, withInvoiceHistory, withBoth].some(n => !Number.isSafeInteger(n) || n < 0)
    || accounts === null || statusActive !== classified || statusActive > accounts
    || withReferences > statusActive || withInvoiceHistory > statusActive
    || withBoth > Math.min(withReferences, withInvoiceHistory)
    || withReferences - withBoth > statusActive - withInvoiceHistory
  ) throw new Error('Conjuntos de assinatura inconsistentes');
  return { version, basis, statusActive, withReferences, withInvoiceHistory, withBoth };
}
