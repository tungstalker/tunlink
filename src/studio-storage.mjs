import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { resolveSafeShareFsPath } from './nas-host.mjs';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico', '.avif']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac', '.opus', '.srt', '.vtt']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const ASSET_3D_EXTS = new Set(['.blend', '.fbx', '.glb', '.gltf', '.obj', '.stl', '.tscn', '.tres', '.gd']);
const SCRIPT_EXTS = new Set(['.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.sh', '.ps1']);
const DOC_EXTS = new Set(['.md', '.txt', '.pdf', '.json', '.yaml', '.yml', '.csv', '.log', '.html', '.css']);

function makeStorageError(message, code = 'STUDIO_STORAGE_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function isInsideRoot(targetPath, rootPath) {
  const absTarget = path.resolve(targetPath);
  const absRoot = path.resolve(rootPath);
  const cmpTarget = process.platform === 'win32' ? absTarget.toLowerCase() : absTarget;
  const cmpRoot = process.platform === 'win32' ? absRoot.toLowerCase() : absRoot;
  const rootWithSep = cmpRoot.endsWith(path.sep) ? cmpRoot : `${cmpRoot}${path.sep}`;
  return cmpTarget === cmpRoot || cmpTarget.startsWith(rootWithSep);
}

export function sanitizeFilenameSegment(raw = '', fallback = 'file') {
  const base = String(raw || '')
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 96);
  return base || fallback;
}

export function sanitizeRelSubpath(relPath = '') {
  const raw = String(relPath || '').trim();
  if (!raw) return '';
  if (/[\x00-\x1f]/.test(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) {
    throw makeStorageError('Đường dẫn con không được là đường dẫn tuyệt đối hoặc chứa ký tự điều khiển.', 'PATH_TRAVERSAL', 403);
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  const clean = [];
  for (const seg of parts) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') {
      throw makeStorageError('Từ chối đường dẫn vượt cấp ("..").', 'PATH_TRAVERSAL', 403);
    }
    clean.push(sanitizeFilenameSegment(seg, 'dir'));
  }
  return clean.join('/');
}

