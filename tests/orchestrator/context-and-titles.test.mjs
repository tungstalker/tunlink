import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRosterNodeMaxContext,
  inferContextWindowForLead,
  makeWorkspaceKey,
  isGenericConversationTitle,
  isLowInfoTitle,
  buildCleanHeuristicTitle,
  sanitizeGeneratedTitle
} from '../../src/orchestrator/context-and-titles.mjs';

test('extractRosterNodeMaxContext handles non-object and offline nodes', () => {
  assert.strictEqual(extractRosterNodeMaxContext(null), 0);
  assert.strictEqual(extractRosterNodeMaxContext('not-a-node'), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ online: false }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ node_state: 'DRAINED' }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ hostSensor: { node_state: 'OFFLINE' } }), 0);
});

test('extractRosterNodeMaxContext computes max context from loadedModels and sensorCap', () => {
  const node = {
    online: true,
    node_state: 'READY',
    loadedModels: [{ contextLength: 4096 }],
    hostSensor: { max_ctx: 16384 }
  };
  assert.strictEqual(extractRosterNodeMaxContext(node), 16384);
});

test('inferContextWindowForLead returns correct defaults for external-api and auto-rotate', () => {
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gemini-1.5' } }), 1048576);
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'claude-3-sonnet' } }), 200000);
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gpt-4o' } }), 128000);
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'auto-rotate', model: 'claude-3' } }), 200000);
});

test('makeWorkspaceKey trims and formats correctly', () => {
  assert.strictEqual(makeWorkspaceKey('  node-1 ', ' proj-2 '), 'node-1:proj-2');
  assert.strictEqual(makeWorkspaceKey('', 'proj-2'), '');
  assert.strictEqual(makeWorkspaceKey('node-1', ''), '');
});

test('isGenericConversationTitle identifies generic titles correctly', () => {
  assert.strictEqual(isGenericConversationTitle('new chat'), true);
  assert.strictEqual(isGenericConversationTitle('Hội thoại mới'), true);
  assert.strictEqual(isGenericConversationTitle('Specific Topic'), false);
});

test('isLowInfoTitle identifies low info titles correctly', () => {
  assert.strictEqual(isLowInfoTitle(''), true);
  assert.strictEqual(isLowInfoTitle('hi'), true);
  assert.strictEqual(isLowInfoTitle('- hoàn cảnh kích hoạt : test'), true);
  assert.strictEqual(isLowInfoTitle('Refactoring the architecture modules'), false);
});

test('buildCleanHeuristicTitle parses daily tasks and cleans text', () => {
  const res = buildCleanHeuristicTitle('[Daily Task #1] "Implement Feature X"');
  assert.ok(res.includes('Implement Feature X'));
});

test('sanitizeGeneratedTitle cleans AI-generated titles', () => {
  assert.strictEqual(sanitizeGeneratedTitle('Title: Refactoring Node Roster'), 'Refactoring Node Roster');
  assert.strictEqual(sanitizeGeneratedTitle('❌ Error occurred'), '');
});

test('extractRosterNodeMaxContext handles healthMonitorFailed and HEALTH_MONITOR_FAIL status', () => {
  const node1 = { online: true, healthMonitorFailed: true, loadedModels: [{ contextLength: 8192 }] };
  const node2 = { online: true, status: 'HEALTH_MONITOR_FAIL', loadedModels: [{ contextLength: 8192 }] };
  assert.strictEqual(extractRosterNodeMaxContext(node1), 0);
  assert.strictEqual(extractRosterNodeMaxContext(node2), 0);
});

test('inferContextWindowForLead handles local-ai engine with configuredCtx and node loaded models', () => {
  const config = { ollamaNumCtx: 16384 };
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'local-ai' }, config }), 16384);

  const roster = [{ nodeId: 'node-1', loadedModels: [{ contextLength: 32768 }] }];
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'local-ai', nodeId: 'node-1' }, roster }), 32768);
});

test('buildCleanHeuristicTitle handles numeric and empty inputs robustly', () => {
  assert.strictEqual(buildCleanHeuristicTitle(12345), '12345');
  assert.strictEqual(buildCleanHeuristicTitle(''), '');
});
