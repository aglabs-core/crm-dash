# Mensalidades pelo WhatsApp

Rascunho na VPS01. O arquivo integrations/n8n/whatsapp-installments.sdk.mjs reproduz o fluxo. A chave habilitado começa em false. O n8n pode associar credenciais automaticamente na importação. Confirme o banco e o emissor antes de qualquer execução. Na instância, a agenda e o nó de envio também ficam desativados até homologação.

## Preparação

1. Confira a migração de alertas internos e a carteira autorizada em crm_arrears.owners. Aplique 20261219001500_whatsapp_installment_reminders.sql após a de alertas. As tabelas começam vazias. Usuários da interface não podem autorizar envios.
2. Confira a conexão Postgres do CRM nos dois nós. Use uma conta de automação restrita a executar as funções e com acesso apenas às colunas necessárias conforme as políticas do banco. As funções usam as permissões do chamador. Confira o acesso antes de publicar.
3. Configure uma credencial da Evolution exclusiva da AG LABS e o nome exato da instância em Enviar pela AG LABS. Descarte qualquer sugestão de outro projeto. Evite parear o número do atendimento sem avaliar a coexistência com o Hermes.
4. Para cada parcela, valide a ficha, o destinatário financeiro autorizado e a data. Um operador autorizado registra em crm_arrears.whatsapp_permissions o installment_id e recipient em dígitos com 55, DDD e celular. O número também precisa corresponder ao WhatsApp da ficha. Para interromper por acordo ou pedido do cliente, marque paused=true. Confira também eventuais reservas já em trânsito.
5. Antes da ativação, valide com ambiente e número próprios de teste. O horário comercial usa Brasília. Para o fluxo publicado, habilite o envio e a agenda e altere habilitado para true após homologação. Execução manual normal termina antes da reserva. Nunca execute isoladamente o nó de envio com dados reais.

## Regras

Um boleto por execução a cada cinco minutos, das 9h às 17h55. Os marcos são três dias antes, vencimento, cinco e vinte e cinco dias depois. A mensagem não envia link, Pix, documento nem ameaça de corte. Não substitui notificação contratual. Os alertas internos no Telegram continuam separados.

Só entram boletos Inter de produção em aberto sem divergência, com consulta bancária registrada nas últimas 24 horas. Garanta atualização diária dos boletos antes da janela. O agendamento de Pix avulso não atualiza boletos. Sem atualização, o fluxo ignora a parcela. Dias perdidos não são recuperados.

A reserva é única por parcela e marco. Resultado incerto bloqueia os próximos envios daquela parcela. Confira a Evolution antes de intervir. accepted_at indica aceite pela API após conferir identificador, emissor e destinatário, sem provar entrega. Para pausar globalmente, despublique o workflow. Não altere o atendimento, a cobrança ou o acesso do cliente.
