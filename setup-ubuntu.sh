#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
FULL_CONTROL="${TUNLINK_FULL_CONTROL:-0}"
for arg in "$@"; do
  case "$arg" in
    --full-control) FULL_CONTROL=1 ;;
  esac
done
chmod +x "$APP_DIR/start-tunlink.sh" "$APP_DIR/update-tunlink.sh" "$APP_DIR/desktop/linux/tunlink-desktop" "$APP_DIR/desktop/linux/tunlink-desktop-gtk.py" "$APP_DIR/desktop/linux/install-ubuntu-app.sh" 2>/dev/null || true

echo "=== Cai dat TunLink Desktop App & Service cho Ubuntu/Linux ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[!] Chua tim thay Node.js. Hay cai Node.js 20+ truoc:"
  echo "    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -"
  echo "    sudo apt-get install -y nodejs"
  exit 1
fi
echo "[OK] Node.js: $(node -v)"

# Cai cong cu nhe cho Remote Desktop, Clipboard, Wayland Bridge & Native Desktop App (GTK + WebKit2GTK)
if command -v apt-get >/dev/null 2>&1; then
  echo "[*] Dang kiem tra cong cu Remote Man hinh, FreeRDP, WinPR & WebKit2GTK cho App Desktop..."
  sudo apt-get update -qq && sudo apt-get install -y -qq scrot xdotool xclip xvfb gnome-remote-desktop python3-gi gir1.2-webkit2-4.1 gir1.2-ayatanaappindicator3-0.1 >/dev/null 2>&1 || true
  sudo apt-get install -y -qq freerdp3-x11 >/dev/null 2>&1 || sudo apt-get install -y -qq freerdp2-x11 >/dev/null 2>&1 || true
  sudo apt-get install -y -qq winpr3-utils >/dev/null 2>&1 || sudo apt-get install -y -qq libwinpr3-tools >/dev/null 2>&1 || sudo apt-get install -y -qq winpr-utils >/dev/null 2>&1 || true
fi

# Mo tuong lua UFW neu dang bat
if command -v ufw >/dev/null 2>&1; then
  if sudo ufw status | grep -qi "Status: active"; then
    echo "[*] Dang mo cong LAN (48788/TCP va 48787/UDP) tren UFW..."
    sudo ufw allow 48788/tcp comment "TunLink HTTP"
    sudo ufw allow 48787/udp comment "TunLink LAN Discovery"
    sudo ufw allow 3389/tcp comment "TunLink RDP" >/dev/null 2>&1 || true
  else
    echo "[OK] UFW khong bat, khong can mo cong."
  fi
fi

# Cau hinh san GNOME Remote Desktop (RDP) neu may co grdctl
if command -v grdctl >/dev/null 2>&1; then
  grdctl rdp disable-view-only >/dev/null 2>&1 || true
  grdctl rdp enable >/dev/null 2>&1 || true
  systemctl --user enable --now gnome-remote-desktop.service >/dev/null 2>&1 || true
fi

# Cai systemd user service de tu dong chay khi dang nhap Ubuntu
SERVICE_DIR="$HOME/.config/systemd/user"
mkdir -p "$SERVICE_DIR"
NODE_BIN="$(command -v node)"

cat > "$SERVICE_DIR/tunlink.service" <<EOF
[Unit]
Description=TunLink v2.0 Secure LAN Bridge
After=network-online.target
StartLimitIntervalSec=0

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
loginctl enable-linger "$(id -un)" >/dev/null 2>&1 || true

# Optional 1-time elevated sudoers provisioning (validated via visudo -cf, mode 0440)
SUDOERS_USER="$(id -un)"
SUDOERS_TARGET="/etc/sudoers.d/tunlink-swarm"
if [[ "$FULL_CONTROL" == "1" ]]; then
  echo "[*] Dang kich hoat quyen sudo NOPASSWD 1 lan (visudo -cf) cho user '$SUDOERS_USER'..."
  TMP_SUDOERS="$(mktemp)"
  printf '%s ALL=(ALL) NOPASSWD: ALL\n' "$SUDOERS_USER" > "$TMP_SUDOERS"
  if sudo visudo -cf "$TMP_SUDOERS"; then
    sudo install -m 0440 "$TMP_SUDOERS" "$SUDOERS_TARGET"
    echo "[OK] Da cai $SUDOERS_TARGET (chmod 0440)."
  else
    echo "[!] File sudoers khong hop le, da huy cai dat."
  fi
  rm -f "$TMP_SUDOERS"
elif [[ ! -f "$SUDOERS_TARGET" ]]; then
  echo "[INFO] De bat Full Swarm RMM Control (khong can nhap mat khau sudo lai), chay 1 lan:"
  echo "  TMP=\$(mktemp) && printf '%s ALL=(ALL) NOPASSWD: ALL\\n' '$SUDOERS_USER' > \"\$TMP\" && sudo visudo -cf \"\$TMP\" && sudo install -m 0440 \"\$TMP\" $SUDOERS_TARGET && rm -f \"\$TMP\""
fi

# Cai ung dung Desktop Ubuntu (icon launcher, menu Applications & ~/.local/bin/tunlink-desktop)
if [ -f "$APP_DIR/desktop/linux/install-ubuntu-app.sh" ]; then
  bash "$APP_DIR/desktop/linux/install-ubuntu-app.sh"
fi

echo ""
echo "=== HOAN TAT! ==="
echo "App Desktop Ubuntu : tunlink-desktop (hoac tim 'TunLink' trong Menu Ung dung)"
echo "TunLink Core Service: http://localhost:48788"
echo "Xem mat khau ket noi / log:  journalctl --user -u tunlink -f"
echo "Cap nhat ban moi tu GitHub:  $APP_DIR/update-tunlink.sh"
