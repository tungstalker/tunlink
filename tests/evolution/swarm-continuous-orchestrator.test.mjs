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

test('resolveBrainNodes filters android/mobile and ranks preferred nodes', () => {
  const nodes = [
    { nodeId: 'node-android', nodeName: 'Android Phone', platform: 'android', online: true },
    { nodeId: 'node-minipc', nodeName: 'Splash Mini', platform: 'darwin', online: true, splashAvailable: true, model: 'llama3:8b' },
    { nodeId: 'node-offline', nodeName: 'Offline Box', platform: 'linux', online: false, splashAvailable: true }
  ];
  const resolved = resolveBrainNodes(nodes, ['node-minipc']);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].nodeId, 'node-minipc');
});

test('selectDiscoveryBatch honors cursor and batchSize with safety bounds', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-'));
  const srcDir = path.join(tmpDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'a.mjs'), 'export const a = 1;', 'utf8');
  fs.writeFileSync(path.join(srcDir, 'b.mjs'), 'export const b = 2;', 'utf8');

  const batch = selectDiscoveryBatch(tmpDir, 0, 1);
  assert.equal(batch.files.length, 1);
  assert.equal(batch.nextCursor, 1);
  assert.equal(batch.totalFiles, 2);

  // Test cursor wrap-around and edge case parameters
  const batch2 = selectDiscoveryBatch(tmpDir, 999, -5);
  assert.ok(batch2.files.length > 0);
});

test('parseDiscoveredIssuesJson extracts and sanitizes valid issue structures', () => {
  const raw = '```json\n[{"file": "src/evolution/custom-modules.mjs", "message": "Null dereference risk", "priority": "P1", "line": 15}]\n```';
  const issues = parseDiscoveredIssuesJson(raw, ['src/evolution/custom-modules.mjs']);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].priority, 'P1');
  assert.equal(issues[0].file, 'src/evolution/custom-modules.mjs');
  assert.ok(issues[0].fingerprint);
});

test('SwarmContinuousOrchestrator pause and load/save state work robustly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-state-'));
  const orchestrator = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
  assert.equal(orchestrator.state.running, false);
  
  const statusBefore = orchestrator.getStatus();
  assert.equal(statusBefore.ok, true);

  const paused = orchestrator.pause();
  assert.equal(paused.paused, true);
  assert.equal(orchestrator.state.currentPhase, 'paused');

  // Reload from state file
  const orchestrator2 = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
  assert.equal(orchestrator2.state.paused, true);
});
