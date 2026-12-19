import { workflow, trigger, node, expr, newCredential } from '@n8n/workflow-sdk';

const callback = trigger({
  type: 'n8n-nodes-base.webhook', version: 2.1,
  config: { name: 'Receber callback Pix do Inter', parameters: {
    httpMethod: 'POST', path: 'crm-inter-pix-sandbox/pix', authentication: 'none',
    responseMode: 'lastNode', responseData: 'noData',
  } },
  output: [{ body: { pix: [{ txid: 'SandboxPix01234567890123456789' }] } }],
});

const extract = node({
  type: 'n8n-nodes-base.code', version: 2,
  config: { name: 'Extrair identificadores Pix', parameters: {
    language: 'javaScript', mode: 'runOnceForAllItems',
    jsCode: `const { body, headers } = $input.first().json;
// Inter documents both the pix envelope and a bare list in its callback examples.
const events = Array.isArray(body) ? body : body?.pix;
if (!Array.isArray(events) || events.length > 10) throw new Error('Lote Pix inválido');
const account = headers?.['x-conta-corrente'];
return [{ json: {
  pix: events.map(event => ({ txid: event?.txid })),
  account: typeof account === 'string' ? account : null,
} }];`,
  } },
  output: [{ pix: [{ txid: 'SandboxPix01234567890123456789' }], account: null }],
});

const reconcile = node({
  type: 'n8n-nodes-base.httpRequest', version: 4.5,
  config: { name: 'Consultar Inter e conciliar no CRM',
    credentials: { httpBearerAuth: newCredential('CRM Inter Pix') }, parameters: {
    method: 'POST', url: 'https://crm-inter-sandbox.invalid/api/integrations/inter/pix/reconcile',
    authentication: 'genericCredentialType', genericAuthType: 'httpBearerAuth',
    sendBody: true, contentType: 'json', specifyBody: 'json', jsonBody: expr('{{ $json }}'),
    options: { redirect: { redirect: { followRedirects: false } }, timeout: 65000 },
  } },
  output: [{ outcomes: { settled: 1 } }],
});

const schedule = trigger({
  type: 'n8n-nodes-base.scheduleTrigger', version: 1.4,
  config: { name: 'A cada 10 minutos', parameters: {
    rule: { interval: [{ field: 'minutes', minutesInterval: 10 }] },
  } },
});
const sweep = node({
  type: 'n8n-nodes-base.httpRequest', version: 4.5,
  config: { name: 'Reconsultar Pix pendentes no CRM',
    credentials: { httpBearerAuth: newCredential('CRM Inter Pix') }, parameters: {
    method: 'POST', url: 'https://crm-inter-sandbox.invalid/api/integrations/inter/pix/sweep',
    authentication: 'genericCredentialType', genericAuthType: 'httpBearerAuth',
    options: { redirect: { redirect: { followRedirects: false } }, timeout: 65000 },
  } },
  output: [{ checked: 0, outcomes: {} }],
});

export default workflow('crm-inter-pix-sandbox', 'CRM · Banco Inter · Pix avulso (rascunho sandbox)', {
  settings: {
    saveDataErrorExecution: 'none', saveDataSuccessExecution: 'none',
    saveManualExecutions: false, saveExecutionProgress: false,
  },
})
  .add(callback).to(extract).to(reconcile)
  .add(schedule).to(sweep);
