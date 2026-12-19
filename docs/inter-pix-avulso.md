# Pix avulso do Inter

Use uma cobrança Pix imediata para um recebimento avulso com valor definido e contato conhecido. Cadastre uma linha em `inter_pix_charges` antes de emitir. O banco recebe o txid dessa linha em `PUT /pix/v2/cob/{txid}`. A primeira consulta recupera um QR existente se a resposta da emissão tiver se perdido. Quando o QR expirar ou já estiver pago, confira a cobrança original antes de autorizar outra linha para o mesmo pedido.

## Configuração do sandbox

- Use uma credencial mTLS do sandbox com `cob.read` e `cob.write` e a chave Pix dessa conta de teste. A simulação do pagamento exige `pix.write`. A credencial de Cobrança V3 atende ao boleto com Pix, que tem outro contrato e outro webhook. [APIs do Inter](https://developers.inter.co/docs/introducao/nossas-apis) · [Consulta de Pix por txid](https://developers.inter.co/duvidas-frequentes)
- No arquivo de ambiente protegido, configure INTER_PIX_ENVIRONMENT como sandbox, além de INTER_PIX_CLIENT_ID, INTER_PIX_CLIENT_SECRET, INTER_PIX_CERT_PEM, INTER_PIX_KEY_PEM, INTER_PIX_RECEIVER_KEY e INTER_PIX_RECONCILE_TOKEN. Use INTER_PIX_ACCOUNT_NUMBER se a instalação também precisar conferir a conta do callback.
- Configure INTER_SANDBOX_SUPABASE_URL para o Supabase local e INTER_SANDBOX_SUPABASE_SERVICE_ROLE_KEY para a chave de teste. Aplique a migração à cópia isolada. No n8n de teste use o rascunho em integrations/n8n/inter-pix-reconciliation.sdk.mjs, configure o endereço e associe uma credencial dedicada Bearer ao nó HTTP. Restrinja o endpoint de entrada à origem bancária no proxy quando houver autenticação do Inter disponível. O sandbox do Inter entregou o aviso na URL exata cadastrada. Para o fluxo deste repositório, inclua o trecho final /pix ao registrar o endereço público completo do n8n ou use um proxy que encaminhe o caminho cadastrado para o nó. Verifique a URL de entrega em cada ambiente e confirme o repasse de erros HTTP. [Contrato da API Pix](https://github.com/bacen/pix-api/blob/master/openapi.yaml)
- Mantenha o histórico de payloads do n8n desativado. O n8n encaminha os txids e, quando disponível, o número da conta. O CRM reconsulta o banco com cob.read e exige correspondência entre txid, chave e valor nominal. Apenas CONCLUIDA com um crédito integral confirmado e identificador EndToEnd válido produz baixa. Pix avulso e mensalidades continuam com títulos próprios. Casos de devolução são conferidos pela administração.
- Na conta PJ, consulte a franquia de boletos em **Cobrar ou Receber → Gestão de Cobrança → Sobre os boletos recebidos**. O Pix dinâmico tem condições por segmento na tabela PJ. Confirme a franquia ou condição específica do Pix no painel ou com o Inter ao escolher a modalidade. [Cota de boletos](https://ajuda.inter.co/conta-digital-pessoa-juridica/como-ocorre-a-tarifacao-de-boletos-de-cobranca-no-inter-empresas) · [Tarifas PJ](https://inter.co/tarifas/)

## Uma aplicação do Inter para boleto e Pix avulso

Se o Inter concedeu os dois grupos de permissões à mesma aplicação, configure `INTER_PIX_CREDENTIAL_SOURCE=shared`. Declare o ambiente de Pix em `INTER_PIX_ENVIRONMENT` com o mesmo valor de `INTER_ENVIRONMENT`. Use apenas o conjunto de Client ID, Client Secret, certificado, chave privada e conta de `INTER_*`. Remova os equivalentes `INTER_PIX_*` antes de selecionar o modo compartilhado. O CRM rejeita conjuntos misturados e ambientes divergentes. Sem essa opção, o Pix continua usando a credencial própria.

A chave de recebimento `INTER_PIX_RECEIVER_KEY` e o token interno `INTER_PIX_RECONCILE_TOKEN` continuam específicos do Pix. Mantenha os webhooks separados. Confirme os dois cadastros no Inter e teste os dois caminhos com lotes vazios antes de descontinuar qualquer acesso anterior.

## Operação

O agendador do n8n chama `POST /api/integrations/inter/pix/sweep` a cada dez minutos com a mesma credencial Bearer exclusiva do Pix. A rota busca no máximo oito cobranças avulsas pendentes por rodada. O banco reserva o lote com `SKIP LOCKED` por nove minutos. Após 48 horas da criação, cada título ainda pendente volta à fila uma vez por dia. A seleção independe do conteúdo do webhook. O processamento usa a mesma conferência autenticada e a mesma baixa transacional. Divergências e indisponibilidade retornam HTTP 503 com contagens para conferência. Não há emissão, mudança de acesso ou contato com clientes nessa rotina.

Cadastre com parâmetros vinculados no banco do ambiente escolhido. Reutilize a linha quando repetir a operação para o mesmo pedido.

```sql
INSERT INTO public.inter_pix_charges (user_id, contact_id, environment, amount, description)
SELECT user_id, id, $3, $4, $5
FROM public.contacts
WHERE id = $1::uuid AND user_id = $2::uuid
RETURNING id;
```

Defina INTER_PIX_OUTPUT_FILE com um caminho novo dentro de uma pasta privada para guardar o código Copia e Cola. Execute com o mesmo identificador da cobrança para recuperação, ou use reconcile para consultar novamente sem emitir.

```sh
node --env-file=<arquivo-protegido> --import tsx scripts/inter-pix.ts issue <id-do-responsável> <id-da-cobrança>
node --env-file=<arquivo-protegido> --import tsx scripts/inter-pix.ts reconcile <id-do-responsável> <id-da-cobrança>
```

No sandbox do Inter, simule o pagamento da cobrança de teste e confirme a situação pela API. Na cópia do CRM, verifique se o crédito aparece uma única vez para o contato vinculado, inclusive após reenviar o aviso. Antes de publicar a rota, confirme também o recebimento de um callback do sandbox. A emissão de produção exige configuração própria e a opção --confirm-production.

## Homologação do Pix imediato

Use somente o servidor de sandbox indicado na [especificação do Inter](https://developers.inter.co/redocusaurus/swagger-api-pix-yaml.yaml). Prepare um contato fictício e uma cobrança de valor conhecido no CRM isolado. Separe os escopos de teste dos que serão necessários no recebimento em produção.

1. Valide o endereço HTTPS exato com um POST de lote vazio `{"pix":[]}`. Consulte `GET /pix/v2/webhook/{chave}` com `webhook.read`. Somente se estiver ausente, cadastre a URL completa do receptor por PUT com `webhook.write` e confira o endereço por GET. Preserve qualquer destino diferente.
2. Emita a cobrança uma vez. Repita a consulta com o mesmo txid e compare o Copia e Cola sem gravá-lo em logs. Um aviso antes da liquidação deve ficar em aberto.
3. Escolha **um** simulador por cobrança, com `pix.write`. Para testar pelo QR, use `POST /pix/v2/sandbox/cob/pagamento` com `qrCode` e `valor`. Para um teste independente por txid, use `POST /pix/v2/cob/pagar/{txid}` com `valor`. Em caso de timeout depois do envio, consulte o título antes de qualquer outra ação.
4. Consulte a cobrança até confirmar `CONCLUIDA` e o crédito. Confira os disparos por `GET /pix/v2/webhook/callbacks` filtrando por `dataHoraInicio`, `dataHoraFim` e `txid`. Compare com a chegada ao n8n e a baixa no CRM. O histórico de callbacks pode demorar. O reenvio por API consta apenas no servidor de produção.
5. Se faltar o aviso do banco, teste o processamento enviando ao n8n um lote com o txid. Registre a origem manual. Confira uma única linha paga no contato de teste, com valor, moeda, data e EndToEnd do banco. Repetir o aviso deve retornar `duplicate`.
6. Se o destino for temporário, confira a URL novamente, remova apenas o webhook criado no teste e confirme a ausência por GET antes de fechar a entrada.

### Resultado de 16/12/2026

Testes com mTLS no sandbox oficial, n8n temporário e cópia local do CRM. Todos os dados de cobrança foram fictícios. O endpoint HTTPS temporário encaminhou os avisos ao webhook do n8n sem expor o editor ou o CRM.

| Simulação | Situação confirmada por GET | Disparos do banco até a conferência | Resultado no CRM |
| --- | --- | --- | --- |
| R$ 12,34 por QR, cobrança criada antes do cadastro do webhook | CONCLUIDA, um crédito | Zero | Aviso manual ao n8n, uma baixa |
| R$ 7,89 por txid, cobrança criada após o cadastro do webhook | CONCLUIDA, um crédito | Um, HTTP 200 na URL cadastrada | Uma baixa automática |

Os cenários diferem tanto no simulador quanto na ordem do cadastro. O teste não permite atribuir a ausência do primeiro aviso a uma causa específica. Nos dois casos, a reconsulta recuperou o mesmo código de pagamento e o reenvio do aviso retornou `duplicate`. A leitura final verificou contato, responsável, valor, BRL, data de pagamento e EndToEnd. O webhook temporário foi removido com HTTP 204 e a consulta seguinte retornou 404.

Houve timeouts de conexão. O teste usou uma janela maior no cliente temporário para concluir as chamadas ao sandbox. Antes de habilitar o recebimento real, valide a entrega no ambiente de destino e planeje a reconsulta de cobranças pendentes para cobrir avisos ausentes.
