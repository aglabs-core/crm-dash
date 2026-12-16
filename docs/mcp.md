# Servidor MCP do CRM

`/api/mcp` expõe o CRM para a Órbita e para agentes autorizados, pelo protocolo MCP (Streamable HTTP, sem sessão, respostas JSON). Funciona com Claude Code, Codex e o SDK oficial.

## O que dá para fazer

| Ferramenta | Escopo | O que faz |
| --- | --- | --- |
| `crm_prioridades` | `leitura` | Agregados por `produto` opcional: tarefas vencidas, testes encerrados confirmados (também por etapa de uso em `testes_encerrados_por_ativacao`) e oportunidades sem tarefa pendente. Sem nomes, IDs, assuntos ou mensagens. Consulta completa; erro nunca vira zero. Revisão humana em `/actions` |
| `crm_resumo` | `leitura` | Funil por etapa (sem a base fria), contas no produto (trial, trial encerrado, ativo, cancelado), novos contatos em 7 e 30 dias, receita líquida acumulada (`receita_total`), do mês e do mês anterior, tarefas pendentes, vencidas e por responsável. Com `produto` (ex.: `barberias`), tudo filtrado por ele; sem `produto`, inclui `por_produto` |
| `crm_funil_emails` | `leitura` | Totais dos e-mails registrados no período (`dias`, padrão 30): enviados, entregues, abertos, cliques, respostas, falhas e descadastros, com taxas sobre entregues, por categoria e por origem. Filtra por `produto` e `categoria`. Sem endereço, assunto ou conteúdo |
| `crm_tarefas` | `leitura` | Tarefas pendentes, das mais urgentes para as menos urgentes; filtro por responsável e por situação (`vencidas`, `hoje`, `ate_hoje`) |
| `crm_buscar_contatos` | `leitura` | Busca por nome, empresa, e-mail ou Instagram (até 10 fichas) |
| `crm_contas_produto` | `leitura` | Contatos com conta num `produto` (obrigatório), filtrados por situação da conta (`conta`) e etapa de uso (`ativacao`: `cadastrada`, `configurada`, `primeira_reserva` ou `sem_registro`). Até 100 fichas, sem e-mail nem telefone |
| `crm_contato` | `leitura` | Etapa, produto, últimas 8 interações, tarefas pendentes e receita do contato |
| `crm_criar_tarefa` | `tarefas` | Cria tarefa com responsável (`maia`, `leo`, `antonio`, `tecnico`), prazo, prioridade e contato |
| `crm_concluir_tarefa` | `tarefas` | Conclui tarefa pendente e registra o motivo em `activities` (vale para cancelada ou substituída) |
| `crm_registrar_atividade` | `atividades` | Registra nota, follow-up, suporte ou reunião que já aconteceu |
| `crm_feedback` | `leitura` | Feedback enviado pelos apps (botão *Enviar feedback*), do mais recente ao mais antigo: produto, texto, tela de origem, status e o contato (nome, etapa, conta) quando o e-mail bate. Filtros `produto`, `status` e `limite` (até 100). Sem `status`, todos exceto arquivados. Sem e-mail ou telefone |
| `crm_atualizar_feedback` | `atividades` | Marca um feedback como `novo`, `lido`, `resolvido` ou `arquivado`, registrando o nome do token |
| `crm_implantacao_tecnica` | `implantacao_tecnica` | Consulta etapa e revisão de uma implantação atribuída |
| `crm_registrar_progresso_tecnico` | `implantacao_tecnica` | Registra a evidência interna da etapa técnica de uma implantação atribuída |

Para habilitar o escopo `implantacao_tecnica`, siga a [operação de implantações](implantacoes.md) para configurar a credencial e vincular a execução no CRM.

Atribua tarefas conforme a disponibilidade e as responsabilidades no Vault. Léo está pausado: `leo` permanece no contrato para o histórico e compatibilidade, sem recomendação de novas atribuições. Respostas dos prospects seguem para a Maia. Criar uma tarefa não autoriza nem comprova envio de mensagem (veja *Requisitos de integridade do CRM* no vault).

O prazo de uma tarefa deve ser um dia real no calendário, no formato `AAAA-MM-DD`; datas impossíveis são recusadas antes da escrita, sem normalizar para outro dia.

### Produto

`produto` usa a mesma chave das campanhas: minúsculas, e o código histórico `barberpro` conta como `barberias`. A receita por produto soma só pagamentos registrados com aquele produto; tarefas por produto são as ligadas a contatos do produto (tarefa sem contato fica de fora). Taxas sem base voltam `null`: ausência de dado não é zero. Agendamentos (`scheduled`) e registros com data futura ficam fora do funil de enviados, das campanhas e das taxas. Abertura depende de pixel e pode incluir abertura automática do provedor.

