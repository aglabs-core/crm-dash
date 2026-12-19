'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { formatCurrency } from '@/lib/format';
import { Button } from '@/components/ui';

type Row = { id: string; competence: string; due_date: string; amount: number; payment: unknown;
  inter_issue_started_at: string | null; inter_review: string | null };
type Order = { installment: string; state: string; link: string | null; expires: string | null };
type View = { enabled: boolean; eligible?: boolean; orders: Order[] };
const labels: Record<string, string> = {
  reserved: 'Emissão em conferência', pending: 'Aguardando pagamento', received: 'Recebido', confirmed: 'Compra confirmada',
  review: 'Divergência em revisão', expired: 'Link expirado', canceled: 'Cancelado', refunded: 'Estornado',
  partially_refunded: 'Estorno parcial', chargeback: 'Contestação',
};
async function call(contact: string, body: object, signal?: AbortSignal) {
  const session = (await supabase.auth.getSession()).data.session;
  if (!session) throw new Error();
  const res = await fetch('/api/stripe-services', { method: 'POST', signal, redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer '+session.access_token },
    body: JSON.stringify({ ...body, contact }) });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export function StripeLinks({ contact, rows, reload }: { contact: string; rows: Row[]; reload: () => void }) {
  const [view, setView] = useState<View>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<Row | 'new'>();
  const [copied, setCopied] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void call(contact,{ action:'list', ids:rows.map(r=>r.id) },controller.signal)
      .then(setView).catch(()=>{ if (!controller.signal.aborted) setError('Cartão indisponível para este cadastro.'); });
    return () => controller.abort();
  },[contact,rows]);
  async function perform(body: object) {
    setBusy(true); setCopied('');
    setError('');
    try { await call(contact,body); select(undefined); reload(); }
    catch (e) {
      setError(e instanceof Error && e.message==='409' ? 'Confira competência, valor e vencimento. Já pode existir uma cobrança.'
        : 'Não foi possível confirmar. Atualize as mensalidades antes de tentar novamente.');
      select(undefined);
    } finally { setBusy(false); }
  }
  const active = view?.enabled && view.eligible;
  const row = selected === 'new' ? undefined : selected;
  const input = 'mt-1 block w-full rounded-md border border-border bg-transparent p-2 text-sm';
  return <section aria-label="Cartão AG LABS" className="space-y-2 border-t border-border pt-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>Cartão · Stripe</strong>
      {view && <Button size="sm" variant="secondary" disabled={!active || busy || !!selected} onClick={()=>select('new')}>Novo link</Button>}
    </div>
    {view && !active && <p className="text-xs text-muted">{!view.enabled ? 'Emissão indisponível. Confira a configuração da Stripe.' : 'Requer cliente ativo.'}</p>}
    {error && <p role="alert">{error}</p>}
    {rows.map(r=>{
      const o=view?.orders.find(v=>v.installment===r.id);
      if (!o && (!active || r.payment || r.inter_issue_started_at || r.inter_review)) return null;
      return <div key={r.id} className="flex flex-wrap items-center gap-2">
        <span>{r.competence.slice(5,7)}/{r.competence.slice(0,4)} · {formatCurrency(r.amount)}</span>
        {o ? <>
          <span>{labels[o.state]}</span>
          {o.link && <Button size="sm" variant="secondary" disabled={busy} onClick={async()=>{
            if (!o.expires || Date.parse(o.expires)<=Date.now()) { reload(); return; }
            try { await navigator.clipboard.writeText(o.link!); setCopied(r.id); }
            catch { setError('Autorize a cópia no navegador.'); }
          }}>{copied===r.id ? 'Copiado' : 'Copiar link'}</Button>}
          {o.state!=='reserved' && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>perform({action:'refresh',installment:r.id})}>Conferir</Button>}
        </> : <Button size="sm" variant="secondary" disabled={busy || !!selected} onClick={()=>select(r)}>Gerar link</Button>}
      </div>;
    })}
    {active && selected && <form className="space-y-3" onSubmit={event=>{
      event.preventDefault();
      if (busy) return;
      const data=new FormData(event.currentTarget);
      const cents=Math.round(Number(data.get('amount'))*100);
      void perform({action:'issue', month:data.get('month'), due:data.get('due'), cents});
    }}>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>Competência<input className={input} name="month" type="month" required readOnly={!!row} defaultValue={row?.competence.slice(0,7)}/></label>
        <label>Vencimento<input className={input} name="due" type="date" required readOnly={!!row} defaultValue={row?.due_date}/></label>
        <label>Valor total (R$)<input className={input} name="amount" type="number" required min="5" max="999999.99" step="0.01" readOnly={!!row} defaultValue={row?.amount}/></label>
      </div>
      <p className="text-xs text-muted">Uma mensalidade por link. Válido por 24 horas. Cartão à vista. Sem envio automático.</p>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={busy}>Confirmar emissão</Button>
      <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={()=>select(undefined)}>Cancelar</Button></div>
    </form>}
  </section>;
}
