import { hasDelivery, failedDelivery, type Receipt } from './email-delivery';
import type { AccountActivation, Contact, Task } from './types';
import { accountActivationMeta } from './email-ledger';

export const ACTION_LABELS = {
  overdue: 'Tarefas vencidas',
  reply: 'Respostas recebidas',
  trial: 'Testes encerrados',
  next_step: 'Sem tarefa manual',
} as const;
export type ActionKind = keyof typeof ACTION_LABELS;
export type TrialStage = AccountActivation | 'sem_registro';
export type ActionItem = { contactId: string | null; trialStage?: TrialStage; id: string; kind: ActionKind; product: string; title: string; detail: string; href: string; at: string | null };
export type ActionEmail = Receipt & { id: string; contact_id: string | null; product: string | null; direction: string; category: string; sent_at: string | null; created_at: string; subject: string | null; source_key?: string };

// Count records across the filtered list before paging. A task without a
// record is still an action and must not be grouped with other unlinked tasks.
export function actionCoverage(items: readonly Pick<ActionItem, 'contactId'>[]) {
  const byContact = new Map<string, number>();
  let multiple = 0;
  let unlinked = 0;
  for (const { contactId } of items) {
    if (!contactId) {
      unlinked += 1;
      continue;
    }
    const count = (byContact.get(contactId) ?? 0) + 1;
    byContact.set(contactId, count);
    if (count === 2) multiple += 1;
  }
  return { byContact, multiple, unlinked };
}

/** Signals for human review, never a stage change or permission to send. */
export function buildActions(contacts: Contact[], tasks: Task[], emails: ActionEmail[], now = new Date()): ActionItem[] {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const pending = new Set(tasks.filter((t) => t.status === 'pending' && t.contact_id).map((t) => t.contact_id));
  const lifecycleDelivered = new Set(emails.filter((e) => e.direction === 'outbound' && e.category === 'automacao'
    && e.product === 'barberias' && e.source_key?.startsWith('barberias.trial.')
    && hasDelivery(e)
    && Number.isFinite(Date.parse(e.sent_at || e.created_at)) && Date.parse(e.sent_at || e.created_at) <= now.getTime())
    .map((e) => e.contact_id));
  const actions: ActionItem[] = [];
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  for (const task of tasks) {
    const due = task.due_date?.slice(0, 10);
    if (task.status !== 'pending' || !due || !/^\d{4}-\d{2}-\d{2}$/.test(due) || due >= today) continue;
    const contact = task.contact_id ? byId.get(task.contact_id) : undefined;
    actions.push({ id: `task:${task.id}`, kind: 'overdue', contactId: task.contact_id || null, product: contact?.produto || 'sem produto', title: task.title,
      detail: `Venceu em ${due.split('-').reverse().join('/')} · ${contact?.name || task.contacts?.name || 'Tarefa interna'}`,
      href: task.contact_id ? `/contacts/${task.contact_id}` : '/tasks', at: due });
  }
  for (const contact of contacts) {
    if (contact.prospecting_pool || ['Arquivado', 'Inativo'].includes(contact.status)) continue;
    const base = { contactId: contact.id, product: contact.produto || 'sem produto', title: contact.name || contact.company || 'Contato', href: `/contacts/${contact.id}` };
    if (contact.account_status === 'trial_encerrado' && contact.status !== 'Cliente') {
      const activation = accountActivationMeta(contact.account_activation)?.label;
      actions.push({ ...base, id: `trial:${contact.id}`, kind: 'trial', trialStage: activation && contact.account_activation ? contact.account_activation : 'sem_registro', detail: `Encerramento confirmado pelo aplicativo${activation ? ` · ${activation}` : ''} · revisar conta e histórico`, at: contact.account_updated_at || null });
    }
    if (['Lead', 'Contatado', 'Atendimento', 'Proposta', 'Pagamento'].includes(contact.status) && !pending.has(contact.id)) {
      actions.push({ ...base, id: `next:${contact.id}`, kind: 'next_step', detail: `${contact.status} · sem tarefa manual pendente${contact.produto === 'barberias' && lifecycleDelivered.has(contact.id) ? ' · e-mail do ciclo de teste entregue; conferir histórico antes de nova abordagem' : ''}`, at: contact.updated_at || null });
    }
  }
  // Show the latest conversational message per contact/product, ignoring automated sends.
  const latest = new Map<string, ActionEmail>();
  for (const email of emails) {
    if (!email.contact_id || ['automacao', 'transacional'].includes(email.category)) continue;
    if (email.direction === 'outbound' && (failedDelivery(email) || !['sent', 'delivered', 'opened', 'clicked', 'replied'].includes(email.status))) continue;
    const key = `${email.contact_id}:${email.product || ''}`;
    const previous = latest.get(key);
    const timestamp = Date.parse(email.sent_at || email.created_at);
    if (!Number.isFinite(timestamp) || timestamp > now.getTime()) continue;
    if (!previous || timestamp > Date.parse(previous.sent_at || previous.created_at)) latest.set(key, email);
  }
  for (const email of latest.values()) {
    if (email.direction !== 'inbound') continue;
    const contact = byId.get(email.contact_id!);
    actions.push({ id: `reply:${email.id}`, kind: 'reply', contactId: email.contact_id, product: email.product || contact?.produto || 'sem produto',
      title: contact?.name || 'Contato', detail: email.subject || 'Mensagem recebida · revisar conversa',
      href: `/contacts/${email.contact_id}`, at: email.sent_at || email.created_at });
  }
  const rank: Record<ActionKind, number> = { overdue: 0, reply: 1, trial: 2, next_step: 3 };
  return actions.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.at || '').localeCompare(b.at || '') || a.id.localeCompare(b.id));
}
