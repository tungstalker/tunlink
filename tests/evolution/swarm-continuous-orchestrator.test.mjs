import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  resolveBrainNodes,
  selectDiscoveryBatch,
  parseDiscoveredIssuesJson,
  SwarmContinuousOrchestrator,
  SWARM_24X7_STATE_FILENAME
} from '../../src/evolution/swarm-continuous-orchestrator.mjs';

test('resolveBrainNodes filters mobile and offline nodes, prioritizes and scores correctly', () => {
  const nodes = [
    { nodeId: 'node-android', online: true, platform: 'android', deviceType: 'mobile', splashModels: ['splash-35b'] },
    { nodeId: 'node-offline', online: false, splashModels: ['splash-35b'] },
    { nodeId: 'node-low', online: true, ollamaAvailable: true, models: ['llama3'] },
    { nodeId: 'node-high', online: true, splashAvailable: true, splashModels: ['splash-35b'], vramGb: 24 }
  ];

  const resolved = resolveBrainNodes(nodes, ['node-low']);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].nodeId, 'node-low');

  const resolvedAuto = resolveBrainNodes(nodes, []);
  assert.ok(resolvedAuto.length > 0);
  assert.equal(resolvedAuto[0].nodeId, 'node-high');
});

test('selectDiscoveryBatch walks files and respects skip dirs and layer 1 filters', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'app.mjs'), 'export const x = 1;', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'src', 'auth.mjs'), 'export const frozen = true;', 'utf8'); // Layer 1, should be skipped
    fs.writeFileSync(path.join(tmpDir, 'src', 'app.test.mjs'), 'test()', 'utf8'); // test file, should be skipped

    const batch = selectDiscoveryBatch(tmpDir, 0, 10);
    assert.ok(Array.isArray(batch.files));
    assert.ok(batch.files.includes('src/app.mjs'));
    assert.equal(batch.files.includes('src/auth.mjs'), false);
    assert.equal(batch.files.includes('src/app.test.mjs'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseDiscoveredIssuesJson parses LLM output safely and filters invalid files', () => {
  const raw = '```json\n[{"priority":"P1","category":"ai_audit","file":"src/app.mjs","line":10,"symbol":"foo","message":"bug here"},{"file":"src/auth.mjs","message":"layer1 touch"}]\n```';
  const issues = parseDiscoveredIssuesJson(raw, ['src/app.mjs']);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].file, 'src/app.mjs');
  assert.equal(issues[0].priority, 'P1');
});

test('SwarmContinuousOrchestrator load, status and pause behavior', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-orchestrator-'));
  try {
    const orchestrator = new SwarmContinuousOrchestrator({
      dataDir: tmpDir,
      rootDir: tmpDir,
      getConfig: () => ({})
    });

    const status = orchestrator.getStatus();
    assert.equal(status.ok, true);
    assert.equal(status.running, false);

    const paused = orchestrator.pause();
    assert.equal(paused.paused, true);
    assert.equal(paused.status.running, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
