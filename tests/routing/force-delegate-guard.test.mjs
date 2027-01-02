import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateForceDelegateGuard,
  countExecutedSubtasks,
  detectSimulatedCommandReport,
  guardZeroSubtaskReply
} from '../../src/routing/force-delegate-guard.mjs';

test('evaluateForceDelegateGuard handles well-formed delegation instructions', () => {
  const roster = [
    { nodeId: 'node-1', nodeName: 'TestHost', platform: 'linux', online: true, isSelf: true }
  ];
  const res = evaluateForceDelegateGuard('Kiểm tra dung lượng ổ đĩa thực tế trên TestHost', { roster });
  assert.equal(res.allow, true);
  assert.equal(res.forceDelegate, true);
  assert.equal(res.targetNode.nodeId, 'node-1');
  assert.ok(Array.isArray(res.suggestedSubtasks));
  assert.equal(res.suggestedSubtasks.length, 1);
});

test('evaluateForceDelegateGuard handles missing roster gracefully', () => {
  const res = evaluateForceDelegateGuard('Run df -h on linux node', { roster: null });
  assert.equal(res.allow, true);
  assert.equal(res.forceDelegate, true);
  assert.ok(res.targetNode);
});

test('evaluateForceDelegateGuard respects retry limit', () => {
  const res = evaluateForceDelegateGuard('Check status', { retryCount: 3, maxRetries: 3 });
  assert.equal(res.allow, false);
  assert.equal(res.reason, 'DELEGATION_RETRY_LIMIT_EXCEEDED');
});

test('evaluateForceDelegateGuard handles explanatory questions without forcing delegation', () => {
  const res = evaluateForceDelegateGuard('Tại sao hệ thống lại dùng node này?');
  assert.equal(res.allow, true);
  assert.equal(res.forceDelegate, false);
});

test('countExecutedSubtasks counts correctly with valid executed subtasks and command outputs', () => {
  const subtasks = [
    { id: '1', status: 'pending' },
    { id: '2', status: 'success', commandOutputs: ['output'] },
    { id: '3', durationMs: 150 },
    { id: '4', status: 'skipped' }
  ];
  assert.equal(countExecutedSubtasks(subtasks), 2);
  assert.equal(countExecutedSubtasks(null), 0);
});

test('detectSimulatedCommandReport and guardZeroSubtaskReply block fabricated output', () => {
  const fakeOutput = 'Filesystem Size Used Avail Use% Mounted on\n/dev/sda1 100G 50G 50G 50% /';
  assert.equal(detectSimulatedCommandReport(fakeOutput), true);
  assert.equal(detectSimulatedCommandReport('Normal conversational reply'), false);

  const guarded = guardZeroSubtaskReply({ reply: fakeOutput, executedSubtasks: 0, hasLiveTelemetry: false });
  assert.equal(guarded.blocked, true);
  assert.equal(guarded.reason, 'SIMULATED_COMMAND_REPORT_BLOCKED');

  const allowed = guardZeroSubtaskReply({ reply: fakeOutput, executedSubtasks: 1, hasLiveTelemetry: false });
  assert.equal(allowed.blocked, false);
});

test('evaluateForceDelegateGuard handles peer_not_found error gracefully when named node is offline', () => {
  const roster = [{ nodeId: 'node-offline', nodeName: 'OfflineNode', online: false }];
  const res = evaluateForceDelegateGuard('kiểm tra OfflineNode', { roster });
  assert.strictEqual(res.allow, false);
  assert.strictEqual(res.matchedRule, 'ERROR');
  assert.ok(res.reason.includes('PEER_NOT_FOUND'), 'Reason should contain PEER_NOT_FOUND');
});

test('evaluateForceDelegateGuard handles empty instruction and zero-user roster edge cases gracefully', () => {
  const resEmpty = evaluateForceDelegateGuard('', { roster: [] });
  assert.equal(resEmpty.allow, true);
  assert.equal(resEmpty.forceDelegate, false);

  const resZeroRoster = evaluateForceDelegateGuard('kiểm tra ổ đĩa', { roster: [] });
  assert.equal(resZeroRoster.allow, true);
  assert.equal(resZeroRoster.forceDelegate, true);
  assert.ok(resZeroRoster.targetNode);
});

test('evaluateForceDelegateGuard handles normal prompt without command', () => {
  const res = evaluateForceDelegateGuard('hello world');
  assert.equal(res.forceDelegate, false);
});

test('evaluateForceDelegateGuard handles invalid input types safely', () => {
  const resNull = evaluateForceDelegateGuard(null);
  assert.equal(resNull.allow, true);
  assert.equal(resNull.forceDelegate, false);

  const resNum = evaluateForceDelegateGuard(12345);
  assert.equal(resNum.allow, true);
  assert.equal(resNum.forceDelegate, false);
});

test('evaluateForceDelegateGuard handles missing node identity fallback', () => {
  const res = evaluateForceDelegateGuard('kiểm tra node', { roster: [], fallbackNode: null });
  assert.equal(res.allow, true);
  assert.equal(res.forceDelegate, true);
  assert.ok(res.targetNode);
  assert.equal(res.targetNode.nodeId, 'local');
});
