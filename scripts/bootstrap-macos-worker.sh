#!/usr/bin/env bash
set -euo pipefail

# TunLink Lightweight macOS Worker Bootstrap (optional upgrade from Agentless -> full :48788 worker)
# Usage:
#   curl -fsSL http://<HOST_TAILSCALE_IP>:48788/download/macos-worker-bootstrap.sh | bash -s -- --host http://<HOST_TAILSCALE_IP>:48788
# Security guarantees:
#   - Attach-first to existing Splash on :8000 (never spawns over or kills foreign processes)
#   - Never auto-modifies /etc/sudoers.d/tunlink (prints 1-time visudo command for manual approval)
#   - Never prints or leaks secrets/API keys/invite tokens

HOST_URL="${TUNLINK_BOOTSTRAP_HOST:-}"
TARGET_DIR="${TUNLINK_DIR:-$HOME/TunLink}"
WORKER_PORT="${TUNLINK_PORT:-48788}"
SPLASH_PORT="${TUNLINK_SPLASH_PORT:-${SPLASH_PORT:-8000}}"
INVITE_TOKEN="${TUNLINK_INVITE_TOKEN:-}"
REPO_ZIP_FALLBACK="https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip"
PLIST_PATH="$HOME/Library/LaunchAgents/com.tunlink.worker.plist"
LOG_DIR="$HOME/Library/Logs/TunLink"

while [ $# -gt 0 ]; do
  case "$1" in
    --host) shift; HOST_URL="${1:-}" ;;
    --host=*) HOST_URL="${1#--host=}" ;;
    --dir) shift; TARGET_DIR="${1:-$TARGET_DIR}" ;;
    --dir=*) TARGET_DIR="${1#--dir=}" ;;
    --port) shift; WORKER_PORT="${1:-$WORKER_PORT}" ;;
    --port=*) WORKER_PORT="${1#--port=}" ;;
    --splash-port) shift; SPLASH_PORT="${1:-$SPLASH_PORT}" ;;
    --splash-port=*) SPLASH_PORT="${1#--splash-port=}" ;;
    --invite) shift; INVITE_TOKEN="${1:-}" ;;
    --invite=*) INVITE_TOKEN="${1#--invite=}" ;;
    -h|--help)
      echo "Usage: bash bootstrap-macos-worker.sh [--host <url>] [--dir <path>] [--port 48788] [--splash-port 8000] [--invite <token>]"
      exit 0
      ;;
  esac
  shift || true
done

if [ "$(uname -s)" != "Darwin" ]; then
  echo "[!] Script này chỉ dành cho macOS." >&2
  exit 1
fi

HOST_URL="${HOST_URL%/}"
echo "============================================================"
echo "  🍎 TunLink macOS Worker Bootstrap (Attach-First)"
echo "============================================================"
echo "  Thư mục     : $TARGET_DIR"
echo "  Worker port : :$WORKER_PORT"
echo "  Splash port : :$SPLASH_PORT"
[ -n "$HOST_URL" ] && echo "  Host URL    : $HOST_URL"
echo ""

# 1. Detect Tailscale IP (supports Homebrew CLI, Tailscale.app CLI, and utun* CGNAT fallback)
detect_tailscale_ip() {
  local ip=""
  if command -v tailscale >/dev/null 2>&1; then
    ip="$(tailscale ip -4 2>/dev/null | head -n1 | tr -d '[:space:]' || true)"
  fi
  if [ -z "$ip" ] && [ -x "/Applications/Tailscale.app/Contents/MacOS/Tailscale" ]; then
    ip="$("/Applications/Tailscale.app/Contents/MacOS/Tailscale" ip -4 2>/dev/null | head -n1 | tr -d '[:space:]' || true)"
  fi
  if [ -z "$ip" ]; then
    ip="$(ifconfig 2>/dev/null | awk '
      /^utun[0-9]+:/ { in_utun=1; next }
      /^[^ \t]/ { in_utun=0 }
      in_utun && $1 == "inet" {
        split($2, o, ".")
        if (o[1] == 100 && o[2] >= 64 && o[2] <= 127) { print $2; exit }
      }' || true)"
  fi
  printf '%s' "$ip"
}

TS_IP="$(detect_tailscale_ip)"
if [ -n "$TS_IP" ]; then
  echo "[OK] Tailscale IP phát hiện: $TS_IP"
