#!/usr/bin/env bash
#
# Backup do CSA-Infra+ Money — banco + documentos + código (git bundle) + env +
# sessão do WhatsApp, num único .tar.gz com retenção local e cópia opcional para
# o Google Drive (via rclone). Acionado 1x/dia pelo systemd timer.
#
# Restauração: veja deploy/restore.sh (ou o cabeçalho dele).
#
# Config (via EnvironmentFile /etc/csa-infra/server.env ou variáveis):
#   DATABASE_URL             (obrigatória; já vem do env do serviço)
#   BACKUP_DIR               destino local (default /var/backups/csa-infra)
#   BACKUP_RETENTION_DAYS    dias mantidos local e no Drive (default 14)
#   BACKUP_RCLONE_REMOTE     remoto:pasta do rclone (default gdrive:csa-infra-backups)
#   RCLONE_CONFIG            arquivo de config do rclone (default /etc/csa-infra/rclone.conf)
#   REPO_DIR                 repositório git p/ o bundle (default /root/csa)
set -euo pipefail

ENV_FILE="/etc/csa-infra/server.env"
# Lê uma variável do ambiente (injetado pelo systemd via EnvironmentFile) ou,
# como fallback p/ execução manual, do arquivo — SEM dar source (valores podem
# ter espaços/! e quebrariam o shell).
getenv() {
  local k="$1" v="${!1:-}"
  [ -z "$v" ] && [ -f "$ENV_FILE" ] && v="$(grep -E "^$k=" "$ENV_FILE" | head -1 | cut -d= -f2-)"
  printf '%s' "$v"
}

DATABASE_URL="$(getenv DATABASE_URL)"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/csa-infra}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
RCLONE_REMOTE="${BACKUP_RCLONE_REMOTE:-gdrive:csa-infra-backups}"
RCLONE_CONFIG="${RCLONE_CONFIG:-/etc/csa-infra/rclone.conf}"
export RCLONE_CONFIG
REPO_DIR="${REPO_DIR:-/root/csa}"
# TM-007: chave de criptografia do backup off-site (separada do artefato).
# Fica SÓ no env do serviço, nunca dentro do .tar.gz. Sem ela, o off-site é pulado
# (não subimos segredos/dados de clientes em claro para o Drive).
BACKUP_ENCRYPTION_KEY="$(getenv BACKUP_ENCRYPTION_KEY)"
DOCS_DIR="$(getenv DOCUMENTS_DIR)"; DOCS_DIR="${DOCS_DIR:-/var/lib/csa-infra/documents}"
WA_DIR="$(getenv WHATSAPP_AUTH_DIR)"; WA_DIR="${WA_DIR:-/var/lib/csa-infra/whatsapp}"

[ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL ausente — abortando" >&2; exit 1; }

ts="$(date -u +%Y%m%d-%H%M)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# 1) Banco (dump completo comprimido)
pg_dump "$DATABASE_URL" | gzip > "$work/db.sql.gz"

# 2) Documentos dos usuários
[ -d "$DOCS_DIR" ] && tar -C "$(dirname "$DOCS_DIR")" -czf "$work/documents.tar.gz" "$(basename "$DOCS_DIR")" || true

# 3) Código com TODO o histórico (recuperável sem GitHub)
[ -d "$REPO_DIR/.git" ] && git -C "$REPO_DIR" bundle create "$work/code.bundle" --all >/dev/null 2>&1 || echo "aviso: repo git não encontrado em $REPO_DIR — código fora do backup" >&2

# 4) Sessão do WhatsApp (evita re-parear após restauração)
[ -d "$WA_DIR" ] && tar -C "$(dirname "$WA_DIR")" -czf "$work/whatsapp-auth.tar.gz" "$(basename "$WA_DIR")" || true

# 5) Env (SEGREDOS: tokens MP, JWT, senha do banco) — permite restauração turnkey.
[ -f "$ENV_FILE" ] && cp "$ENV_FILE" "$work/server.env" || true

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
archive="$BACKUP_DIR/csa-infra-backup-$ts.tar.gz"
tar -C "$work" -czf "$archive" .
chmod 600 "$archive"

# Retenção local
find "$BACKUP_DIR" -maxdepth 1 -name 'csa-infra-backup-*.tar.gz' -mtime +"$RETENTION_DAYS" -delete 2>/dev/null || true

# Cópia off-site (Google Drive), só se o REMOTO existir no rclone. Checa o remoto
# (não a pasta): o `rclone copy` cria a pasta destino sozinho se faltar.
remote_name="${RCLONE_REMOTE%%:*}"
if command -v rclone >/dev/null 2>&1 && [ -f "$RCLONE_CONFIG" ] && rclone listremotes 2>/dev/null | grep -qx "${remote_name}:"; then
  # TM-007: NUNCA enviar o backup em claro. Criptografa com GPG simétrico (AES-256)
  # usando BACKUP_ENCRYPTION_KEY antes do upload; sobe só o .gpg.
  if [ -z "$BACKUP_ENCRYPTION_KEY" ]; then
    echo "→ BACKUP_ENCRYPTION_KEY ausente — off-site PULADO (não subir dados/segredos em claro). Backup local mantido." >&2
  elif ! command -v gpg >/dev/null 2>&1; then
    echo "→ gpg não instalado — off-site PULADO (sem criptografia). Instale 'gnupg'. Backup local mantido." >&2
  else
    enc="$archive.gpg"
    if gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase "$BACKUP_ENCRYPTION_KEY" -o "$enc" "$archive"; then
      chmod 600 "$enc"
      if rclone copy "$enc" "$RCLONE_REMOTE" 2>/dev/null; then
        echo "→ enviado CRIPTOGRAFADO ao Google Drive ($RCLONE_REMOTE)"
        rclone delete --min-age "${RETENTION_DAYS}d" "$RCLONE_REMOTE" >/dev/null 2>&1 || true
      else
        echo "→ FALHA ao enviar ao Google Drive — backup local mantido" >&2
      fi
      rm -f "$enc"
    else
      echo "→ FALHA ao criptografar — off-site PULADO. Backup local mantido." >&2
    fi
  fi
else
  echo "→ Google Drive não configurado (rclone) — backup mantido só local"
fi

echo "backup ok: $archive ($(du -h "$archive" | cut -f1))"
