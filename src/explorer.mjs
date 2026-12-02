import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { MAX_FILE_SIZE_BYTES, sanitizeFileName } from './files.mjs';
import { detectLocalCloudFolders, BACKUPS_DIR } from './cloud-hub.mjs';

export function getFileSystemRoots() {
  const home = os.homedir();
  const roots = [{ label: '🏠 Home', path: home }];

  const desktopCandidates = [
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'Desktop')
  ];
  for (const d of desktopCandidates) {
    if (fs.existsSync(d)) {
      roots.push({ label: '🖥️ Desktop', path: d });
      break;
    }
  }
  const dl = path.join(home, 'Downloads');
  if (fs.existsSync(dl)) roots.push({ label: '📥 Downloads', path: dl });

  // Surface detected Cloud Drives (Google Drive, OneDrive, Dropbox, iCloud) & TunLink Backups!
  try {
    for (const c of detectLocalCloudFolders()) {
      roots.push({ label: `${c.icon || '☁️'} ${c.name}`, path: c.rootPath });
    }
    if (fs.existsSync(BACKUPS_DIR)) {
      roots.push({ label: '🛡️ TunLink Backups', path: BACKUPS_DIR });
    }
  } catch {}

  if (process.platform === 'win32') {
    for (const code of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const drive = `${code}:\\`;
      try {
        if (fs.existsSync(drive)) {
          roots.push({ label: `💾 Ổ ${code}:`, path: drive });
        }
      } catch {}
    }
  } else {
    roots.push({ label: '💾 Root (/)', path: '/' });
    if (fs.existsSync('/mnt')) roots.push({ label: '📂 /mnt', path: '/mnt' });
    if (fs.existsSync('/media')) roots.push({ label: '📂 /media', path: '/media' });
  }
  return roots;
}

export function listDirectory(rawPath) {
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
  return {
    currentPath: target,
    parentPath: parent !== target ? parent : null,
    platform: os.platform(),
    roots: getFileSystemRoots(),
    entries: entries.slice(0, 500)
  };
}

export function readExplorerTextFile(rawPath) {
  const target = path.resolve(String(rawPath || '').trim());
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error(`File không tồn tại: ${target}`);
  }
  const stat = fs.statSync(target);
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
