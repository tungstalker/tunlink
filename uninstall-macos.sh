#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "============================================================"
echo "  TunLink — macOS Uninstaller"
echo "============================================================"
echo "  Directory: $APP_DIR"
echo ""
read -r -p "Are you sure you want to uninstall TunLink? [y/N]: " CONFIRM
if [[ ! "${CONFIRM:-}" =~ ^[Yy]$ ]]; then
  echo "[CANCELLED] Uninstall aborted."
  exit 0
fi

echo "[1/3] Stopping LaunchAgent and TunLink processes..."
PLIST_PATH="$HOME/Library/LaunchAgents/com.tunlink.server.plist"
if [ -f "$PLIST_PATH" ]; then
  launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
  rm -f "$PLIST_PATH"
  echo "  [OK] Removed $PLIST_PATH"
fi

pkill -f "$APP_DIR/src/launcher.mjs" >/dev/null 2>&1 || true
pkill -f "$APP_DIR/src/server.mjs" >/dev/null 2>&1 || true
pkill -x "TunLink" >/dev/null 2>&1 || true

echo "[2/3] Removing TunLink.app and Application Support metadata..."
for app_path in "/Applications/TunLink.app" "$HOME/Applications/TunLink.app"; do
  if [ -d "$app_path" ]; then
    rm -rf "$app_path"
    echo "  [OK] Removed $app_path"
  fi
done
rm -rf "$HOME/Library/Application Support/TunLink" "$HOME/Library/Caches/TunLink"

echo "[3/3] Optional local data & repo cleanup..."
if [ -d "$APP_DIR/data" ]; then
  read -r -p "Delete local 'data/' folder (config, credentials, history)? [y/N]: " DEL_DATA
  if [[ "${DEL_DATA:-}" =~ ^[Yy]$ ]]; then
    rm -rf "$APP_DIR/data"
    echo "  [OK] Deleted $APP_DIR/data"
  fi
fi

read -r -p "Delete the ENTIRE TunLink directory ($APP_DIR)? [y/N]: " DEL_ALL
if [[ "${DEL_ALL:-}" =~ ^[Yy]$ ]]; then
  cd /tmp
  rm -rf "$APP_DIR"
  echo "  [OK] Deleted $APP_DIR"
fi

echo "[DONE] TunLink macOS uninstall complete."
