#!/usr/bin/env bash
# ==============================================================================
# TradeAi Pro — Production Backup, Service Health & Auto-Heal Automation
# Hardened with bash-pro defensive patterns (strict mode, traps, dry-run).
#
# Usage:
#   sudo bash deploy/oracle_ops.sh backup [--dry-run]
#   sudo bash deploy/oracle_ops.sh health [--auto-heal] [--dry-run]
#   sudo bash deploy/oracle_ops.sh install-cron [--dry-run]
# ==============================================================================
set -Eeuo pipefail
IFS=$'\n\t'

readonly APP_DIR="/opt/tradeai-pro"
readonly BACKUP_ROOT="/opt/tradeai-backups"
readonly SERVICE_NAME="tradeai-pro"
readonly OPENWA_CONTAINER="openwa-api"
readonly OPENWA_VOLUME="openwa_data"
readonly KEEP_DAYS="${KEEP_DAYS:-14}"

DRY_RUN=false
AUTO_HEAL=false

log() {
  printf '[%s] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

run_cmd() {
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] $*"
  else
    "$@"
  fi
}

cleanup() {
  local rc=$?
  if (( rc != 0 )); then
    log "Script exited with status ${rc}" >&2
  fi
}
trap cleanup EXIT

cmd_backup() {
  local stamp dest
  stamp="$(date -u +'%Y%m%d_%H%M%S')"
  dest="${BACKUP_ROOT}/${stamp}"
  log "Starting TradeAi Pro backup -> ${dest}"
  run_cmd mkdir -p "${dest}"
  run_cmd chmod 700 "${BACKUP_ROOT}" "${dest}"

  # 1. Backup app state, .env, configs, journals, and tokens
  local items=(".env" "settings.json" "accounts.json" "chartink_strategies.json" "data" "journal" "tokens")
  local include=()
  local item
  for item in "${items[@]}"; do
    if [[ -e "${APP_DIR}/${item}" ]]; then
      include+=("${item}")
    fi
  done

  if (( ${#include[@]} > 0 )); then
    if [[ "$DRY_RUN" == "true" ]]; then
      log "[DRY-RUN] tar -C ${APP_DIR} -czf ${dest}/tradeai_state.tar.gz ${include[*]}"
    else
      tar -C "${APP_DIR}" -czf "${dest}/tradeai_state.tar.gz" "${include[@]}"
      chmod 600 "${dest}/tradeai_state.tar.gz"
    fi
  fi

  # 2. Backup OpenWA WhatsApp session volume if Docker & volume exist
  if command -v docker >/dev/null 2>&1 && docker volume inspect "${OPENWA_VOLUME}" >/dev/null 2>&1; then
    if [[ "$DRY_RUN" == "true" ]]; then
      log "[DRY-RUN] docker run --rm -v ${OPENWA_VOLUME}:/data:ro -v ${dest}:/backup alpine tar -czf /backup/openwa_data.tar.gz -C /data ."
    else
      docker run --rm -v "${OPENWA_VOLUME}:/data:ro" -v "${dest}:/backup" alpine \
        tar -czf /backup/openwa_data.tar.gz -C /data .
      chmod 600 "${dest}/openwa_data.tar.gz"
    fi
  fi

  # 3. Prune backups older than KEEP_DAYS
  if [[ -d "${BACKUP_ROOT}" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      log "[DRY-RUN] find ${BACKUP_ROOT} -mindepth 1 -maxdepth 1 -type d -mtime +${KEEP_DAYS} -exec rm -rf {} +"
    else
      find "${BACKUP_ROOT}" -mindepth 1 -maxdepth 1 -type d -mtime "+${KEEP_DAYS}" -exec rm -rf -- {} +
    fi
  fi
  log "Backup complete: ${dest}"
}

cmd_health() {
  local issues=0

  # 1. Systemd service check
  if ! systemctl is-active --quiet "${SERVICE_NAME}"; then
    log "WARN: ${SERVICE_NAME} systemd service is not active"
    issues=$((issues + 1))
    if [[ "$AUTO_HEAL" == "true" ]]; then
      log "Healing: restarting ${SERVICE_NAME}..."
      run_cmd systemctl restart "${SERVICE_NAME}"
    fi
  else
    log "OK: ${SERVICE_NAME} is active"
  fi

  # 2. Nginx check
  if ! systemctl is-active --quiet nginx; then
    log "WARN: nginx is not active"
    issues=$((issues + 1))
    if [[ "$AUTO_HEAL" == "true" ]]; then
      run_cmd systemctl restart nginx
    fi
  else
    log "OK: nginx is active"
  fi

  # 3. OpenWA Docker container check
  if command -v docker >/dev/null 2>&1 && docker ps -a --format '{{.Names}}' | grep -qx "${OPENWA_CONTAINER}"; then
    local running
    running="$(docker inspect -f '{{.State.Running}}' "${OPENWA_CONTAINER}" 2>/dev/null || echo false)"
    if [[ "$running" != "true" ]]; then
      log "WARN: ${OPENWA_CONTAINER} container is stopped"
      issues=$((issues + 1))
      if [[ "$AUTO_HEAL" == "true" ]]; then
        log "Healing: starting ${OPENWA_CONTAINER}..."
        run_cmd docker start "${OPENWA_CONTAINER}"
      fi
    else
      log "OK: ${OPENWA_CONTAINER} container is running"
    fi
  fi

  # 4. Local HTTP probe (with timeout)
  if command -v curl >/dev/null 2>&1; then
    local code
    code="$(timeout 8s curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5050/auth/login || echo 000)"
    log "HTTP probe 127.0.0.1:5050 -> ${code}"
  fi

  return $(( issues > 0 && AUTO_HEAL == false ? 1 : 0 ))
}

cmd_install_cron() {
  local cron_file="/etc/cron.d/tradeai-ops"
  local script_path="${APP_DIR}/deploy/oracle_ops.sh"
  log "Installing cron schedule at ${cron_file}"
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] Write ${cron_file} (nightly backup 20:30 UTC / 02:00 IST + 5m healthcheck)"
    return 0
  fi
  cat > "${cron_file}" <<EOF
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
30 20 * * * root /usr/bin/env bash ${script_path} backup >> /var/log/tradeai-ops.log 2>&1
*/5 * * * * root /usr/bin/env bash ${script_path} health --auto-heal >> /var/log/tradeai-ops.log 2>&1
EOF
  chmod 644 "${cron_file}"
  log "Installed ${cron_file}"
}

usage() {
  cat <<EOF
Usage: $(basename "$0") <backup|health|install-cron> [--auto-heal] [--dry-run]
EOF
}

main() {
  local subcmd="${1:-}"
  [[ -n "$subcmd" ]] || { usage; exit 1; }
  shift || true

  while (( $# > 0 )); do
    case "$1" in
      --dry-run) DRY_RUN=true ;;
      --auto-heal) AUTO_HEAL=true ;;
      -h|--help) usage; exit 0 ;;
      *) die "Unknown option: $1" ;;
    esac
    shift
  done

  case "$subcmd" in
    backup) cmd_backup ;;
    health) cmd_health ;;
    install-cron) cmd_install_cron ;;
    *) usage; die "Unknown command: $subcmd" ;;
  esac
}

main "$@"