function splitNameAndExt(filename = 'output.txt') {
  const raw = path.basename(String(filename || 'output.txt').trim() || 'output.txt');
  const extMatch = raw.match(/(\.[a-zA-Z0-9]{1,10})$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  const stemRaw = ext ? raw.slice(0, -ext.length) : raw;
  const stem = sanitizeFilenameSegment(stemRaw, 'file');
  return { stem, ext };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizePrefix(raw = '') {
  return String(raw || '')
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 32);
}

export function generateNextFilename(existingNames = [], originalName = 'output.txt', naming = {}) {
  const mode = ['sequence', 'custom', 'template'].includes(naming?.mode) ? naming.mode : 'sequence';
  const padWidth = Math.max(2, Math.min(8, Number(naming?.padWidth) || 4));
  const prefix = naming?.prefix ? sanitizePrefix(naming.prefix) : '';
  const existingSet = new Set((Array.isArray(existingNames) ? existingNames : []).map((n) => String(n).toLowerCase()));

  const orig = splitNameAndExt(originalName);
  const customRaw = String(naming?.customName || '').trim();
  const customParsed = customRaw ? splitNameAndExt(customRaw) : null;
  const ext = (mode === 'custom' && customParsed?.ext) ? customParsed.ext : (orig.ext || '.bin');

  const computeNextIndex = () => {
    let maxIdx = 0;
    const prefixEsc = prefix ? `${escapeRegExp(prefix)}(?:[_-])?` : '';
    const re = new RegExp(`^${prefixEsc}(\\d+)(?:\\.[a-z0-9]+)?$`, 'i');
    for (const name of existingSet) {
      const m = name.match(re);
      if (m) {
        const val = parseInt(m[1], 10);
        if (Number.isFinite(val) && val > maxIdx) maxIdx = val;
      }
    }
    return maxIdx + 1;
  };

  if (mode === 'custom' && customRaw) {
    const base = sanitizeFilenameSegment(customParsed?.stem || customRaw, 'output');
    const direct = `${prefix}${base}${ext}`;
    if (!existingSet.has(direct.toLowerCase())) return direct;
    let idx = 1;
    while (idx < 100000) {
      const cand = `${prefix}${base}_${String(idx).padStart(padWidth, '0')}${ext}`;
      if (!existingSet.has(cand.toLowerCase())) return cand;
      idx += 1;
    }
  }

  if (mode === 'template') {
    const tpl = String(naming?.template || '{index}_{slug}').trim() || '{index}_{slug}';
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let idx = computeNextIndex();
    while (idx < 100000) {
      const idxStr = String(idx).padStart(padWidth, '0');
      const rendered = tpl
        .replace(/\{index\}/gi, idxStr)
        .replace(/\{slug\}/gi, orig.stem)
        .replace(/\{date\}/gi, dateStr);
      const safeRendered = sanitizeFilenameSegment(rendered, idxStr);
      const cand = `${prefix}${safeRendered}${ext}`;
      if (!existingSet.has(cand.toLowerCase())) return cand;
      idx += 1;
    }
  }

  // Default: sequence mode (0001.ext, 0002.ext, ...)
  let idx = computeNextIndex();
  while (idx < 100000) {
    const idxStr = String(idx).padStart(padWidth, '0');
    const cand = `${prefix}${idxStr}${ext}`;
    if (!existingSet.has(cand.toLowerCase())) return cand;
    idx += 1;
  }
  return `${prefix}${Date.now()}${ext}`;
}

export function pickDeterministicSubfolder({
  productId = 'studio',
  role = 'inbox',
  filename = '',
  mimeType = '',
  prompt = ''
} = {}) {
  const cleanRole = role === 'export' ? 'export' : 'inbox';
  const cleanProd = String(productId || 'studio').trim().toLowerCase();
  const { ext } = splitNameAndExt(filename);
  const mime = String(mimeType || '').toLowerCase();
  const promptLower = String(prompt || '').toLowerCase();

  if (cleanRole === 'inbox') {
    if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'inputs/images';
    if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'inputs/audio';
    if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'inputs/video';
    if (ASSET_3D_EXTS.has(ext)) return 'inputs/assets';
    if (DOC_EXTS.has(ext) || SCRIPT_EXTS.has(ext) || mime.startsWith('text/')) return 'inputs/docs';
    return 'inputs/files';
  }

  if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) return 'exports/video';
  if (AUDIO_EXTS.has(ext) || mime.startsWith('audio/')) return 'exports/audio';
  if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) return 'exports/images';
  if (ASSET_3D_EXTS.has(ext)) return 'exports/3d';
  if (SCRIPT_EXTS.has(ext)) {
    if (cleanProd === 'game' || /\bbpy\b|blender|godot|three\.?js/.test(promptLower)) return 'exports/3d';
    return 'exports/scripts';
  }
  if (cleanProd === 'admin' || DOC_EXTS.has(ext)) {
    if (cleanProd === 'admin' || /report|audit|log|sysadmin|báo cáo/.test(promptLower)) return 'exports/reports';
    if (cleanProd === 'video' || cleanProd === 'openmotion') return 'exports/scripts';
    return 'exports/docs';
  }
  return 'exports/output';
}

