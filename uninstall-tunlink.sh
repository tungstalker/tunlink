#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "============================================================"
echo "  TunLink v5.10.0 - Ubuntu/Linux Uninstaller"
echo "============================================================"
echo "  Directory: $APP_DIR"
echo ""
read -r -p "Are you sure you want to uninstall TunLink? [y/N]: " CONFIRM
if [[ ! "${CONFIRM:-}" =~ ^[Yy]$ ]]; then
  echo "[CANCELLED] Uninstall aborted."
  exit 0
fi

echo ""
echo "[1/4] Stopping and disabling systemd user service & running processes..."
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user stop tunlink.service >/dev/null 2>&1 || true
  systemctl --user disable tunlink.service >/dev/null 2>&1 || true
fi

# Stop any remaining TunLink Node.js processes safely
if command -v pkill >/dev/null 2>&1; then
  pkill -f "$APP_DIR/src/launcher.mjs" >/dev/null 2>&1 || true
  pkill -f "$APP_DIR/src/server.mjs" >/dev/null 2>&1 || true
fi

echo "[2/4] Removing systemd unit and desktop autostart entries..."
UNIT_FILE="$HOME/.config/systemd/user/tunlink.service"
if [[ -f "$UNIT_FILE" ]]; then
  rm -f "$UNIT_FILE"
  echo "  [OK] Removed $UNIT_FILE"
else
  echo "  [OK] $UNIT_FILE not present."
fi

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi

AUTOSTART_FILE="$HOME/.config/autostart/tunlink.desktop"
if [[ -f "$AUTOSTART_FILE" ]]; then
  rm -f "$AUTOSTART_FILE"
  echo "  [OK] Removed $AUTOSTART_FILE"
else
  echo "  [OK] $AUTOSTART_FILE not present."
fi

rm -f "$HOME/.config/autostart/tunlink-desktop.desktop" \
      "$HOME/.local/share/applications/tunlink.desktop" \
      "$HOME/.local/bin/tunlink-desktop" \
      "$HOME/Desktop/TunLink.desktop" \
      "${XDG_CONFIG_HOME:-$HOME/.config}/tunlink/instance.json"
rm -f "$HOME/.local/share/icons/hicolor/"*"/apps/tunlink."* 2>/dev/null || true
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

echo ""
echo "[3/4] Optional: Firewall (UFW) cleanup..."
if command -v ufw >/dev/null 2>&1; then
  UFW_ACTIVE=0
  if sudo -n ufw status 2>/dev/null | grep -qi "Status: active"; then
    UFW_ACTIVE=1
  fi
  if [[ "$UFW_ACTIVE" -eq 1 ]]; then
    read -r -p "UFW is active. Remove TunLink rules (48788/tcp & 48787/udp)? [y/N]: " REM_UFW
  else
    read -r -p "Remove UFW firewall rules (48788/tcp & 48787/udp) if active (requires sudo)? [y/N]: " REM_UFW
  fi
  if [[ "${REM_UFW:-}" =~ ^[Yy]$ ]]; then
    if sudo ufw status 2>/dev/null | grep -qi "Status: active"; then
      sudo ufw delete allow 48788/tcp >/dev/null 2>&1 || true
      sudo ufw delete allow 48787/udp >/dev/null 2>&1 || true
      echo "  [OK] Removed UFW rules for 48788/tcp and 48787/udp."
    else
      echo "  [OK] UFW is not active; nothing to remove."
    fi
  else
    echo "  [SKIP] UFW rules kept."
  fi
else
  echo "  [OK] UFW not installed."
fi

echo ""
echo "[4/4] Optional: Disable Desktop Auto-Login configured by TunLink..."
read -r -p "Disable GDM3/LightDM/SDDM autologin configured by TunLink (requires sudo)? [y/N]: " DIS_AUTOLOGIN
if [[ "${DIS_AUTOLOGIN:-}" =~ ^[Yy]$ ]]; then
  CHANGED=0
  # GDM3
  if [[ -f /etc/gdm3/custom.conf ]] && grep -Eq '^[[:space:]]*AutomaticLoginEnable[[:space:]]*=[[:space:]]*[Tt]rue' /etc/gdm3/custom.conf; then
    sudo sed -i -E 's/^[[:space:]]*AutomaticLoginEnable[[:space:]]*=.*/AutomaticLoginEnable=false/' /etc/gdm3/custom.conf
    sudo sed -i -E 's/^[[:space:]]*AutomaticLogin[[:space:]]*=.*/# AutomaticLogin=/' /etc/gdm3/custom.conf
    echo "  [OK] Disabled AutomaticLogin in /etc/gdm3/custom.conf"
    CHANGED=1
  fi
  # LightDM drop-in
  if [[ -f /etc/lightdm/lightdm.conf.d/50-tunlink-autologin.conf ]]; then
    sudo rm -f /etc/lightdm/lightdm.conf.d/50-tunlink-autologin.conf
    echo "  [OK] Removed /etc/lightdm/lightdm.conf.d/50-tunlink-autologin.conf"
    CHANGED=1
  fi
  if [[ -f /etc/lightdm/lightdm.conf ]] && grep -Eq '^[[:space:]]*autologin-user=' /etc/lightdm/lightdm.conf; then
    sudo sed -i -E 's/^[[:space:]]*autologin-user=/# autologin-user=/' /etc/lightdm/lightdm.conf
    echo "  [OK] Commented out autologin-user in /etc/lightdm/lightdm.conf"
    CHANGED=1
  fi
  # SDDM drop-in
  if [[ -f /etc/sddm.conf.d/tunlink-autologin.conf ]]; then
    sudo rm -f /etc/sddm.conf.d/tunlink-autologin.conf
    echo "  [OK] Removed /etc/sddm.conf.d/tunlink-autologin.conf"
    CHANGED=1
  fi
  if [[ "$CHANGED" -eq 0 ]]; then
    echo "  [OK] No TunLink autologin configuration found."
  fi
else
  echo "  [SKIP] Display manager autologin settings unchanged."
fi

echo ""
if [[ -d "$APP_DIR/data" ]]; then
  read -r -p "Delete local 'data/' folder (config, credentials, history)? [y/N]: " DEL_DATA
  if [[ "${DEL_DATA:-}" =~ ^[Yy]$ ]]; then
    rm -rf "$APP_DIR/data"
    echo "  [OK] Deleted $APP_DIR/data"
  else
    echo "  [SKIP] Kept $APP_DIR/data"
  fi
fi

echo ""
read -r -p "Delete the ENTIRE TunLink directory ($APP_DIR)? [y/N]: " DEL_ALL
if [[ "${DEL_ALL:-}" =~ ^[Yy]$ ]]; then
  echo "  [*] Removing $APP_DIR..."
  cd /tmp
  rm -rf "$APP_DIR"
  echo "  [OK] TunLink directory deleted."
else
  echo "  [SKIP] Kept $APP_DIR"
fi

echo ""
echo "============================================================"
echo "  [DONE] TunLink uninstall complete."
echo "============================================================"
