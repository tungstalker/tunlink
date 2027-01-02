import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAutonomousResearchQuery,
  shouldTriggerAutonomousDevelop,
  migrateLegacySelfEvolveSettings,
  selectHealthyFailoverPeersForRequeue,
  pickStrongestAiNodesForEvolution,
  pickStrongestAiNodeForEvolution,
  buildSwarmResearchFanOutSubtasks,
  SWARM_CONTINUOUS_MISSION_BRIEF
} from '../../src/evolution/autonomous-rnd.mjs';

test('autonomous-rnd: buildAutonomousResearchQuery handles openBugs, notes, and snapshots', () => {
  const q1 = buildAutonomousResearchQuery({ openBugs: [{ title: 'Fix crash in routing', file: 'src/routing/ext-api-pacer.mjs' }] });
  assert.ok(q1.includes('routing') || q1.includes('fix'), 'Query should include bug details');

  const q2 = buildAutonomousResearchQuery({ notes: 'optimize SQLite pool concurrency' });
  assert.ok(q2.includes('optimize') || q2.includes('SQLite'), 'Query should incorporate notes');

  const q3 = buildAutonomousResearchQuery({ snapshot: { driftedNodes: 2 } });
  assert.ok(q3.includes('git') || q3.includes('cluster'), 'Query should handle drifted nodes snapshot');

  const q4 = buildAutonomousResearchQuery({ snapshot: { activeIncidents: 1 } });
  assert.ok(q4.includes('recovery') || q4.includes('health'), 'Query should handle active incidents');

  const q5 = buildAutonomousResearchQuery({});
  assert.ok(q5.includes('performance optimization'), 'Default query should be returned');
});

test('autonomous-rnd: shouldTriggerAutonomousDevelop evaluates gating conditions', () => {
  const r1 = shouldTriggerAutonomousDevelop({ enabled: false });
  assert.strictEqual(r1.allow, false);
  assert.strictEqual(r1.reason, 'DISABLED');

  const r2 = shouldTriggerAutonomousDevelop({ enabled: true, hostState: 'BUSY' });
  assert.strictEqual(r2.allow, false);
  assert.strictEqual(r2.reason, 'HOST_STATE_BUSY');

  const r3 = shouldTriggerAutonomousDevelop({ enabled: true, hostState: 'IDLE', peerHealingActive: true });
  assert.strictEqual(r3.allow, false);
  assert.strictEqual(r3.reason, 'PEER_HEALING_ACTIVE');

  const r4 = shouldTriggerAutonomousDevelop({ enabled: true, hostState: 'IDLE', peerHealingActive: false, diskOk: false });
  assert.strictEqual(r4.allow, false);
  assert.strictEqual(r4.reason, 'DISK_CAP_EXCEEDED');

  const r5 = shouldTriggerAutonomousDevelop({ enabled: true, hostState: 'IDLE', peerHealingActive: false, diskOk: true, testsOk: false });
  assert.strictEqual(r5.allow, false);
  assert.strictEqual(r5.reason, 'TESTS_FAILED');

  const r6 = shouldTriggerAutonomousDevelop({ enabled: true, hostState: 'IDLE', peerHealingActive: false, diskOk: true, testsOk: true, recentAutoReleases: 5, maxReleasesPerWindow: 4 });
  assert.strictEqual(r6.allow, false);
  assert.strictEqual(r6.reason, 'RELEASE_CAP_REACHED');

  const r7 = shouldTriggerAutonomousDevelop({ enabled: true, hostState: 'IDLE', peerHealingActive: false, diskOk: true, testsOk: true, recentAutoReleases: 1, maxReleasesPerWindow: 4 });
  assert.strictEqual(r7.allow, true);
  assert.strictEqual(r7.reason, 'OK');
});

test('autonomous-rnd: migrateLegacySelfEvolveSettings handles default and legacy configs', () => {
  const defaults = { mode: 'canary', autoFixEnabled: false };
  const migrated = migrateLegacySelfEvolveSettings({ userConfigured: false, autoFixEnabled: false, mode: 'review' }, defaults);
  assert.strictEqual(migrated.autoFixEnabled, true);
  assert.strictEqual(migrated.autoPublishOnPass, true);
  assert.strictEqual(migrated.mode, 'canary');

  const custom = migrateLegacySelfEvolveSettings({ userConfigured: true, mode: 'strict' }, defaults);
  assert.strictEqual(custom.mode, 'strict');
});

