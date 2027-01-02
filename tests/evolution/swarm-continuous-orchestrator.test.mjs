import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { SwarmContinuousOrchestrator, SWARM_24X7_STATE_FILENAME, resolveBrainNodes, parseDiscoveredIssuesJson } from '../../src/evolution/swarm-continuous-orchestrator.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tempDir = path.join(__dirname, '.temp');

test.before(() => {
  if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir);
});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('SwarmContinuousOrchestrator initializes with default state', () => {
  const orch = new SwarmContinuousOrchestrator({ dataDir: tempDir });
  const state = orch.getStatus();
  assert.strictEqual(state.version, 1);
  assert.strictEqual(state.running, false);
  assert.strictEqual(state.paused, false);
  assert.strictEqual(state.currentPhase, 'idle');
});

test('SwarmContinuousOrchestrator loads existing state from disk', () => {
  const statePath = path.join(tempDir, SWARM_24X7_STATE_FILENAME);
  const existingState = { version: 1, running: true, projectPath: '/test', stats: { discovered: 5 } };
  fs.writeFileSync(statePath, JSON.stringify(existingState));
  const orch = new SwarmContinuousOrchestrator({ dataDir: tempDir });
  const loadedState = orch.getStatus();
  assert.strictEqual(loadedState.running, false); // Should reset running
  assert.strictEqual(loadedState.projectPath, '/test');
  assert.strictEqual(loadedState.stats.discovered, 5);
});

test('SwarmContinuousOrchestrator handles invalid state file gracefully', () => {
  const statePath = path.join(tempDir, SWARM_24X7_STATE_FILENAME);
  fs.writeFileSync(statePath, 'invalid json');
  const orch = new SwarmContinuousOrchestrator({ dataDir: tempDir });
  const state = orch.getStatus();
  assert.strictEqual(state.version, 1);
  assert.strictEqual(state.running, false);
});

test('pause() stops the orchestrator and persists state', () => {
  const orch = new SwarmContinuousOrchestrator({ dataDir: tempDir });
  orch.start24x7({ projectPath: '/test' });
  orch.pause();
  const state = orch.getStatus();
  assert.strictEqual(state.paused, true);
  assert.strictEqual(state.running, false);
  assert.strictEqual(state.currentPhase, 'paused');
  const savedState = JSON.parse(fs.readFileSync(path.join(tempDir, SWARM_24X7_STATE_FILENAME), 'utf8'));
  assert.strictEqual(savedState.paused, true);
});

test('resolveBrainNodes filters and ranks nodes correctly', () => {
  const nodes = [
    { nodeId: 'node-android', platform: 'android', online: true, models: ['35b'] },
    { nodeId: 'node-offline', online: false, models: ['35b'] },
    { nodeId: 'node-splash', online: true, splashAvailable: true, models: ['splash-35b'] },
    { nodeId: 'node-basic', online: true, models: ['small-7b'] }
  ];
  const resolved = resolveBrainNodes(nodes, ['node-basic']);
  assert.ok(Array.isArray(resolved));
  assert.strictEqual(resolved[0].nodeId, 'node-basic');
});

test('parseDiscoveredIssuesJson extracts valid issues and filters Layer 1', () => {
  const raw = JSON.stringify([
    { file: 'src/auth.mjs', message: 'Layer 1 bug', priority: 'P0' },
    { file: 'src/routes/ok.mjs', message: 'Fix route handler', priority: 'P1', line: 10, symbol: 'handleOk' }
  ]);
  const parsed = parseDiscoveredIssuesJson(raw, ['src/routes/ok.mjs']);
  assert.strictEqual(parsed.length, 1);
  assert.strictEqual(parsed[0].file, 'src/routes/ok.mjs');
  assert.strictEqual(parsed[0].priority, 'P1');
});

test('resolveBrainNodes filters and scores online nodes correctly', () => {
  const nodes = [
    { nodeId: 'node-1', online: true, splashAvailable: true, activeModel: 'splash-35b', vramGb: 24 },
    { nodeId: 'node-2', online: false, ollamaAvailable: true, activeModel: 'llama3' },
    { nodeId: 'node-3', online: true, deviceType: 'mobile', ollamaAvailable: true, activeModel: 'llama-mobile' },
    { nodeId: 'node-4', online: true, ollamaAvailable: true, activeModel: 'deepseek-coder' }
  ];
  const resolved = resolveBrainNodes(nodes, ['node-4']);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].nodeId, 'node-4');
});

test('SwarmContinuousOrchestrator initialization and pause work correctly', () => {
  const orchestrator = new SwarmContinuousOrchestrator({ dataDir: '', rootDir: '.' });
  const status = orchestrator.getStatus();
  assert.equal(status.ok, true);
  assert.equal(status.running, false);
  
  const pauseRes = orchestrator.pause();
  assert.equal(pauseRes.paused, true);
});

test('SwarmContinuousOrchestrator initialization and state', () => {
  const orchestrator = new SwarmContinuousOrchestrator({ rootDir: '/tmp/test' });
  const status = orchestrator.getStatus();
  assert.strictEqual(status.running, false);
  assert.strictEqual(status.paused, false);
  assert.strictEqual(status.currentPhase, 'idle');
});