else
  echo "[!] Chưa thấy Tailscale IP — kiểm tra ứng dụng Tailscale nếu cần kết nối ngoài LAN."
fi

# 2. Attach-first probe on existing Splash instance (never spawn over or kill foreign process)
if curl -fsS --connect-timeout 2 --max-time 3 "http://127.0.0.1:${SPLASH_PORT}/health" >/dev/null 2>&1; then
  echo "[OK] Attach-first: Splash đang chạy trên :${SPLASH_PORT} — TunLink sẽ gắn trực tiếp (managed_by_tunlink=false), KHÔNG spawn đè hoặc kill tiến trình."
else
  echo "[*] Chưa thấy Splash trên :${SPLASH_PORT} — khi TunLink bật sẽ tự dò binary splash (attach-first)."
fi

# 3. Locate Node.js >= 20 (fallback to user-local tarball under ~/.tunlink/node; NO sudo)
find_node_bin() {
  for cand in \
    "$(command -v node 2>/dev/null || true)" \
    "/opt/homebrew/bin/node" \
    "/opt/homebrew/opt/node@20/bin/node" \
    "/usr/local/bin/node" \
    "/usr/local/opt/node@20/bin/node" \
    "$HOME/.tunlink/node/bin/node" \
    "$HOME/.volta/bin/node" \
    "$HOME/.asdf/shims/node" \
    "$HOME/.fnm/current/bin/node"; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      local maj
      maj="$("$cand" -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo 0)"
      if [ "${maj:-0}" -ge 20 ] 2>/dev/null; then
        printf '%s' "$cand"
        return 0
      fi
    fi
  done
  if [ -d "$HOME/.nvm/versions/node" ]; then
    for cand in $(ls -1d "$HOME/.nvm/versions/node"/v*/bin/node 2>/dev/null | sort -r); do
      local maj
      maj="$("$cand" -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo 0)"
      if [ "${maj:-0}" -ge 20 ] 2>/dev/null; then
        printf '%s' "$cand"
        return 0
      fi
    done
  fi
  return 1
}

NODE_BIN="$(find_node_bin || true)"
if [ -z "$NODE_BIN" ]; then
  ARCH="$(uname -m)"
  NODE_ARCH="arm64"
  [ "$ARCH" = "x86_64" ] && NODE_ARCH="x64"
  NODE_VER="v20.18.3"
  NODE_DIR="$HOME/.tunlink/node"
  echo "[*] Chưa có Node.js >= 20 — tải bản user-local (${NODE_VER} darwin-${NODE_ARCH}, không cần sudo)..."
  TMP_NODE="$(mktemp -d)"
  trap 'rm -rf "$TMP_NODE" 2>/dev/null || true' EXIT
  curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-darwin-${NODE_ARCH}.tar.gz" -o "$TMP_NODE/node.tgz"
  mkdir -p "$NODE_DIR"
  tar -xzf "$TMP_NODE/node.tgz" -C "$NODE_DIR" --strip-components=1
  NODE_BIN="$NODE_DIR/bin/node"
fi
echo "[OK] Node.js: $NODE_BIN ($("$NODE_BIN" -v))"

# 4. Download TunLink source preserving existing data/ and .env
TMP_SRC="$(mktemp -d)"
trap 'rm -rf "$TMP_SRC" 2>/dev/null || true' EXIT
ZIP_FILE="$TMP_SRC/tunlink.zip"
ZIP_URL="${HOST_URL:+${HOST_URL}/download/source-zip}"
if [ -n "$ZIP_URL" ] && curl -fsSL --retry 2 --connect-timeout 10 --max-time 180 -o "$ZIP_FILE" "$ZIP_URL"; then
  echo "[OK] Đã tải source từ Host: $HOST_URL"
else
  echo "[*] Tải source từ GitHub archive..."
  curl -fsSL --retry 2 --connect-timeout 10 --max-time 180 -o "$ZIP_FILE" "$REPO_ZIP_FALLBACK"
fi
unzip -q "$ZIP_FILE" -d "$TMP_SRC/unpacked"
EXTRACTED="$(find "$TMP_SRC/unpacked" -mindepth 1 -maxdepth 1 -type d | head -n1)"
if [ -z "$EXTRACTED" ] || [ ! -f "$EXTRACTED/src/server.mjs" ]; then
  echo "[!] Không tìm thấy src/server.mjs trong gói tải về." >&2
  exit 1
