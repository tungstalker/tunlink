import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModelTierStorageManager } from '../src/model-tier-storage.mjs';
import { LocalRuntimeSwitcher } from '../src/local-runtime-switcher.mjs';

function makeTmpDir(prefix = 'tunlink-tier-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ModelTierStorageManager merges hot+cold catalog, prefers SSD path, and keeps pins mutually exclusive', () => {
  const root = makeTmpDir();
  const hotDir = path.join(root, 'ssd');
  const coldDir = path.join(root, 'hdd');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(hotDir, { recursive: true });
  fs.mkdirSync(coldDir, { recursive: true });

  const cfg = {};
  const mgr = new ModelTierStorageManager({
    dataDir,
    config: { hotDir, coldDir },
    getConfig: () => cfg,
    saveConfig: () => {},
    catalogScannerFn: (dir) => {
      if (dir === hotDir) {
        return [{ id: 'Qwen3-32B-Q4_K_M.gguf', model: 'Qwen3-32B-Q4_K_M.gguf', path: path.join(hotDir, 'Qwen3-32B-Q4_K_M.gguf'), sizeBytes: 19_000, sizeGb: 19, role: 'reasoning', maxSafeCtx: 24576 }];
      }
      return [
        { id: 'Qwen3-32B-Q4_K_M.gguf', model: 'Qwen3-32B-Q4_K_M.gguf', path: path.join(coldDir, 'Qwen3-32B-Q4_K_M.gguf'), sizeBytes: 19_000, sizeGb: 19, role: 'reasoning', maxSafeCtx: 24576 },
        { id: 'Qwen3-Coder-Next-UD-Q4_K_M.gguf', model: 'Qwen3-Coder-Next-UD-Q4_K_M.gguf', path: path.join(coldDir, 'Qwen3-Coder-Next-UD-Q4_K_M.gguf'), sizeBytes: 49_000, sizeGb: 49, role: 'coding_large', isMoe: true, maxSafeCtx: 262144 }
      ];
    }
  });

  const cat = mgr.getUnifiedGgufCatalog();
  assert.equal(cat.length, 2);
  const dense = cat.find((m) => m.model === 'Qwen3-32B-Q4_K_M.gguf');
  const moe = cat.find((m) => m.model === 'Qwen3-Coder-Next-UD-Q4_K_M.gguf');
  assert.equal(dense.tier, 'hot+cold');
  assert.equal(dense.path, path.join(hotDir, 'Qwen3-32B-Q4_K_M.gguf'));
  assert.equal(moe.tier, 'cold');
  assert.equal(moe.path, path.join(coldDir, 'Qwen3-Coder-Next-UD-Q4_K_M.gguf'));

  // Pinning hot then cold keeps lists mutually exclusive
  mgr.setModelPin('Qwen3-32B-Q4_K_M.gguf', 'hot');
  assert.deepEqual(mgr.getSettings().pinnedHotModels, ['Qwen3-32B-Q4_K_M.gguf']);
  mgr.setModelPin('Qwen3-32B-Q4_K_M.gguf', 'cold');
  assert.deepEqual(mgr.getSettings().pinnedHotModels, []);
  assert.deepEqual(mgr.getSettings().pinnedColdModels, ['Qwen3-32B-Q4_K_M.gguf']);

  // LocalRuntimeSwitcher automatically prefers SSD hot path via tierStorage
  const switcher = new LocalRuntimeSwitcher({ tierStorage: mgr });
  assert.equal(switcher.getCatalog().find((m) => m.model === 'Qwen3-32B-Q4_K_M.gguf').path, path.join(hotDir, 'Qwen3-32B-Q4_K_M.gguf'));

  fs.rmSync(root, { recursive: true, force: true });
});

