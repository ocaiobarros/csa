# CSA-Infra+ — Central de Serviços Administrativos no WhatsApp

Assistente financeiro pessoal operado por **WhatsApp**, com painel web e
cobrança por assinatura via **Mercado Pago**. O usuário registra gastos e
receitas em linguagem natural (*"gastei 50 no mercado"*), pergunta sobre suas
finanças (*"quanto gastei hoje?"*), agenda compromissos e recebe um resumo
diário.

> **Arquitetura self-hosted (Debian 13):** roda com pacotes nativos do Debian —
> **PostgreSQL + Node.js + nginx + systemd**. Sem dependência de nuvem. A única
> parte externa é, opcionalmente, a camada de IA (Google Gemini, tier gratuito).

---

## Instalação (Debian 13)

```bash
git clone https://github.com/ocaiobarros/csa.git
cd csa
sudo ./install.sh
```

O instalador é **idempotente** (rodar de novo atualiza o código) e faz tudo:
instala pacotes via `apt`, cria o usuário de serviço `csa-infra`, provisiona o
banco, compila backend e frontend, aplica migrations, instala os serviços
`systemd` e configura o `nginx`.

### Com domínio + HTTPS (produção)

```bash
sudo DOMAIN=app.seudominio.com TLS=letsencrypt LETSENCRYPT_EMAIL=voce@dominio.com ./install.sh
```

### Com Cloudflare Tunnel

Instale normalmente (sem `DOMAIN`), suba o `cloudflared` apontando o túnel para
`http://127.0.0.1:80` e configure `PUBLIC_URL=https://seu-host` em
`/etc/csa-infra/server.env`. `cloudflared` é um binário da Cloudflare (não
está nos repositórios do Debian).

### Pós-instalação

```bash
# 1. Tornar-se admin (acessa /admin)
sudo /opt/csa-infra/scripts/make-admin.sh voce@email.com

# 2. Mercado Pago: edite os segredos e reinicie
sudo nano /etc/csa-infra/server.env      # MERCADOPAGO_ACCESS_TOKEN, MERCADOPAGO_WEBHOOK_SECRET
sudo systemctl restart csa-infra-api

# 3. WhatsApp: habilite e pareie lendo o QR nos logs
#    WHATSAPP_ENABLED=true no env, depois:
sudo systemctl restart csa-infra-api
journalctl -u csa-infra-api -f     # o QR aparece como aviso; pareie pelo celular
```

**Webhook no painel do Mercado Pago:** `https://SEU_DOMINIO/api/webhooks/mercadopago`
(eventos `payment` e `subscription_preapproval`). Copie o *secret* de
assinatura para `MERCADOPAGO_WEBHOOK_SECRET` — a assinatura é validada.

---

## Arquitetura

```
Navegador ──────┐
                ├─► nginx (:80/:443) ─► /        → SPA (dist/, React)
WhatsApp ─┐     │                     └─► /api/* → Node (127.0.0.1:8080)
          │     │
          └─► Baileys embutido no serviço Node ─► PostgreSQL
                                                     ▲
 systemd timers ─► /api/internal/* (CRON_SECRET) ────┘
   (fila de transações, lembretes, resumo diário, limpeza)
```

