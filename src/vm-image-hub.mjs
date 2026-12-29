import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import {
  OS_DISK_HARD_CAP_PERCENT,
  checkDiskCapGuard,
  formatBytes,
  isPathOnOsDisk
} from './disk-watch.mjs';
import {
  VM_CATALOG_SCHEMA_VERSION,
  VM_ENGINES_CATALOG,
  VM_OS_TEMPLATES,
  detectMountedDisksSync,
  getCompatibleTemplatesForEngine,
  normalizeHostOs,
  resolveOsTemplate
} from './vm-engine-os-catalog.mjs';

export const HUB_DIR_NAME = '_tunlink_vm_hub';
export const STALE_LOCK_MS = 30 * 60 * 1000;

const _downloadJobs = new Map();

function locationsFilePath(dataDir = DATA_DIR) {
  return path.join(path.resolve(String(dataDir || DATA_DIR)), 'vm-locations.json');
}

function ensureDir(dir) {
  if (path.resolve(dir) === path.resolve(DATA_DIR)) {
    ensureDataDir();
    return;
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function sanitizeArtifactId(raw = '') {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 96);
  if (!clean) throw new Error('Mã artifact/image không hợp lệ.');
  return clean;
}

export function getHubPaths(hubRoot) {
  const base = path.resolve(String(hubRoot || DATA_DIR));
  const root = path.basename(base) === HUB_DIR_NAME ? base : path.join(base, HUB_DIR_NAME);
  return {
    root,
    manifestsFile: path.join(root, 'manifests.json'),
    locksDir: path.join(root, '.locks'),
    osImagesDir: path.join(root, 'os-images'),
    installersDir: path.join(root, 'installers'),
    goldenImagesDir: path.join(root, 'golden-images')
  };
}

export function ensureHubStructure(hubRoot) {
  const p = getHubPaths(hubRoot);
  for (const dir of [
    p.root,
    p.locksDir,
    p.osImagesDir,
    path.join(p.installersDir, 'linux'),
    path.join(p.installersDir, 'windows'),
    path.join(p.installersDir, 'macos'),
    p.goldenImagesDir
  ]) {
    ensureDir(dir);
  }
  if (!fs.existsSync(p.manifestsFile)) {
    atomicWriteFileSync(
      p.manifestsFile,
      JSON.stringify({
        schemaVersion: VM_CATALOG_SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
        artifacts: {},
        goldenImages: {}
      }, null, 2),
      'utf8'
    );
  }
  return p;
}

export function readHubManifest(hubRoot) {
  const p = getHubPaths(hubRoot);
  if (!fs.existsSync(p.manifestsFile)) {
    return {
      schemaVersion: VM_CATALOG_SCHEMA_VERSION,
      updatedAt: null,
      artifacts: {},
      goldenImages: {}
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(p.manifestsFile, 'utf8'));
    return {
      schemaVersion: Number(parsed?.schemaVersion) || VM_CATALOG_SCHEMA_VERSION,
      updatedAt: parsed?.updatedAt || null,
      artifacts: parsed?.artifacts && typeof parsed.artifacts === 'object' ? parsed.artifacts : {},
      goldenImages: parsed?.goldenImages && typeof parsed.goldenImages === 'object' ? parsed.goldenImages : {}
    };
  } catch {
    return {
      schemaVersion: VM_CATALOG_SCHEMA_VERSION,
      updatedAt: null,
      artifacts: {},
      goldenImages: {}
    };
  }
}

export function writeHubManifest(hubRoot, manifest) {
  const p = ensureHubStructure(hubRoot);
  const next = {
    schemaVersion: VM_CATALOG_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    artifacts: manifest?.artifacts && typeof manifest.artifacts === 'object' ? manifest.artifacts : {},
    goldenImages: manifest?.goldenImages && typeof manifest.goldenImages === 'object' ? manifest.goldenImages : {}
  };
  atomicWriteFileSync(p.manifestsFile, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function listAvailableRuntimeDisks() {
  return detectMountedDisksSync();
}

export function readSavedVmLocations(dataDir = DATA_DIR) {
  const fp = locationsFilePath(dataDir);
  if (!fs.existsSync(fp)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveVmLocations({ config = {}, nasVolumes = [], dataDir = DATA_DIR } = {}) {
  const saved = readSavedVmLocations(dataDir);
  const disks = listAvailableRuntimeDisks();
  const nonOsDisk = disks.find((d) => !d.isOsDisk && d.freeGb >= 5) || null;
  const writableNas = (Array.isArray(nasVolumes) ? nasVolumes : []).filter(
    (v) => v && v.status !== 'offline' && v.access_mode !== 'ro' && v.share_path
  );
  const localWritableNas = writableNas.filter(
    (v) => (!config?.nodeId || v.node_id === config.nodeId) && fs.existsSync(v.share_path)
  );
  const localPreferredNas =
    localWritableNas.find((v) => v.volume_id === saved.nasVolumeId) ||
    localWritableNas.find((v) => !v.os_disk_warning) ||
    localWritableNas[0] ||
    null;
  const preferredNas =
    writableNas.find((v) => v.volume_id === saved.nasVolumeId) ||
    localPreferredNas ||
    writableNas.find((v) => !v.os_disk_warning) ||
    writableNas[0] ||
    null;

  const fallbackHubRoot = nonOsDisk
    ? path.join(nonOsDisk.mount, 'TunLink-VM-Hub')
    : path.join(path.resolve(String(dataDir || DATA_DIR)), 'vm-hub');
  const nasSubPath = String(saved.nasSubPath || '').replace(/^[/\\]+/, '').trim();
  const nasHubRoot = localPreferredNas
    ? path.join(localPreferredNas.share_path, nasSubPath || '.', HUB_DIR_NAME)
    : path.join(fallbackHubRoot, HUB_DIR_NAME);

  const defaultRuntimeDir = nonOsDisk
    ? path.join(nonOsDisk.mount, 'TunLink-VMs')
    : path.join(path.resolve(String(dataDir || DATA_DIR)), 'vms-runtime');
  const runtimeStorageDir = String(saved.runtimeStorageDir || '').trim() || defaultRuntimeDir;
  const runtimeGuard = checkDiskCapGuard({ paths: [runtimeStorageDir], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT });
  const hubGuard = checkDiskCapGuard({ paths: [nasHubRoot], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT });

  return {
    nasHubLocation: {
      nasVolumeId: preferredNas?.volume_id || '',
      nasVolumeLabel: preferredNas?.label || 'Local VM Hub Fallback',
      nasNodeId: preferredNas?.node_id || config?.nodeId || '',
      nasSubPath,
      rootPath: nasHubRoot,
      isNasShared: Boolean(preferredNas),
      freeBytes: Number(preferredNas?.free_bytes || 0),
      osDiskWarning: Boolean(preferredNas?.os_disk_warning || !hubGuard.allowed),
      blockedBy80Cap: !hubGuard.allowed,
      capReason: hubGuard.reason || ''
    },
    runtimeStorageLocation: {
      path: runtimeStorageDir,
      isOsDisk: isPathOnOsDisk(runtimeStorageDir),
      blockedBy80Cap: !runtimeGuard.allowed,
      capReason: runtimeGuard.reason || '',
      maxOsDiskCapPercent: OS_DISK_HARD_CAP_PERCENT
    },
    availableNasVolumes: writableNas.map((v) => ({
      volume_id: v.volume_id,
      node_id: v.node_id,
      node_name: v.node_name || v.node_id,
      label: v.label || v.volume_id,
      share_path: v.share_path,
      freeGb: Math.round((Number(v.free_bytes || 0) / 1024 / 1024 / 1024) * 10) / 10,
      os_disk_warning: Boolean(v.os_disk_warning)
    })),
    availableDisks: disks
  };
}

export function saveVmLocations({
  nasVolumeId = '',
  nasSubPath = '',
  runtimeStorageDir = '',
  nasVolumes = [],
  dataDir = DATA_DIR,
  statfsFn,
  statFn
} = {}) {
  const prev = readSavedVmLocations(dataDir);
  const nextNasVolumeId = nasVolumeId !== undefined ? String(nasVolumeId || '').trim() : String(prev.nasVolumeId || '');
  const nextNasSubPath = nasSubPath !== undefined
    ? String(nasSubPath || '').replace(/\.\./g, '').replace(/^[/\\]+/, '').trim()
    : String(prev.nasSubPath || '');
  const nextRuntimeDir = runtimeStorageDir !== undefined
    ? String(runtimeStorageDir || '').trim()
    : String(prev.runtimeStorageDir || '');

  if (nextRuntimeDir) {
    if (!path.isAbsolute(nextRuntimeDir)) {
      throw new Error('Đường dẫn VM Storage / Runtime Location phải là đường dẫn tuyệt đối.');
    }
    const guardOpts = { paths: [nextRuntimeDir], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT };
    if (typeof statfsFn === 'function') guardOpts.statfsFn = statfsFn;
    if (typeof statFn === 'function') guardOpts.statFn = statFn;
    const guard = checkDiskCapGuard(guardOpts);
    if (!guard.allowed) {
      throw new Error(guard.reason || `Ổ đĩa OS vượt trần ${OS_DISK_HARD_CAP_PERCENT}% — không thể chọn làm nơi lưu VM.`);
    }
  }

  if (nextNasVolumeId) {
    const found = (Array.isArray(nasVolumes) ? nasVolumes : []).find((v) => v?.volume_id === nextNasVolumeId);
    if (found?.share_path) {
      const targetHub = path.join(found.share_path, nextNasSubPath || '.', HUB_DIR_NAME);
      const guardOpts = { paths: [targetHub], maxUsedPercent: OS_DISK_HARD_CAP_PERCENT };
      if (typeof statfsFn === 'function') guardOpts.statfsFn = statfsFn;
      if (typeof statFn === 'function') guardOpts.statFn = statFn;
      const guard = checkDiskCapGuard(guardOpts);
      if (!guard.allowed) {
        throw new Error(guard.reason || `Volume NAS đang nằm trên ổ OS >= ${OS_DISK_HARD_CAP_PERCENT}%.`);
      }
    }
  }

  const next = {
    nasVolumeId: nextNasVolumeId,
    nasSubPath: nextNasSubPath,
    runtimeStorageDir: nextRuntimeDir,
    updatedAt: new Date().toISOString()
  };
  ensureDir(path.resolve(String(dataDir || DATA_DIR)));
  atomicWriteFileSync(locationsFilePath(dataDir), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Cross-device safe copy (EXDEV-proof):
 * streams src -> dest.part while computing sha256 -> verifies dest.part sha256 -> atomic rename -> optionally removes src.
 */
export async function safeCrossDeviceCopy(srcPath, destPath, { removeSource = false, onProgress = null } = {}) {
  const src = path.resolve(String(srcPath || ''));
  const dest = path.resolve(String(destPath || ''));
  if (!fs.existsSync(src)) {
    throw new Error(`File nguồn không tồn tại: ${src}`);
  }
  const srcStat = fs.statSync(src);
  if (srcStat.isDirectory()) {
    ensureDir(dest);
    let copiedFiles = 0;
    let totalBytes = 0;
    const walk = async (curSrc, curDest) => {
      ensureDir(curDest);
      for (const entry of fs.readdirSync(curSrc, { withFileTypes: true })) {
        const s = path.join(curSrc, entry.name);
        const d = path.join(curDest, entry.name);
        if (entry.isDirectory()) {
          await walk(s, d);
        } else if (entry.isFile()) {
          const r = await safeCrossDeviceCopy(s, d, { removeSource: false });
          copiedFiles += 1;
          totalBytes += r.sizeBytes;
          if (typeof onProgress === 'function') onProgress({ copiedFiles, totalBytes, currentFile: entry.name });
        }
      }
    };
    await walk(src, dest);
    if (removeSource) {
      fs.rmSync(src, { recursive: true, force: true });
    }
    return { ok: true, isDirectory: true, destPath: dest, copiedFiles, sizeBytes: totalBytes };
  }

  const guard = checkDiskCapGuard({ paths: [dest], additionalBytes: srcStat.size });
  if (!guard.allowed) {
    throw new Error(guard.reason || 'Chặn copy do ổ OS vượt trần 80%.');
  }

  ensureDir(path.dirname(dest));
  const partPath = `${dest}.part-${process.pid}-${Date.now()}`;
  const hashSrc = crypto.createHash('sha256');
  let copiedBytes = 0;

  try {
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(src);
      const ws = fs.createWriteStream(partPath);
      rs.on('data', (chunk) => {
        hashSrc.update(chunk);
        copiedBytes += chunk.length;
        if (typeof onProgress === 'function' && srcStat.size > 0) {
          onProgress({ copiedBytes, totalBytes: srcStat.size, pct: Math.min(100, Math.round((copiedBytes / srcStat.size) * 100)) });
        }
      });
      rs.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      rs.pipe(ws);
    });

    const expectedSha = hashSrc.digest('hex');
    const actualSha = await sha256File(partPath);
    if (expectedSha !== actualSha) {
      throw new Error(`Checksum SHA-256 không khớp sau khi copy (${expectedSha.slice(0, 12)} != ${actualSha.slice(0, 12)})`);
    }
    fs.renameSync(partPath, dest);
    if (removeSource) {
      fs.rmSync(src, { force: true });
    }
    return { ok: true, destPath: dest, sha256: actualSha, sizeBytes: copiedBytes };
  } catch (err) {
    try { fs.rmSync(partPath, { force: true }); } catch {}
    throw err;
  }
}

export function acquireHubLock(hubRoot, artifactId, { nodeId = 'local', nowMs = Date.now(), staleMs = STALE_LOCK_MS } = {}) {
  const p = ensureHubStructure(hubRoot);
  const safeId = sanitizeArtifactId(artifactId);
  const lockPath = path.join(p.locksDir, `${safeId}.lock`);
  const payload = JSON.stringify({ artifactId: safeId, nodeId, pid: process.pid, acquiredAt: nowMs });

  try {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeFileSync(fd, payload, 'utf8');
    fs.closeSync(fd);
    return { ok: true, lockPath };
  } catch (err) {
    if (err?.code !== 'EEXIST') {
      return { ok: false, error: err?.message || String(err) };
    }
    try {
      const existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      const age = nowMs - Number(existing?.acquiredAt || 0);
      if (age > staleMs) {
        fs.rmSync(lockPath, { force: true });
        const fd = fs.openSync(lockPath, 'wx');
        fs.writeFileSync(fd, payload, 'utf8');
        fs.closeSync(fd);
        return { ok: true, lockPath, reclaimedStale: true };
      }
      return {
        ok: false,
        locked: true,
        lockPath,
        owner: existing,
        error: `Artifact "${safeId}" đang được tải bởi máy "${existing?.nodeId || 'khác'}".`
      };
    } catch {
      return { ok: false, locked: true, lockPath, error: `Artifact "${safeId}" đang bị khóa tải.` };
    }
  }
}

export function releaseHubLock(lockPath) {
  if (!lockPath) return;
  try { fs.rmSync(lockPath, { force: true }); } catch {}
}

export function getHubDownloadJobs() {
  return [..._downloadJobs.values()]
    .map((j) => ({
      id: j.id,
      artifactId: j.artifactId,
      kind: j.kind,
      templateId: j.templateId,
      engineId: j.engineId,
      nodeId: j.nodeId,
      status: j.status,
      progressPct: j.progressPct,
      downloadedBytes: j.downloadedBytes,
      totalBytes: j.totalBytes,
      message: j.message,
      error: j.error,
      startedAt: j.startedAt,
      updatedAt: j.updatedAt
    }))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

export function cancelHubDownloadJob(jobId) {
  const job = _downloadJobs.get(String(jobId || '').trim());
  if (!job) return { ok: false, error: 'Không tìm thấy job tải.' };
  if (job.status !== 'downloading') {
    return { ok: false, error: `Job đang ở trạng thái "${job.status}", không thể hủy.` };
  }
  job.cancelled = true;
  if (typeof job.abort === 'function') {
    try { job.abort(); } catch {}
  }
  job.status = 'cancelled';
  job.message = 'Đã hủy tải.';
  job.updatedAt = new Date().toISOString();
  releaseHubLock(job.lockPath);
  return { ok: true, job: { id: job.id, artifactId: job.artifactId, status: job.status } };
}

function downloadHttpWithResume(urlStr, destPath, job, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    if (job.cancelled) return reject(new Error('Cancelled'));
    const partPath = `${destPath}.part`;
    let existingBytes = 0;
    try {
      if (fs.existsSync(partPath)) existingBytes = fs.statSync(partPath).size;
    } catch {}

    const mod = String(urlStr).startsWith('https:') ? https : http;
    const headers = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : {};
    const req = mod.get(urlStr, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, urlStr).toString();
        return downloadHttpWithResume(nextUrl, destPath, job, redirectsLeft - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200 && res.statusCode !== 206) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} khi tải ${urlStr}`));
      }
      const isResume = res.statusCode === 206 && existingBytes > 0;
      const contentLen = Number(res.headers['content-length'] || 0);
      const totalBytes = isResume ? existingBytes + contentLen : contentLen;
      job.totalBytes = totalBytes;
      job.downloadedBytes = isResume ? existingBytes : 0;

      ensureDir(path.dirname(destPath));
      const ws = fs.createWriteStream(partPath, { flags: isResume ? 'a' : 'w' });
      res.on('data', (chunk) => {
        job.downloadedBytes += chunk.length;
        if (job.totalBytes > 0) {
          job.progressPct = Math.min(99, Math.round((job.downloadedBytes / job.totalBytes) * 100));
        }
        job.updatedAt = new Date().toISOString();
      });
      res.on('error', (e) => {
        ws.destroy();
        reject(e);
      });
      ws.on('error', reject);
      ws.on('finish', async () => {
        if (job.cancelled) return reject(new Error('Cancelled'));
        try {
          const sha256 = await sha256File(partPath);
          fs.renameSync(partPath, destPath);
          resolve({ destPath, sizeBytes: job.downloadedBytes, sha256 });
        } catch (err) {
          reject(err);
        }
      });
      res.pipe(ws);
    });

    job.abort = () => {
      try { req.destroy(); } catch {}
    };
    req.on('error', reject);
  });
}

function pullDockerImageWithProgress(imageRef, job) {
  return new Promise((resolve, reject) => {
    const proc = spawn('docker', ['pull', imageRef], { stdio: ['ignore', 'pipe', 'pipe'] });
    job.abort = () => {
      try { proc.kill('SIGTERM'); } catch {}
    };
    let tail = '';
    const onData = (buf) => {
      const text = String(buf || '');
      tail = (tail + text).slice(-2000);
      const pctMatch = text.match(/(\d{1,3})%/);
      if (pctMatch) {
        job.progressPct = Math.max(job.progressPct, Math.min(95, Number(pctMatch[1])));
      } else if (/Pulling fs layer|Downloading/i.test(text)) {
        job.progressPct = Math.max(job.progressPct, 15);
      } else if (/Extracting|Pull complete/i.test(text)) {
        job.progressPct = Math.max(job.progressPct, 80);
      }
      job.message = text.trim().split(/\r?\n/).pop()?.slice(0, 120) || job.message;
      job.updatedAt = new Date().toISOString();
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (job.cancelled) return reject(new Error('Cancelled'));
      if (code !== 0) return reject(new Error(tail.trim() || `docker pull ${imageRef} failed (exit ${code})`));
      resolve({ imageRef, sizeBytes: 0, sha256: null });
    });
  });
}

export async function startHubDownload({
  hubRoot,
  artifactId = '',
  kind = 'os-image',
  templateId = '',
  engineId = '',
  hostOs = normalizeHostOs(),
  nodeId = 'local',
  downloadUrl = '',
  estimatedGb = 1,
  syncWait = false
} = {}) {
  const p = ensureHubStructure(hubRoot);
  const tpl = templateId ? resolveOsTemplate(templateId) : null;
  const eng = engineId ? VM_ENGINES_CATALOG[String(engineId).toLowerCase()] : null;

  const resolvedId = sanitizeArtifactId(
    artifactId ||
    (kind === 'installer' && eng ? `installer-${hostOs}-${eng.id}` : '') ||
    tpl?.id ||
    ''
  );

  const guard = checkDiskCapGuard({
    paths: [p.root],
    additionalBytes: Math.round(Math.max(0.1, Number(estimatedGb || tpl?.artifact?.estimatedGb || 1)) * 1024 * 1024 * 1024)
  });
  if (!guard.allowed) {
    throw new Error(guard.reason || `Chặn tải vào NAS/Hub do ổ OS vượt trần ${OS_DISK_HARD_CAP_PERCENT}%.`);
  }

  const lock = acquireHubLock(p.root, resolvedId, { nodeId });
  if (!lock.ok) {
    return {
      ok: false,
      locked: Boolean(lock.locked),
      artifactId: resolvedId,
      error: lock.error
    };
  }

  const jobId = `job-${resolvedId}-${Date.now()}`;
  const job = {
    id: jobId,
    artifactId: resolvedId,
    kind,
    templateId: tpl?.id || '',
    engineId: eng?.id || '',
    nodeId,
    status: 'downloading',
    progressPct: 1,
    downloadedBytes: 0,
    totalBytes: 0,
    message: 'Đang khởi tạo tải về kho chung NAS/Swarm...',
    error: '',
    cancelled: false,
    lockPath: lock.lockPath,
    abort: null,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  _downloadJobs.set(jobId, job);

  const runJob = async () => {
    try {
      let result = null;
      const sourceUrl = String(downloadUrl || (kind === 'os-image' ? tpl?.artifact?.source : '') || '').trim();
      const isHttpUrl = /^https?:\/\//i.test(sourceUrl);
      const isDockerOrDockurr = kind === 'os-image' && (tpl?.artifact?.type === 'docker-image' || tpl?.artifact?.type === 'dockurr');

      if (isHttpUrl) {
        const rel = kind === 'installer'
          ? (eng?.installer?.[hostOs]?.cacheFile || `installers/${hostOs}/${resolvedId}.bin`)
          : (tpl?.artifact?.nasRelPath || `os-images/${resolvedId}.img`);
        const destPath = path.join(p.root, rel);
        result = await downloadHttpWithResume(sourceUrl, destPath, job);
      } else if (isDockerOrDockurr) {
        const imageRef = tpl.artifact.source;
        job.message = `Đang kéo image ${imageRef}...`;
        result = await pullDockerImageWithProgress(imageRef, job);
        const markerPath = path.join(p.osImagesDir, `${resolvedId}.json`);
        atomicWriteFileSync(
          markerPath,
          JSON.stringify({
            artifactId: resolvedId,
            templateId: tpl.id,
            type: tpl.artifact.type,
            image: imageRef,
            versionEnv: tpl.artifact.versionEnv || '',
            pulledByNodeId: nodeId,
            pulledAt: new Date().toISOString()
          }, null, 2),
          'utf8'
        );
        result.destPath = markerPath;
      } else {
        throw new Error(`Không có nguồn tải trực tiếp cho "${resolvedId}".`);
      }

      const manifest = readHubManifest(p.root);
      manifest.artifacts[resolvedId] = {
        artifactId: resolvedId,
        kind,
        templateId: tpl?.id || '',
        engineId: eng?.id || '',
        localPath: result.destPath || '',
        sizeBytes: Number(result.sizeBytes || 0),
        sha256: result.sha256 || null,
        source: sourceUrl,
        readyAt: new Date().toISOString(),
        readyByNodeId: nodeId
      };
      writeHubManifest(p.root, manifest);

      job.status = 'completed';
      job.progressPct = 100;
      job.message = `Đã sẵn sàng trên NAS/Swarm (${result.sizeBytes ? formatBytes(result.sizeBytes) : 'docker image'}).`;
      job.updatedAt = new Date().toISOString();
    } catch (err) {
      if (!job.cancelled) {
        job.status = 'failed';
        job.error = err?.message || String(err);
        job.message = `Lỗi tải: ${job.error}`;
        job.updatedAt = new Date().toISOString();
      }
    } finally {
      releaseHubLock(job.lockPath);
    }
  };

  if (syncWait) {
    await runJob();
  } else {
    void runJob();
  }

  return {
    ok: job.status !== 'failed',
    job: {
      id: job.id,
      artifactId: job.artifactId,
      kind: job.kind,
      status: job.status,
      progressPct: job.progressPct,
      message: job.message,
      error: job.error
    }
  };
}

export function getCatalogWithNasStatus({ hubRoot, engineId = '', hostArch = '' } = {}) {
  const manifest = readHubManifest(hubRoot);
  const jobs = getHubDownloadJobs();
  const activeByArtifact = new Map();
  for (const j of jobs) {
    if (j.status === 'downloading' && !activeByArtifact.has(j.artifactId)) {
      activeByArtifact.set(j.artifactId, j);
    }
  }

  const templates = getCompatibleTemplatesForEngine(engineId, hostArch).map((tpl) => {
    const art = manifest.artifacts?.[tpl.id];
    const activeJob = activeByArtifact.get(tpl.id);
    const hasFile = Boolean(art?.localPath && fs.existsSync(art.localPath));
    const nasStatus = activeJob ? 'downloading' : (hasFile ? 'ready' : 'not_downloaded');
    return {
      ...tpl,
      nasStatus,
      nasLabel: nasStatus === 'ready'
        ? 'Sẵn sàng trên NAS/Swarm'
        : nasStatus === 'downloading'
        ? `Đang tải ${activeJob.progressPct}%`
        : 'Tải về kho chung',
      progressPct: activeJob ? activeJob.progressPct : (nasStatus === 'ready' ? 100 : 0),
      activeJobId: activeJob?.id || '',
      localPath: hasFile ? art.localPath : '',
      sha256: art?.sha256 || null,
      sizeBytes: Number(art?.sizeBytes || 0)
    };
  });

  const allTemplates = Object.values(VM_OS_TEMPLATES);
  const readyCount = allTemplates.filter((t) => {
    const a = manifest.artifacts?.[t.id];
    return Boolean(a?.localPath && fs.existsSync(a.localPath));
  }).length;

  return {
    schemaVersion: VM_CATALOG_SCHEMA_VERSION,
    hubRoot: getHubPaths(hubRoot).root,
    engines: Object.values(VM_ENGINES_CATALOG),
    osTemplates: templates,
    summary: {
      totalTemplates: allTemplates.length,
      readyOnNas: readyCount,
      downloading: activeByArtifact.size
    },
    goldenImages: listGoldenImages(hubRoot),
    jobs
  };
}

export function listGoldenImages(hubRoot) {
  const manifest = readHubManifest(hubRoot);
  const out = [];
  for (const [id, info] of Object.entries(manifest.goldenImages || {})) {
    const exists = Boolean(info?.storagePath && fs.existsSync(info.storagePath));
    out.push({
      id,
      name: info?.name || id,
      templateId: info?.templateId || '',
      engine: info?.engine || 'docker',
      sshUser: info?.sshUser || '',
      sizeBytes: Number(info?.sizeBytes || 0),
      sha256: info?.sha256 || null,
      createdAt: info?.createdAt || '',
      exists,
      storagePath: exists ? info.storagePath : ''
    });
  }
  return out;
}

export async function saveGoldenImageFromDir({ hubRoot, goldenId, sourceDir, meta = {} } = {}) {
  const p = ensureHubStructure(hubRoot);
  const safeId = sanitizeArtifactId(goldenId);
  const src = path.resolve(String(sourceDir || ''));
  if (!fs.existsSync(src)) {
    throw new Error(`Thư mục nguồn Golden Image không tồn tại: ${src}`);
  }
  const destDir = path.join(p.goldenImagesDir, safeId);
  const storageDest = path.join(destDir, 'storage');
  const copyRes = await safeCrossDeviceCopy(src, storageDest, { removeSource: false });
  const rec = {
    id: safeId,
    name: String(meta.name || safeId),
    templateId: String(meta.templateId || ''),
    engine: String(meta.engine || 'docker'),
    sshUser: String(meta.sshUser || ''),
    defaultPorts: meta.defaultPorts || {},
    storagePath: storageDest,
    sizeBytes: Number(copyRes.sizeBytes || 0),
    sha256: copyRes.sha256 || null,
    createdAt: new Date().toISOString()
  };
  atomicWriteFileSync(path.join(destDir, 'meta.json'), JSON.stringify(rec, null, 2), 'utf8');
  const manifest = readHubManifest(p.root);
  manifest.goldenImages[safeId] = rec;
  writeHubManifest(p.root, manifest);
  return { ok: true, goldenImage: rec };
}

export async function restoreGoldenImageToDir({ hubRoot, goldenId, destDir } = {}) {
  const p = getHubPaths(hubRoot);
  const safeId = sanitizeArtifactId(goldenId);
  const manifest = readHubManifest(p.root);
  const rec = manifest.goldenImages?.[safeId];
  const src = rec?.storagePath || path.join(p.goldenImagesDir, safeId, 'storage');
  if (!fs.existsSync(src)) {
    throw new Error(`Không tìm thấy Golden Image "${safeId}" trên kho chung NAS.`);
  }
  const copyRes = await safeCrossDeviceCopy(src, destDir, { removeSource: false });
  return { ok: true, goldenImage: rec || { id: safeId }, ...copyRes };
}
