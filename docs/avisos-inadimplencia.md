# Avisos internos de mensalidade

A rotina gera tarefas na ficha e em Tarefas para Antonio. O fluxo de tarefas da VPS03 verifica pendências a cada cinco minutos e entrega pelo Telegram. A prioridade média e a ausência de prazo evitam a inclusão no resumo diário das 8h. O campo antonio_alerted_at indica a confirmação do envio pelo fluxo, sem comprovar leitura. Falha após o envio e antes dessa confirmação pode causar repetição no transporte.

## Decisão do operador

- No 30º dia corrido após o vencimento, confira o extrato, a competência, eventuais acordos e a comunicação ao cliente.
- A partir do 31º dia, avalie a suspensão manual. Se ainda faltar aviso ou prazo contratual, aguarde. Registre a decisão na ficha. Concluir a tarefa não altera o acesso.
- Não há envio ao cliente, suspensão, rescisão nem reativação nesta rotina. Se houver suspensão manual, registre a data e confira o tratamento de futuras mensalidades conforme o contrato.
- O marco é o vencimento cadastrado. Formalize prorrogações e confira os dados antes da emissão. Entrada em produção e anotações não iniciam contagem.

## Escopo e operação

Somente donos habilitados, ficha Cliente com conta ativa ou sem status e mensalidade Inter de produção vinculada por código, em A_RECEBER ou ATRASADO, sem revisão e sem baixa. Pix avulso, pedidos de cartão sem boleto Inter, testes, emissão incerta e exceções bancárias ficam fora. A rotina lê o CRM e não consulta o banco. Confira a atualização do Inter antes de agir.

Prevalece a mensalidade elegível mais antiga da ficha. Há um registro por parcela e marco, mesmo após exclusão da tarefa. A revisão substitui o aviso anterior. Uma retomada após o dia 30 gera apenas a revisão atual. A baixa ou divergência encerra a tarefa pendente da parcela. Uma mensagem já em trânsito pode chegar depois da baixa.

## Instalação administrativa

Após a migração 20261218193000, habilite pg_cron no banco e cadastre em crm_arrears.owners apenas o user_id conferido do responsável pela carteira. Não vincule outras carteiras ao canal de Antonio. No ambiente com cron em UTC, execute como administrador

```sql
select cron.schedule('crm-arrears-internal-30-31','0 12-22 * * *','SELECT crm_arrears.refresh_tasks()');
```

O agendamento é horário, das 9h às 19h de Brasília. Para pausar, use cron.unschedule com esse nome e revise as tarefas pendentes. Confira cron.job_run_details, crm_arrears.receipts e tasks.antonio_alerted_at na primeira ocorrência. Testes locais com node --import tsx --test lib/arrears-db.test.ts.
