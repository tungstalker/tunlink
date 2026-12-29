#!/usr/bin/env bash
set -euo pipefail

# TunLink All-in-One macOS Installer (Apple Silicon M1-M4 & Intel)
# Runs seamlessly via:
#   bash -c "$(curl -fsSL https://<host>/download/macos)"
#   curl -fsSL https://<host>/download/macos | bash
#   bash install-macos.sh [--no-admin] [--full-control] [--host <url>]

REPO_URL="https://github.com/tungstalker/tunlink.git"
REPO_ZIP_URL="https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip"
ADMIN_MODE="${TUNLINK_FULL_CONTROL:-1}"
BOOTSTRAP_HOST="${TUNLINK_BOOTSTRAP_HOST:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --no-admin) ADMIN_MODE=0 ;;
    --full-control) ADMIN_MODE=1 ;;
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

if [ "$(uname -s)" != "Darwin" ]; then
  echo "[!] Trình cài đặt này chỉ dành cho macOS."
  exit 1
fi

REAL_USER="${SUDO_USER:-$(id -un)}"
if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
  REAL_HOME="$(dscl . -read "/Users/$REAL_USER" NFSHomeDirectory 2>/dev/null | awk '{print $2}' || true)"
  if [ -z "$REAL_HOME" ] || [ ! -d "$REAL_HOME" ]; then
    REAL_HOME="$(eval echo "~$REAL_USER" 2>/dev/null || echo "$HOME")"
  fi
else
  REAL_HOME="$HOME"
fi
TARGET_DIR="$REAL_HOME/TunLink"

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

echo "============================================================"
echo "  🍎 TunLink — Cài đặt trọn gói cho macOS (All-in-One)"
echo "============================================================"
echo "  Người dùng : $REAL_USER ($REAL_HOME)"
echo "  Thư mục    : $TARGET_DIR"
[ -n "$BOOTSTRAP_HOST" ] && echo "  Host Swarm : $BOOTSTRAP_HOST"
echo ""

# 1. Hỏi mật khẩu Admin (sudo) 1 lần ngay từ đầu + giữ phiên sudo hoạt động
HAVE_SUDO=0
if [ "$ADMIN_MODE" = "1" ]; then
  if [ "$(id -u)" -eq 0 ]; then
    HAVE_SUDO=1
    echo "[OK] Đang chạy với quyền root/Admin."
  elif sudo -n true 2>/dev/null; then
    HAVE_SUDO=1
    echo "[OK] Đã có quyền Admin (sudo NOPASSWD)."
  elif [ "${TUNLINK_NO_PROMPT:-0}" != "1" ] && [ -r /dev/tty ]; then
    echo "[*] Nhập mật khẩu máy Mac 1 lần ngay từ đầu để cấp quyền Admin trọn gói"
    echo "    (cài Node.js 20 LTS, /Applications/TunLink.app, mở Firewall & Auto-Update nền):"
    if sudo -v </dev/tty; then
      HAVE_SUDO=1
      echo "[OK] Đã xác thực quyền Admin."
    else
      echo "[!] Bỏ qua/không xác thực được quyền Admin — tiếp tục cài ở chế độ người dùng."
    fi
  fi
fi

if [ "$HAVE_SUDO" = "1" ] && [ "$(id -u)" -ne 0 ]; then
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

