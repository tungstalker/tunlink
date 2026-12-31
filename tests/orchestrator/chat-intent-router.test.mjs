import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChatIntent,
  resolvePreferredBrainLead,
  formatLiveSwarmStatusReply
} from '../../src/orchestrator/chat-intent-router.mjs';

test('classifyChatIntent handles empty text and defaults', () => {
  const res = classifyChatIntent('', { mode: 'auto' });
  assert.equal(res.kind, 'direct_chat');
  assert.equal(res.shouldSkipPlanner, true);
});

test('classifyChatIntent detects swarm status query', () => {
  const res = classifyChatIntent('trạng thái swarm hệ thống', { mode: 'auto' });
  assert.equal(res.kind, 'swarm_status');
  assert.equal(res.shouldSkipPlanner, true);
});

test('classifyChatIntent detects explicit direct mode', () => {
  const res = classifyChatIntent('chào bạn', { mode: 'direct' });
  assert.equal(res.kind, 'direct_chat');
  assert.equal(res.shouldSkipPlanner, true);
});

test('classifyChatIntent detects imperative action verbs', () => {
  const res = classifyChatIntent('sửa file src/server.mjs', { mode: 'auto' });
  assert.equal(res.kind, 'multi_step_swarm');
  assert.equal(res.shouldSkipPlanner, false);
});

test('resolvePreferredBrainLead handles explicit pin', () => {
  const res = resolvePreferredBrainLead({ explicitPin: true, roster: [] });
  assert.equal(res.leadAi, null);
  assert.equal(res.reason, 'explicit-manual-pin');
});

test('resolvePreferredBrainLead handles empty roster', () => {
  const res = resolvePreferredBrainLead({ explicitPin: false, roster: [] });
  assert.equal(res.leadAi, null);
  assert.equal(res.reason, 'no-online-local-brain');
});

test('formatLiveSwarmStatusReply formats correctly with online nodes', () => {
  const roster = [
    { nodeId: 'node-1', nodeName: 'Worker 1', online: true, models: ['llama3'] }
  ];
  const reply = formatLiveSwarmStatusReply({ roster });
  assert.equal(typeof reply, 'string');
  assert.ok(reply.includes('Worker 1') || reply.includes('Trạng thái'));
});
