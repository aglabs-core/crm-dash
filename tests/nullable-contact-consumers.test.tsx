import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Contacts from '@/app/(dashboard)/contacts/page';
import Clients from '@/app/(dashboard)/clients/page';
import Deals from '@/app/(dashboard)/deals/page';
import Detail from '@/app/(dashboard)/contacts/[id]/page';
import { ConfirmProvider } from '@/components/ConfirmDialog';
import { contactMatchesSearch } from '@/lib/contact-name';

// Only the API and Next router are replaced. Actual pages, forms, inputs,
// modal, name helpers, analytics and drag/drop components are mounted.
const api = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  contextPending: false,
  contextFailure: false,
  refreshContext: undefined as undefined | (() => void),
  refreshEmailContext: undefined as undefined | (() => void),
  emailStatus: null as string | null,
  writes: [] as { table: string; payload: Record<string, unknown>; id?: unknown }[],
}));
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: 'synthetic-user' } } }) },
    channel: () => { const channel = { on: (_event: string, filter: { table: string }, callback: () => void) => { if (filter.table === 'tasks') api.refreshContext = callback; if (filter.table === 'email_messages') api.refreshEmailContext = callback; return channel; }, subscribe: () => channel }; return channel; },
    removeChannel: vi.fn(),
    from: (table: string) => {
      let single = false;
      let context = false;
      let after = false;
      let offset = 0;
      let term = '';
      const filters: Record<string, unknown> = {};
      let write: typeof api.writes[number] | undefined;
      const query = {
        select: (columns?: string) => { context = !!columns?.includes('tasks('); return query; },
        neq: () => query,
        limit: () => query,
        abortSignal: () => query,
        gt: () => { after = true; return query; },
        order: () => query,
        range: (start: number) => { offset = start; return query; },
        or: (filter: string) => { term = /name\.ilike\."%(.*?)%"/.exec(filter)?.[1] ?? ''; return query; },
        in: () => query,
        eq: (key: string, value: unknown) => { if (write && key === 'id') write.id = value; else filters[key] = value; return query; },
        maybeSingle: () => { single = true; return query; },
        single: () => { single = true; return query; },
        update: (payload: Record<string, unknown>) => {
          write = { table, payload }; api.writes.push(write); return query;
        },
        then: (resolve: (value: unknown) => unknown) => {
          if (context && api.contextFailure) return Promise.resolve({ data: null, error: { message: 'synthetic failure' } }).then(resolve);
          if (context && api.contextPending) return new Promise(() => {});
          const row = { name: null, prospecting_pool: false, outreach_status: 'unreviewed', product_key: api.row.produto, ...api.row, ...write?.payload,
            ...(context ? { emails: api.emailStatus ? [{id:'synthetic-email',category:'automacao',source_key:'barberias.trial.encerrado',status:api.emailStatus,sent_at:'2026-11-12T10:00:00Z'}] : [] } : {}) };
          const matchesFilters = Object.entries(filters).every(([key, value]) => row[key as keyof typeof row] === value);
          const rows = table === 'contacts' ? (single ? row : (context && after) || offset > 0 ? [] : [row])
            : table === 'contact_directory' ? (matchesFilters && contactMatchesSearch(row as typeof api.row & { name: string | null }, term) ? [row] : [])
            : table === 'contact_workspace_summary' && offset === 0 ? [{ ...row, total: 1 }] : [];
          return Promise.resolve({ data: rows, count: Array.isArray(rows) ? rows.length : 1, error: null }).then(resolve);
        },
      };
      return query;
    },
  },
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'synthetic-null-contact' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));

