import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { loadContactPage, loadContactRollups, type ContactFilters } from './contact-directory';

const filters: ContactFilters = { product: 'barberias', origin: 'cadastro', situation: 'pipeline', outreach: 'Todos', search: '' };
const signal = () => new AbortController().signal;
function fixture(rows: unknown[] = [], total = 123) {
  const urls: URL[] = [];
  const client = createClient('https://synthetic.example.invalid', 'synthetic', { auth: { persistSession: false },
    global: { fetch: async (input) => {
      const url = new URL(String(input)); urls.push(url);
      const body = url.pathname.endsWith('contact_workspace_summary') && urls.length > 1 ? [] : rows;
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'content-range': `0-49/${total}` } });
    } } });
  return { client, urls };
}
test('contact page filters at the server, asks for only 50 and keeps global count', async () => {
  const { client, urls } = fixture([{ id: 'synthetic' }]);
  const result = await loadContactPage(filters, 2, signal(), client);
  assert.equal(result.count, 123); assert.equal(result.contacts.length, 1);
  const p = urls[0].searchParams;
  assert.equal(p.get('offset'), '100'); assert.equal(p.get('limit'), '50');
  assert.equal(p.get('product_key'), 'eq.barberias'); assert.equal(p.get('origin'), 'eq.cadastro');
  assert.equal(p.get('prospecting_pool'), 'eq.false'); assert.match(p.get('status')!, /Lead,Contatado,Atendimento,Proposta,Pagamento/);
});
test('quoted search preserves the literal operand and the outreach filter', async () => {
  const { client, urls } = fixture();
  await loadContactPage({ ...filters, search: '"),status.eq.Cliente,(5511', situation: 'prospeccao', outreach: 'blocked' }, 0, signal(), client);
  const p = urls[0].searchParams;
  assert.equal(p.get('prospecting_pool'), 'eq.true'); assert.equal(p.get('outreach_status'), 'eq.blocked');
  assert.match(p.get('or')!, /name\.ilike\."%\\"\),status.eq.Cliente,\(5511%"/);
  assert.ok(!p.get('or')!.includes('whatsapp_digits.like'));
});
test('rollups read beyond a short server page without fetching personal records', async () => {
  const { client, urls } = fixture([{ produto: 'barberias', total: 100 }]);
  const result = await loadContactRollups(signal(), client);
  assert.equal(result.length, 1); assert.equal(urls.length, 2);
  assert.equal(urls[1].searchParams.get('offset'), '1');
  assert.equal(urls[0].pathname, '/rest/v1/contact_workspace_summary');
});


test('qualification search combines name and company while retaining server pagination', async () => {
  const { client, urls } = fixture();
  await loadContactPage({ ...filters, search: '  Ana   Aurora  ', situation: 'base' }, 0, signal(), client);
  const p = urls[0].searchParams;
  const fields = ['name', 'company', 'email', 'phone', 'whatsapp', 'instagram'];
  const expected = ['Ana', 'Aurora'].map(term => `or(${fields.map(field => `${field}.ilike."%${term}%"`).join(',')})`);
  assert.equal(p.get('or'), `(and(${expected.join(',')}))`);
  assert.equal(p.get('status'), 'eq.Contato');
  assert.equal(p.get('limit'), '50');
});

test('a formatted phone is searched as a whole number rather than independent fragments', async () => {
  const { client, urls } = fixture();
  await loadContactPage({ ...filters, search: '+55 (11) 91234-5678' }, 0, signal(), client);
  const expression = urls[0].searchParams.get('or')!;
  assert.ok(expression.includes('phone_digits.like.%5511912345678%'));
  assert.ok(!expression.includes('and('));
});

test('a company name containing digits does not match unrelated phone numbers', async () => {
  const { client, urls } = fixture();
  await loadContactPage({ ...filters, search: 'Studio 2' }, 0, signal(), client);
  const expression = urls[0].searchParams.get('or')!;
  assert.ok(expression.includes('company.ilike."%2%"'));
  assert.ok(!expression.includes('_digits.like'));
});