# 2. Tìm hoặc tự động cài Node.js 20 LTS (ưu tiên tarball chính thức nodejs.org, không cần chờ Homebrew)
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
  local raw_arch arch
  raw_arch="$(uname -m)"
  if [ "$raw_arch" = "arm64" ]; then
    arch="arm64"
  else
    arch="x64"
  fi
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  echo "[*] Đang tự động tải Node.js 20 LTS (darwin-$arch) từ nodejs.org..."
  local sums_url="https://nodejs.org/dist/latest-v20.x/SHASUMS256.txt"
  local sums_file="$TMP_DIR/SHASUMS256.txt"
  curl -fsSL --retry 2 --connect-timeout 15 --max-time 60 -o "$sums_file" "$sums_url"
  local line expected_sha tarball_name
  line="$(grep -E "node-v20\.[0-9]+\.[0-9]+-darwin-${arch}\.tar\.gz$" "$sums_file" | head -n 1 || true)"
  if [ -z "$line" ]; then
    echo "[!] Không tìm thấy gói Node.js 20 LTS cho darwin-$arch trong SHASUMS256.txt"
    return 1
  fi
  expected_sha="$(printf '%s' "$line" | awk '{print $1}')"
  tarball_name="$(printf '%s' "$line" | awk '{print $2}')"
  local tarball_url="https://nodejs.org/dist/latest-v20.x/$tarball_name"
  local tarball_path="$TMP_DIR/$tarball_name"
  curl -fsSL --retry 2 --connect-timeout 15 --max-time 300 -o "$tarball_path" "$tarball_url"
  if command -v shasum >/dev/null 2>&1; then
    local actual_sha
    actual_sha="$(shasum -a 256 "$tarball_path" | awk '{print $1}')"
    if [ "$actual_sha" != "$expected_sha" ]; then
      echo "[!] Sai checksum SHA256 cho $tarball_name (expected $expected_sha, got $actual_sha)"
      return 1
    fi
    echo "[OK] Đã xác minh SHA256 cho $tarball_name"
  fi

  local extract_root="$TMP_DIR/node-extract"
  mkdir -p "$extract_root"
  tar -xzf "$tarball_path" -C "$extract_root"
  local extracted_dir
  extracted_dir="$(find "$extract_root" -maxdepth 1 -type d -name 'node-v20*' | head -n 1 || true)"
  if [ -z "$extracted_dir" ] || [ ! -x "$extracted_dir/bin/node" ]; then
    echo "[!] Giải nén Node.js thất bại."
    return 1
  fi

  if [ "$HAVE_SUDO" = "1" ] || [ "$(id -u)" -eq 0 ]; then
    echo "[*] Cài Node.js 20 LTS vào /usr/local/lib/tunlink-node..."
    sudo mkdir -p /usr/local/lib /usr/local/bin
    sudo rm -rf /usr/local/lib/tunlink-node
    sudo mv "$extracted_dir" /usr/local/lib/tunlink-node
    sudo ln -sf /usr/local/lib/tunlink-node/bin/node /usr/local/bin/node
    sudo ln -sf /usr/local/lib/tunlink-node/bin/npm /usr/local/bin/npm
    sudo ln -sf /usr/local/lib/tunlink-node/bin/npx /usr/local/bin/npx
    export PATH="/usr/local/bin:$PATH"
  else
    echo "[*] Cài Node.js 20 LTS vào $REAL_HOME/.tunlink/node..."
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
  echo "[!] Không thể tự cài Node.js 20 LTS. Vui lòng kiểm tra mạng hoặc tải từ https://nodejs.org"
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:$REAL_HOME/.tunlink/node/bin:$PATH"
echo "[OK] Node.js: $("$NODE_BIN" -v) ($NODE_BIN)"

# 3. Kiểm tra git thật (KHÔNG gọi /usr/bin/git stub khi chưa cài Xcode CLT để tránh popup)
find_real_git() {
  local g
  for g in /opt/homebrew/bin/git /usr/local/bin/git /Library/Developer/CommandLineTools/usr/bin/git /Applications/Xcode.app/Contents/Developer/usr/bin/git; do
    if [ -x "$g" ]; then
      printf '%s' "$g"
      return 0
    fi
  done
  if xcode-select -p >/dev/null 2>&1 && command -v git >/dev/null 2>&1; then
    command -v git
    return 0
  fi
  return 1
}

GIT_BIN="$(find_real_git || true)"
if [ -z "$GIT_BIN" ] && command -v brew >/dev/null 2>&1; then
  echo "[*] Đang thử cài git qua Homebrew..."
  run_as_real_user brew install git >/dev/null 2>&1 || true
  GIT_BIN="$(find_real_git || true)"
fi

