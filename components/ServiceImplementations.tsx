'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Button, Card, CardBody, CardHeader, CardTitle, Field, Input, Select, Textarea } from '@/components/ui';
import { formatDate, formatCurrency } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import type { Activity, PaymentTransaction } from '@/lib/types';

const stages = [
  'Contratação e confirmação financeira',
  'Configuração e preparação',
  'Conexões aprovadas',
  'Testes finais e aceite',
  'Operação e suporte',
];

type Update = {
  revision: number; stage: number; customer_summary: string | null; next_milestone: string | null;
  evidence: string; source_activity_id: string | null; recorded_at: string; recorded_by: string | null;
  technical_agent: string | null;
};
type Implementation = {
  id: string; service_name: string; contract_ref: string; technical_agent: string | null;
  payment_transaction_id: string | null; service_implementation_updates: Update[];
};
type Paid = Pick<PaymentTransaction, 'id' | 'product' | 'gateway' | 'amount' | 'currency' | 'paid_at'>;

const updateFields = 'revision,stage,customer_summary,next_milestone,evidence,source_activity_id,recorded_at,recorded_by,technical_agent';
const latest = (row?: Implementation) => row?.service_implementation_updates[0];

function History({ id }: { id: string }) {
  const [entries, setEntries] = useState<Update[]>([]);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function loadHistory() {
    setLoading(true);
    setError(false);
    let query = supabase.from('service_implementation_updates').select(updateFields)
      .eq('implementation_id', id).order('revision', { ascending: false }).limit(20);
    if (entries.length) query = query.lt('revision', entries[entries.length - 1].revision);
    const result = await query;
    if (result.error) setError(true);
    else {
      setEntries([...entries, ...result.data]);
      setMore(result.data.length === 20);
    }
    setLoading(false);
  }
  return (
    <div className="space-y-2">
      {entries.length > 0 && <ol className="space-y-2 border-l pl-3 text-sm">
        {entries.map(entry => <li key={entry.revision}>
          <p className="font-medium">{formatDate(entry.recorded_at)} · {stages[entry.stage - 1]}</p>
          <p className="break-words">{entry.evidence}</p>
          {entry.customer_summary && <p className="break-words text-muted">{entry.customer_summary} · {entry.next_milestone}</p>}
          <p className="break-words text-xs text-muted">{entry.technical_agent ?? entry.recorded_by ?? 'Autor indisponível'}
            {entry.source_activity_id && ` · Atividade ${entry.source_activity_id}`}</p>
        </li>)}
      </ol>}
      {error && <p role="alert" className="text-sm text-red-600">Não foi possível carregar o histórico.</p>}
      {more && <Button size="sm" variant="ghost" loading={loading} onClick={() => void loadHistory()}>
        {entries.length ? 'Carregar atualizações anteriores' : 'Ver histórico'}
      </Button>}
    </div>
  );
}

