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

test('extractRosterNodeMaxContext handles empty and invalid inputs', () => {
  assert.strictEqual(extractRosterNodeMaxContext(null), 0);
  assert.strictEqual(extractRosterNodeMaxContext(undefined), 0);
  assert.strictEqual(extractRosterNodeMaxContext('not-an-object'), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ online: false }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ status: 'HEALTH_MONITOR_FAIL' }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ node_state: 'DRAINED' }), 0);
});

test('extractRosterNodeMaxContext extracts max context from valid nodes', () => {
  const node = {
    online: true,
    node_state: 'READY',
    max_ctx: 16384,
    models: [{ contextLength: 8192 }]
  };
  assert.strictEqual(extractRosterNodeMaxContext(node), 16384);
});

test('inferContextWindowForLead handles external api and auto modes', () => {
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gemini-1.5-pro' } }), 1048576);
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'claude-3-opus' } }), 200000);
  assert.strictEqual(inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gpt-4o' } }), 128000);
  
  const autoResult = inferContextWindowForLead({ leadAi: { engine: 'auto' }, roster: [] });
  assert.strictEqual(typeof autoResult, 'number');
  assert.ok(autoResult >= 1024);
});

test('makeWorkspaceKey builds proper keys or empty strings', () => {
  assert.strictEqual(makeWorkspaceKey('node-1', 'proj-A'), 'node-1:proj-A');
  assert.strictEqual(makeWorkspaceKey('', 'proj-A'), '');
  assert.strictEqual(makeWorkspaceKey('node-1', ''), '');
  assert.strictEqual(makeWorkspaceKey(), '');
});

test('isGenericConversationTitle identifies generic titles', () => {
  assert.strictEqual(isGenericConversationTitle('new chat'), true);
  assert.strictEqual(isGenericConversationTitle('Hội Thoại Mới'), true);
  assert.strictEqual(isGenericConversationTitle('Custom Project Task'), false);
});

test('isLowInfoTitle identifies low info and empty titles', () => {
  assert.strictEqual(isLowInfoTitle(''), true);
  assert.strictEqual(isLowInfoTitle('hello'), true);
  assert.strictEqual(isLowInfoTitle('ok'), true);
  assert.strictEqual(isLowInfoTitle('Refactoring the authentication module securely'), false);
});

test('buildCleanHeuristicTitle extracts and cleans titles', () => {
  assert.strictEqual(buildCleanHeuristicTitle(''), '');
  assert.strictEqual(buildCleanHeuristicTitle('Hello, how are you?'), 'how are you?');
  const longText = 'a'.repeat(200);
  const longResult = buildCleanHeuristicTitle(longText);
  assert.ok(longResult.length <= 57);
  assert.ok(longResult.endsWith('…'));

  const daily = '[Daily Task: "Fix Database Leak"]';
  assert.strictEqual(buildCleanHeuristicTitle(daily), '📅 Fix Database Leak');
});

test('sanitizeGeneratedTitle cleans AI generated titles', () => {
  assert.strictEqual(sanitizeGeneratedTitle(''), '');
  assert.strictEqual(sanitizeGeneratedTitle('❌ Error: failed'), '');
  assert.strictEqual(sanitizeGeneratedTitle('Title: Building a robust microservice architecture.'), 'Building a robust microservice architecture');
});

test('extractRosterNodeMaxContext handles HEALTH_MONITOR_FAIL and missing sensor states', () => {
  assert.strictEqual(extractRosterNodeMaxContext({ healthMonitorFailed: true }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ status: 'HEALTH_MONITOR_FAIL' }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ online: true, hostSensor: {} }), 0);
  assert.strictEqual(extractRosterNodeMaxContext({ online: true, hostSensor: { node_state: 'READY' }, max_ctx: 1024 }), 1024);
});

test('context-and-titles edge cases: blank, multiline, oversized inputs and immutability', () => {
  assert.strictEqual(buildCleanHeuristicTitle('   '), '');
  assert.strictEqual(sanitizeGeneratedTitle(null), '');
  assert.strictEqual(isGenericConversationTitle(undefined), true);
  assert.strictEqual(isLowInfoTitle('   '), true);
  
  const multiLineInput = 'Line one title here\nSecond line details';
  const cleanResult = buildCleanHeuristicTitle(multiLineInput);
  assert.ok(cleanResult.length > 0);
  assert.strictEqual(cleanResult.includes('\n'), false);

  const oversized = 'x'.repeat(500);
  const clamped = buildCleanHeuristicTitle(oversized);
  assert.ok(clamped.length <= 57);
  assert.ok(clamped.endsWith('…'));
});

test('context-and-titles defensive handling for null/undefined inputs', () => {
  assert.strictEqual(isGenericConversationTitle(null), true);
  assert.strictEqual(isGenericConversationTitle(undefined), true);
  assert.strictEqual(isLowInfoTitle(null), true);
  assert.strictEqual(isLowInfoTitle(undefined), true);
  assert.strictEqual(buildCleanHeuristicTitle(null), '');
  assert.strictEqual(buildCleanHeuristicTitle(undefined), '');
  assert.strictEqual(sanitizeGeneratedTitle(null), '');
  assert.strictEqual(sanitizeGeneratedTitle(undefined), '');
});

test('inferContextWindowForLead handles missing parameters and external APIs robustly', () => {
  const ctx1 = inferContextWindowForLead(null);
  assert.equal(typeof ctx1, 'number');
  assert.ok(ctx1 >= 8192);

  const ctx2 = inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'claude-3-5-sonnet' } });
  assert.equal(ctx2, 200000);

  const ctx3 = inferContextWindowForLead({ leadAi: { engine: 'external-api', model: 'gemini-1.5-pro' } });
  assert.equal(ctx3, 1048576);

  const ctx4 = inferContextWindowForLead({ leadAi: { engine: 'local-ai', model: 'qwen3-7b' }, config: { ollamaNumCtx: 65536 } });
  assert.equal(ctx4, 65536);

  const titleClean = buildCleanHeuristicTitle('   Hello World this is a test title for heuristic building   ');
  assert.ok(titleClean.length > 0);

  const genericCheck = isGenericConversationTitle('new chat');
  assert.equal(genericCheck, true);

  const lowInfo = isLowInfoTitle('hello');
  assert.equal(lowInfo, true);
});

test('buildCleanHeuristicTitle and sanitizeGeneratedTitle custom maxLen boundaries', () => {
  const shortTitle = buildCleanHeuristicTitle('This is a relatively long test phrase that needs clamping', { maxLen: 15 });
  assert.ok(shortTitle.length <= 15);
  assert.strictEqual(sanitizeGeneratedTitle('Title: Automated microservice orchestration with distributed workers', { maxLen: 20 }).length <= 20, true);
});

test('extractRosterNodeMaxContext handles non-objects safely', () => {
  assert.equal(extractRosterNodeMaxContext(null), 0);
  assert.equal(extractRosterNodeMaxContext(undefined), 0);
  assert.equal(extractRosterNodeMaxContext('invalid'), 0);
  assert.equal(extractRosterNodeMaxContext([]), 0);
});

test('inferContextWindowForLead handles non-object options safely', () => {
  const res = inferContextWindowForLead(null);
  assert.equal(typeof res, 'number');
});
