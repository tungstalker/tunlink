#!/usr/bin/env bash
# Install official ggml-org/llama.cpp `llama-server` binary into ~/.tunlink/bin/
# Supports Ubuntu/Linux (CUDA if nvidia-smi present, else CPU) and macOS (Metal).
set -euo pipefail

BIN_DIR="${TUNLINK_BIN_DIR:-$HOME/.tunlink/bin}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$BIN_DIR"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$OS" in
  Darwin)
    if [[ "$ARCH" == "arm64" ]]; then
      ASSET_MATCH="bin-macos-arm64"
      BACKEND="metal-arm64"
    else
      ASSET_MATCH="bin-macos-x64"
      BACKEND="metal-x64"
    fi
    ;;
  Linux)
    if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then
      ASSET_MATCH="bin-ubuntu-cuda"
      BACKEND="cuda"
    else
      ASSET_MATCH="bin-ubuntu-x64"
      BACKEND="cpu"
    fi
    ;;
  *)
    echo "[ERROR] Unsupported OS: $OS (use install-llama-server.ps1 on Windows)" >&2
    exit 1
    ;;
esac

if [[ -n "${LLAMA_TAG:-}" ]]; then
  API_URL="https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/${LLAMA_TAG}"
else
  API_URL="https://api.github.com/repos/ggml-org/llama.cpp/releases/latest"
fi

echo "[TunLink Built-In] Fetching official llama.cpp release metadata ($BACKEND)..."
ASSET_URL="$(curl -fsSL "$API_URL" | python3 - "$ASSET_MATCH" "$BACKEND" <<'PY'
import json, sys
match_key, backend = sys.argv[1], sys.argv[2]
data = json.load(sys.stdin)
assets = data.get("assets", [])
def pick(substr):
    for a in assets:
        name = a.get("name", "").lower()
        if substr in name and (name.endswith(".tar.gz") or name.endswith(".zip")):
            return a.get("browser_download_url", "")
    return ""
url = pick(match_key)
if not url and backend == "cuda":
    url = pick("bin-ubuntu-x64")
if not url:
    sys.exit("No matching llama.cpp release asset found for " + match_key)
print(url)
PY
)"

ARCHIVE="$TMP_DIR/llama-release"
case "$ASSET_URL" in
  *.tar.gz) ARCHIVE="$ARCHIVE.tar.gz" ;;
  *.zip) ARCHIVE="$ARCHIVE.zip" ;;
esac

echo "[TunLink Built-In] Downloading $ASSET_URL ..."
curl -fL --progress-bar "$ASSET_URL" -o "$ARCHIVE"

EXTRACT_DIR="$TMP_DIR/extract"
mkdir -p "$EXTRACT_DIR"
if [[ "$ARCHIVE" == *.tar.gz ]]; then
  tar -xzf "$ARCHIVE" -C "$EXTRACT_DIR"
else
  unzip -q "$ARCHIVE" -d "$EXTRACT_DIR"
fi

FOUND_BIN="$(find "$EXTRACT_DIR" -type f -name 'llama-server' | head -n 1)"
if [[ -z "$FOUND_BIN" ]]; then
  echo "[ERROR] llama-server binary not found inside archive" >&2
  exit 1
fi

FOUND_DIR="$(dirname "$FOUND_BIN")"
cp -f "$FOUND_BIN" "$BIN_DIR/llama-server"
chmod +x "$BIN_DIR/llama-server"
# Copy bundled shared libraries (.so* / .dylib*) when present
find "$FOUND_DIR" -maxdepth 1 \( -name '*.so*' -o -name '*.dylib*' \) -exec cp -f {} "$BIN_DIR/" \;

echo "[TunLink Built-In] Installed to $BIN_DIR/llama-server"
"$BIN_DIR/llama-server" --version 2>&1 | head -n 3 || true
