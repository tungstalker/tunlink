import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { MAX_FILE_SIZE_BYTES, sanitizeFileName } from './files.mjs';
import { detectLocalCloudFolders, BACKUPS_DIR } from './cloud-hub.mjs';

let cachedDrives = null;
let cachedDrivesAt = 0;
let cachedDrivesWithOs = null;
let cachedDrivesWithOsAt = 0;
const DRIVE_CACHE_TTL_MS = 6000;

function bytesToGb(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Number((n / (1024 ** 3)).toFixed(1));
}

function detectWindowsDrives() {
  const byLetter = new Map();

  // Query Windows CIM for drive types, volume labels, sizes, AND physical BusType (to catch External USB SSDs!)
  try {
    const psScript = [
      '$ErrorActionPreference="SilentlyContinue";',
      '$busByLetter=@{};',
      'try {',
      '  $disks=@{}; Get-Disk | ForEach-Object { $disks[$_.Number]=[string]$_.BusType };',
      '  Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object {',
      '    $busByLetter[([string]$_.DriveLetter).ToUpper()] = $disks[$_.DiskNumber]',
      '  }',
      '} catch {}',
      '$out = @(Get-CimInstance Win32_LogicalDisk | ForEach-Object {',
      '  $l = ([string]$_.DeviceID).TrimEnd(":").ToUpper();',
      '  [PSCustomObject]@{',
      '    letter=$l; path=($l+":\\"); driveType=[int]$_.DriveType;',
      '    volumeName=[string]$_.VolumeName; fileSystem=[string]$_.FileSystem;',
      '    size=[double]$_.Size; free=[double]$_.FreeSpace;',
      '    busType=[string]$busByLetter[$l]',
      '  }',
      '});',
      '$out | ConvertTo-Json -Compress'
    ].join(' ');
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { encoding: 'utf8', timeout: 3000, windowsHide: true }
    ).trim();
    if (raw) {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const d of list) {
        if (!d?.letter) continue;
        const letter = String(d.letter).toUpperCase();
        const drivePath = `${letter}:\\`;
        const bus = String(d.busType || '').toUpperCase();
        const isUsbBus = ['USB', 'SD', 'MMC', '1394', 'FILE BACKED VIRTUAL'].includes(bus);
        let kind = 'fixed';
        let isExternal = false;
        let icon = '💾';
        let typeLabel = 'Ổ đĩa';

        if (d.driveType === 2) {
          kind = 'removable';
          isExternal = true;
          icon = '🔌';
          typeLabel = 'USB / Thẻ nhớ';
        } else if (d.driveType === 3 && isUsbBus) {
          kind = 'external';
          isExternal = true;
          icon = '⚡';
          typeLabel = 'SSD/HDD gắn rời';
        } else if (d.driveType === 4) {
          kind = 'network';
          isExternal = true;
          icon = '🌐';
          typeLabel = 'Ổ mạng / NAS';
        } else if (d.driveType === 5) {
          kind = 'optical';
          isExternal = true;
          icon = '💿';
          typeLabel = 'Ổ đĩa quang';
        }

        const vol = String(d.volumeName || '').trim();
        const sizeGb = bytesToGb(d.size);
        const freeGb = bytesToGb(d.free);
        const sizeSuffix = sizeGb > 0 ? ` (${freeGb}/${sizeGb} GB)` : '';
        const namePart = vol ? `${vol} (${letter}:)` : `Ổ ${letter}:`;

        byLetter.set(letter, {
          label: `${icon} ${isExternal ? `${typeLabel} ` : ''}${namePart}${sizeSuffix}`,
          shortLabel: `${icon} ${namePart}`,
          path: drivePath,
          category: isExternal ? 'external' : 'drive',
          kind,
          isExternal,
          busType: bus || '',
          volumeName: vol,
          fileSystem: String(d.fileSystem || ''),
          sizeGb,
          freeGb
        });
      }
    }
  } catch {
    // Fallback below will still inspect all drive letters
  }

  // Always verify A..Z via fs.existsSync so newly mounted/unusual removable drives are never missed
  for (const code of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    const drivePath = `${code}:\\`;
    try {
      if (fs.existsSync(drivePath)) {
        if (!byLetter.has(code)) {
          byLetter.set(code, {
            label: `💾 Ổ ${code}:`,
            shortLabel: `💾 Ổ ${code}:`,
            path: drivePath,
            category: 'drive',
            kind: 'fixed',
            isExternal: false,
            busType: '',
            volumeName: '',
            fileSystem: '',
            sizeGb: 0,
            freeGb: 0
          });
        }
      } else {
        // Remove drives that exist in CIM (e.g. empty card reader / CD slot) but have no accessible media
        byLetter.delete(code);
      }
    } catch {
      byLetter.delete(code);
    }
  }

  return Array.from(byLetter.values()).sort((a, b) => {
    if (a.isExternal !== b.isExternal) return a.isExternal ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
}

function detectLinuxDrives({ includeOsRoot = false } = {}) {
  const results = [];
  const seen = new Set();

  const pushEntry = (entry) => {
    if (!entry?.path || seen.has(entry.path)) return;
    try {
      if (!fs.existsSync(entry.path) || !fs.statSync(entry.path).isDirectory()) return;
      seen.add(entry.path);
      results.push(entry);
    } catch {}
  };

  // 1. Inspect mounted block devices via lsblk (catches USB flash, external USB SSD/NVMe, SD cards)
  try {
    const raw = execFileSync(
      'lsblk',
      ['-J', '-b', '-o', 'NAME,LABEL,MOUNTPOINT,SIZE,RM,TRAN,HOTPLUG,FSTYPE'],
      { encoding: 'utf8', timeout: 2000 }
    );
    const parsed = JSON.parse(raw);
    const walk = (nodes, inheritedTran = '', inheritedExternal = false) => {
      for (const n of nodes || []) {
        const tran = String(n.tran || inheritedTran || '').toLowerCase();
        const isExt = Boolean(
          inheritedExternal ||
          n.rm === true || n.rm === 1 || n.rm === '1' ||
          n.hotplug === true || n.hotplug === 1 || n.hotplug === '1' ||
          ['usb', 'mmc', 'firewire'].includes(tran)
        );
        const mp = String(n.mountpoint || '').trim();
        const allowMp = mp && (mp !== '/' || includeOsRoot) && !mp.startsWith('/boot') && !mp.startsWith('/snap') && mp !== '[SWAP]';
        if (allowMp) {
          const sizeGb = bytesToGb(n.size);
          const isRoot = mp === '/';
          const lbl = String(n.label || (isRoot ? 'Ổ hệ thống (/)' : (path.basename(mp) || n.name || ''))).trim();
          const mountLooksExt = !isRoot && (mp.startsWith('/media/') || mp.startsWith('/run/media/') || mp.startsWith('/mnt/'));
          const externalFlag = isExt || mountLooksExt;
          const icon = externalFlag ? (tran === 'usb' ? '🔌' : '⚡') : '💾';
          const sizeSuffix = sizeGb > 0 ? ` (${sizeGb} GB)` : '';
          pushEntry({
            label: `${icon} ${externalFlag ? 'USB/SSD ' : ''}${lbl}${sizeSuffix}`,
            shortLabel: `${icon} ${lbl}`,
            path: mp,
            category: externalFlag ? 'external' : 'drive',
            kind: externalFlag ? 'external' : 'fixed',
            isExternal: externalFlag,
            busType: tran.toUpperCase(),
            volumeName: n.label ? String(n.label).trim() : (isRoot ? 'Root' : lbl),
            fileSystem: String(n.fstype || ''),
            sizeGb,
            freeGb: 0
          });
        }
        if (Array.isArray(n.children)) walk(n.children, tran, isExt);
      }
    };
    walk(parsed.blockdevices || []);
  } catch {}

  if (includeOsRoot && !seen.has('/')) {
    pushEntry({
      label: '💾 Ổ hệ thống (/)',
      shortLabel: '💾 Ổ hệ thống (/)',
      path: '/',
      category: 'drive',
      kind: 'fixed',
      isExternal: false,
      busType: '',
      volumeName: 'Root',
      fileSystem: '',
      sizeGb: 0,
      freeGb: 0
    });
  }

  // 2. Directly scan /media, /media/<user>, /run/media/<user>, and /mnt mounted subdirectories
  const user = (() => {
    try { return os.userInfo().username; } catch { return ''; }
  })();
  const scanDirs = ['/media', '/mnt'];
  if (user) {
    scanDirs.unshift(`/media/${user}`, `/run/media/${user}`);
  }
  for (const base of scanDirs) {
    try {
      if (!fs.existsSync(base)) continue;
      for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const full = path.join(base, ent.name);
        if (base === '/media' && ent.name === user) continue;
        pushEntry({
          label: `🔌 Thiết bị gắn rời: ${ent.name}`,
          shortLabel: `🔌 ${ent.name}`,
          path: full,
          category: 'external',
          kind: 'external',
          isExternal: true,
          busType: 'MOUNT',
          volumeName: ent.name,
          fileSystem: '',
          sizeGb: 0,
          freeGb: 0
        });
      }
    } catch {}
  }

  return results;
}

