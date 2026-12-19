import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ActionsPage from '@/app/(dashboard)/actions/page';
const source = vi.hoisted(() => ({ fail: false, lifecycle: false, columns: '', moved: false, partial: false, drift: false, tiny: false, lateCap: false, alias: false, legacy: false, reads: 0 }));
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getUser: async () => ({ data: { user: { id: 'synthetic' } }, error: null }) }, from: (table: string) => {
  let offset = 0, end = 499, fields = '';
  const builder = { select: (columns: string) => { fields = columns; if (table === 'email_messages') source.columns = columns; return builder; }, order: () => builder, range: (from: number, to: number) => { offset = from; end = to; return builder; }, eq: () => builder, in: () => builder, limit: () => builder, not: () => builder,
    abortSignal: () => builder,
    then: (resolve: (value: unknown) => unknown) => {
      if (table === 'contacts' && !offset) source.reads++;
      const error = source.fail ? { message: 'synthetic' } : source.legacy && fields.includes('account_activation') ?
        { code: '42703', message: 'unknown column account_activation' } : null;
      const data = table === 'contacts' ? [
      { id: 'c', name: 'Contato sintético', produto: 'barberias', status: 'Lead', account_status: source.lifecycle ? 'trial_encerrado' : null, account_activation: source.lifecycle ? 'configurada' : null },
      { id: 'm', name: 'Outro sintético', produto: source.alias ? 'barberpro' : 'mecard', status: 'Proposta' },
    ].slice(source.moved ? 1 : 0) :
      table === 'tasks' && source.lateCap ? Array.from({ length: 501 }, (_, n) => ({
        id: 'pending' + n, title: 'Pendente', status: 'pending', due_date: null, contact_id: n === 500 ? 'c' : null,
      })) :
      table === 'tasks' && source.tiny ? [
        {id:'t1', status:'pending', contact_id:null}, {id:'t2', status:'pending', contact_id:'c'},
      ] : table === 'tasks' && source.partial ? Array.from({length: 5000}, (_, n) => ({id: 't' + n, title: 'Pendente', status:'pending', due_date: null, contact_id: null})) :
      table === 'email_messages' && source.lifecycle ? [{ id: 'e', contact_id: 'c', product: 'barberias', direction: 'outbound', category: 'automacao', status: 'delivered', source_key: source.columns.includes('source_key') ? 'barberias.trial.recuperacao' : undefined, sent_at: '2020-01-01T00:00:00Z' }] : [];
      const capped = table === 'tasks' && (source.tiny || (source.lateCap && offset >= 499));
      const page = data.slice(offset, capped ? offset + 1 : end + 1);
      if (source.drift && table === 'contacts' && offset > 0) page.splice(0);
      return Promise.resolve({ error, data: page }).then(resolve);
    } };
  return builder;
} } }));
afterEach(() => {
  cleanup();
  Object.assign(source, { fail:false, lifecycle:false, moved:false, partial:false, drift:false, tiny:false, lateCap:false, alias:false, legacy:false, reads:0, columns:'' });
});
it('includes delivered lifecycle evidence in the real action consumer', async () => {
  source.lifecycle = true;
  render(<ActionsPage />);
  expect(await screen.findByText(/e-mail do ciclo de teste entregue/)).toBeTruthy();
});
it('filters by product and reason and opens the original contact', async () => {
  render(<ActionsPage />);
  const link = await screen.findByRole('link', { name: /Contato sintético/ });
  expect(link.getAttribute('href')).toBe('/contacts/c');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'barberias' } });
  expect(screen.queryByText('Outro sintético')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Tarefas vencidas/ }));
  expect(screen.getByText('Nenhuma ação encontrada com estes filtros.')).toBeTruthy();
});
it('a failed refresh hides prior counts instead of showing a false zero', async () => {
  render(<ActionsPage />);
  await screen.findByText('Contato sintético');
  source.fail = true;
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(screen.queryByText('Contato sintético')).toBeNull();
  expect(screen.queryByText(/fichas distintas/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Sem tarefa manual/ })).toBeNull();
});

it('filtra o teste pela etapa registrada sem contar a ação manual duas vezes', async () => {
  source.lifecycle = true;
  render(<ActionsPage />);
  fireEvent.click(await screen.findByRole('button', { name: /Testes encerrados/ }));
  const stage = screen.getByRole('combobox', { name: 'Etapa de uso' });
  expect(screen.getByRole('option', { name: 'Agenda pronta, sem reserva (1)' })).toBeTruthy();
  fireEvent.change(stage, { target: { value: 'configurada' } });
  expect(screen.getAllByRole('link', { name: /Contato sintético/ })).toHaveLength(1);
  expect(screen.getByRole('status').textContent).toMatch(/link da agenda/);
  fireEvent.change(stage, { target: { value: 'cadastrada' } });
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Sem tarefa manual/ }));
  expect(screen.queryByRole('combobox', { name: 'Etapa de uso' })).toBeNull();
  expect(screen.getByText('Outro sintético')).toBeTruthy();
  expect(source.columns.split(',')).toContain('bounced_at');
});

