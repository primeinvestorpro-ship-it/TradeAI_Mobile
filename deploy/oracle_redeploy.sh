#!/usr/bin/env bash
# ==============================================================================
# TradeAi Pro — Oracle Cloud redeploy (fast path)
# Pulls the latest main branch, refreshes Python deps and restarts the service.
# Safe to run repeatedly; it does not touch Nginx, iptables or .env.
#
# Usage on the Oracle VM:
#   cd /opt/tradeai-pro && sudo bash deploy/oracle_redeploy.sh
# ==============================================================================
set -euo pipefail

APP_DIR="/opt/tradeai-pro"
SERVICE_NAME="tradeai-pro"

cd "${APP_DIR}"

echo "[1/4] Fetching latest main..."
git fetch origin main
git reset --hard origin/main

echo "[2/4] Refreshing Python dependencies..."
if [ -x "${APP_DIR}/venv/bin/pip" ]; then
  "${APP_DIR}/venv/bin/pip" install --upgrade pip >/dev/null
  "${APP_DIR}/venv/bin/pip" install -r "${APP_DIR}/requirements.txt"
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