## O que não dá para fazer

- Excluir, exportar ou rodar SQL.
- Mudar a etapa do funil, a prospecção ou a autorização de contato (`outreach_status`).
- Ler e-mail, telefone, WhatsApp ou documento. A ficha diz só se o canal existe (`tem_email`, `tem_whatsapp`).
- Gravar número de cartão ou senha/token com o valor ("senha: ..."): o texto é recusado. Falar de senha ou token ("redefinir senha") é permitido.

Toda tarefa criada leva "Criada por <nome do token>" e toda atividade, "(registrado por <nome do token>)", para a origem ficar visível na ficha.

## Configuração

Variáveis do servidor (nunca com prefixo `NEXT_PUBLIC_`):

| Variável | Uso |
| --- | --- |
| `CRM_MCP_TOKENS` | Um token por agente: `nome:token:escopo,escopo`, separados por `;`. Token com 32+ caracteres (`openssl rand -hex 32`). Sem a variável, a rota responde 503 |
| `SUPABASE_SERVICE_ROLE_KEY` | Já usada pelos receptores de webhook |
| `CRM_OWNER_USER_ID` | Opcional. Usuário em nome de quem as tarefas e atividades são gravadas; sem ela, o único registro de `admin_users` |

O servidor lê o mesmo que o administrador vê no painel: contatos, atividades, tarefas e pagamentos de todos os donos, inclusive os registros criados pela Maia no usuário dela. As escritas saem em nome do administrador, como no painel.

Exemplo, com a Órbita lendo, criando tarefas e registrando interações:

```
CRM_MCP_TOKENS="orbita:<token>:leitura,tarefas,atividades"
```

Para revogar, tire a entrada e publique de novo.

## Conectar

```bash
claude mcp add --transport http crm https://<endereço do CRM>/api/mcp --header "Authorization: Bearer <token>"
```

Na Órbita: configure `CRM_MCP_URL=https://<endereço do CRM>/api/mcp` e `CRM_MCP_TOKEN=<token>` nas variáveis do ambiente de publicação da central. Uma alteração exige publicar a nova configuração e conferir a consulta autenticada; o arquivo local não comprova conexão ativa.

## Código e testes

- `lib/mcp-server.ts`: protocolo, autenticação, escopos, validação e ferramentas.
- `lib/mcp-store.ts`: consultas ao Supabase.
- `lib/mcp-server.test.ts`: protocolo, escopos, validação, cálculo do resumo e escrita, com banco falso.

O feedback dos apps usa a migration `20261030010000_product_feedback.sql` (tabela `product_feedback` e RPCs `crm_ingest_product_feedback` / `crm_set_product_feedback_status`, só `service_role`). As demais ferramentas usam as tabelas que já existiam.

## Feedback dos apps

O backend de cada produto envia `POST /api/integrations/feedback` com `Authorization: Bearer <ACCOUNT_EVENTS_TOKEN>` (o mesmo token dos eventos de conta):

```json
{ "event": "feedback.submitted", "event_key": "<id do feedback no app>", "occurred_at": "2026-10-29T12:00:00Z",
  "product": "members", "account_ref": "<id da conta>", "owner_email": "pessoa@exemplo.com",
  "message": "texto de 3 a 2000 caracteres", "pathname": "/tela/de/origem" }
```

- `event_key` deduplica por produto: reenviar o mesmo feedback não duplica.
- O CRM liga ao contato pelo e-mail e grava uma nota *suporte* na linha do tempo. **Não cria contato**: sem e-mail conhecido, o feedback fica sem contato.
- Só o caminho da tela é guardado (query string é descartada).
- Respostas: `200` aceito, `400` evento inválido, `401` token errado, `503` receptor sem configuração ou banco indisponível (reenviar depois).

### Janelas de receita

`receita_total` usa o histórico de pagamentos registrados, após estornos, inclusive registros sem data de pagamento. `receita_mes` e `receita_mes_anterior` usam `paid_at` e o calendário de São Paulo; registros sem data não são atribuídos a um mês. Datas futuras ficam fora dos agregados. O cartão principal do dashboard é acumulado, portanto deve ser comparado a `receita_total`, não à receita do mês. A consulta preserva o filtro por produto e não devolve transações nem identidades.

## Etapa de uso da conta

`contacts.account_activation` (migration `20261202190000_account_activation_stage.sql`) guarda em que ponto a conta do produto parou: `cadastrada` (não configurou a agenda), `configurada` (agenda pronta, sem reserva) ou `primeira_reserva`. Vem dos eventos de conta (`account.created`/`trial.started`, `onboarding.completed`, `first_appointment`) e só avança, mesmo com eventos fora de ordem. A migration preenche a etapa pelo histórico de `account_events`.