function ImplementationForm({ contactId, ownerId, row, activities, onDone }: {
  contactId: string; ownerId: string; row?: Implementation; activities: Activity[]; onDone: (saved: boolean) => void;
}) {
  const current = latest(row);
  const [stage, setStage] = useState(current?.stage ?? 1);
  const [payments, setPayments] = useState<Paid[]>([]);
  const [paymentState, setPaymentState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const receipt = useRef<{ id: string; requestId: string; signature: string } | null>(null);
  useEffect(() => {
    if (row?.payment_transaction_id) return;
    let active = true;
    void supabase.from('payment_transactions').select('id,product,gateway,amount,currency,paid_at')
      .eq('contact_id', contactId).eq('user_id', ownerId).eq('status', 'paid').order('paid_at', { ascending: false })
      .then(result => {
        if (!active) return;
        setPayments(result.data ?? []);
        setPaymentState(result.error ? 'error' : 'ready');
      });
    return () => { active = false; };
  }, [contactId, ownerId, row?.payment_transaction_id]);

  const importing = !row && stage > 1;
  const accepting = current?.stage === 4 && stage === 5;
  const requiresPayment = stage > 1 && !row?.payment_transaction_id;
  const requiresSetupConfirmation = stage > 1 && (!current || current.stage === 1);
  const stageChoices = current
    ? [current.stage, current.stage + 1].filter(value => value <= stages.length)
    : [1, 2, 3, 4];

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '').trim();
    if (Boolean(field('summary')) !== Boolean(field('milestone'))) {
      setError('Preencha o resumo e o próximo marco juntos para liberar a consulta da Maia.');
      return;
    }
    const args = {
      p_contact_id: contactId, p_contract_ref: row?.contract_ref ?? field('contract'),
      p_service_name: row?.service_name ?? field('service'),
      p_payment_transaction_id: field('payment') || null, p_technical_agent: field('agent') || null,
      p_expected_revision: current?.revision ?? 0, p_stage: stage, p_evidence: field('evidence'),
      p_customer_summary: field('summary') || null, p_next_milestone: field('milestone') || null,
      p_source_activity_id: field('activity') || null,
      p_confirmed_setup: form.has('setupConfirmed'), p_confirmed_acceptance: form.has('acceptanceConfirmed'),
    };
    const signature = JSON.stringify(args);
    const id = row?.id ?? receipt.current?.id ?? crypto.randomUUID();
    if (receipt.current?.signature !== signature) {
      receipt.current = { id, requestId: crypto.randomUUID(), signature };
    }
    setSaving(true);
    setError('');
    try {
      const result = await supabase.rpc('record_implementation_update', {
        ...args, p_id: id, p_request_id: receipt.current.requestId,
      });
      if (result.error) {
        const messages: Record<string, string> = {
          '40001': 'Houve uma atualização concorrente. Recarregue a ficha antes de salvar.',
          '23505': 'A referência da contratação ou o pagamento já está em uso.',
          '23514': 'Revise a etapa e as evidências. Confirme se o pagamento continua válido.',
        };
        setError(messages[result.error.code] ?? 'Não foi possível salvar a implantação.');
        return;
      }
      toast.success('Implantação registrada');
      onDone(true);
    } catch {
      setError('Falha de conexão. Tente enviar novamente.');
    } finally {
      setSaving(false);
    }
  }

  return <form className="space-y-3 rounded-lg border p-4" onSubmit={save}>
    {!row && <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Nome do serviço para o cliente" htmlFor="delivery-service" required>
        <Input id="delivery-service" name="service" maxLength={100} required />
      </Field>
      <Field label="Referência privada da contratação" htmlFor="delivery-contract" required>
        <Input id="delivery-contract" name="contract" maxLength={120} required />
      </Field>
    </div>}
    <Field label="Etapa da implantação" htmlFor="delivery-stage">
      <Select id="delivery-stage" value={stage} onChange={event => setStage(Number(event.target.value))}>
        {stageChoices.map(value => <option key={value} value={value}>{value}. {stages[value - 1]}</option>)}
      </Select>
    </Field>
    {!row?.payment_transaction_id && <Field label="Pagamento confirmado da implantação" htmlFor="delivery-payment"
      hint="Confira a proposta e a transação no gateway antes de vincular. Use a implantação avulsa correspondente à contratação." required={requiresPayment}>
      <Select id="delivery-payment" name="payment" defaultValue="" required={requiresPayment} disabled={paymentState !== 'ready'}>
        <option value="">{paymentState === 'loading' ? 'Carregando pagamentos…' : 'Selecione um pagamento'}</option>
        {payments.map(p => <option key={p.id} value={p.id}>
          {formatDate(p.paid_at)} · {p.gateway} · {p.product || 'sem produto'} · {p.currency === 'BRL' ? formatCurrency(p.amount) : `${p.currency} ${p.amount}`}
        </option>)}
      </Select>
      {paymentState === 'error' && <p className="mt-1 text-xs text-red-600">Não foi possível consultar os pagamentos da ficha.</p>}
    </Field>}
    {(!row?.payment_transaction_id || requiresSetupConfirmation) && <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" name="setupConfirmed" required={requiresSetupConfirmation} /> Conferi o contrato assinado, o escopo aprovado e o pagamento avulso desta implantação.
    </label>}
    <Field label="Agente técnico designado" htmlFor="delivery-agent" hint="Nome da credencial MCP atribuída à implantação.">
      <Input id="delivery-agent" name="agent" defaultValue={row?.technical_agent ?? ''} pattern={String.raw`[a-z0-9\-]{2,40}`} maxLength={40} />
    </Field>
    <Field label="Resumo para o cliente" htmlFor="delivery-summary" hint="A Maia pode compartilhar estes dois campos com o remetente confirmado. Use linguagem simples e revise o conteúdo.">
      <Textarea id="delivery-summary" name="summary" defaultValue={current?.customer_summary ?? ''} maxLength={500} rows={2} />
    </Field>
    <Field label="Próximo marco para o cliente" htmlFor="delivery-milestone">
      <Input id="delivery-milestone" name="milestone" defaultValue={current?.next_milestone ?? ''} maxLength={300} />
    </Field>
    <Field label="Evidência interna desta atualização" htmlFor="delivery-evidence" required>
      <Textarea id="delivery-evidence" name="evidence" maxLength={500} rows={2} required />
    </Field>
    <Field label={accepting ? 'Atividade com o aceite escrito' : 'Atividade de evidência'} htmlFor="delivery-activity"
      required={importing || accepting} hint={importing ? 'Para cadastrar uma implantação em andamento, vincule o marco já registrado na ficha.' : undefined}>
      <Select key={accepting ? 'accept' : 'evidence'} id="delivery-activity" name="activity" defaultValue="" required={importing || accepting}>
        <option value="">Selecione uma atividade</option>
        {activities.filter(a => a.user_id === ownerId).map(a => <option key={a.id} value={a.id}>
          {formatDate(a.created_at)} · {a.content?.slice(0, 110) || a.type}
        </option>)}
      </Select>
    </Field>
    {accepting && <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" name="acceptanceConfirmed" required /> Conferi o aceite escrito do cliente e a liberação para operação.
    </label>}
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    <div className="flex gap-2">
      <Button type="submit" loading={saving} disabled={requiresPayment && paymentState !== 'ready'}>Salvar andamento</Button>
      <Button type="button" variant="ghost" disabled={saving} onClick={() => onDone(false)}>Fechar</Button>
    </div>
  </form>;
}

