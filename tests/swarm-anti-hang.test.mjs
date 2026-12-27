import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SwarmOrchestrator } from '../src/swarm.mjs';

test('SwarmOrchestrator reapStaleActiveWork clears only stale entries and empty buckets', () => {
  const swarm = new SwarmOrchestrator({
    dataDir: '/tmp/tunlink-anti-hang-test',
    getConfig: () => ({ nodeId: 'self', nodeName: 'Self' }),
    getLinkedNodes: async () => [],
    resolveTarget: () => null,
    peerAuthHeaders: () => ({})
  });
  const now = Date.now();
  swarm.activeWorkByNode.set('node-stale', new Map([
    ['t-old', { taskId: 't-old', startedAt: now - 15 * 60 * 1000 }]
  ]));
  swarm.activeWorkByNode.set('node-mixed', new Map([
    ['t-old-2', { taskId: 't-old-2', startedAt: now - 13 * 60 * 1000 }],
    ['t-fresh', { taskId: 't-fresh', startedAt: now - 30 * 1000 }]
  ]));

  const out = swarm.reapStaleActiveWork(12 * 60 * 1000);
  assert.equal(out.reapedCount, 2);
  assert.equal(swarm.activeWorkByNode.has('node-stale'), false);
  assert.equal(swarm.activeWorkByNode.has('node-mixed'), true);
  assert.equal(swarm.activeWorkByNode.get('node-mixed').has('t-fresh'), true);
  assert.equal(swarm.activeWorkByNode.get('node-mixed').has('t-old-2'), false);
});

test('SwarmOrchestrator getNonStaleActiveJobCount ignores hung jobs older than threshold', () => {
  const swarm = new SwarmOrchestrator({
    dataDir: '/tmp/tunlink-anti-hang-test',
    getConfig: () => ({ nodeId: 'self', nodeName: 'Self' }),
    getLinkedNodes: async () => [],
    resolveTarget: () => null,
    peerAuthHeaders: () => ({})
  });
  const now = Date.now();
  swarm.jobs = [
    { id: 'j-fresh', status: 'running', updatedAt: new Date(now - 60 * 1000).toISOString() },
    { id: 'j-hung', status: 'running', updatedAt: new Date(now - 25 * 60 * 1000).toISOString() },
    { id: 'j-done', status: 'done', updatedAt: new Date(now - 10 * 1000).toISOString() },
    { id: 'j-planning-old', status: 'planning', createdAt: new Date(now - 20 * 60 * 1000).toISOString() }
  ];
  assert.equal(swarm.getNonStaleActiveJobCount(12 * 60 * 1000), 1);
});

test('server.mjs wires anti-deadlock isServerBusyForUpdate and clear-hung-busy peer route', () => {
  const src = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  assert.match(src, /function isServerBusyForUpdate\(\)[\s\S]*?reapStaleFlows[\s\S]*?reapStaleActiveWork[\s\S]*?getNonStaleActiveJobCount/);
  assert.match(src, /'\/api\/swarm\/peer-healer\/clear-hung-busy'/);
  assert.match(src, /pathname === '\/api\/swarm\/peer-healer\/clear-hung-busy'/);
});
