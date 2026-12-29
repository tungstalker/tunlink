#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
FULL_CONTROL="${TUNLINK_FULL_CONTROL:-0}"
for arg in "$@"; do
  case "$arg" in
    --full-control) FULL_CONTROL=1 ;;
  esac
done
chmod +x "$APP_DIR/desktop/build-macos.sh" "$APP_DIR/uninstall-macos.sh" 2>/dev/null || true

echo "=== Cài đặt TunLink Desktop App & Core cho macOS ==="

# 1. Kiểm tra / cài Node.js 20+
if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "[*] Đang cài Node.js qua Homebrew..."
    brew install node@20 || brew install node
  else
    echo "[!] Máy chưa có Node.js 18+. Hãy cài Node.js trước:"
    echo "    brew install node@20   (hoặc tải từ https://nodejs.org)"
    exit 1
  fi
fi

NODE_BIN="$(command -v node)"
echo "[OK] Node.js: $($NODE_BIN -v) ($NODE_BIN)"

# 2. Ghi nhận instance.json để TunLink.app luôn tìm thấy mã nguồn TunLink
APP_SUPPORT="$HOME/Library/Application Support/TunLink"
mkdir -p "$APP_SUPPORT"
cat > "$APP_SUPPORT/instance.json" <<EOF
{
  "appDir": "$APP_DIR"
}
EOF

# 3. Cài LaunchAgent tự chạy TunLink Core nền khi đăng nhập macOS
LAUNCH_AGENTS="$HOME/Library/LaunchAgents"
PLIST_PATH="$LAUNCH_AGENTS/com.tunlink.server.plist"
mkdir -p "$LAUNCH_AGENTS" "$HOME/Library/Logs/TunLink"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.tunlink.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$APP_DIR/src/launcher.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/TunLink/server.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/TunLink/server.err.log</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
launchctl load -w "$PLIST_PATH" >/dev/null 2>&1 || true

# 3b. Optional 1-time root LaunchDaemon for Full Swarm RMM Control (unattended system/service control)
if [[ "$FULL_CONTROL" == "1" ]]; then
  DAEMON_PLIST="/Library/LaunchDaemons/com.tunlink.agent.plist"
  TMP_DAEMON="$(mktemp)"
  cat > "$TMP_DAEMON" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.tunlink.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$APP_DIR/src/launcher.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/var/log/tunlink-agent.log</string>
  <key>StandardErrorPath</key>
  <string>/var/log/tunlink-agent.err.log</string>
</dict>
</plist>
EOF
  sudo install -o root -g wheel -m 0644 "$TMP_DAEMON" "$DAEMON_PLIST"
  rm -f "$TMP_DAEMON"
  sudo launchctl bootout system "$DAEMON_PLIST" >/dev/null 2>&1 || sudo launchctl unload "$DAEMON_PLIST" >/dev/null 2>&1 || true
  sudo launchctl bootstrap system "$DAEMON_PLIST" >/dev/null 2>&1 || sudo launchctl load -w "$DAEMON_PLIST" >/dev/null 2>&1 || true
  echo "[OK] Đã cài root LaunchDaemon: $DAEMON_PLIST"
fi

# 4. Cài đặt TunLink.app vào /Applications (hoặc ~/Applications)
INSTALL_APPS="/Applications"
if [ ! -w "$INSTALL_APPS" ]; then
  INSTALL_APPS="$HOME/Applications"
  mkdir -p "$INSTALL_APPS"
fi
TARGET_APP="$INSTALL_APPS/TunLink.app"

BUILT_APP="$APP_DIR/desktop/dist/TunLink.app"
if [ ! -d "$BUILT_APP" ]; then
  ZIP_URL="https://github.com/tungstalker/tunlink/releases/download/desktop-latest/TunLink-Desktop-macos-universal.zip"
  TMP_ZIP="/tmp/TunLink-Desktop-macos-universal.zip"
  echo "[*] Đang thử tải TunLink.app từ GitHub Releases..."
  if curl -fsSL --connect-timeout 8 --max-time 60 -o "$TMP_ZIP" "$ZIP_URL" 2>/dev/null; then
    rm -rf "$APP_DIR/desktop/dist/TunLink.app"
    mkdir -p "$APP_DIR/desktop/dist"
    ditto -x -k "$TMP_ZIP" "$APP_DIR/desktop/dist" || true
    rm -f "$TMP_ZIP"
  fi
fi

if [ ! -d "$BUILT_APP" ]; then
  echo "[*] Build TunLink.app trực tiếp trên máy Mac này..."
  bash "$APP_DIR/desktop/build-macos.sh"
fi

if [ -d "$BUILT_APP" ]; then
  rm -rf "$TARGET_APP"
  cp -R "$BUILT_APP" "$TARGET_APP"
  xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
  echo "[OK] Đã cài TunLink.app tại: $TARGET_APP"
fi

echo ""
echo "=== HOÀN TẤT CÀI ĐẶT TUNLINK TRÊN MACOS ==="
echo "  Mở App Desktop : open -a \"$TARGET_APP\""
echo "  Web Localhost  : http://127.0.0.1:48788"
echo "  Log Core       : $HOME/Library/Logs/TunLink/server.log"
echo "  Gỡ cài đặt     : bash \"$APP_DIR/uninstall-macos.sh\""
