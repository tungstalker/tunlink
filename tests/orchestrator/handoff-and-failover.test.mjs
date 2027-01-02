import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareSubtaskExecutionInput,
  buildInterAiHandoffBlock,
  isThirdPartyAuthError,
  isLocalCapableRosterNode,
  isCliOrShellFailoverEligible
} from '../../src/orchestrator/handoff-and-failover.mjs';

test('prepareSubtaskExecutionInput handles empty input gracefully', () => {
  const result = prepareSubtaskExecutionInput({}, {});
  assert.strictEqual(result.isShell, false);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.instruction.trim(), '');
});

test('prepareSubtaskExecutionInput constructs instruction correctly', () => {
  const sub = { instruction: 'run test' };
  const ctx = { workerProjectCtx: 'Project A', interAiBlock: 'Context B' };
  const result = prepareSubtaskExecutionInput(sub, ctx);
  assert.ok(result.instruction.includes('Project A'));
  assert.ok(result.instruction.includes('run test'));
  assert.ok(result.instruction.includes('Context B'));
});

test('isThirdPartyAuthError detects various auth failures', () => {
  assert.strictEqual(isThirdPartyAuthError('authentication failed'), true);
  assert.strictEqual(isThirdPartyAuthError('401 Unauthorized'), true);
  assert.strictEqual(isThirdPartyAuthError('invalid api key'), true);
  assert.strictEqual(isThirdPartyAuthError('success'), false);
  assert.strictEqual(isThirdPartyAuthError(''), false);
});

test('isLocalCapableRosterNode filters nodes correctly', () => {
  assert.strictEqual(isLocalCapableRosterNode({ online: false }), false);
  assert.strictEqual(isLocalCapableRosterNode({ deviceType: 'mobile' }), false);
  assert.strictEqual(isLocalCapableRosterNode({ node_state: 'DRAINED' }), false);
  assert.strictEqual(isLocalCapableRosterNode({ ollamaAvailable: true, models: ['llama3'] }), true);
  assert.strictEqual(isLocalCapableRosterNode({ splashAvailable: true }), true);
});

test('isCliOrShellFailoverEligible identifies failover scenarios', () => {
  // Local AI is never failover eligible for CLI/Shell logic
  assert.strictEqual(isCliOrShellFailoverEligible('local-ai', { ok: false }), false);
  // Claude with quota exhausted is eligible
  assert.strictEqual(isCliOrShellFailoverEligible('claude', { quotaExhausted: true }), true);
  // Peer not found is eligible
  assert.strictEqual(isCliOrShellFailoverEligible('claude', { peerNotFound: true }), true);
  // Health monitor failure is eligible for non-local engines
  assert.strictEqual(isCliOrShellFailoverEligible('claude', { output: 'HEALTH_MONITOR_FAIL' }), true);
});

test('buildInterAiHandoffBlock generates valid summary', () => {
  const job = { instruction: 'Main Task', planSummary: 'Do everything' };
  const sub = { id: 'sub-1', targetNodeName: 'Node-A', model: 'gpt-4' };
  const roster = [{ nodeName: 'Node-B', online: true, models: ['claude-3'] }];
  
  const result = buildInterAiHandoffBlock(job, sub, new Map(), roster);
  
  assert.ok(result.includes('Main Task'));
  assert.ok(result.includes('Do everything'));
  assert.ok(result.includes('Node-A'));
  assert.ok(result.includes('Node-B'));
  assert.ok(result.includes('BẢNG GIAO TIẾP SWARM'));
});

test('prepareSubtaskExecutionInput handles large instruction truncation', () => {
  const sub = { instruction: 'A'.repeat(5000) };
  const ctx = { skillsRulesHint: 'B'.repeat(4000) };
  const result = prepareSubtaskExecutionInput(sub, ctx);
  // instruction should contain sub.instruction (5000) + skillsRulesHint (truncated to 3600)
  assert.ok(result.instruction.length > 8000);
  assert.ok(result.instruction.includes('B'.repeat(3600)));
});

