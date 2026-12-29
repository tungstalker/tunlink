#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
FULL_CONTROL="${TUNLINK_FULL_CONTROL:-1}"
BOOTSTRAP_HOST="${TUNLINK_BOOTSTRAP_HOST:-}"
REBUILD_APP="${TUNLINK_REBUILD_APP:-0}"

while [ $# -gt 0 ]; do
  case "$1" in
    --full-control) FULL_CONTROL=1 ;;
    --no-admin) FULL_CONTROL=0 ;;
    --rebuild-app) REBUILD_APP=1 ;;
    --host)
      shift
      BOOTSTRAP_HOST="${1:-}"
      ;;
    --host=*)
      BOOTSTRAP_HOST="${1#--host=}"
      ;;
  esac
  shift || true
done

chmod +x "$APP_DIR/install-macos.sh" "$APP_DIR/setup-macos.sh" "$APP_DIR/desktop/build-macos.sh" "$APP_DIR/uninstall-macos.sh" "$APP_DIR/update-tunlink.sh" 2>/dev/null || true

REAL_USER="${SUDO_USER:-$(id -un)}"
if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
  REAL_UID="$(id -u "$REAL_USER" 2>/dev/null || id -u)"
  REAL_HOME="$(dscl . -read "/Users/$REAL_USER" NFSHomeDirectory 2>/dev/null | awk '{print $2}' || true)"
  if [ -z "$REAL_HOME" ] || [ ! -d "$REAL_HOME" ]; then
    REAL_HOME="$(eval echo "~$REAL_USER" 2>/dev/null || echo "$HOME")"
  fi
else
  REAL_UID="$(id -u)"
  REAL_HOME="$HOME"
fi

run_as_real_user() {
  if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
    sudo -u "$REAL_USER" -H "$@"
  else
    "$@"
  fi
}

SUDO_KEEPALIVE_PID=""
TMP_DIR=""
cleanup() {
  if [ -n "$SUDO_KEEPALIVE_PID" ]; then
    kill "$SUDO_KEEPALIVE_PID" >/dev/null 2>&1 || true
    wait "$SUDO_KEEPALIVE_PID" >/dev/null 2>&1 || true
    SUDO_KEEPALIVE_PID=""
  fi
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "=== Cài đặt TunLink Desktop App & Core cho macOS ==="
echo "  Người dùng : $REAL_USER ($REAL_HOME)"
echo "  Thư mục    : $APP_DIR"

# 0. Xác thực quyền Admin (sudo) 1 lần ngay từ đầu (nếu chưa được install-macos.sh xác thực)
HAVE_SUDO=0
if [ "$FULL_CONTROL" = "1" ]; then
  if [ "$(id -u)" -eq 0 ]; then
    HAVE_SUDO=1
  elif sudo -n true 2>/dev/null; then
    HAVE_SUDO=1
  elif [ "${TUNLINK_NO_PROMPT:-0}" != "1" ] && [ -r /dev/tty ]; then
    echo "[*] Nhập mật khẩu máy Mac 1 lần để cấp quyền Admin (Node.js, /Applications, Firewall, Auto-Update & Swarm RMM):"
    if sudo -v </dev/tty; then
      HAVE_SUDO=1
    else
      echo "[!] Không xác thực được sudo — tiếp tục cài ở chế độ người dùng."
    fi
  fi
fi

if [ "$HAVE_SUDO" = "1" ] && [ "$(id -u)" -ne 0 ] && [ "${TUNLINK_INSTALLER_ACTIVE:-0}" != "1" ]; then
  (
    trap 'exit 0' TERM INT HUP
    while kill -0 "$$" 2>/dev/null; do
      sudo -n true 2>/dev/null || exit 0
      sleep 15 &
      wait $! 2>/dev/null || exit 0
    done
  ) >/dev/null 2>&1 &
  SUDO_KEEPALIVE_PID=$!
  disown "$SUDO_KEEPALIVE_PID" 2>/dev/null || true
fi

# 1. Tìm hoặc tự động cài Node.js 20+ (tuyệt đối không dừng báo lỗi thiếu Node.js)
node_major_version() {
  local bin="$1"
  [ -x "$bin" ] || return 1
  local ver
  ver="$("$bin" -v 2>/dev/null || true)"
  ver="${ver#v}"
  local major="${ver%%.*}"
  case "$major" in
    ''|*[!0-9]*) return 1 ;;
  esac
  printf '%s' "$major"
}