it('conta fichas distintas dentro do filtro sem esconder ações ou juntar pessoas pelo nome', async () => {
  source.lifecycle = true;
  render(<ActionsPage />);
  expect(await screen.findByText('No filtro atual · 2 fichas distintas · 1 com mais de uma ação')).toBeTruthy();
  expect(screen.getAllByText('2 ações nesta ficha no filtro')).toHaveLength(2);
  expect(screen.getAllByRole('link', { name: /Contato sintético/ })).toHaveLength(2);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'barberias' } });
  expect(screen.getByText('No filtro atual · 1 ficha distinta · 1 com mais de uma ação')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Testes encerrados/ }));
  expect(screen.getByText('No filtro atual · 1 ficha distinta')).toBeTruthy();
  expect(screen.queryByText(/ações nesta ficha/)).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Etapa de uso' }), { target: { value: 'cadastrada' } });
  expect(screen.queryByText(/ficha distinta/)).toBeNull();
});

it('oculta os totais após duas leituras instáveis, sem cair na consulta de compatibilidade', async () => {
  source.drift = true;
  render(<ActionsPage />);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(source.reads).toBe(2);
  expect(screen.queryByText(/fichas distintas/)).toBeNull();
  expect(screen.getByRole('alert').textContent).toMatch(/lista mudou/);
  expect(screen.queryByRole('link', { name: /sintético/i })).toBeNull();
  source.drift = false;
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  expect(await screen.findByText('Outro sintético')).toBeTruthy();
});
it('mantém a compatibilidade apenas para coluna de ativação não disponível', async () => {
  source.legacy = true;
  render(<ActionsPage />);
  expect(await screen.findByText('Outro sintético')).toBeTruthy();
  expect(source.reads).toBe(2);
  expect(screen.queryByRole('alert')).toBeNull();
});
it('solta o filtro se o produto sumir e libera todos os motivos se a consulta de tarefas ficar parcial', async () => {
  source.lifecycle = true;
  render(<ActionsPage />);
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'mecard' } });
  source.moved = true;
  // The selected product is still present on this refresh.
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  expect(await screen.findByText('Outro sintético')).toBeTruthy();
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('mecard');
  source.moved = false;
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  await screen.findByText('Outro sintético');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'barberias' } });
  source.moved = true;
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  expect(await screen.findByText('Outro sintético')).toBeTruthy();
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('all');
  fireEvent.click(screen.getByRole('button', { name: /Sem tarefa manual/ }));
  source.moved = false;
  source.partial = true;
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  expect(await screen.findByText('Recorte parcial · 1 ficha distinta')).toBeTruthy();
  expect(screen.getByText('Contato sintético')).toBeTruthy();
  expect((screen.getByRole('button', {name: /Sem tarefa manual/}) as HTMLButtonElement).disabled).toBe(true);
});

it('não infere ausência de tarefas se o servidor devolver uma linha por consulta', async () => {
  source.tiny = true;
  source.lifecycle = true;
  render(<ActionsPage />);
  expect((await screen.findByRole('alert')).textContent).toMatch(/leitura veio incompleta/);
  expect(screen.queryByText(/fichas distintas/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Sem tarefa manual/ })).toBeNull();
});
it('diferencia dois nomes iguais de produto e mantém a filtragem pela chave literal', async () => {
  source.alias = true;
  render(<ActionsPage />);
  expect(await screen.findByRole('option', { name: 'Barberias (barberias)' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Barberias (barberpro)' })).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), {target: {value:'barberpro'}});
  expect(screen.getByText('Outro sintético')).toBeTruthy();
  expect(screen.queryByText('Contato sintético')).toBeNull();
});

it('não declara ausência de tarefa se o limite cair depois das primeiras 500 linhas', async () => {
  source.lateCap = true;
  render(<ActionsPage />);
  expect((await screen.findByRole('alert')).textContent).toMatch(/leitura veio incompleta/);
  expect(screen.queryByRole('button', { name: /Sem tarefa manual/ })).toBeNull();
  expect(screen.queryByText(/ficha.*distinta/)).toBeNull();
  expect(screen.queryByRole('link', { name: /Contato sintético/ })).toBeNull();
  source.lateCap = false;
  fireEvent.click(screen.getByRole('button', { name: 'Atualizar' }));
  expect(await screen.findByText('Outro sintético')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('mantém legível a opção com nome repetido e remove a dica ao mudar de filtro', async () => {
  source.alias = true;
  render(<ActionsPage />);
  const select = await screen.findByRole('combobox', { name: 'Produto' });
  expect(select.hasAttribute('aria-describedby')).toBe(false);
  fireEvent.change(select, { target: { value: 'barberpro' } });
  expect(screen.getByRole('combobox', { name: 'Produto', description: 'Produto selecionado · Barberias (barberpro)' })).toBeTruthy();
  fireEvent.change(select, { target: { value: 'all' } });
  expect(screen.queryByText(/Produto selecionado/)).toBeNull();
  expect(select.hasAttribute('aria-describedby')).toBe(false);
});
