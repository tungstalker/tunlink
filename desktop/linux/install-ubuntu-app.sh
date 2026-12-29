#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

CREATE_DESKTOP_SHORTCUT=1
ENABLE_AUTOSTART=0
for arg in "$@"; do
  case "$arg" in
    --no-desktop) CREATE_DESKTOP_SHORTCUT=0 ;;
    --desktop-shortcut) CREATE_DESKTOP_SHORTCUT=1 ;;
    --autostart) ENABLE_AUTOSTART=1 ;;
  esac
done

chmod +x "$APP_DIR/desktop/linux/tunlink-desktop" "$APP_DIR/desktop/linux/tunlink-desktop-gtk.py"

BIN_DIR="$HOME/.local/bin"
APPS_DIR="$HOME/.local/share/applications"
ICON_BASE="$HOME/.local/share/icons/hicolor"
CFG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/tunlink"

mkdir -p "$BIN_DIR" "$APPS_DIR" "$CFG_DIR" \
  "$ICON_BASE/scalable/apps" \
  "$ICON_BASE/32x32/apps" \
  "$ICON_BASE/128x128/apps" \
  "$ICON_BASE/256x256/apps"

# Install icons
if [ -f "$APP_DIR/public/logo.svg" ]; then
  cp -f "$APP_DIR/public/logo.svg" "$ICON_BASE/scalable/apps/tunlink.svg"
fi
if [ -f "$APP_DIR/desktop/src-tauri/icons/32x32.png" ]; then
  cp -f "$APP_DIR/desktop/src-tauri/icons/32x32.png" "$ICON_BASE/32x32/apps/tunlink.png"
fi
if [ -f "$APP_DIR/desktop/src-tauri/icons/128x128.png" ]; then
  cp -f "$APP_DIR/desktop/src-tauri/icons/128x128.png" "$ICON_BASE/128x128/apps/tunlink.png"
fi
if [ -f "$APP_DIR/desktop/src-tauri/icons/icon.png" ]; then
  cp -f "$APP_DIR/desktop/src-tauri/icons/icon.png" "$ICON_BASE/256x256/apps/tunlink.png"
fi

# Remove obsolete system .deb package (< 5.25) so /usr/bin/tunlink-desktop doesn't shadow ~/.local/bin/tunlink-desktop
if command -v dpkg-query >/dev/null 2>&1; then
  OLD_DEB_INFO="$(dpkg-query -W -f='${Status} ${Version}\n' tunlink-desktop 2>/dev/null || true)"
  if echo "$OLD_DEB_INFO" | grep -q '^install ok installed '; then
    OLD_DEB_VER="$(echo "$OLD_DEB_INFO" | awk '{print $4}')"
    if dpkg --compare-versions "$OLD_DEB_VER" lt "5.25" 2>/dev/null || file /usr/bin/tunlink-desktop 2>/dev/null | grep -qi 'ELF'; then
      echo "[*] Phát hiện gói hệ thống cũ tunlink-desktop ($OLD_DEB_VER) tại /usr/bin/tunlink-desktop."
      if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
        if sudo -n dpkg -r tunlink-desktop >/dev/null 2>&1; then
          echo "[OK] Đã gỡ gói cũ tunlink-desktop ($OLD_DEB_VER)."
        else
          echo "[!] Không thể tự gỡ tunlink-desktop ($OLD_DEB_VER). Hãy chạy: sudo dpkg -r tunlink-desktop"
        fi
      else
        echo "[!] Hãy chạy lệnh sau để gỡ bản cũ: sudo dpkg -r tunlink-desktop"
      fi
    fi
  fi
fi

# Symlink launcher binary into ~/.local/bin
ln -sfn "$APP_DIR/desktop/linux/tunlink-desktop" "$BIN_DIR/tunlink-desktop"

# Record canonical TunLink repo path for standalone binaries (preserving existing identity fields)
if command -v python3 >/dev/null 2>&1; then
  python3 - "$CFG_DIR/instance.json" "$APP_DIR" <<'PYEOF'
import json, os, sys
cfg_path, app_dir = sys.argv[1], sys.argv[2]
data = {}
if os.path.isfile(cfg_path):
    try:
        loaded = json.loads(open(cfg_path, "r", encoding="utf-8-sig").read())
        if isinstance(loaded, dict):
            data = loaded
    except Exception:
        data = {}
data["appDir"] = app_dir
os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
tmp_path = cfg_path + ".tmp"
with open(tmp_path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2)
os.replace(tmp_path, cfg_path)
PYEOF
else
  cat > "$CFG_DIR/instance.json" <<EOF
{
  "appDir": "$APP_DIR"
}
EOF
fi

# Install .desktop application entry
DESKTOP_FILE="$APPS_DIR/tunlink.desktop"
cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=TunLink
GenericName=Multi-PC & AI Swarm Portal
Comment=Chạy TunLink như một ứng dụng Desktop độc lập trên Ubuntu
Exec=$BIN_DIR/tunlink-desktop %u
Icon=tunlink
Terminal=false
StartupNotify=true
StartupWMClass=tunlink-desktop
Categories=Network;RemoteAccess;
Keywords=TunLink;AI;Swarm;Remote;Tunnel;NAS;
Actions=chat;hub;

[Desktop Action chat]
Name=💬 Mở Chat AI Swarm
Exec=$BIN_DIR/tunlink-desktop --url http://127.0.0.1:48788/chat

[Desktop Action hub]
Name=⚙️ Kết nối Hub từ xa
Exec=$BIN_DIR/tunlink-desktop --url http://127.0.0.1:48788
EOF
chmod 755 "$DESKTOP_FILE"

if [ "$CREATE_DESKTOP_SHORTCUT" -eq 1 ] && [ -d "$HOME/Desktop" ]; then
  cp -f "$DESKTOP_FILE" "$HOME/Desktop/TunLink.desktop"
  chmod 755 "$HOME/Desktop/TunLink.desktop"
  if command -v gio >/dev/null 2>&1; then
    gio set "$HOME/Desktop/TunLink.desktop" metadata::trusted true >/dev/null 2>&1 || true
  fi
fi

if [ "$ENABLE_AUTOSTART" -eq 1 ]; then
  AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
  mkdir -p "$AUTOSTART_DIR"
  cat > "$AUTOSTART_DIR/tunlink-desktop.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=TunLink Desktop
Exec=$BIN_DIR/tunlink-desktop --minimized
Icon=tunlink
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$ICON_BASE" >/dev/null 2>&1 || true
fi

echo "[OK] Đã cài TunLink Desktop App cho Ubuntu!"
echo "  Launcher : $BIN_DIR/tunlink-desktop"
echo "  Menu App : $DESKTOP_FILE"