test('auto-promote respects promoteMinHits, pinnedColdModels, TBW guard, LRU eviction, and verified cache demote', async () => {
  const root = makeTmpDir();
  const hotDir = path.join(root, 'ssd');
  const coldDir = path.join(root, 'hdd');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(hotDir, { recursive: true });
  fs.mkdirSync(coldDir, { recursive: true });

  const fileA = 'ModelA-15G.gguf';
  const fileB = 'ModelB-15G.gguf';
  fs.writeFileSync(path.join(coldDir, fileA), 'A'.repeat(1024));
  fs.writeFileSync(path.join(coldDir, fileB), 'B'.repeat(1024));
  fs.writeFileSync(path.join(hotDir, fileA), 'A'.repeat(1024)); // already cached on SSD

  let nowMs = 1_000_000;
  let ssdFreeBytes = 30e9; // plenty initially

  const mgr = new ModelTierStorageManager({
    dataDir,
    config: {
      hotDir,
      coldDir,
      mode: 'cache',
      promoteMinHits: 3,
      maxDailySsdWriteGb: 25,
      minReserveGb: 8
    },
    getConfig: () => ({}),
    nowFn: () => nowMs,
    diskInfoFn: (dir) => {
      if (dir === hotDir) {
        return { ok: true, freeBytes: ssdFreeBytes, totalBytes: 120e9, freeGb: Number((ssdFreeBytes / 1e9).toFixed(2)), totalGb: 120 };
      }
      return { ok: true, freeBytes: 100e9, totalBytes: 2000e9, freeGb: 100, totalGb: 2000 };
    },
    catalogScannerFn: (dir) => {
      const out = [];
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.gguf')) continue;
        const p = path.join(dir, name);
        const sz = fs.statSync(p).size;
        out.push({ id: name, model: name, path: p, sizeBytes: sz, sizeGb: 15, role: 'reasoning', maxSafeCtx: 24576 });
      }
      return out;
    }
  });

  // Only 2 hits on B (< 3) -> rebalance does NOT promote B
  mgr.recordModelUse(fileB, { triggerAutoRebalance: false });
  mgr.recordModelUse(fileB, { triggerAutoRebalance: false });
  const r0 = await mgr.rebalance({ reason: 'test' });
  assert.equal(r0.actions.length, 0);

  // Pin B cold + add 3rd hit -> still NOT promoted!
  mgr.setModelPin(fileB, 'cold');
  mgr.recordModelUse(fileB, { triggerAutoRebalance: false });
  const r1 = await mgr.rebalance({ reason: 'test' });
  assert.equal(r1.actions.length, 0);

  // Unpin B -> now promoted cleanly via cache copy-then-verify
  mgr.setModelPin(fileB, 'auto');
  const prom = await mgr.promoteModel(fileB, { force: false });
  assert.equal(prom.ok, true);
  assert.equal(fs.existsSync(path.join(hotDir, fileB)), true);
  assert.equal(fs.existsSync(path.join(coldDir, fileB)), true); // cache mode preserves cold master!

  // Demote A verifies cold exists before removing hot copy
  const dem = await mgr.demoteModel(fileA);
  assert.equal(dem.ok, true);
  assert.equal(fs.existsSync(path.join(hotDir, fileA)), false);
  assert.equal(fs.existsSync(path.join(coldDir, fileA)), true);

  // Advance past 12h moveCooldownHours to test TBW guard & space guard
  nowMs += 13 * 3600 * 1000;
  mgr.state.dailySsdWrites = { dateKey: new Date(nowMs).getFullYear() + '-' + String(new Date(nowMs).getMonth() + 1).padStart(2, '0') + '-' + String(new Date(nowMs).getDate()).padStart(2, '0'), bytes: 1e9 };
  mgr.updateSettings({ maxDailySsdWriteGb: 1 });
  const blocked = await mgr.promoteModel(fileA, { force: false });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'TBW_DAILY_LIMIT_REACHED');

  // Insufficient space skips safely when pinned hot blocks eviction
  mgr.state.dailySsdWrites.bytes = 0;
  ssdFreeBytes = 2e9; // below minReserveGb=8
  mgr.updateSettings({ maxDailySsdWriteGb: 60, minReserveGb: 8 });
  mgr.setModelPin(fileB, 'hot');
  const noSpace = await mgr.promoteModel(fileA, { force: false });
  assert.equal(noSpace.ok, false);
  assert.equal(noSpace.reason, 'INSUFFICIENT_SSD_SPACE');
  assert.equal(fs.existsSync(path.join(hotDir, fileB)), true); // pinned hot NOT evicted!

  fs.rmSync(root, { recursive: true, force: true });
});

