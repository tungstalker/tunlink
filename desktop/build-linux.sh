#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
TAURI_DIR="$SCRIPT_DIR/src-tauri"
DIST_DIR="$SCRIPT_DIR/dist"
STAGE_DIR="$SCRIPT_DIR/build/linux-pkg"

VERSION="$(node -e "console.log(require('$ROOT_DIR/package.json').version)" 2>/dev/null || echo '5.18.48')"
ARCH="$(dpkg --print-architecture 2>/dev/null || echo 'amd64')"

echo "=== 1/3 Building TunLink Desktop for Linux ($ARCH) v$VERSION ==="
cd "$TAURI_DIR"
cargo build --release

BIN_SRC="$TAURI_DIR/target/release/tunlink-desktop"
if [ ! -f "$BIN_SRC" ]; then
  echo "[!] Không tìm thấy binary đầu ra: $BIN_SRC"
  exit 1
fi

mkdir -p "$DIST_DIR"
BIN_DIST="$DIST_DIR/tunlink-desktop-linux"
cp -f "$BIN_SRC" "$BIN_DIST"
chmod 755 "$BIN_DIST"

echo "=== 2/3 Packaging TunLink-Desktop-linux-x86_64.tar.gz ==="
rm -rf "$STAGE_DIR"
TAR_ROOT="$STAGE_DIR/tunlink-desktop"
mkdir -p "$TAR_ROOT/icons"
cp -f "$BIN_DIST" "$TAR_ROOT/tunlink-desktop"
cp -f "$ROOT_DIR/public/logo.svg" "$TAR_ROOT/icons/tunlink.svg"
cp -f "$TAURI_DIR/icons/128x128.png" "$TAR_ROOT/icons/128x128.png"
cp -f "$TAURI_DIR/icons/icon.png" "$TAR_ROOT/icons/256x256.png"

cat > "$TAR_ROOT/install.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" \
  "$HOME/.local/share/icons/hicolor/scalable/apps" \
  "$HOME/.local/share/icons/hicolor/128x128/apps" \
  "$HOME/.local/share/icons/hicolor/256x256/apps"
cp -f "$HERE/tunlink-desktop" "$HOME/.local/bin/tunlink-desktop"
chmod 755 "$HOME/.local/bin/tunlink-desktop"
cp -f "$HERE/icons/tunlink.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/tunlink.svg"
cp -f "$HERE/icons/128x128.png" "$HOME/.local/share/icons/hicolor/128x128/apps/tunlink.png"
cp -f "$HERE/icons/256x256.png" "$HOME/.local/share/icons/hicolor/256x256/apps/tunlink.png"
cat > "$HOME/.local/share/applications/tunlink.desktop" <<EOD
[Desktop Entry]
Type=Application
Name=TunLink
GenericName=Multi-PC & AI Swarm Portal
Exec=$HOME/.local/bin/tunlink-desktop %u
Icon=tunlink
Terminal=false
StartupWMClass=tunlink-desktop
Categories=Network;Utility;Development;
EOD
echo "[OK] Installed to $HOME/.local/bin/tunlink-desktop"
EOF
chmod 755 "$TAR_ROOT/install.sh"

tar -C "$STAGE_DIR" -czf "$DIST_DIR/TunLink-Desktop-linux-x86_64.tar.gz" tunlink-desktop

echo "=== 3/3 Packaging TunLink-Desktop-$ARCH.deb ==="
DEB_ROOT="$STAGE_DIR/deb"
mkdir -p "$DEB_ROOT/DEBIAN" \
  "$DEB_ROOT/usr/bin" \
  "$DEB_ROOT/usr/share/applications" \
  "$DEB_ROOT/usr/share/icons/hicolor/128x128/apps" \
  "$DEB_ROOT/usr/share/icons/hicolor/256x256/apps" \
  "$DEB_ROOT/usr/share/icons/hicolor/scalable/apps"

cp -f "$BIN_DIST" "$DEB_ROOT/usr/bin/tunlink-desktop"
chmod 755 "$DEB_ROOT/usr/bin/tunlink-desktop"
cp -f "$TAURI_DIR/icons/128x128.png" "$DEB_ROOT/usr/share/icons/hicolor/128x128/apps/tunlink.png"
cp -f "$TAURI_DIR/icons/icon.png" "$DEB_ROOT/usr/share/icons/hicolor/256x256/apps/tunlink.png"
cp -f "$ROOT_DIR/public/logo.svg" "$DEB_ROOT/usr/share/icons/hicolor/scalable/apps/tunlink.svg"

cat > "$DEB_ROOT/usr/share/applications/tunlink.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Version=1.0
Name=TunLink
GenericName=Multi-PC & AI Swarm Portal
Comment=TunLink Desktop — Multi-PC & AI Swarm Portal
Exec=/usr/bin/tunlink-desktop %u
Icon=tunlink
Terminal=false
StartupNotify=true
StartupWMClass=tunlink-desktop
Categories=Network;Utility;Development;
EOF

cat > "$DEB_ROOT/DEBIAN/control" <<EOF
Package: tunlink-desktop
Version: $VERSION
Section: net
Priority: optional
Architecture: $ARCH
Maintainer: TunLink <support@tunlink.local>
Depends: libgtk-3-0 | libgtk-3-0t64, libwebkit2gtk-4.1-0, libayatana-appindicator3-1 | libappindicator3-1, curl
Description: TunLink Desktop — Native WebView Portal, System Tray & AI Swarm Client
 Native desktop application for TunLink Multi-PC & AI Swarm Portal on Ubuntu/Linux.
EOF

dpkg-deb --build --root-owner-group "$DEB_ROOT" "$DIST_DIR/TunLink-Desktop-${ARCH}.deb"
rm -rf "$STAGE_DIR"

echo "✅ Linux Desktop packages ready:"
ls -lh "$BIN_DIST" "$DIST_DIR/TunLink-Desktop-linux-x86_64.tar.gz" "$DIST_DIR/TunLink-Desktop-${ARCH}.deb"