| Componente | Tecnologia | Origem |
|---|---|---|
| Web | React + Vite + Tailwind/shadcn (estático) | `apt: nginx` serve |
| API/Auth | Node.js + Fastify + JWT + bcrypt | `apt: nodejs` |
| Banco | PostgreSQL (RLS por aplicação) | `apt: postgresql` |
| Bot WhatsApp | Baileys (WhatsApp Web) embutido no Node | npm |
| Agendamento | systemd timers | nativo |
| TLS | certbot (Let's Encrypt) ou Cloudflare Tunnel | `apt: certbot` |
| IA (opcional) | Google Gemini (formato chat/completions, free tier) | plugin externo |
| Pagamentos | Mercado Pago | API externa |

### Serviços systemd

| Unit | Função |
|---|---|
| `csa-infra-api.service` | API + bot WhatsApp (processo principal) |
| `csa-infra-transaction-queue.timer` | Processa fila de transações (a cada min) |
| `csa-infra-reminder-queue.timer` | Dispara lembretes (a cada min) |
| `csa-infra-daily-summary.timer` | Resumo diário (08:00 America/Campo_Grande) |
| `csa-infra-cleanup.timer` | Retenção/limpeza (03:00) |

```bash
systemctl status csa-infra-api
journalctl -u csa-infra-api -f
systemctl list-timers 'csa-infra-*'
```

---

## Operação

### Backup / Restore

Tudo que importa está no **PostgreSQL** e em `/etc/csa-infra` (segredos) e
`/var/lib/csa-infra` (sessão do WhatsApp).

```bash
# Backup do banco
sudo -u postgres pg_dump csa_infra | gzip > csa-infra-$(date +%F).sql.gz
# Segredos e sessão WhatsApp
sudo tar czf csa-infra-config-$(date +%F).tar.gz /etc/csa-infra /var/lib/csa-infra

# Restore do banco
gunzip -c csa-infra-YYYY-MM-DD.sql.gz | sudo -u postgres psql csa_infra
```

### Atualizar

```bash
cd csa && git pull && sudo ./install.sh   # preserva banco e segredos
```

### Desinstalar

```bash
sudo ./uninstall.sh            # remove serviços/código, preserva dados
sudo ./uninstall.sh --purge    # remove tudo (banco, segredos, sessão)
```

### Relatórios (SQL)

```sql
-- MRR (assinantes ativos)
-- MRR CONTÁBIL (aprox.): assinantes ativos × preço vigente (app_settings.subscription_price).
-- ATENÇÃO: superestima a receita — inclui cortesias/extend/manuais sem pagamento (TM-021).
-- Receita REAL = conciliar com pagamentos aprovados no Mercado Pago (não a base interna).
SELECT count(*) AS ativos,
       count(*) * (SELECT (value)::numeric FROM app_settings WHERE key='subscription_price') AS mrr_contabil
FROM profiles WHERE subscription_status='active';
-- Visões prontas
SELECT * FROM subscription_stats;
SELECT * FROM churn_stats;
-- Erros recentes
SELECT * FROM system_logs WHERE level='error' ORDER BY created_at DESC LIMIT 50;
```

---

## Segurança

- Serviço roda como usuário **sem privilégio** (`csa-infra`), com *hardening*
  systemd (`ProtectSystem=strict`, `NoNewPrivileges`, etc.).
- Autenticação por **JWT**; senhas com **bcrypt** (custo 12).
- Autorização na aplicação (toda query é filtrada pelo `user_id` do token).
- Endpoints internos (workers) exigem **`CRON_SECRET`**.
- Webhook do Mercado Pago valida **assinatura `x-signature`**.
- Rate limit **fail-closed**.
- Segredos ficam só em `/etc/csa-infra/server.env` (0640), fora do git.

---

## Configuração (`/etc/csa-infra/server.env`)

Gerado pelo instalador (com segredos aleatórios). Campos a preencher:

| Chave | Descrição |
|---|---|
| `MERCADOPAGO_ACCESS_TOKEN` | Token de produção do MP |
| `MERCADOPAGO_WEBHOOK_SECRET` | Secret de assinatura do webhook |
| `AI_ENABLED` / `AI_API_KEY` | Liga a IA (chave gratuita do Google AI Studio) |
| `WHATSAPP_ENABLED` | Liga o bot WhatsApp (Baileys) |
| `PUBLIC_URL` | URL pública (para o `notification_url` do MP) |

---

## Dependências e licenças (SBOM resumido)

Componentes de terceiros principais (todos OSS permissivos, compatíveis com uso
comercial). Mantenha atualizado ao adicionar dependências.

| Componente | Licença | Uso |
|---|---|---|
| PostgreSQL | PostgreSQL (BSD-like) | Banco |
| Node.js | MIT/estilo-BSD | Runtime |
| Fastify | MIT | HTTP |
| pg | MIT | Driver Postgres |
| jsonwebtoken | MIT | JWT |
| bcryptjs | MIT | Hash de senha |
| @whiskeysockets/baileys | MIT | WhatsApp Web |
| nginx | BSD-2-Clause | Proxy/estático |
| React, Vite, Tailwind, shadcn/ui | MIT | Frontend |

> A camada de IA (Google Gemini) é um serviço externo opcional, sujeito aos
> termos do provedor. O sistema funciona sem ela (parser determinístico).

---

## Desenvolvimento local

```bash
# Backend (precisa de um Postgres local e um .env — ver server/.env.example)
cd server && npm install && npm run migrate:dev && npm run dev
# Frontend (aponta para a API via VITE_API_BASE)
VITE_API_BASE=http://127.0.0.1:8080 npm run dev
```
