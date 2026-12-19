# Cartão da AG LABS Serviços

Na ficha de Cliente, Mensalidades → Cartão · Stripe → Novo link ou Gerar link. Confira competência, vencimento e total antes de confirmar. Copie o Checkout de uso único (cartão, BRL, 24 horas). Não há envio nem renovação automática. Vencimento financeiro é independente da validade do link.

O workflow dedicado na VPS03 encaminha o corpo original e Stripe-Signature para /api/stripe-services. Desabilite a persistência de execuções. Eventos da própria conta em produção: checkout.session.completed, checkout.session.expired, payment_intent.succeeded, charge.refunded e charge.dispute.created. A VPS01 valida HMAC, reconsulta o checkout, pagamento e cobrança, confere a referência do pedido e o valor e aplica a baixa transacional. Sem criação de contato nem alteração de acesso. Conferir reconsulta manualmente.

Na VPS01, configure STRIPE_SERVICES_ACCOUNT, STRIPE_SERVICES_SIGNING e STRIPE_SERVICES_KEY (restrita à conta de Serviços). STRIPE_SERVICES_ISSUE=enabled libera emissão. Remova só esse último sinalizador e reinicie o serviço para pausar novas emissões mantendo baixas. Preserve a tabela ao reverter a interface.

Em caso de reserva sem confirmação ou link expirado, confira o pedido na Stripe pela metadata crm_service antes de qualquer intervenção. A competência fica bloqueada contra nova emissão, inclusive via Inter. Contestações e reembolsos exigem revisão financeira. Não trate baixa como prova de crédito bancário.