find_node_ge18() {
  local candidates=()
  if [ -n "${TUNLINK_NODE_BIN:-}" ]; then
    candidates+=("$TUNLINK_NODE_BIN")
  fi
  if command -v node >/dev/null 2>&1; then
    candidates+=("$(command -v node)")
  fi
  candidates+=(
    "/opt/homebrew/bin/node"
    "/opt/homebrew/opt/node@20/bin/node"
    "/usr/local/bin/node"
    "/usr/local/opt/node@20/bin/node"
    "$REAL_HOME/.tunlink/node/bin/node"
    "$REAL_HOME/.volta/bin/node"
    "$REAL_HOME/.fnm/current/bin/node"
  )
  if [ -d "$REAL_HOME/.nvm/versions/node" ]; then
    local nvm_bin
    for nvm_bin in $(ls -1d "$REAL_HOME/.nvm/versions/node/"*/bin/node 2>/dev/null | sort -r); do
      candidates+=("$nvm_bin")
    done
  fi
  local c maj
  for c in "${candidates[@]}"; do
    maj="$(node_major_version "$c" || true)"
    if [ -n "$maj" ] && [ "$maj" -ge 18 ]; then
      printf '%s' "$c"
      return 0
    fi
  done
  return 1
}

ensure_path_in_rc() {
  local dir="$1"
  local line="export PATH=\"$dir:\$PATH\""
  local rc
  for rc in "$REAL_HOME/.zshrc" "$REAL_HOME/.zprofile"; do
    if [ ! -f "$rc" ]; then
      touch "$rc" 2>/dev/null || true
    fi
    if [ -f "$rc" ] && ! grep -Fq "$dir" "$rc" 2>/dev/null; then
      printf '\n# TunLink Node.js PATH\n%s\n' "$line" >> "$rc"
    fi
    if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ] && [ -f "$rc" ]; then
      chown "$REAL_USER:staff" "$rc" 2>/dev/null || true
    fi
  done
}

install_node20_lts() {
  if command -v brew >/dev/null 2>&1; then
    echo "[*] Đang thử cài Node.js 20 qua Homebrew..."
    if run_as_real_user brew install node@20 >/dev/null 2>&1 || run_as_real_user brew install node >/dev/null 2>&1; then
      return 0
    fi
  fi
  local raw_arch arch
  raw_arch="$(uname -m)"
  if [ "$raw_arch" = "arm64" ]; then
    arch="arm64"
  else
    arch="x64"
  fi
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  echo "[*] Đang tải Node.js 20 LTS (darwin-$arch) từ nodejs.org..."
  local sums_file="$TMP_DIR/SHASUMS256.txt"
  curl -fsSL --retry 2 --connect-timeout 15 --max-time 60 -o "$sums_file" "https://nodejs.org/dist/latest-v20.x/SHASUMS256.txt"
  local line expected_sha tarball_name
  line="$(grep -E "node-v20\.[0-9]+\.[0-9]+-darwin-${arch}\.tar\.gz$" "$sums_file" | head -n 1 || true)"
  if [ -z "$line" ]; then
    echo "[!] Không tìm thấy bản Node.js 20 LTS cho darwin-$arch"
    return 1
  fi
  expected_sha="$(printf '%s' "$line" | awk '{print $1}')"
  tarball_name="$(printf '%s' "$line" | awk '{print $2}')"
  local tarball_path="$TMP_DIR/$tarball_name"
  curl -fsSL --retry 2 --connect-timeout 15 --max-time 300 -o "$tarball_path" "https://nodejs.org/dist/latest-v20.x/$tarball_name"
  if command -v shasum >/dev/null 2>&1; then
    local actual_sha
    actual_sha="$(shasum -a 256 "$tarball_path" | awk '{print $1}')"
    if [ "$actual_sha" != "$expected_sha" ]; then
      echo "[!] Sai checksum SHA256 cho $tarball_name"
      return 1
    fi
  fi
  local extract_root="$TMP_DIR/node-extract"
  mkdir -p "$extract_root"
  tar -xzf "$tarball_path" -C "$extract_root"
  local extracted_dir
  extracted_dir="$(find "$extract_root" -maxdepth 1 -type d -name 'node-v20*' | head -n 1 || true)"
  if [ -z "$extracted_dir" ] || [ ! -x "$extracted_dir/bin/node" ]; then
    return 1
  fi
  if [ "$HAVE_SUDO" = "1" ] || [ "$(id -u)" -eq 0 ]; then
    sudo mkdir -p /usr/local/lib /usr/local/bin
    sudo rm -rf /usr/local/lib/tunlink-node
    sudo mv "$extracted_dir" /usr/local/lib/tunlink-node
    sudo ln -sf /usr/local/lib/tunlink-node/bin/node /usr/local/bin/node
    sudo ln -sf /usr/local/lib/tunlink-node/bin/npm /usr/local/bin/npm
    sudo ln -sf /usr/local/lib/tunlink-node/bin/npx /usr/local/bin/npx
    export PATH="/usr/local/bin:$PATH"
  else
    mkdir -p "$REAL_HOME/.tunlink"
    rm -rf "$REAL_HOME/.tunlink/node"
    mv "$extracted_dir" "$REAL_HOME/.tunlink/node"
    if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
      chown -R "$REAL_USER:staff" "$REAL_HOME/.tunlink"
    fi
    ensure_path_in_rc "$REAL_HOME/.tunlink/node/bin"
    export PATH="$REAL_HOME/.tunlink/node/bin:$PATH"
  fi
}

