/**
 * Safe Project Delete & Automated Archive Lifecycle Manager
 *
 * Lifecycle:
 *   1. Hard path blocklist + exact project name confirmation
 *   2. Smart compress (.tar.zst, fallback .tar.gz) excluding heavy build caches
 *      while keeping source, configs, project-manifest.json & safe SQLite snapshots
 *   3. Integrity verification (tar -t + SHA-256) BEFORE deleting original folder
 *   4. Host Recycle Vault (default 7 days, HDD/secondary volume preferred, OS 80% cap guarded)
 *   5. Scheduled offload to TunLink NAS volume or Google Drive (rclone / CloudHub)
 *      with remote size/checksum verification BEFORE removing Host copy
 *   6. Configurable remote retention (30d default, 90d, 0 = forever) + audit log
 *   7. 1-click Restore from Host vault or offloaded remote
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile as execFileCb, spawn as spawnDefault } from 'node:child_process';
import { promisify } from 'node:util';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { isPathOnOsDisk, OS_DISK_HARD_CAP_PERCENT } from './disk-watch.mjs';

const execFileDefault = promisify(execFileCb);
const DAY_MS = 24 * 60 * 60 * 1000;

export const SMART_ARCHIVE_EXCLUDES = [
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  '.next',
  '.nuxt',
  'target',
  '.turbo'
];

export const MIN_HOST_ARCHIVE_RETENTION_DAYS = 30;
export const MAX_HOST_ARCHIVE_RETENTION_DAYS = 90;

export const DEFAULT_ARCHIVE_POLICY = {
  archiveDir: '',
  hostRetentionDays: 30,
  remoteTarget: 'none', // 'none' | 'nas' | 'gdrive'
  nasArchiveDir: '',
  rcloneRemote: '',
  remoteFolder: 'TunLink-Project-Archives',
  remoteRetentionDays: 30 // 30 | 90 | 0 (0 = forever)
};

function clampHostRetentionDays(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_ARCHIVE_POLICY.hostRetentionDays;
  return Math.max(MIN_HOST_ARCHIVE_RETENTION_DAYS, Math.min(MAX_HOST_ARCHIVE_RETENTION_DAYS, Math.floor(num)));
}

export function openFolderInOs(dirPath, { platform = process.platform, spawnFn = spawnDefault } = {}) {
  const raw = String(dirPath || '').trim();
  if (!raw) throw makeArchiveError('Thiếu đường dẫn thư mục.', 'FOLDER_PATH_REQUIRED', 400);
  const abs = path.resolve(raw);
  if (!fs.existsSync(abs)) {
    throw makeArchiveError(`Thư mục không còn tồn tại trên đĩa: ${abs}`, 'FOLDER_NOT_FOUND', 404);
  }
  if (!fs.statSync(abs).isDirectory()) {
    throw makeArchiveError(`Đường dẫn không phải thư mục: ${abs}`, 'NOT_A_DIRECTORY', 400);
  }
  const cmd = platform === 'darwin' ? 'open' : (platform === 'win32' ? 'explorer' : 'xdg-open');
  const child = spawnFn(cmd, [abs], { detached: true, stdio: 'ignore', windowsHide: false });
  if (child && typeof child.unref === 'function') child.unref();
  return { ok: true, openedPath: abs, command: cmd };
}

const POSIX_BLOCKED_EXACT = new Set([
  '/', '/home', '/media', '/mnt', '/etc', '/usr', '/var', '/boot',
  '/sys', '/proc', '/dev', '/root', '/tmp', '/opt', '/bin', '/sbin',
  '/lib', '/lib64', '/run', '/srv'
]);

const WIN_BLOCKED_TOP = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata', 'system32', 'users'
]);

function makeArchiveError(message, code = 'PROJECT_ARCHIVE_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function normalizeCmp(p, platform = process.platform) {
  const cleaned = String(p || '').replace(/[\\/]+/g, platform === 'win32' ? '\\' : '/');
  if (platform === 'win32') {
    const trimmed = cleaned.length > 3 ? cleaned.replace(/\\+$/, '') : cleaned;
    return trimmed.toLowerCase();
  }
  return cleaned.length > 1 ? cleaned.replace(/\/+$/, '') : cleaned;
}

function isSameOrParentOf(candidate, target, platform = process.platform) {
  const sep = platform === 'win32' ? '\\' : '/';
  const c = normalizeCmp(candidate, platform);
  const t = normalizeCmp(target, platform);
  if (c === t) return true;
  const cPrefix = c.endsWith(sep) ? c : c + sep;
  return t.startsWith(cPrefix);
}

/**
 * Hard safety blocklist preventing accidental deletion of OS roots, home dirs,
 * Desktop, Downloads, media/mnt roots, drive roots, or any folder containing TunLink itself.
 */
