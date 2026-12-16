import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CHAT_ATTACHMENT_ID_RE = /^att-[a-f0-9]{12,24}$/;
export const VALID_MEDIA_RETENTION_HOURS = [1, 6, 24, 72, 168, 720];
export const VALID_MEDIA_MAX_MB = [64, 128, 256, 512, 1024, 2048];
const ENC_MAGIC = Buffer.from('TLENC1', 'ascii'); // 6 bytes + 12-byte IV + 16-byte GCM tag + ciphertext

export const DEFAULT_MEDIA_STORAGE_POLICY = {
  customDir: '',
  encryptAtRest: true,
  autoCleanup: true,
  retentionHours: 24,
  maxStorageMb: 512,
  deleteAfterAiRead: false,
  blockMediaToCloudApi: true,
  blockMediaToAlliance: true,
  lastCleanupAt: null
};

const FORBIDDEN_SYSTEM_ROOTS = [
  '/',
  '/bin',
  '/boot',
  '/dev',
  '/etc',
  '/lib',
  '/lib64',
  '/proc',
  '/root',
  '/run',
  '/sbin',
  '/srv',
  '/sys',
  '/usr',
  '/var/lib',
  '/System',
  '/Library'
];

export function sanitizeChatAttachmentId(raw = '') {
  const clean = String(raw || '').trim();
  return CHAT_ATTACHMENT_ID_RE.test(clean) ? clean : '';
}

export function validateCustomMediaDir(rawDir = '') {
  const clean = String(rawDir || '').trim();
  if (!clean) return '';
  if (!path.isAbsolute(clean)) {
    throw new Error('Thư mục lưu tạm ảnh/video phải là đường dẫn tuyệt đối (bắt đầu bằng "/" hoặc ổ đĩa Windows).');
  }
  const resolved = path.resolve(clean);
  const normLower = resolved.replace(/\\/g, '/').toLowerCase();
  if (/^[a-z]:\/?$/.test(normLower) || normLower === '/') {
    throw new Error('Không được chọn thư mục gốc làm thư mục lưu tạm.');
  }
  for (const sysRoot of FORBIDDEN_SYSTEM_ROOTS) {
    const sysLower = sysRoot.toLowerCase();
    if (normLower === sysLower || normLower.startsWith(`${sysLower}/`)) {
      if (sysLower === '/var/lib' || sysLower === '/etc' || sysLower === '/usr' || sysLower === '/bin' || sysLower === '/sbin' || sysLower === '/proc' || sysLower === '/sys' || sysLower === '/dev' || sysLower === '/boot' || sysLower === '/lib' || sysLower === '/lib64' || sysLower === '/system') {
        throw new Error(`Không được phép dùng thư mục hệ thống "${resolved}" để lưu tạm ảnh/video.`);
      }
    }
  }
  if (/^[a-z]:\/(windows|program files|program files \(x86\)|programdata)(\/|$)/i.test(normLower)) {
    throw new Error(`Không được phép dùng thư mục hệ thống "${resolved}" để lưu tạm ảnh/video.`);
  }
  return resolved;
}

export function normalizeMediaStoragePolicy(raw = {}, prev = {}) {
  const base = { ...DEFAULT_MEDIA_STORAGE_POLICY, ...(prev || {}) };
  const merged = { ...base, ...(raw || {}) };
  let customDir = '';
  if (merged.customDir) {
    customDir = validateCustomMediaDir(merged.customDir);
  }
  const hours = Number(merged.retentionHours);
  const retentionHours = VALID_MEDIA_RETENTION_HOURS.includes(hours)
    ? hours
    : (VALID_MEDIA_RETENTION_HOURS.includes(Number(base.retentionHours)) ? Number(base.retentionHours) : 24);
  const maxMb = Number(merged.maxStorageMb);
  const maxStorageMb = VALID_MEDIA_MAX_MB.includes(maxMb)
    ? maxMb
    : (VALID_MEDIA_MAX_MB.includes(Number(base.maxStorageMb)) ? Number(base.maxStorageMb) : 512);

  return {
    customDir,
    encryptAtRest: merged.encryptAtRest !== false,
    autoCleanup: merged.autoCleanup !== false,
    retentionHours,
    maxStorageMb,
    deleteAfterAiRead: Boolean(merged.deleteAfterAiRead),
    blockMediaToCloudApi: merged.blockMediaToCloudApi !== false,
    blockMediaToAlliance: true, // Hard privacy invariant: never leak internal images to Alliance/Friend Groups
    lastCleanupAt: merged.lastCleanupAt || null
  };
}

