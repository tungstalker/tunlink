#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK_ONLY=0
if [[ "${1:-}" == "--check" || "${1:-}" == "--dry-run" ]]; then
  CHECK_ONLY=1
fi

IS_CLOUD=0
if [[ -d "/home/antigravity" || -n "${CI:-}" || -n "${ANTIGRAVITY_ENV:-}" || ! -d "/run/systemd/system" ]]; then
  IS_CLOUD=1
fi

echo "=== TunLink Environment Setup ($([[ $IS_CLOUD -eq 1 ]] && echo 'Cloud / Sandbox' || echo 'Local Ubuntu')) ==="
echo "Workspace: $APP_DIR"

# 1. Ensure executable bits on repo shell scripts
for f in \
  "$APP_DIR/start-tunlink.sh" \
  "$APP_DIR/update-tunlink.sh" \
  "$APP_DIR/setup-ubuntu.sh" \
  "$APP_DIR/scripts/env-setup.sh" \
  "$APP_DIR/mobile/build-apk.sh" \
  "$APP_DIR/mobile/provision-android-adb.sh"
do
  if [[ -f "$f" ]]; then
    chmod +x "$f" || true
  fi
done

# 2. Check / install Node.js 20+
if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js not found."
  if [[ $CHECK_ONLY -eq 0 ]] && command -v apt-get >/dev/null 2>&1 && [[ "$(id -u)" -eq 0 ]]; then
    apt-get update -qq
    apt-get install -y -qq curl ca-certificates gnupg
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
    apt-get install -y -qq nodejs
  elif [[ $CHECK_ONLY -eq 0 ]] && command -v apt-get >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    sudo apt-get install -y -qq nodejs
  else
    echo "[!] Please install Node.js 20+ manually before starting TunLink."
    exit 1
  fi
fi

NODE_VER="$(node -v)"
NODE_MAJOR="$(echo "$NODE_VER" | sed -E 's/^v([0-9]+).*/\1/')"
echo "[OK] Node.js: $NODE_VER"
if [[ "${NODE_MAJOR:-0}" -lt 20 ]]; then
  echo "[!] Node.js >= 20 is recommended (current: $NODE_VER)."
fi

# 3. Desktop Ubuntu remote/clipboard/FreeRDP/Xvfb/GRD/WinPR helpers (skip cleanly in cloud/rootless sandboxes)
if [[ $IS_CLOUD -eq 0 && $CHECK_ONLY -eq 0 ]] && command -v apt-get >/dev/null 2>&1; then
  MISSING_PKGS=()
  for pkg in scrot xdotool xclip; do
    if ! command -v "$pkg" >/dev/null 2>&1; then
      MISSING_PKGS+=("$pkg")
    fi
  done
  if ! command -v Xvfb >/dev/null 2>&1; then
    MISSING_PKGS+=("xvfb")
  fi
  if ! command -v grdctl >/dev/null 2>&1; then
    MISSING_PKGS+=("gnome-remote-desktop")
  fi
  NEED_FREERDP=0
  if ! command -v xfreerdp3 >/dev/null 2>&1 && ! command -v xfreerdp >/dev/null 2>&1; then
    NEED_FREERDP=1
  fi
  NEED_WINPR=0
  if ! command -v winpr-makecert >/dev/null 2>&1 && ! command -v winpr-makecert3 >/dev/null 2>&1; then
    NEED_WINPR=1
  fi
  if [[ ${#MISSING_PKGS[@]} -gt 0 || $NEED_FREERDP -eq 1 || $NEED_WINPR -eq 1 ]]; then
    if [[ "$(id -u)" -eq 0 ]]; then
      apt-get update -qq || true
      [[ ${#MISSING_PKGS[@]} -gt 0 ]] && apt-get install -y -qq "${MISSING_PKGS[@]}" || true
      [[ $NEED_FREERDP -eq 1 ]] && (apt-get install -y -qq freerdp3-x11 || apt-get install -y -qq freerdp2-x11) || true
      [[ $NEED_WINPR -eq 1 ]] && (apt-get install -y -qq winpr3-utils || apt-get install -y -qq libwinpr3-tools || apt-get install -y -qq winpr-utils) || true
    elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo apt-get update -qq || true
      [[ ${#MISSING_PKGS[@]} -gt 0 ]] && sudo apt-get install -y -qq "${MISSING_PKGS[@]}" || true
      [[ $NEED_FREERDP -eq 1 ]] && (sudo apt-get install -y -qq freerdp3-x11 || sudo apt-get install -y -qq freerdp2-x11) || true
      [[ $NEED_WINPR -eq 1 ]] && (sudo apt-get install -y -qq winpr3-utils || sudo apt-get install -y -qq libwinpr3-tools || sudo apt-get install -y -qq winpr-utils) || true
    else
      echo "[INFO] Optional desktop packages (${MISSING_PKGS[*]}$([[ $NEED_FREERDP -eq 1 ]] && echo ' freerdp3-x11')$([[ $NEED_WINPR -eq 1 ]] && echo ' winpr-utils')) not installed (no passwordless sudo)."
    fi
  fi
fi

# 4. Report optional runtime tools (zero npm dependencies required)
echo "--- Optional Tools ---"
for tool in git npm python3 adb ollama cloudflared scrot xdotool xclip xfreerdp3 xfreerdp Xvfb grdctl winpr-makecert; do
  if command -v "$tool" >/dev/null 2>&1; then
    echo "  [OK] $tool -> $(command -v "$tool")"
  else
    echo "  [--] $tool (not installed)"
  fi
done

# 5. Ensure data directory exists & syntax-check core entrypoint
mkdir -p "$APP_DIR/data"
node --check "$APP_DIR/src/server.mjs"
echo "[OK] Syntax check passed: src/server.mjs"
echo "=== Setup Complete ==="
