#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TAURI_DIR="$SCRIPT_DIR/src-tauri"
DIST_DIR="$SCRIPT_DIR/dist"
BUILD_DIR="$SCRIPT_DIR/build/macos"
APP_BUNDLE="$DIST_DIR/TunLink.app"

VERSION="$(node -e "console.log(require('$ROOT_DIR/package.json').version)" 2>/dev/null || echo '5.18.48')"

UNIVERSAL=0
FORCE_SWIFT=0
for arg in "$@"; do
  case "$arg" in
    --universal) UNIVERSAL=1 ;;
    --swift) FORCE_SWIFT=1 ;;
  esac
done

rm -rf "$BUILD_DIR" "$APP_BUNDLE"
mkdir -p "$DIST_DIR" "$BUILD_DIR" "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources/ui"

BIN_OUT="$APP_BUNDLE/Contents/MacOS/TunLink"

if [ "$FORCE_SWIFT" -eq 0 ] && command -v cargo >/dev/null 2>&1; then
  echo "=== 1/4 Building TunLink Desktop for macOS (Rust/Tao/Wry) v$VERSION ==="
  cd "$TAURI_DIR"
  if [ "$UNIVERSAL" -eq 1 ]; then
    rustup target add aarch64-apple-darwin x86_64-apple-darwin >/dev/null 2>&1 || true
    cargo build --release --target aarch64-apple-darwin
    cargo build --release --target x86_64-apple-darwin
    lipo -create \
      "$TAURI_DIR/target/aarch64-apple-darwin/release/tunlink-desktop" \
      "$TAURI_DIR/target/x86_64-apple-darwin/release/tunlink-desktop" \
      -output "$BIN_OUT"
  else
    cargo build --release
    cp -f "$TAURI_DIR/target/release/tunlink-desktop" "$BIN_OUT"
  fi
elif command -v swiftc >/dev/null 2>&1; then
  echo "=== 1/4 Building TunLink Desktop for macOS (Native Swift/WKWebView) v$VERSION ==="
  SWIFT_SRC="$SCRIPT_DIR/macos/TunLinkApp.swift"
  if [ "$UNIVERSAL" -eq 1 ]; then
    swiftc -O -target arm64-apple-macos12.0 "$SWIFT_SRC" -framework Cocoa -framework WebKit -o "$BUILD_DIR/TunLink-arm64"
    swiftc -O -target x86_64-apple-macos12.0 "$SWIFT_SRC" -framework Cocoa -framework WebKit -o "$BUILD_DIR/TunLink-x64"
    lipo -create "$BUILD_DIR/TunLink-arm64" "$BUILD_DIR/TunLink-x64" -output "$BIN_OUT"
  else
    swiftc -O "$SWIFT_SRC" -framework Cocoa -framework WebKit -o "$BIN_OUT"
  fi
else
  echo "[!] Cần Rust (cargo) hoặc Xcode Command Line Tools (swiftc) trên macOS để build TunLink.app"
  exit 1
fi
chmod 755 "$BIN_OUT"

echo "=== 2/4 Generating Info.plist, Bundling Agent & TunLink.icns ==="
sed "s/__APP_VERSION__/$VERSION/g" "$SCRIPT_DIR/macos/Info.plist.template" > "$APP_BUNDLE/Contents/Info.plist"
cp -f "$SCRIPT_DIR/ui/index.html" "$APP_BUNDLE/Contents/Resources/ui/index.html"

BUNDLE_AGENT_DIR="$APP_BUNDLE/Contents/Resources/tunlink"
rm -rf "$BUNDLE_AGENT_DIR"
mkdir -p "$BUNDLE_AGENT_DIR"
for f in package.json tools_manifest.json setup-macos.sh install-macos.sh start-tunlink.sh update-tunlink.sh uninstall-macos.sh; do
  if [ -f "$ROOT_DIR/$f" ]; then
    cp -f "$ROOT_DIR/$f" "$BUNDLE_AGENT_DIR/$f"
  fi
done
for d in src public hub ledger scripts; do
  if [ -d "$ROOT_DIR/$d" ]; then
    if command -v rsync >/dev/null 2>&1; then
      rsync -a \
        --exclude '.git' \
        --exclude 'data' \
        --exclude 'node_modules' \
        --exclude '*.bak' \
        --exclude '*.tmp' \
        --exclude '.env' \
        --exclude 'desktop/dist' \
        --exclude 'desktop/build' \
        "$ROOT_DIR/$d" "$BUNDLE_AGENT_DIR/"
    else
      cp -R "$ROOT_DIR/$d" "$BUNDLE_AGENT_DIR/$d"
      find "$BUNDLE_AGENT_DIR/$d" \( -name '*.bak' -o -name '*.tmp' -o -name '.env' \) -delete 2>/dev/null || true
    fi
  fi
