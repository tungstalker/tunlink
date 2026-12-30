#!/usr/bin/env bash
set -euo pipefail

HDD_MOUNT="/media/tun/HDD 2TB"
MODEL_ROOT="${HDD_MOUNT}/ModelAI-HDD-27122026"
EXPECTED_OLLAMA_MODELS="${MODEL_ROOT}/ollama"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PASS=0
FAIL=0

ok()   { printf '[ OK ] %s\n' "$*"; PASS=$((PASS + 1)); }
err()  { printf '[FAIL] %s\n' "$*"; FAIL=$((FAIL + 1)); }

echo "=== 1. HDD mountpoint ==="
if mountpoint -q "$HDD_MOUNT"; then
  ok "$HDD_MOUNT is mounted"
else
  err "$HDD_MOUNT is NOT mounted"
  exit 1
fi

echo "=== 2. Split-GPU Ollama units, ports & env ==="
check_ollama_unit() {
  local unit="$1" port="$2" gpu="$3"
  if systemctl is-active --quiet "$unit"; then
    ok "$unit is active"
  else
    err "$unit is NOT active"
    return
  fi

  if curl -sf --max-time 3 "http://127.0.0.1:${port}/api/tags" >/dev/null; then
    ok "$unit responds on 127.0.0.1:${port}/api/tags"
  else
    err "$unit failed HTTP check on 127.0.0.1:${port}"
  fi

  local env_line
  env_line="$(systemctl show "$unit" -p Environment --value 2>/dev/null || true)"
  if [[ "$env_line" == *"CUDA_VISIBLE_DEVICES=${gpu}"* ]]; then
    ok "$unit pinned to CUDA_VISIBLE_DEVICES=${gpu}"
  else
    err "$unit missing CUDA_VISIBLE_DEVICES=${gpu} (got: ${env_line})"
  fi

  if [[ "$env_line" == *"OLLAMA_MODELS=${EXPECTED_OLLAMA_MODELS}"* ]]; then
    ok "$unit uses shared HDD OLLAMA_MODELS"
  else
    err "$unit does not point OLLAMA_MODELS to ${EXPECTED_OLLAMA_MODELS}"
  fi
}

check_ollama_unit "tunlink-ollama-gpu0.service" "11434" "0"
check_ollama_unit "tunlink-ollama-gpu1.service" "11435" "1"

if systemctl is-active --quiet ollama.service 2>/dev/null; then
  err "Legacy ollama.service is still active"
else
  ok "Legacy ollama.service is stopped"
fi

echo "=== 3. Optional split-GPU services ==="
for opt in "tunlink-comfyui-gpu0.service:8188" "tunlink-faster-whisper-gpu1.service:8001" "tunlink-tts-gpu1.service:8002"; do
  unit="${opt%%:*}"
  port="${opt##*:}"
  if systemctl is-active --quiet "$unit" 2>/dev/null; then
    ok "$unit is active (:${port})"
  else
    printf '[INFO] %s not active (optional, :%s)\n' "$unit" "$port"
  fi
done

echo "=== 4. probe-node.mjs fact sheet verification ==="
if node --input-type=module -e "
import { probeNodeFactSheet } from '${REPO_ROOT}/src/runtime/index.mjs';
const sheet = await probeNodeFactSheet({ force: true });
const gpu0 = sheet.compute_slots.find((s) => s.slot_id === 'gpu0');
const gpu1 = sheet.compute_slots.find((s) => s.slot_id === 'gpu1');
if (!gpu0 || !gpu1) { console.error('Missing gpu0 or gpu1 slot'); process.exit(1); }
console.log(JSON.stringify({ os: sheet.os, host_state: sheet.host_state, gpu0, gpu1 }));
if (!gpu0.engines.includes('ollama') || !gpu1.engines.includes('ollama')) {
  console.error('Both gpu0 and gpu1 must report ollama engine'); process.exit(1);
}
"; then
  ok "probe-node.mjs sees independent gpu0 and gpu1 with ollama engines"
else
  err "probe-node.mjs verification failed"
fi

echo "Results: ${PASS} passed, ${FAIL} failed"
[[ "$FAIL" -eq 0 ]]
