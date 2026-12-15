#!/usr/bin/env bash
# Remove o CSA-Infra+ Money instalado pelo install.sh.
# Por padrão PRESERVA o banco e os segredos. Use --purge para apagar tudo.
#
# Uso:
#   sudo ./uninstall.sh            # remove serviços e código, mantém dados
#   sudo ./uninstall.sh --purge    # remove TUDO (banco, segredos, sessão WhatsApp)
set -euo pipefail

PURGE=0
[ "${1:-}" = "--purge" ] && PURGE=1
[ "$(id -u)" -eq 0 ] || { echo "Rode como root." >&2; exit 1; }

echo "==> Parando e desabilitando serviços..."
for unit in csa-infra-api.service \
            csa-infra-transaction-queue.timer csa-infra-reminder-queue.timer \
            csa-infra-daily-summary.timer csa-infra-cleanup.timer; do
  systemctl disable --now "$unit" 2>/dev/null || true
done
rm -f /etc/systemd/system/csa-infra-*.service /etc/systemd/system/csa-infra-*.timer
systemctl daemon-reload || true

echo "==> Removendo nginx site..."
rm -f /etc/nginx/sites-enabled/csa-infra.conf /etc/nginx/sites-available/csa-infra.conf
systemctl reload nginx 2>/dev/null || true

echo "==> Removendo código..."
rm -rf /opt/csa-infra

if [ "$PURGE" = "1" ]; then
  echo "==> PURGE: apagando banco, segredos e sessão WhatsApp..."
  sudo -u postgres psql -qc "DROP DATABASE IF EXISTS csa_infra;" 2>/dev/null || true
  sudo -u postgres psql -qc "DROP ROLE IF EXISTS csa_infra;" 2>/dev/null || true
  rm -rf /etc/csa-infra /var/lib/csa-infra
  userdel csa-infra 2>/dev/null || true
  echo "==> Removido por completo."
else
  echo "==> Concluído. Banco e segredos preservados em /etc/csa-infra e no PostgreSQL."
  echo "    Para apagar tudo: sudo ./uninstall.sh --purge"
fi
