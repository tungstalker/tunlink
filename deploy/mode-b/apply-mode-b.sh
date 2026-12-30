#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HDD_MOUNT="/media/tun/HDD 2TB"
MODEL_ROOT="${HDD_MOUNT}/ModelAI-HDD-27122026"
SYSTEMD_DIR="/etc/systemd/system"

UNITS=(
  "tunlink-ollama-gpu0.service"
  "tunlink-ollama-gpu1.service"
  "tunlink-comfyui-gpu0.service"
  "tunlink-faster-whisper-gpu1.service"
  "tunlink-tts-gpu1.service"
)

CORE_UNITS=(
  "tunlink-ollama-gpu0.service"
  "tunlink-ollama-gpu1.service"
)

OPTIONAL_UNITS=(
  "tunlink-comfyui-gpu0.service"
  "tunlink-faster-whisper-gpu1.service"
  "tunlink-tts-gpu1.service"
)

# ── 1. Must be root ───────────────────────────────────────────────────
if [[ $EUID -ne 0 ]]; then
  echo "ERROR: This script must be run as root (EUID 0)." >&2
  exit 1
fi

# ── 2. Verify HDD is mounted ──────────────────────────────────────────
if ! mountpoint -q "$HDD_MOUNT"; then
  echo "ERROR: ${HDD_MOUNT} is not mounted. Aborting." >&2
  exit 1
fi

echo "HDD mountpoint verified: ${HDD_MOUNT}"

# ── 3. Stop and disable legacy ollama.service if present ─────────────
if systemctl cat ollama.service >/dev/null 2>&1 || systemctl is-active --quiet ollama.service 2>/dev/null; then
  echo "Found legacy ollama.service – stopping and disabling..."
  systemctl stop ollama.service 2>/dev/null || true
  systemctl disable ollama.service 2>/dev/null || true
  echo "Legacy ollama.service stopped and disabled."
fi

# ── 4. Copy all 5 units to systemd directory ─────────────────────────
echo ""
echo "=== Installing systemd units ==="
for unit in "${UNITS[@]}"; do
  src="${SCRIPT_DIR}/${unit}"
  if [[ ! -f "$src" ]]; then
    echo "ERROR: Source unit file not found: ${src}" >&2
    exit 1
  fi
  cp -f "$src" "${SYSTEMD_DIR}/${unit}"
  echo "  Copied ${unit}"
done

# ── 5. Reload systemd ─────────────────────────────────────────────────
echo ""
echo "=== Reloading systemd daemon ==="
systemctl daemon-reload
echo "daemon-reload complete."

# ── 6. Enable and start core units ────────────────────────────────────
echo ""
echo "=== Enabling and starting core units ==="
for unit in "${CORE_UNITS[@]}"; do
  echo "  Enabling ${unit}..."
  systemctl enable "$unit" 2>/dev/null || true
  echo "  Starting ${unit}..."
  systemctl restart "$unit"
  echo "  ${unit} started."
done

# ── 7. Enable optional units; start only if their ConditionPathExists ─
echo ""
echo "=== Enabling and starting optional units ==="
for unit in "${OPTIONAL_UNITS[@]}"; do
  echo "  Enabling ${unit}..."
  systemctl enable "$unit" 2>/dev/null || true

  # Extract ConditionPathExists from the unit file
  cond_path=$(grep -oP '^ConditionPathExists=\K.+' "${SYSTEMD_DIR}/${unit}" 2>/dev/null || true)

  if [[ -n "$cond_path" ]]; then
    if [[ -e "$cond_path" ]]; then
      echo "  Condition met (${cond_path}) – starting ${unit}..."
      systemctl restart "$unit"
      echo "  ${unit} started."
    else
      echo "  Condition not met (${cond_path} missing) – skipping ${unit}."
    fi
  else
    echo "  No ConditionPathExists – starting ${unit}..."
    systemctl restart "$unit"
    echo "  ${unit} started."
  fi
done

# ── 8. Wait up to 20s for core ports ─────────────────────────────────
echo ""
echo "=== Waiting for core Ollama ports ==="

DEADLINE=$((SECONDS + 20))
PORTS_READY=0

while (( SECONDS < DEADLINE )); do
  ALL_UP=true
  for port in 11434 11435; do
    if ! curl -sf "http://127.0.0.1:${port}/api/tags" >/dev/null 2>&1; then
      ALL_UP=false
      break
    fi
  done
  if $ALL_UP; then
    echo "Both Ollama ports are responding."
    PORTS_READY=1
    break
  fi
  sleep 1
done

if [[ $PORTS_READY -ne 1 ]]; then
  echo "WARNING: Timed out waiting for Ollama ports (11434, 11435)." >&2
fi

# ── 9. Run verification ──────────────────────────────────────────────
echo ""
echo "=== Running verification ==="
VERIFY_SCRIPT="${SCRIPT_DIR}/verify-mode-b.sh"

if [[ ! -x "$VERIFY_SCRIPT" ]]; then
  chmod +x "$VERIFY_SCRIPT"
fi

"$VERIFY_SCRIPT"

echo ""
echo "=== Mode B apply complete ==="