NODE_BIN="$(find_node_ge18 || true)"
if [ -z "$NODE_BIN" ]; then
  install_node20_lts
  NODE_BIN="$(find_node_ge18 || true)"
fi
if [ -z "$NODE_BIN" ]; then
  echo "[!] Không thể tự cài Node.js 20+. Vui lòng kiểm tra kết nối mạng hoặc tải từ https://nodejs.org"
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"
LAUNCH_PATH="$NODE_DIR:/opt/homebrew/bin:/opt/homebrew/opt/node@20/bin:/usr/local/bin:/usr/local/opt/node@20/bin:$REAL_HOME/.tunlink/node/bin:/usr/bin:/bin:/usr/sbin:/sbin"
echo "[OK] Node.js: $("$NODE_BIN" -v) ($NODE_BIN)"

# 2. Ghi nhận instance.json để TunLink.app luôn tìm thấy mã nguồn TunLink
APP_SUPPORT="$REAL_HOME/Library/Application Support/TunLink"
mkdir -p "$APP_SUPPORT"
cat > "$APP_SUPPORT/instance.json" <<EOF
{
  "appDir": "$APP_DIR"
}
EOF
if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
  chown -R "$REAL_USER:staff" "$APP_SUPPORT"
fi

# 3. Cấp quyền sudo NOPASSWD 1 lần (chuẩn Ubuntu /etc/sudoers.d/tunlink-swarm) & mở Firewall macOS
SUDOERS_TARGET="/etc/sudoers.d/tunlink-swarm"
if [ "$FULL_CONTROL" = "1" ] && { [ "$HAVE_SUDO" = "1" ] || [ "$(id -u)" -eq 0 ]; }; then
  echo "[*] Đang kích hoạt quyền Admin NOPASSWD 1 lần (visudo -cf) cho user '$REAL_USER'..."
  TMP_SUDOERS="$(mktemp)"
  printf '%s ALL=(ALL) NOPASSWD: ALL\n' "$REAL_USER" > "$TMP_SUDOERS"
  if sudo visudo -cf "$TMP_SUDOERS" >/dev/null 2>&1; then
    sudo install -o root -g wheel -m 0440 "$TMP_SUDOERS" "$SUDOERS_TARGET"
    echo "[OK] Đã cài $SUDOERS_TARGET (chmod 0440)."
  else
    echo "[!] File sudoers không hợp lệ, đã bỏ qua."
  fi
  rm -f "$TMP_SUDOERS"

  FW_BIN="/usr/libexec/ApplicationFirewall/socketfilterfw"
  if [ -x "$FW_BIN" ]; then
    sudo "$FW_BIN" --add "$NODE_BIN" >/dev/null 2>&1 || true
    sudo "$FW_BIN" --unblockapp "$NODE_BIN" >/dev/null 2>&1 || true
  fi

  # Bật Remote Login (SSH :22) ở chế độ best-effort để hỗ trợ Native macOS Remote qua Tailscale
  sudo systemsetup -setremotelogin on >/dev/null 2>&1 || true
fi

