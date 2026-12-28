import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Disk space watcher.
 *
 * On 2026-12-12 the hub filled its entire 5.6 GB /tmp because a forgotten
 * `tcpdump` had been writing a capture file for 7.5 hours. Nothing surfaced it:
 * `/api/health` kept answering `ok` while patch uploads, tests and the updater
 * were silently running out of room. These helpers report the free space of the
 * temp dir and the project checkout so the incident is visible within 30 s.
 *
 * Everything here is defensive: a failing `statfs` returns an `unknown` volume
 * instead of throwing, because a health endpoint must never break because a
 * mount is weird.
 */

export const DISK_HARD_CAP_PERCENT = 80;
export const DISK_WARN_PERCENT = 75;
export const DISK_CRITICAL_PERCENT = 80;
export const DISK_CACHE_TTL_MS = 30 * 1000;

const LABELS = {
  tmp: '/tmp',
  project: 'thư mục dự án'
};

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${units[unit]}`;
}

export function roundPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

export function computeDiskLevel(usedPercent, { warn = DISK_WARN_PERCENT, critical = DISK_CRITICAL_PERCENT } = {}) {
  const pct = Number(usedPercent);
  if (usedPercent === null || usedPercent === undefined || !Number.isFinite(pct)) return 'unknown';
  if (pct >= critical) return 'critical';
  if (pct >= warn) return 'warn';
  return 'ok';
}

export function describeDiskVolume({ label = '', target = '', totalBytes = 0, freeBytes = 0, warn, critical } = {}) {
  const total = Number(totalBytes) || 0;
  const free = Math.max(0, Number(freeBytes) || 0);
  const used = Math.max(0, total - free);
  const usedPercent = total > 0 ? roundPercent((used / total) * 100) : null;
  const freePercent = total > 0 ? roundPercent((free / total) * 100) : null;
  return {
    label: String(label || ''),
    path: String(target || ''),
    totalBytes: total,
    freeBytes: free,
    usedBytes: used,
    usedPercent,
    freePercent,
    total: formatBytes(total),
    free: formatBytes(free),
    level: computeDiskLevel(usedPercent, { warn, critical })
  };
}

export function defaultDiskTargets({ rootDir = '', tmpDir = '' } = {}) {
  const targets = [{ label: 'tmp', path: tmpDir || os.tmpdir() }];
  if (rootDir) targets.push({ label: 'project', path: path.resolve(rootDir) });
  return targets;
}

function volumeWarning(volume) {
  const name = LABELS[volume.label] || volume.label || volume.path;
  const free = `${volume.free} / ${volume.total}`;
  if (volume.label === 'tmp') {
    return `${name} chỉ còn ${volume.freePercent}% trống (${free}) — /tmp gần đầy có thể làm hỏng patch, upload và test.`;
  }
  return `${name} chỉ còn ${volume.freePercent}% trống (${free}).`;
}

export function collectDiskHealth({
  targets = defaultDiskTargets(),
  statfsFn = fs.statfsSync,
  warn,
  critical,
  now = Date.now()
} = {}) {
  const volumes = [];

  for (const target of targets) {
    if (!target || !target.path) continue;
    try {
      const stats = statfsFn(target.path);
      const blockSize = Number(stats?.bsize) || 0;
      const availBlocks = Number(stats?.bavail ?? stats?.bfree) || 0;
      const totalBlocks = Number(stats?.blocks) || 0;
      volumes.push(
        describeDiskVolume({
          label: target.label,
          target: target.path,
          totalBytes: totalBlocks * blockSize,
          freeBytes: availBlocks * blockSize,
          warn,
          critical
        })
      );
    } catch (err) {
      volumes.push({
        label: String(target.label || ''),
        path: target.path,
        usedPercent: null,
        freePercent: null,
        level: 'unknown',
        error: err?.message || String(err)
      });
    }
  }

  const levels = volumes.map((v) => v.level);
  const level = levels.includes('critical')
    ? 'critical'
    : levels.includes('warn')
      ? 'warn'
      : levels.includes('ok')
        ? 'ok'
        : 'unknown';

  const warnings = volumes
    .filter((v) => v.level === 'warn' || v.level === 'critical')
    .map((v) => volumeWarning(v));

  return {
    level,
    checkedAt: new Date(now).toISOString(),
    volumes,
    warnings
  };
}

/**
 * Cached reader for /api/health. Peers poll health often, so statfs runs at most
 * once per `ttlMs`.
 */
export function createDiskHealthReader({ rootDir = '', tmpDir = '', ttlMs = DISK_CACHE_TTL_MS, statfsFn, warn, critical } = {}) {
  const targets = defaultDiskTargets({ rootDir, tmpDir });
  let cache = { at: 0, value: null };
  let calls = 0;

  function read({ fresh = false } = {}) {
    const now = Date.now();
    if (!fresh && cache.value && now - cache.at < ttlMs) return cache.value;
    calls += 1;
    cache = { at: now, value: collectDiskHealth({ targets, statfsFn, warn, critical }) };
    return cache.value;
  }

  read.targets = targets;
  read.callCount = () => calls;
  return read;
}

/**
 * Walk up parent directories until an existing path is found so statfs checks
 * the real backing mount even when a target subdirectory has not been created yet.
 */
export function resolveNearestExistingPath(targetPath = '') {
  const raw = String(targetPath || '').trim();
  if (!raw) return '';
  let cur = path.resolve(raw);
  for (let i = 0; i < 64; i += 1) {
    try {
      if (fs.existsSync(cur)) return cur;
    } catch {}
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

/**
 * Hard disk cap guard (default 80% used ceiling).
 * Blocks Local AI downloads, self-evolution, and tier promotions whenever ANY
 * target mount (or OS root '/' on Unix) is at/above `maxUsedPercent` or would
 * exceed it after adding `additionalBytes`.
 */
export function checkDiskCapGuard({
  paths = [],
  additionalBytes = 0,
  maxUsedPercent = DISK_HARD_CAP_PERCENT,
  includeOsRoot = true,
  statfsFn = fs.statfsSync
} = {}) {
  const cap = Number.isFinite(Number(maxUsedPercent))
    ? Math.max(10, Math.min(99, Number(maxUsedPercent)))
    : DISK_HARD_CAP_PERCENT;
  const extra = Math.max(0, Number(additionalBytes) || 0);
  const rawTargets = [];
  if (Array.isArray(paths)) {
    for (const p of paths) {
      const clean = String(p || '').trim();
      if (clean) rawTargets.push(clean);
    }
  }
  if (includeOsRoot && process.platform !== 'win32') {
    rawTargets.push('/');
  }
  const seen = new Set();
  const volumes = [];
  const blockedBy = [];
  const useRealExists = statfsFn === fs.statfsSync;

  for (const rawTarget of rawTargets) {
    const resolved = useRealExists ? resolveNearestExistingPath(rawTarget) : String(rawTarget);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      const stats = statfsFn(resolved);
      const blockSize = Number(stats?.bsize) || 0;
      const availBlocks = Number(stats?.bavail ?? stats?.bfree) || 0;
      const totalBlocks = Number(stats?.blocks) || 0;
      const totalBytes = totalBlocks * blockSize;
      const freeBytes = Math.max(0, availBlocks * blockSize);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPercent = totalBytes > 0 ? roundPercent((usedBytes / totalBytes) * 100) : null;
      const projectedUsedPercent = totalBytes > 0 ? roundPercent(((usedBytes + extra) / totalBytes) * 100) : null;
      const overNow = usedPercent !== null && usedPercent >= cap;
      const overAfter = extra > 0 && projectedUsedPercent !== null && projectedUsedPercent > cap;
      const info = {
        path: resolved,
        requestedPath: rawTarget,
        totalBytes,
        freeBytes,
        usedBytes,
        usedPercent,
        projectedUsedPercent,
        free: formatBytes(freeBytes),
        total: formatBytes(totalBytes),
        blocked: overNow || overAfter
      };
      volumes.push(info);
      if (info.blocked) blockedBy.push(info);
    } catch (err) {
      volumes.push({
        path: resolved,
        requestedPath: rawTarget,
        usedPercent: null,
        projectedUsedPercent: null,
        blocked: false,
        error: err?.message || String(err)
      });
    }
  }

  let reason = '';
  if (blockedBy.length > 0) {
    const first = blockedBy[0];
    if (extra > 0 && first.usedPercent !== null && first.usedPercent < cap) {
      reason = `⛔ Chặn ghi để giữ rule ổ cứng <= ${cap}%: ${first.path} đang dùng ${first.usedPercent}%, sau khi thêm ${formatBytes(extra)} sẽ lên ${first.projectedUsedPercent}% (còn trống ${first.free}/${first.total}).`;
    } else {
      reason = `⛔ Chặn tác vụ theo rule bảo vệ ổ cứng <= ${cap}%: ${first.path} đang dùng ${first.usedPercent}% (còn trống ${first.free}/${first.total}).`;
    }
  }

  return {
    allowed: blockedBy.length === 0,
    maxUsedPercent: cap,
    blockedBy,
    volumes,
    reason
  };
}

/**
 * Remove only stale or 0-byte `*.tmp` files in `dirPath`. Never touches non-.tmp files.
 */
export function cleanupStaleTmpFiles(dirPath, { maxAgeMs = 10 * 60 * 1000, nowMs = Date.now() } = {}) {
  const removed = [];
  let freedBytes = 0;
  if (!dirPath || !fs.existsSync(dirPath)) return { removed, freedBytes };
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return { removed, freedBytes };
  }
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.tmp')) continue;
    const full = path.join(dirPath, ent.name);
    try {
      const st = fs.statSync(full);
      const ageMs = nowMs - st.mtimeMs;
      if (st.size === 0 || ageMs >= maxAgeMs) {
        fs.unlinkSync(full);
        removed.push(ent.name);
        freedBytes += st.size;
      }
    } catch {}
  }
  return { removed, freedBytes };
}

/**
 * Guard against runaway Xorg rotated logs filling the Ubuntu OS SSD again.
 * Automatically removes `Xorg.*.log.old` larger than `maxBytes` and warns on huge active logs.
 */
export function checkAndPruneRunawayUserLogs({ homeDir = os.homedir(), maxBytes = 512 * 1024 * 1024 } = {}) {
  const xorgDir = path.join(String(homeDir || ''), '.local', 'share', 'xorg');
  const pruned = [];
  const warnings = [];
  let freedBytes = 0;
  if (!homeDir || !fs.existsSync(xorgDir)) return { pruned, warnings, freedBytes };
  let entries = [];
  try {
    entries = fs.readdirSync(xorgDir, { withFileTypes: true });
  } catch {
    return { pruned, warnings, freedBytes };
  }
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const full = path.join(xorgDir, ent.name);
    try {
      const st = fs.statSync(full);
      if (st.size <= maxBytes) continue;
      if (/^Xorg\..*\.log\.old$/i.test(ent.name)) {
        fs.unlinkSync(full);
        pruned.push(full);
        freedBytes += st.size;
      } else if (/^Xorg\..*\.log$/i.test(ent.name)) {
        warnings.push(`Log Xorg đang phình lớn: ${full} (${formatBytes(st.size)})`);
      }
    } catch {}
  }
  return { pruned, warnings, freedBytes };
}
