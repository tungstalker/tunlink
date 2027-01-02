import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PEER_HEAL_STAGES,
  selectRescuerPeers,
  compareSemver,
  SwarmPeerHealer
} from '../src/swarm-peer-healer.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-peer-healer-'));
}

test('PEER_HEAL_STAGES and selectRescuerPeers prioritize healthy desktop/GPU/self peers', () => {
  assert.deepEqual(PEER_HEAL_STAGES, [
    'probe_health',
    'heal_runtime',
    'heal_service_or_update',
    'diagnose_and_escalate'
  ]);
  const peers = [
    { nodeId: 'failed-1', nodeName: 'Broken', online: true, isSelf: false, platform: 'linux', vram_free: 24000 },
    { nodeId: 'offline-1', nodeName: 'Offline', online: false, platform: 'linux', vram_free: 24000 },
    { nodeId: 'phone-1', nodeName: 'Phone', online: true, platform: 'android', deviceType: 'mobile' },
    { nodeId: 'gpu-1', nodeName: 'GPU Desk', online: true, platform: 'linux', vram_free: 12000 },
    { nodeId: 'self-1', nodeName: 'Self', online: true, isSelf: true, platform: 'linux', vram_free: 8000 }
  ];
  const rescuers = selectRescuerPeers('failed-1', peers);
  assert.deepEqual(rescuers.map((p) => p.nodeId), ['self-1', 'gpu-1', 'phone-1']);
});