export function ServiceImplementations({ contactId, ownerId, activities }: {
  contactId: string; ownerId: string; activities: Activity[];
}) {
  const [rows, setRows] = useState<Implementation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    void supabase.from('service_implementations')
      .select(`id,service_name,contract_ref,payment_transaction_id,technical_agent,service_implementation_updates(${updateFields})`)
      .eq('contact_id', contactId).eq('user_id', ownerId).order('contract_ref')
      .order('revision', { ascending: false, referencedTable: 'service_implementation_updates' })
      .limit(1, { referencedTable: 'service_implementation_updates' })
      .then(result => {
        if (!active) return;
        setError(Boolean(result.error));
        setRows(result.data ?? []);
        setLoading(false);
      });
    return () => { active = false; };
  }, [contactId, ownerId, reload]);

  function close(saved: boolean) {
    setEditing(null);
    if (saved) {
      setLoading(true);
      setReload(value => value + 1);
    }
  }

  return <Card>
    <CardHeader>
      <CardTitle>Implantações de serviços</CardTitle>
      {!editing && !loading && !error && <Button size="sm" variant="secondary" onClick={() => setEditing('new')}>Nova implantação</Button>}
    </CardHeader>
    <CardBody className="space-y-4">
      {loading && <p className="text-sm text-muted">Carregando implantações…</p>}
      {error && <p role="alert" className="text-sm text-muted">Não foi possível carregar as implantações.</p>}
      {!loading && !error && !rows.length && !editing && <p className="text-sm text-muted">Nenhuma implantação registrada nesta ficha.</p>}
      {editing === 'new' && <ImplementationForm contactId={contactId} ownerId={ownerId} activities={activities} onDone={close} />}
      {rows.map(row => {
        const current = latest(row);
        return <section key={row.id} className="space-y-2 border-b pb-4 last:border-b-0 last:pb-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="font-semibold">{row.service_name}</h3>
              <p className="text-sm text-muted">{row.contract_ref} · {current ? stages[current.stage - 1] : 'Sem atualização'}</p>
            </div>
          {!editing && !loading && <Button size="sm" variant="secondary" onClick={() => setEditing(row.id)}>Atualizar</Button>}
          </div>
          {current?.customer_summary
            ? <div className="break-words text-sm"><p>{current.customer_summary}</p><p className="text-muted">{current.next_milestone}</p></div>
            : <p className="text-sm text-muted">Resumo para a Maia aguardando revisão.</p>}
          {row.technical_agent && <p className="break-all text-xs text-muted">Agente {row.technical_agent} · ID {row.id}</p>}
          {editing === row.id && <ImplementationForm contactId={contactId} ownerId={ownerId} row={row} activities={activities} onDone={close} />}
          <History key={current?.revision} id={row.id} />
        </section>;
      })}
    </CardBody>
  </Card>;
}