function getAllFilesForMeta(dir, id, meta = null) {
  const names = new Set();
  if (meta?.fileName) names.add(path.basename(meta.fileName));
  if (Array.isArray(meta?.frameFiles)) {
    for (const f of meta.frameFiles) {
      const n = typeof f === 'string' ? f : f?.fileName;
      if (n) names.add(path.basename(n));
    }
  }
  names.add(`${id}-thumb.jpg`);
  names.add(`${id}.meta.json`);
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith(`${id}.`) || entry.startsWith(`${id}-`)) {
        names.add(entry);
      }
    }
  } catch {}
  return Array.from(names).map((n) => path.join(dir, n));
}

function secureUnlink(filePath) {
  try {
    if (!fs.existsSync(filePath)) return 0;
    const st = fs.statSync(filePath);
    if (!st.isFile()) return 0;
    const sz = st.size || 0;
    if (sz > 0 && sz <= 8 * 1024 * 1024) {
      try {
        const fd = fs.openSync(filePath, 'r+');
        try {
          fs.writeSync(fd, Buffer.alloc(sz, 0), 0, sz, 0);
        } finally {
          fs.closeSync(fd);
        }
      } catch {}
    }
    fs.unlinkSync(filePath);
    return sz;
  } catch {
    return 0;
  }
}

export class ChatMediaVault {
  constructor({ dataDir, getConfig, saveConfig }) {
    this.dataDir = dataDir;
    this.defaultDir = path.join(this.dataDir, 'chat-attachments');
    this.keyPath = path.join(this.dataDir, 'chat-media.key');
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this._cachedKey = null;
  }