# 4. Tải hoặc cập nhật mã nguồn TunLink vào ~/TunLink (có fallback ZIP bằng ditto nếu chưa có git)
if [ -n "$GIT_BIN" ]; then
  echo "[OK] Git: $("$GIT_BIN" --version) ($GIT_BIN)"
  if [ -d "$TARGET_DIR/.git" ]; then
    echo "[*] Đang cập nhật mã nguồn hiện có tại $TARGET_DIR..."
    if run_as_real_user "$GIT_BIN" -C "$TARGET_DIR" fetch --depth 1 origin main; then
      run_as_real_user "$GIT_BIN" -C "$TARGET_DIR" reset --hard FETCH_HEAD
    else
      run_as_real_user "$GIT_BIN" -C "$TARGET_DIR" pull --ff-only || true
    fi
  else
    if [ -d "$TARGET_DIR" ] && [ -d "$TARGET_DIR/data" ]; then
      echo "[*] Phát hiện thư mục TunLink đã có data/ nhưng chưa có .git — tải bản mới & giữ nguyên data/..."
      GIT_BIN=""
    else
      echo "[*] Đang clone TunLink vào $TARGET_DIR..."
      run_as_real_user "$GIT_BIN" clone --depth 1 "$REPO_URL" "$TARGET_DIR"
    fi
  fi
fi

if [ -z "$GIT_BIN" ]; then
  echo "[*] Chưa có Git trên máy — tải gói mã nguồn ZIP từ GitHub bằng curl + ditto..."
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  SRC_ZIP="$TMP_DIR/tunlink-main.zip"
  SRC_EXT="$TMP_DIR/tunlink-src"
  mkdir -p "$SRC_EXT" "$TARGET_DIR"
  curl -fsSL --retry 2 --connect-timeout 15 --max-time 180 -o "$SRC_ZIP" "$REPO_ZIP_URL"
  ditto -x -k "$SRC_ZIP" "$SRC_EXT"
  UNPACKED="$(find "$SRC_EXT" -mindepth 1 -maxdepth 1 -type d -iname 'tunlink-*' | head -n 1 || true)"
  if [ -z "$UNPACKED" ]; then
    UNPACKED="$(find "$SRC_EXT" -mindepth 1 -maxdepth 1 -type d | head -n 1 || true)"
  fi
  if [ -z "$UNPACKED" ] || [ ! -f "$UNPACKED/setup-macos.sh" ]; then
    echo "[!] Không giải nén được gói mã nguồn TunLink."
    exit 1
  fi
  if [ -d "$TARGET_DIR/data" ]; then
    rsync -a --exclude 'data' --exclude '.env' --exclude 'node_modules' "$UNPACKED/" "$TARGET_DIR/" 2>/dev/null || {
      cp -R "$UNPACKED/." "$TARGET_DIR/"
    }
  else
    cp -R "$UNPACKED/." "$TARGET_DIR/"
  fi
  if [ "$(id -u)" -eq 0 ] && [ "$REAL_USER" != "root" ]; then
    chown -R "$REAL_USER:staff" "$TARGET_DIR"
  fi
fi

# 5. Chạy setup-macos.sh trọn gói (cài LaunchAgent, sudoers, TunLink.app, tự mở & kiểm tra health)
export TUNLINK_FULL_CONTROL="$ADMIN_MODE"
export TUNLINK_BOOTSTRAP_HOST="$BOOTSTRAP_HOST"
export TUNLINK_INSTALLER_ACTIVE=1
export TUNLINK_NODE_BIN="$NODE_BIN"
chmod +x "$TARGET_DIR/install-macos.sh" "$TARGET_DIR/setup-macos.sh" "$TARGET_DIR/uninstall-macos.sh" "$TARGET_DIR/update-tunlink.sh" "$TARGET_DIR/desktop/build-macos.sh" 2>/dev/null || true

cd "$TARGET_DIR"
if [ "$ADMIN_MODE" = "1" ]; then
  bash setup-macos.sh --full-control
else
  bash setup-macos.sh --no-admin
fi
