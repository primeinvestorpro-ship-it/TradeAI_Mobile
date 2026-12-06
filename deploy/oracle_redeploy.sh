#!/usr/bin/env bash
# ==============================================================================
# TradeAi Pro — Oracle Cloud redeploy (fast path)
# Pulls the latest main branch, refreshes Python deps and restarts the service.
# Safe to run repeatedly; it does not touch Nginx, iptables or .env.
#
# Usage on the Oracle VM:
#   cd /opt/tradeai-pro && git pull origin main && sudo bash deploy/oracle_redeploy.sh
# ==============================================================================
set -euo pipefail

APP_DIR="/opt/tradeai-pro"
SERVICE_NAME="tradeai-pro"

if [ ! -d "${APP_DIR}/.git" ]; then
  echo "ERROR: ${APP_DIR} is not a git checkout. Run deploy/oracle_hyderabad_setup.sh first." >&2
  exit 1
fi

# The checkout is owned by the login user (ubuntu/opc). When this script runs
# under sudo, keep git and pip running as that owner so permissions stay sane.
REPO_OWNER="$(stat -c '%U' "${APP_DIR}")"

as_owner() {
  if [ "$(id -un)" = "${REPO_OWNER}" ]; then
    "$@"
  else
    runuser -u "${REPO_OWNER}" -- "$@"
  fi
}

cd "${APP_DIR}"

echo "[1/4] Fetching latest main..."
as_owner git -c safe.directory="${APP_DIR}" fetch origin main

# Fast-forward only: the VM may hold EOD journal commits written on the server.
# Never reset --hard, or those commits would be lost.
if ! as_owner git -c safe.directory="${APP_DIR}" merge --ff-only origin/main; then
  echo "ERROR: local branch has diverged from origin/main." >&2
  echo "Resolve manually (e.g. git pull --rebase) before redeploying." >&2
  exit 1
fi

echo "[2/4] Refreshing Python dependencies..."
if [ -x "${APP_DIR}/venv/bin/pip" ]; then
  as_owner "${APP_DIR}/venv/bin/pip" install --upgrade pip >/dev/null
  as_owner "${APP_DIR}/venv/bin/pip" install -r "${APP_DIR}/requirements.txt"
else
  echo "WARNING: ${APP_DIR}/venv not found — run deploy/oracle_hyderabad_setup.sh first." >&2
fi

echo "[3/4] Restarting ${SERVICE_NAME}..."
sudo systemctl restart "${SERVICE_NAME}"
sleep 2

echo "[4/4] Service status:"
sudo systemctl --no-pager --lines=8 status "${SERVICE_NAME}" || true

echo ""
echo "Redeploy complete. If the service is not active, check:"
echo "  sudo journalctl -u ${SERVICE_NAME} -n 80 --no-pager"
