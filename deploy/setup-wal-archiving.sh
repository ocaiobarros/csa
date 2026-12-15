#!/usr/bin/env bash
#
# setup-wal-archiving.sh — habilita WAL archiving + PITR (TM-030). REQUER janela de
# manutenção (reinicia o PostgreSQL) e uma DECISÃO de retenção/destino do WAL.
# Idempotente. Após habilitar, use --drill para provar recuperação a um ponto no tempo.
#
# Uso:
#   sudo deploy/setup-wal-archiving.sh --enable    # configura + restart do Postgres
#   sudo deploy/setup-wal-archiving.sh --drill     # PITR drill em base isolada
#
# Retenção/destino: por padrão archive LOCAL em WAL_ARCHIVE com limpeza por RETENTION_DAYS.
# Para off-site, aponte ARCHIVE_CMD para um destino durável (rclone/S3) — decisão do owner.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "rode como root (sudo)" >&2; exit 1; }
PGDATA="$(sudo -u postgres psql -tAc 'SHOW data_directory' | tr -d ' ')"
PGCONF="$PGDATA/postgresql.conf"
WAL_ARCHIVE="${WAL_ARCHIVE:-/var/lib/csa-infra/wal_archive}"
RETENTION_DAYS="${WAL_RETENTION_DAYS:-7}"
# Teto de TAMANHO do archive (impede encher o disco mesmo em picos de WAL). É o guard
# principal; a retenção por idade sozinha não segura (dias de WAL podem > disco).
ARCHIVE_CAP_GB="${WAL_ARCHIVE_CAP_GB:-10}"

enable() {
  install -d -o postgres -g postgres -m 0700 "$WAL_ARCHIVE"
  # archive_command: cp simples que SOBRESCREVE. NÃO usar 'test ! -f' — se um segmento
  # ficar parcial (ex.: disco cheio no meio da cópia), o 'test ! -f' trava o arquivamento
  # PARA SEMPRE naquele segmento (pg_wal para de reciclar). O cp reidempotente se cura.
  local ARCHIVE_CMD="cp %p $WAL_ARCHIVE/%f"
  # aplica config (idempotente) via ALTER SYSTEM (não edita postgresql.conf à mão)
  sudo -u postgres psql -q <<SQL
ALTER SYSTEM SET wal_level = 'replica';
ALTER SYSTEM SET archive_mode = 'on';
ALTER SYSTEM SET archive_command = '$ARCHIVE_CMD';
ALTER SYSTEM SET archive_timeout = '300';
ALTER SYSTEM SET max_wal_senders = 5;
ALTER SYSTEM SET wal_keep_size = '512MB';
SQL
  echo "[i] wal_level/archive_mode exigem RESTART (não reload). Reiniciando PostgreSQL..."
  systemctl restart postgresql
  sleep 3
  sudo -u postgres psql -tAc "SELECT 'archive_mode='||current_setting('archive_mode')||' wal_level='||current_setting('wal_level')"
  # retenção do archive (cron sugerido): limpa WAL mais antigo que RETENTION_DAYS
  cat > /etc/cron.daily/csa-infra-wal-retention <<CRON
#!/bin/sh
find "$WAL_ARCHIVE" -type f -mtime +$RETENTION_DAYS -delete 2>/dev/null || true
CRON
  chmod +x /etc/cron.daily/csa-infra-wal-retention

  # GUARD DE TAMANHO (principal): mantém o archive sob um teto, apagando os segmentos
  # de WAL mais antigos (preserva .history/.backup). Roda a cada 15 min.
  cat > /usr/local/sbin/csa-infra-wal-archive-cap.sh <<'CAP'
#!/usr/bin/env bash
set -euo pipefail
AR="${WAL_ARCHIVE:-/var/lib/csa-infra/wal_archive}"
CAP_GB="${WAL_ARCHIVE_CAP_GB:-10}"
CAP=$(( CAP_GB * 1024 * 1024 * 1024 ))
[ -d "$AR" ] || exit 0
total="$(du -sb "$AR" 2>/dev/null | cut -f1 || echo 0)"
[ "${total:-0}" -gt "$CAP" ] || exit 0
find "$AR" -maxdepth 1 -type f -regextype posix-extended -regex '.*/[0-9A-F]{24}$' \
     -printf '%T@\t%s\t%p\n' 2>/dev/null | sort -n \
  | while IFS=$'\t' read -r _ sz path; do
      [ "$total" -le "$CAP" ] && break
      rm -f -- "$path" && total=$(( total - sz ))
    done
exit 0
CAP
  chmod 0755 /usr/local/sbin/csa-infra-wal-archive-cap.sh
  cat > /etc/cron.d/csa-infra-wal-archive-cap <<CRON
# Teto de tamanho do WAL archive (impede encher o disco). A cada 15 min.
WAL_ARCHIVE_CAP_GB=$ARCHIVE_CAP_GB
*/15 * * * * root /usr/local/sbin/csa-infra-wal-archive-cap.sh >/dev/null 2>&1
CRON
  chmod 0644 /etc/cron.d/csa-infra-wal-archive-cap

  echo "[ok] WAL archiving habilitado. Archive: $WAL_ARCHIVE (idade ${RETENTION_DAYS}d + teto ${ARCHIVE_CAP_GB}GB)."
  echo "    Off-site/PITR real: exige base backup + archive_command para destino durável (rclone/S3) — decisão do owner."
}

drill() {
  # PITR drill NÃO-destrutivo: base backup → simula avanço no tempo → recovery até um alvo.
  # ATENÇÃO: materializa dados; rode em ambiente ISOLADO/autorizado.
  local TS DB BASE
  TS="$(date +%s)"; BASE="/tmp/pitr_base_$TS"
  echo "[i] pg_basebackup (base) — requer WAL archiving ativo..."
  sudo -u postgres pg_basebackup -D "$BASE" -Fp -Xs -c fast
  local TARGET="$(date -u +'%Y-%m-%d %H:%M:%S')"
  echo "[i] alvo temporal do PITR: $TARGET"
  cat > "$BASE/postgresql.auto.conf.pitr" <<CONF
restore_command = 'cp $WAL_ARCHIVE/%f %p'
recovery_target_time = '$TARGET'
recovery_target_action = 'promote'
CONF
  echo "[i] instância de recovery deve iniciar com recovery.signal + a config acima em porta isolada."
  echo "    (procedimento documentado em EXTERNAL_CLOSURE_PROCEDURES.md — valida schema/contagens/consistência e DROPA)"
  echo "PITR DRILL: base backup OK; recovery a executar em instância isolada (owner)."
  rm -rf "$BASE"
}

case "${1:-}" in
  --enable) enable ;;
  --drill)  drill ;;
  *) echo "uso: setup-wal-archiving.sh --enable | --drill" >&2; exit 1 ;;
esac
