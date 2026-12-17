
# CRM

CRM moderno e funcional para gestão de contatos, funil de vendas, tarefas e
relatórios — construído com **Next.js 15 (App Router)**, **React 19**,
**Supabase** (auth, Postgres, realtime), **Tailwind CSS v4** e **Recharts**.

## Funcionalidades

- **Dashboard** com métricas operacionais (recebimentos pelo ledger, pipeline,
  win/loss) e widgets acionáveis (tarefas vencidas, negócios fechando, parados).
- **Funil de vendas** Kanban com arrastar-e-soltar, incluindo o estágio
  `Arquivado` (com motivo) para uma taxa de ganho honesta. A base fria fica fora do funil.
- **Produto de interesse** em Contatos e no Funil. A orientação do formulário
  usa o mesmo formato do filtro dos agentes. Texto livre continua válido na
  ficha. Confirme o código antes de trocá-lo. Interesse não confirma compra.
  Os filtros locais distinguem os códigos com o mesmo nome de exibição.
- **Contato 360°**: página de detalhe com posição no funil, tarefas e uma linha do
  tempo de atividades (notas, ligações, e-mails, reuniões, mudanças de estágio).
- **Tarefas** vinculadas a contatos, com destaque de vencidas.
- **Relatórios** com win-rate e ciclo de vendas reais, gráficos por produto e
  exportação CSV.
- **Dark mode**, layout responsivo e busca global.
- **Carteira** (seção Visão geral) em `/operations`: distribuição da carteira, qualidade da base e rotina de trabalho.
- **Financeiro** em `/finance`: pagamentos por mês/produto, devoluções e pendências de conferência. Emissão/validação fiscal, despesas e conciliação bancária ainda não implementadas.
- **Documentos privados** na ficha do cliente e em `/documents`: contratos, notas e comprovantes, com vínculo opcional ao pagamento. Requer a migration de [documentos privados](docs/client-documents.md).

Plano de evolução e limites: [revisão operacional e fiscal de 06/11/2026](docs/crm-operational-review-2026-11-06.md).

## Pré-requisitos

- Node.js 22 (mesma versão do CI)
- Um projeto [Supabase](https://supabase.com)

## Configuração

1. Instale as dependências:
   ```bash
   npm ci
   ```
2. Copie `.env.example` para `.env.local` e preencha as credenciais do Supabase:
   ```bash
   NEXT_PUBLIC_SUPABASE_URL="https://<seu-projeto>.supabase.co"
   NEXT_PUBLIC_SUPABASE_ANON_KEY="<sua-anon-key>"
   ```
3. Aplique as migrations do banco (em `supabase/migrations/`). Via Supabase CLI:
   ```bash
   supabase db push
   ```
   Ou cole o conteúdo dos arquivos `.sql` no **SQL Editor** do painel do Supabase,
   em ordem cronológica. A migration `..._professional_upgrade.sql` é idempotente
   e pode ser reaplicada com segurança.
4. Rode o app:
   ```bash
   npm run dev
   ```

## Modelo de dados

- **contacts** — pessoas/empresas, posição no funil (`status`), valor estimado,
  produto, previsão de fechamento e histórico. A tabela `deals` foi eliminada;
  `/deals` é somente o endereço da interface Kanban.
- **payment_transactions** — pagamentos identificados por origem e transação,
  separados do valor estimado do contato; `net_amount` desconta devoluções, não taxas ou impostos.
- **leads_institucional** — entradas do site aguardando triagem/conversão.
- **email_messages / email_campaigns** — histórico de comunicação e campanhas.
- **tasks** — tarefas (título, vencimento, status, prioridade, vínculo opcional
  com um contato).
- **activities** — linha do tempo por contato/negócio (nota, ligação, e-mail,
  reunião, mudança de estágio).

As tabelas usam **Row Level Security**, com políticas de proprietário e acessos
administrativos explícitos. Dados de leads/clientes são privados; não exportar
cadastros, dumps ou payloads em logs/issues.

## Scripts

| Comando         | Descrição                          |
| --------------- | ---------------------------------- |
| `npm run dev`   | Ambiente de desenvolvimento        |
| `npm run build` | Build de produção (com type-check) |
| `npm run start` | Servir o build de produção         |
| `npm run lint`  | ESLint                             |

## Publicação

O serviço recebe um pacote por upload. A verificação do GitHub não publica o painel.
Ela inicia o servidor compilado em loopback, sem credenciais, e exige que o recibo de
`/api/health` corresponda ao commit testado. Esse build usa valores de teste e não
serve para produção. Uma chamada HTTP sem o arquivo não atualiza o código.

1. Selecione uma revisão da `main` com os testes aprovados. Confirme a revisão em uso,
   a compatibilidade das integrações e o histórico do banco. Não reaplique migrações.
2. Guarde o pacote anterior para reversão. Em ambiente Linux compatível com o destino,
   use Node 22, a trava de dependências e uma cópia limpa. Compile com o SHA completo
   em `GITHUB_SHA` e apenas os dois valores públicos do cliente documentados no projeto.
   Credenciais de servidor permanecem no destino, fora do pacote e dos registros.
3. Execute `node scripts/verify-standalone.mjs "$GITHUB_SHA"`. Inclua o conteúdo
   de `.next/standalone`, `.next/static` e `public` com seus caminhos de execução.
   Confira o pacote extraído, a versão e os recursos da interface antes do upload.
4. Confirme que a versão em uso e a ponta da `main` continuam as esperadas. Envie
   o pacote pelo painel autorizado. O upload pode iniciar a publicação sozinho.
   Acompanhe o serviço antes de tentar outra operação.
5. Confira o SHA em `/api/health` no serviço e no domínio, o login e os recursos
   carregados. Em caso de regressão, restaure o pacote anterior e verifique a volta.

### Conferência antes do envio

Antes do passo 4, compare o candidato com o servidor em uso. Em um terminal
autorizado, salve o inventário fora da pasta do projeto. O exemplo usa Docker,
com um único contêiner ativo na variável `CONTAINER`. Execute na máquina que tem
acesso ao serviço. O código lê somente a lista de rotas e o recibo local.
O arquivo contém a revisão e as assinaturas dos caminhos, sem dados de clientes.

```sh
umask 077
receipt=$(mktemp)
docker exec -i -w /app "$CONTAINER" node --input-type=module - snapshot \
  < scripts/preflight-release.mjs > "$receipt"
```

Confira separadamente o campo `commit` em `/api/health` no domínio público
e use esse valor completo em `ACTIVE_COMMIT`. No checkout limpo com histórico
completo e o build do candidato, execute o comando imediatamente antes do envio.

```sh
node scripts/preflight-release.mjs check "$ACTIVE_COMMIT" "$receipt"
```

Uma divergência interrompe a verificação. Recupere o histórico, concilie as
alterações e refaça o pacote. Só remova uma rota após revisão explícita.
Se o serviço ou a revisão mudar, repita a captura e a comparação. Esse controle
manual confere a presença dos arquivos, a revisão compilada e a ancestralidade.
Ainda é necessário validar o comportamento das integrações e a compatibilidade
com o banco. O painel permite upload direto, sem executar este comando.