# 4. Gỡ bỏ LaunchAgent/LaunchDaemon cũ bị trùng cổng 48788 & cài 1 LaunchAgent duy nhất (com.tunlink.server)
LAUNCH_AGENTS="$REAL_HOME/Library/LaunchAgents"
LEGACY_AGENT_PLIST="$LAUNCH_AGENTS/com.tunlink.agent.plist"
LEGACY_DAEMON_PLIST="/Library/LaunchDaemons/com.tunlink.agent.plist"
PLIST_PATH="$LAUNCH_AGENTS/com.tunlink.server.plist"
LOG_DIR="$REAL_HOME/Library/Logs/TunLink"
mkdir -p "$LAUNCH_AGENTS" "$LOG_DIR"

if [ -f "$LEGACY_AGENT_PLIST" ]; then
  run_as_real_user launchctl bootout "gui/$REAL_UID/com.tunlink.agent" >/dev/null 2>&1 || run_as_real_user launchctl unload "$LEGACY_AGENT_PLIST" >/dev/null 2>&1 || true
  rm -f "$LEGACY_AGENT_PLIST"
  echo "[OK] Đã dọn LaunchAgent cũ: com.tunlink.agent.plist"
fi
if [ -f "$LEGACY_DAEMON_PLIST" ] && { [ "$HAVE_SUDO" = "1" ] || [ "$(id -u)" -eq 0 ]; }; then
  sudo launchctl bootout system/com.tunlink.agent >/dev/null 2>&1 || sudo launchctl unload "$LEGACY_DAEMON_PLIST" >/dev/null 2>&1 || true
  sudo rm -f "$LEGACY_DAEMON_PLIST"
  echo "[OK] Đã dọn LaunchDaemon trùng cổng cũ: $LEGACY_DAEMON_PLIST"
fi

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
    <string>$LAUNCH_PATH</string>
    <key>HOME</key>
    <string>$REAL_HOME</string>
    <key>TUNLINK_NODE_BIN</key>
    <string>$NODE_BIN</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/server.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/server.err.log</string>
</dict>
</plist>
EOF

if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
  chown "$REAL_USER:staff" "$PLIST_PATH" "$LOG_DIR" 2>/dev/null || true
fi

run_as_real_user launchctl bootout "gui/$REAL_UID/com.tunlink.server" >/dev/null 2>&1 || run_as_real_user launchctl unload "$PLIST_PATH" >/dev/null 2>&1 || true
if ! run_as_real_user launchctl bootstrap "gui/$REAL_UID" "$PLIST_PATH" >/dev/null 2>&1; then
  run_as_real_user launchctl load -w "$PLIST_PATH" >/dev/null 2>&1 || true
fi
run_as_real_user launchctl kickstart -k "gui/$REAL_UID/com.tunlink.server" >/dev/null 2>&1 || true
echo "[OK] Đã cài LaunchAgent duy nhất: $PLIST_PATH"

# 5. Cài đặt TunLink.app vào /Applications (atomic .bak swap + verify arch/signature + healthcheck + auto-rollback)
INSTALL_APPS="/Applications"
NEED_SUDO_APPS=0
if [ ! -w "$INSTALL_APPS" ]; then
  if [ "$HAVE_SUDO" = "1" ] || [ "$(id -u)" -eq 0 ]; then
    NEED_SUDO_APPS=1
  else
    INSTALL_APPS="$REAL_HOME/Applications"
    mkdir -p "$INSTALL_APPS"
  fi
fi
TARGET_APP="$INSTALL_APPS/TunLink.app"
TARGET_BAK="${TARGET_APP}.bak"
TARGET_STAGE="${TARGET_APP}.new.$$"

BUILT_APP="$APP_DIR/desktop/dist/TunLink.app"
if [ "$REBUILD_APP" = "1" ]; then
  rm -rf "$BUILT_APP"
fi