test('multi-folder custom storage locations scan across 3+ folders, prefer hot copy, and support remove', () => {
  const root = makeTmpDir('tunlink-tier-loc-');
  const ssdDir = path.join(root, 'ssd');
  const hddDir = path.join(root, 'hdd');
  const nvme2Dir = path.join(root, 'nvme2');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(ssdDir, { recursive: true });
  fs.mkdirSync(hddDir, { recursive: true });
  fs.mkdirSync(nvme2Dir, { recursive: true });
  fs.writeFileSync(path.join(hddDir, 'Shared.gguf'), 'X'.repeat(2048));
  fs.writeFileSync(path.join(nvme2Dir, 'Shared.gguf'), 'X'.repeat(2048));
  fs.writeFileSync(path.join(nvme2Dir, 'FastOnly.gguf'), 'Y'.repeat(1024));

  const cfg = {};
  const mgr = new ModelTierStorageManager({
    dataDir,
    config: { hotDir: ssdDir, coldDir: hddDir },
    getConfig: () => cfg,
    saveConfig: () => {}
  });

  const add = mgr.addLocation({ label: 'NVMe Games', path: nvme2Dir, tier: 'hot' });
  assert.equal(add.ok, true);
  assert.equal(mgr.getSettings().locations.length, 3);

  const cat = mgr.getUnifiedGgufCatalog();
  const shared = cat.find((m) => m.model === 'Shared.gguf');
  const fastOnly = cat.find((m) => m.model === 'FastOnly.gguf');
  assert.equal(shared.tier, 'hot+cold');
  assert.equal(shared.copies.length, 2);
  assert.equal(shared.activePath, path.join(nvme2Dir, 'Shared.gguf')); // Prefers hot!
  assert.equal(shared.pin, 'auto'); // Default stays auto
  assert.equal(fastOnly.tier, 'hot');

  const rm = mgr.removeLocation(add.location.id);
  assert.equal(rm.ok, true);
  assert.equal(mgr.getSettings().locations.length, 2);
  assert.equal(mgr.getUnifiedGgufCatalog().find((m) => m.model === 'Shared.gguf').tier, 'cold');

  fs.rmSync(root, { recursive: true, force: true });
});

test('ModelTierStorageManager enforces 80% cap ONLY on OS disk, not on dedicated SSD 120GB', async () => {
  const root = makeTmpDir('tunlink-tier-cap-');
  const ssdDir = path.join(root, 'ssd');
  const hddDir = path.join(root, 'hdd');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(ssdDir, { recursive: true });
  fs.mkdirSync(hddDir, { recursive: true });
  fs.writeFileSync(path.join(hddDir, 'Big.gguf'), 'Z'.repeat(1024));

  const sharedDiskInfo = (dir) => {
    if (dir === ssdDir) {
      // 120 GB total, 25 GB free (~79.2% used) -> +10 GB model = 87.5% used (> 80%), still 15 GB free (> 8 GB reserve)
      return { ok: true, freeBytes: 25e9, totalBytes: 120e9, freeGb: 25, totalGb: 120 };
    }
    return { ok: true, freeBytes: 1000e9, totalBytes: 2000e9, freeGb: 1000, totalGb: 2000 };
  };
  const sharedScanner = (dir) => dir === hddDir
    ? [{ id: 'Big.gguf', model: 'Big.gguf', path: path.join(hddDir, 'Big.gguf'), sizeBytes: 10e9, sizeGb: 10, role: 'reasoning', maxSafeCtx: 24576 }]
    : [];

  // 1. When hotDir resolves onto OS disk '/' (e.g. unmounted fallback) -> HARD BLOCKED at 80%
  const mgrOs = new ModelTierStorageManager({
    dataDir,
    config: { hotDir: ssdDir, coldDir: hddDir, minReserveGb: 8, osDiskMaxUsedPercent: 80 },
    getConfig: () => ({}),
    diskInfoFn: sharedDiskInfo,
    isOsDiskFn: () => true,
    checkOsDiskGuardFn: () => ({ allowed: true }),
    catalogScannerFn: sharedScanner
  });
  const blockedRes = await mgrOs.promoteModel('Big.gguf', { force: false });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.reason, 'INSUFFICIENT_SSD_SPACE');
  assert.equal(blockedRes.osDiskCapApplied, true);
  assert.equal(blockedRes.osDiskMaxUsedPercent, 80);

  // 2. When hotDir is a dedicated mounted SSD 120GB (NOT OS disk) and OS disk '/' is healthy -> ALLOWED past 80%
  const mgrExt = new ModelTierStorageManager({
    dataDir,
    config: { hotDir: ssdDir, coldDir: hddDir, minReserveGb: 8, osDiskMaxUsedPercent: 80 },
    getConfig: () => ({}),
    diskInfoFn: sharedDiskInfo,
    isOsDiskFn: () => false,
    checkOsDiskGuardFn: () => ({ allowed: true }),
    copyFileFn: async () => {},
    catalogScannerFn: sharedScanner
  });
  const allowedRes = await mgrExt.promoteModel('Big.gguf', { force: false });
  assert.equal(allowedRes.ok, true);
  assert.equal(allowedRes.action, 'promote');

  fs.rmSync(root, { recursive: true, force: true });
});
