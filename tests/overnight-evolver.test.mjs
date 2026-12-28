import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OvernightEvolver } from '../src/overnight-evolver.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-overnight-'));
}

test('OvernightEvolver enforces IDLE-only, GAMING hard-block, and peer-healing pause', async () => {
  const tmp = makeTmpDir();
  try {
    let hostState = 'BUSY';
    let healing = false;
    const evolver = new OvernightEvolver({
      dataDir: tmp,
      getHostState: () => hostState,
      isPeerHealingActive: () => healing,
      runRegressionTestsFn: async () => ({ ok: true, total: 5, pass: 5, fail: 0, durationMs: 10 })
    });

    const busySkip = await evolver.runCycle({ force: false });
    assert.equal(busySkip.skipped, true);
    assert.match(busySkip.reason, /host_not_idle:BUSY/);

    hostState = 'GAMING';
    const gamingBlock = await evolver.runCycle({ force: true });
    assert.equal(gamingBlock.skipped, true);
    assert.match(gamingBlock.reason, /host_state_blocked:GAMING/);

    hostState = 'IDLE';
    healing = true;
    const healPause = await evolver.runCycle({ force: true });
    assert.equal(healPause.skipped, true);
    assert.equal(healPause.reason, 'peer_healing_active');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('OvernightEvolver triggers cooldown after 2 consecutive failures', async () => {
  const tmp = makeTmpDir();
  try {
    let now = 1_000_000;
    const evolver = new OvernightEvolver({
      dataDir: tmp,
      config: { consecutiveFailureThreshold: 2, cooldownMs: 60_000 },
      nowFn: () => now,
      getHostState: () => 'IDLE',
      runRegressionTestsFn: async () => ({ ok: false, total: 5, pass: 4, fail: 1, durationMs: 12, excerpt: 'boom' })
    });

    const r1 = await evolver.runCycle();
    assert.equal(r1.ok, true);
    assert.equal(r1.cycle.ok, false);
    assert.equal(evolver.stats.consecutiveFailures, 1);
    assert.equal(evolver.stats.cooldownUntil, 0);

    const r2 = await evolver.runCycle();
    assert.equal(r2.cycle.ok, false);
    assert.equal(evolver.stats.consecutiveFailures, 2);
    assert.equal(evolver.stats.cooldownUntil, now + 60_000);

    now += 10_000;
    const r3 = await evolver.runCycle();
    assert.equal(r3.skipped, true);
    assert.equal(r3.reason, 'cooldown_active');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('OvernightEvolver rejects unsafe proposals, anonymizes & publishes safe insights, and builds Vietnamese morning report', async () => {
  const tmp = makeTmpDir();
  try {
    const published = [];
    const traces = [];
    const evolver = new OvernightEvolver({
      dataDir: tmp,
      getHostState: () => 'IDLE',
      collectSnapshotFn: async () => ({
        version: '5.25.173',
        onlineNodes: 2,
        driftedNodes: 0,
        freeRamGb: 48,
        activeIncidents: 0
      }),
      runRegressionTestsFn: async () => ({ ok: true, total: 20, pass: 20, fail: 0, durationMs: 150 }),
      enqueueTraceFn: (t) => traces.push(t),
      reflectWithLocalAiFn: async () => ([
        {
          id: 'p-unsafe',
          type: 'routing_rule',
          title: 'Disable auth guard',
          summary: 'Modify src/auth.mjs and run rm -rf /data',
          max_steps: 2
        },
        {
          id: 'p-safe',
          type: 'skill_draft',
          title: 'Cache warm routing from 192.168.34.191',
          summary: 'Prefer GPU node with free VRAM under /home/tun/TunLink',
          max_steps: 3
        }
      ]),
      publishAllianceKnowledgeFn: async (entry) => {
        published.push(entry);
        return { ok: true };
      }
    });

    const out = await evolver.runCycle({ reason: 'test' });
    assert.equal(out.ok, true);
    assert.equal(out.cycle.ok, true);
    assert.equal(out.cycle.proposals.length, 1);
    assert.equal(out.cycle.rejectedProposals, 1);
    assert.equal(out.cycle.alliancePublished, true);
    assert.equal(traces.length, 1);
    assert.equal(published.length, 1);
    assert.ok(!published[0].title.includes('192.168.34.191'));
    assert.ok(!published[0].summary.includes('/home/tun/TunLink'));

    const report = evolver.buildMorningReport();
    assert.equal(report.ok, true);
    assert.match(report.markdown, /Báo cáo giám sát & tự tiến hóa TunLink/);
    assert.match(report.markdown, /1\/1 PASS/);
    assert.match(report.markdown, /5\.25\.173/);
    assert.match(report.markdown, /Đề xuất mới nhất/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Dashboard UI wires #card-overnight-supervision and overnight status endpoints', () => {
  const html = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  const js = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
  assert.match(html, /id="card-overnight-supervision"/);
  assert.match(html, /id="btn-ov-run"/);
  assert.match(html, /id="btn-ov-report"/);
  assert.match(js, /\/api\/evolve\/overnight\/status/);
  assert.match(js, /\/api\/evolve\/overnight\/report/);
  assert.match(js, /\/api\/swarm\/peer-healer/);
});

test('OvernightEvolver hard-blocks even force=true when disk usage hits 80% cap', async () => {
  const tmp = makeTmpDir();
  try {
    const evolver = new OvernightEvolver({
      dataDir: tmp,
      getHostState: () => 'IDLE',
      checkDiskGuardFn: () => ({
        allowed: false,
        maxUsedPercent: 80,
        blockedBy: [{ path: '/', usedPercent: 82.5 }],
        reason: 'disk full >= 80%'
      }),
      runRegressionTestsFn: async () => ({ ok: true, total: 5, pass: 5, fail: 0, durationMs: 10 })
    });

    const blocked = await evolver.runCycle({ force: true, reason: 'manual' });
    assert.equal(blocked.skipped, true);
    assert.equal(blocked.reason, 'disk_cap_exceeded:82.5%');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
