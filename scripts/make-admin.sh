#!/usr/bin/env bash
# Concede o papel 'admin' a um usuário (por e-mail).
# Uso: sudo scripts/make-admin.sh usuario@exemplo.com
set -euo pipefail

email="${1:?uso: make-admin.sh <email>}"
ENV_FILE="${ENV_FILE:-/etc/csa-infra/server.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Arquivo de ambiente não encontrado: $ENV_FILE" >&2
  exit 1
fi

# Extrai DATABASE_URL do env (sem exportar o resto).
DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL não encontrado em $ENV_FILE" >&2
  exit 1
fi

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<SQL
INSERT INTO public.user_roles (user_id, role)
SELECT id, 'admin' FROM public.users WHERE lower(email) = lower('${email}')
ON CONFLICT (user_id, role) DO NOTHING;
SQL

echo "Papel admin concedido a ${email} (se o usuário existir)."
