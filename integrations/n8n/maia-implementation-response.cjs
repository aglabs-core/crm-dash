// Code for "Resposta segura". Existing CRM context is kept for legacy callers.
function buildMaiaResponse({ lookup, contact, activities, tasks, implementation }) {
  const found = Boolean(contact);
  const fallback = found ? 'indisponivel' : 'confirmacao_necessaria';
  const states = ['confirmacao_necessaria', 'sem_andamento', 'confirmar_servico', 'em_revisao'];
  let progress = { estado: fallback };
  if (found && states.includes(implementation?.estado)) {
    progress = { estado: implementation.estado };
  }
  if (found && implementation?.estado === 'disponivel'
    && Number.isInteger(implementation.etapa) && implementation.etapa >= 1 && implementation.etapa <= 5
    && typeof implementation.servico === 'string' && typeof implementation.resumo === 'string'
    && typeof implementation.proximo_marco === 'string'
    && implementation.servico.trim() && implementation.resumo.trim() && implementation.proximo_marco.trim()) {
    progress = {
      estado: 'disponivel',
      servico: implementation.servico.slice(0, 100),
      etapa: implementation.etapa,
      resumo: implementation.resumo.slice(0, 500),
      proximo_marco: implementation.proximo_marco.slice(0, 300),
    };
  }
  if (lookup === 'implantacao') return { ok: true, found: found && progress.estado !== 'confirmacao_necessaria', implementation: progress };
  if (!found || progress.estado === 'confirmacao_necessaria') return { ok: true, found: false, implementation: progress };
  return {
    ok: true, found: true,
    contact: {
      id: contact.id, name: contact.name, email: contact.email, phone: contact.phone,
      whatsapp: contact.whatsapp, company: contact.company, status: contact.status,
      product: contact.produto, priority: contact.priority, origin: contact.origin,
    },
    recent_activities: (Array.isArray(activities) ? activities : []).map(a => ({
      type: a.type, channel: a.channel, summary: String(a.content ?? '').slice(0, 500), created_at: a.created_at,
    })),
    open_tasks: (Array.isArray(tasks) ? tasks : []).map(t => ({
      title: t.title, description: String(t.description ?? '').slice(0, 500), due_date: t.due_date,
      status: t.status, priority: t.priority, assigned_to: t.assigned_to, created_at: t.created_at,
    })),
    implementation: progress,
  };
}

const prepare = `const rows = Array.isArray($json.body) ? $json.body : [];
const contact = rows.length === 1 ? rows[0] : null;
const identity = $('Validar consulta').item.json;
const webhook = $('Webhook consulta CRM').item.json;
const lookup = (webhook.body ?? webhook).escopo;
const emptyId = '00000000-0000-0000-0000-000000000000';
const base = identity.identity_url.split('contacts?')[0];
// Skip legacy data on delivery-specific lookups, including failed or ambiguous identity.
const id = lookup === 'implantacao' ? emptyId : contact?.id ?? emptyId;
const activities_url = base + 'activities?select=type,channel,content,created_at&contact_id=eq.' + encodeURIComponent(id) + '&order=created_at.desc&limit=5';
const tasks_url = base + 'tasks?select=title,description,due_date,status,priority,assigned_to,created_at&contact_id=eq.' + encodeURIComponent(id) + '&status=in.(pending,in_progress)&order=created_at.desc&limit=10';
return [{ json: { lookup, contact, activities_url, tasks_url, implementation_url: base + 'rpc/lookup_customer_implementation',
  implementation_args: { p_owner: identity.user_id, p_sender: identity.whatsapp, p_contact: contact?.id ?? null } } }];`;

const respond = buildMaiaResponse.toString() + `
const p = $('Preparar continuidade').item.json;
return [{ json: buildMaiaResponse({
  lookup: p.lookup, contact: p.contact, implementation: $json.body,
  activities: $('Buscar atividades recentes').item.json.body,
  tasks: $('Buscar tarefas abertas').item.json.body,
}) }];`;

const lookupParameters = {
  method: 'POST',
  url: "={{$('Preparar continuidade').item.json.implementation_url}}",
  authentication: 'predefinedCredentialType',
  nodeCredentialType: 'supabaseApi',
  sendBody: true,
  specifyBody: 'json',
  jsonBody: "={{JSON.stringify($('Preparar continuidade').item.json.implementation_args)}}",
  options: { timeout: 3000, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
};

module.exports = { buildMaiaResponse, prepare, respond, lookupParameters };
