#!/usr/bin/env bash
#
# CSA-Infra+ Money — instalador para Debian 13 (Trixie).
# Instala e configura tudo com pacotes nativos do Debian (apt): PostgreSQL,
# Node.js, nginx, systemd. Idempotente: rodar de novo atualiza o código.
#
# Uso:
#   sudo ./install.sh
#
# Variáveis opcionais (podem ser exportadas antes de rodar):
#   DOMAIN=app.seudominio.com        # habilita nginx com esse server_name
#   TLS=letsencrypt                  # emite certificado (requer DOMAIN + e-mail)
#   LETSENCRYPT_EMAIL=voce@dominio   # e-mail do certbot
#   PORT=8080                        # porta interna do backend (default 8080)
#
set -euo pipefail

# ---------------------------------------------------------------- constantes
APP_USER="csa-infra"
APP_DIR="/opt/csa-infra"
DATA_DIR="/var/lib/csa-infra"
ETC_DIR="/etc/csa-infra"
ENV_FILE="${ETC_DIR}/server.env"
PORT="${PORT:-8080}"
DOMAIN="${DOMAIN:-}"
TLS="${TLS:-none}"
SERVER_NAME="${DOMAIN:-_}"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[erro]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Rode como root (sudo ./install.sh)."
command -v apt-get >/dev/null || die "Este instalador é para Debian/Ubuntu (apt)."

# ---------------------------------------------------------------- 1. pacotes
log "Instalando pacotes (postgresql, nodejs, npm, nginx)..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  postgresql nodejs npm nginx openssl rsync ca-certificates curl rclone \
  poppler-utils tesseract-ocr tesseract-ocr-por >/dev/null
# poppler-utils (pdfimages/pdftoppm) + tesseract(+por): extração ESTRUTURAL local e
# determinística do extrato-imagem CAIXA (Incidente #3) — Gemini vira só fallback.
if [ "$TLS" = "letsencrypt" ]; then
  apt-get install -y -qq certbot python3-certbot-nginx >/dev/null
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 20 ]; then
  warn "Node.js $(node -v 2>/dev/null) < 20. O núcleo funciona, mas o WhatsApp (Baileys) exige Node >= 20."
fi

# ---------------------------------------------------------------- 2. usuário e dirs
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  log "Criando usuário de serviço '$APP_USER'..."
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
fi
mkdir -p "$APP_DIR" "$DATA_DIR" "$ETC_DIR" "$DATA_DIR/documents"
# Backups (banco/documentos/código/segredos) — só root lê.
mkdir -p /var/backups/csa-infra
chmod 700 /var/backups/csa-infra
chown "$APP_USER":"$APP_USER" "$DATA_DIR" "$DATA_DIR/documents"
# Documentos são arquivos privados dos usuários: só o serviço lê.
chmod 700 "$DATA_DIR/documents"
chmod 750 "$ETC_DIR"

# ---------------------------------------------------------------- 3. código
log "Copiando código para $APP_DIR..."
rsync -a --delete \
  --exclude ".git" --exclude "node_modules" --exclude "dist" \
  --exclude "server/node_modules" --exclude "server/dist" \
  "$SRC"/ "$APP_DIR"/
chown -R "$APP_USER":"$APP_USER" "$APP_DIR"

# ---------------------------------------------------------------- 4. banco
sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='csa_infra'" | grep -q 1 && DB_EXISTS=1 || DB_EXISTS=0

FIRST_RUN=0
if [ ! -f "$ENV_FILE" ]; then
  FIRST_RUN=1
  log "Primeira instalação: gerando segredos e banco..."
  DB_PASS="$(openssl rand -hex 24)"
  JWT_SECRET="$(openssl rand -hex 32)"
  CRON_SECRET="$(openssl rand -hex 32)"
  BOT_API_KEY="$(openssl rand -hex 32)"

  sudo -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='csa_infra'" | grep -q 1 || \
    sudo -u postgres psql -qc "CREATE ROLE csa_infra LOGIN PASSWORD '${DB_PASS}';" >/dev/null
  sudo -u postgres psql -qc "ALTER ROLE csa_infra PASSWORD '${DB_PASS}';" >/dev/null
  [ "$DB_EXISTS" = "1" ] || sudo -u postgres psql -qc "CREATE DATABASE csa_infra OWNER csa_infra;" >/dev/null

  umask 027
  cat > "$ENV_FILE" <<EOF
