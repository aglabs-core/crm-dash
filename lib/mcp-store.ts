import { receiptQuery } from './email-delivery';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CrmStore, McpContact, McpPaymentRow, McpEmailRow, McpFeedback, McpTask } from './mcp-server';
import type { Contact } from './types';
import type { RevenueRow } from './payment-analytics';
import { readAllPages } from './pagination';

// Implementação do CrmStore com a chave service_role.
// Leitura: o mesmo que o administrador vê no painel. As políticas "admin manage
// all" mostram a ele contatos, atividades e tarefas de todos os donos (inclusive
// os criados pela Maia, que ficam no usuário dela) e "admins read all payment
// transactions" mostra todos os pagamentos; por isso as consultas não filtram
// por user_id.
// Escrita: em nome do administrador, como faria o painel. O id vem de
// CRM_OWNER_USER_ID ou, sem ela, do único registro de admin_users.

const CONTACT_COLUMNS = 'id,name,company,status,produto,origin,prospecting_pool,account_status,amount,expected_close_date,email,whatsapp,phone,created_at,updated_at';

// contacts.account_activation chega pela migration 20261202190000. Enquanto ela
// não estiver aplicada, as leituras seguem sem a coluna em vez de falhar: a
// etapa aparece como sem_registro, nunca como erro do MCP inteiro.
let activationColumn = true;
const isMissingActivation = (error: unknown) => /account_activation/.test(String((error as Error)?.message ?? ''));
async function withActivation<T>(read: (column: string) => Promise<T>): Promise<T> {
  if (activationColumn) {
    try { return await read(',account_activation'); } catch (error) {
      if (!isMissingActivation(error)) throw error;
      activationColumn = false;
    }
  }
  return read('');
}
// Colunas montadas em tempo de execução não passam pelo parser de tipos do
// supabase-js; o formato da linha é o declarado em cada chamada.
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
type One<T> = PromiseLike<{ data: T | null; error: { message: string } | null }>;
const typedPage = <T>(query: unknown) => query as Page<T>;
const typedOne = <T>(query: unknown) => query as One<T>;
type FunnelRow = { status: string; prospecting_pool: boolean | null; created_at: string; produto: string | null; account_status: string | null; account_activation?: string | null };
type ActionRow = Pick<Contact, 'id' | 'status' | 'produto' | 'prospecting_pool' | 'account_status' | 'account_updated_at' | 'account_activation' | 'updated_at'>;
const TASK_COLUMNS = 'id,title,description,due_date,priority,status,assigned_to,contact_id,created_at,contacts(name,produto)';
const EMAIL_COLUMNS = 'direction,category,source_key,product,status,campaign_id,sent_at,delivered_at,opened_at,clicked_at,replied_at,bounced_at';

type ContactRow = Omit<McpContact, 'has_email' | 'has_whatsapp'> & { email: string | null; whatsapp: string | null; phone: string | null };
type TaskContact = { name: string | null; produto: string | null };
type TaskRow = Omit<McpTask, 'contact_name' | 'contact_product'> & { contacts: TaskContact | TaskContact[] | null };

// E-mail e telefone só servem para dizer se o canal existe; não saem daqui.
const toContact = ({ email, whatsapp, phone, ...c }: ContactRow): McpContact => ({ ...c, has_email: !!email, has_whatsapp: !!(whatsapp || phone) });
const toTask = ({ contacts, ...t }: TaskRow): McpTask => {
  const contact = Array.isArray(contacts) ? contacts[0] : contacts;
  return { ...t, contact_name: contact?.name ?? null, contact_product: contact?.produto ?? null };
};

function check<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

let cachedOwner: string | null = null;
async function ownerId(client: SupabaseClient) {
  if (cachedOwner) return cachedOwner;
  const configured = process.env.CRM_OWNER_USER_ID?.trim();
  if (configured) return (cachedOwner = configured);
  const admins = (check(await client.from('admin_users').select('id').limit(2)) ?? []) as { id: string }[];
  if (admins.length !== 1) throw new Error('defina CRM_OWNER_USER_ID: admin_users não tem exatamente um administrador');
  return (cachedOwner = admins[0].id);
}

const paged = readAllPages;

