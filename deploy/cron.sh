#!/usr/bin/env bash
# Helper acionado pelos systemd timers: chama um endpoint interno do worker
# com o CRON_SECRET (lido do EnvironmentFile pelo systemd).
#
# Uso: cron.sh <endpoint>   (ex.: process-transaction-queue)
set -euo pipefail

endpoint="${1:?uso: cron.sh <endpoint>}"
port="${PORT:-8080}"

if [ -z "${CRON_SECRET:-}" ]; then
  echo "CRON_SECRET ausente no ambiente" >&2
  exit 1
fi

curl -fsS -m 55 -X POST \
  "http://127.0.0.1:${port}/api/internal/${endpoint}" \
  -H "x-cron-secret: ${CRON_SECRET}"
echo
