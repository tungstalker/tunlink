import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const MAGIC = Buffer.from('TLBK01', 'ascii');

const DEFAULT_SKIP_DIRS = new Set([
  'backups',
  'update-cache',
  '.migration-stage'
]);

const DEFAULT_SKIP_FILES = new Set([
  'power-guard.state.json',
  'watchdog.state.json',
  'update-transaction.json',
  'update-incident.json'
]);

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function normalizeArchiveRelPath(relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('\0')) {
    throw new Error(`Đường dẫn tệp trong gói backup không hợp lệ: "${relPath}"`);
  }
  const parts = clean.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new Error(`Phát hiện đường dẫn nguy hiểm (path traversal): "${clean}"`);
  }
  return parts.join('/');
}

function walkFiles(baseDir, currentDir, skipDirNames, skipRelFiles, out = []) {
  if (!fs.existsSync(currentDir)) return out;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name.startsWith('.migration-stage')) continue;
    const full = path.join(currentDir, ent.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    if (ent.isDirectory()) {
      if (skipDirNames.has(ent.name)) continue;
      walkFiles(baseDir, full, skipDirNames, skipRelFiles, out);
    } else if (ent.isFile()) {
      if (
        ent.name.endsWith('.tmp') ||
        ent.name.endsWith('.lock') ||
        skipRelFiles.has(rel)
      ) {
        continue;
      }
      out.push({ rel, full });
    }
  }
  return out;
}

/**
 * Compresses the data directory into an authenticated binary archive (`TLBK01` + gzip).
 * By default `tunlink.config.json` is stored separately in `manifest.hostConfig` so the
 * receiving machine can merge settings cleanly without losing its own identity/projects.
 */