test('SwarmContinuousOrchestrator pause functionality', () => {
  const orchestrator = new SwarmContinuousOrchestrator({ rootDir: '/tmp/test' });
  const result = orchestrator.pause();
  assert.strictEqual(result.paused, true);
  assert.strictEqual(orchestrator.state.paused, true);
  assert.strictEqual(orchestrator.state.stopReason, 'PAUSED_BY_USER');
});

test('SwarmContinuousOrchestrator handles empty input', () => {
  const orchestrator = new SwarmContinuousOrchestrator({ rootDir: '' });
  assert.ok(orchestrator);
  assert.strictEqual(orchestrator.state.projectPath, '');
});

test('SwarmContinuousOrchestrator initialization and state', () => {
  const orchestrator = new SwarmContinuousOrchestrator({ dataDir: '/tmp/test-swarm' });
  const status = orchestrator.getStatus();
  assert.strictEqual(status.running, false);
  assert.strictEqual(status.currentPhase, 'idle');
  assert.strictEqual(status.cycleCount, 0);
});

test('SwarmContinuousOrchestrator pause logic', () => {
  const orchestrator = new SwarmContinuousOrchestrator();
  orchestrator.state.running = true;
  orchestrator.state.currentPhase = 'work';
  const result = orchestrator.pause();
  assert.strictEqual(result.paused, true);
  assert.strictEqual(orchestrator.state.running, false);
  assert.strictEqual(orchestrator.state.currentPhase, 'paused');
  assert.strictEqual(orchestrator.state.stopReason, 'PAUSED_BY_USER');
});

test('SwarmContinuousOrchestrator handles invalid project path', async () => {
  const orchestrator = new SwarmContinuousOrchestrator();
  const result = await orchestrator.start24x7({ projectPath: '/non-existent-path-12345' });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, 'PROJECT_PATH_MISSING');
});

import os from 'node:os';
test('resolveBrainNodes filters and ranks correctly', () => {
  const nodes = [
    { nodeId: 'node-android', platform: 'android', online: true },
    { nodeId: 'node-mobile', deviceType: 'mobile', online: true },
    { nodeId: 'node-splash', splashAvailable: true, models: ['splash-35b'], online: true, vramGb: 24 },
    { nodeId: 'node-ollama', ollamaAvailable: true, models: ['llama3:8b'], online: true }
  ];
  const resolved = resolveBrainNodes(nodes, ['node-ollama']);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].nodeId, 'node-ollama');
});

test('parseDiscoveredIssuesJson extracts and sanitizes valid json issues', () => {
  const raw = '```json\n[{"file":"src/ui/app.mjs","line":10,"message":"Missing handler","priority":"P1"}]\n```';
  const issues = parseDiscoveredIssuesJson(raw, ['src/ui/app.mjs']);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].file, 'src/ui/app.mjs');
  assert.equal(issues[0].priority, 'P1');
});

test('SwarmContinuousOrchestrator handles empty config and initialization gracefully', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-test-'));
  const orch = new SwarmContinuousOrchestrator({
    dataDir: tmp,
    rootDir: tmp,
    getConfig: () => ({ nodeId: 'hub-1' }),
    getLinkedNodes: () => [],
    sleepFn: async (ms) => {}
  });

  const status = orch.getStatus();
  assert.equal(status.ok, true);
  assert.equal(status.running, false);

  const pauseRes = orch.pause();
  assert.equal(pauseRes.paused, true);

  // Test start with non-existent path returns failure gracefully
  const startRes = await orch.start24x7({ projectPath: path.join(tmp, 'non-existent') });
  assert.equal(startRes.ok, false);
  assert.equal(startRes.code, 'PROJECT_PATH_MISSING');
});

test('SwarmContinuousOrchestrator should handle undefined or null state configurations gracefully', async () => {
  const tmpDir = path.join(os.tmpdir(), 'tunlink-swarm-state-' + Date.now());
  fs.mkdirSync(tmpDir, { recursive: true });
  const stateFile = path.join(tmpDir, 'swarm-24x7-state.json');
  fs.writeFileSync(stateFile, '', 'utf8');
  const orch = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
  assert.strictEqual(orch.state.running, false);
  assert.strictEqual(orch.state.cycleCount, 0);

  fs.writeFileSync(stateFile, 'null', 'utf8');
  const orch2 = new SwarmContinuousOrchestrator({ dataDir: tmpDir, rootDir: tmpDir });
  assert.strictEqual(orch2.state.running, false);
  assert.strictEqual(orch2.state.cycleCount, 0);

  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

test('SwarmContinuousOrchestrator handles edge cases with robust fallback and safe state updates', async () => {
  const orchestrator = new SwarmContinuousOrchestrator();
  const status = orchestrator.getStatus();
  assert.equal(status.ok, true);
  assert.equal(status.running, false);
  const disc = await orchestrator._discoverWithDualBrains({ rootAbs: '', brains: null, cycleNum: 1, cfg: {} });
  assert.equal(disc, 0);
});

test('SwarmContinuousOrchestrator defensive state handling', async () => {
  const { SwarmContinuousOrchestrator } = await import('../../src/evolution/swarm-continuous-orchestrator.mjs');
  const orchestrator = new SwarmContinuousOrchestrator({ dataDir: './data/test-tmp' });
  
  // Test _safeCall with invalid input
  const res = await orchestrator._safeCall(null, 'fallback');
  assert.strictEqual(res, 'fallback');

  // Test state initialization
  const status = orchestrator.getStatus();
  assert.strictEqual(status.running, false);
  assert.ok(Array.isArray(status.activeBrains));
});