Aparece como `ativacao_no_produto` na busca, na ficha e em `crm_contas_produto`, e por grupo em `crm_resumo` (`ativacao_no_produto`, `testes_encerrados_por_ativacao`) e em `crm_prioridades`. `sem_registro` é ausência de marco (eventos anteriores ao contrato ou falha de envio), não prova de que a conta não foi usada. Primeira reserva pode ser teste do próprio dono.

Enquanto a migration não estiver aplicada, as leituras do MCP e da tela de ações seguem sem a coluna e mostram a etapa como `sem_registro`, em vez de falhar.

### Conferência dos totais

O resumo inclui `pagamentos_sem_data` e `receita_sem_data`. São recebimentos positivos em reais, descontados os estornos, sem data informada. Fazem parte do acumulado. Não adicionar ao total nem atribuir a um mês por aproximação.

No funil, `entregues_com_data` conta recibos datados válidos. `entregues` também inclui status legado compatível se não houver sinal de falha. A última devolução temporária só perde efeito com um recibo de entrega estritamente posterior. Compara-se a ocorrência do evento, mesmo se o retorno chegar em outra ordem. Falha definitiva prevalece sobre entrega e interação. A consulta traz até três datas por mensagem, sem texto do provedor. `falhas_temporarias` detalha um subconjunto das falhas e fica fora das entregas em espera. `sinais_sem_entrega` mede mensagens com abertura, clique ou resposta fora do grupo entregue. Os números brutos de interação continuam visíveis. As taxas de abertura, clique e resposta só incluem as mensagens do grupo entregue no numerador. Nenhum desses agregados autoriza envio ou decide elegibilidade.

O produto Barberias pode apresentar `bookingCohort`. Repassar apenas a contagem de contas dos 30 dias móveis, as que já tiveram sete dias de observação, as que ainda aguardam esse prazo e a fração com primeira reserva nos sete primeiros dias entre as observadas. Sem denominador a taxa é nula. Sem o bloco, a coorte está indisponível. A janela acumulada do app continua separada. Reservas manuais ou canceladas podem estar no registro.

O painel de campanhas lê a visão `email_source_summary` para todo o histórico, enquanto a consulta de e-mails usa a janela solicitada. A migração `email_summary_delivery_evidence` mantém as colunas e o isolamento por usuário. Nas duas leituras, agendados e datas futuras ficam fora dos envios e das taxas de entrega. A tela inicial e o resumo por integração usam a mesma regra para o acumulado, datas ausentes e limites do mês em Brasília.

### Conferência local da assinatura no Barberias

`metrics.payingAccounts` é a contagem local por status da assinatura e pode incluir conta suspensa ou sem referência no provedor. Não comprova recebimento. A extensão opcional `subscriptionEvidence` (versão 1, base `current_active_status_and_local_history`) conta, entre esses mesmos registros, referências de cliente e assinatura preenchidas, histórico de fatura positiva até a consulta e a interseção dos dois grupos. Uma fatura pode ser de outra vigência. A ausência do bloco preserva o restante das métricas e indica que a conferência não está disponível. A projeção descarta campos adicionais e valida a consistência dos grupos. Nenhuma identificação ou valor é transmitido por este bloco.

### Qualidade dos identificadores no resumo geral

Sem filtro de produto, `crm_resumo` acrescenta `qualidade_produto`. Cada distribuição contém `total`, `ausente`, `texto_livre` e `formato_aceito`. As três parcelas são exclusivas. O formato é o mesmo usado no filtro MCP após normalização. Ele não comprova interesse, vínculo com o pedido ou conversão. O campo de interesse na interface continua livre.

- `entradas_30d` inclui fichas fora da prospecção nos últimos 30 dias até a consulta, inclusive os limites. `a_qualificar_30d` é o subconjunto que ainda está em Contato.
- `pagamentos_pagos_brl` usa o produto do lançamento em BRL com estado `paid` até o corte, inclusive sem data. É uma contagem de registros. Os cálculos de receita se mantêm separados e podem incluir saldo parcialmente estornado.
- Em `por_produto`, só os códigos explícitos de `lib/product-filter.ts` são publicados. Uma etiqueta livre, inclusive com aparência de código ou com a grafia literal `sem_produto`, vira um grupo opaco `_texto_livre_N`. A quantidade de grupos e as somas são preservadas, sem propagar esses textos. A numeração só vale na resposta atual e não é um identificador consultável. Apenas ausência continua em `sem_produto`. O filtro informado pelo operador ainda aceita um código histórico válido. Não deduza um produto do nome, do canal ou de outra compra da pessoa.

O resumo filtrado não inclui a distribuição geral. Uma versão anterior pode omitir o bloco. Nesse caso, indicar falta de medição.