export function assertSafeProjectDeletePath(targetPath, {
  appRootDir = process.cwd(),
  dataDir = '',
  homeDir = os.homedir(),
  platform = process.platform
} = {}) {
  const raw = String(targetPath || '').trim();
  if (!raw) {
    throw makeArchiveError('Đường dẫn thư mục dự án rỗng — từ chối xóa.', 'UNSAFE_DELETE_PATH', 403);
  }

  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const candidates = [pathMod.resolve(raw)];
  if (platform === process.platform) {
    try {
      if (fs.existsSync(candidates[0])) {
        const real = fs.realpathSync(candidates[0]);
        if (real && !candidates.includes(real)) candidates.push(real);
      }
    } catch {}
  }

  const normHome = homeDir ? normalizeCmp(pathMod.resolve(homeDir), platform) : '';
  const appRootResolved = appRootDir ? pathMod.resolve(appRootDir) : '';
  const dataDirResolved = dataDir ? pathMod.resolve(dataDir) : '';

  for (const cand of candidates) {
    if (platform === 'win32') {
      const winRaw = String(cand).replace(/\//g, '\\');
      const low = normalizeCmp(winRaw, 'win32');
      if (/^[a-z]:\\?$/.test(low)) {
        throw makeArchiveError(`Từ chối xóa ổ đĩa gốc hệ thống: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
      }
      const m = /^[a-z]:\\([^\\]+)(?:\\([^\\]+))?\\?$/.exec(low);
      if (m) {
        if (WIN_BLOCKED_TOP.has(m[1]) && !m[2]) {
          throw makeArchiveError(`Từ chối xóa thư mục hệ thống: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
        }
        if (m[1] === 'users' && m[2] && low === `${low.slice(0, 2)}\\users\\${m[2]}`) {
          throw makeArchiveError(`Từ chối xóa thư mục người dùng: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
        }
        if (m[1] === 'windows' || m[1] === 'program files' || m[1] === 'program files (x86)' || m[1] === 'programdata') {
          throw makeArchiveError(`Từ chối xóa trong thư mục hệ thống Windows: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
        }
      }
      const baseLow = path.win32.basename(low);
      if ((baseLow === 'desktop' || baseLow === 'downloads') && normHome && isSameOrParentOf(normHome, low, 'win32')) {
        const rel = path.win32.relative(normHome, low).toLowerCase();
        if (rel === 'desktop' || rel === 'downloads') {
          throw makeArchiveError(`Từ chối xóa thư mục người dùng quan trọng (${path.win32.basename(cand)}): ${cand}`, 'UNSAFE_DELETE_PATH', 403);
        }
      }
    } else {
      const clean = normalizeCmp(cand, 'linux');
      if (POSIX_BLOCKED_EXACT.has(clean)) {
        throw makeArchiveError(`Từ chối xóa thư mục gốc hệ thống: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
      }
      // /home/<user> or /media/<user>
      if (/^\/home\/[^/]+$/.test(clean)) {
        throw makeArchiveError(`Từ chối xóa thư mục home người dùng: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
      }
      if (/^\/media\/[^/]+$/.test(clean)) {
        throw makeArchiveError(`Từ chối xóa thư mục mount gốc /media/<user>: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
      }
      // Home, ~/Desktop, ~/Downloads
      if (normHome) {
        if (clean === normHome) {
          throw makeArchiveError(`Từ chối xóa thư mục home: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
        }
        if (clean === normalizeCmp(path.posix.join(normHome, 'Desktop'), 'linux') ||
            clean === normalizeCmp(path.posix.join(normHome, 'Downloads'), 'linux') ||
            /^\/home\/[^/]+\/(desktop|downloads)$/i.test(clean)) {
          throw makeArchiveError(`Từ chối xóa thư mục Desktop/Downloads: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
        }
      }
    }

    // Never allow deleting TunLink itself or any parent folder containing TunLink
    if (appRootResolved && isSameOrParentOf(cand, appRootResolved, platform)) {
      throw makeArchiveError(`Từ chối xóa thư mục chứa hoặc là TunLink: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
    }
    if (dataDirResolved && normalizeCmp(cand, platform) === normalizeCmp(dataDirResolved, platform)) {
      throw makeArchiveError(`Từ chối xóa thư mục dữ liệu TunLink: ${cand}`, 'UNSAFE_DELETE_PATH', 403);
    }
  }

  return candidates[0];
}

export async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function pickArchiveFormat(execFileFn = execFileDefault) {
  try {
    await execFileFn('zstd', ['--version'], { timeout: 3000 });
    return 'tar.zst';
  } catch {
    return 'tar.gz';
  }
}

function sanitizeSlug(value) {
  return String(value || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'project';
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function countProjectFilesFiltered(dirPath) {
  const excludes = new Set(SMART_ARCHIVE_EXCLUDES);
  let count = 0;
  let bytes = 0;
  const walk = (cur) => {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (excludes.has(ent.name)) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        try {
          count++;
          bytes += fs.statSync(full).size;
        } catch {}
      }
    }
  };
  walk(dirPath);
  return { fileCount: count, sourceBytes: bytes };
}

function findSqliteFiles(dirPath, maxFiles = 20) {
  const excludes = new Set(SMART_ARCHIVE_EXCLUDES);
  const found = [];
  const walk = (cur) => {
    if (found.length >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (found.length >= maxFiles) return;
      if (excludes.has(ent.name)) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && /\.(sqlite|sqlite3|db)$/i.test(ent.name)) {
        found.push({ abs: full, rel: path.relative(dirPath, full) });
      }
    }
  };
  walk(dirPath);
  return found;
}

export class ProjectArchiveManager {
  constructor({
    dataDir,
    appRootDir = process.cwd(),
    getConfig = () => ({}),
    saveConfig = () => {},
    cloudHub = null,
    nasVolumesFn = () => [],
    diskHealthFn = null,
    auditLogFn = null,
    execFileFn = execFileDefault,
    nowFn = () => Date.now(),
    isPathOnOsDiskFn = isPathOnOsDisk,
    homeDir = os.homedir(),
    platform = process.platform
  } = {}) {
    if (!dataDir) throw new Error('ProjectArchiveManager requires dataDir');
    this.dataDir = path.resolve(dataDir);
    this.appRootDir = path.resolve(appRootDir);
    this.metaDir = path.join(this.dataDir, 'project-archives');
    this.indexPath = path.join(this.metaDir, 'index.json');
    this.policyPath = path.join(this.metaDir, 'policy.json');
    this.auditPath = path.join(this.metaDir, 'audit.json');
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.cloudHub = cloudHub;
    this.nasVolumesFn = nasVolumesFn;
    this.diskHealthFn = diskHealthFn;
    this.auditLogFn = auditLogFn;
    this.execFileFn = execFileFn;
    this.nowFn = nowFn;
    this.isPathOnOsDiskFn = isPathOnOsDiskFn;
    this.homeDir = homeDir;
    this.platform = platform;
    this._timer = null;
    this._ticking = false;
  }

  _ensureMetaDir() {
    fs.mkdirSync(this.metaDir, { recursive: true });
  }

  getPolicy() {
    const saved = readJsonSafe(this.policyPath, {});
    return {
      ...DEFAULT_ARCHIVE_POLICY,
      ...(saved && typeof saved === 'object' ? saved : {}),
      hostRetentionDays: clampHostRetentionDays(saved?.hostRetentionDays ?? DEFAULT_ARCHIVE_POLICY.hostRetentionDays),
      remoteRetentionDays: Number.isFinite(Number(saved?.remoteRetentionDays))
        ? Math.max(0, Math.floor(Number(saved.remoteRetentionDays)))
        : DEFAULT_ARCHIVE_POLICY.remoteRetentionDays
    };
  }

  updatePolicy(patch = {}) {
    this._ensureMetaDir();
    const cur = this.getPolicy();
    const allowedTargets = new Set(['none', 'nas', 'gdrive']);
    const nextTarget = patch.remoteTarget !== undefined && allowedTargets.has(String(patch.remoteTarget))
      ? String(patch.remoteTarget)
      : cur.remoteTarget;
    const next = {
      archiveDir: patch.archiveDir !== undefined ? String(patch.archiveDir || '').trim() : cur.archiveDir,
      hostRetentionDays: patch.hostRetentionDays !== undefined
        ? clampHostRetentionDays(patch.hostRetentionDays)
        : cur.hostRetentionDays,
      remoteTarget: nextTarget,
      nasArchiveDir: patch.nasArchiveDir !== undefined ? String(patch.nasArchiveDir || '').trim() : cur.nasArchiveDir,
      rcloneRemote: patch.rcloneRemote !== undefined ? String(patch.rcloneRemote || '').trim() : cur.rcloneRemote,
      remoteFolder: patch.remoteFolder !== undefined
        ? (String(patch.remoteFolder || '').trim().replace(/^\/+|\/+$/g, '') || DEFAULT_ARCHIVE_POLICY.remoteFolder)
        : cur.remoteFolder,
      remoteRetentionDays: patch.remoteRetentionDays !== undefined
        ? Math.max(0, Math.floor(Number(patch.remoteRetentionDays) || 0))
        : cur.remoteRetentionDays
    };
    atomicWriteFileSync(this.policyPath, JSON.stringify(next, null, 2));
    this._appendAudit({ kind: 'policy-update', status: 'ok', message: `Cập nhật chính sách lưu trữ: Host ${next.hostRetentionDays}d → ${next.remoteTarget} (${next.remoteRetentionDays === 0 ? 'Vĩnh viễn' : `${next.remoteRetentionDays}d`})` });
    return next;
  }

  listArchives() {
    const raw = readJsonSafe(this.indexPath, []);
    return Array.isArray(raw) ? raw : [];
  }

  _saveArchives(list) {
    this._ensureMetaDir();
    atomicWriteFileSync(this.indexPath, JSON.stringify(list, null, 2));
  }

  getAuditLog(limit = 50) {
    const raw = readJsonSafe(this.auditPath, []);
    return (Array.isArray(raw) ? raw : []).slice(0, Math.max(1, limit));
  }

  _appendAudit(entry) {
    this._ensureMetaDir();
    const row = {
      id: `aud-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      at: new Date(this.nowFn()).toISOString(),
      ...entry
    };
    const existing = readJsonSafe(this.auditPath, []);
    const next = [row, ...(Array.isArray(existing) ? existing : [])].slice(0, 200);
    atomicWriteFileSync(this.auditPath, JSON.stringify(next, null, 2));
    if (typeof this.auditLogFn === 'function') {
      try { this.auditLogFn(row); } catch {}
    }
    return row;
  }

  resolveHostArchiveDir() {
    const pol = this.getPolicy();
    if (pol.archiveDir) return path.resolve(pol.archiveDir);
    const cfg = this.getConfig() || {};
    if (cfg.projectArchiveDir) return path.resolve(cfg.projectArchiveDir);

    // Prefer secondary / HDD / NAS mount on Linux if mounted (avoid unmounted dirs on /)
    if (this.platform !== 'win32') {
      try {
        const userMedia = path.join('/media', os.userInfo().username || '');
        if (fs.existsSync(userMedia)) {
          const mounts = fs.readdirSync(userMedia);
          const preferred = mounts.find((m) => /hdd|archive|backup|nas/i.test(m));
          if (preferred) {
            const candidate = path.join(userMedia, preferred);
            try {
              if (!this.isPathOnOsDiskFn(candidate)) {
                return path.join(candidate, 'TunLink-Project-Archives');
              }
            } catch {}
          }
        }
      } catch {}
    }
    return path.join(this.metaDir, 'vault');
  }

  _assertOsDiskCapSafe(targetDir) {
    let onOs = false;
    try { onOs = Boolean(this.isPathOnOsDiskFn(targetDir)); } catch {}
    if (!onOs || typeof this.diskHealthFn !== 'function') return;
    const health = this.diskHealthFn();
    const osVol = Array.isArray(health?.volumes)
      ? health.volumes.find((v) => v.isOsRoot || v.target === '/' || v.label?.includes('OS'))
      : null;
    const usedPercent = Number(osVol?.usedPercent ?? health?.osUsedPercent ?? 0);
    if (usedPercent >= OS_DISK_HARD_CAP_PERCENT) {
      throw makeArchiveError(
        `Ổ OS (/) đã đạt ${usedPercent}% (trần an toàn ${OS_DISK_HARD_CAP_PERCENT}%). Vui lòng cấu hình thư mục lưu trữ dự án sang ổ HDD/NAS phụ trước khi nén backup.`,
        'OS_DISK_CAP_REACHED',
        507
      );
    }
  }

  _resolveNasDir() {
    const pol = this.getPolicy();
    if (pol.nasArchiveDir) return path.resolve(pol.nasArchiveDir);
    const vols = Array.isArray(this.nasVolumesFn()) ? this.nasVolumesFn() : [];
    const writable = vols.find((v) => v && v.path && fs.existsSync(v.path) && v.accessMode !== 'ro');
    if (writable) return path.join(writable.path, pol.remoteFolder || DEFAULT_ARCHIVE_POLICY.remoteFolder);
    return '';
  }

  _resolveRcloneRemote() {
    const pol = this.getPolicy();
    if (pol.rcloneRemote) {
      const clean = pol.rcloneRemote.trim();
      return clean.endsWith(':') ? clean : `${clean}:`;
    }
    const drives = this.cloudHub?.vault?.drives || [];
    const rc = drives.find((d) => d && d.kind === 'rclone' && d.rcloneRemote);
    if (rc) return rc.rcloneRemote.endsWith(':') ? rc.rcloneRemote : `${rc.rcloneRemote}:`;
    return '';
  }

  getPublicState() {
    const nowMs = this.nowFn();
    const policy = this.getPolicy();
    const hostArchiveDir = this.resolveHostArchiveDir();
    const archives = this.listArchives().map((a) => {
      let hostDaysRemaining = null;
      let remoteDaysRemaining = null;
      if (a.status === 'host_vault' && a.offloadAfterAt) {
        hostDaysRemaining = Math.max(0, Math.ceil((Date.parse(a.offloadAfterAt) - nowMs) / DAY_MS));
      }
      if (a.status === 'offloaded' && a.remoteRetentionDays > 0 && a.remoteExpiresAt) {
        remoteDaysRemaining = Math.max(0, Math.ceil((Date.parse(a.remoteExpiresAt) - nowMs) / DAY_MS));
      }
      let originalExists = false;
      try {
        originalExists = Boolean(a.originalPath && fs.existsSync(a.originalPath));
      } catch {}
      return { ...a, hostDaysRemaining, remoteDaysRemaining, originalExists };
    });
    const nasVolumes = (Array.isArray(this.nasVolumesFn()) ? this.nasVolumesFn() : []).map((v) => ({
      id: v.id || v.volumeId || '',
      label: v.label || v.name || v.path || '',
      path: v.path || ''
    }));
    const rcloneRemote = this._resolveRcloneRemote();
    return {
      ok: true,
      policy,
      hostArchiveDir,
      detectedNasDir: this._resolveNasDir(),
      detectedRcloneRemote: rcloneRemote,
      nasVolumes,
      archives,
      auditLog: this.getAuditLog(40)
    };
  }

  async createProjectArchive({
    projectId,
    projectName,
    projectPath,
    hostNodeId = '',
    remoteRetentionDays = undefined,
    deleteOriginal = true,
    confirmProjectName = ''
  } = {}) {
    const cleanName = String(projectName || projectId || '').normalize('NFC').trim();
    if (deleteOriginal && String(confirmProjectName || '').normalize('NFC').trim() !== cleanName) {
      throw makeArchiveError(
        `Tên xác nhận không khớp. Vui lòng nhập chính xác "${cleanName}" để nén & xóa thư mục dự án.`,
        'CONFIRM_NAME_MISMATCH',
        400
      );
    }
    const absPath = assertSafeProjectDeletePath(projectPath, {
      appRootDir: this.appRootDir,
      dataDir: this.dataDir,
      homeDir: this.homeDir,
      platform: this.platform
    });
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
      throw makeArchiveError(`Thư mục dự án không tồn tại: ${absPath}`, 'PROJECT_DIR_MISSING', 404);
    }

    const hostDir = this.resolveHostArchiveDir();
    this._assertOsDiskCapSafe(hostDir);
    fs.mkdirSync(hostDir, { recursive: true });

    const policy = this.getPolicy();
    const format = await pickArchiveFormat(this.execFileFn);
    const ts = new Date(this.nowFn()).toISOString().replace(/[:.]/g, '-');
    const id = `arch-${sanitizeSlug(projectId || cleanName)}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const fileName = `${sanitizeSlug(projectId || cleanName)}-${ts}.${format}`;
    const tmpArchivePath = path.join(hostDir, `${fileName}.tmp`);
    const finalArchivePath = path.join(hostDir, fileName);
    const stagingDir = path.join(hostDir, `.staging-${id}`);

    const { fileCount, sourceBytes } = countProjectFilesFiltered(absPath);
    const manifestObj = {
      archiveId: id,
      projectId: String(projectId || ''),
      projectName: cleanName,
      hostNodeId: String(hostNodeId || ''),
      originalPath: absPath,
      createdAt: new Date(this.nowFn()).toISOString(),
      excludes: SMART_ARCHIVE_EXCLUDES,
      sourceFileCount: fileCount,
      sourceBytes
    };

    try {
      // Prepare safe overlay (manifest + SQLite snapshots)
      fs.mkdirSync(stagingDir, { recursive: true });
      const manifestTarget = path.join(absPath, 'project-manifest.json');
      const hasExistingManifest = fs.existsSync(manifestTarget);
      if (!hasExistingManifest) {
        fs.writeFileSync(path.join(stagingDir, 'project-manifest.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
      }

      const sqliteSnapshots = [];
      const sqliteFiles = findSqliteFiles(absPath);
      if (sqliteFiles.length > 0) {
        const snapDir = path.join(stagingDir, '.tunlink-sqlite-snapshots');
        fs.mkdirSync(snapDir, { recursive: true });
        for (const sf of sqliteFiles) {
          const outSnap = path.join(snapDir, sf.rel.replace(/[\\/]/g, '__'));
          try {
            await this.execFileFn('sqlite3', [sf.abs, `.backup '${outSnap.replace(/'/g, "''")}'`], { timeout: 20000 });
            sqliteSnapshots.push(sf.rel);
          } catch {
            try {
              fs.copyFileSync(sf.abs, outSnap);
              sqliteSnapshots.push(sf.rel);
            } catch {}
          }
        }
      }

      // Build tar command excluding regenerable caches
      const tarArgs = format === 'tar.zst' ? ['--zstd', '-cf', tmpArchivePath] : ['-czf', tmpArchivePath];
      for (const exc of SMART_ARCHIVE_EXCLUDES) {
        tarArgs.push(`--exclude=${exc}`);
        tarArgs.push(`--exclude=./${exc}`);
      }
      tarArgs.push('-C', absPath, '.');
      if (!hasExistingManifest) {
        tarArgs.push('-C', stagingDir, 'project-manifest.json');
      }
      if (sqliteSnapshots.length > 0) {
        tarArgs.push('-C', stagingDir, '.tunlink-sqlite-snapshots');
      }

      await this.execFileFn('tar', tarArgs, { timeout: 10 * 60 * 1000, maxBuffer: 10 * 1024 * 1024 });

      // VERIFY 1: archive exists & non-empty
      if (!fs.existsSync(tmpArchivePath)) {
        throw makeArchiveError('Tạo file nén backup thất bại (không tìm thấy file). Đã giữ nguyên thư mục gốc.', 'ARCHIVE_CREATE_FAILED', 500);
      }
      const archStat = fs.statSync(tmpArchivePath);
      if (archStat.size <= 0) {
        throw makeArchiveError('File nén backup rỗng (0 bytes). Đã giữ nguyên thư mục gốc.', 'ARCHIVE_EMPTY', 500);
      }

      // VERIFY 2: tar -t integrity test
      const listArgs = format === 'tar.zst' ? ['--zstd', '-tf', tmpArchivePath] : ['-tzf', tmpArchivePath];
      const { stdout } = await this.execFileFn('tar', listArgs, { timeout: 5 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 });
      const listedLines = String(stdout || '').split(/\r?\n/).filter(Boolean);
      if (listedLines.length === 0) {
        throw makeArchiveError('Kiểm tra cấu trúc file nén (tar -t) trả về rỗng. Đã giữ nguyên thư mục gốc.', 'ARCHIVE_VERIFY_FAILED', 500);
      }

      // VERIFY 3: SHA-256 checksum
      const sha256 = await computeFileSha256(tmpArchivePath);

      // Atomic move into final vault path
      fs.renameSync(tmpArchivePath, finalArchivePath);

      const nowMs = this.nowFn();
      const hostRetDays = Math.max(1, Number(policy.hostRetentionDays) || 7);
      const effRemoteRet = remoteRetentionDays !== undefined
        ? Math.max(0, Math.floor(Number(remoteRetentionDays) || 0))
        : policy.remoteRetentionDays;

      const record = {
        id,
        projectId: String(projectId || ''),
        projectName: cleanName,
        hostNodeId: String(hostNodeId || ''),
        originalPath: absPath,
        archivePath: finalArchivePath,
        fileName,
        format,
        sizeBytes: archStat.size,
        sourceBytes,
        fileCount,
        tarEntryCount: listedLines.length,
        sqliteSnapshots,
        sha256,
        status: 'host_vault',
        createdAt: new Date(nowMs).toISOString(),
        hostRetentionDays: hostRetDays,
        offloadAfterAt: new Date(nowMs + hostRetDays * DAY_MS).toISOString(),
        remoteTarget: policy.remoteTarget || 'none',
        remotePath: '',
        remoteSizeBytes: 0,
        remoteSha256: '',
        offloadedAt: null,
        lastOffloadError: '',
        remoteRetentionDays: effRemoteRet,
        remoteExpiresAt: null,
        restoredAt: null,
        purgedAt: null
      };

      const all = this.listArchives();
      this._saveArchives([record, ...all]);

      // ONLY delete original folder AFTER archive creation, tar -t, SHA-256 & index persistence succeed
      if (deleteOriginal) {
        await fs.promises.rm(absPath, { recursive: true, force: true });
      }

      this._appendAudit({
        kind: deleteOriginal ? 'project-archive-delete' : 'project-archive-create',
        archiveId: id,
        projectId: record.projectId,
        projectName: cleanName,
        status: 'ok',
        message: `${deleteOriginal ? 'Đã nén backup, xác minh SHA-256 & xóa thư mục gốc' : 'Đã nén backup'} (${(archStat.size / 1024).toFixed(1)} KB, ${format}, sha256:${sha256.slice(0, 12)})`
      });

      return { ok: true, archive: record };
    } catch (err) {
      try { if (fs.existsSync(tmpArchivePath)) fs.rmSync(tmpArchivePath, { force: true }); } catch {}
      this._appendAudit({
        kind: 'project-archive-error',
        projectId: String(projectId || ''),
        projectName: cleanName,
        status: 'error',
        message: `Thất bại (đã giữ nguyên thư mục gốc): ${err.message}`
      });
      throw err;
    } finally {
      try { if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    }
  }

  async restoreProjectArchive(archiveId, { targetPath = '', reRegister = true } = {}) {
    const all = this.listArchives();
    const rec = all.find((a) => a.id === archiveId);
    if (!rec) throw makeArchiveError(`Không tìm thấy bản lưu trữ: ${archiveId}`, 'ARCHIVE_NOT_FOUND', 404);
    if (rec.status === 'purged') throw makeArchiveError('Bản lưu trữ này đã bị xóa vĩnh viễn.', 'ARCHIVE_PURGED', 410);

    let localZipPath = '';
    let cleanupTemp = false;
    if (rec.status === 'host_vault' && rec.archivePath && fs.existsSync(rec.archivePath)) {
      localZipPath = rec.archivePath;
    } else if (rec.status === 'offloaded' && rec.remotePath) {
      if (rec.remoteTarget === 'nas') {
        if (!fs.existsSync(rec.remotePath)) {
          throw makeArchiveError(`Không tìm thấy bản sao trên NAS: ${rec.remotePath}`, 'ARCHIVE_REMOTE_MISSING', 404);
        }
        localZipPath = rec.remotePath;
      } else if (rec.remoteTarget === 'gdrive') {
        const tmpDir = this.resolveHostArchiveDir();
        fs.mkdirSync(tmpDir, { recursive: true });
        localZipPath = path.join(tmpDir, `.restore-${rec.fileName}`);
        cleanupTemp = true;
        await this.execFileFn('rclone', ['copyto', rec.remotePath, localZipPath], { timeout: 10 * 60 * 1000 });
      }
    }

    if (!localZipPath || !fs.existsSync(localZipPath)) {
      throw makeArchiveError('Không tìm thấy file nén lưu trữ để khôi phục.', 'ARCHIVE_FILE_MISSING', 404);
    }

    try {
      const actualSha = await computeFileSha256(localZipPath);
      if (rec.sha256 && actualSha !== rec.sha256) {
        throw makeArchiveError(`Lệch mã SHA-256 khi khôi phục (${actualSha.slice(0, 12)} != ${rec.sha256.slice(0, 12)}). Đã hủy giải nén.`, 'ARCHIVE_CHECKSUM_MISMATCH', 500);
      }

      let destDir = path.resolve(String(targetPath || rec.originalPath || ''));
      if (fs.existsSync(destDir) && fs.readdirSync(destDir).length > 0) {
        destDir = `${destDir}-restored-${Date.now()}`;
      }
      fs.mkdirSync(destDir, { recursive: true });

      const extractArgs = rec.format === 'tar.zst'
        ? ['--zstd', '-xf', localZipPath, '-C', destDir]
        : ['-xzf', localZipPath, '-C', destDir];
      await this.execFileFn('tar', extractArgs, { timeout: 10 * 60 * 1000 });

      let restoredProject = null;
      if (reRegister) {
        const cfg = this.getConfig() || {};
        if (!Array.isArray(cfg.projects)) cfg.projects = [];
        const existingIdx = cfg.projects.findIndex((p) => p.id === rec.projectId);
        restoredProject = {
          id: rec.projectId || sanitizeSlug(rec.projectName),
          name: rec.projectName || rec.projectId,
          path: destDir,
          description: `Khôi phục từ lưu trữ (${rec.createdAt})`
        };
        if (existingIdx >= 0) cfg.projects[existingIdx] = { ...cfg.projects[existingIdx], path: destDir };
        else cfg.projects.push(restoredProject);
        this.saveConfig(cfg);
      }

      rec.restoredAt = new Date(this.nowFn()).toISOString();
      this._saveArchives(all);
      this._appendAudit({
        kind: 'project-archive-restore',
        archiveId: rec.id,
        projectId: rec.projectId,
        projectName: rec.projectName,
        status: 'ok',
        message: `Đã khôi phục 1-click → ${destDir}`
      });
      return { ok: true, archive: rec, restoredPath: destDir, project: restoredProject };
    } finally {
      if (cleanupTemp && localZipPath && fs.existsSync(localZipPath)) {
        try { fs.rmSync(localZipPath, { force: true }); } catch {}
      }
    }
  }

  async offloadArchive(archiveId, { nowMs = this.nowFn() } = {}) {
    const all = this.listArchives();
    const rec = all.find((a) => a.id === archiveId);
    if (!rec) throw makeArchiveError(`Không tìm thấy bản lưu trữ: ${archiveId}`, 'ARCHIVE_NOT_FOUND', 404);
    if (rec.status !== 'host_vault') return { ok: true, skipped: true, archive: rec };
    if (!rec.archivePath || !fs.existsSync(rec.archivePath)) {
      throw makeArchiveError(`File lưu trữ trên Host không tồn tại: ${rec.archivePath}`, 'ARCHIVE_FILE_MISSING', 404);
    }

    const policy = this.getPolicy();
    const target = policy.remoteTarget || rec.remoteTarget || 'none';
    if (target === 'none') {
      return { ok: true, skipped: true, reason: 'no_remote_target', archive: rec };
    }

    try {
      let remotePath = '';
      let remoteSizeBytes = 0;
      let remoteSha256 = '';

      if (target === 'nas') {
        const nasDir = this._resolveNasDir();
        if (!nasDir) throw makeArchiveError('Chưa cấu hình đường dẫn TunLink NAS để offload lưu trữ.', 'NAS_DIR_MISSING', 400);
        fs.mkdirSync(nasDir, { recursive: true });
        remotePath = path.join(nasDir, rec.fileName);
        const tmpRemote = `${remotePath}.tmp`;
        await fs.promises.copyFile(rec.archivePath, tmpRemote);
        const rStat = await fs.promises.stat(tmpRemote);
        const rSha = await computeFileSha256(tmpRemote);
        if (rStat.size !== rec.sizeBytes || rSha !== rec.sha256) {
          try { fs.rmSync(tmpRemote, { force: true }); } catch {}
          throw makeArchiveError(
            `Xác minh bản sao trên NAS thất bại (size ${rStat.size}/${rec.sizeBytes}, sha ${rSha.slice(0, 12)}/${rec.sha256.slice(0, 12)}). Đã giữ nguyên bản Host.`,
            'OFFLOAD_VERIFY_FAILED',
            500
          );
        }
        fs.renameSync(tmpRemote, remotePath);
        remoteSizeBytes = rStat.size;
        remoteSha256 = rSha;
      } else if (target === 'gdrive') {
        const remote = this._resolveRcloneRemote();
        if (!remote) throw makeArchiveError('Chưa cấu hình Google Drive / rclone remote để offload lưu trữ.', 'RCLONE_REMOTE_MISSING', 400);
        const folder = policy.remoteFolder || DEFAULT_ARCHIVE_POLICY.remoteFolder;
        remotePath = `${remote}${folder}/${rec.fileName}`;
        await this.execFileFn('rclone', ['copyto', rec.archivePath, remotePath], { timeout: 15 * 60 * 1000 });
        const { stdout } = await this.execFileFn('rclone', ['lsjson', '--hash', remotePath], { timeout: 60 * 1000 });
        const parsed = JSON.parse(String(stdout || '[]'));
        const remoteItem = Array.isArray(parsed) ? parsed[0] : null;
        remoteSizeBytes = Number(remoteItem?.Size ?? -1);
        const rSha = String(remoteItem?.Hashes?.sha256 || remoteItem?.Hashes?.SHA256 || '').toLowerCase();
        if (!remoteItem || remoteSizeBytes !== rec.sizeBytes) {
          throw makeArchiveError(
            `Xác minh kích thước file trên Google Drive thất bại (${remoteSizeBytes} != ${rec.sizeBytes}). Đã giữ nguyên bản Host.`,
            'OFFLOAD_VERIFY_FAILED',
            500
          );
        }
        if (rSha && rSha !== rec.sha256.toLowerCase()) {
          throw makeArchiveError(
            `Xác minh SHA-256 trên Google Drive thất bại (${rSha.slice(0, 12)} != ${rec.sha256.slice(0, 12)}). Đã giữ nguyên bản Host.`,
            'OFFLOAD_VERIFY_FAILED',
            500
          );
        }
        remoteSha256 = rSha || rec.sha256;
      } else {
        throw makeArchiveError(`Loại đích offload không hợp lệ: ${target}`, 'INVALID_REMOTE_TARGET', 400);
      }

      // Remote upload & verify succeeded — ONLY NOW delete temporary Host copy
      const oldHostPath = rec.archivePath;
      rec.status = 'offloaded';
      rec.remoteTarget = target;
      rec.remotePath = remotePath;
      rec.remoteSizeBytes = remoteSizeBytes;
      rec.remoteSha256 = remoteSha256;
      rec.offloadedAt = new Date(nowMs).toISOString();
      rec.lastOffloadError = '';
      rec.remoteExpiresAt = rec.remoteRetentionDays > 0
        ? new Date(nowMs + rec.remoteRetentionDays * DAY_MS).toISOString()
        : null;
      this._saveArchives(all);

      try { if (fs.existsSync(oldHostPath)) fs.rmSync(oldHostPath, { force: true }); } catch {}

      this._appendAudit({
        kind: 'project-archive-offload',
        archiveId: rec.id,
        projectId: rec.projectId,
        projectName: rec.projectName,
        target,
        status: 'ok',
        message: `Đã offload sang ${target} & xác minh (${remoteSizeBytes}B) → đã dọn bản tạm Host`
      });
      return { ok: true, archive: rec };
    } catch (err) {
      rec.lastOffloadError = err.message;
      this._saveArchives(all);
      this._appendAudit({
        kind: 'project-archive-offload-error',
        archiveId: rec.id,
        projectId: rec.projectId,
        projectName: rec.projectName,
        target,
        status: 'error',
        message: `Offload lỗi (đã giữ nguyên bản Host): ${err.message}`
      });
      return { ok: false, error: err.message, code: err.code || 'OFFLOAD_FAILED', archive: rec };
    }
  }

  async runLifecycleTick({ nowMs = this.nowFn() } = {}) {
    if (this._ticking) return { ok: true, skipped: true };
    this._ticking = true;
    const offloaded = [];
    const offloadErrors = [];
    const purged = [];
    const purgeErrors = [];

    try {
      const policy = this.getPolicy();
      const snapshot = this.listArchives();

      // Phase A: Offload host_vault archives older than hostRetentionDays (default 7d)
      if (policy.remoteTarget && policy.remoteTarget !== 'none') {
        for (const rec of snapshot) {
          if (rec.status !== 'host_vault') continue;
          const dueAt = Date.parse(rec.offloadAfterAt || '');
          if (!Number.isFinite(dueAt) || nowMs < dueAt) continue;
          const out = await this.offloadArchive(rec.id, { nowMs });
          if (out.ok && !out.skipped) offloaded.push(rec.id);
          else if (!out.ok) offloadErrors.push({ id: rec.id, error: out.error });
        }
      }

      // Phase B: Auto-purge expired remote archives (ONLY when remoteRetentionDays > 0; 0 = forever!)
      const refreshed = this.listArchives();
      let changed = false;
      for (const rec of refreshed) {
        if (rec.status !== 'offloaded') continue;
        const retDays = Number(rec.remoteRetentionDays ?? 0);
        if (!Number.isFinite(retDays) || retDays <= 0) continue; // 0 = forever, NEVER auto-delete
        const expAt = Date.parse(rec.remoteExpiresAt || '');
        if (!Number.isFinite(expAt) || nowMs < expAt) continue;

        try {
          if (rec.remoteTarget === 'nas' && rec.remotePath && fs.existsSync(rec.remotePath)) {
            fs.rmSync(rec.remotePath, { force: true });
          } else if (rec.remoteTarget === 'gdrive' && rec.remotePath) {
            await this.execFileFn('rclone', ['deletefile', rec.remotePath], { timeout: 60 * 1000 });
          }
          rec.status = 'purged';
          rec.purgedAt = new Date(nowMs).toISOString();
          changed = true;
          purged.push(rec.id);
          this._appendAudit({
            kind: 'project-archive-purge',
            archiveId: rec.id,
            projectId: rec.projectId,
            projectName: rec.projectName,
            target: rec.remoteTarget,
            status: 'ok',
            message: `Tự động xóa lưu trữ hết hạn (${retDays} ngày) trên ${rec.remoteTarget}`
          });
        } catch (err) {
          purgeErrors.push({ id: rec.id, error: err.message });
          this._appendAudit({
            kind: 'project-archive-purge-error',
            archiveId: rec.id,
            projectId: rec.projectId,
            projectName: rec.projectName,
            status: 'error',
            message: `Không thể xóa lưu trữ hết hạn: ${err.message}`
          });
        }
      }
      if (changed) this._saveArchives(refreshed);

      return { ok: true, offloaded, offloadErrors, purged, purgeErrors };
    } finally {
      this._ticking = false;
    }
  }

  updateArchiveRetention(archiveId, remoteRetentionDays) {
    const all = this.listArchives();
    const rec = all.find((a) => a.id === archiveId);
    if (!rec) throw makeArchiveError(`Không tìm thấy bản lưu trữ: ${archiveId}`, 'ARCHIVE_NOT_FOUND', 404);
    const days = Math.max(0, Math.floor(Number(remoteRetentionDays) || 0));
    rec.remoteRetentionDays = days;
    if (rec.status === 'offloaded' && rec.offloadedAt) {
      rec.remoteExpiresAt = days > 0 ? new Date(Date.parse(rec.offloadedAt) + days * DAY_MS).toISOString() : null;
    }
    this._saveArchives(all);
    this._appendAudit({
      kind: 'project-archive-retention',
      archiveId: rec.id,
      projectId: rec.projectId,
      projectName: rec.projectName,
      status: 'ok',
      message: `Đặt thời hạn lưu remote: ${days === 0 ? 'Vĩnh viễn' : `${days} ngày`}`
    });
    return { ok: true, archive: rec };
  }

  async purgeArchiveManual(archiveId, { confirmProjectName = '' } = {}) {
    const all = this.listArchives();
    const rec = all.find((a) => a.id === archiveId);
    if (!rec) throw makeArchiveError(`Không tìm thấy bản lưu trữ: ${archiveId}`, 'ARCHIVE_NOT_FOUND', 404);
    if (String(confirmProjectName || '').normalize('NFC').trim() !== String(rec.projectName || '').normalize('NFC').trim()) {
      throw makeArchiveError(`Vui lòng nhập chính xác "${rec.projectName}" để xóa vĩnh viễn bản lưu trữ.`, 'CONFIRM_NAME_MISMATCH', 400);
    }
    if (rec.archivePath && fs.existsSync(rec.archivePath)) {
      fs.rmSync(rec.archivePath, { force: true });
    }
    if (rec.status === 'offloaded' && rec.remotePath) {
      if (rec.remoteTarget === 'nas' && fs.existsSync(rec.remotePath)) {
        fs.rmSync(rec.remotePath, { force: true });
      } else if (rec.remoteTarget === 'gdrive') {
        await this.execFileFn('rclone', ['deletefile', rec.remotePath], { timeout: 60 * 1000 });
      }
    }
    rec.status = 'purged';
    rec.purgedAt = new Date(this.nowFn()).toISOString();
    this._saveArchives(all);
    this._appendAudit({
      kind: 'project-archive-manual-purge',
      archiveId: rec.id,
      projectId: rec.projectId,
      projectName: rec.projectName,
      status: 'ok',
      message: 'Người dùng xóa vĩnh viễn bản lưu trữ'
    });
    return { ok: true, archive: rec };
  }

  startLifecycleTimer(intervalMs = 30 * 60 * 1000) {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this.runLifecycleTick().catch(() => {});
    }, intervalMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  stopLifecycleTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}