function detectMacDrives({ includeOsRoot = false } = {}) {
  const results = [];
  if (includeOsRoot) {
    results.push({
      label: '💾 Macintosh HD (/)',
      shortLabel: '💾 Macintosh HD (/)',
      path: '/',
      category: 'drive',
      kind: 'fixed',
      isExternal: false,
      busType: '',
      volumeName: 'Macintosh HD',
      fileSystem: '',
      sizeGb: 0,
      freeGb: 0
    });
  }
  try {
    if (!fs.existsSync('/Volumes')) return results;
    for (const ent of fs.readdirSync('/Volumes', { withFileTypes: true })) {
      const full = path.join('/Volumes', ent.name);
      try {
        if (fs.lstatSync(full).isSymbolicLink()) continue; // skip root Macintosh HD symlink
        if (!fs.statSync(full).isDirectory()) continue;
        results.push({
          label: `🔌 Ổ gắn ngoài: ${ent.name}`,
          shortLabel: `🔌 ${ent.name}`,
          path: full,
          category: 'external',
          kind: 'external',
          isExternal: true,
          busType: 'VOLUME',
          volumeName: ent.name,
          fileSystem: '',
          sizeGb: 0,
          freeGb: 0
        });
      } catch {}
    }
  } catch {}
  return results;
}