  _ensureDataDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    }
  }

  _getKey() {
    if (this._cachedKey && Buffer.isBuffer(this._cachedKey) && this._cachedKey.length === 32) {
      return this._cachedKey;
    }
    this._ensureDataDir();
    if (fs.existsSync(this.keyPath)) {
      try {
        const raw = Buffer.from(fs.readFileSync(this.keyPath, 'utf8').trim(), 'hex');
        if (raw.length === 32) {
          this._cachedKey = raw;
          return raw;
        }
      } catch {}
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(this.keyPath, 0o600); } catch {}
    this._cachedKey = key;
    return key;
  }

  getPolicy() {
    const cfg = typeof this.getConfig === 'function' ? (this.getConfig() || {}) : {};
    try {
      return normalizeMediaStoragePolicy(cfg.mediaStorage || {}, {});
    } catch {
      return { ...DEFAULT_MEDIA_STORAGE_POLICY };
    }
  }

  updatePolicy(patch = {}) {
    const cfg = typeof this.getConfig === 'function' ? (this.getConfig() || {}) : {};
    const prev = this.getPolicy();
    const next = normalizeMediaStoragePolicy(patch, prev);
    if (next.customDir) {
      fs.mkdirSync(next.customDir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(next.customDir, 0o700); } catch {}
    }
    cfg.mediaStorage = next;
    if (typeof this.saveConfig === 'function') this.saveConfig(cfg);
    return next;
  }

  getStorageDir() {
    const pol = this.getPolicy();
    const target = pol.customDir || this.defaultDir;
    try {
      if (!fs.existsSync(target)) {
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
      }
      try { fs.chmodSync(target, 0o700); } catch {}
      return target;
    } catch {
      if (!fs.existsSync(this.defaultDir)) {
        fs.mkdirSync(this.defaultDir, { recursive: true, mode: 0o700 });
      }
      return this.defaultDir;
    }
  }

  _candidateDirs() {
    const active = this.getStorageDir();
    return active === this.defaultDir ? [active] : [active, this.defaultDir];
  }

  encryptBuffer(plainBuf) {
    const buf = Buffer.isBuffer(plainBuf) ? plainBuf : Buffer.from(plainBuf || '');
    const key = this._getKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([ENC_MAGIC, iv, tag, enc]);
  }

  decryptBuffer(storedBuf) {
    const buf = Buffer.isBuffer(storedBuf) ? storedBuf : Buffer.from(storedBuf || '');
    if (buf.length < ENC_MAGIC.length + 12 + 16 || !buf.subarray(0, ENC_MAGIC.length).equals(ENC_MAGIC)) {
      // Legacy unencrypted file fallback
      return buf;
    }
    const key = this._getKey();
    const iv = buf.subarray(ENC_MAGIC.length, ENC_MAGIC.length + 12);
    const tag = buf.subarray(ENC_MAGIC.length + 12, ENC_MAGIC.length + 28);
    const ciphertext = buf.subarray(ENC_MAGIC.length + 28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  isEncryptedFile(filePath) {
    try {
      const fd = fs.openSync(filePath, 'r');
      try {
        const hdr = Buffer.alloc(ENC_MAGIC.length);
        const n = fs.readSync(fd, hdr, 0, ENC_MAGIC.length, 0);
        return n === ENC_MAGIC.length && hdr.equals(ENC_MAGIC);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  }

  writeMediaFile(fileName, rawBuf) {
    const dir = this.getStorageDir();
    const safeBase = path.basename(String(fileName || ''));
    const fullPath = path.resolve(dir, safeBase);
    if (!fullPath.startsWith(path.resolve(dir) + path.sep)) {
      throw new Error('Invalid media filename');
    }
    const pol = this.getPolicy();
    const payload = pol.encryptAtRest ? this.encryptBuffer(rawBuf) : Buffer.from(rawBuf);
    fs.writeFileSync(fullPath, payload, { mode: 0o600 });
    try { fs.chmodSync(fullPath, 0o600); } catch {}
    return { path: fullPath, encrypted: Boolean(pol.encryptAtRest), bytesWritten: payload.length };
  }

  readMediaFile(fileName, preferredDir = null) {
    const safeBase = path.basename(String(fileName || ''));
    if (!safeBase) return null;
    const dirs = preferredDir ? [preferredDir, ...this._candidateDirs()] : this._candidateDirs();
    for (const d of dirs) {
      const fullPath = path.resolve(d, safeBase);
      if (!fullPath.startsWith(path.resolve(d) + path.sep)) continue;
      if (!fs.existsSync(fullPath)) continue;
      const raw = fs.readFileSync(fullPath);
      return this.decryptBuffer(raw);
    }
    return null;
  }

  writeMeta(id, meta) {
    const safeId = sanitizeChatAttachmentId(id);
    if (!safeId) throw new Error('Invalid attachment id');
    const dir = this.getStorageDir();
    const metaPath = path.join(dir, `${safeId}.meta.json`);
    const payload = { ...meta, _dir: dir };
    fs.writeFileSync(metaPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(metaPath, 0o600); } catch {}
    return metaPath;
  }

  readMeta(id) {
    const safeId = sanitizeChatAttachmentId(id);
    if (!safeId) return null;
    for (const d of this._candidateDirs()) {
      const metaPath = path.join(d, `${safeId}.meta.json`);
      if (!fs.existsSync(metaPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        return { ...parsed, _dir: d };
      } catch {
        return null;
      }
    }
    return null;
  }

  deleteAttachmentById(id, targetDir = null) {
    const safeId = sanitizeChatAttachmentId(id);
    if (!safeId) return { filesRemoved: 0, bytesFreed: 0 };
    const dirs = targetDir ? [targetDir] : this._candidateDirs();
    let filesRemoved = 0;
    let bytesFreed = 0;
    for (const d of dirs) {
      if (!fs.existsSync(d)) continue;
      let meta = null;
      const mp = path.join(d, `${safeId}.meta.json`);
      if (fs.existsSync(mp)) {
        try { meta = JSON.parse(fs.readFileSync(mp, 'utf8')); } catch {}
      }
      const candidates = getAllFilesForMeta(d, safeId, meta);
      for (const fp of candidates) {
        if (!fp.startsWith(path.resolve(d) + path.sep)) continue;
        if (fs.existsSync(fp)) {
          bytesFreed += secureUnlink(fp);
          filesRemoved += 1;
        }
      }
    }
    return { filesRemoved, bytesFreed };
  }

  _scanDirEntries(dir) {
    if (!fs.existsSync(dir)) return [];
    const byId = new Map();
    const orphanFiles = [];
    for (const name of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, name);
      let st;
      try {
        st = fs.statSync(fullPath);
        if (!st.isFile()) continue;
      } catch {
        continue;
      }
      const m = /^(att-[a-f0-9]{12,24})(?:\.meta\.json$|[.\-])/.exec(name);
      if (m) {
        const id = m[1];
        if (!byId.has(id)) {
          byId.set(id, { id, dir, files: [], totalBytes: 0, createdAtMs: st.mtimeMs, encrypted: false });
        }
        const rec = byId.get(id);
        rec.files.push(fullPath);
        rec.totalBytes += st.size;
        if (name === `${id}.meta.json`) {
          try {
            const meta = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
            const ts = Date.parse(meta?.createdAt || '');
            if (Number.isFinite(ts) && ts > 0) rec.createdAtMs = ts;
          } catch {}
        } else if (!name.endsWith('.json') && !rec.encrypted) {
          rec.encrypted = this.isEncryptedFile(fullPath);
        }
      } else {
        orphanFiles.push({ path: fullPath, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
    return { attachments: Array.from(byId.values()), orphanFiles };
  }

  getStats() {
    const dir = this.getStorageDir();
    const policy = this.getPolicy();
    let attachmentCount = 0;
    let fileCount = 0;
    let totalBytes = 0;
    let encryptedCount = 0;
    for (const d of this._candidateDirs()) {
      const scanned = this._scanDirEntries(d);
      if (!scanned || Array.isArray(scanned)) continue;
      for (const a of scanned.attachments) {
        attachmentCount += 1;
        fileCount += a.files.length;
        totalBytes += a.totalBytes;
        if (a.encrypted) encryptedCount += 1;
      }
      for (const o of scanned.orphanFiles) {
        fileCount += 1;
        totalBytes += o.size;
      }
    }
    return {
      dir,
      defaultDir: this.defaultDir,
      isCustomDir: dir !== this.defaultDir,
      attachmentCount,
      fileCount,
      totalBytes,
      encryptedCount,
      policy
    };
  }

  cleanup({ mode = 'policy', retentionHours = null, maxStorageMb = null, attachmentIds = null, nowMs = Date.now() } = {}) {
    const policy = this.getPolicy();
    let removedAttachments = 0;
    let removedFiles = 0;
    let freedBytes = 0;

    if (mode === 'ids') {
      const ids = Array.isArray(attachmentIds) ? attachmentIds : [];
      for (const id of ids) {
        const res = this.deleteAttachmentById(id);
        if (res.filesRemoved > 0) {
          removedAttachments += 1;
          removedFiles += res.filesRemoved;
          freedBytes += res.bytesFreed;
        }
      }
      return { ok: true, mode, removedAttachments, removedFiles, freedBytes, stats: this.getStats() };
    }

    if (mode === 'all') {
      for (const d of this._candidateDirs()) {
        if (!fs.existsSync(d)) continue;
        const scanned = this._scanDirEntries(d);
        if (!scanned || Array.isArray(scanned)) continue;
        for (const a of scanned.attachments) {
          const res = this.deleteAttachmentById(a.id, d);
          if (res.filesRemoved > 0) {
            removedAttachments += 1;
            removedFiles += res.filesRemoved;
            freedBytes += res.bytesFreed;
          }
        }
        for (const o of scanned.orphanFiles) {
          const sz = secureUnlink(o.path);
          if (sz > 0) {
            removedFiles += 1;
            freedBytes += sz;
          }
        }
      }
    } else {
      const effHours = VALID_MEDIA_RETENTION_HOURS.includes(Number(retentionHours))
        ? Number(retentionHours)
        : policy.retentionHours;
      const effMaxBytes = (VALID_MEDIA_MAX_MB.includes(Number(maxStorageMb)) ? Number(maxStorageMb) : policy.maxStorageMb) * 1024 * 1024;
      const cutoffMs = nowMs - effHours * 60 * 60 * 1000;

      const remaining = [];
      for (const d of this._candidateDirs()) {
        const scanned = this._scanDirEntries(d);
        if (!scanned || Array.isArray(scanned)) continue;
        for (const o of scanned.orphanFiles) {
          if (o.mtimeMs < cutoffMs) {
            const sz = secureUnlink(o.path);
            removedFiles += 1;
            freedBytes += sz;
          }
        }
        for (const a of scanned.attachments) {
          if (a.createdAtMs < cutoffMs) {
            const res = this.deleteAttachmentById(a.id, d);
            removedAttachments += 1;
            removedFiles += res.filesRemoved;
            freedBytes += res.bytesFreed;
          } else {
            remaining.push(a);
          }
        }
      }

      // Enforce maxStorageMb cap by deleting oldest attachments first
      let currentTotal = remaining.reduce((acc, a) => acc + a.totalBytes, 0);
      if (currentTotal > effMaxBytes) {
        remaining.sort((a, b) => a.createdAtMs - b.createdAtMs);
        for (const a of remaining) {
          if (currentTotal <= effMaxBytes) break;
          const res = this.deleteAttachmentById(a.id, a.dir);
          removedAttachments += 1;
          removedFiles += res.filesRemoved;
          freedBytes += res.bytesFreed;
          currentTotal -= a.totalBytes;
        }
      }
    }

    const cfg = typeof this.getConfig === 'function' ? (this.getConfig() || {}) : {};
    cfg.mediaStorage = {
      ...policy,
      lastCleanupAt: new Date(nowMs).toISOString()
    };
    if (typeof this.saveConfig === 'function') this.saveConfig(cfg);

    return {
      ok: true,
      mode,
      removedAttachments,
      removedFiles,
      freedBytes,
      stats: this.getStats()
    };
  }
}
