# Conta Clara

Aplicativo financeiro pessoal em português do Brasil com registro de despesas e receitas em linguagem natural via **WhatsApp** (integrado ao gateway [WA-AKG](https://github.com/mrifqidaffaaditya/WA-AKG) através de um adaptador modular).

> **Marca centralizada:** o nome do aplicativo está centralizado em `shared/brand.ts` para facilitar alteração futura sem retrabalho.

---

## Arquitetura

- **Interface Web (`src/`)**: React 19, Vite, TypeScript, Tailwind CSS v4, Recharts e Lucide Icons.
- **API / Backend (`server/`)**: Node.js + Express 5 + TypeScript, validação com Zod, cabeçalhos de segurança via Helmet.
- **Banco de Dados (`server/db/`)**: SQLite via módulo nativo `node:sqlite` (WAL + Foreign Keys) com migrações SQL versionadas (`server/db/migrations/001_initial.sql`). Todos os valores monetários são armazenados em **centavos inteiros (`amount_cents INTEGER`)**, nunca em ponto flutuante.
- **Serviço de Interpretação (`server/services/nlp/parser.ts`)**: parser em português do Brasil com detecção de valor, tipo, categoria, data no fuso horário do usuário, forma de pagamento, conta cadastrada, ambiguidades e comandos (`Corrige a última despesa para 220`, `Desfaz o último lançamento`).
- **Adaptador WhatsApp (`server/whatsapp/`)**:
  - `adapter.ts`: contrato modular `WhatsAppGatewayAdapter`.
  - `waAkgAdapter.ts`: implementação real baseada na API verificada do repositório `mrifqidaffaaditya/WA-AKG` (v1.7.1, licença MIT).
  - `processor.ts`: fluxo idempotente de recebimento, deduplicação, vinculação por código, confirmação e resposta.

---

## Como executar localmente

### Pré-requisitos
- Node.js 22+ (recomendado 22 LTS ou 26, com suporte a `node:sqlite`)
- npm

### Passos

1. Instale as dependências:
   ```bash
   npm install
   ```
   *(No Windows PowerShell com política restrita de scripts, use `npm.cmd install`.)*

2. Copie o arquivo de variáveis de ambiente:
   ```bash
   cp .env.example .env
   ```
   Edite `.env` e defina um `SESSION_SECRET` aleatório com pelo menos 32 caracteres.

3. Aplique as migrações do banco:
   ```bash
   npm run db:migrate
   ```

4. Inicie em modo de desenvolvimento (API na porta `3001` e interface na porta `5173`):
   ```bash
   npm run dev
   ```

5. Build de produção:
   ```bash
   npm run build
   npm start
   ```

---

## Como conectar o gateway WA-AKG

A integração foi implementada conforme o código-fonte real de [`mrifqidaffaaditya/WA-AKG`](https://github.com/mrifqidaffaaditya/WA-AKG) (v1.7.1):

1. Suba o serviço **WA-AKG** separadamente (via Docker Compose ou Node.js conforme a documentação do próprio WA-AKG).
2. No painel do WA-AKG:
   - Crie uma sessão WhatsApp (ex.: `conta-clara-principal`) e conecte o aparelho lendo o QR Code no painel do WA-AKG.
   - Gere uma API Key em **Dashboard → Settings → API Keys** (formato `wag_...`).
3. Configure no `.env` do servidor do **Conta Clara** (nunca no frontend):
   - `WAAKG_BASE_URL`: URL do servidor WA-AKG (ex.: `http://localhost:3000`)
   - `WAAKG_API_KEY`: chave `wag_...`
   - `WAAKG_SESSION_ID`: nome/ID da sessão criada no WA-AKG
   - `WAAKG_WEBHOOK_SECRET`: segredo aleatório compartilhado para validar `X-Webhook-Signature` (HMAC-SHA256)
4. No painel do WA-AKG (**Webhooks**), cadastre um webhook apontando para:
   - **URL:** `https://<seu-dominio>/api/webhooks/whatsapp/wa-akg`
   - **Secret:** o mesmo valor de `WAAKG_WEBHOOK_SECRET`
   - **Eventos:** `message.received`, `connection.update`
   - *Atenção técnica:* o WA-AKG valida URLs de webhook com `validateSafeUrl(url, { allowHttp: false })`, exigindo **HTTPS** em produção (em desenvolvimento local, use um túnel HTTPS como Cloudflare Tunnel ou ngrok).
5. No **Conta Clara**, abra a aba **WhatsApp**, clique em **Testar integração**, informe seu número e envie o código `CC-XXXXXX` pelo WhatsApp para validar o vínculo.

### Endpoints reais do WA-AKG utilizados pelo adaptador
- `GET /api/sessions/:sessionId` (cabeçalho `X-API-Key`) — verificação de saúde e status da sessão
- `POST /api/sessions/:sessionId/restart` (cabeçalho `X-API-Key`) — solicitação de reconexão
- `POST /api/messages/:sessionId/:jid/send` (cabeçalho `X-API-Key`, JID URL-encoded) — envio de respostas em português
- Webhook recebido com assinatura `X-Webhook-Signature: sha256=<hmac-sha256-hex>`

---

## Avaliação técnica e jurídica (Baileys / WA-AKG)

- O WA-AKG (licença MIT) depende de `@whiskeysockets/baileys`, uma biblioteca não oficial que emula o protocolo do WhatsApp Web.
- **Riscos jurídicos e contratuais:** o uso de clientes não oficiais pode violar os Termos de Serviço do WhatsApp / Meta, sujeitando o número conectado a bloqueio temporário ou banimento permanente.
- **Riscos operacionais:** mudanças no protocolo do WhatsApp podem quebrar a sessão sem aviso prévio; não há SLA oficial.
- **Mitigação arquitetural:** o núcleo financeiro não conhece o WA-AKG. Toda integração passa por `WhatsAppGatewayAdapter`, permitindo substituir `WaAkgAdapter` por um futuro `MetaCloudApiAdapter` (WhatsApp Business Platform oficial) com baixo impacto.

---

## Segurança, Privacidade e LGPD

Decisões implementadas:
- **Autenticação:** senhas com `crypto.scrypt` + salt aleatório; sessões armazenadas apenas como hash SHA-256 em cookie `HttpOnly` + `SameSite=Lax`; proteção CSRF por token de sessão + verificação de `Origin`.
- **Isolamento de usuários:** todas as consultas SQL filtram explicitamente por `user_id` obtido da sessão autenticada no servidor.
- **Webhooks:** validação HMAC-SHA256 em tempo constante (`timingSafeEqual`), janela anti-replay (`WEBHOOK_REPLAY_WINDOW_SECONDS`), deduplicação idempotente (`UNIQUE(provider, external_event_id)`), bloqueio de números não vinculados e de grupos.
- **Logs minimizados:** `server/security/logger.ts` mascara segredos, tokens, senhas, QR codes e omite o conteúdo textual de mensagens.
- **Direitos do titular (LGPD):** exportação completa dos dados em JSON (`/api/auth/privacy/export`), retenção configurável de mensagens com limpeza periódica, exclusão do histórico de mensagens e exclusão da conta.

> **Aviso importante:** este software implementa boas práticas técnicas de segurança e privacidade, mas **não deve ser declarado "100% seguro" nem "em conformidade com a LGPD"** sem revisão jurídica, política de privacidade publicada, TLS/HTTPS em produção, backups criptografados, monitoramento e gestão adequada de segredos no ambiente operacional.

---

## Limitações conhecidas e itens para evolução

1. **Recuperação de senha por e-mail:** o fluxo completo de token de uso único (com hash e expiração de 30 min) está implementado, mas requer integração com um provedor SMTP/transacional (ex.: Resend, Postmark, SES) para envio real em produção.
2. **Banco de dados:** o SQLite com WAL atende muito bem uso pessoal e pequenos ambientes self-hosted; para escala multi-instância, recomenda-se migrar o schema para PostgreSQL.
3. **Interpretação de áudio/imagens:** o parser atual trata mensagens de texto em português do Brasil; transcrição de áudio ou OCR de comprovantes pode ser adicionada no futuro como pré-processador antes de `parseFinancialMessage`.
4. **Rate limiting em memória:** adequado para instância única; em múltiplas réplicas, migre para Redis.
# financias-clara
