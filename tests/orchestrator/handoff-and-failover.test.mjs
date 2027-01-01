import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareSubtaskExecutionInput,
  buildInterAiHandoffBlock,
  isThirdPartyAuthError,
  isLocalCapableRosterNode,
  isCliOrShellFailoverEligible
} from '../../src/orchestrator/handoff-and-failover.mjs';

test('isCliOrShellFailoverEligible detects peer not found and auth errors', () => {
  assert.equal(isCliOrShellFailoverEligible('claude', { peerNotFound: true }), true);
  assert.equal(isCliOrShellFailoverEligible('codex', { output: 'error: peer_not_found on swarm target' }), true);
  assert.equal(isCliOrShellFailoverEligible('claude', { output: 'Please log in to continue' }), true);
  assert.equal(isCliOrShellFailoverEligible('local-ai', { ok: false }), false);
});

test('isLocalCapableRosterNode filters nodes correctly', () => {
  const onlineNode = { online: true, ollamaAvailable: true, models: ['llama3'] };
  const offlineNode = { online: false, ollamaAvailable: true, models: ['llama3'] };
  const drainedNode = { online: true, node_state: 'DRAINED', ollamaAvailable: true, models: ['llama3'] };
  
  assert.equal(isLocalCapableRosterNode(onlineNode), true);
  assert.equal(isLocalCapableRosterNode(offlineNode), false);
  assert.equal(isLocalCapableRosterNode(drainedNode), false);
});

test('isCliOrShellFailoverEligible handles HEALTH_MONITOR_FAIL incidents', () => {
  assert.equal(isCliOrShellFailoverEligible('claude', { output: 'HEALTH_MONITOR_FAIL: peer_not_found' }), true);
  assert.equal(isCliOrShellFailoverEligible('codex', { error: 'HEALTH_MONITOR_FAIL: node not found' }), true);
  assert.equal(isCliOrShellFailoverEligible('gemini', { output: 'HEALTH_MONITOR_FAIL: offline peer' }), true);
  assert.equal(isCliOrShellFailoverEligible('agy', { output: 'HEALTH_MONITOR_FAIL: unreachable node' }), true);
  assert.equal(isCliOrShellFailoverEligible('local-ai', { output: 'HEALTH_MONITOR_FAIL: internal error' }), false);
});
