import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DISK_WARN_PERCENT,
  DISK_CRITICAL_PERCENT,
  formatBytes,
  computeDiskLevel,
  describeDiskVolume,
  collectDiskHealth,
  createDiskHealthReader
} from '../src/disk-watch.mjs';

function fakeStatfs({ totalBytes = 100 * 1024 ** 3, freeBytes = 50 * 1024 ** 3, bsize = 4096 } = {}) {
  return () => ({
    bsize,
    blocks: Math.round(totalBytes / bsize),
    bfree: Math.round(freeBytes / bsize),
    bavail: Math.round(freeBytes / bsize)
  });
}

test('formatBytes uses readable units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(5.6 * 1024 ** 3), '5.6 GB');
  assert.equal(formatBytes(1024 ** 3), '1 GB');
});

test('computeDiskLevel follows warn/critical thresholds', () => {
  assert.equal(computeDiskLevel(0), 'ok');
  assert.equal(computeDiskLevel(DISK_WARN_PERCENT - 1), 'ok');
  assert.equal(computeDiskLevel(DISK_WARN_PERCENT), 'warn');
  assert.equal(computeDiskLevel(DISK_CRITICAL_PERCENT), 'critical');
  assert.equal(computeDiskLevel(100), 'critical');
  assert.equal(computeDiskLevel(null), 'unknown');
  assert.equal(computeDiskLevel(undefined), 'unknown');
  assert.equal(computeDiskLevel('nonsense'), 'unknown');
});

test('describeDiskVolume reports the /tmp-full incident as critical', () => {
  const volume = describeDiskVolume({
    label: 'tmp',
    target: '/tmp',
    totalBytes: 5.6 * 1024 ** 3,
    freeBytes: 28 * 1024 * 1024
  });
  assert.equal(volume.level, 'critical');
  assert.equal(volume.usedPercent, 99.5);
  assert.equal(volume.free, '28 MB');
});

test('describeDiskVolume keeps a healthy mount ok', () => {
  const volume = describeDiskVolume({ label: 'project', target: '/srv/TunLink', totalBytes: 1000, freeBytes: 400 });
  assert.equal(volume.level, 'ok');
  assert.equal(volume.usedPercent, 60);
  assert.equal(volume.freePercent, 40);
});

test('collectDiskHealth emits a warning only for warn/critical volumes', () => {
  const health = collectDiskHealth({
    targets: [
      { label: 'tmp', path: '/tmp' },
      { label: 'project', path: '/srv/TunLink' }
    ],
    statfsFn: (p) =>
      p === '/tmp'
        ? { bsize: 4096, blocks: 1000, bavail: 10, bfree: 10 }
        : { bsize: 4096, blocks: 1000, bavail: 800, bfree: 800 }
  });
  assert.equal(health.level, 'critical');
  assert.equal(health.warnings.length, 1);
  assert.match(health.warnings[0], /\/tmp/);
  assert.match(health.warnings[0], /1% trống/);
  assert.ok(health.checkedAt);
});

test('collectDiskHealth never throws when statfs fails', () => {
  const health = collectDiskHealth({
    targets: [{ label: 'tmp', path: '/broken' }],
    statfsFn: () => {
      throw new Error('ENOENT: no such file or directory');
    }
  });
  assert.equal(health.volumes.length, 1);
  assert.equal(health.volumes[0].level, 'unknown');
  assert.match(health.volumes[0].error, /ENOENT/);
  assert.equal(health.level, 'unknown');
  assert.deepEqual(health.warnings, []);
});

test('createDiskHealthReader caches statfs between calls and refreshes on demand', () => {
  let statfsCalls = 0;
  const reader = createDiskHealthReader({
    tmpDir: os.tmpdir(),
    ttlMs: 60_000,
    statfsFn: (p) => {
      statfsCalls += 1;
      return fakeStatfs({ totalBytes: 1024 ** 3, freeBytes: 512 * 1024 ** 2 })(p);
    }
  });

  const first = reader();
  const second = reader();
  assert.equal(statfsCalls, 1);
  assert.equal(first, second);

  reader({ fresh: true });
  assert.equal(statfsCalls, 2);
  assert.equal(reader.callCount(), 2);
});

test('/api/health wires the disk watcher in', () => {
  const source = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('createDiskHealthReader'), 'server must create the disk reader');
  const health = source.slice(source.indexOf("pathname === '/api/health'"));
  assert.ok(health.includes('disk:'), 'health payload must include disk space');
  assert.ok(health.includes("'Cache-Control': 'no-store'"), 'health response must set Cache-Control: no-store so CDNs keep serving a fresh copy');
});

test('createDiskHealthReader reads the real filesystem without throwing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-disk-watch-'));
  try {
    const reader = createDiskHealthReader({ rootDir: dir, ttlMs: 0 });
    const health = reader();
    assert.ok(Array.isArray(health.volumes));
    assert.equal(health.volumes.length, 2);
    assert.equal(health.volumes[0].label, 'tmp');
    assert.equal(health.volumes[1].label, 'project');
    for (const volume of health.volumes) {
      assert.ok(['ok', 'warn', 'critical', 'unknown'].includes(volume.level));
      if (volume.level !== 'unknown') assert.ok(volume.totalBytes > 0);
    }
    assert.match(health.checkedAt, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
