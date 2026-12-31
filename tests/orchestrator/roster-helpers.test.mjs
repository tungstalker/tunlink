import test from 'node:test';
import assert from 'node:assert/strict';
import { filterFallbackRoster, buildAiRoster } from '../../src/orchestrator/roster-helpers.mjs';

test('filterFallbackRoster handles empty roster and non-hub errors', () => {
  const roster = [
    { nodeId: 'node-1', online: true, viaHub: false },
    { nodeId: 'node-2', online: true, viaHub: true, hubNodeId: 'hub-1' }
  ];
  const res = filterFallbackRoster(roster, { nodeId: 'node-1' }, 'some normal error');
  assert.equal(res.length, 1);
  assert.equal(res[0].nodeId, 'node-2');
});

test('filterFallbackRoster handles hub network error filtering', () => {
  const roster = [
    { nodeId: 'hub-1', online: true, viaHub: false },
    { nodeId: 'node-a', online: true, viaHub: true, hubNodeId: 'hub-1' },
    { nodeId: 'node-b', online: true, viaHub: false }
  ];
  const failedNode = { nodeId: 'hub-1', viaHub: false };
  const res = filterFallbackRoster(roster, failedNode, 'ECONNREFUSED');
  // Should filter out dead hub and nodes behind it, and prioritize direct nodes
  assert.ok(res.some((n) => n.nodeId === 'node-b'));
  assert.ok(!res.some((n) => n.nodeId === 'node-a'));
});

test('buildAiRoster maps nodes correctly with engines and capabilities', () => {
  const nodes = [
    {
      nodeId: 'self-1',
      nodeName: 'Self Node',
      isSelf: true,
      online: true,
      platform: 'linux',
      ollama: { available: true, models: [{ name: 'llama3:8b', sizeGb: 4.7 }] },
      max_concurrency: 4
    },
    {
      nodeId: 'offline-1',
      online: false
    }
  ];

  const roster = buildAiRoster(nodes, { includeOffline: false });
  assert.equal(roster.length, 1);
  assert.equal(roster[0].nodeId, 'self-1');
  assert.equal(roster[0].isSelf, true);
  assert.equal(roster[0].max_concurrency, 4);
  assert.ok(roster[0].models.includes('llama3:8b'));
  assert.ok(roster[0].modelSizes['llama3:8b'] > 0);
});

test('buildAiRoster handles activeWorkByNode Map correctly', () => {
  const nodes = [
    { nodeId: 'node-x', online: true, platform: 'linux' }
  ];
  const activeMap = new Map();
  const subMap = new Map();
  subMap.set('task-1', { taskId: 'task-1', model: 'llama3', startedAt: 123456789 });
  activeMap.set('node-x', subMap);

  const roster = buildAiRoster(nodes, { activeWorkByNode: activeMap });
  assert.equal(roster.length, 1);
  assert.equal(roster[0].active_work.count, 1);
  assert.equal(roster[0].active_work.busy, true);
  assert.equal(roster[0].active_work.tasks[0].taskId, 'task-1');
});