test('autonomous-rnd: selectHealthyFailoverPeersForRequeue filters valid nodes with engines', () => {
  const nodes = [
    { nodeId: 'node-offline', online: false, ollama: { available: true } },
    { nodeId: 'node-prev', online: true, ollama: { available: true } },
    { nodeId: 'node-valid', online: true, splashAvailable: true },
    { nodeId: 'node-noengine', online: true }
  ];
  const peers = selectHealthyFailoverPeersForRequeue(nodes, 'node-prev');
  assert.strictEqual(peers.length, 1);
  assert.strictEqual(peers[0].nodeId, 'node-valid');
});

test('autonomous-rnd: pickStrongestAiNodesForEvolution and pickStrongestAiNodeForEvolution return correct descriptors', () => {
  const nodes = [
    {
      nodeId: 'node-weak',
      online: true,
      ollama: { available: true },
      maxConcurrency: 1
    },
    {
      nodeId: 'node-strong',
      online: true,
      splashAvailable: true,
      gpu: { vramGb: 24 },
      maxConcurrency: 4
    }
  ];

  const strongList = pickStrongestAiNodesForEvolution(nodes, 'node-self');
  assert.ok(strongList.length > 0);
  assert.strictEqual(strongList[0].targetNodeId, 'node-strong');

  const single = pickStrongestAiNodeForEvolution(nodes, 'node-self');
  assert.strictEqual(single.targetNodeId, 'node-strong');
});

test('autonomous-rnd: buildSwarmResearchFanOutSubtasks returns subtasks list and mission brief', () => {
  const subtasks = buildSwarmResearchFanOutSubtasks({
    snapshot: { onlineNodes: 5, driftedNodes: 0 },
    openBugs: [],
    strongestNodeId: 'node-strong'
  });
  assert.ok(Array.isArray(subtasks));
  assert.ok(subtasks.length >= 4);
  assert.ok(typeof SWARM_CONTINUOUS_MISSION_BRIEF === 'string');
  assert.ok(SWARM_CONTINUOUS_MISSION_BRIEF.length > 10);
});

import { shouldEscalateNodeOffline } from '../../src/evolution/autonomous-rnd.mjs';
test('autonomous-rnd: shouldEscalateNodeOffline correctly evaluates node state and escalation rules', () => {
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: '' }), false, 'Empty nodeId should not escalate');
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: 'node-1', updaterStatus: 'updating' }), false, 'Updating node status should not escalate');
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: 'node-1', updaterStatus: 'restarting' }), false, 'Restarting node status should not escalate');
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'manual-stop' }), false, 'Planned manual stop should not escalate');
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'graceful shutdown' }), false, 'Graceful shutdown reason should not escalate');
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: 'node-1', reason: 'crash', updaterStatus: 'idle' }), true, 'Unexpected crash should escalate');
});

test('autonomous-rnd: shouldTriggerAutonomousDevelop handles null/undefined inputs gracefully', () => {
  const res = shouldTriggerAutonomousDevelop(null);
  assert.strictEqual(res.allow, false);
  assert.strictEqual(res.reason, 'DISABLED');
});

test('autonomous-rnd: shouldEscalateNodeOffline handles null/undefined inputs gracefully', () => {
  const res = shouldEscalateNodeOffline(null);
  assert.strictEqual(res, false);
});

test('autonomous-rnd: buildAutonomousResearchQuery handles null/undefined inputs gracefully', () => {
  const q = buildAutonomousResearchQuery(null);
  assert.ok(typeof q === 'string');
  assert.ok(q.length > 0);
});

test('autonomous-rnd: shouldEscalateNodeOffline handles missing and malformed options defensively', () => {
  assert.strictEqual(shouldEscalateNodeOffline(null), false);
  assert.strictEqual(shouldEscalateNodeOffline(undefined), false);
  assert.strictEqual(shouldEscalateNodeOffline({}), false);
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: null }), false);
  assert.strictEqual(shouldEscalateNodeOffline({ nodeId: 123, reason: 'crash' }), true);
});