if [ ! -d "$BUILT_APP" ] && [ "$REBUILD_APP" != "1" ]; then
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  TMP_ZIP="$TMP_DIR/TunLink-Desktop-macos-universal.zip"
  TMP_META="$TMP_DIR/desktop-version.json"
  DOWNLOADED_ZIP=0
  META_URL=""
  if [ -n "$BOOTSTRAP_HOST" ]; then
    CLEAN_HOST="${BOOTSTRAP_HOST%/}"
    echo "[*] Đang thử tải TunLink.app từ Host Swarm ($CLEAN_HOST)..."
    if curl -fsSL --connect-timeout 6 --max-time 60 -o "$TMP_ZIP" "$CLEAN_HOST/download/TunLink-Desktop-macos-universal.zip" 2>/dev/null; then
      curl -fsSL --connect-timeout 4 --max-time 10 -o "$TMP_META" "$CLEAN_HOST/download/desktop-version.json" 2>/dev/null || true
      DOWNLOADED_ZIP=1
    fi
  fi
  if [ "$DOWNLOADED_ZIP" = "0" ]; then
    ZIP_URL="https://github.com/tungstalker/tunlink/releases/download/desktop-latest/TunLink-Desktop-macos-universal.zip"
    META_URL="https://github.com/tungstalker/tunlink/releases/download/desktop-latest/desktop-version.json"
    echo "[*] Đang tải TunLink.app từ GitHub Releases..."
    if curl -fsSL --connect-timeout 8 --max-time 90 -o "$TMP_ZIP" "$ZIP_URL" 2>/dev/null; then
      curl -fsSL --connect-timeout 4 --max-time 10 -o "$TMP_META" "$META_URL" 2>/dev/null || true
      DOWNLOADED_ZIP=1
    fi
  fi
  if [ "$DOWNLOADED_ZIP" = "1" ]; then
    ZIP_OK=1
    if [ -s "$TMP_META" ] && command -v shasum >/dev/null 2>&1; then
      EXP_SHA="$("$NODE_BIN" -e "const d=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(String(d?.artifacts?.macosZip?.sha256||'').trim().toLowerCase());" "$TMP_META" 2>/dev/null || true)"
      if [ -n "$EXP_SHA" ]; then
        ACT_SHA="$(shasum -a 256 "$TMP_ZIP" | awk '{print tolower($1)}')"
        if [ "$ACT_SHA" != "$EXP_SHA" ]; then
          echo "[!] Sai SHA-256 gói TunLink.app ZIP (expected $EXP_SHA, got $ACT_SHA) — bỏ qua ZIP."
          ZIP_OK=0
        fi
      fi
    fi
    if [ "$ZIP_OK" = "1" ]; then
      rm -rf "$BUILT_APP"
      mkdir -p "$APP_DIR/desktop/dist"
      ditto -x -k "$TMP_ZIP" "$APP_DIR/desktop/dist" || true
    fi
  fi
fi

if [ ! -d "$BUILT_APP" ]; then
  HAS_COMPILER=0
  USE_SWIFT=0
  if [ "$REBUILD_APP" = "1" ] && xcode-select -p >/dev/null 2>&1 && command -v swiftc >/dev/null 2>&1; then
    HAS_COMPILER=1
    USE_SWIFT=1
  elif command -v cargo >/dev/null 2>&1; then
    HAS_COMPILER=1
  elif xcode-select -p >/dev/null 2>&1 && command -v swiftc >/dev/null 2>&1; then
    HAS_COMPILER=1
    USE_SWIFT=1
  fi
  if [ "$HAS_COMPILER" = "1" ]; then
    echo "[*] Build TunLink.app trực tiếp trên máy Mac này ($(uname -m))..."
    if [ "$USE_SWIFT" = "1" ]; then
      bash "$APP_DIR/desktop/build-macos.sh" --swift || true
    else
      bash "$APP_DIR/desktop/build-macos.sh" || true
    fi
  else
    echo "[!] Chưa tải được TunLink.app và máy chưa có Xcode CLT/Rust — TunLink Core vẫn chạy đầy đủ tại http://127.0.0.1:48788"
  fi
fi

verify_app_bundle() {
  local app="$1"
  local bin="$app/Contents/MacOS/TunLink"
  [ -x "$bin" ] && [ -f "$app/Contents/Info.plist" ] || return 1
  local want_arch
  want_arch="$(uname -m)"
  if command -v lipo >/dev/null 2>&1; then
    lipo -archs "$bin" 2>/dev/null | grep -qw "$want_arch" || return 1
  fi
  if command -v codesign >/dev/null 2>&1; then
    codesign --verify --strict "$app" >/dev/null 2>&1 || return 1
  fi
  return 0
}

