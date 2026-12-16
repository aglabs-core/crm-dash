import type { PaymentTransaction } from './types';
import { businessMonth } from './financial-calendar';

export type RevenueRow = Pick<PaymentTransaction, 'currency' | 'status' | 'net_amount'>;

// Revenue is the net value of recorded payments. Chargebacks and canceled
// payments are excluded even if their original amount remains on the row.
export function paymentRevenue(payments: readonly RevenueRow[]): number {
  return payments.reduce((sum, payment) => sum + Math.round(netRevenue(payment) * 100), 0) / 100;
}

export function netRevenue(payment: RevenueRow): number {
  if (payment.currency !== 'BRL' || payment.status === 'refunded' || payment.status === 'canceled' || payment.status === 'chargeback') return 0;
  return Number(payment.net_amount) || 0;
}

// O acumulado inclui registros sem data. Não inventar o mês nem antecipar caixa futuro.
export function recordedPayments<T extends RevenueRow & { paid_at: string | null }>(rows: readonly T[], now: Date) {
  const cutoff = now.getTime();
  const included = rows.filter(row => !row.paid_at || Date.parse(row.paid_at) <= cutoff);
  const undated = included.filter(row => !row.paid_at && netRevenue(row) > 0);
  return { included, undatedCount: undated.length, undatedAmount: paymentRevenue(undated) };
}

export function paymentsByPeriod(payments: PaymentTransaction[], days: number | null): PaymentTransaction[] {
  if (!days) return payments;
  const cutoff = Date.now() - days * 86_400_000;
  return payments.filter((payment) => payment.paid_at && new Date(payment.paid_at).getTime() >= cutoff);
}

export function paymentProducts(payments: PaymentTransaction[]): { produto: string; revenue: number; count: number }[] {
  const grouped = new Map<string, { produto: string; revenue: number; count: number }>();
  for (const payment of payments) {
    const value = netRevenue(payment);
    if (!value) continue;
    const produto = payment.product?.trim() || 'Sem produto';
    const row = grouped.get(produto) ?? { produto, revenue: 0, count: 0 };
    row.revenue = (Math.round(row.revenue * 100) + Math.round(value * 100)) / 100;
    row.count += 1;
    grouped.set(produto, row);
  }
  return [...grouped.values()].sort((a, b) => b.revenue - a.revenue);
}

export function paymentMonthRevenue(payments: PaymentTransaction[], year: number, month: number): number {
  return paymentRevenue(payments.filter((payment) => {
    if (!payment.paid_at) return false;
    return businessMonth(payment.paid_at) === `${year}-${String(month + 1).padStart(2, '0')}`;
  }));
}