# Gerado pelo install.sh em $(date -u +%FT%TZ). Contém SEGREDOS — não versione.
NODE_ENV=production
HOST=127.0.0.1
PORT=${PORT}
DATABASE_URL=postgresql://csa_infra:${DB_PASS}@127.0.0.1:5432/csa_infra
JWT_SECRET=${JWT_SECRET}
JWT_EXPIRES_IN=7d
CRON_SECRET=${CRON_SECRET}
BOT_API_KEY=${BOT_API_KEY}
TZ_OFFSET_HOURS=-4
PUBLIC_URL=${DOMAIN:+https://${DOMAIN}}

# ---- Mercado Pago (preencha para receber pagamentos) ----
MERCADOPAGO_ACCESS_TOKEN=
MERCADOPAGO_WEBHOOK_SECRET=
SUBSCRIPTION_PRICE=9.99

# ---- IA (opcional; chave gratuita em https://aistudio.google.com/apikey) ----
AI_ENABLED=false
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_API_KEY=
AI_MODEL=gemini-flash-lite-latest
AI_STT_MODEL=gemini-flash-lite-latest

# ---- WhatsApp (Baileys embutido) ----
WHATSAPP_ENABLED=false
WHATSAPP_AUTH_DIR=${DATA_DIR}/whatsapp

# ---- Documentos (arquivos enviados pelo app e pelo WhatsApp) ----
DOCUMENTS_DIR=${DATA_DIR}/documents
EOF
  chown "$APP_USER":"$APP_USER" "$ENV_FILE"
  chmod 640 "$ENV_FILE"
else
  log "Reinstalação: mantendo $ENV_FILE (segredos preservados)."
  PORT="$(grep -E '^PORT=' "$ENV_FILE" | head -1 | cut -d= -f2- || echo "$PORT")"
fi

# HOME gravável para o cache do npm (o usuário de serviço é dono de $DATA_DIR).
RUN_AS="sudo -u $APP_USER env HOME=$DATA_DIR"

# ---------------------------------------------------------------- 5. build backend
log "Compilando backend..."
$RUN_AS bash -c "cd '$APP_DIR/server' && npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev >/dev/null 2>&1 || true"

# Identidade do BUILD: grava o git HEAD da FONTE em dist/BUILD_SHA. O processo lê no
# start (buildInfo.ts) e FIXA em memória — é assim que o gate detecta daemon stale.
BUILD_SHA="$(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo unknown)"
printf '%s' "$BUILD_SHA" > "$APP_DIR/server/dist/BUILD_SHA"
chown "$APP_USER":"$APP_USER" "$APP_DIR/server/dist/BUILD_SHA"
log "BUILD_SHA=$BUILD_SHA"

# ---------------------------------------------------------------- 6. build frontend (ATÔMICO)
# Build numa RELEASE nova e troca o symlink `current` de forma atômica (rename). O nginx
# (root = $APP_DIR/current) nunca serve um dist meio-reescrito — era a causa de "tela
# branca / não abre" durante o deploy. Mantém releases anteriores para ROLLBACK instantâneo.
log "Compilando frontend (release atômica)..."
RELEASES_DIR="$APP_DIR/releases"
REL="$RELEASES_DIR/$BUILD_SHA"
$RUN_AS bash -c "mkdir -p '$RELEASES_DIR' && rm -rf '$REL'"
$RUN_AS bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund && VITE_API_BASE='' VITE_WHATSAPP_NUMBER='${VITE_WHATSAPP_NUMBER:-556781462379}' npm run build -- --outDir '$REL' --emptyOutDir"
# Verificação de integridade: index.html + TODO asset por ele referenciado presente na
# release. Se faltar qualquer arquivo, NÃO ativa (deploy aborta, site atual intacto).
$RUN_AS bash -c '
  REL="'"$REL"'"
  test -f "$REL/index.html" || { echo "index.html ausente"; exit 1; }
  miss=0
  for a in $(grep -oE "/assets/[A-Za-z0-9._-]+\.(js|css)" "$REL/index.html" | sort -u); do
    test -f "$REL$a" || { echo "asset ausente: $a"; miss=1; }
  done
  [ "$miss" = 0 ]
' || die "Build do frontend inconsistente — release NÃO ativada (site atual preservado)."
printf '%s' "$BUILD_SHA" | $RUN_AS tee "$REL/BUILD_SHA_FRONT" >/dev/null
# Ativa a release ATOMICAMENTE (rename do symlink — sem janela de indisponibilidade).
$RUN_AS bash -c "ln -sfn '$REL' '$APP_DIR/current.tmp' && mv -Tf '$APP_DIR/current.tmp' '$APP_DIR/current'"
log "Frontend ativo: release $BUILD_SHA (symlink current → releases/$BUILD_SHA)"
# Retém as últimas 5 releases (rollback); remove as mais antigas.
$RUN_AS bash -c "cd '$RELEASES_DIR' && ls -1dt */ 2>/dev/null | tail -n +6 | xargs -r rm -rf"
# node_modules do frontend não são necessários em runtime (nginx serve a release).
rm -rf "$APP_DIR/node_modules"

# ---------------------------------------------------------------- 7. migrations
log "Aplicando migrations..."
sudo -u "$APP_USER" bash -c "cd '$APP_DIR/server' && set -a && source '$ENV_FILE' && set +a && RUN_MIGRATIONS=true node dist/migrate.js"

# ---------------------------------------------------------------- 8. systemd
log "Instalando serviços systemd..."
install -m 644 "$APP_DIR"/deploy/systemd/*.service /etc/systemd/system/
install -m 644 "$APP_DIR"/deploy/systemd/*.timer   /etc/systemd/system/
chmod +x "$APP_DIR"/deploy/cron.sh "$APP_DIR"/deploy/*.sh "$APP_DIR"/scripts/*.sh 2>/dev/null || true
systemctl daemon-reload
systemctl enable --now csa-infra-api.service
# Worker daemon persistente (WAVE 3): substitui os timers de poll de ingestão por
# LISTEN/NOTIFY + fila Postgres. Baixa latência, sem busy-loop.
systemctl enable --now csa-infra-worker.service
# Timers de ingestão antigos (poll) foram substituídos pelo daemon — desabilita.
systemctl disable --now \
  csa-infra-import-queue-fast.timer \
  csa-infra-import-queue-heavy.timer \
  csa-infra-outbox.timer 2>/dev/null || true
systemctl enable --now \
  csa-infra-transaction-queue.timer \
  csa-infra-reminder-queue.timer \
  csa-infra-cleanup.timer \
  csa-infra-subscription-lifecycle.timer \
  csa-infra-backup.timer \
  csa-infra-whatsapp-watchdog.timer \
  csa-infra-ops-digest.timer \
  csa-infra-ops-alerts.timer \
  csa-infra-google-sync.timer
# CUTOVER ORDENADO E SEGURO (Incidente #2 — classe deploy):
# Node é um processo de vida longa: carrega os módulos em memória no start e NÃO
# recarrega do disco. `enable --now` acima é NO-OP quando o serviço já roda → o
# daemon continuaria com o CÓDIGO ANTIGO após um deploy. Por isso, RESTART EXPLÍCITO
# de TODO processo de vida longa depois de build+migrate. Sem isso, o worker roda
# hardening velho e corrompe o ledger (foi exatamente o Incidente #2).
systemctl restart csa-infra-api.service
systemctl restart csa-infra-worker.service

# ---------------------------------------------------------------- 8b. gate de build
# Prova que TODO processo de vida longa está no build recém-deployado. Se qualquer um
# ficou stale (restart falhou, crashloop com binário velho), DEPLOY=FAIL — não deixa
# passar silenciosamente como no Incidente #2.
log "Verificando consistência de build (API + worker == $BUILD_SHA)..."
sleep 3
gate_fail=0
API_BUILD="$(curl -fsS "http://127.0.0.1:${PORT}/api/internal/build" 2>/dev/null | grep -oE '"build_sha":"[^"]*"' | head -1 | cut -d'"' -f4 || echo "")"
if [ "$API_BUILD" != "$BUILD_SHA" ]; then
  warn "GATE: API roda build '$API_BUILD' != esperado '$BUILD_SHA'"; gate_fail=1
else
  log "GATE: API em $API_BUILD ✓"
fi
# Worker: confirma via log de startup (o daemon loga build_sha ao subir).
sleep 2
WK_BUILD="$(journalctl -u csa-infra-worker.service --since '-30s' -o cat 2>/dev/null | grep -oE '"build_sha":"[^"]*"' | tail -1 | cut -d'"' -f4 || echo "")"
if [ -n "$WK_BUILD" ] && [ "$WK_BUILD" != "$BUILD_SHA" ]; then
  warn "GATE: worker roda build '$WK_BUILD' != esperado '$BUILD_SHA' (DAEMON STALE)"; gate_fail=1
elif [ -z "$WK_BUILD" ]; then
  warn "GATE: não confirmei o build do worker no log (verifique: journalctl -u csa-infra-worker -n 50)"
else
  log "GATE: worker em $WK_BUILD ✓"
fi
if [ "$gate_fail" = "1" ]; then
  die "DEPLOY=FAIL — processo de vida longa em build divergente. Rode: systemctl restart csa-infra-worker csa-infra-api e reveja os logs."
fi
log "GATE de build: API e worker consistentes em $BUILD_SHA ✓"

# ---------------------------------------------------------------- 9. nginx
log "Configurando nginx..."
NGINX_CONF="/etc/nginx/sites-available/csa-infra.conf"
sed -e "s|__SERVER_NAME__|${SERVER_NAME}|g" \
    -e "s|__ROOT__|${APP_DIR}/current|g" \
    -e "s|__PORT__|${PORT}|g" \
    "$APP_DIR/deploy/nginx/csa-infra.conf" > "$NGINX_CONF"
ln -sf "$NGINX_CONF" /etc/nginx/sites-enabled/csa-infra.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

if [ "$TLS" = "letsencrypt" ]; then
  [ -n "$DOMAIN" ] || die "TLS=letsencrypt exige DOMAIN."
  [ -n "${LETSENCRYPT_EMAIL:-}" ] || die "TLS=letsencrypt exige LETSENCRYPT_EMAIL."
  log "Emitindo certificado Let's Encrypt para $DOMAIN..."
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$LETSENCRYPT_EMAIL" --redirect
fi

# ---------------------------------------------------------------- 10. health check
sleep 2
if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null; then
  HEALTH="OK"
else
  HEALTH="FALHOU — veja: journalctl -u csa-infra-api -n 50"
fi

# ---------------------------------------------------------------- resumo
cat <<EOF

────────────────────────────────────────────────────────────
 CSA-Infra+ Money instalado.
────────────────────────────────────────────────────────────
 API local:      http://127.0.0.1:${PORT}/health  → ${HEALTH}
 Web:            http://${DOMAIN:-<IP-do-servidor>}/
 Config/segredos: ${ENV_FILE}
 Código:         ${APP_DIR}
 Logs da API:    journalctl -u csa-infra-api -f

 PRÓXIMOS PASSOS
  1. Criar admin:      sudo ${APP_DIR}/scripts/make-admin.sh voce@email.com
  2. Mercado Pago:     edite ${ENV_FILE} (MERCADOPAGO_ACCESS_TOKEN e
                       MERCADOPAGO_WEBHOOK_SECRET) e rode:
                       sudo systemctl restart csa-infra-api
                       Webhook a cadastrar no painel MP:
                       ${DOMAIN:+https://${DOMAIN}}/api/webhooks/mercadopago
  3. IA (opcional):    AI_ENABLED=true + AI_API_KEY no env, e restart.
  4. WhatsApp:         WHATSAPP_ENABLED=true no env, restart, e escaneie o QR
                       (WhatsApp → Aparelhos conectados → Conectar um aparelho):
                       journalctl -u csa-infra-api -f   (QR em ASCII no terminal)
                       ou pela página /admin         (QR como imagem)
────────────────────────────────────────────────────────────
EOF
