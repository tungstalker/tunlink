/**
 * Cross-platform mount script generator for TunLink Distributed Virtual NAS.
 * Zero dependencies. Escapes shell/PowerShell arguments safely to prevent injection.
 */

function sanitizeMountSlug(raw, fallback = 'vol') {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 40);
  return s || fallback;
}

/**
 * Single-quote escape for POSIX shells (bash/zsh).
 */
export function shQuote(value) {
  return `'${String(value ?? '').replace(/'/g, `'\\''`)}'`;
}

/**
 * Single-quote escape for PowerShell strings.
 */
export function psQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

/**
 * Double-quote escape for Windows cmd.exe arguments (strips CR/LF).
 */
export function cmdQuote(value) {
  const clean = String(value ?? '').replace(/[\r\n\0]/g, '').replace(/"/g, '""');
  return `"${clean}"`;
}

function sanitizeUrl(raw, fallback) {
  const str = String(raw || '').trim();
  if (!str) return fallback;
  try {
    const parsed = new URL(str);
    if (!/^https?:$/.test(parsed.protocol)) return fallback;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

export function buildMountScripts({
  volume = {},
  username = 'tunlink',
  passwordPlaceholder = '<NAS_PASSWORD>',
  fallbackUrl = ''
} = {}) {
  const nodeId = String(volume.node_id || volume.nodeId || 'node').trim();
  const volumeId = String(volume.volume_id || volume.volumeId || volume.slug || 'volume').trim();
  const accessMode = String(volume.access_mode || volume.accessMode || 'rw').toLowerCase() === 'ro' ? 'ro' : 'rw';
  const meshIp = String(volume.mesh_ip || volume.meshIp || '').trim();
  const port = Number(volume.port) > 0 && Number(volume.port) <= 65535 ? Number(volume.port) : 48790;
  const volEnc = encodeURIComponent(volumeId);

  const defaultLocalUrl = `http://127.0.0.1:${port}/dav/${volEnc}`;
  const webdavUrl = meshIp
    ? `http://${meshIp}:${port}/dav/${volEnc}`
    : sanitizeUrl(fallbackUrl, defaultLocalUrl);

  const mountSlug = `${sanitizeMountSlug(nodeId, 'node')}-${sanitizeMountSlug(volumeId, 'vol')}`;
  const remoteName = `tunlink_${mountSlug.replace(/[^a-z0-9_]/g, '_')}`;
  const safeUser = String(username || 'tunlink').replace(/[\r\n\0]/g, '');
  const safePass = String(passwordPlaceholder || '<NAS_PASSWORD>').replace(/[\r\n\0]/g, '');
  const isRo = accessMode === 'ro';
  const rcloneRoFlag = isRo ? ' --read-only' : '';

  const winMount = 'Z:';
  const linuxMount = `/mnt/tunlink/${mountSlug}`;
  const macMount = `/Volumes/TunLink-${mountSlug}`;

  const winRcloneCmd =
    `rclone config create ${cmdQuote(remoteName)} webdav url=${cmdQuote(webdavUrl)} vendor=other user=${cmdQuote(safeUser)} pass=${cmdQuote(safePass)} && ` +
    `rclone mount ${cmdQuote(`${remoteName}:`)} ${winMount}${rcloneRoFlag} --vfs-cache-mode writes`;
  const winNetUseCmd =
    `net use ${winMount} ${cmdQuote(webdavUrl)} ${cmdQuote(safePass)} /user:${cmdQuote(safeUser)} /persistent:yes`;
  const winPowershellScript = [
    `# TunLink Virtual NAS mount (${nodeId}/${volumeId}, mode: ${accessMode})`,
    `$Url = ${psQuote(webdavUrl)}`,
    `$User = ${psQuote(safeUser)}`,
    `$Pass = Read-Host "Enter NAS password for $User" -AsSecureString`,
    `$PlainPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($Pass))`,
    `if (Get-Command rclone -ErrorAction SilentlyContinue) {`,
    `  rclone config create ${psQuote(remoteName)} webdav "url=$Url" vendor=other "user=$User" "pass=$PlainPass"`,
    `  rclone mount ${psQuote(`${remoteName}:`)} ${winMount}${rcloneRoFlag} --vfs-cache-mode writes`,
    `} else {`,
    `  net use ${winMount} $Url $PlainPass /user:$User /persistent:yes`,
    `}`
  ].join('\n');

  const linuxRcloneCmd =
    `mkdir -p ${shQuote(linuxMount)} && ` +
    `rclone config create ${shQuote(remoteName)} webdav url=${shQuote(webdavUrl)} vendor=other user=${shQuote(safeUser)} pass=${shQuote(safePass)} && ` +
    `rclone mount ${shQuote(`${remoteName}:`)} ${shQuote(linuxMount)}${rcloneRoFlag} --vfs-cache-mode writes --daemon`;
  const linuxDavfs2Cmd =
    `sudo mkdir -p ${shQuote(linuxMount)} && sudo mount -t davfs ${isRo ? '-o ro ' : ''}${shQuote(webdavUrl)} ${shQuote(linuxMount)}`;
  const linuxBashScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# TunLink Virtual NAS mount (${nodeId}/${volumeId}, mode: ${accessMode})`,
    `MOUNT_DIR=${shQuote(linuxMount)}`,
    `URL=${shQuote(webdavUrl)}`,
    `REMOTE=${shQuote(remoteName)}`,
    `NAS_USER=${shQuote(safeUser)}`,
    'read -r -s -p "Enter NAS password for $NAS_USER: " NAS_PASS; echo',
    'sudo mkdir -p "$MOUNT_DIR"',
    'if command -v rclone >/dev/null 2>&1; then',
    '  rclone config create "$REMOTE" webdav "url=$URL" vendor=other "user=$NAS_USER" "pass=$NAS_PASS"',
    `  rclone mount "\${REMOTE}:" "$MOUNT_DIR"${rcloneRoFlag} --vfs-cache-mode writes --daemon`,
    'else',
    `  sudo mount -t davfs ${isRo ? '-o ro ' : ''}"$URL" "$MOUNT_DIR"`,
    'fi',
    'echo "Mounted at $MOUNT_DIR"'
  ].join('\n');

  const macRcloneCmd =
    `mkdir -p ${shQuote(macMount)} && ` +
    `rclone config create ${shQuote(remoteName)} webdav url=${shQuote(webdavUrl)} vendor=other user=${shQuote(safeUser)} pass=${shQuote(safePass)} && ` +
    `rclone mount ${shQuote(`${remoteName}:`)} ${shQuote(macMount)}${rcloneRoFlag} --vfs-cache-mode writes --daemon`;
  const macMountWebdavCmd =
    `mkdir -p ${shQuote(macMount)} && mount_webdav${isRo ? ' -o rdonly' : ''} -i ${shQuote(webdavUrl)} ${shQuote(macMount)}`;
  const macBashScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `# TunLink Virtual NAS mount (${nodeId}/${volumeId}, mode: ${accessMode})`,
    `MOUNT_DIR=${shQuote(macMount)}`,
    `URL=${shQuote(webdavUrl)}`,
    'mkdir -p "$MOUNT_DIR"',
    'if command -v rclone >/dev/null 2>&1; then',
    `  REMOTE=${shQuote(remoteName)}`,
    `  NAS_USER=${shQuote(safeUser)}`,
    '  read -r -s -p "Enter NAS password for $NAS_USER: " NAS_PASS; echo',
    '  rclone config create "$REMOTE" webdav "url=$URL" vendor=other "user=$NAS_USER" "pass=$NAS_PASS"',
    `  rclone mount "\${REMOTE}:" "$MOUNT_DIR"${rcloneRoFlag} --vfs-cache-mode writes --daemon`,
    'else',
    `  mount_webdav${isRo ? ' -o rdonly' : ''} -i "$URL" "$MOUNT_DIR"`,
    'fi',
    'echo "Mounted at $MOUNT_DIR"'
  ].join('\n');

  return {
    volume_id: volumeId,
    node_id: nodeId,
    access_mode: accessMode,
    webdavUrl,
    mountPoint: {
      windows: winMount,
      linux: linuxMount,
      macos: macMount
    },
    windows: {
      rcloneCmd: winRcloneCmd,
      webdavNetUseCmd: winNetUseCmd,
      powershellScript: winPowershellScript
    },
    linux: {
      rcloneCmd: linuxRcloneCmd,
      davfs2Cmd: linuxDavfs2Cmd,
      bashScript: linuxBashScript
    },
    macos: {
      rcloneCmd: macRcloneCmd,
      mountWebdavCmd: macMountWebdavCmd,
      bashScript: macBashScript
    }
  };
}
