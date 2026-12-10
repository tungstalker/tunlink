#!/usr/bin/env bash
set -euo pipefail

STRATA_PORT="${STRATA_PORT:-11435}"
STRATA_ACCESS="${STRATA_ACCESS:-lan}"
STRATA_EXTRA_ARGS="${STRATA_EXTRA_ARGS:-}"
STRATA_AUTOSTART="${STRATA_AUTOSTART:-0}"
CHECK_ONLY=0

if [[ "${1:-}" == "--check" || "${1:-}" == "--dry-run" ]]; then
  CHECK_ONLY=1
fi

export PATH="$HOME/.local/bin:$HOME/.strata/bin:/usr/local/bin:$PATH"

echo "=== TunLink Strata AI Setup (Port: ${STRATA_PORT}, Access: ${STRATA_ACCESS}) ==="
if [[ "$STRATA_PORT" == "11434" ]]; then
  echo "[!] Port 11434 is reserved for Ollama. Please use another port (default: 11435)."
  exit 1
fi

if [[ $CHECK_ONLY -eq 1 ]]; then
  echo "[CHECK] Installer URL: https://github.com/Niko1221/Strata/releases/latest/download/install.sh"
  echo "[CHECK] Target service: strata launch --access ${STRATA_ACCESS} --port ${STRATA_PORT}"
  if command -v strata >/dev/null 2>&1; then
    echo "[OK] strata binary found: $(command -v strata)"
  else
    echo "[INFO] strata binary not yet installed"
  fi
  exit 0
fi

if ! command -v strata >/dev/null 2>&1; then
  echo "[*] Installing Strata AI from GitHub Releases..."
  curl -fsSL https://github.com/Niko1221/Strata/releases/latest/download/install.sh | sh
  export PATH="$HOME/.local/bin:$HOME/.strata/bin:/usr/local/bin:$PATH"
fi

STRATA_BIN="$(command -v strata || true)"
if [[ -z "$STRATA_BIN" ]]; then
  for cand in "$HOME/.local/bin/strata" "$HOME/.strata/bin/strata" "/usr/local/bin/strata"; do
    if [[ -x "$cand" ]]; then
      STRATA_BIN="$cand"
      break
    fi
  done
fi

if [[ -z "$STRATA_BIN" ]]; then
  echo "[!] Failed to locate strata binary after installation."
  exit 1
fi
echo "[OK] Strata binary: $STRATA_BIN"

mkdir -p "$HOME/.strata"
SUBCMD="launch"
if ! "$STRATA_BIN" launch --help >/dev/null 2>&1 && "$STRATA_BIN" serve --help >/dev/null 2>&1; then
  SUBCMD="serve"
fi

if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  SERVICE_DIR="$HOME/.config/systemd/user"
  mkdir -p "$SERVICE_DIR"
  cat > "$SERVICE_DIR/strata.service" <<EOF
[Unit]
Description=Strata AI Local Inference Service (TunLink Port ${STRATA_PORT})
After=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
TimeoutStartSec=900
KillMode=control-group
ExecStart=${STRATA_BIN} ${SUBCMD} --access ${STRATA_ACCESS} --port ${STRATA_PORT} --no-tui ${STRATA_EXTRA_ARGS}
ExecStop=${STRATA_BIN} launch --stop
Environment=PATH=$HOME/.local/bin:$HOME/.strata/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  if [[ "$STRATA_AUTOSTART" == "1" ]]; then
    systemctl --user enable --now strata.service
    echo "[OK] Enabled & started systemd user service: strata.service (autostart ON)"
  else
    systemctl --user disable strata.service >/dev/null 2>&1 || true
    systemctl --user start --no-block strata.service
    echo "[OK] Started systemd user service: strata.service (autostart OFF — controlled by TunLink)"
  fi
else
  if pgrep -f "${STRATA_BIN}.*--port ${STRATA_PORT}" >/dev/null 2>&1; then
    echo "[OK] Strata already running on port ${STRATA_PORT}."
  else
    # shellcheck disable=SC2086
    nohup "$STRATA_BIN" "$SUBCMD" --access "$STRATA_ACCESS" --port "$STRATA_PORT" $STRATA_EXTRA_ARGS > "$HOME/.strata/strata.log" 2>&1 &
    echo "[OK] Started Strata background process (log: $HOME/.strata/strata.log)"
  fi
fi

# Verify HTTP reachability (with up to 8s wait)
REACHABLE=0
for _ in 1 2 3 4 5 6 7 8; do
  if curl -fsS --max-time 2 "http://127.0.0.1:${STRATA_PORT}/v1/models" >/dev/null 2>&1 || \
     curl -fsS --max-time 2 "http://127.0.0.1:${STRATA_PORT}/health" >/dev/null 2>&1; then
    REACHABLE=1
    break
  fi
  sleep 1
done

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
if [[ $REACHABLE -eq 1 ]]; then
  echo "[OK] Strata AI reachable at: http://127.0.0.1:${STRATA_PORT}/v1 (LAN: http://${LAN_IP}:${STRATA_PORT}/v1)"
else
  echo "[WARN] Strata service launched but /v1/models did not respond yet on :${STRATA_PORT} (may still be loading model)."
fi