export function packDataDirectory(
  dataDir,
  {
    excludeRelPaths = [],
    includeConfigFile = false
  } = {}
) {
  if (!dataDir || !fs.existsSync(dataDir)) {
    throw new Error(`Không tìm thấy thư mục dữ liệu: ${dataDir}`);
  }

  const skipRel = new Set(DEFAULT_SKIP_FILES);
  if (!includeConfigFile) skipRel.add('tunlink.config.json');
  for (const p of excludeRelPaths) {
    if (p) skipRel.add(String(p).replace(/\\/g, '/'));
  }

  let hostConfig = null;
  const cfgPath = path.join(dataDir, 'tunlink.config.json');
  if (fs.existsSync(cfgPath)) {
    try {
      hostConfig = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      hostConfig = null;
    }
  }

  const fileList = walkFiles(dataDir, dataDir, DEFAULT_SKIP_DIRS, skipRel, []);
  fileList.sort((a, b) => a.rel.localeCompare(b.rel));

  const entries = [];
  const payloadChunks = [];
  let uncompressedBytes = 0;

  for (const item of fileList) {
    const raw = fs.readFileSync(item.full);
    const rel = normalizeArchiveRelPath(item.rel);
    entries.push({
      path: rel,
      size: raw.length,
      sha256: sha256Buf(raw)
    });
    payloadChunks.push(raw);
    uncompressedBytes += raw.length;
  }

  const manifest = {
    format: 'TLBK01',
    createdAt: new Date().toISOString(),
    fileCount: entries.length,
    uncompressedBytes,
    hostConfig,
    files: entries
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(manifestBuf.length, 0);

  const rawArchive = Buffer.concat([MAGIC, lenBuf, manifestBuf, ...payloadChunks]);
  const compressed = zlib.gzipSync(rawArchive, { level: 6 });
  const sha256 = sha256Buf(compressed);

  return {
    buffer: compressed,
    sha256,
    fileCount: entries.length,
    uncompressedBytes,
    compressedBytes: compressed.length,
    files: entries.map((e) => e.path)
  };
}

function copyTreeOverwrite(srcDir, destDir) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const ent of entries) {
    const srcPath = path.join(srcDir, ent.name);
    const dstPath = path.join(destDir, ent.name);
    if (ent.isDirectory()) {
      if (!fs.existsSync(dstPath)) fs.mkdirSync(dstPath, { recursive: true });
      copyTreeOverwrite(srcPath, dstPath);
    } else if (ent.isFile()) {
      const parent = path.dirname(dstPath);
      if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

/**
 * Verifies archive SHA-256, validates every entry path, per-file SHA-256, and JSON syntax
 * in an isolated staging directory before touching `destDir`.
 */
export function verifyAndUnpackDataArchive(
  archiveBuf,
  destDir,
  { expectedSha256 = '', overwriteConfigFile = false } = {}
) {
  if (!Buffer.isBuffer(archiveBuf) || archiveBuf.length < 16) {
    throw new Error('Gói dữ liệu backup không hợp lệ hoặc bị rỗng.');
  }
  const actualArchiveSha = sha256Buf(archiveBuf);
  if (expectedSha256 && actualArchiveSha.toLowerCase() !== String(expectedSha256).trim().toLowerCase()) {
    throw new Error('Kiểm tra SHA-256 gói dữ liệu Host thất bại (dữ liệu bị lỗi trong quá trình truyền).');
  }

  let raw;
  try {
    raw = zlib.gunzipSync(archiveBuf);
  } catch (err) {
    throw new Error(`Không giải nén được gói dữ liệu Host: ${err.message}`);
  }

  if (raw.length < MAGIC.length + 4 || !raw.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Định dạng gói dữ liệu TunLink không hợp lệ (sai magic header).');
  }

  const manifestLen = raw.readUInt32BE(MAGIC.length);
  const manifestStart = MAGIC.length + 4;
  const manifestEnd = manifestStart + manifestLen;
  if (manifestLen <= 0 || manifestEnd > raw.length) {
    throw new Error('Header gói dữ liệu TunLink bị hỏng.');
  }

  let manifest;
  try {
    manifest = JSON.parse(raw.subarray(manifestStart, manifestEnd).toString('utf8'));
  } catch (err) {
    throw new Error(`Manifest gói dữ liệu bị lỗi JSON: ${err.message}`);
  }

  const entries = Array.isArray(manifest.files) ? manifest.files : [];
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

  const resolvedDest = path.resolve(destDir);
  const stageDir = path.join(resolvedDest, `.migration-stage-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(stageDir, { recursive: true });

  const restoredFiles = [];
  let offset = manifestEnd;

  try {
    for (const ent of entries) {
      const rel = normalizeArchiveRelPath(ent.path);
      if (!overwriteConfigFile && rel === 'tunlink.config.json') {
        const size = Number(ent.size) || 0;
        if (size < 0 || offset + size > raw.length) {
          throw new Error(`Kích thước tệp ${rel} không hợp lệ.`);
        }
        offset += size;
        continue;
      }

      const size = Number(ent.size) || 0;
      if (size < 0 || offset + size > raw.length) {
        throw new Error(`Gói dữ liệu bị cắt cụt tại tệp ${rel}.`);
      }

      const slice = raw.subarray(offset, offset + size);
      offset += size;

      if (ent.sha256 && sha256Buf(slice).toLowerCase() !== String(ent.sha256).toLowerCase()) {
        throw new Error(`Tệp "${rel}" bị hỏng checksum SHA-256 khi giải nén.`);
      }

      if (rel.toLowerCase().endsWith('.json') && slice.length > 0) {
        try {
          JSON.parse(slice.toString('utf8').replace(/^\uFEFF/, ''));
        } catch (err) {
          throw new Error(`Tệp JSON "${rel}" bị lỗi cú pháp: ${err.message}`);
        }
      }

      const stageDest = path.resolve(stageDir, rel);
      const realDest = path.resolve(resolvedDest, rel);
      if (!stageDest.startsWith(stageDir + path.sep) || !realDest.startsWith(resolvedDest + path.sep)) {
        throw new Error(`Từ chối ghi tệp ngoài thư mục data: ${rel}`);
      }

      const parent = path.dirname(stageDest);
      if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
      fs.writeFileSync(stageDest, slice);
      restoredFiles.push(rel);
    }

    // All entries verified & JSON-validated -> atomically copy from staging into live dataDir
    copyTreeOverwrite(stageDir, resolvedDest);

    if (overwriteConfigFile && manifest.hostConfig && typeof manifest.hostConfig === 'object') {
      fs.writeFileSync(
        path.join(resolvedDest, 'tunlink.config.json'),
        JSON.stringify(manifest.hostConfig, null, 2),
        'utf8'
      );
    }

    return {
      ok: true,
      sha256: actualArchiveSha,
      fileCount: restoredFiles.length,
      restoredFiles,
      hostConfig: manifest.hostConfig || null
    };
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch {}
  }
}

export function createDataBackupFile(dataDir, label = 'backup') {
  const backupsDir = path.join(dataDir, 'backups');
  if (!fs.existsSync(backupsDir)) fs.mkdirSync(backupsDir, { recursive: true });
  const safeLabel = String(label || 'backup').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 48);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupsDir, `${safeLabel}-${stamp}.tlbak.gz`);
  const packed = packDataDirectory(dataDir, { includeConfigFile: true });
  fs.writeFileSync(backupPath, packed.buffer);

  // Keep at most 12 recent backups so disk usage stays bounded
  try {
    const oldFiles = fs
      .readdirSync(backupsDir)
      .filter((f) => f.endsWith('.tlbak.gz'))
      .map((f) => ({ name: f, full: path.join(backupsDir, f), mtime: fs.statSync(path.join(backupsDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const item of oldFiles.slice(12)) {
      try { fs.unlinkSync(item.full); } catch {}
    }
  } catch {}

  return {
    ok: true,
    backupPath,
    sha256: packed.sha256,
    fileCount: packed.fileCount,
    compressedBytes: packed.compressedBytes
  };
}

export function restoreDataBackupFile(backupPath, dataDir) {
  if (!backupPath || !fs.existsSync(backupPath)) {
    throw new Error('Không tìm thấy tệp backup để rollback dữ liệu.');
  }
  const buf = fs.readFileSync(backupPath);
  return verifyAndUnpackDataArchive(buf, dataDir, { overwriteConfigFile: true });
}

/**
 * Merges migrated Host config into Target config while strictly preserving
 * Target's own machine identity, LAN ports, local projects, and ACL secrets.
 */
export function mergeMigratedHostConfig(targetConfig, sourceHostConfig, { prevHostNodeId = '' } = {}) {
  if (!targetConfig || !sourceHostConfig || typeof sourceHostConfig !== 'object') {
    return targetConfig;
  }

  const sharedFields = [
    'webPasswordHash',
    'webPasswordSalt',
    'webPasswordHint',
    'totpSecret',
    'totpEnabled',
    'totpRecoveryCodes',
    'trustedWebDevices',
    'aiPool',
    'sidebarModules',
    'customTheme',
    'clipboardSync',
    'autoUpdate',
    'autoUpdateIntervalMin'
  ];

  for (const field of sharedFields) {
    const val = sourceHostConfig[field];
    if (val === undefined || val === null) continue;
    if (typeof val === 'string' && val === '') continue;
    targetConfig[field] = structuredClone(val);
  }

  // Merge trustedPeers without touching Target itself or clobbering existing prevHost secret
  if (!targetConfig.trustedPeers || typeof targetConfig.trustedPeers !== 'object') {
    targetConfig.trustedPeers = {};
  }
  const srcPeers = sourceHostConfig.trustedPeers && typeof sourceHostConfig.trustedPeers === 'object'
    ? sourceHostConfig.trustedPeers
    : {};

  for (const [peerId, peerObj] of Object.entries(srcPeers)) {
    if (!peerId || peerId === targetConfig.nodeId || !peerObj || typeof peerObj !== 'object') {
      continue;
    }
    if (peerId === prevHostNodeId && targetConfig.trustedPeers[peerId]) {
      continue;
    }
    if (!targetConfig.trustedPeers[peerId]) {
      targetConfig.trustedPeers[peerId] = structuredClone(peerObj);
    }
  }

  // Merge blockedPeers deduplicated
  const existingBlocked = Array.isArray(targetConfig.blockedPeers) ? targetConfig.blockedPeers : [];
  const srcBlocked = Array.isArray(sourceHostConfig.blockedPeers) ? sourceHostConfig.blockedPeers : [];
  const seenBlocked = new Set();
  const mergedBlocked = [];
  for (const item of [...existingBlocked, ...srcBlocked]) {
    const id = typeof item === 'string' ? item : item?.nodeId;
    if (!id || id === targetConfig.nodeId || seenBlocked.has(id)) continue;
    seenBlocked.add(id);
    mergedBlocked.push(typeof item === 'string' ? { nodeId: id, nodeName: id } : structuredClone(item));
  }
  targetConfig.blockedPeers = mergedBlocked;

  return targetConfig;
}
