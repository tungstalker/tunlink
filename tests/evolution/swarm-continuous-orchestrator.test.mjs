import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  SwarmContinuousOrchestrator,
  resolveBrainNodes,
  selectDiscoveryBatch,
  parseDiscoveredIssuesJson,
  SWARM_24X7_STATE_FILENAME
} from '../../src/evolution/swarm-continuous-orchestrator.mjs';

test('resolveBrainNodes - filters out android and mobile devices, sorts by preference and score', () => {
  const nodes = [
    { nodeId: 'mobile-1', platform: 'android', online: true, models: ['model-a'] },
    { nodeId: 'node-b', platform: 'darwin', online: true, splashAvailable: true, splashModels: ['splash-35b'], vramGb: 24 },
    { nodeId: 'node-a', platform: 'darwin', online: true, ollamaAvailable: true, models: ['llama3'], vramGb: 16 },
    { nodeId: 'offline-node', platform: 'darwin', online: false, splashAvailable: true, splashModels: ['splash-35b'] }
  ];

  const resolved = resolveBrainNodes(nodes, ['node-a']);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].nodeId, 'node-a');
});

test('resolveBrainNodes - falls back to top scored nodes when no preferences match', () => {
  const nodes = [
    { nodeId: 'node-1', platform: 'darwin', online: true, ollamaAvailable: true, models: ['llama3'], vramGb: 8 },
    { nodeId: 'node-2', platform: 'darwin', online: true, splashAvailable: true, splashModels: ['splash-35b'], vramGb: 24 }
  ];

  const resolved = resolveBrainNodes(nodes, ['missing-pref']);
  assert.ok(resolved.length > 0);
  assert.equal(resolved[0].nodeId, 'node-2');
});

test('selectDiscoveryBatch - handles non-existent or empty paths gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-'));
  const res = selectDiscoveryBatch(path.join(tmpDir, 'nonexistent'), 0, 6);
  assert.deepEqual(res, { files: [], nextCursor: 0, totalFiles: 0 });
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('parseDiscoveredIssuesJson - extracts valid issues and filters Layer 1 / forbidden files', () => {
  const rawReply = '```json\n[{"file": "src/auth.mjs", "message": "layer1 should be ignored"}, {"file": "src/evolution/valid-file.mjs", "message": "fix bug here", "priority": "P1"}]\n```';
  const issues = parseDiscoveredIssuesJson(rawReply, ['src/evolution/valid-file.mjs']);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].file, 'src/evolution/valid-file.mjs');
  assert.equal(issues[0].priority, 'P1');
  assert.ok(issues[0].fingerprint);
});

test('SwarmContinuousOrchestrator - getStatus, pause, and start24x7 error handling', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-state-'));
  const orchestrator = new SwarmContinuousOrchestrator({
    dataDir: tmpDir,
    rootDir: tmpDir
  });

  const status = orchestrator.getStatus();
  assert.equal(status.ok, true);
  assert.equal(status.running, false);

  const pauseRes = orchestrator.pause();
  assert.equal(pauseRes.paused, true);

  const startRes = await orchestrator.start24x7({ projectPath: path.join(tmpDir, 'missing-proj') });
  assert.equal(startRes.ok, false);
  assert.equal(startRes.code, 'PROJECT_PATH_MISSING');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('SwarmContinuousOrchestrator - start24x7 with valid project path and mock nodes runs successfully', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-run-'));
  const orchestrator = new SwarmContinuousOrchestrator({
    dataDir: tmpDir,
    rootDir: tmpDir,
    maxCycles: 1,
    sleepFn: () => {},
    getLinkedNodes: () => [
      { nodeId: 'node-1', platform: 'darwin', online: true, ollamaAvailable: true, models: ['llama3'] }
    ],
    getConfig: () => ({ nodeId: 'hub-1', nodeName: 'Hub' }),
    healQueue: {
      rescanProjectAsync: async () => {},
      getNextPendingItems: () => []
    }
  });

  const res = await orchestrator.start24x7({ projectPath: tmpDir, maxCycles: 1 });
  assert.equal(res.ok, true);
  assert.equal(res.stopReason, 'MAX_CYCLES_REACHED');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('parseDiscoveredIssuesJson - handles empty input and malformed json gracefully', () => {
  assert.deepEqual(parseDiscoveredIssuesJson('', []), []);
  assert.deepEqual(parseDiscoveredIssuesJson('not json at all', []), []);
});