export function detectStorageDevices({ refresh = false, includeOsRoot = false } = {}) {
  const now = Date.now();
  if (includeOsRoot) {
    if (!refresh && cachedDrivesWithOs && now - cachedDrivesWithOsAt < DRIVE_CACHE_TTL_MS) {
      return cachedDrivesWithOs;
    }
  } else if (!refresh && cachedDrives && now - cachedDrivesAt < DRIVE_CACHE_TTL_MS) {
    return cachedDrives;
  }
  let drives = [];
  if (process.platform === 'win32') {
    drives = detectWindowsDrives();
  } else if (process.platform === 'darwin') {
    drives = detectMacDrives({ includeOsRoot });
  } else {
    drives = detectLinuxDrives({ includeOsRoot });
  }
  if (includeOsRoot) {
    cachedDrivesWithOs = drives;
    cachedDrivesWithOsAt = now;
  } else {
    cachedDrives = drives;
    cachedDrivesAt = now;
  }
  return drives;
}

export function getFileSystemRoots({ refreshDrives = false } = {}) {
  const home = os.homedir();
  const roots = [{ label: '🏠 Home', path: home, category: 'folder', isExternal: false }];

  const desktopCandidates = [
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'Desktop')
  ];
  for (const d of desktopCandidates) {
    if (fs.existsSync(d)) {
      roots.push({ label: '🖥️ Desktop', path: d, category: 'folder', isExternal: false });
      break;
    }
  }
  const dl = path.join(home, 'Downloads');
  if (fs.existsSync(dl)) roots.push({ label: '📥 Downloads', path: dl, category: 'folder', isExternal: false });

  // Surface detected Cloud Drives (Google Drive, OneDrive, Dropbox, iCloud) & TunLink Backups!
  try {
    for (const c of detectLocalCloudFolders()) {
      roots.push({ label: `${c.icon || '☁️'} ${c.name}`, path: c.rootPath, category: 'cloud', isExternal: false });
    }
    if (fs.existsSync(BACKUPS_DIR)) {
      roots.push({ label: '🛡️ TunLink Backups', path: BACKUPS_DIR, category: 'folder', isExternal: false });
    }
  } catch {}

  const drives = detectStorageDevices({ refresh: refreshDrives });
  for (const d of drives) {
    roots.push(d);
  }

  if (process.platform !== 'win32') {
    roots.push({ label: '💾 Root (/)', path: '/', category: 'drive', isExternal: false });
    if (fs.existsSync('/mnt')) roots.push({ label: '📂 /mnt', path: '/mnt', category: 'folder', isExternal: false });
    if (fs.existsSync('/media')) roots.push({ label: '📂 /media', path: '/media', category: 'folder', isExternal: false });
  }
  return roots;
}

