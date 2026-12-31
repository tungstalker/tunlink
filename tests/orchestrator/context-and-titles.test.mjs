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

test('extractRosterNodeMaxContext handles various node structures and invalid inputs', () => {
  assert.equal(extractRosterNodeMaxContext(null), 0);
  assert.equal(extractRosterNodeMaxContext('not-an-object'), 0);
  assert.equal(extractRosterNodeMaxContext({ online: false }), 0);
  assert.equal(extractRosterNodeMaxContext({ node_state: 'DRAINED' }), 0);
  assert.equal(extractRosterNodeMaxContext({ hostSensor: { node_state: 'OFFLINE' } }), 0);

  const nodeWithLoaded = {
    node_state: 'READY',
    loadedModels: [{ contextLength: 16384 }]
  };
  assert.equal(extractRosterNodeMaxContext(nodeWithLoaded), 16384);

  const nodeWithSensorCap = {
    hostSensor: { max_ctx: 32768 },
    models: [{ contextLength: 65536 }]
  };
  assert.equal(extractRosterNodeMaxContext(nodeWithSensorCap), 32768);
});

test('inferContextWindowForLead calculates correct context windows', () => {
  assert.equal(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gemini-1.5-pro' } }), 1048576);
  assert.equal(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'claude-3-sonnet' } }), 200000);
  assert.equal(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gpt-4o' } }), 128000);
  assert.equal(inferContextWindowForLead({ leadAi: { engine: 'auto-rotate', model: 'claude-3' } }), 200000);

  const autoResult = inferContextWindowForLead({ leadAi: { engine: 'auto' }, roster: [] });
  assert.ok(autoResult >= 8192);

  assert.equal(inferContextWindowForLead({ leadAi: { engine: 'strata' } }), 32768);
});

test('makeWorkspaceKey constructs correct workspace keys or empty strings', () => {
  assert.equal(makeWorkspaceKey('node-1', 'proj-alpha'), 'node-1:proj-alpha');
  assert.equal(makeWorkspaceKey('  node-1  ', '  proj-alpha  '), 'node-1:proj-alpha');
  assert.equal(makeWorkspaceKey('', 'proj-alpha'), '');
  assert.equal(makeWorkspaceKey('node-1', ''), '');
  assert.equal(makeWorkspaceKey(null, undefined), '');
});

test('isGenericConversationTitle identifies generic titles correctly', () => {
  assert.equal(isGenericConversationTitle(''), true);
  assert.equal(isGenericConversationTitle('New Chat'), true);
  assert.equal(isGenericConversationTitle('  hội thoại mới  '), true);
  assert.equal(isGenericConversationTitle('Quantum computing breakthroughs'), false);
});

test('isLowInfoTitle identifies low-info titles correctly', () => {
  assert.equal(isLowInfoTitle(''), true);
  assert.equal(isLowInfoTitle('hi'), true);
  assert.equal(isLowInfoTitle('OK'), true);
  assert.equal(isLowInfoTitle('- hoàn cảnh kích hoạt : test'), true);
  assert.equal(isLowInfoTitle('Detailed engineering architecture review'), false);
});

test('buildCleanHeuristicTitle cleans and clamps raw text', () => {
  assert.equal(buildCleanHeuristicTitle(''), '');
  const clamped = buildCleanHeuristicTitle('Hello world this is a very long title that exceeds the maximum length constraint set by default parameters.', { maxLen: 20 });
  assert.ok(clamped.length <= 25);

  const daily = buildCleanHeuristicTitle('[Daily Task: "Fix critical bug in cluster sync"]');
  assert.ok(daily.includes('📅'));
});

test('sanitizeGeneratedTitle sanitizes raw model output', () => {
  assert.equal(sanitizeGeneratedTitle(''), '');
  assert.equal(sanitizeGeneratedTitle('❌ Error: failed to connect'), '');
  assert.equal(sanitizeGeneratedTitle('Title: Architecture Overview.'), 'Architecture Overview');
});