export function supabaseCrmStore(): CrmStore | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!/^https:\/\//.test(url) || !key) return null;
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10000) }) },
  });
  const owner = () => ownerId(client);

  return {
    async technicalImplementation(id, agent) {
      return check(await client.rpc('read_technical_implementation', { p_id: id, p_agent: agent }));
    },
    async recordTechnicalImplementation({ id, agent, revision, requestId, stage, evidence }) {
      return check(await client.rpc('record_technical_implementation', {
        p_id: id, p_agent: agent, p_expected_revision: revision, p_request_id: requestId,
        p_stage: stage, p_evidence: evidence,
      }));
    },
    async actionContacts() {
      return withActivation((extra) => paged<ActionRow>((from, to) => typedPage<ActionRow>(client.from('contacts').select('id,status,produto,prospecting_pool,account_status,account_updated_at,updated_at' + extra).order('id').range(from, to))));
    },
    async funnelContacts() {
      return withActivation((extra) => paged<FunnelRow>((from, to) => typedPage<FunnelRow>(client.from('contacts').select('status,prospecting_pool,created_at,produto,account_status' + extra).order('id').range(from, to))));
    },
    async paymentsSince(iso) {
      return paged<McpPaymentRow>((from, to) => {
        const query = client.from('payment_transactions').select('currency,status,net_amount,contact_id,product,paid_at');
        return (iso ? query.gte('paid_at', iso) : query).order('id').range(from, to);
      });
    },
    async pendingTasks() {
      const rows = await paged<TaskRow>((from, to) => client.from('tasks').select(TASK_COLUMNS).eq('status', 'pending').order('id').range(from, to));
      return rows.map(toTask);
    },
    async searchContacts(term, limit) {
      const like = `%${term}%`;
      const rows = await withActivation(async (extra) => check(await typedPage<ContactRow>(client.from('contacts').select(CONTACT_COLUMNS + extra)
        .or(`name.ilike.${like},company.ilike.${like},email.ilike.${like},instagram.ilike.${like}`)
        .order('updated_at', { ascending: false, nullsFirst: false }).limit(limit))) ?? []);
      return rows.map(toContact);
    },
    async accountContacts() {
      const rows = await withActivation((extra) => paged<ContactRow>((from, to) => typedPage<ContactRow>(client.from('contacts').select(CONTACT_COLUMNS + extra)
        .not('account_status', 'is', null).order('id').range(from, to))));
      return rows.map(toContact);
    },
    async contact(id) {
      const row = await withActivation(async (extra) => check(await typedOne<ContactRow>(client.from('contacts').select(CONTACT_COLUMNS + extra).eq('id', id).maybeSingle())));
      return row ? toContact(row) : null;
    },
    async contactActivities(id, limit) {
      return check(await client.from('activities').select('type,channel,content,created_at').eq('contact_id', id)
        .order('created_at', { ascending: false }).limit(limit)) ?? [];
    },
    async contactPayments(id) {
      return paged<RevenueRow>((from, to) => client.from('payment_transactions').select('currency,status,net_amount').eq('contact_id', id).order('id').range(from, to));
    },
    async task(id) {
      const row = check(await client.from('tasks').select(TASK_COLUMNS).eq('id', id).maybeSingle()) as TaskRow | null;
      return row ? toTask(row) : null;
    },
    async insertTask(row) {
      const uid = await owner();
      const created = check(await client.from('tasks').insert([{ user_id: uid, status: 'pending', ...row }]).select(TASK_COLUMNS).single()) as TaskRow;
      return toTask(created);
    },
    async completeTask(id) {
      check(await client.from('tasks').update({ status: 'completed' }).eq('id', id).eq('status', 'pending'));
    },
    async insertActivity(row) {
      const uid = await owner();
      check(await client.from('activities').insert([{ user_id: uid, ...row }]));
    },
    async emailMessagesSince(iso) {
      return paged<McpEmailRow>((from, to) => typedPage<McpEmailRow>(
        receiptQuery(client, EMAIL_COLUMNS).gte('sent_at', iso).order('id').range(from, to)
      ));
    },
    async feedback({ product, status, limit }) {
      let query = client.from('product_feedback')
        .select('id,product,message,pathname,status,occurred_at,contacts(id,name,status,account_status)')
        .order('occurred_at', { ascending: false }).limit(limit);
      if (product) query = query.eq('product', product);
      query = status ? query.eq('status', status) : query.neq('status', 'arquivado');
      type Row = Omit<McpFeedback, 'contact'> & { contacts: McpFeedback['contact'] | McpFeedback['contact'][] };
      const rows = (check(await query) ?? []) as Row[];
      return rows.map(({ contacts, ...f }) => ({ ...f, contact: (Array.isArray(contacts) ? contacts[0] : contacts) ?? null }));
    },
    async setFeedbackStatus(id, status, actor) {
      const { error } = await client.rpc('crm_set_product_feedback_status', { p_id: id, p_status: status, p_actor: actor });
      if (error && /feedback not found/.test(error.message)) return false;
      if (error) throw new Error(error.message);
      return true;
    },
  };
}
