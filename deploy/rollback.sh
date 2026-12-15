#!/usr/bin/env bash
# Rollback ATÔMICO do frontend para uma release anterior — troca o symlink `current`
# (rename, sem rebuild, sem downtime). Uso:
#   sudo deploy/rollback.sh            # volta para a release imediatamente anterior
#   sudo deploy/rollback.sh <sha>      # volta para uma release específica
#   sudo deploy/rollback.sh --list     # lista releases disponíveis
set -euo pipefail
APP_DIR="/opt/csa-infra"
REL_DIR="$APP_DIR/releases"
APP_USER="csa-infra"

[ -d "$REL_DIR" ] || { echo "Nenhuma pasta de releases ($REL_DIR). Faça um deploy primeiro."; exit 1; }
cur="$(basename "$(readlink -f "$APP_DIR/current" 2>/dev/null || echo "")")"

if [ "${1:-}" = "--list" ]; then
  echo "Releases (mais recente primeiro) — atual: ${cur:-nenhuma}"
  (cd "$REL_DIR" && ls -1dt */ 2>/dev/null | sed 's#/##' | while read -r r; do
    mark=" "; [ "$r" = "$cur" ] && mark="*"; echo " $mark $r"; done)
  exit 0
fi

target="${1:-}"
if [ -z "$target" ]; then
  # release anterior à atual (por mtime), excluindo a atual
  target="$(cd "$REL_DIR" && ls -1dt */ 2>/dev/null | sed 's#/##' | grep -v "^${cur}\$" | head -1 || true)"
fi
[ -n "$target" ] && [ -d "$REL_DIR/$target" ] || { echo "Release '$target' inexistente. Veja: sudo deploy/rollback.sh --list"; exit 1; }
test -f "$REL_DIR/$target/index.html" || { echo "Release '$target' sem index.html — abortando."; exit 1; }

sudo -u "$APP_USER" bash -c "ln -sfn '$REL_DIR/$target' '$APP_DIR/current.tmp' && mv -Tf '$APP_DIR/current.tmp' '$APP_DIR/current'"
echo "Rollback aplicado: current → $target  (antes era: ${cur:-nenhuma})"
echo "nginx serve a nova release imediatamente (root é o symlink; nenhum reload necessário)."