done
chmod +x "$BUNDLE_AGENT_DIR/setup-macos.sh" "$BUNDLE_AGENT_DIR/install-macos.sh" "$BUNDLE_AGENT_DIR/start-tunlink.sh" "$BUNDLE_AGENT_DIR/update-tunlink.sh" "$BUNDLE_AGENT_DIR/uninstall-macos.sh" 2>/dev/null || true
if [ ! -f "$BUNDLE_AGENT_DIR/src/launcher.mjs" ]; then
  echo "[!] Thiếu src/launcher.mjs trong $BUNDLE_AGENT_DIR — hủy đóng gói TunLink.app"
  exit 1
fi

ICON_PNG="$TAURI_DIR/icons/icon.png"
if [ -f "$ICON_PNG" ] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET="$BUILD_DIR/TunLink.iconset"
  mkdir -p "$ICONSET"
  sips -z 16 16     "$ICON_PNG" --out "$ICONSET/icon_16x16.png" >/dev/null
  sips -z 32 32     "$ICON_PNG" --out "$ICONSET/icon_16x16@2x.png" >/dev/null
  sips -z 32 32     "$ICON_PNG" --out "$ICONSET/icon_32x32.png" >/dev/null
  sips -z 64 64     "$ICON_PNG" --out "$ICONSET/icon_32x32@2x.png" >/dev/null
  sips -z 128 128   "$ICON_PNG" --out "$ICONSET/icon_128x128.png" >/dev/null
  sips -z 256 256   "$ICON_PNG" --out "$ICONSET/icon_128x128@2x.png" >/dev/null
  sips -z 256 256   "$ICON_PNG" --out "$ICONSET/icon_256x256.png" >/dev/null
  sips -z 512 512   "$ICON_PNG" --out "$ICONSET/icon_256x256@2x.png" >/dev/null
  iconutil -c icns "$ICONSET" -o "$APP_BUNDLE/Contents/Resources/TunLink.icns"
fi

if command -v codesign >/dev/null 2>&1; then
  echo "=== 3/4 Inside-out signing TunLink.app (no --deep) ==="
  # Sign nested libraries/frameworks/helpers/apps first (inside-out)
  for sub in Frameworks PlugIns Helpers XPCServices; do
    if [ -d "$APP_BUNDLE/Contents/$sub" ]; then
      find "$APP_BUNDLE/Contents/$sub" \( -name '*.dylib' -o -name '*.so' \) -type f | while IFS= read -r item; do
        codesign --force --sign - "$item"
      done
      find "$APP_BUNDLE/Contents/$sub" -depth -maxdepth 2 \( -name '*.framework' -o -name '*.xpc' -o -name '*.app' \) | while IFS= read -r item; do
        codesign --force --sign - "$item"
      done
    fi
  done
  codesign --force --sign - "$BIN_OUT"
  codesign --force --sign - "$APP_BUNDLE"
  codesign --verify --strict --verbose=2 "$APP_BUNDLE"
  echo "[OK] Architecture: $(lipo -archs "$BIN_OUT" 2>/dev/null || file "$BIN_OUT")"
fi

echo "=== 4/4 Packaging DMG & ZIP ==="
ZIP_OUT="$DIST_DIR/TunLink-Desktop-macos-universal.zip"
DMG_OUT="$DIST_DIR/TunLink-Desktop-macos-universal.dmg"
rm -f "$ZIP_OUT" "$DMG_OUT"

if command -v ditto >/dev/null 2>&1; then
  ditto -c -k --sequesterRsrc --keepParent "$APP_BUNDLE" "$ZIP_OUT"
fi

if command -v hdiutil >/dev/null 2>&1; then
  DMG_STAGE="$BUILD_DIR/dmg"
  mkdir -p "$DMG_STAGE"
  cp -R "$APP_BUNDLE" "$DMG_STAGE/TunLink.app"
  ln -s /Applications "$DMG_STAGE/Applications"
  hdiutil create -volname "TunLink" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_OUT"
fi

rm -rf "$BUILD_DIR"
echo "✅ macOS Desktop build complete: $APP_BUNDLE"
ls -lh "$DIST_DIR"
