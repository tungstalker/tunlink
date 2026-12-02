#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
chmod +x "$APP_DIR/start-tunlink.sh" "$APP_DIR/update-tunlink.sh"

echo "=== Cai dat TunLink v2.3 cho Ubuntu/Linux ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[!] Chua tim thay Node.js. Hay cai Node.js 20+ truoc:"
  echo "    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -"
  echo "    sudo apt-get install -y nodejs"
  exit 1
fi
echo "[OK] Node.js: $(node -v)"

# Cai cong cu nhe cho Remote Desktop & Clipboard (scrot, xdotool, xclip)
if command -v apt-get >/dev/null 2>&1; then
  echo "[*] Dang kiem tra cong cu Remote Man hinh & Clipboard (scrot, xdotool, xclip)..."
  sudo apt-get update -qq && sudo apt-get install -y -qq scrot xdotool xclip >/dev/null 2>&1 || true
fi

# Mo tuong lua UFW neu dang bat
if command -v ufw >/dev/null 2>&1; then
  if sudo ufw status | grep -qi "Status: active"; then
    echo "[*] Dang mo cong LAN (48788/TCP va 48787/UDP) tren UFW..."
    sudo ufw allow 48788/tcp comment "TunLink HTTP"
    sudo ufw allow 48787/udp comment "TunLink LAN Discovery"
  else
    echo "[OK] UFW khong bat, khong can mo cong."
  fi
fi

# Cai systemd user service de tu dong chay khi dang nhap Ubuntu
SERVICE_DIR="$HOME/.config/systemd/user"
mkdir -p "$SERVICE_DIR"
NODE_BIN="$(command -v node)"

cat > "$SERVICE_DIR/tunlink.service" <<EOF
[Unit]
Description=TunLink v2.0 Secure LAN Bridge
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN $APP_DIR/src/launcher.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now tunlink.service

echo ""
echo "=== HOAN TAT! ==="
echo "TunLink dang chay ngam tai: http://localhost:48788"
echo "Xem mat khau ket noi / log:  journalctl --user -u tunlink -f"
echo "Cap nhat ban moi tu GitHub:  $APP_DIR/update-tunlink.sh"
