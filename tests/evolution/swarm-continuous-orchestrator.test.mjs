import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  resolveBrainNodes,
  selectDiscoveryBatch,
  parseDiscoveredIssuesJson,
  SwarmContinuousOrchestrator
} from '../../src/evolution/swarm-continuous-orchestrator.mjs';

test('resolveBrainNodes filters out android/mobile and ranks preferred/splash/omlx nodes', () => {
  const nodes = [
    { nodeId: 'm1', deviceType: 'mobile', online: true, models: ['splash-35b'] },
    { nodeId: 'b1', deviceType: 'desktop', online: true, splashAvailable: true, models: ['splash-35b'], vramGb: 24 },
    { nodeId: 'b2', deviceType: 'desktop', online: true, ollamaAvailable: true, models: ['llama3'], vramGb: 16 },
    { nodeId: 'b3', deviceType: 'desktop', online: false, splashAvailable: true, models: ['splash-35b'] }
  ];
  const resolved = resolveBrainNodes(nodes, ['b2']);
  assert.ok(Array.isArray(resolved));
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].nodeId, 'b2');
});

test('resolveBrainNodes falls back to top scoring nodes when no preferred match', () => {
  const nodes = [
    { nodeId: 'b1', deviceType: 'desktop', online: true, splashAvailable: true, models: ['splash-35b'], vramGb: 24 },
    { nodeId: 'b2', deviceType: 'desktop', online: true, ollamaAvailable: true, models: ['llama3'], vramGb: 8 }
  ];
  const resolved = resolveBrainNodes(nodes, ['nonexistent']);
  assert.ok(resolved.length > 0);
  assert.equal(resolved[0].nodeId, 'b1');
});

test('selectDiscoveryBatch handles non-existent or empty paths gracefully', () => {
  const res = selectDiscoveryBatch('/non/existent/path/xyz123', 0, 6);
  assert.deepEqual(res, { files: [], nextCursor: 0, totalFiles: 0 });
});

test('parseDiscoveredIssuesJson filters out layer 1 frozen files and sanitizes output', () => {
  const raw = '```json\n[{"file":"src/auth.mjs","message":"layer 1 touch"}, {"file":"src/routes/ui.mjs","message":"fix button click","priority":"P1","line":10}]\n```';
  const issues = parseDiscoveredIssuesJson(raw, ['src/routes/ui.mjs']);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].file, 'src/routes/ui.mjs');
  assert.equal(issues[0].priority, 'P1');
  assert.ok(issues[0].fingerprint);
});

test('SwarmContinuousOrchestrator pause and status methods function correctly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-test-'));
  try {
    const orch = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
    const initialStatus = orch.getStatus();
    assert.equal(initialStatus.ok, true);
    assert.equal(initialStatus.running, false);

    const pauseRes = orch.pause();
    assert.equal(pauseRes.ok, true);
    assert.equal(pauseRes.paused, true);
    assert.equal(pauseRes.status.currentPhase, 'paused');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SwarmContinuousOrchestrator handles HEALTH_MONITOR_FAIL and peer-not-found gracefully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-peer-'));
  try {
    const orchestrator = new SwarmContinuousOrchestrator({
      dataDir: tmpDir,
      rootDir: tmpDir,
      getConfig: () => ({ nodeId: 'hub-1', nodeName: 'Hub One' }),
      getLinkedNodes: () => [{ nodeId: 'offline-node', online: false, platform: 'linux', deviceType: 'server' }],
      sleepFn: async () => {}
    });
    const res = await orchestrator.start24x7({ maxCycles: 1, runTests: false });
    assert.equal(res.ok, true);
    const status = orchestrator.getStatus();
    assert.equal(status.stats.cyclesCompleted, 1);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