beforeEach(() => {
  api.row = {
    id: 'synthetic-null-contact', user_id: 'synthetic-user', name: null,
    email: 'nullable@example.invalid', phone: null, company: 'Synthetic Company',
    status: 'Lead', origin: 'prospeccao', produto: null, amount: 0,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  };
  api.writes.length = 0;
  api.contextPending = false;
  api.contextFailure = false;
  api.refreshContext = undefined;
  api.refreshEmailContext = undefined; api.emailStatus = null;
  // Fail closed if a consumer escapes the API mock.
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden in consumer tests'); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

for (const [label, Page, placeholder] of [
  ['contacts', Contacts, 'Buscar nome, telefone, e-mail ou Instagram...'],
  ['clients', Clients, 'Buscar clientes...'],
] as const) {
  it(`${label}: renders nullable name and searches without crashing`, async () => {
    if (label === 'clients') api.row.status = 'Cliente';
    const user = userEvent.setup();
    render(<ConfirmProvider><Page /></ConfirmProvider>);
    expect(await screen.findByText('Sem nome')).toBeTruthy();
    expect(screen.getByText('?')).toBeTruthy();
    const search = screen.getByPlaceholderText(placeholder);
    await user.type(search, 'SYNTHETIC');
    await waitFor(() => expect(screen.getByText('Sem nome')).toBeTruthy());
    await user.clear(search);
    await user.type(search, 'does-not-match');
    await waitFor(() => expect(screen.queryByText('Sem nome')).toBeNull());
    await user.clear(search);
    await waitFor(() => expect(screen.getByText('Sem nome')).toBeTruthy());
    expect(api.writes).toHaveLength(0);
  });
}

for (const [label, Page] of [['contacts', Contacts], ['pipeline', Deals]] as const) {
  describe(`${label} actual edit form`, () => {
    it('keeps a null name empty and submits null after editing another field', async () => {
      const user = userEvent.setup();
      render(<ConfirmProvider><Page /></ConfirmProvider>);
      expect(await screen.findByText('Sem nome')).toBeTruthy();
      if (label === 'pipeline') await user.click(screen.getByLabelText('Ações da oportunidade'));
      await user.click(screen.getByRole('button', { name: 'Editar' }));
      const name = screen.getByLabelText(/^Nome/) as HTMLInputElement;
      expect(name.value).toBe('');
      expect(name.required).toBe(false);
      const company = screen.getByLabelText('Empresa');
      await user.clear(company);
      await user.type(company, 'Changed synthetic company');
      await user.click(screen.getByRole('button', { name: /^Salvar/ }));
      await waitFor(() => expect(api.writes).toHaveLength(1));
      expect(api.writes[0]).toMatchObject({
        table: 'contacts', id: 'synthetic-null-contact',
        payload: { name: null, company: 'Changed synthetic company' },
      });
      await waitFor(() => expect(screen.queryByLabelText(/^Nome/)).toBeNull());
      await waitFor(() => expect(screen.getByText('Sem nome')).toBeTruthy());
    });
  });
}

it('contact detail renders a null name and nullable initials from the API', async () => {
  render(<Detail />);
  expect(await screen.findByRole('heading', { name: 'Sem nome' })).toBeTruthy();
  expect(screen.getByText('?')).toBeTruthy();
  expect(screen.getByText('nullable@example.invalid')).toBeTruthy();
  expect(api.writes).toHaveLength(0);
});

it('promotes an interested prospect on the same contact record', async () => {
  api.row.status = 'Arquivado';
  api.row.prospecting_pool = true;
  const user = userEvent.setup();
  render(<Detail />);
  await user.click(await screen.findByRole('button', { name: /mover para Lead/ }));
  await waitFor(() => expect(api.writes[0]).toMatchObject({
    table: 'contacts', id: 'synthetic-null-contact',
    payload: { status: 'Lead', prospecting_pool: false },
  }));
  expect(await screen.findByText('Em atendimento')).toBeTruthy();
});

it('persists an explicit block on future campaigns without deleting the contact', async () => {
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await user.click(await screen.findByRole('button', { name: 'Editar' }));
  await user.selectOptions(screen.getByLabelText('Revisão de abordagem'), 'blocked');
  await user.click(screen.getByRole('button', { name: /^Salvar/ }));
  await waitFor(() => expect(api.writes[0]).toMatchObject({
    table: 'contacts', id: 'synthetic-null-contact', payload: { outreach_status: 'blocked' },
  }));
});

it('prospecting queue filters without writing', async () => {
  api.row.prospecting_pool = true;
  api.row.status = 'Arquivado';
  api.row.outreach_status = 'blocked';
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('button', { name: /Revisão pendente · 0/ }));
  await waitFor(() => expect(screen.queryByText('Sem nome')).toBeNull());
  await user.click(screen.getByRole('button', { name: /Não contatar · 1/ }));
  await waitFor(() => expect(screen.getByText('Sem nome')).toBeTruthy());
  expect(api.writes).toHaveLength(0);
});

it('pipeline task shortcut is enabled only after context loads', async () => {
  const user = userEvent.setup();
  render(<ConfirmProvider><Deals /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('button', { name: /^Filtros/ }));
  const shortcut = screen.getByRole('button', { name: 'Sem próxima tarefa' });
  await waitFor(() => expect((shortcut as HTMLButtonElement).disabled).toBe(false));
  await user.click(shortcut);
  expect(screen.getByText(/Definir tarefa manual/)).toBeTruthy();
  expect(screen.getByText('Sem conversa humana registrada')).toBeTruthy();
  expect(api.writes).toHaveLength(0);
});

it('blocked contact remains visibly blocked after leaving prospecting', async () => {
  api.row.prospecting_pool = false;
  api.row.outreach_status = 'blocked';
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  expect(screen.getByText('Não contatar')).toBeTruthy();
  expect(api.writes).toHaveLength(0);
});

it('bulk move to Lead does not downgrade an existing client', async () => {
  api.row.status = 'Cliente';
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('checkbox', { name: 'Selecionar Sem nome' }));
  await user.click(screen.getByRole('button', { name: 'Mover p/ Lead' }));
  expect(api.writes).toHaveLength(0);
});

it('changing origin clears bulk selection before hiding the contact', async () => {
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('checkbox', { name: 'Selecionar Sem nome' }));
  expect(screen.getByRole('button', { name: 'Mover p/ Lead' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Filtrar contatos' }));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por origem' }), 'web');
  await waitFor(() => expect(screen.queryByText('Sem nome')).toBeNull());
  expect(screen.queryByRole('button', { name: 'Mover p/ Lead' })).toBeNull();
  expect(api.writes).toHaveLength(0);
});

