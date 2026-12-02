#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[Loi] May chua cai Node.js 18+. Cai nhanh tren Ubuntu:"
  echo "  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -"
  echo "  sudo apt-get install -y nodejs"
  exit 1
fi

echo "Dang khoi dong TunLink v2.2..."
exec node src/launcher.mjs
