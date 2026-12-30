import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutoUpdater } from '../src/updater.mjs';
import {
  getNodeActiveLoad,
  rankEqualTierWithLoadBalance,
  pickLeastBusyBalancedNode,
  distributeWaveSubtasksAcrossNodes,
  resetLoadBalancerCursors
} from '../src/routing/index.mjs';
import { resolvePreferredBrainLead } from '../src/orchestrator/index.mjs';
import { selectCapabilityRoute } from '../src/capability-routing.mjs';
import { recordSystemIncident } from '../src/update-mirror.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('AutoUpdater stops Host detached-HEAD infinite loops via pinnedVersion/incident guard and failure cooldown', async () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-guard-'));
  try {
    const cfg = { autoUpdate: false, pinnedVersion: null };
    const updater = new AutoUpdater({
      repoDir: tmpData,
      dataDir: tmpData,
      getConfig: () => cfg,
      saveConfig: () => {},
      isSwarmHost: () => true,
      getAppVersion: () => '5.25.383'
    });

    // Normal Host with no pin/incident enforces host mandatory auto-update
    assert.equal(updater._isHostMandatoryAutoUpdate(), true);

    // Pinned after rollback -> MUST NOT bypass autoUpdate pause
    cfg.pinnedVersion = { sha: 'b57cf3a', version: '5.25.383' };
    assert.equal(updater._isHostMandatoryAutoUpdate(), false);

    // Active un-dismissed rollback incident -> MUST NOT bypass autoUpdate pause
    cfg.pinnedVersion = null;
    recordSystemIncident(tmpData, {
      type: 'update_rollback',
      title: 'Rollback test',
      reason: 'Tunnel slow',
      failedVersion: '5.25.385',
      failedSha: '7ee7db865',
      blockedFailedSha: '7ee7db865'
    });
    assert.equal(updater._isHostMandatoryAutoUpdate(), false);

    // Failure cooldown prevents spamming retries/restarts
    const info = updater._recordApplyFailure('git pull conflict', { baseCooldownMs: 60_000 });
    assert.ok(info.delayMs >= 60_000);
    assert.equal(updater.state.consecutiveFailures, 1);
    assert.match(updater.state.lastError, /git pull conflict/);
    assert.ok(updater.state.cooldownUntil);

    const skipped = await updater.checkAndMaybeUpdate({ trigger: 'scheduled' });
    assert.equal(skipped.skippedCooldown, true);
    assert.equal(skipped.updated, false);

    // Reset clears failure streak & cooldown
    updater._resetApplyFailures();
    assert.equal(updater.state.consecutiveFailures, 0);
    assert.equal(updater.state.cooldownUntil, null);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('server.mjs verifyPendingUpdateAfterBoot does not roll back healthy HTTP server for slow Cloudflare Tunnel', () => {
  const srv = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const idx = srv.lastIndexOf('if (!tunnelOk)');
  assert.ok(idx > 0);
  const block = srv.slice(idx, idx + 700);
  assert.match(block, /tx\.tunnelWarning/);
  assert.doesNotMatch(block, /throw new Error\(tunnel\.getState\(\)/);
});

test('Dual Mac Mini load balancer splits equal-tier traffic 50/50, prefers idle over busy, and splits parallel waves', () => {
  resetLoadBalancerCursors();
  const quang = {
    nodeId: 'node-mac-19eccb934e',
    nodeName: 'Quangs-Mac-Mini.local',
    online: true,
    platform: 'darwin',
    deviceType: 'desktop',
    vramGb: 24,
    ramGb: 32,
    splashAvailable: true,
    splashModels: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
    models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
    maxConcurrency: 4,
    activeWorkCount: 0
  };
  const tung = {
    nodeId: 'node-mac-f6ad990df4',
    nodeName: 'Tungs-Mac-Mini.local',
    online: true,
    platform: 'darwin',
    deviceType: 'desktop',
    vramGb: 24,
    ramGb: 32,
    splashAvailable: true,
    splashModels: ['mlx-community/Qwen4-35B-A3B-4bit'],
    models: ['mlx-community/Qwen4-35B-A3B-4bit'],
    maxConcurrency: 4,
    activeWorkCount: 0
  };

  // 1. Round-robin alternates cleanly between Quang & Tung when both idle (0/4 slots)
  const picks = [];
  for (let i = 0; i < 4; i++) {
    const res = resolvePreferredBrainLead({ roster: [quang, tung] });
    picks.push(res.leadAi.nodeName);
  }
  assert.ok(picks.includes('Quangs-Mac-Mini.local'), `expected Quang in ${picks}`);
  assert.ok(picks.includes('Tungs-Mac-Mini.local'), `expected Tung in ${picks}`);
  assert.equal(picks.filter((n) => n === 'Quangs-Mac-Mini.local').length, 2);
  assert.equal(picks.filter((n) => n === 'Tungs-Mac-Mini.local').length, 2);

  // 2. Least-busy ALWAYS prefers idle Tung when Quang has active load
  const busyQuang = { ...quang, activeWorkCount: 2 };
  assert.equal(getNodeActiveLoad(busyQuang).active, 2);
  assert.equal(getNodeActiveLoad(tung).active, 0);
  const picked = pickLeastBusyBalancedNode([
    { node: busyQuang, score: 150 },
    { node: tung, score: 150 }
  ], { poolKey: 'test-least-busy', cursorMap: new Map() });
  assert.equal(picked.node.nodeName, 'Tungs-Mac-Mini.local');

  // 3. Capability routing alternates between equal-tier Mac Minis
  const cap1 = selectCapabilityRoute([quang, tung], { category: 'coding' });
  const cap2 = selectCapabilityRoute([quang, tung], { category: 'coding' });
  assert.notEqual(cap1.nodeId, cap2.nodeId);

  // 4. Parallel wave splits 2 subtasks across BOTH Mac Minis simultaneously
  const wave = distributeWaveSubtasksAcrossNodes(
    [{ id: 's1' }, { id: 's2' }],
    [{ node: quang, score: 150 }, { node: tung, score: 150 }]
  );
  assert.equal(wave.length, 2);
  assert.notEqual(wave[0].node.nodeId, wave[1].node.nodeId);

  // 5. rankEqualTierWithLoadBalance keeps clearly higher-score nodes ahead
  const ordered = rankEqualTierWithLoadBalance([
    { node: quang, score: 200 },
    { node: tung, score: 100 }
  ], { scoreTolerance: 8, cursorMap: new Map() });
  assert.equal(ordered[0].node.nodeId, quang.nodeId);
});
