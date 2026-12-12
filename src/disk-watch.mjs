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

export const DISK_WARN_PERCENT = 85;
export const DISK_CRITICAL_PERCENT = 95;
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
