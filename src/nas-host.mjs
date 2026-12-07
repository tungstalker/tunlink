import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { detectStorageDevices } from './explorer.mjs';
import { makeNasError } from './nas-webdav.mjs';

const DEFAULT_LOCK_TTL_MS = 30 * 60 * 1000;
const LOCK_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

const WINDOWS_SYSTEM_SKIP = new Set([
  '$recycle.bin',
  'system volume information',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
  'dumpstack.log.tmp',
  'config.msi',
  'recovery'
]);

const MIME_BY_EXT = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.bin': 'application/octet-stream'
};

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function htmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sha256Equal(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? ''), 'utf8').digest();
  const hb = crypto.createHash('sha256').update(String(b ?? ''), 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function getMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function buildEtag(stat) {
  return `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
}

function encodeDavHref(prefix, slug, relSegments, isDirectory) {
  const cleanPrefix = String(prefix || '').replace(/\/+$/, '');
  const segs = ['dav', slug, ...relSegments].map((s) => encodeURIComponent(s));
  let href = `${cleanPrefix}/${segs.join('/')}`;
  if (isDirectory && !href.endsWith('/')) href += '/';
  return href;
}

function normalizePathCompare(p) {
  return process.platform === 'win32' ? String(p).toLowerCase() : String(p);
}

function isInsideRoot(targetPath, rootPath) {
  const cmpTarget = normalizePathCompare(targetPath);
  const cmpRoot = normalizePathCompare(rootPath);
  const rootWithSep = cmpRoot.endsWith(path.sep) ? cmpRoot : cmpRoot + path.sep;
  return cmpTarget === cmpRoot || cmpTarget.startsWith(rootWithSep);
}

function resolveNearestRealPath(targetPath) {
  const missingTail = [];
  let probe = targetPath;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    missingTail.unshift(path.basename(probe));
    probe = parent;
  }
  const realBase = fs.existsSync(probe) ? fs.realpathSync(probe) : probe;
  return missingTail.length > 0 ? path.join(realBase, ...missingTail) : realBase;
}

export function normalizeHostShareSlug(raw, fallback = 'nas-disk') {
  const cleaned = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function resolveSafeShareFsPath(rootPath, relSegments = []) {
  const absRoot = path.resolve(String(rootPath || ''));
  if (!absRoot) {
    throw makeNasError('Đường dẫn gốc ổ đĩa NAS không hợp lệ.', 'NAS_INVALID_PATH', 400);
  }

  const cleanSegments = [];
  for (const rawSeg of relSegments || []) {
    const seg = String(rawSeg || '');
    if (!seg || seg === '.') continue;
    if (/[\x00-\x1f]/.test(seg)) {
      throw makeNasError('Đường dẫn chứa ký tự điều khiển không hợp lệ.', 'NAS_SANDBOX_VIOLATION', 403);
    }
    if (seg === '..' || seg.includes('/') || seg.includes('\\') || /^[a-zA-Z]:/.test(seg)) {
      throw makeNasError('Từ chối truy cập vượt cấp ra ngoài ổ đĩa NAS.', 'NAS_SANDBOX_VIOLATION', 403);
    }
    cleanSegments.push(seg);
  }

  const targetFs = cleanSegments.length > 0 ? path.resolve(absRoot, ...cleanSegments) : absRoot;
  if (!isInsideRoot(targetFs, absRoot)) {
    throw makeNasError('Đường dẫn vượt ra ngoài vùng gốc ổ đĩa NAS.', 'NAS_SANDBOX_VIOLATION', 403);
  }

  if (fs.existsSync(absRoot)) {
    const realRoot = fs.realpathSync(absRoot);
    const realTarget = resolveNearestRealPath(targetFs);
    if (!isInsideRoot(realTarget, realRoot)) {
      throw makeNasError('Từ chối symlink vượt ra ngoài ổ đĩa NAS.', 'NAS_SANDBOX_VIOLATION', 403);
    }
  }

  return { absRoot, targetFs, relSegments: cleanSegments };
}

export function getDiskSpaceInfo(targetPath) {
  try {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return { online: false, totalBytes: 0, freeBytes: 0, usedBytes: 0, sizeGb: 0, freeGb: 0, usedGb: 0, usedPercent: 0 };
    }
    const statfs = fs.statfsSync(targetPath);
    const bsize = Number(statfs.bsize || 0);
    const blocks = Number(statfs.blocks || 0);
    const bavail = Number(statfs.bavail ?? statfs.bfree ?? 0);
    const totalBytes = Math.max(0, bsize * blocks);
    const freeBytes = Math.max(0, bsize * bavail);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const toGb = (b) => Number((b / (1024 ** 3)).toFixed(1));
    const usedPercent = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0;
    return {
      online: true,
      totalBytes,
      freeBytes,
      usedBytes,
      sizeGb: toGb(totalBytes),
      freeGb: toGb(freeBytes),
      usedGb: toGb(usedBytes),
      usedPercent
    };
  } catch {
    return { online: Boolean(targetPath && fs.existsSync(targetPath)), totalBytes: 0, freeBytes: 0, usedBytes: 0, sizeGb: 0, freeGb: 0, usedGb: 0, usedPercent: 0 };
  }
}

export function scanLocalDisks({ refresh = false, shares = [] } = {}) {
  const rawDisks = detectStorageDevices({ refresh });
  const normalizedShares = Array.isArray(shares) ? shares : [];

  return rawDisks.map((d) => {
    const absPath = path.resolve(String(d.path || ''));
    const space = getDiskSpaceInfo(absPath);
    const sizeGb = space.sizeGb > 0 ? space.sizeGb : (Number(d.sizeGb) || 0);
    const freeGb = space.freeGb > 0 ? space.freeGb : (Number(d.freeGb) || 0);
    const usedGb = sizeGb > 0 ? Number(Math.max(0, sizeGb - freeGb).toFixed(1)) : 0;
    const usedPercent = sizeGb > 0 ? Math.min(100, Math.round((usedGb / sizeGb) * 100)) : space.usedPercent;

    const matchShare = normalizedShares.find(
      (s) => s?.rootPath && normalizePathCompare(path.resolve(s.rootPath)) === normalizePathCompare(absPath)
    );

    let suggestedSlug = '';
    if (process.platform === 'win32' && /^[A-Za-z]:\\?$/.test(absPath)) {
      const letter = absPath[0].toLowerCase();
      const volSlug = d.volumeName ? normalizeHostShareSlug(d.volumeName, '') : '';
      suggestedSlug = volSlug ? `${letter}-${volSlug}`.slice(0, 48) : `disk-${letter}`;
    } else {
      suggestedSlug = normalizeHostShareSlug(d.volumeName || path.basename(absPath) || 'nas-disk', 'nas-disk');
    }

    const suggestedName = d.volumeName
      ? `NAS ${d.volumeName} (${absPath.replace(/\\$/, '')})`
      : `NAS ${absPath.replace(/\\$/, '')}`;

    return {
      ...d,
      path: absPath,
      online: space.online,
      totalBytes: space.totalBytes,
      freeBytes: space.freeBytes,
      sizeGb,
      freeGb,
      usedGb,
      usedPercent,
      suggestedSlug,
      suggestedName,
      alreadyShared: Boolean(matchShare),
      shareId: matchShare?.id || '',
      shareSlug: matchShare?.slug || '',
      shareEnabled: matchShare ? matchShare.enabled !== false : false
    };
  });
}

function parseRangeHeader(rangeHeader, fileSize) {
  const raw = String(rangeHeader || '').trim();
  if (!raw || fileSize <= 0) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(raw);
  if (!m) return { invalid: true };

  let start = m[1] !== '' ? Number(m[1]) : null;
  let end = m[2] !== '' ? Number(m[2]) : null;

  if (start === null && end === null) return { invalid: true };
  if (start === null) {
    // Suffix byte range: last N bytes
    const suffixLen = end;
    if (suffixLen <= 0) return { invalid: true };
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    if (end === null || end >= fileSize) end = fileSize - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
    return { invalid: true };
  }
  return { invalid: false, start, end };
}

function decodeDavSegments(subPathRaw) {
  const parts = String(subPathRaw || '').split('/').filter(Boolean);
  const decoded = [];
  for (const part of parts) {
    let cur = part;
    for (let i = 0; i < 2; i++) {
      try {
        const next = decodeURIComponent(cur);
        if (next === cur) break;
        cur = next;
      } catch {
        throw makeNasError('URL WebDAV chứa mã hóa không hợp lệ.', 'NAS_INVALID_PATH', 400);
      }
    }
    if (!cur || cur === '.') continue;
    if (cur === '..' || cur.includes('/') || cur.includes('\\') || /[\x00-\x1f]/.test(cur)) {
      throw makeNasError('Đường dẫn WebDAV không hợp lệ hoặc vượt cấp.', 'NAS_SANDBOX_VIOLATION', 403);
    }
    decoded.push(cur);
  }
  return decoded;
}

export class LocalNasHost {
  constructor({ cloudHub, getConfig, getPrimaryLanIp = null, getPublicUrl = null, getSelfSlot = null } = {}) {
    this.cloudHub = cloudHub;
    this.getConfig = getConfig;
    this.getPrimaryLanIp = getPrimaryLanIp;
    this.getPublicUrl = getPublicUrl;
    this.getSelfSlot = getSelfSlot;
    this.locks = new Map(); // token -> { shareId, relKey, owner, expiresAt }
    this._lastLockPrune = 0;
  }

  _getSharesList() {
    if (!this.cloudHub?.vault) return [];
    if (!Array.isArray(this.cloudHub.vault.nasHostShares)) {
      this.cloudHub.vault.nasHostShares = [];
    }
    return this.cloudHub.vault.nasHostShares;
  }

  _pruneLocks() {
    const now = Date.now();
    if (now - this._lastLockPrune < LOCK_CLEANUP_INTERVAL_MS && this.locks.size < 500) return;
    this._lastLockPrune = now;
    for (const [tok, entry] of this.locks.entries()) {
      if (!entry || entry.expiresAt <= now) {
        this.locks.delete(tok);
      }
    }
  }

  _buildShareUrls(share) {
    const cfg = this.getConfig ? this.getConfig() : {};
    const port = Number(cfg.httpPort) || 48788;
    const lanIp = this.getPrimaryLanIp ? this.getPrimaryLanIp() : '127.0.0.1';
    const publicUrl = String((this.getPublicUrl ? this.getPublicUrl() : '') || cfg.publicUrl || '').replace(/\/+$/, '');
    const slot = this.getSelfSlot ? Number(this.getSelfSlot() || 1) : 1;
    const slugEnc = encodeURIComponent(share.slug);

    const localUrl = `http://127.0.0.1:${port}/dav/${slugEnc}`;
    const lanUrl = `http://${lanIp || '127.0.0.1'}:${port}/dav/${slugEnc}`;
    const internetUrl = publicUrl ? `${publicUrl}/dav/${slugEnc}` : '';
    const slotUrl = publicUrl ? `${publicUrl}/${slot}/dav/${slugEnc}` : `http://${lanIp || '127.0.0.1'}:${port}/${slot}/dav/${slugEnc}`;

    return { port, lanIp, localUrl, lanUrl, internetUrl, slotUrl, slot };
  }

  _sanitizeShareForPublic(share) {
    const space = getDiskSpaceInfo(share.rootPath);
    const urls = this._buildShareUrls(share);
    const linkedDrive = (this.cloudHub?.vault?.drives || []).find(
      (d) => d.kind === 'nas-webdav' && (d.id === share.linkedDriveId || d.localHostShareId === share.id)
    );

    return {
      id: share.id,
      slug: share.slug,
      name: share.name,
      rootPath: share.rootPath,
      username: share.username,
      hasPassword: Boolean(share.passwordEnc),
      enabled: share.enabled !== false,
      readOnly: Boolean(share.readOnly),
      autoRegisterHub: share.autoRegisterHub !== false,
      linkedDriveId: linkedDrive?.id || share.linkedDriveId || '',
      syncToSwarm: linkedDrive ? linkedDrive.syncToSwarm !== false : share.syncToSwarm !== false,
      useForBackup: linkedDrive ? linkedDrive.useForBackup !== false : share.useForBackup !== false,
      allowAiReadWrite: linkedDrive ? linkedDrive.allowAiReadWrite !== false : share.allowAiReadWrite !== false,
      defaultSpaceScope: linkedDrive?.defaultSpaceScope || share.defaultSpaceScope || 'private',
      online: space.online,
      sizeGb: space.sizeGb,
      freeGb: space.freeGb,
      usedGb: space.usedGb,
      usedPercent: space.usedPercent,
      lanUrl: urls.lanUrl,
      internetUrl: urls.internetUrl,
      slotUrl: urls.slotUrl,
      createdAt: share.createdAt || null,
      updatedAt: share.updatedAt || null,
      stats: share.stats || { requests: 0, bytesRead: 0, bytesWritten: 0, lastAccessAt: null, lastClientIp: '' }
    };
  }

  scanLocalDisks({ refresh = false } = {}) {
    return scanLocalDisks({ refresh, shares: this._getSharesList() });
  }

  listShares() {
    return this._getSharesList().map((s) => this._sanitizeShareForPublic(s));
  }

  getShareBaseUrls() {
    const cfg = this.getConfig ? this.getConfig() : {};
    const port = Number(cfg.httpPort) || 48788;
    const lanIp = this.getPrimaryLanIp ? this.getPrimaryLanIp() : '127.0.0.1';
    const publicUrl = String((this.getPublicUrl ? this.getPublicUrl() : '') || cfg.publicUrl || '').replace(/\/+$/, '');
    const slot = this.getSelfSlot ? Number(this.getSelfSlot() || 1) : 1;
    return {
      lanBaseUrl: `http://${lanIp || '127.0.0.1'}:${port}/dav`,
      internetBaseUrl: publicUrl ? `${publicUrl}/dav` : '',
      slotBaseUrl: publicUrl ? `${publicUrl}/${slot}/dav` : `http://${lanIp || '127.0.0.1'}:${port}/${slot}/dav`
    };
  }

  upsertShare(payload = {}) {
    const shares = this._getSharesList();
    const existing = payload.id ? shares.find((s) => s.id === payload.id) : null;

    const rawRoot = payload.rootPath !== undefined ? String(payload.rootPath || '').trim() : (existing?.rootPath || '');
    if (!rawRoot) {
      throw makeNasError('Thiếu đường dẫn ổ đĩa hoặc phân vùng cần chia sẻ làm NAS.', 'NAS_INVALID_PATH', 400);
    }
    const rootPath = path.resolve(rawRoot);
    if (!fs.existsSync(rootPath)) {
      if (payload.createDirIfMissing) {
        fs.mkdirSync(rootPath, { recursive: true });
      } else {
        throw makeNasError(`Ổ đĩa / thư mục không tồn tại hoặc chưa gắn vào máy: ${rootPath}`, 'NAS_NOT_FOUND', 404);
      }
    }
    if (!fs.statSync(rootPath).isDirectory()) {
      throw makeNasError(`Đường dẫn không phải thư mục hoặc phân vùng ổ đĩa: ${rootPath}`, 'NAS_INVALID_PATH', 400);
    }

    // Check duplicate rootPath on new share
    if (!existing) {
      const dupRoot = shares.find(
        (s) => normalizePathCompare(path.resolve(s.rootPath)) === normalizePathCompare(rootPath)
      );
      if (dupRoot) {
        throw makeNasError(`Ổ đĩa "${rootPath}" đã được chia sẻ dưới tên "${dupRoot.name}" (/dav/${dupRoot.slug}).`, 'NAS_DUPLICATE', 409);
      }
    }

    const baseSlug = normalizeHostShareSlug(
      payload.slug || (existing ? existing.slug : path.basename(rootPath) || rootPath.replace(/[:\\/]+/g, '')),
      'nas-disk'
    );
    let slug = baseSlug;
    let suffix = 2;
    while (shares.some((s) => s.slug === slug && s.id !== existing?.id)) {
      slug = `${baseSlug.slice(0, 42)}-${suffix++}`;
    }

    const name = String(
      payload.name || existing?.name || `NAS ${rootPath.replace(/\\$/, '')}`
    ).trim().slice(0, 100);
    const username = String(
      payload.username !== undefined ? payload.username : (existing?.username || 'tunlink')
    ).trim() || 'tunlink';

    let rawPassword = typeof payload.password === 'string' ? payload.password.trim() : '';
    if (!existing && !rawPassword) {
      rawPassword = crypto.randomBytes(12).toString('base64url');
    }
    const passwordEnc = rawPassword
      ? this.cloudHub.encryptVaultSecret(rawPassword)
      : (existing?.passwordEnc || this.cloudHub.encryptVaultSecret(crypto.randomBytes(12).toString('base64url')));

    const id = existing?.id || `nashost-${crypto.randomBytes(4).toString('hex')}`;
    const cfg = this.getConfig ? this.getConfig() : {};

    const record = {
      id,
      slug,
      name,
      rootPath,
      username,
      passwordEnc,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (existing ? existing.enabled !== false : true),
      readOnly: payload.readOnly !== undefined ? Boolean(payload.readOnly) : Boolean(existing?.readOnly),
      autoRegisterHub: payload.autoRegisterHub !== undefined ? Boolean(payload.autoRegisterHub) : (existing ? existing.autoRegisterHub !== false : true),
      syncToSwarm: payload.syncToSwarm !== undefined ? Boolean(payload.syncToSwarm) : (existing ? existing.syncToSwarm !== false : true),
      useForBackup: payload.useForBackup !== undefined ? Boolean(payload.useForBackup) : (existing ? existing.useForBackup !== false : true),
      allowAiReadWrite: payload.allowAiReadWrite !== undefined ? Boolean(payload.allowAiReadWrite) : (existing ? existing.allowAiReadWrite !== false : true),
      defaultSpaceScope: payload.defaultSpaceScope || existing?.defaultSpaceScope || 'private',
      aiFolder: payload.aiFolder || existing?.aiFolder || 'TunLink-AI-Space',
      backupFolder: payload.backupFolder || existing?.backupFolder || 'TunLink-Backups',
      linkedDriveId: existing?.linkedDriveId || '',
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stats: existing?.stats || { requests: 0, bytesRead: 0, bytesWritten: 0, lastAccessAt: null, lastClientIp: '' }
    };

    if (existing) Object.assign(existing, record);
    else shares.unshift(record);

    let drive = null;
    if (record.autoRegisterHub) {
      const urls = this._buildShareUrls(record);
      const existingDrive = (this.cloudHub.vault.drives || []).find(
        (d) => d.kind === 'nas-webdav' && (d.id === record.linkedDriveId || d.localHostShareId === record.id)
      );
      const plainPass = rawPassword || this.cloudHub.decryptVaultSecret(record.passwordEnc);
      drive = this.cloudHub.upsertNasDrive({
        id: existingDrive?.id,
        syncId: existingDrive?.syncId || `sync-${record.id}`,
        provider: 'tunlink-nas',
        name: `${record.name}${cfg.nodeName ? ` (${cfg.nodeName})` : ''}`,
        webdavUrl: urls.lanUrl,
        webdavBasePath: '',
        username: record.username,
        password: plainPass,
        allowInsecureTls: false,
        aiFolder: record.aiFolder,
        backupFolder: record.backupFolder,
        defaultSpaceScope: record.defaultSpaceScope,
        autoProvisionSpaces: true,
        syncToSwarm: record.syncToSwarm,
        allowAiReadWrite: record.allowAiReadWrite && !record.readOnly,
        useForBackup: record.useForBackup,
        enabled: record.enabled,
        localHostShareId: record.id,
        hostNodeName: cfg.nodeName || os.hostname()
      });
      record.linkedDriveId = drive.id;
    }

    this.cloudHub.save();
    this.cloudHub.recordActivity({
      kind: 'nas-host-save',
      target: record.name,
      status: 'ok',
      message: `Đã bật chia sẻ NAS cho "${record.rootPath}" tại /dav/${record.slug}`
    });

    return {
      ok: true,
      share: this._sanitizeShareForPublic(record),
      rawPassword: rawPassword || '',
      drive
    };
  }

  toggleShare(shareId, patch = {}) {
    const share = this._getSharesList().find((s) => s.id === shareId);
    if (!share) throw makeNasError(`Không tìm thấy ổ NAS chia sẻ: ${shareId}`, 'NAS_NOT_FOUND', 404);

    if (typeof patch.enabled === 'boolean') share.enabled = patch.enabled;
    if (typeof patch.readOnly === 'boolean') share.readOnly = patch.readOnly;
    share.updatedAt = new Date().toISOString();

    const linkedDrive = (this.cloudHub.vault.drives || []).find(
      (d) => d.kind === 'nas-webdav' && (d.id === share.linkedDriveId || d.localHostShareId === share.id)
    );
    if (linkedDrive) {
      if (typeof patch.enabled === 'boolean') linkedDrive.enabled = patch.enabled;
      if (typeof patch.readOnly === 'boolean') linkedDrive.allowAiReadWrite = !patch.readOnly;
    }

    this.cloudHub.save();
    return { ok: true, share: this._sanitizeShareForPublic(share) };
  }

  rotatePassword(shareId, newPassword = '') {
    const share = this._getSharesList().find((s) => s.id === shareId);
    if (!share) throw makeNasError(`Không tìm thấy ổ NAS chia sẻ: ${shareId}`, 'NAS_NOT_FOUND', 404);

    const password = String(newPassword || '').trim() || crypto.randomBytes(12).toString('base64url');
    share.passwordEnc = this.cloudHub.encryptVaultSecret(password);
    share.updatedAt = new Date().toISOString();

    const linkedDrive = (this.cloudHub.vault.drives || []).find(
      (d) => d.kind === 'nas-webdav' && (d.id === share.linkedDriveId || d.localHostShareId === share.id)
    );
    if (linkedDrive) {
      linkedDrive.passwordEnc = this.cloudHub.encryptVaultSecret(password);
    }

    this.cloudHub.save();
    this.cloudHub.recordActivity({
      kind: 'nas-host-rotate',
      target: share.name,
      status: 'ok',
      message: `Đã đổi mật khẩu truy cập WebDAV cho /dav/${share.slug}`
    });

    return { ok: true, share: this._sanitizeShareForPublic(share), password };
  }

  revealCredentials(shareId) {
    const share = this._getSharesList().find((s) => s.id === shareId);
    if (!share) throw makeNasError(`Không tìm thấy ổ NAS chia sẻ: ${shareId}`, 'NAS_NOT_FOUND', 404);
    const password = this.cloudHub.decryptVaultSecret(share.passwordEnc);
    const urls = this._buildShareUrls(share);
    const preferredUrl = urls.lanUrl;
    const escapedPass = password.replace(/"/g, '\\"');
    return {
      ok: true,
      shareId: share.id,
      name: share.name,
      slug: share.slug,
      rootPath: share.rootPath,
      username: share.username,
      password,
      readOnly: Boolean(share.readOnly),
      localUrl: urls.localUrl,
      lanUrl: urls.lanUrl,
      internetUrl: urls.internetUrl,
      slotUrl: urls.slotUrl,
      windowsCmd: `net use Z: "${preferredUrl}" "${escapedPass}" /user:"${share.username}" /persistent:yes`,
      macUrl: preferredUrl,
      linuxCmd: `rclone config create "${share.slug}" webdav url="${preferredUrl}" vendor=other user="${share.username}" pass="${escapedPass}"`
    };
  }

  deleteShare(shareId, { removeHubDrive = true } = {}) {
    const shares = this._getSharesList();
    const share = shares.find((s) => s.id === shareId);
    if (!share) throw makeNasError(`Không tìm thấy ổ NAS chia sẻ: ${shareId}`, 'NAS_NOT_FOUND', 404);

    this.cloudHub.vault.nasHostShares = shares.filter((s) => s.id !== shareId);
    if (removeHubDrive) {
      const linked = (this.cloudHub.vault.drives || []).filter(
        (d) => d.kind === 'nas-webdav' && (d.id === share.linkedDriveId || d.localHostShareId === share.id)
      );
      for (const drv of linked) {
        this.cloudHub.deleteDrive(drv.id);
      }
    }
    this.cloudHub.save();
    this.cloudHub.recordActivity({
      kind: 'nas-host-delete',
      target: share.name,
      status: 'ok',
      message: `Đã tắt chia sẻ NAS cho "${share.rootPath}" (dữ liệu trên ổ cứng giữ nguyên)`
    });
    return { ok: true, deletedId: shareId };
  }

  // =========================================================
  // RFC 4918 WebDAV Server Handler (/dav/<slug>/...)
  // =========================================================
  _authenticateShareRequest(req, share) {
    const authHdr = String(req.headers.authorization || '').trim();
    if (!/^Basic\s+/i.test(authHdr)) return false;
    let decoded = '';
    try {
      decoded = Buffer.from(authHdr.replace(/^Basic\s+/i, '').trim(), 'base64').toString('utf8');
    } catch {
      return false;
    }
    const sepIdx = decoded.indexOf(':');
    if (sepIdx < 0) return false;
    const reqUser = decoded.slice(0, sepIdx);
    const reqPass = decoded.slice(sepIdx + 1);
    const expectedPass = this.cloudHub.decryptVaultSecret(share.passwordEnc);
    if (!expectedPass) return false;
    return sha256Equal(reqUser, share.username) && sha256Equal(reqPass, expectedPass);
  }

  _sendUnauthorized(res, message = 'Unauthorized') {
    res.writeHead(401, {
      'WWW-Authenticate': 'Basic realm="TunLink NAS"',
      DAV: '1, 2',
      'MS-Author-Via': 'DAV',
      'Content-Type': 'text/plain; charset=utf-8'
    });
    res.end(message);
  }

  _sendPlain(res, status, message = '', extraHeaders = {}) {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      ...extraHeaders
    });
    res.end(message);
  }

  async _drainAndReadText(req, maxBytes = 256 * 1024) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total <= maxBytes) chunks.push(buf);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  _buildPropResponseXml(href, displayName, stat, spaceInfo = null) {
    const isDir = stat.isDirectory();
    const lastMod = stat.mtime.toUTCString();
    const created = (stat.birthtime && stat.birthtimeMs > 0 ? stat.birthtime : stat.mtime).toISOString();
    const etag = buildEtag(stat);
    const quotaXml =
      isDir && spaceInfo && spaceInfo.totalBytes > 0
        ? `<D:quota-available-bytes>${Math.trunc(spaceInfo.freeBytes)}</D:quota-available-bytes><D:quota-used-bytes>${Math.trunc(spaceInfo.usedBytes)}</D:quota-used-bytes>`
        : '';

    return `
  <D:response>
    <D:href>${xmlEscape(href)}</D:href>
    <D:propstat>
      <D:prop>
        <D:displayname>${xmlEscape(displayName)}</D:displayname>
        <D:resourcetype>${isDir ? '<D:collection/>' : ''}</D:resourcetype>
        ${isDir ? '' : `<D:getcontentlength>${stat.size}</D:getcontentlength>`}
        <D:getcontenttype>${xmlEscape(isDir ? 'httpd/unix-directory' : getMimeType(displayName))}</D:getcontenttype>
        <D:getlastmodified>${xmlEscape(lastMod)}</D:getlastmodified>
        <D:creationdate>${xmlEscape(created)}</D:creationdate>
        <D:getetag>${xmlEscape(etag)}</D:getetag>
        ${quotaXml}
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>`;
  }

  _parseDestinationHeader(destRaw, shareSlug, davPrefix) {
    const raw = String(destRaw || '').trim();
    if (!raw) throw makeNasError('Thiếu header Destination.', 'NAS_INVALID_PATH', 400);

    let destPath = raw;
    if (/^https?:\/\//i.test(raw)) {
      try {
        destPath = new URL(raw).pathname;
      } catch {
        throw makeNasError('Header Destination không hợp lệ.', 'NAS_INVALID_PATH', 400);
      }
    }
    const cleanPrefix = String(davPrefix || '').replace(/\/+$/, '');
    if (cleanPrefix && (destPath === cleanPrefix || destPath.startsWith(`${cleanPrefix}/`))) {
      destPath = destPath.slice(cleanPrefix.length);
    }

    const expectedRoot = `/dav/${shareSlug}`;
    const m = /^\/dav\/([^/]+)(\/.*)?$/.exec(destPath);
    if (!m) {
      throw makeNasError('Destination nằm ngoài vùng WebDAV của TunLink.', 'NAS_SANDBOX_VIOLATION', 403);
    }
    let destSlug;
    try {
      destSlug = decodeURIComponent(m[1]);
    } catch {
      destSlug = m[1];
    }
    if (destSlug !== shareSlug) {
      throw makeNasError(`Không thể ${expectedRoot} di chuyển/chép sang ổ NAS khác.`, 'NAS_BAD_GATEWAY', 502);
    }
    return decodeDavSegments(m[2] || '');
  }

  async handleWebdavRequest(req, res, rawPathname, { davPrefix = '' } = {}) {
    this._pruneLocks();
    const method = String(req.method || 'GET').toUpperCase();
    const headerPrefix = String(req.headers['x-tunlink-dav-prefix'] || davPrefix || '').trim();
    const cleanPrefix = /^\/\d+$/.test(headerPrefix) ? headerPrefix : '';

    if (method === 'OPTIONS' && (rawPathname === '/dav' || rawPathname === '/dav/')) {
      res.writeHead(200, {
        DAV: '1, 2',
        'MS-Author-Via': 'DAV',
        Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND, PROPPATCH, COPY, MOVE, LOCK, UNLOCK',
        'Accept-Ranges': 'bytes',
        Server: 'TunLink-NAS/1.0'
      });
      return res.end();
    }

    const pathMatch = /^\/dav\/([^/]+)(\/.*)?$/.exec(String(rawPathname || ''));
    if (!pathMatch) {
      return this._sendUnauthorized(res, 'Missing NAS share slug');
    }

    let reqSlug;
    try {
      reqSlug = decodeURIComponent(pathMatch[1]);
    } catch {
      return this._sendPlain(res, 400, 'Invalid share slug');
    }

    const share = this._getSharesList().find((s) => s.slug === reqSlug);
    if (!share || share.enabled === false) {
      return this._sendPlain(res, 404, 'NAS share not found or disabled');
    }

    if (!this._authenticateShareRequest(req, share)) {
      return this._sendUnauthorized(res, 'Invalid NAS WebDAV credentials');
    }

    if (method === 'OPTIONS') {
      res.writeHead(200, {
        DAV: '1, 2',
        'MS-Author-Via': 'DAV',
        Allow: share.readOnly
          ? 'OPTIONS, GET, HEAD, PROPFIND'
          : 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND, PROPPATCH, COPY, MOVE, LOCK, UNLOCK',
        'Accept-Ranges': 'bytes',
        Server: 'TunLink-NAS/1.0'
      });
      return res.end();
    }

    if (!fs.existsSync(share.rootPath)) {
      return this._sendPlain(res, 503, `Ổ đĩa "${share.rootPath}" hiện chưa gắn hoặc không truy cập được.`);
    }

    let relSegments;
    let resolved;
    try {
      relSegments = decodeDavSegments(pathMatch[2] || '');
      resolved = resolveSafeShareFsPath(share.rootPath, relSegments);
    } catch (err) {
      return this._sendPlain(res, err.statusCode || 403, err.message);
    }

    const writeMethods = new Set(['PUT', 'DELETE', 'MKCOL', 'MOVE', 'COPY', 'PROPPATCH', 'LOCK', 'UNLOCK']);
    if (share.readOnly && writeMethods.has(method)) {
      return this._sendPlain(res, 403, 'Ổ NAS đang ở chế độ Chỉ đọc (Read-Only).');
    }

    share.stats = share.stats || { requests: 0, bytesRead: 0, bytesWritten: 0, lastAccessAt: null, lastClientIp: '' };
    share.stats.requests = (share.stats.requests || 0) + 1;
    share.stats.lastAccessAt = new Date().toISOString();
    share.stats.lastClientIp = String(req.socket?.remoteAddress || '');

    const { absRoot, targetFs } = resolved;

    try {
      if (method === 'PROPFIND') {
        await this._drainAndReadText(req);
        if (!fs.existsSync(targetFs)) {
          return this._sendPlain(res, 404, 'Not Found');
        }
        const st = fs.statSync(targetFs);
        const rawDepth = String(req.headers.depth ?? '1').trim().toLowerCase();
        const depth = rawDepth === '0' ? 0 : 1; // Clamp infinity to 1 to stay fast on multi-TB drives
        const spaceInfo = st.isDirectory() ? getDiskSpaceInfo(absRoot) : null;

        const responses = [];
        const selfName = relSegments[relSegments.length - 1] || share.name || share.slug;
        responses.push(this._buildPropResponseXml(encodeDavHref(cleanPrefix, share.slug, relSegments, st.isDirectory()), selfName, st, spaceInfo));

        if (st.isDirectory() && depth === 1) {
          for (const ent of fs.readdirSync(targetFs, { withFileTypes: true })) {
            if (relSegments.length === 0 && WINDOWS_SYSTEM_SKIP.has(ent.name.toLowerCase())) {
              continue;
            }
            const childFs = path.join(targetFs, ent.name);
            try {
              const cst = fs.statSync(childFs);
              const childHref = encodeDavHref(cleanPrefix, share.slug, [...relSegments, ent.name], cst.isDirectory());
              responses.push(this._buildPropResponseXml(childHref, ent.name, cst, null));
            } catch {
              // Skip locked or OS-protected entries (e.g. pagefile/System Volume Information)
            }
          }
        }

        const xml = `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">${responses.join('')}\n</D:multistatus>`;
        res.writeHead(207, {
          'Content-Type': 'application/xml; charset=utf-8',
          DAV: '1, 2'
        });
        return res.end(xml);
      }

      if (method === 'GET' || method === 'HEAD') {
        if (!fs.existsSync(targetFs)) {
          return this._sendPlain(res, 404, 'Not Found');
        }
        const st = fs.statSync(targetFs);
        if (st.isDirectory()) {
          const items = [];
          for (const ent of fs.readdirSync(targetFs, { withFileTypes: true })) {
            if (relSegments.length === 0 && WINDOWS_SYSTEM_SKIP.has(ent.name.toLowerCase())) continue;
            try {
              const cst = fs.statSync(path.join(targetFs, ent.name));
              items.push({ name: ent.name, isDir: cst.isDirectory(), size: cst.isDirectory() ? 0 : cst.size });
            } catch {}
          }
          items.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
          const parentHref = relSegments.length > 0
            ? encodeDavHref(cleanPrefix, share.slug, relSegments.slice(0, -1), true)
            : '';
          const rows = [
            parentHref ? `<li><a href="${htmlEscape(parentHref)}">⬆️ .. (Thư mục cha)</a></li>` : '',
            ...items.map((it) => {
              const href = encodeDavHref(cleanPrefix, share.slug, [...relSegments, it.name], it.isDir);
              const sizeStr = it.isDir ? 'dir' : `${it.size} B`;
              return `<li><a href="${htmlEscape(href)}">${it.isDir ? '📁' : '📄'} ${htmlEscape(it.name)}</a> <small>(${sizeStr})</small></li>`;
            })
          ].join('');
          const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"/><title>${htmlEscape(share.name)} — WebDAV</title></head><body style="font-family:system-ui,sans-serif;padding:20px;background:#0f172a;color:#e2e8f0;"><h2>🗄️ ${htmlEscape(share.name)} (/${htmlEscape(relSegments.join('/'))})</h2><ul>${rows}</ul></body></html>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(Buffer.byteLength(html, 'utf8')) });
          return method === 'HEAD' ? res.end() : res.end(html);
        }

        const mime = getMimeType(targetFs);
        const etag = buildEtag(st);
        const rangeInfo = parseRangeHeader(req.headers.range, st.size);
        if (rangeInfo?.invalid) {
          res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
          return res.end();
        }

        if (rangeInfo) {
          const chunkLen = rangeInfo.end - rangeInfo.start + 1;
          res.writeHead(206, {
            'Content-Type': mime,
            'Content-Length': String(chunkLen),
            'Content-Range': `bytes ${rangeInfo.start}-${rangeInfo.end}/${st.size}`,
            'Accept-Ranges': 'bytes',
            'Last-Modified': st.mtime.toUTCString(),
            ETag: etag
          });
          if (method === 'HEAD') return res.end();
          share.stats.bytesRead = (share.stats.bytesRead || 0) + chunkLen;
          await pipeline(fs.createReadStream(targetFs, { start: rangeInfo.start, end: rangeInfo.end }), res);
          return;
        }

        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': String(st.size),
          'Accept-Ranges': 'bytes',
          'Last-Modified': st.mtime.toUTCString(),
          ETag: etag
        });
        if (method === 'HEAD') return res.end();
        share.stats.bytesRead = (share.stats.bytesRead || 0) + st.size;
        await pipeline(fs.createReadStream(targetFs), res);
        return;
      }

      if (method === 'MKCOL') {
        await this._drainAndReadText(req);
        if (relSegments.length === 0) return this._sendPlain(res, 405, 'Root already exists');
        const parentDir = path.dirname(targetFs);
        if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) {
          return this._sendPlain(res, 409, 'Parent collection missing');
        }
        if (fs.existsSync(targetFs)) {
          return this._sendPlain(res, 405, 'Already exists');
        }
        fs.mkdirSync(targetFs);
        return this._sendPlain(res, 201, 'Created');
      }

      if (method === 'PUT') {
        if (relSegments.length === 0) return this._sendPlain(res, 405, 'Cannot overwrite root collection');
        const parentDir = path.dirname(targetFs);
        if (!fs.existsSync(parentDir) || !fs.statSync(parentDir).isDirectory()) {
          return this._sendPlain(res, 409, 'Parent directory missing');
        }
        const existed = fs.existsSync(targetFs);
        if (existed && fs.statSync(targetFs).isDirectory()) {
          return this._sendPlain(res, 405, 'Target is a directory');
        }
        const tmpPath = path.join(parentDir, `.tunlink-dav-tmp-${crypto.randomBytes(6).toString('hex')}`);
        try {
          await pipeline(req, fs.createWriteStream(tmpPath));
          const st = fs.statSync(tmpPath);
          fs.renameSync(tmpPath, targetFs);
          share.stats.bytesWritten = (share.stats.bytesWritten || 0) + st.size;
          return this._sendPlain(res, existed ? 204 : 201, existed ? '' : 'Created');
        } catch (err) {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
          throw err;
        }
      }

      if (method === 'DELETE') {
        await this._drainAndReadText(req);
        if (relSegments.length === 0) {
          return this._sendPlain(res, 403, 'Không thể xóa thư mục gốc ổ đĩa NAS.');
        }
        if (!fs.existsSync(targetFs)) {
          return this._sendPlain(res, 404, 'Not Found');
        }
        fs.rmSync(targetFs, { recursive: true, force: true });
        return this._sendPlain(res, 204, '');
      }

      if (method === 'MOVE' || method === 'COPY') {
        await this._drainAndReadText(req);
        if (relSegments.length === 0) {
          return this._sendPlain(res, 403, 'Không thể di chuyển hoặc sao chép đè thư mục gốc NAS.');
        }
        if (!fs.existsSync(targetFs)) {
          return this._sendPlain(res, 404, 'Source Not Found');
        }
        let destSegs;
        try {
          destSegs = this._parseDestinationHeader(req.headers.destination, share.slug, cleanPrefix);
        } catch (err) {
          return this._sendPlain(res, err.statusCode || 400, err.message);
        }
        if (destSegs.length === 0) {
          return this._sendPlain(res, 403, 'Không thể ghi đè thư mục gốc NAS.');
        }
        const destResolved = resolveSafeShareFsPath(share.rootPath, destSegs);
        const destParent = path.dirname(destResolved.targetFs);
        if (!fs.existsSync(destParent) || !fs.statSync(destParent).isDirectory()) {
          return this._sendPlain(res, 409, 'Destination parent collection missing');
        }

        const overwrite = String(req.headers.overwrite || 'T').trim().toUpperCase() !== 'F';
        const destExists = fs.existsSync(destResolved.targetFs);
        if (destExists && !overwrite) {
          return this._sendPlain(res, 412, 'Destination exists and Overwrite is F');
        }
        if (normalizePathCompare(targetFs) === normalizePathCompare(destResolved.targetFs)) {
          return this._sendPlain(res, 403, 'Source and destination are identical');
        }

        if (method === 'MOVE') {
          if (destExists) fs.rmSync(destResolved.targetFs, { recursive: true, force: true });
          try {
            fs.renameSync(targetFs, destResolved.targetFs);
          } catch (err) {
            if (err.code === 'EXDEV') {
              fs.cpSync(targetFs, destResolved.targetFs, { recursive: true, force: true });
              fs.rmSync(targetFs, { recursive: true, force: true });
            } else {
              throw err;
            }
          }
        } else {
          fs.cpSync(targetFs, destResolved.targetFs, { recursive: true, force: true });
        }
        return this._sendPlain(res, destExists ? 204 : 201, '');
      }

      if (method === 'PROPPATCH') {
        await this._drainAndReadText(req);
        const href = encodeDavHref(cleanPrefix, share.slug, relSegments, fs.existsSync(targetFs) && fs.statSync(targetFs).isDirectory());
        const xml = `<?xml version="1.0" encoding="utf-8"?>\n<D:multistatus xmlns:D="DAV:">\n  <D:response>\n    <D:href>${xmlEscape(href)}</D:href>\n    <D:propstat>\n      <D:prop/>\n      <D:status>HTTP/1.1 200 OK</D:status>\n    </D:propstat>\n  </D:response>\n</D:multistatus>`;
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8', DAV: '1, 2' });
        return res.end(xml);
      }

      if (method === 'LOCK') {
        await this._drainAndReadText(req);
        const lockToken = `opaquelocktoken:${crypto.randomUUID()}`;
        const relKey = relSegments.join('/');
        this.locks.set(lockToken, {
          shareId: share.id,
          relKey,
          owner: share.username,
          expiresAt: Date.now() + DEFAULT_LOCK_TTL_MS
        });
        const href = encodeDavHref(cleanPrefix, share.slug, relSegments, fs.existsSync(targetFs) && fs.statSync(targetFs).isDirectory());
        const xml = `<?xml version="1.0" encoding="utf-8"?>\n<D:prop xmlns:D="DAV:">\n  <D:lockdiscovery>\n    <D:activelock>\n      <D:locktype><D:write/></D:locktype>\n      <D:lockscope><D:exclusive/></D:lockscope>\n      <D:depth>0</D:depth>\n      <D:owner><D:href>${xmlEscape(share.username)}</D:href></D:owner>\n      <D:timeout>Second-1800</D:timeout>\n      <D:locktoken><D:href>${xmlEscape(lockToken)}</D:href></D:locktoken>\n      <D:lockroot><D:href>${xmlEscape(href)}</D:href></D:lockroot>\n    </D:activelock>\n  </D:lockdiscovery>\n</D:prop>`;
        res.writeHead(200, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Lock-Token': `<${lockToken}>`,
          DAV: '1, 2'
        });
        return res.end(xml);
      }

      if (method === 'UNLOCK') {
        await this._drainAndReadText(req);
        const rawTok = String(req.headers['lock-token'] || '').trim().replace(/^<|>$/g, '');
        if (rawTok) this.locks.delete(rawTok);
        return this._sendPlain(res, 204, '');
      }

      return this._sendPlain(res, 405, `Method Not Allowed: ${method}`);
    } catch (err) {
      if (!res.headersSent) {
        return this._sendPlain(res, err.statusCode || 500, err.message || 'Internal NAS Server Error');
      }
      try { res.end(); } catch {}
    }
  }
}