APP_SWAPPED=0
HAD_PREV_APP=0
if [ -d "$BUILT_APP" ]; then
  if verify_app_bundle "$BUILT_APP"; then
    [ -d "$TARGET_APP" ] && HAD_PREV_APP=1
    if [ "$NEED_SUDO_APPS" = "1" ]; then
      sudo rm -rf "$TARGET_STAGE" "$TARGET_BAK"
      sudo cp -R "$BUILT_APP" "$TARGET_STAGE"
      sudo chown -R "$REAL_USER:staff" "$TARGET_STAGE" 2>/dev/null || true
      [ "$HAD_PREV_APP" = "1" ] && sudo mv "$TARGET_APP" "$TARGET_BAK"
      sudo mv "$TARGET_STAGE" "$TARGET_APP"
      sudo xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
    else
      rm -rf "$TARGET_STAGE" "$TARGET_BAK"
      cp -R "$BUILT_APP" "$TARGET_STAGE"
      if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
        chown -R "$REAL_USER:staff" "$TARGET_STAGE" 2>/dev/null || true
      fi
      [ "$HAD_PREV_APP" = "1" ] && mv "$TARGET_APP" "$TARGET_BAK"
      mv "$TARGET_STAGE" "$TARGET_APP"
      xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
    fi
    APP_SWAPPED=1
    FW_BIN="/usr/libexec/ApplicationFirewall/socketfilterfw"
    if [ -x "$FW_BIN" ] && { [ "$HAVE_SUDO" = "1" ] || [ "$(id -u)" -eq 0 ]; }; then
      sudo "$FW_BIN" --add "$TARGET_APP" >/dev/null 2>&1 || true
      sudo "$FW_BIN" --unblockapp "$TARGET_APP" >/dev/null 2>&1 || true
    fi
    echo "[OK] Đã cài TunLink.app (atomic swap, đã verify arch & signature) tại: $TARGET_APP"
  else
    echo "[!] TunLink.app mới không đạt kiểm tra kiến trúc/chữ ký số — giữ nguyên bản hiện có."
  fi
fi

# 6. Chờ TunLink Core sẵn sàng (tự khởi chạy fallback nếu phiên SSH không có gui/$UID)
CORE_STATUS="STARTING"
echo "[*] Đang chờ TunLink Core (http://127.0.0.1:48788/api/health)..."
for _ in $(seq 1 15); do
  if curl -fsS --max-time 2 "http://127.0.0.1:48788/api/health" >/dev/null 2>&1; then
    CORE_STATUS="ONLINE"
    break
  fi
  sleep 1
done

if [ "$CORE_STATUS" != "ONLINE" ]; then
  echo "[*] Phiên hiện tại chưa kích hoạt được LaunchAgent gui/$REAL_UID — khởi chạy nền trực tiếp..."
  if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
    sudo -u "$REAL_USER" -H env PATH="$LAUNCH_PATH" TUNLINK_NODE_BIN="$NODE_BIN" nohup "$NODE_BIN" "$APP_DIR/src/launcher.mjs" >> "$LOG_DIR/server.log" 2>&1 &
  else
    env PATH="$LAUNCH_PATH" TUNLINK_NODE_BIN="$NODE_BIN" nohup "$NODE_BIN" "$APP_DIR/src/launcher.mjs" >> "$LOG_DIR/server.log" 2>&1 &
  fi
  for _ in $(seq 1 5); do
    if curl -fsS --max-time 2 "http://127.0.0.1:48788/api/health" >/dev/null 2>&1; then
      CORE_STATUS="ONLINE"
      break
    fi
    sleep 1
  done
fi

