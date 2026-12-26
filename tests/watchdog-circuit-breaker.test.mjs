import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshWatchdog } from '../src/watchdog.mjs';

test('MeshWatchdog circuit breaker blocks restart loops after maxHealAttempts within window', async () => {
  let tunnelRestarts = 0;
  const incidents = [];
  const wd = new MeshWatchdog({
    getConfig: () => ({ nodeId: 'n1', nodeName: 'TestPC', preferredLocalEngine: 'auto' }),
    getLinkedNodes: () => [],
    peerAuthHeaders: () => ({}),
    getBusyState: () => ({ busy: false }),
    clearHungBusyState: () => {},
    getTunnelStatus: () => ({ status: 'running' }),
    restartTunnel: async () => {
      tunnelRestarts += 1;
      return { ok: true, message: 'restarted' };
    },
    restartTunLink: () => {},
    onIncident: (inc) => incidents.push(inc),
    maxHealAttempts: 3,
    healWindowMs: 60_000
  });
  wd.saveDisk = () => {};

  for (let i = 0; i < 3; i += 1) {
    const r = await wd.executeLocalHealAction('restart-tunnel', 'peer-test');
    assert.equal(r.ok, true);
    assert.equal(Boolean(r.circuitOpen), false);
  }
  assert.equal(tunnelRestarts, 3);

  const blocked = await wd.executeLocalHealAction('restart-tunnel', 'peer-test');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.circuitOpen, true);
  assert.equal(blocked.skipped, true);
  assert.equal(tunnelRestarts, 3);
  assert.ok(incidents.some((x) => /circuit breaker/i.test(x.action)));

  // Different action is independent
  const cleared = await wd.executeLocalHealAction('clear-hung-tasks', 'local');
  assert.equal(cleared.ok, true);

  // Explicit manual force bypasses circuit breaker
  const forced = await wd.executeLocalHealAction('restart-tunnel', 'manual', { force: true });
  assert.equal(forced.ok, true);
  assert.equal(tunnelRestarts, 4);

  // Sliding window expiry allows healing again
  const futureGate = wd.canRunHealAction('restart-tunnel', { nowMs: Date.now() + 61_000 });
  assert.equal(futureGate.allowed, true);
  assert.equal(futureGate.recentCount, 0);

  // Future clock-skew timestamps (>60s ahead) are pruned so breaker cannot lock permanently
  const baseNow = Date.now();
  wd.recordHealAction('restart-ollama', baseNow + 120_000);
  wd.recordHealAction('restart-ollama', baseNow + 130_000);
  wd.recordHealAction('restart-ollama', baseNow + 140_000);
  const skewSnap = wd.getCircuitBreakerSnapshot(baseNow);
  assert.equal(skewSnap.actions['restart-ollama'].open, false);
  assert.equal(skewSnap.actions['restart-ollama'].recentCount, 0);
});
