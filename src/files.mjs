import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

export const MAX_FILE_SIZE_BYTES = 500 * 1024 * 1024; // 500 MB

export function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || 'file.bin')).trim();
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return `file-${Date.now()}.bin`;
  }
  return cleaned.slice(0, 200);
}

export function assertPathWithinRealRoot(rootDir, targetPath, errMsg = 'Đường dẫn vượt ra ngoài thư mục cho phép.') {
  const rootNorm = path.resolve(rootDir);
  const full = path.resolve(targetPath);
  if (full !== rootNorm && !full.startsWith(rootNorm + path.sep)) {
    throw new Error(errMsg);
  }
  if (!fs.existsSync(rootNorm)) return full;
  const realRoot = fs.realpathSync(rootNorm);
  if (full !== rootNorm) {
    try {
      if (fs.lstatSync(full).isSymbolicLink()) {
        throw new Error(`Từ chối symlink vượt ra ngoài thư mục cho phép: ${path.basename(full)}`);
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  let probe = full;
  while (probe && !fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (probe && fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) {
      throw new Error(`Từ chối symlink vượt ra ngoài thư mục cho phép: ${path.basename(full)}`);
    }
  }
  return full;
}

export function safeResolveInRoot(rootDir, relPath = '') {
  const rootNorm = path.resolve(rootDir);
  const full = path.resolve(rootNorm, relPath || '.');
  return assertPathWithinRealRoot(rootNorm, full, `Đường dẫn vượt ra ngoài thư mục cho phép: ${relPath}`);
}

function pickUniquePath(dir, fileName) {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = path.join(dir, fileName);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem} (${counter})${ext}`);
    counter += 1;
  }
  return candidate;
}

export async function saveIncomingStream({ stream, config, fileName, projectId, subDir }) {
  const cleanName = sanitizeFileName(fileName);
  let targetDir = config.inboxDir;
  let destinationType = 'inbox';
  let destinationName = 'Hộp thư nhận file (Inbox)';
  let overwrite = false;

  if (projectId && projectId !== '__inbox__') {
    const project = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
    if (!project) {
      throw new Error(`Không tìm thấy dự án đích: ${projectId}`);
    }
    if (!fs.existsSync(project.path)) {
      throw new Error(`Thư mục dự án không tồn tại: ${project.path}`);
    }
    targetDir = subDir ? safeResolveInRoot(project.path, subDir) : path.resolve(project.path);
    destinationType = 'project';
    destinationName = project.name;
    overwrite = true;
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const finalPath = overwrite ? safeResolveInRoot(targetDir, cleanName) : pickUniquePath(targetDir, cleanName);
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
    fileName: path.basename(finalPath),
    savedPath: finalPath,
    size: bytes,
    sha256: hash.digest('hex'),
    destinationType,
    destinationName
  };
}

export function listInboxFiles(config) {
  const dir = config.inboxDir;
  if (!dir || !fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.includes('.tunlink-tmp-')) continue;
    const full = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(full);
      files.push({
        name: entry.name,
        path: full,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString()
      });
    } catch {
      // ignore transient files
    }
  }
  files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return files;
}

export function resolveDownloadableFile(config, { fileName, projectId, relPath }) {
  if (!String(fileName || '').trim() && !String(relPath || '').trim()) {
    throw new Error('Thiếu tham số fileName hoặc relPath.');
  }
  if (projectId && projectId !== '__inbox__') {
    const project = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
    if (!project) throw new Error(`Không tìm thấy dự án: ${projectId}`);
    const full = safeResolveInRoot(project.path, relPath || fileName || '');
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`File không tồn tại: ${relPath || fileName}`);
    }
    return { fullPath: full, name: path.basename(full), size: fs.statSync(full).size };
  }

  const clean = sanitizeFileName(fileName || relPath);
  const full = safeResolveInRoot(config.inboxDir, clean);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw new Error(`Không tìm thấy file trong Inbox: ${clean}`);
  }
  return { fullPath: full, name: path.basename(full), size: fs.statSync(full).size };
}

export function deleteInboxFile(config, fileName) {
  const clean = sanitizeFileName(fileName);
  const full = safeResolveInRoot(config.inboxDir, clean);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    throw new Error(`Không tìm thấy file: ${clean}`);
  }
  fs.unlinkSync(full);
  return { ok: true, deleted: clean };
}
