# Banco Inter Empresas no CRM Dash

Cada mensalidade pertence a uma ficha existente e a um mês de competência. A ficha mostra as mensalidades, o total em aberto e a situação das parcelas cadastradas. A view `client_installment_status` entrega o mesmo indicador para consultas autorizadas. Cadastre também as competências anteriores que continuam em aberto. Uma ficha sem registros fica sem indicador financeiro. A data de vencimento é interpretada no fuso `America/Sao_Paulo`.

O callback entrega códigos de cobrança ao n8n. O CRM consulta `GET /cobranca/v3/cobrancas/{codigoSolicitacao}` com mTLS e OAuth e confronta o código, `seuNumero`, vencimento e valor nominal com a mensalidade. Só a situação `RECEBIDO`, com o valor integral confirmado e origem `BOLETO` ou `PIX`, insere o recebimento no livro-caixa e baixa a mensalidade na mesma transação. `MARCADO_RECEBIDO`, cobrança vencida e divergências seguem em aberto. A data do recebimento vem de `cobranca.dataSituacao`. O Inter informa apenas o dia nessa consulta, gravado no livro-caixa à meia-noite local. [API Cobrança V3 do Inter](https://developers.inter.co/references/cobranca-bolepix)

A integração usa `payment_transactions` com origem `inter` e vínculo explícito à ficha. A situação financeira tem quatro valores, `em_atraso`, `vence_hoje`, `a_vencer` e `quitadas`, calculados sobre as mensalidades cadastradas. A etapa comercial e `account_status` continuam a representar o funil e a conta do produto. A base atual considera uma mensalidade por ficha e mês, sem geração automática de competências.

## Primeiro teste no sandbox

1. Aplique a migração em um Supabase isolado e rode o CRM de teste com dados sintéticos. Prepare uma aplicação no sandbox do Inter. Ative apenas Cobrança, com `boleto-cobranca.read` para consulta e `boleto-cobranca.write` para emitir, configurar o webhook e simular o pagamento. A credencial de leitura do CRM pode usar somente leitura se for provisionada separadamente da emissão. [Sandbox do Inter](https://developers.inter.co/sandbox/) · [OAuth do Inter](https://developers.inter.co/references/token)
2. Configure `INTER_ENVIRONMENT=sandbox`, `INTER_CLIENT_ID`, `INTER_CLIENT_SECRET`, `INTER_CERT_PEM` e `INTER_KEY_PEM` no ambiente protegido do servidor de teste. Defina `INTER_ACCOUNT_NUMBER` com a conta de teste quando aplicável. Use `INTER_SANDBOX_SUPABASE_URL` e `INTER_SANDBOX_SUPABASE_SERVICE_ROLE_KEY` do projeto isolado. O modo sandbox usa essas duas variáveis para escrever. Use o mesmo banco isolado para a interface de teste e configure o `INTER_RECONCILE_TOKEN` no servidor.
3. No rascunho da VPS03, substitua o endereço `.invalid` pelo endpoint HTTPS do CRM de teste e configure uma credencial dedicada de cabeçalho `Authorization: Bearer …` no nó HTTP. Use o valor de `INTER_RECONCILE_TOKEN` pelo cofre. Mantenha a retenção de payloads desativada. Confirme no teste do n8n que uma requisição sintética chega ao CRM e que o endpoint só aceita o token configurado. Antes de cadastrar um callback bancário, verifique a rota no proxy, limite o volume de requisições no caminho do webhook e confirme que o status HTTP de falha chega ao Inter para retentativa. [Webhooks do Inter](https://developers.inter.co/docs/webhooks/como-config-webhooks)
4. Cadastre as mensalidades de teste na ficha sintética. Emita uma por vez com o comando abaixo e consulte-a pela operação `recover` até estar emitida. No sandbox do banco, simule o pagamento com `POST /cobranca/v3/cobrancas/{codigoSolicitacao}/pagar` e `pagarCom` igual a `BOLETO` ou `PIX`. Confira a baixa na ficha, a permanência da parcela vencida e o reenvio do callback sem duplicação. O sandbox tem limites próprios de chamadas, e o cliente reutiliza o token de cada escopo enquanto válido. [API Cobrança V3 e simulação de pagamento](https://developers.inter.co/references/cobranca-bolepix)

## Mensalidade e emissão

O cadastramento é feito por um operador autorizado no banco do ambiente correspondente. A referência Inter é gerada pelo banco de dados e tem 15 caracteres. Cadastre uma linha por competência. Confira a ficha, o titular e os valores antes de emitir.

```sql
-- Parâmetros vinculados no banco do ambiente selecionado.
INSERT INTO public.client_installments (user_id, contact_id, competence, due_date, amount)
SELECT user_id, id, $3::date, $4::date, $5::numeric
FROM public.contacts
WHERE id = $1::uuid AND user_id = $2::uuid
ON CONFLICT (contact_id, competence) DO NOTHING
RETURNING id;
```

Se a competência já existir, abra a mensalidade e confira vencimento e valor antes de usar seu identificador. Informe o primeiro dia do mês em `competence`. No host do operador, use `INTER_PAYER_FILE` para apontar para um arquivo JSON privado com `numDiasAgenda` e `pagador`. O objeto `pagador` aceita `cpfCnpj`, `tipoPessoa` (`FISICA` ou `JURIDICA`), `nome`, `cep`, `endereco`, `numero`, `bairro`, `cidade` e `uf`. O CRM compara o CPF ou CNPJ com o documento da ficha quando cadastrado. O prazo `numDiasAgenda` é um campo obrigatório do Inter para cancelamento do boleto após o vencimento. Ele se refere ao boleto, sem efeito sobre o acesso ao serviço. [Contrato de emissão do Inter](https://developers.inter.co/references/cobranca-bolepix)

```sh
node --env-file=<arquivo-env-protegido> --import tsx scripts/inter-installment.ts issue <id-do-responsavel> <id-da-mensalidade>
node --env-file=<arquivo-env-protegido> --import tsx scripts/inter-installment.ts recover <id-do-responsavel> <id-da-mensalidade>
```

`accepted` indica que o Inter aceitou o pedido assíncrono e devolveu o `codigoSolicitacao`. Verifique a emissão antes de disponibilizar o boleto. Depois da emissão, o PDF está no Internet Banking ou em `GET /cobranca/v3/cobrancas/{codigoSolicitacao}/pdf`. Se a tentativa ficar em `recover_required`, use `recover`. Essa operação busca `seuNumero` no Inter, exige um único resultado e confirma a cobrança por código antes do vínculo. `charge_not_visible`, `lookup_incomplete`, `ambiguous_charge` e `charge_mismatch` pedem conferência no banco. O CRM conserva a tentativa para impedir um segundo POST mesmo depois da janela de idempotência do Inter. O comando `recover` também permite reconsultar uma cobrança conhecida se o callback falhar. [Consulta, emissão e idempotência do Inter](https://developers.inter.co/references/cobranca-bolepix)

## Ativação em produção

Na VPS03, o ramo Inter fica no mesmo fluxo de Stripe, Asaas, Mercado Pago e Cakto. Os códigos do callback seguem para `/api/integrations/inter/reconcile` no CRM. A baixa usa a mensalidade cadastrada antes da emissão. Os outros gateways seguem pelo fluxo de onboarding existente.

1. Valide a migração em um banco isolado. Na janela de ativação, aplique a migração no Supabase do CRM antes de implantar a versão correspondente no EasyPanel da VPS01.
2. Configure `INTER_ENVIRONMENT=production`, as credenciais da API de Cobrança e `INTER_RECONCILE_TOKEN` no arquivo protegido de configuração do CRM na VPS01. O processo do CRM precisa de leitura desse arquivo. A consulta da conciliação usa `boleto-cobranca.read`. A emissão e o cadastro do webhook usam `boleto-cobranca.write`. Provisione somente os escopos necessários de Cobrança no Inter.
3. Na VPS03, aponte o nó Inter para `https://crm.aglabs.api.br/api/integrations/inter/reconcile`. Associe uma credencial dedicada de cabeçalho `Authorization: Bearer …` com o mesmo `INTER_RECONCILE_TOKEN` da VPS01. Teste `{"codes":[]}` e confirme HTTP 200 para a requisição autenticada e HTTP 401 sem o token. Esse teste de conectividade pode rodar antes de configurar o banco, pois não consulta o Inter nem grava dados. Um lote com códigos recebe HTTP 503 até configurar o banco. Mantenha o rascunho com o gatilho desativado durante a preparação.
4. Antes de registrar o callback, confira o webhook atual de Cobrança na conta e valide que o n8n repassa falhas transitórias para retentativa. Preserve a retenção de payloads desativada e habilite o ramo Inter somente na janela de ativação.

Use `INTER_ENVIRONMENT=production` com o Supabase do CRM e `--confirm-production` somente após confirmar a ficha, o pagador, a competência, o vencimento, o valor e a quantidade. Se um adicional for incluído na primeira mensalidade, confirme o valor total daquela competência antes de reservar a emissão. As demais competências mantêm seus próprios valores. A eventual suspensão de serviço exige uma decisão operacional própria.