it('individual editing does not downgrade a client into a new lead', async () => {
  api.row.status = 'Cliente';
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('button', { name: 'Editar' }));
  await user.selectOptions(screen.getByLabelText('Etapa'), 'Lead');
  await user.click(screen.getByRole('button', { name: /^Salvar/ }));
  expect(api.writes).toHaveLength(0);
  expect(screen.getByLabelText('Etapa')).toBeTruthy();
});

it('individual editing still permits marking a client inactive', async () => {
  api.row.status = 'Cliente';
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('button', { name: 'Editar' }));
  await user.selectOptions(screen.getByLabelText('Etapa'), 'Inativo');
  await user.click(screen.getByRole('button', { name: /^Salvar/ }));
  await waitFor(() => expect(api.writes[0]?.payload.status).toBe('Inativo'));
});

it('pipeline cards render while their context request is still pending', async () => {
  const user = userEvent.setup();
  api.contextPending = true;
  render(<ConfirmProvider><Deals /></ConfirmProvider>);
  expect(await screen.findByText('Sem nome')).toBeTruthy();
  await user.click(screen.getByLabelText('Ações da oportunidade'));
  expect(screen.getByRole('button', { name: 'Editar' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^Filtros/ }));
  expect((screen.getByRole('button', { name: 'Sem próxima tarefa' }) as HTMLButtonElement).disabled).toBe(true);
});

it('email delivery refreshes pipeline evidence without changing the contact stage', async () => {
  api.emailStatus='accepted';
  render(<ConfirmProvider><Deals /></ConfirmProvider>);
  expect(await screen.findByText(/Último e-mail:.*Aceito/)).toBeTruthy();
  api.emailStatus='delivered';api.refreshEmailContext?.();
  expect(await screen.findByText(/Último e-mail:.*Entregue/)).toBeTruthy();
  expect(api.writes).toHaveLength(0);
});

it('context failure leaves cards visible and lets the operator clear the task filter', async () => {
  const user = userEvent.setup();
  render(<ConfirmProvider><Deals /></ConfirmProvider>);
  await screen.findByText('Sem nome');
  await user.click(screen.getByRole('button', { name: /^Filtros/ }));
  const shortcut = screen.getByRole('button', { name: 'Sem próxima tarefa' });
  await waitFor(() => expect((shortcut as HTMLButtonElement).disabled).toBe(false));
  await user.click(shortcut);
  api.contextFailure = true;
  api.refreshContext?.();
  await screen.findByText('Filtro de tarefas indisponível. Exibindo todos os contatos.');
  await waitFor(() => expect(screen.getByText('Sem nome')).toBeTruthy());
  expect((shortcut as HTMLButtonElement).disabled).toBe(false);
  await user.click(shortcut);
  expect(screen.queryByText('Filtro de tarefas indisponível. Exibindo todos os contatos.')).toBeNull();
});

it('orienta sobre o filtro sem converter o produto histórico ou gravar durante a digitação', async () => {
  api.row.produto = 'Desenvolvimento web';
  const user = userEvent.setup();
  render(<ConfirmProvider><Contacts /></ConfirmProvider>);
  await user.click(await screen.findByRole('button', { name: 'Editar' }));
  const input = screen.getByLabelText('Produto de interesse') as HTMLInputElement;
  const help = document.getElementById(input.getAttribute('aria-describedby')!)!;
  expect(input.value).toBe('Desenvolvimento web');
  expect(help.textContent).toContain('não encontra');
  expect(help.getAttribute('aria-live')).toBe('polite');
  await user.clear(input);
  expect(help.textContent).toContain('Deixe em branco');
  await user.type(input, 'Loja_teste');
  expect(help.textContent).toContain('Formato aceito');
  await user.clear(input);
  await user.type(input, 'BarberPro');
  expect(help.textContent).toContain('como barberias');
  expect(api.writes).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: /^Salvar/ }));
  await waitFor(() => expect(api.writes).toHaveLength(1));
  expect(api.writes[0]).toMatchObject({ table: 'contacts', id: 'synthetic-null-contact', payload: { produto: 'BarberPro' } });
});

for (const [area, Page] of [['contatos', Contacts], ['funil', Deals]] as const) {
  it(area + ' preserva o texto livre e não cria outra ação ao salvar', async () => {
    api.row.produto = 'Minha loja';
    const user = userEvent.setup();
    render(<ConfirmProvider><Page /></ConfirmProvider>);
    expect(await screen.findByText('Sem nome')).toBeTruthy();
    if (area === 'funil') await user.click(screen.getByLabelText('Ações da oportunidade'));
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    const input = screen.getByLabelText('Produto de interesse') as HTMLInputElement;
    expect(input.value).toBe('Minha loja');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)!.textContent).toContain('não encontra');
    await user.click(screen.getByRole('button', { name: /^Salvar/ }));
    await waitFor(() => expect(api.writes).toHaveLength(1));
    expect(api.writes[0].payload.produto).toBe('Minha loja');
  });
}