export function listDirectory(rawPath, { refreshDrives = false } = {}) {
  const target = rawPath && String(rawPath).trim() ? path.resolve(String(rawPath).trim()) : os.homedir();
  if (!fs.existsSync(target)) {
    throw new Error(`Thư mục không tồn tại: ${target}`);
  }
  const st = fs.statSync(target);
  if (!st.isDirectory()) {
    throw new Error(`Không phải thư mục: ${target}`);
  }

  const rawEntries = fs.readdirSync(target, { withFileTypes: true });
  const entries = [];
  for (const entry of rawEntries) {
    const full = path.join(target, entry.name);
    try {
      const stat = fs.statSync(full);
      const isDir = stat.isDirectory();
      entries.push({
        name: entry.name,
        path: full,
        isDirectory: isDir,
        size: isDir ? 0 : stat.size,
        ext: isDir ? '' : path.extname(entry.name).toLowerCase(),
        modifiedAt: stat.mtime.toISOString()
      });
    } catch {
      // skip unreadable system entries (e.g. System Volume Information)
    }
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  const parent = path.dirname(target);
  const roots = getFileSystemRoots({ refreshDrives });
  const externalDrives = roots.filter((r) => r.isExternal);
  return {
    currentPath: target,
    parentPath: parent !== target ? parent : null,
    platform: os.platform(),
    roots,
    externalDrives,
    entries: entries.slice(0, 500)
  };
}

export function readExplorerTextFile(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw) throw new Error('Thiếu tham số path cần đọc.');
  const target = path.resolve(raw);
  if (!fs.existsSync(target)) {
    throw new Error(`File không tồn tại: ${target}`);
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    throw new Error('Đường dẫn là thư mục, không phải tệp văn bản.');
  }
  if (!stat.isFile()) {
    throw new Error(`File không tồn tại: ${target}`);
  }
  if (stat.size > 512 * 1024) {
    throw new Error('File lớn hơn 512 KB — hãy dùng nút Tải về thay vì mở trình sửa trực tiếp.');
  }
  const buf = fs.readFileSync(target);
  if (buf.subarray(0, 4096).includes(0)) {
    throw new Error('Đây là file nhị phân (ảnh/exe/zip) — hãy dùng nút Tải về.');
  }
  return {
    path: target,
    name: path.basename(target),
    size: stat.size,
    content: buf.toString('utf8')
  };
}

export function writeExplorerTextFile(rawPath, content) {
  const target = path.resolve(String(rawPath || '').trim());
  if (!target) throw new Error('Thiếu đường dẫn file.');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, String(content ?? ''), 'utf8');
  const stat = fs.statSync(target);
  return { ok: true, path: target, name: path.basename(target), size: stat.size };
}

export function createExplorerDir(parentPath, name) {
  const clean = sanitizeFileName(name);
  const full = path.join(path.resolve(String(parentPath || os.homedir())), clean);
  fs.mkdirSync(full, { recursive: true });
  return { ok: true, path: full, name: clean };
}

export function renameExplorerEntry(oldPath, newName) {
  const src = path.resolve(String(oldPath || ''));
  if (!fs.existsSync(src)) throw new Error(`Không tìm thấy: ${src}`);
  const clean = sanitizeFileName(newName);
  const dst = path.join(path.dirname(src), clean);
  fs.renameSync(src, dst);
  return { ok: true, oldPath: src, newPath: dst, name: clean };
}

export function deleteExplorerEntry(rawPath) {
  const target = path.resolve(String(rawPath || ''));
  const home = path.resolve(os.homedir());
  const parsed = path.parse(target);
  if (!target || target === parsed.root || target === home) {
    throw new Error('Không được phép xóa thư mục gốc hệ thống hoặc thư mục Home.');
  }
  if (!fs.existsSync(target)) throw new Error(`Không tồn tại: ${target}`);
  fs.rmSync(target, { recursive: true, force: true });
  return { ok: true, deleted: target };
}

export async function saveStreamToDirectory(stream, targetDir, fileName) {
  const dir = path.resolve(String(targetDir || os.homedir()));
  fs.mkdirSync(dir, { recursive: true });
  const clean = sanitizeFileName(fileName);
  const finalPath = path.join(dir, clean);
  const tmpPath = `${finalPath}.tunlink-tmp-${crypto.randomBytes(4).toString('hex')}`;

  let bytes = 0;
  const hash = crypto.createHash('sha256');
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      bytes += chunk.length;
      if (bytes > MAX_FILE_SIZE_BYTES) {
        cb(new Error(`File vượt quá giới hạn ${Math.round(MAX_FILE_SIZE_BYTES / 1024 / 1024)} MB`));
        return;
      }
      hash.update(chunk);
      cb(null, chunk);
    }
  });

  try {
    await pipeline(stream, meter, fs.createWriteStream(tmpPath));
    fs.renameSync(tmpPath, finalPath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }

  return {
    ok: true,
    fileName: clean,
    savedPath: finalPath,
    size: bytes,
    sha256: hash.digest('hex')
  };
}

export function resolveAbsoluteFile(rawPath) {
  const full = path.resolve(String(rawPath || ''));
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw new Error(`File không tồn tại: ${full}`);
  }
  const stat = fs.statSync(full);
  return { fullPath: full, name: path.basename(full), size: stat.size };
}
