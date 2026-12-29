import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  OS_DISK_HARD_CAP_PERCENT,
  DISK_HARD_CAP_PERCENT,
  DISK_WARN_PERCENT,
  DISK_CRITICAL_PERCENT,
  formatBytes,
  computeDiskLevel,
  describeDiskVolume,
  collectDiskHealth,
  createDiskHealthReader,
  isPathOnOsDisk,
  checkDiskCapGuard,
  cleanupStaleTmpFiles,
  checkAndPruneRunawayUserLogs
} from '../src/disk-watch.mjs';
import { checkModelPullResources } from '../src/ai-models.mjs';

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
  const serverSource = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const healthRoutesSource = fs.readFileSync(new URL('../src/routes/health-routes.mjs', import.meta.url), 'utf8');
  assert.ok(serverSource.includes('createDiskHealthReader'), 'server must create the disk reader');
  const health = healthRoutesSource.slice(healthRoutesSource.indexOf("pathname === '/api/health'"));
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

test('OS_DISK_HARD_CAP_PERCENT is 80 and isPathOnOsDisk distinguishes OS root vs mounted drives', () => {
  assert.equal(OS_DISK_HARD_CAP_PERCENT, 80);
  assert.equal(DISK_HARD_CAP_PERCENT, 80);
  assert.equal(isPathOnOsDisk('/media/tun/HDD 2TB/models', {
    osRoot: '/',
    statFn: (p) => ({ dev: p === '/' ? 100 : 200 })
  }), false);
  assert.equal(isPathOnOsDisk('/media/tun/HDD 2TB/models', {
    osRoot: '/',
    statFn: () => ({ dev: 100 }) // unmounted mountpoint falling back onto '/'
  }), true);
});

test('DISK_HARD_CAP_PERCENT is 80 and checkDiskCapGuard enforces current and projected 80% ceiling', () => {
  assert.equal(DISK_HARD_CAP_PERCENT, 80);
  const ok = checkDiskCapGuard({
    paths: ['/data'],
    includeOsRoot: false,
    additionalBytes: 5 * 1024 ** 3,
    statfsFn: fakeStatfs({ totalBytes: 100 * 1024 ** 3, freeBytes: 30 * 1024 ** 3 })
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.blockedBy.length, 0);

  const overNow = checkDiskCapGuard({
    paths: ['/data'],
    includeOsRoot: false,
    statfsFn: fakeStatfs({ totalBytes: 100 * 1024 ** 3, freeBytes: 20 * 1024 ** 3 })
  });
  assert.equal(overNow.allowed, false);
  assert.equal(overNow.blockedBy.length, 1);
  assert.match(overNow.reason, /80%/);

  const overAfter = checkDiskCapGuard({
    paths: ['/data'],
    includeOsRoot: false,
    additionalBytes: 10 * 1024 ** 3,
    statfsFn: fakeStatfs({ totalBytes: 100 * 1024 ** 3, freeBytes: 25 * 1024 ** 3 })
  });
  assert.equal(overAfter.allowed, false);
  assert.equal(overAfter.blockedBy[0].projectedUsedPercent, 85);

  const missingChild = checkDiskCapGuard({
    paths: ['/tmp/tunlink-nonexistent-subdir-check/nested/models'],
    includeOsRoot: false
  });
  assert.equal(missingChild.volumes.length, 1);
  assert.ok(missingChild.volumes[0].totalBytes > 0);
});

test('cleanupStaleTmpFiles removes only 0-byte or stale .tmp files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-tmp-clean-'));
  try {
    const emptyTmp = path.join(dir, 'a.json.1.tmp');
    const oldTmp = path.join(dir, 'b.json.2.tmp');
    const freshTmp = path.join(dir, 'c.json.3.tmp');
    const keepFile = path.join(dir, 'keep.json');
    fs.writeFileSync(emptyTmp, '');
    fs.writeFileSync(oldTmp, 'old');
    fs.writeFileSync(freshTmp, 'fresh');
    fs.writeFileSync(keepFile, 'data');
    const oldTime = new Date(Date.now() - 30 * 60 * 1000);
    fs.utimesSync(oldTmp, oldTime, oldTime);

    const res = cleanupStaleTmpFiles(dir, { maxAgeMs: 10 * 60 * 1000 });
    assert.equal(res.removed.length, 2);
    assert.equal(fs.existsSync(emptyTmp), false);
    assert.equal(fs.existsSync(oldTmp), false);
    assert.equal(fs.existsSync(freshTmp), true);
    assert.equal(fs.existsSync(keepFile), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkAndPruneRunawayUserLogs removes huge Xorg.*.log.old and warns on huge active log', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-xorg-guard-'));
  try {
    const xorgDir = path.join(fakeHome, '.local', 'share', 'xorg');
    fs.mkdirSync(xorgDir, { recursive: true });
    const oldLog = path.join(xorgDir, 'Xorg.0.log.old');
    const activeLog = path.join(xorgDir, 'Xorg.0.log');
    fs.writeFileSync(oldLog, 'x'.repeat(2048));
    fs.writeFileSync(activeLog, 'y'.repeat(2048));

    const res = checkAndPruneRunawayUserLogs({ homeDir: fakeHome, maxBytes: 1024 });
    assert.equal(res.pruned.length, 1);
    assert.equal(fs.existsSync(oldLog), false);
    assert.equal(fs.existsSync(activeLog), true);
    assert.equal(res.warnings.length, 1);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('checkModelPullResources blocks downloads that hit or exceed the 80% disk cap', () => {
  const blockedNow = checkModelPullResources('qwen2.5:3b', {
    diskTotalBytes: 200 * 1024 ** 3,
    diskFreeBytes: 35 * 1024 ** 3, // 82.5% used
    ramTotalGb: 64,
    ramFreeGb: 48,
    vramGb: 24,
    checkOsRoot: false
  });
  assert.equal(blockedNow.blocked, true);
  assert.equal(blockedNow.blockedByDiskCap, true);

  const blockedProjected = checkModelPullResources('qwen2.5:32b', {
    diskTotalBytes: 200 * 1024 ** 3,
    diskFreeBytes: 50 * 1024 ** 3, // 75% used -> +22GB = 86% used
    ramTotalGb: 64,
    ramFreeGb: 48,
    vramGb: 24,
    checkOsRoot: false
  });
  assert.equal(blockedProjected.blocked, true);
  assert.equal(blockedProjected.blockedByDiskCap, true);
  assert.equal(blockedProjected.blockedByOsDiskCap, true);

  // Dedicated external model drive (HDD 2TB / SSD 120GB) at 85% used with enough free GB is ALLOWED
  const allowedExternal = checkModelPullResources('qwen2.5:3b', {
    diskTotalBytes: 200 * 1024 ** 3,
    diskFreeBytes: 30 * 1024 ** 3, // 85% used on external drive, 30 GB free >> ~4.8 GB needed
    targetIsOsDisk: false,
    ramTotalGb: 64,
    ramFreeGb: 48,
    vramGb: 24,
    checkOsRoot: false
  });
  assert.equal(allowedExternal.blocked, false);
  assert.equal(allowedExternal.ok, true);
});
