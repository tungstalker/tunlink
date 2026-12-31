import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { SwarmContinuousOrchestrator, SWARM_24X7_STATE_FILENAME, resolveBrainNodes, selectDiscoveryBatch, parseDiscoveredIssuesJson } from '../../src/evolution/swarm-continuous-orchestrator.mjs';

test('SwarmContinuousOrchestrator edge cases and unit tests', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-test-'));
  
  await t.test('1. resolveBrainNodes filters and scores correctly', () => {
    const nodes = [
      { nodeId: 'node-android', platform: 'android', online: true },
      { nodeId: 'node-offline', online: false },
      { nodeId: 'node-splash', splashAvailable: true, splashModels: ['splash-35b'], vramGb: 24, online: true },
      { nodeId: 'node-ollama', ollamaAvailable: true, models: ['llama3'], vramGb: 8, online: true }
    ];
    const resolved = resolveBrainNodes(nodes, ['node-splash']);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].nodeId, 'node-splash');
    assert.equal(resolved[0].engine, 'splash');
  });

  await t.test('2. selectDiscoveryBatch handles empty or invalid paths gracefully', () => {
    const batch = selectDiscoveryBatch(path.join(tmpDir, 'nonexistent'), 0, 5);
    assert.deepEqual(batch, { files: [], nextCursor: 0, totalFiles: 0 });
  });

  await t.test('3. parseDiscoveredIssuesJson parses valid JSON and filters invalid files', () => {
    const raw = '```json\n[{"file":"src/routes/foo.mjs","line":10,"message":"Fix bug","priority":"P1"}, {"file":"src/auth.mjs","line":1,"message":"Frozen touch"}]\n```';
    const issues = parseDiscoveredIssuesJson(raw, ['src/routes/foo.mjs']);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].file, 'src/routes/foo.mjs');
    assert.equal(issues[0].priority, 'P1');
  });

  await t.test('4. State recovery handles missing, empty, or corrupt state file', () => {
    const storePath = path.join(tmpDir, SWARM_24X7_STATE_FILENAME);
    fs.writeFileSync(storePath, '{ invalid json');
    
    const orchestrator = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
    const status = orchestrator.getStatus();
    assert.equal(status.running, false);
    assert.equal(status.version, 1);
  });

  await t.test('5. Pause stops active sleep and sets paused state', () => {
    const orchestrator = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
    orchestrator.state.running = true;
    const res = orchestrator.pause();
    assert.equal(res.paused, true);
    assert.equal(orchestrator.state.running, false);
    assert.equal(orchestrator.state.currentPhase, 'paused');
  });

  await t.test('6. start24x7 rejects missing project path', async () => {
    const orchestrator = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: path.join(tmpDir, 'missing') });
    const res = await orchestrator.start24x7({ projectPath: path.join(tmpDir, 'missing') });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PROJECT_PATH_MISSING');
  });

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
});
