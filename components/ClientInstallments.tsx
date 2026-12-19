'use client';

import { StripeLinks } from './StripeLinks';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { formatCurrency, formatDate } from '@/lib/format';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle } from '@/components/ui';

const billingLabels = {
  em_atraso: { label: 'Em atraso', tone: 'red' },
  vence_hoje: { label: 'Vence hoje', tone: 'amber' },
  a_vencer: { label: 'A vencer', tone: 'gray' },
  quitadas: { label: 'Mensalidades quitadas', tone: 'emerald' },
} as const;

type Summary = { billing_status: keyof typeof billingLabels; open_count: number; review_count: number };
type Installment = {
  id: string; competence: string; due_date: string; amount: number;
  inter_issue_started_at: string | null; inter_code: string | null; inter_status: string | null;
  inter_review: string | null; inter_receipt_origin: 'BOLETO' | 'PIX' | null;
  payment: { status: string; net_amount: number; currency: string; paid_at: string | null } | null;
};

function installmentLabel(row: Installment) {
  if (row.payment?.status === 'paid' && row.payment.net_amount === row.amount && row.payment.currency === 'BRL') {
    return row.inter_receipt_origin === 'PIX' ? 'Pago via Pix' : row.inter_receipt_origin === 'BOLETO' ? 'Pago via boleto' : 'Pago';
  }
  if (row.inter_review) return 'Em revisão';
  if (row.inter_status === 'EM_PROCESSAMENTO' || (row.inter_issue_started_at && !row.inter_code)) return 'Emissão em conferência';
  return 'Em aberto';
}

export function ClientInstallments({ contactId, showEmpty }: { contactId: string; showEmpty: boolean }) {
  const [version, setVersion] = useState(0);
  const [page, setPage] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [rows, setRows] = useState<Installment[]>([]);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const pageSize = 12;

  useEffect(() => {
    const controller = new AbortController();
    const start = page * pageSize;
    void Promise.all([
      supabase.from('client_installment_status').select('billing_status,open_count,review_count')
        .eq('contact_id', contactId).abortSignal(controller.signal).maybeSingle(),
      supabase.from('client_installments').select('id,competence,due_date,amount,inter_issue_started_at,inter_code,inter_status,inter_review,inter_receipt_origin,payment:payment_transactions!client_installments_payment_id_fkey(status,net_amount,currency,paid_at)')
        .eq('contact_id', contactId).order('competence', { ascending: false }).range(start, start + pageSize)
        .abortSignal(controller.signal),
    ]).then(([status, installments]) => {
      if (controller.signal.aborted) return;
      setFailed(Boolean(status.error || installments.error));
      setSummary(status.data as Summary | null);
      const data = (installments.data ?? []) as unknown as Installment[];
      setRows(data.slice(0, pageSize));
      setHasNext(data.length > pageSize);
      setLoading(false);
    });
    return () => controller.abort();
  }, [contactId, page, version]);

  if (!showEmpty && !summary) return null;
  const badge = !loading && !failed && summary ? billingLabels[summary.billing_status] : null;

  function changePage(next: number) { setLoading(true); setPage(next); }

  return <Card>
    <CardHeader className="flex-wrap gap-2">
      <CardTitle>Mensalidades</CardTitle>
      <Button size="sm" variant="secondary" disabled={loading} onClick={() => { setLoading(true); setVersion(value => value + 1); }}>Atualizar mensalidades</Button>
    </CardHeader>
    <CardBody className="space-y-3">
      {loading && <p role="status" className="text-sm text-muted">Consultando mensalidades…</p>}
      {!loading && failed && <p role="alert" className="text-sm text-muted">Mensalidades indisponíveis. Tente atualizar.</p>}
      {!loading && !failed && !summary && <p className="text-sm text-muted">Sem mensalidades cadastradas.</p>}
      {badge && summary && <div className="flex flex-wrap items-center gap-2">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        {summary.open_count > 0 && <span className="text-sm text-muted">Em aberto ({summary.open_count})</span>}
        {summary.review_count > 0 && <span className="text-sm text-muted">Revisão de conciliação ({summary.review_count})</span>}
      </div>}
      {!loading && !failed && <ul className="divide-y divide-border">{rows.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <div>
          <p className="font-medium">Competência {row.competence.slice(5, 7)}/{row.competence.slice(0, 4)}</p>
          <p className="text-xs text-muted">Vencimento {formatDate(row.due_date)} · {installmentLabel(row)}</p>
        </div>
        <span>{formatCurrency(row.amount)}</span>
      </li>)}</ul>}
      {!loading && !failed && showEmpty && <StripeLinks contact={contactId} rows={rows} reload={() => { setLoading(true); setPage(0); setVersion(v=>v+1); }} />}
      {(page > 0 || hasNext) && <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={page === 0 || loading} onClick={() => changePage(page - 1)}>Anterior</Button>
        <Button size="sm" variant="secondary" disabled={!hasNext || loading} onClick={() => changePage(page + 1)}>Próxima</Button>
      </div>}
    </CardBody>
  </Card>;
}