test('isCliOrShellFailoverEligible handles complex error strings', () => {
  const complexError = { output: 'Error: rate limit reached, please try again in 5 minutes' };
  assert.strictEqual(isCliOrShellFailoverEligible('claude', complexError), true);
  
  const nonEligible = { output: 'Everything is fine' };
  assert.strictEqual(isCliOrShellFailoverEligible('claude', nonEligible), false);
});

test('buildInterAiHandoffBlock handles empty roster and job gracefully', () => {
  const result = buildInterAiHandoffBlock({}, {}, new Map(), []);
  assert.ok(result.includes('=== BẢNG GIAO TIẾP SWARM'));
  assert.ok(!result.includes('Các máy AI đồng đội'));
});

test('isCliOrShellFailoverEligible handles edge cases for local engines', () => {
  assert.strictEqual(isCliOrShellFailoverEligible('local-ai', { output: 'HEALTH_MONITOR_FAIL' }), false);
  assert.strictEqual(isCliOrShellFailoverEligible('splash', { output: 'some error' }), false);
});

test('buildInterAiHandoffBlock handles subtasks with missing properties', () => {
  const job = { instruction: 'Test' };
  const sub = { id: '1', title: 'Sub 1' };
  const subById = new Map();
  const roster = [{ nodeName: 'Node-A', online: true }];
  
  const result = buildInterAiHandoffBlock(job, sub, subById, roster);
  assert.ok(result.includes('Node-A'));
  assert.ok(result.includes('Đây là bước khởi đầu'));
});

test('isCliOrShellFailoverEligible handles rate limit and quota exhaustion', () => {
  assert.strictEqual(isCliOrShellFailoverEligible('claude', { output: 'rate limit reached' }), true);
  assert.strictEqual(isCliOrShellFailoverEligible('claude', { output: 'quota exceeded' }), true);
  assert.strictEqual(isCliOrShellFailoverEligible('claude', { output: '429 Too Many Requests' }), true);
});

test('prepareSubtaskExecutionInput handles shell engine correctly', () => {
  const sub = { engine: 'shell', command: 'ls -la' };
  const result = prepareSubtaskExecutionInput(sub, {});
  assert.strictEqual(result.isShell, true);
  assert.strictEqual(result.command, 'ls -la');
});

test('isThirdPartyAuthError handles various auth strings', () => {
  assert.strictEqual(isThirdPartyAuthError('invalid api key'), true);
  assert.strictEqual(isThirdPartyAuthError('token expired'), true);
  assert.strictEqual(isThirdPartyAuthError('403 Forbidden'), true);
  assert.strictEqual(isThirdPartyAuthError('Everything is fine'), false);
});

test('isCliOrShellFailoverEligible handles peerNotFound and network timeout signals', () => {
  const res = { peerNotFound: true, error: 'connection timed out' };
  assert.strictEqual(isCliOrShellFailoverEligible('claude', res), true);
});

test('prepareSubtaskExecutionInput handles null or invalid inputs gracefully', () => {
  const res1 = prepareSubtaskExecutionInput(null, null);
  assert.strictEqual(res1.isShell, false);
  assert.strictEqual(res1.ok, true);
  assert.strictEqual(res1.instruction, '\n\n');

  const res2 = prepareSubtaskExecutionInput(undefined, undefined);
  assert.strictEqual(res2.isShell, false);
  assert.strictEqual(res2.ok, true);
});

test('prepareSubtaskExecutionInput handles edge case with invalid sub and ctx', () => {
  const res = prepareSubtaskExecutionInput(null, null);
  assert.strictEqual(res.isShell, false);
  assert.strictEqual(res.ok, true);
});

test('isCliOrShellFailoverEligible handles undefined and boundary arguments', () => {
  assert.strictEqual(isCliOrShellFailoverEligible(null, null), false);
  assert.strictEqual(isCliOrShellFailoverEligible('local-ai', { quotaExhausted: true }), false);
});
