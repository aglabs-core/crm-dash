# Acompanhamento de implantações

Na ficha do contato, abra **Implantações de serviços**. Crie uma implantação por referência da contratação. Programas, versões e pedidos que pertencem à mesma contratação ficam no histórico dessa implantação. A tarefa técnica continua sendo a ordem de execução.

## Registro pela equipe

1. A administração fecha o escopo, registra a assinatura e confere o pagamento avulso de implantação pelo gateway antes de vincular a transação correspondente. Um Pix genérico ou uma mensalidade exige identificação e conciliação pela equipe. A ficha comercial e o livro-caixa continuam sendo as fontes do estágio comercial e da situação financeira.
2. A equipe designada comprova a configuração da personalidade, base do negócio, localização, links e regras aprovadas.
3. A equipe técnica registra as conexões, canais e envios autorizados e a evidência de funcionamento. Registre o motivo quando não houver conexão no escopo.
4. Registre QA, testes com o cliente, correções e próximo marco. A equipe vincula o aceite escrito já registrado na ficha para passar a operação e suporte.

Para cadastrar um serviço já em andamento, vincule a atividade original e a transação confirmada da mesma ficha. Use a etapa efetivamente evidenciada, sem repetir a atividade. Cada atualização guarda autoria e evidência interna. Os dois campos de acompanhamento são destinados ao cliente e devem ser preenchidos juntos. Use texto revisado, sem informações financeiras, documentos, dados pessoais ou detalhes técnicos internos.

Quando o escopo incluir um painel de pedidos, valide separadamente o registro do pedido e de suas observações pelo agente, o aceite pelo estabelecimento e a consulta do status pelo atendimento. O aceite de um pedido pertence à operação do cliente. O aceite da implantação continua vinculado à contratação no CRM.

A criação ou atualização de uma implantação é independente da ingestão de pagamentos. O caminho de conciliação continua usando `ingest_payment_with_onboarding`. A tarefa automática permanece restrita ao ID previamente aprovado da oferta de desenvolvimento web na Cakto. Automatizar a implantação do Atendente de IA requer identificação estável e aprovada da oferta no provedor e associação inequívoca à transação confirmada. Reembolso, nova mensalidade e ausência de webhook seguem para conferência financeira conforme o processo vigente.

## Hermes técnico

Em um ambiente já autorizado, configure uma credencial MCP própria com apenas o escopo `implantacao_tecnica`. Na implantação, atribua o mesmo nome da credencial e passe o identificador da implantação junto à ordem de serviço. Consulte `crm_implantacao_tecnica`, então use `crm_registrar_progresso_tecnico` com a revisão retornada e um UUID da atualização. Em caso de retry, reutilize o UUID e os argumentos. Se o registro informar indisponibilidade, confira a atribuição e a revisão antes de tentar de novo.

O agente registra evidência da configuração, das conexões e dos testes nas etapas 2 a 4. Uma mudança técnica de etapa retém a atualização internamente até a equipe gravar os campos para o cliente. O mesmo estágio mantém os campos já revisados. A ferramenta técnica não recebe campos de aceite, cobrança, proposta, resumo para cliente ou situação comercial.

## Consulta da Maia

A mudança de workflow é descrita em [maia-implementation-response.cjs](../integrations/n8n/maia-implementation-response.cjs). Após aplicar a migration pelo fluxo do CRM, adapte `maiaCrmLookup001` no VPS-03:

1. Atualize o Code node **Preparar continuidade** com `prepare`. Use o mesmo webhook com Header Auth e a mesma origem de identidade. Ligue **Buscar tarefas abertas** a **Buscar implantação** e deste nó a **Resposta segura**.
2. Configure **Buscar implantação** como HTTP Request com `lookupParameters`, a credencial Supabase existente de **Buscar tarefas abertas** e `onError: continueRegularOutput`. Atualize **Resposta segura** com `respond`.
3. Valide versão ativa, contrato e falhas sem invocar o WhatsApp oficial. Valide que o runtime preenche `whatsapp` exclusivamente a partir do remetente verificado e envia `escopo: "implantacao"` em consultas de acompanhamento. Esse modo devolve apenas `ok`, `found` e `implementation`. O modo legado mantém as propriedades atuais e recebe o campo adicional.

Em `disponivel`, use somente serviço, etapa, resumo e próximo marco. Em `confirmacao_necessaria`, siga a confirmação autorizada da identidade. Em `confirmar_servico`, peça que o próprio remetente informe qual serviço deseja acompanhar e encaminhe para revisão pela equipe, sem listar contratações. Em `sem_andamento`, `em_revisao`, `indisponivel` ou ausência do novo campo, use o repasse humano. Para acompanhamento, a timeline, as tarefas e o estágio comercial não servem de fonte de resposta.

## Preparação da recorrência

Depois do aceite escrito, confirmar com administração e cliente o início da recorrência conforme o contrato, vinculando a decisão, o cliente e o contrato no CRM. Se boleto for considerado, conferir modalidade, tarifa vigente da conta Asaas, vencimento, conciliação e condições do contrato antes de aprovar. No cancelamento, conferir a data efetiva e tratar a baixa das cobranças futuras conforme o contrato, preservando o histórico e os comprovantes. Esta preparação não gera cobrança nem altera o contrato.