fi
mkdir -p "$TARGET_DIR"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --exclude "data" --exclude ".env" --exclude "node_modules" --exclude ".git" "$EXTRACTED/" "$TARGET_DIR/"
else
  for item in "$EXTRACTED"/*; do
    base="$(basename "$item")"
    case "$base" in data|.env|node_modules|.git) continue ;; esac
    cp -R "$item" "$TARGET_DIR/"
  done
fi

INST_DIR="$HOME/Library/Application Support/TunLink"
mkdir -p "$INST_DIR" "$LOG_DIR" "$HOME/Library/LaunchAgents"
printf '{"appDir":"%s"}\n' "$TARGET_DIR" > "$INST_DIR/instance.json"

# 5. Install user-level LaunchAgent (no sudo required, attach-first to Splash)
cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.tunlink.worker</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${TARGET_DIR}/src/server.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>${TARGET_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>TUNLINK_PORT</key><string>${WORKER_PORT}</string>
    <key>TUNLINK_SPLASH_PORT</key><string>${SPLASH_PORT}</string>
    <key>TUNLINK_SPLASH_AUTOSTART</key><string>true</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${HOME}/.tunlink/node/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${LOG_DIR}/worker.out.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/worker.err.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || launchctl load -w "$PLIST_PATH" >/dev/null 2>&1 || true

# 6. Wait for local worker health
READY=0
for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 "http://127.0.0.1:${WORKER_PORT}/api/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" -eq 1 ]; then
  echo "[OK] TunLink macOS Worker đang chạy tại http://127.0.0.1:${WORKER_PORT}"
  if [ -n "$HOST_URL" ] && [ -n "$INVITE_TOKEN" ]; then
    echo "[*] Đang gửi yêu cầu ghép nối tới Host (không in token)..."
    curl -fsS -X POST "http://127.0.0.1:${WORKER_PORT}/api/swarm/join-by-invite" \
      -H "Content-Type: application/json" \
      -d "{\"hubUrl\":\"${HOST_URL}\",\"invite\":\"${INVITE_TOKEN}\"}" >/dev/null 2>&1 \
      && echo "[OK] Đã gửi yêu cầu pair tới Host." \
      || echo "[!] Không gửi được join-by-invite — hãy mở http://127.0.0.1:${WORKER_PORT} để hoàn tất pair."
  fi
else
  echo "[!] Worker chưa phản hồi /api/health sau 20s — kiểm tra log: $LOG_DIR/worker.err.log"
fi

# 7. Print readiness summary (NEVER auto-edit /etc/sudoers.d/tunlink)
echo ""
echo "=== Kiểm tra macOS Readiness (/api/macos/readiness) ==="
if [ "$READY" -eq 1 ]; then
  curl -fsS "http://127.0.0.1:${WORKER_PORT}/api/macos/readiness" | "$NODE_BIN" -e '
    const fs = require("fs");
    let d = {};
    try { d = JSON.parse(fs.readFileSync(0, "utf8")); } catch {}
    const r = d.readiness || d;
    const items = Array.isArray(r.items) ? r.items : [];
    for (const it of items) {
      const icon = it.status === "ok" ? "✅" : "⚠️";
      console.log(`  ${icon} ${it.id}: ${it.detail || it.status}`);
    }
  ' 2>/dev/null || echo "  (Đọc readiness tại http://127.0.0.1:${WORKER_PORT}/api/macos/readiness)"
fi

echo ""
echo "=== Hướng dẫn cấp quyền nhạy cảm thủ công (chủ máy tự duyệt 1 lần) ==="
echo "  1) Sudoers NOPASSWD (nếu cần điều khiển nguồn/sleep từ xa):"
echo "     TMP_SUDO=\"\$(mktemp)\" && printf '%s ALL=(ALL) NOPASSWD: ALL\\n' \"\$(id -un)\" > \"\$TMP_SUDO\" && sudo visudo -cf \"\$TMP_SUDO\" && sudo install -o root -g wheel -m 0440 \"\$TMP_SUDO\" /etc/sudoers.d/tunlink && rm -f \"\$TMP_SUDO\""
echo "  2) System Settings (Sharing / Screen Sharing :5900 / Remote Login SSH :22):"
echo "     open \"x-apple.systempreferences:com.apple.Sharing-Settings.extension\""
echo "  3) System Settings (TCC: Accessibility, Screen Recording, Full Disk Access):"
echo "     open \"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility\""
echo "     open \"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture\""
echo "     open \"x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles\""
echo "============================================================"
