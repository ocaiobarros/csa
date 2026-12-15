#!/usr/bin/env bash
#
# Restauração do CSA-Infra+ Money a partir de um backup gerado por deploy/backup.sh.
# NÃO roda automático — é um utilitário manual e destrutivo (sobrescreve dados).
#
# Uso:
#   sudo deploy/restore.sh /var/backups/csa-infra/csa-infra-backup-YYYYMMDD-HHMM.tar.gz
#
# O que ele faz, com confirmação:
#   - restaura o banco (drop + recreate do schema public a partir do dump)
#   - restaura documentos e a sessão do WhatsApp
#   - mostra onde estão o server.env e o code.bundle (não sobrescreve sozinho)
set -euo pipefail

ARCHIVE="${1:?uso: restore.sh <arquivo-de-backup.tar.gz>}"
[ -f "$ARCHIVE" ] || { echo "arquivo não encontrado: $ARCHIVE" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "rode como root (sudo)" >&2; exit 1; }

ENV_FILE="/etc/csa-infra/server.env"
# Lê variáveis do env SEM dar source (valores podem ter espaços/! ).
getenv() {
  local k="$1" v="${!1:-}"
  [ -z "$v" ] && [ -f "$ENV_FILE" ] && v="$(grep -E "^$k=" "$ENV_FILE" | head -1 | cut -d= -f2-)"
  printf '%s' "$v"
}
DATABASE_URL="$(getenv DATABASE_URL)"
DOCS_DIR="$(getenv DOCUMENTS_DIR)"; DOCS_DIR="${DOCS_DIR:-/var/lib/csa-infra/documents}"
WA_DIR="$(getenv WHATSAPP_AUTH_DIR)"; WA_DIR="${WA_DIR:-/var/lib/csa-infra/whatsapp}"

work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
tar -C "$work" -xzf "$ARCHIVE"

echo "Conteúdo do backup:"; ls -la "$work"
read -rp "Restaurar o BANCO agora (sobrescreve os dados atuais)? [s/N] " ok
if [ "${ok:-}" = "s" ]; then
  [ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL ausente" >&2; exit 1; }
  systemctl stop csa-infra-api 2>/dev/null || true
  psql "$DATABASE_URL" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
  gunzip -c "$work/db.sql.gz" | psql "$DATABASE_URL"
  systemctl start csa-infra-api 2>/dev/null || true
  echo "banco restaurado."
fi

if [ -f "$work/documents.tar.gz" ]; then
  read -rp "Restaurar DOCUMENTOS em $DOCS_DIR? [s/N] " ok
  [ "${ok:-}" = "s" ] && { rm -rf "$DOCS_DIR"; tar -C "$(dirname "$DOCS_DIR")" -xzf "$work/documents.tar.gz"; echo "documentos restaurados."; }
fi

if [ -f "$work/whatsapp-auth.tar.gz" ]; then
  read -rp "Restaurar a SESSÃO do WhatsApp em $WA_DIR? [s/N] " ok
  [ "${ok:-}" = "s" ] && { rm -rf "$WA_DIR"; tar -C "$(dirname "$WA_DIR")" -xzf "$work/whatsapp-auth.tar.gz"; echo "sessão restaurada (reinicie a API)."; }
fi

echo
echo "Manual (não sobrescrevo sozinho):"
echo "  • env de segredos: $work/server.env  → compare com $ENV_FILE"
echo "  • código completo:  $work/code.bundle → git clone $work/code.bundle csa-infra-financeiro"
echo "Copie o que precisar ANTES de sair (a pasta temporária some ao fim)."
read -rp "Enter para encerrar..." _
