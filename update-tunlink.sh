#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
echo "Dang cap nhat TunLink tu GitHub..."
git pull --ff-only

echo "Dang kiem tra preflight cu phap truoc khi restart..."
node --check src/server.mjs && node --check src/launcher.mjs

if systemctl --user is-active --quiet tunlink.service 2>/dev/null; then
  echo "Dang khoi dong lai service tunlink..."
  systemctl --user restart tunlink.service
  echo "[OK] Da cap nhat va khoi dong lai TunLink!"
else
  echo "[OK] Da cap nhat xong! Chay ./start-tunlink.sh de khoi dong."
fi
