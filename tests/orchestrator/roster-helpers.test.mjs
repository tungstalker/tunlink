import test from 'node:test';
import assert from 'node:assert/strict';
import { filterFallbackRoster, buildAiRoster, normalizePlannedEngine, localEngineRuntimeAvailable, localEngineModelFor, listEnabledLocalEngines } from '../../src/orchestrator/roster-helpers.mjs';

test('filterFallbackRoster handles empty roster and online status', () => {
  const roster = [
    { nodeId: 'node-1', online: true, viaHub: false },
    { nodeId: 'node-2', online: false, viaHub: false },
    null
  ];
  const filtered = filterFallbackRoster(roster, { nodeId: 'node-3' }, '');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].nodeId, 'node-1');
});

test('filterFallbackRoster detects hub network error and filters viaHub nodes', () => {
  const roster = [
    { nodeId: 'hub-1', online: true, viaHub: false },
    { nodeId: 'node-a', online: true, viaHub: true, hubNodeId: 'hub-1' },
    { nodeId: 'node-b', online: true, viaHub: false }
  ];
  const failed = { nodeId: 'hub-1', viaHub: false };
  const filtered = filterFallbackRoster(roster, failed, 'ECONNREFUSED');
  assert.ok(filtered.every(n => n.nodeId !== 'hub-1' && n.hubNodeId !== 'hub-1'));
});

test('buildAiRoster maps nodes and calculates metrics safely', () => {
  const nodes = [
    {
      nodeId: 'self-1',
      nodeName: 'Self Node',
      isSelf: true,
      online: true,
      platform: 'linux',
      ollama: { available: true, models: [{ name: 'llama3:8b', sizeGb: 4.7 }] },
      gpu: { name: 'RTX 4090', count: 1, vramGb: 24 }
    }
  ];
  const aiRoster = buildAiRoster(nodes, { includeOffline: false });
  assert.equal(aiRoster.length, 1);
  assert.equal(aiRoster[0].nodeId, 'self-1');
  assert.equal(aiRoster[0].vramGb, 24);
  assert.ok(aiRoster[0].capabilities);
});

test('normalizePlannedEngine normalizes various engine aliases correctly', () => {
  assert.equal(normalizePlannedEngine('ollama'), 'local-ai');
  assert.equal(normalizePlannedEngine('SPLASH'), 'splash');
  assert.equal(normalizePlannedEngine('unknown-custom'), 'unknown-custom');
});

test('localEngineRuntimeAvailable and localEngineModelFor handle missing or null nodes safely', () => {
  assert.equal(localEngineRuntimeAvailable(null, 'ollama'), false);
  assert.equal(localEngineModelFor(null, 'ollama'), '');
});

test('listEnabledLocalEngines filters enabled engines according to node capabilities', () => {
  const node = {
    preferredLocalEngine: 'auto',
    ollamaAvailable: true,
    models: ['llama3:8b'],
    localEngines: { ollama: true }
  };
  const enabled = listEnabledLocalEngines(node);
  assert.ok(Array.isArray(enabled));
  assert.ok(enabled.some(e => e.key === 'ollama'));
});

test('filterFallbackRoster preserves online nodes when failedNode or nodeId is missing', () => {
  const roster = [
    { nodeId: 'n1', online: true },
    { nodeId: 'n2', online: false },
    { nodeId: 'n3', online: true }
  ];
  assert.deepEqual(filterFallbackRoster(roster, null, 'timeout').map((n) => n.nodeId), ['n1', 'n3']);
  assert.deepEqual(filterFallbackRoster(roster, {}, '').map((n) => n.nodeId), ['n1', 'n3']);
});