test('SwarmPeerHealer recovers node in Stage 2 (heal_runtime) and clears healing priority', async () => {
  const tmp = makeTmpDir();
  try {
    let probeCount = 0;
    const actionsCalled = [];
    let wasPriorityActiveDuringHeal = false;

    const healer = new SwarmPeerHealer({
      dataDir: tmp,
      getPeersFn: async () => [
        { nodeId: 'self', nodeName: 'Self', online: true, isSelf: true, platform: 'linux' },
        { nodeId: 'node-b', nodeName: 'Node B', online: false, platform: 'linux' }
      ],
      probeNodeFn: async () => {
        probeCount += 1;
        // Fail Stage 1 initial probe, pass Stage 2 reprobe after heal_runtime.
        return probeCount >= 2 ? { ok: true } : { ok: false, error: 'ollama_hung' };
      },
      runRemoteActionFn: async (nodeId, action) => {
        if (healer.isHealingPriorityActive()) wasPriorityActiveDuringHeal = true;
        actionsCalled.push(`${nodeId}:${action}`);
        return { ok: true };
      }
    });

    const res = await healer.reportNodeFailure({
      nodeId: 'node-b',
      nodeName: 'Node B',
      reason: 'LEASE_EXPIRED',
      taskId: 'task-123'
    });

    assert.equal(res.ok, true);
    assert.equal(res.recovered, true);
    assert.equal(res.incident.recoveredStage, 'heal_runtime');
    assert.equal(wasPriorityActiveDuringHeal, true);
    assert.equal(healer.isHealingPriorityActive(), false);
    assert.deepEqual(actionsCalled, [
      'node-b:sleep_runtimes',
      'node-b:start_ollama',
      'node-b:clear_hung_busy'
    ]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SwarmPeerHealer Stage 4 blocks unsafe AI suggestion via safety guard and alerts Telegram', async () => {
  const tmp = makeTmpDir();
  try {
    const alerts = [];
    const healer = new SwarmPeerHealer({
      dataDir: tmp,
      getPeersFn: async () => [{ nodeId: 'self', online: true, isSelf: true, platform: 'linux' }],
      probeNodeFn: async () => ({ ok: false, error: 'unreachable' }),
      runRemoteActionFn: async () => ({ ok: false, error: 'unreachable' }),
      diagnoseWithAiFn: async () => ({ suggestion: 'Try running rm -rf /data to reset the node' }),
      notifyTelegramFn: async (msg) => { alerts.push(msg); }
    });

    const res = await healer.reportNodeFailure({
      nodeId: 'node-c',
      nodeName: 'Node C',
      reason: 'WS_DISCONNECTED',
      errorLog: 'ECONNREFUSED'
    });

    assert.equal(res.ok, true);
    assert.equal(res.recovered, false);
    assert.equal(res.escalated, true);
    assert.equal(res.incident.status, 'needs_human_intervention');
    assert.ok(res.incident.blockedViolations.length > 0);
    assert.ok(res.incident.diagnosis.includes('BLOCKED BY TUNLINK SAFETY GUARD'));
    assert.equal(alerts.length, 1);
    assert.ok(!alerts[0].includes('rm -rf'));
    assert.equal(healer.stats.blockedUnsafeSuggestions, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SwarmPeerHealer deduplicates within cooldown and resolves cleanly on peer reconnection', async () => {
  const tmp = makeTmpDir();
  try {
    let now = 1_000_000;
    let probeCalls = 0;
    const healer = new SwarmPeerHealer({
      dataDir: tmp,
      config: { retryCooldownMs: 30_000 },
      nowFn: () => now,
      probeNodeFn: async () => {
        probeCalls += 1;
        return { ok: false, error: 'still_down' };
      },
      runRemoteActionFn: async () => ({ ok: false, error: 'still_down' }),
      notifyTelegramFn: async () => {}
    });

    const first = await healer.reportNodeFailure({ nodeId: 'node-d', reason: 'timeout' });
    assert.equal(first.escalated, true);
    const afterFirst = probeCalls;

    now += 5_000; // within cooldown
    const second = await healer.reportNodeFailure({ nodeId: 'node-d', reason: 'timeout_again' });
    assert.equal(second.deduplicated, true);
    assert.equal(probeCalls, afterFirst);

    const resolved = healer.resolveIncident('node-d', { by: 'peer_reconnected' });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.resolved, true);
    assert.equal(resolved.incident.resolvedBy, 'peer_reconnected');
    assert.equal(healer.getActiveIncidents().length, 0);
    assert.equal(healer.isHealingPriorityActive(), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SwarmPeerHealer reportLocalAiError self-heals or broadcasts SOS to peers, and handleIncomingSos triggers P0 rescue', async () => {
  const tmp = makeTmpDir();
  try {
    const sosSent = [];
    const actions = [];
    const healer = new SwarmPeerHealer({
      dataDir: tmp,
      getPeersFn: async () => [
        { nodeId: 'node-a', online: true, isSelf: true, platform: 'linux' },
        { nodeId: 'node-b', online: true, isSelf: false, platform: 'linux' }
      ],
      probeNodeFn: async (id) => (id === 'node-a' ? { ok: false, error: 'cuda_oom' } : { ok: true }),
      runRemoteActionFn: async (id, action) => {
        actions.push(`${id}:${action}`);
        return { ok: true };
      },
      broadcastSosFn: async (payload) => {
        sosSent.push(payload);
        return { sent: 1 };
      },
      notifyTelegramFn: async () => {}
    });

    const rep = await healer.reportLocalAiError({
      nodeId: 'node-a',
      nodeName: 'Node A',
      reason: 'LOCAL_AI_OOM_OR_ERROR',
      errorLog: 'CUDA error: out of memory',
      model: 'qwen2.5-coder:7b'
    });
    assert.equal(rep.ok, true);
    assert.equal(rep.selfHealed, false);
    assert.equal(rep.sosSent, 1);
    assert.equal(sosSent.length, 1);
    assert.equal(sosSent[0].failedNodeId, 'node-a');
    assert.ok(actions.includes('node-a:sleep_runtimes'));
    assert.ok(actions.includes('node-a:start_ollama'));

    const inc = await healer.handleIncomingSos({
      fromNodeId: 'node-b',
      failedNodeId: 'node-b',
      failedNodeName: 'Node B',
      reason: 'LOCAL_AI_OOM_OR_ERROR',
      errorLog: 'OOM'
    });
    assert.equal(inc.ok, true);
    assert.equal(inc.recovered, true);
    assert.equal(healer.stats.sosReceived, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compareSemver and maybeNudgeVersionDrift trigger clear_hung_busy + check_ota_update with cooldown', async () => {
  assert.equal(compareSemver('5.25.168', '5.25.172'), -1);
  assert.equal(compareSemver('5.25.172', '5.25.172'), 0);
  assert.equal(compareSemver('5.26.0', '5.25.172'), 1);

  const tmp = makeTmpDir();
  try {
    let now = 2_000_000;
    const actions = [];
    const healer = new SwarmPeerHealer({
      dataDir: tmp,
      nowFn: () => now,
      getSelfVersionFn: () => '5.25.172',
      runRemoteActionFn: async (id, action) => {
        actions.push(`${id}:${action}`);
        return { ok: true };
      }
    });

    const upToDate = await healer.maybeNudgeVersionDrift('node-ok', { ok: true, version: '5.25.172', updaterStatus: 'up-to-date' });
    assert.equal(upToDate.nudged, false);

    const drifted = await healer.maybeNudgeVersionDrift('node-hub', { ok: true, version: '5.25.168', updaterStatus: 'update-available' });
    assert.equal(drifted.nudged, true);
    assert.equal(drifted.isBehind, true);
    assert.equal(healer.stats.driftNudges, 1);

    // Wait briefly for non-blocking action chain.
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(actions, ['node-hub:clear_hung_busy', 'node-hub:check_ota_update']);

    // Within 15m cooldown -> skipped.
    now += 60_000;
    const throttled = await healer.maybeNudgeVersionDrift('node-hub', { ok: true, version: '5.25.168', updaterStatus: 'update-available' });
    assert.equal(throttled.nudged, false);
    assert.equal(throttled.reason, 'cooldown');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SwarmPeerHealer skips mobile peers and hub-relay peer_not_found false positives while pruning stale incidents', async () => {
  const tmp = makeTmpDir();
  try {
    // Seed a stale mobile peer_not_found incident on disk
    fs.writeFileSync(
      path.join(tmp, 'swarm-peer-healer.json'),
      JSON.stringify({
        activeIncidents: [
          { id: 'heal-mob', nodeId: 'node-mob-abc', nodeName: 'Phone', reason: 'HEALTH_MONITOR_FAIL (peer_not_found)', status: 'needs_human_intervention', attempts: 3 },
          { id: 'heal-relay', nodeId: 'node-mac-123', nodeName: 'Mac', reason: 'HEALTH_MONITOR_FAIL (peer_not_found)', status: 'needs_human_intervention', attempts: 3 }
        ],
        history: [],
        stats: {}
      })
    );

    const probed = [];
    const failedReports = [];
    const healer = new SwarmPeerHealer({
      dataDir: tmp,
      getPeersFn: async () => [
        { nodeId: 'node-mob-abc', nodeName: 'Phone', platform: 'android', online: true },
        { nodeId: 'node-mac-123', nodeName: 'Mac', platform: 'darwin', routeType: 'hub-relay', online: true },
        { nodeId: 'node-lan-bad', nodeName: 'BadLan', platform: 'linux', routeType: 'lan', online: true }
      ],
      probeNodeFn: async (id) => {
        probed.push(id);
        if (id === 'node-mac-123') return { ok: false, error: 'peer_not_found' };
        return { ok: false, error: 'probe_timeout' };
      }
    });

    // Stale mobile peer_not_found was pruned on load
    assert.equal(healer.activeIncidents.has('node-mob-abc'), false);
    // Direct report for mobile peer_not_found is skipped
    const skipRes = await healer.reportNodeFailure({ nodeId: 'node-mob-999', reason: 'HEALTH_MONITOR_FAIL (peer_not_found)' });
    assert.equal(skipRes.skipped, true);

    const origReport = healer.reportNodeFailure.bind(healer);
    healer.reportNodeFailure = async (args) => {
      failedReports.push(args);
      return { ok: true };
    };

    healer.startHealthMonitor(10_000);
    // Invoke monitor tick logic directly by waiting briefly via a short monkey-patched check? Better: test with fast internal interval!
    healer.stopHealthMonitor();

    // Re-run with a tiny stubbed setInterval so test finishes in <20ms
    const origSetInterval = globalThis.setInterval;
    let tickFn = null;
    globalThis.setInterval = (fn) => {
      tickFn = fn;
      return { unref() {} };
    };
    try {
      healer.startHealthMonitor(45_000);
      await tickFn();
      await tickFn();
    } finally {
      globalThis.setInterval = origSetInterval;
      healer.stopHealthMonitor();
    }

    assert.equal(probed.includes('node-mob-abc'), false);
    assert.equal(healer.activeIncidents.has('node-mac-123'), false);
    assert.equal(failedReports.length, 1);
    assert.equal(failedReports[0].nodeId, 'node-lan-bad');
    assert.match(failedReports[0].reason, /probe_timeout/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
