import { workflow, trigger, node, expr } from '@n8n/workflow-sdk';

const callback = trigger({
  type: 'n8n-nodes-base.webhook', version: 2.1,
  config: { name: 'Receber callback do Inter', parameters: {
    httpMethod: 'POST', path: 'crm-inter-cobranca-sandbox', authentication: 'none',
    responseMode: 'lastNode', responseData: 'noData',
  } },
  output: [{ body: [{ codigoSolicitacao: '00000000-0000-4000-8000-000000000001' }] }],
});

const extract = node({
  type: 'n8n-nodes-base.code', version: 2,
  config: { name: 'Extrair códigos de solicitação', parameters: {
    language: 'javaScript', mode: 'runOnceForAllItems',
    jsCode: `const { body, headers } = $input.first().json;
const events = Array.isArray(body) ? body : body?.codigoSolicitacao ? [body] : [];
if (events.length > 50) throw new Error('Lote Inter acima do limite');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const codes = events.map(event => {
  const code = event?.codigoSolicitacao;
  if (typeof code !== 'string' || !uuid.test(code)) throw new Error('Identificador de cobrança inválido');
  return code.toLowerCase();
});
const account = headers?.['x-conta-corrente'];
return [{ json: { codes: [...new Set(codes)], account: typeof account === 'string' ? account : null } }];`,
  } },
  output: [{ codes: ['00000000-0000-4000-8000-000000000001'], account: null }],
});

const reconcile = node({
  type: 'n8n-nodes-base.httpRequest', version: 4.5,
  config: { name: 'Consultar Inter e conciliar no CRM', parameters: {
    method: 'POST', url: 'https://crm-inter-sandbox.invalid/api/integrations/inter/reconcile',
    authentication: 'none',
    sendBody: true, contentType: 'json', specifyBody: 'json', jsonBody: expr('{{ $json }}'),
    options: { redirect: { redirect: { followRedirects: false } }, timeout: 65000 },
  } },
  output: [{ outcomes: { settled: 1 } }],
});

export default workflow('crm-inter-cobranca-sandbox', 'CRM · Banco Inter · Conciliação (rascunho sandbox)')
  .add(callback).to(extract).to(reconcile);
