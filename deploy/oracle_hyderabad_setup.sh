#!/usr/bin/env bash
# ==============================================================================
# TradeAi Pro — Oracle Cloud Always Free (ap-hyderabad-1) Ubuntu 22.04/24.04 Setup
# Installs Python venv, TradeAI_Mobile, systemd 24/7 service, Nginx proxy,
# and opens host iptables/ufw for HTTP (80) & HTTPS (443).
# ==============================================================================
set -euo pipefail

APP_DIR="/opt/tradeai-pro"
REPO_URL="https://github.com/primeinvestorpro-ship-it/TradeAI_Mobile.git"
SERVICE_NAME="tradeai-pro"
APP_PORT="5050"

echo "[1/6] Updating system packages..."
sudo apt-get update -y
sudo apt-get install -y git python3 python3-venv python3-pip nginx curl

echo "[2/6] Opening ports 80 and 443 in Oracle Ubuntu firewall (iptables)..."
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT || true
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT || true
if command -v netfilter-persistent >/dev/null 2>&1; then
  sudo netfilter-persistent save || true
fi

echo "[3/6] Cloning or updating TradeAI_Mobile into ${APP_DIR}..."
if [ -d "${APP_DIR}/.git" ]; then
  cd "${APP_DIR}"
  git pull origin main
else
  sudo mkdir -p "${APP_DIR}"
  sudo chown -R "$USER:$USER" "${APP_DIR}"
  git clone "${REPO_URL}" "${APP_DIR}"
  cd "${APP_DIR}"
fi

echo "[4/6] Setting up Python virtualenv and installing requirements..."
python3 -m venv "${APP_DIR}/venv"
"${APP_DIR}/venv/bin/pip" install --upgrade pip
"${APP_DIR}/venv/bin/pip" install -r "${APP_DIR}/requirements.txt"

mkdir -p "${APP_DIR}/tokens" "${APP_DIR}/data" "${APP_DIR}/journal" "${APP_DIR}/reports"

if [ ! -f "${APP_DIR}/.env" ]; then
  cat > "${APP_DIR}/.env" <<'EOF'
HOST=127.0.0.1
PORT=5050
DRY_RUN=false
# Optional: set primary Kite keys here or configure via UI
# KITE_API_KEY=your_api_key
# KITE_API_SECRET=your_api_secret
# GEMINI_API_KEY=your_gemini_key
EOF
  echo "Created ${APP_DIR}/.env"
fi

echo "[5/6] Creating systemd service (${SERVICE_NAME})..."
sudo tee "/etc/systemd/system/${SERVICE_NAME}.service" > /dev/null <<EOF
[Unit]
Description=TradeAi Pro NSE Options & Risk Terminal
After=network.target

[Service]
Type=simple
User=${USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${APP_DIR}/.env
ExecStart=${APP_DIR}/venv/bin/python ${APP_DIR}/app.py
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}"
sudo systemctl restart "${SERVICE_NAME}"

echo "[6/6] Configuring Nginx reverse proxy (port 80 -> 127.0.0.1:${APP_PORT}, WebSocket enabled)..."
sudo tee /etc/nginx/sites-available/tradeai-pro > /dev/null <<'EOF'
server {
    listen 80 default_server;
    server_name _;

    location / {
        proxy_pass http://127.0.0.1:5050;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
EOF

sudo ln -sf /etc/nginx/sites-available/tradeai-pro /etc/nginx/sites-enabled/tradeai-pro
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl restart nginx

PUBLIC_IP=$(curl -s --max-time 3 https://api.ipify.org || echo "<YOUR-ORACLE-STATIC-IP>")
echo ""
echo "================================================================="
echo " TradeAi Pro is LIVE on Oracle Cloud (Hyderabad ap-hyderabad-1)!"
echo " URL: http://${PUBLIC_IP}/"
echo " Static IP to whitelist in Kite (developers.kite.trade): ${PUBLIC_IP}"
echo " Service logs: sudo journalctl -u ${SERVICE_NAME} -f"
echo "================================================================="