# 7. Tự mở TunLink.app + healthcheck 10 giây + tự động rollback về .bak nếu crash/sinh .ips mới
if [ -z "${SSH_CONNECTION:-}" ] && [ -d "$TARGET_APP" ]; then
  DIAG_DIR="$REAL_HOME/Library/Logs/DiagnosticReports"
  MARKER_FILE="${TMP_DIR:-/tmp}/.tunlink-launch-marker.$$"
  touch "$MARKER_FILE" 2>/dev/null || true
  if [ "$APP_SWAPPED" = "1" ]; then
    pkill -x TunLink >/dev/null 2>&1 || true
    sleep 1
  fi
  run_as_real_user open -n -a "$TARGET_APP" >/dev/null 2>&1 || run_as_real_user open -a "$TARGET_APP" >/dev/null 2>&1 || true
  if [ "$APP_SWAPPED" = "1" ]; then
    APP_HEALTH_OK=1
    for _ in $(seq 1 5); do
      sleep 2
      if ! pgrep -x TunLink >/dev/null 2>&1; then
        APP_HEALTH_OK=0
        echo "[!] TunLink.app mới đã thoát/crash trong thời gian healthcheck!"
        break
      fi
      if [ -d "$DIAG_DIR" ] && [ -f "$MARKER_FILE" ]; then
        NEW_IPS="$(find "$DIAG_DIR" -maxdepth 1 -type f \( -name 'TunLink*.ips' -o -name 'TunLink*.crash' \) -newer "$MARKER_FILE" 2>/dev/null | head -n 1 || true)"
        if [ -n "$NEW_IPS" ]; then
          APP_HEALTH_OK=0
          echo "[!] Phát hiện crash report mới: $NEW_IPS"
          break
        fi
      fi
      if ! curl -fsS --max-time 2 "http://127.0.0.1:48788/api/health" >/dev/null 2>&1; then
        APP_HEALTH_OK=0
        echo "[!] Core healthcheck http://127.0.0.1:48788/api/health thất bại!"
        break
      fi
    done
    rm -f "$MARKER_FILE" 2>/dev/null || true
    if [ "$APP_HEALTH_OK" = "0" ] && [ "$HAD_PREV_APP" = "1" ] && [ -d "$TARGET_BAK" ]; then
      echo "[!] Tự động rollback về bản cũ ($TARGET_BAK)..."
      pkill -x TunLink >/dev/null 2>&1 || true
      if [ "$NEED_SUDO_APPS" = "1" ]; then
        sudo rm -rf "${TARGET_APP}.failed.$$"
        sudo mv "$TARGET_APP" "${TARGET_APP}.failed.$$" 2>/dev/null || true
        sudo mv "$TARGET_BAK" "$TARGET_APP"
        sudo rm -rf "${TARGET_APP}.failed.$$"
        sudo xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
      else
        rm -rf "${TARGET_APP}.failed.$$"
        mv "$TARGET_APP" "${TARGET_APP}.failed.$$" 2>/dev/null || true
        mv "$TARGET_BAK" "$TARGET_APP"
        rm -rf "${TARGET_APP}.failed.$$"
        xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true
      fi
      run_as_real_user open -a "$TARGET_APP" >/dev/null 2>&1 || true
      echo "[OK] Đã rollback về bản cũ và mở lại."
    elif [ "$APP_HEALTH_OK" = "1" ] && [ -d "$TARGET_BAK" ]; then
      if [ "$NEED_SUDO_APPS" = "1" ]; then sudo rm -rf "$TARGET_BAK"; else rm -rf "$TARGET_BAK"; fi
    fi
  fi
fi

# Probe Native macOS Remote ports (Screen Sharing :5900 & SSH :22)
MAC_VNC_STATUS="OFF"
MAC_SSH_STATUS="OFF"
if nc -z -G 1 127.0.0.1 5900 >/dev/null 2>&1; then MAC_VNC_STATUS="ON (:5900)"; fi
if nc -z -G 1 127.0.0.1 22 >/dev/null 2>&1; then MAC_SSH_STATUS="ON (:22)"; fi

echo ""
echo "=== HOÀN TẤT CÀI ĐẶT TUNLINK TRÊN MACOS ==="
echo "  Trạng thái Core : $CORE_STATUS"
echo "  App Desktop     : $TARGET_APP"
echo "  Web Localhost   : http://127.0.0.1:48788"
echo "  Auto-Update     : ON (LaunchAgent com.tunlink.server + src/launcher.mjs)"
echo "  Admin NOPASSWD  : $([ -f "$SUDOERS_TARGET" ] && echo "ON ($SUDOERS_TARGET)" || echo "USER-MODE")"
echo "  Native Remote   : Screen Sharing=$MAC_VNC_STATUS | SSH=$MAC_SSH_STATUS"
if [ "$MAC_VNC_STATUS" = "OFF" ]; then
  echo "  Bật VNC gốc     : open \"x-apple.systempreferences:com.apple.Sharing-Settings.extension\" (bật Screen Sharing)"
fi
echo "  Log Core        : $LOG_DIR/server.log"
echo "  Gỡ cài đặt      : bash \"$APP_DIR/uninstall-macos.sh\""
