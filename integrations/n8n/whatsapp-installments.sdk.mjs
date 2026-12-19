import {workflow,node,trigger,sticky,newCredential,expr} from '@n8n/workflow-sdk';
const n0 = trigger({type:'n8n-nodes-base.scheduleTrigger',version:1.4,config:{name:'Horário comercial',position:[0,320],parameters:{
  "rule": {
    "interval": [
      {
        "field": "cronExpression",
        "expression": "0 */5 9-17 * * *"
      }
    ]
  },
  "misfirePolicy": "skip"
}}});
const n1 = node({type:'n8n-nodes-base.code',version:2,config:{name:'Bloquear execução manual',position:[270,320],parameters:{
  "mode": "runOnceForAllItems",
  "language": "javaScript",
  "jsCode": "const habilitado = false;\nif (!habilitado || $execution.mode !== 'production') return [];\nreturn [{json:{}}];"
}}});
const n2 = node({type:'n8n-nodes-base.postgres',version:2.9,config:{name:'Reservar mensalidade',position:[540,320],credentials:{postgres:newCredential('CRM AG LABS')},parameters:{
  "operation": "executeQuery",
  "query": "SELECT * FROM crm_arrears.reserve_whatsapp()",
  "options": {}
}}});
const n3 = node({type:'n8n-nodes-base.code',version:2,config:{name:'Preparar lembrete',position:[810,320],parameters:{
  "mode": "runOnceForAllItems",
  "language": "javaScript",
  "jsCode": "const x = $input.first()?.json;\nif (!x?.attempt) return [];\nif (!/^55[1-9][0-9]9[0-9]{8}$/.test(x.recipient) || !/^\\d{2}\\/\\d{2}\\/\\d{4}$/.test(x.due) || !/^\\d{2}\\/\\d{4}$/.test(x.competence)) throw Error('Verifique a reserva no CRM.');\nconst ref = 'a mensalidade de ' + x.competence;\nconst notes = {\n  '-3': ref + ' vence em ' + x.due + ', daqui a três dias. Se precisar da segunda via, responda por aqui.',\n  '0': ref + ' vence hoje (' + x.due + '). Se precisar de ajuda com o pagamento, estamos à disposição.',\n  '5': 'ainda não identificamos a baixa referente à mensalidade de ' + x.competence + ', vencida em ' + x.due + '. Podemos ajudar com a segunda via?',\n  '25': 'a mensalidade de ' + x.competence + ', vencida em ' + x.due + ', segue em aberto no nosso sistema há 25 dias. Por favor, entre em contato para regularizarmos a pendência.'\n};\nif (!notes[x.milestone]) throw Error('Marco não autorizado');\nreturn [{json:{attempt:x.attempt,recipient:x.recipient,message:'Olá! Aqui é a AG LABS. Sobre o seu serviço, ' + notes[x.milestone] + ' Se já pagou, desconsidere este aviso.'}}];"
}}});
const n4 = node({type:'n8n-nodes-evolution-api.evolutionApi',version:1,config:{name:'Enviar pela AG LABS',position:[1080,320],credentials:{evolutionApi:newCredential('AG LABS Evolution')},parameters:{
  "resource": "messages-api",
  "operation": "send-text",
  "instanceName": "CONFIGURAR_AG_LABS",
  "remoteJid": expr('{{ $json.recipient }}'),
  "messageText": expr('{{ $json.message }}'),
  "options_message": {
    "delay": 1200
  }
}}});
const n5 = node({type:'n8n-nodes-base.code',version:2,config:{name:'Validar aceite da Evolution',position:[1350,320],parameters:{
  "mode": "runOnceForAllItems",
  "language": "javaScript",
  "jsCode": "const x = $input.first().json;\nconst key = x.data?.key ?? x.key;\nconst sent = $('Preparar lembrete').first().json;\nif (!key?.id || key.fromMe !== true || key.remoteJid !== sent.recipient + '@s.whatsapp.net' || x.error || x.success === false) throw Error('Resultado incerto. Confira a reserva antes de qualquer reenvio.');\nreturn [{json:{attempt:sent.attempt}}];"
}}});
const n6 = node({type:'n8n-nodes-base.postgres',version:2.9,config:{name:'Registrar aceite',position:[1620,320],credentials:{postgres:newCredential('CRM AG LABS')},parameters:{
  "operation": "executeQuery",
  "query": "SELECT crm_arrears.accept_whatsapp($1::uuid) AS accepted",
  "options": {
    "queryReplacement": expr('{{ $json.attempt }}')
  }
}}});
const guide = sticky('## Inativo · AG LABS somente\n1. Troque a credencial sugerida por AG LABS Evolution e informe a instância correta.\n2. Verifique CRM AG LABS, migração, destinatários e consulta recente do Inter.\n3. Só após homologar, altere habilitado para true, habilite envio e agenda e publique. Não repita envio incerto.', [n4], {color: 3});
export default workflow('crmAgLabsWhatsappReminders','CRM · AG LABS · Lembretes de mensalidade via WhatsApp',{settings:{timezone:'America/Sao_Paulo',executionTimeout:90,saveDataErrorExecution:'none',saveDataSuccessExecution:'none',saveManualExecutions:false,saveExecutionProgress:false}}).add(guide).add(n0).to(n1).to(n2).to(n3).to(n4).to(n5).to(n6);