export async function pickAiFolderSubpath({
  productId = 'studio',
  role = 'inbox',
  filename = '',
  mimeType = '',
  prompt = '',
  existingFolders = [],
  askLocalAiFn = null
} = {}) {
  const deterministic = pickDeterministicSubfolder({ productId, role, filename, mimeType, prompt });
  if (typeof askLocalAiFn !== 'function') {
    return { subpath: deterministic, source: 'deterministic' };
  }
  try {
    const foldersList = (Array.isArray(existingFolders) ? existingFolders : []).slice(0, 12).join(', ');
    const aiReply = await Promise.race([
      askLocalAiFn(
        `Pick a short safe relative folder subpath (only letters/digits/slashes, e.g. "${deterministic}") for role="${role}", product="${productId}", file="${filename}", mime="${mimeType}", prompt="${String(prompt || '').slice(0, 120)}". Existing: [${foldersList}]. Reply ONLY the folder path.`
      ),
      new Promise((_, reject) => setTimeout(() => reject(new Error('AI_FOLDER_TIMEOUT')), 4000))
    ]);
    const rawLine = String(aiReply?.reply || aiReply || '').split(/\r?\n/)[0].replace(/[`"'<>]/g, '').trim();
    const safe = sanitizeRelSubpath(rawLine);
    if (safe && safe.length <= 64 && !safe.includes('.')) {
      return { subpath: safe, source: 'local-ai' };
    }
  } catch {}
  return { subpath: deterministic, source: 'deterministic' };
}

export function normalizeTargetConfig(raw = {}, fallbackRole = 'inbox') {
  const defaultRel = fallbackRole === 'export' ? 'exports' : 'inputs';
  const kind = ['local', 'nas-share', 'nas-drive'].includes(raw?.kind) ? raw.kind : 'local';
  return {
    kind,
    projectId: String(raw?.projectId || '').trim(),
    localDir: String(raw?.localDir || '').trim(),
    shareId: String(raw?.shareId || '').trim(),
    driveId: String(raw?.driveId || '').trim(),
    relPath: raw?.relPath !== undefined ? sanitizeRelSubpath(raw.relPath) : defaultRel,
    autoAi: raw?.autoAi !== undefined ? Boolean(raw.autoAi) : true
  };
}

export function normalizeNamingConfig(raw = {}) {
  const mode = ['sequence', 'custom', 'template'].includes(raw?.mode) ? raw.mode : 'sequence';
  const padWidth = Math.max(2, Math.min(8, Number(raw?.padWidth) || 4));
  return {
    mode,
    padWidth,
    prefix: raw?.prefix ? sanitizePrefix(raw.prefix) : '',
    customName: raw?.customName ? sanitizeFilenameSegment(raw.customName, '') : '',
    template: String(raw?.template || '{index}_{slug}').trim().slice(0, 64) || '{index}_{slug}'
  };
}

export class StudioStorageManager {
  constructor({ dataDir = DATA_DIR, maxIndexEntries = 300 } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.studioRootDir = path.join(this.dataDir, 'studio-files');
    this.routingPath = path.join(this.dataDir, 'studio-routing.json');
    this.indexPath = path.join(this.dataDir, 'studio-files-index.json');
    this.maxIndexEntries = Math.max(50, Number(maxIndexEntries) || 300);
    this.routing = this._loadJson(this.routingPath, { profiles: {} });
    if (!this.routing || typeof this.routing.profiles !== 'object') {
      this.routing = { profiles: {} };
    }
    this.fileIndex = this._loadJson(this.indexPath, { items: [] });
    if (!this.fileIndex || !Array.isArray(this.fileIndex.items)) {
      this.fileIndex = { items: [] };
    }
  }

  _loadJson(filePath, fallback) {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return fallback;
    }
  }

  _saveJsonAtomic(filePath, payload) {
    atomicWriteFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  }

  _profileKey(projectId = 'default', productId = 'video') {
    const proj = sanitizeFilenameSegment(projectId || 'default', 'default');
    const prod = sanitizeFilenameSegment(productId || 'video', 'video');
    return `${proj}::${prod}`;
  }

  getRouting({ projectId = 'default', productId = 'video' } = {}) {
    const key = this._profileKey(projectId, productId);
    const saved = this.routing.profiles[key];
    if (saved) {
      return {
        projectId: saved.projectId || projectId || 'default',
        productId: saved.productId || productId || 'video',
        inboxTarget: normalizeTargetConfig(saved.inboxTarget, 'inbox'),
        exportTarget: normalizeTargetConfig(saved.exportTarget, 'export'),
        naming: normalizeNamingConfig(saved.naming),
        updatedAt: saved.updatedAt || null
      };
    }
    return {
      projectId: projectId || 'default',
      productId: productId || 'video',
      inboxTarget: normalizeTargetConfig({ projectId }, 'inbox'),
      exportTarget: normalizeTargetConfig({ projectId }, 'export'),
      naming: normalizeNamingConfig({}),
      updatedAt: null
    };
  }

  setRouting({ projectId = 'default', productId = 'video', inboxTarget, exportTarget, naming } = {}) {
    const prev = this.getRouting({ projectId, productId });
    const next = {
      projectId: String(projectId || 'default').trim() || 'default',
      productId: String(productId || 'video').trim() || 'video',
      inboxTarget: inboxTarget ? normalizeTargetConfig({ ...prev.inboxTarget, ...inboxTarget }, 'inbox') : prev.inboxTarget,
      exportTarget: exportTarget ? normalizeTargetConfig({ ...prev.exportTarget, ...exportTarget }, 'export') : prev.exportTarget,
      naming: naming ? normalizeNamingConfig({ ...prev.naming, ...naming }) : prev.naming,
      updatedAt: new Date().toISOString()
    };
    const key = this._profileKey(next.projectId, next.productId);
    this.routing.profiles[key] = next;
    this._saveJsonAtomic(this.routingPath, this.routing);
    return next;
  }

  async listAvailableTargets({ projects = [], cloudHub = null, nasHost = null } = {}) {
    const localTargets = [
      {
        kind: 'local',
        id: 'local-studio-default',
        projectId: 'default',
        name: 'Kho mặc định Studio (Local)',
        path: this.studioRootDir,
        writable: true
      }
    ];
    for (const p of Array.isArray(projects) ? projects : []) {
      if (!p || !p.path) continue;
      localTargets.push({
        kind: 'local',
        id: `proj:${p.id}`,
        projectId: p.id,
        name: `Dự án: ${p.name}`,
        path: path.resolve(p.path),
        writable: true
      });
    }

    const nasShares = (nasHost && typeof nasHost.listShares === 'function')
      ? nasHost.listShares().map((s) => ({
          kind: 'nas-share',
          id: `share:${s.id}`,
          shareId: s.id,
          slug: s.slug,
          name: `NAS Swarm (${s.name})`,
          path: s.rootPath,
          online: s.online !== false,
          writable: !s.readOnly && s.enabled !== false
        }))
      : [];

    const nasDrives = [];
    if (cloudHub && typeof cloudHub.getPublicState === 'function') {
      const st = await cloudHub.getPublicState().catch(() => null);
      for (const d of Array.isArray(st?.drives) ? st.drives : []) {
        nasDrives.push({
          kind: 'nas-drive',
          id: `drive:${d.id}`,
          driveId: d.id,
          provider: d.provider || d.kind || 'nas',
          name: `Swarm Drive: ${d.name}`,
          path: d.aiFolder || d.webdavUrl || d.remotePath || '',
          online: d.enabled !== false,
          writable: d.enabled !== false && d.allowAiReadWrite !== false
        });
      }
    }

    return {
      localTargets,
      nasShares,
      nasDrives,
      allTargets: [...localTargets, ...nasShares, ...nasDrives]
    };
  }

  _resolveLocalBaseRoot(target, { projectId = 'default', projects = [], nasHost = null } = {}) {
    if (target.kind === 'nas-share') {
      const share = nasHost?.listShares?.().find((s) => s.id === target.shareId || s.slug === target.shareId);
      if (!share) throw makeStorageError(`Không tìm thấy NAS share "${target.shareId}".`, 'NAS_SHARE_NOT_FOUND', 404);
      if (share.readOnly || share.enabled === false) {
        throw makeStorageError(`NAS share "${share.name}" đang ở chế độ chỉ đọc hoặc bị tắt.`, 'NAS_SHARE_READONLY', 403);
      }
      return { baseRoot: path.resolve(share.rootPath), label: `NAS:${share.name}`, useNasSafe: true };
    }

    const wantedProjId = target.projectId || projectId;
    const proj = (Array.isArray(projects) ? projects : []).find((p) => p && p.id === wantedProjId && p.path);
    if (target.localDir) {
      const resolvedExplicit = path.resolve(target.localDir);
      if (proj && isInsideRoot(resolvedExplicit, path.resolve(proj.path))) {
        return { baseRoot: resolvedExplicit, label: proj.name, useNasSafe: false };
      }
      if (isInsideRoot(resolvedExplicit, this.studioRootDir)) {
        return { baseRoot: resolvedExplicit, label: 'Studio Local', useNasSafe: false };
      }
      throw makeStorageError('Thư mục đích nằm ngoài phạm vi dự án hoặc kho Studio.', 'PATH_OUT_OF_SCOPE', 403);
    }

    if (proj) {
      return { baseRoot: path.resolve(proj.path), label: proj.name, useNasSafe: false };
    }
    const safeProj = sanitizeFilenameSegment(wantedProjId || 'default', 'default');
    return {
      baseRoot: path.join(this.studioRootDir, safeProj),
      label: `Studio/${safeProj}`,
      useNasSafe: false
    };
  }

  _resolveSafeLocalDest(baseRoot, relSubpath, useNasSafe = false) {
    const cleanRel = sanitizeRelSubpath(relSubpath);
    const segments = cleanRel ? cleanRel.split('/') : [];
    if (useNasSafe) {
      return resolveSafeShareFsPath(baseRoot, segments).targetFs;
    }
    const absRoot = path.resolve(baseRoot);
    const dest = segments.length > 0 ? path.resolve(absRoot, ...segments) : absRoot;
    if (!isInsideRoot(dest, absRoot)) {
      throw makeStorageError('Đường dẫn vượt ra ngoài thư mục gốc cho phép.', 'PATH_TRAVERSAL', 403);
    }
    if (fs.existsSync(absRoot)) {
      const realRoot = fs.realpathSync(absRoot);
      // Reject direct symlink (including dangling symlink) at dest itself
      try {
        if (fs.lstatSync(dest).isSymbolicLink()) {
          throw makeStorageError('Từ chối symlink vượt ra ngoài thư mục dự án.', 'PATH_TRAVERSAL', 403);
        }
      } catch (err) {
        if (err?.code === 'PATH_TRAVERSAL') throw err;
        if (err?.code !== 'ENOENT') throw err;
      }
      // Walk up to the nearest existing ancestor and verify its realpath stays inside realRoot
      let probe = dest;
      while (probe && !fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (probe && fs.existsSync(probe)) {
        const realProbe = fs.realpathSync(probe);
        if (!isInsideRoot(realProbe, realRoot)) {
          throw makeStorageError('Từ chối symlink vượt ra ngoài thư mục dự án.', 'PATH_TRAVERSAL', 403);
        }
      }
    }
    return dest;
  }

  async saveFile({
    projectId = 'default',
    productId = 'video',
    role = 'inbox',
    filename = 'file.bin',
    mimeType = 'application/octet-stream',
    prompt = '',
    buffer = null,
    contentBase64 = '',
    contentText = null,
    targetOverride = null,
    namingOverride = null,
    projects = [],
    cloudHub = null,
    nasHost = null,
    askLocalAiFn = null
  } = {}) {
    const cleanRole = role === 'export' ? 'export' : 'inbox';
    const profile = this.getRouting({ projectId, productId });
    const baseTarget = cleanRole === 'export' ? profile.exportTarget : profile.inboxTarget;
    const target = normalizeTargetConfig({ ...baseTarget, ...(targetOverride || {}) }, cleanRole);
    const naming = normalizeNamingConfig({ ...profile.naming, ...(namingOverride || {}) });

    let dataBuf = null;
    if (Buffer.isBuffer(buffer)) {
      dataBuf = buffer;
    } else if (typeof contentBase64 === 'string' && contentBase64.length > 0) {
      const stripped = contentBase64.replace(/^data:[^;]+;base64,/, '');
      dataBuf = Buffer.from(stripped, 'base64');
    } else if (typeof contentText === 'string') {
      dataBuf = Buffer.from(contentText, 'utf8');
    } else {
      throw makeStorageError('Thiếu dữ liệu file cần lưu.', 'EMPTY_FILE', 400);
    }

    const aiFolderChoice = target.autoAi
      ? await pickAiFolderSubpath({ productId, role: cleanRole, filename, mimeType, prompt, askLocalAiFn })
      : { subpath: '', source: 'manual' };

    const combinedRelDir = [target.relPath, aiFolderChoice.subpath].filter(Boolean).join('/');
    const cleanRelDir = sanitizeRelSubpath(combinedRelDir);

    let finalName = '';
    let savedLocation = '';
    let storageKind = target.kind;
    let absFilePath = '';

    if (target.kind === 'nas-drive' && target.driveId && cloudHub) {
      const listed = await cloudHub.browseDrive(target.driveId, cleanRelDir).catch(() => ({ entries: [] }));
      const existingNames = (listed?.entries || []).map((e) => e.name);
      finalName = generateNextFilename(existingNames, filename, naming);
      const remoteRelPath = cleanRelDir ? `${cleanRelDir}/${finalName}` : finalName;
      if (cleanRelDir && typeof cloudHub.mkdirDrive === 'function') {
        await cloudHub.mkdirDrive(target.driveId, cleanRelDir).catch(() => {});
      }
      await cloudHub.writeDriveFile(target.driveId, {
        relPath: remoteRelPath,
        contentBase64: dataBuf.toString('base64'),
        mimeType
      });
      savedLocation = `nas-drive:${target.driveId}/${remoteRelPath}`;
    } else {
      const { baseRoot, label, useNasSafe } = this._resolveLocalBaseRoot(target, { projectId, projects, nasHost });
      const destDir = this._resolveSafeLocalDest(baseRoot, cleanRelDir, useNasSafe);
      fs.mkdirSync(destDir, { recursive: true });
      const existingNames = fs.existsSync(destDir) ? fs.readdirSync(destDir) : [];
      finalName = generateNextFilename(existingNames, filename, naming);
      absFilePath = this._resolveSafeLocalDest(baseRoot, cleanRelDir ? `${cleanRelDir}/${finalName}` : finalName, useNasSafe);
      atomicWriteFileSync(absFilePath, dataBuf);
      savedLocation = `${label}/${cleanRelDir ? `${cleanRelDir}/` : ''}${finalName}`;
    }

    const fileId = `stf-${crypto.randomBytes(6).toString('hex')}`;
    const ext = splitNameAndExt(finalName).ext;
    const isImage = String(mimeType || '').startsWith('image/') || IMAGE_EXTS.has(ext);
    const record = {
      id: fileId,
      projectId,
      productId,
      role: cleanRole,
      originalName: path.basename(String(filename || finalName)),
      filename: finalName,
      relDir: cleanRelDir,
      relPath: cleanRelDir ? `${cleanRelDir}/${finalName}` : finalName,
      savedLocation,
      absFilePath,
      driveId: target.kind === 'nas-drive' ? target.driveId : '',
      storageKind,
      folderSource: aiFolderChoice.source,
      mimeType: String(mimeType || 'application/octet-stream'),
      sizeBytes: dataBuf.length,
      isImage,
      previewUrl: `/api/studio/files/preview?id=${encodeURIComponent(fileId)}`,
      createdAt: new Date().toISOString()
    };

    this.fileIndex.items.unshift(record);
    if (this.fileIndex.items.length > this.maxIndexEntries) {
      this.fileIndex.items.length = this.maxIndexEntries;
    }
    this._saveJsonAtomic(this.indexPath, this.fileIndex);
    return { ok: true, ...record };
  }

  listSavedFiles({ projectId = '', productId = '', role = '', limit = 50 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    return this.fileIndex.items
      .filter((it) => (!projectId || it.projectId === projectId)
        && (!productId || it.productId === productId)
        && (!role || it.role === role))
      .slice(0, cap);
  }

  async readSavedFile(fileId, { cloudHub = null } = {}) {
    const entry = this.fileIndex.items.find((it) => it.id === String(fileId || '').trim());
    if (!entry) return null;
    if (entry.storageKind === 'nas-drive' && entry.driveId && cloudHub) {
      const out = await cloudHub.readDriveFile(entry.driveId, { relPath: entry.relPath }, { asBuffer: true });
      const buf = Buffer.isBuffer(out?.buffer) ? out.buffer : Buffer.from(out?.content || '', 'utf8');
      return { entry, buffer: buf };
    }
    if (!entry.absFilePath || !fs.existsSync(entry.absFilePath)) return null;
    return { entry, buffer: fs.readFileSync(entry.absFilePath) };
  }
}
