import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateForceDelegateGuard } from '../../src/routing/force-delegate-guard.mjs';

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
