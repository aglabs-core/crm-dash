import { supabase } from './supabase';
import { KANBAN_STATUSES } from './constants';
import type { Contact } from './types';

export const CONTACT_PAGE_SIZE = 50;
export type ContactRollup = Pick<Contact, 'produto' | 'origin' | 'status' | 'prospecting_pool' | 'outreach_status'> & { total: number };
export type ContactFilters = { product: string; origin: string; situation: string; outreach: string; search: string };

export async function loadContactPage(filters: ContactFilters, page: number, signal: AbortSignal, client = supabase) {
  let query = client.from('contact_directory').select('*', { count: 'exact' });
  if (filters.product === '__undefined__') query = query.is('product_key', null);
  else if (filters.product !== 'Todos') query = query.eq('product_key', filters.product);
  if (filters.origin !== 'Todos') query = query.eq('origin', filters.origin);
  switch (filters.situation) {
    case 'base': query = query.eq('status', 'Contato').eq('prospecting_pool', false); break;
    case 'pipeline': query = query.in('status', KANBAN_STATUSES.map((s) => s.id)).eq('prospecting_pool', false); break;
    case 'clientes': query = query.in('status', ['Cliente', 'Inativo']); break;
    case 'arquivados': query = query.eq('status', 'Arquivado').eq('prospecting_pool', false); break;
    case 'prospeccao':
      query = query.eq('prospecting_pool', true);
      if (filters.outreach !== 'Todos') query = query.eq('outreach_status', filters.outreach);
  }
  const search = filters.search.trim().slice(0, 160);
  if (search) {
    // A pasted phone remains one operand, including its formatting. Text searches
    // require every word, but each word may occur in a different contact field.
    const phoneSearch = /^[+\d\s().-]+$/.test(search) && /\d/.test(search);
    const terms = phoneSearch ? [search] : search.split(/\s+/);
    const fields = ['name', 'company', 'email', 'phone', 'whatsapp', 'instagram'];
    const groups = terms.map((word) => {
      const term = word.replace(/[\\%_*]/g, '\\$&').replace(/"/g, '\\"');
      const clauses = fields.map((field) => `${field}.ilike."%${term}%"`);
      if (phoneSearch) {
        const digits = search.replace(/\D/g, '');
        clauses.push(`phone_digits.like.%${digits}%`, `whatsapp_digits.like.%${digits}%`);
      }
      return clauses.join(',');
    });
    query = query.or(groups.length === 1 ? groups[0] : `and(${groups.map((group) => `or(${group})`).join(',')})`);
  }
  const offset = Math.max(0, page) * CONTACT_PAGE_SIZE;
  const { data, count, error } = await query.order('created_at', { ascending: false }).order('id')
    .range(offset, offset + CONTACT_PAGE_SIZE - 1).abortSignal(signal);
  if (error) throw error;
  return { contacts: (data ?? []) as Contact[], count: count ?? 0 };
}

export async function loadContactRollups(signal: AbortSignal, client = supabase) {
  const result: ContactRollup[] = [];
  // Aggregates contain no personal data. Page until empty even with a smaller server cap.
  for (let offset = 0; ;) {
    const { data, error } = await client.from('contact_workspace_summary').select('*')
      .order('user_id').order('produto', { nullsFirst: true }).order('origin', { nullsFirst: true }).order('status')
      .order('prospecting_pool').order('outreach_status').range(offset, offset + 499).abortSignal(signal);
    if (error) throw error;
    if (!data?.length) return result;
    result.push(...data as ContactRollup[]);
    offset += data.length;
  }
}
