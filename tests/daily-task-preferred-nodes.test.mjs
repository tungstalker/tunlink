import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DailyTaskManager,
  orderNodesByPreference
} from '../src/daily-tasks.mjs';
import {
  OvernightDailyController,
  normalizeOvernightDailyConfig
} from '../src/evolution/index.mjs';
import { pickStrongestAiNodesForEvolution } from '../src/evolution/autonomous-rnd.mjs';
import { OvernightEvolver } from '../src/overnight-evolver.mjs';

function makeTmpDir(prefix = 'tunlink-dt-pref-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeNode(nodeId, nodeName, extras = {}) {
  return {
    nodeId,
    nodeName,
    platform: 'darwin',
    online: true,
    splashAvailable: true,
    models: ['mlx-community/Qwen4-35B-A3B-4bit'],
    detected_engines: [{ type: 'splash', running: true, models: ['mlx-community/Qwen4-35B-A3B-4bit'] }],
    ...extras
  };
}

test('orderNodesByPreference preserves exact #1, #2 priority and keeps remaining nodes in original order', () => {
  const nodes = [
    { nodeId: 'n-win', nodeName: 'Win' },
    { nodeId: 'n-mac2', nodeName: 'Quang' },
    { nodeId: 'n-linux', nodeName: 'Linux' },
    { nodeId: 'n-mac1', nodeName: 'Tung' }
  ];
  const ordered = orderNodesByPreference(nodes, ['n-mac1', 'n-mac2', 'n-mac1', 'n-missing']);
  assert.deepEqual(ordered.map((n) => n.nodeId), ['n-mac1', 'n-mac2', 'n-win', 'n-linux']);
  // original array must not be mutated
  assert.deepEqual(nodes.map((n) => n.nodeId), ['n-win', 'n-mac2', 'n-linux', 'n-mac1']);
  // empty prefs returns copy in original order
  assert.deepEqual(orderNodesByPreference(nodes, []).map((n) => n.nodeId), ['n-win', 'n-mac2', 'n-linux', 'n-mac1']);
});

test('DailyTaskManager persists, normalizes, and syncs preferredNodeIds across machines & project scopes', () => {
  const dir = makeTmpDir();
  const storagePath = path.join(dir, 'daily-tasks.json');
  const controllerUpdates = [];
  const mockCtrl = {
    updateConfig(patch) { controllerUpdates.push(patch); }
  };

  try {
    const mgr = new DailyTaskManager({
      storagePath,
      overnightDailyController: () => mockCtrl
    });

    // machines scope create
    const created = mgr.saveTask({
      title: 'Test Machine Pref',
      prompt: 'Check status',
      scope: 'machines',
      preferredNodeIds: ['n-mac1', 'n-mac2', 'n-mac1', ' ']
    });
    assert.deepEqual(created.preferredNodeIds, ['n-mac1', 'n-mac2']);

    // project scope create preserves preferredNodeIds
    const proj = mgr.saveTask({
      title: 'Test Project Pref',
      prompt: 'Review repo',
      scope: 'project',
      projectId: 'proj-1',
      projectName: 'Demo',
      hostNodeId: 'n-linux',
      preferredNodeIds: ['n-mac2', 'n-mac1']
    });
    assert.equal(proj.scope, 'project');
    assert.deepEqual(proj.preferredNodeIds, ['n-mac2', 'n-mac1']);

    // setTaskPreferredNodes updates & persists + syncs overnight controller
    mgr.setTaskPreferredNodes('dt-overnight-evolver', ['n-mac1', 'n-mac2', 'n-mac1']);
    assert.ok(controllerUpdates.length >= 1);
    assert.deepEqual(controllerUpdates.at(-1).preferred_node_ids, ['n-mac1', 'n-mac2']);

    // saveTask on dt-overnight-evolver forwards preferred_node_ids
    mgr.saveTask({
      id: 'dt-overnight-evolver',
      title: 'Overnight Evolver',
      prompt: 'Run cycle',
      preferredNodeIds: ['n-mac2', 'n-mac1']
    });
    assert.deepEqual(controllerUpdates.at(-1).preferred_node_ids, ['n-mac2', 'n-mac1']);

    // reload from disk sanitizes & preserves preferredNodeIds
    const reloaded = new DailyTaskManager({ storagePath });
    assert.deepEqual(reloaded.state.tasks.find((t) => t.id === created.id).preferredNodeIds, ['n-mac1', 'n-mac2']);
    assert.deepEqual(reloaded.state.tasks.find((t) => t.id === proj.id).preferredNodeIds, ['n-mac2', 'n-mac1']);
    assert.deepEqual(reloaded.state.tasks.find((t) => t.id === 'dt-overnight-evolver').preferredNodeIds, ['n-mac2', 'n-mac1']);

    assert.throws(() => mgr.setTaskPreferredNodes('does-not-exist', ['n-mac1']), /Không tìm thấy/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('_resolveMachineTargets & _dispatchSingleRun honor #1 -> #2 preference, failover, and project leadAi', async () => {
  const dir = makeTmpDir();
  const storagePath = path.join(dir, 'daily-tasks.json');
  const submitted = [];
  const mockSwarm = {
    async submitChatRequest(req) {
      submitted.push(req);
      if (req.leadAi?.nodeId === 'n-mac1' && req.text.includes('FAIL_FIRST')) {
        throw new Error('mac1 busy');
      }
      return { job: { id: `job-${submitted.length}` } };
    }
  };

  try {
    const mgr = new DailyTaskManager({ storagePath, swarm: mockSwarm });
    const nMac1 = makeNode('n-mac1', 'Tungs-Mac-Mini.local');
    const nMac2 = makeNode('n-mac2', 'Quangs-Mac-Mini.local');
    const nLinux = makeNode('n-linux', 'TunU3080', { platform: 'linux', splashAvailable: false, detected_engines: [] });
    const cluster = {
      onlineNodes: [nLinux, nMac2, nMac1],
      idleNodes: [nLinux, nMac2, nMac1],
      busyNodeIds: new Set()
    };

    const task = mgr.saveTask({
      title: 'Pref Order',
      prompt: 'Do work',
      mode: 'auto',
      preferredNodeIds: ['n-mac1', 'n-mac2']
    });

    // Picks #1 when both online
    const t1 = mgr._resolveMachineTargets(task, cluster);
    assert.equal(t1[0].nodeId, 'n-mac1');

    // Picks #2 when #1 offline
    const clusterNoMac1 = { ...cluster, onlineNodes: [nLinux, nMac2], idleNodes: [nLinux, nMac2] };
    const t2 = mgr._resolveMachineTargets(task, clusterNoMac1);
    assert.equal(t2[0].nodeId, 'n-mac2');

    // _dispatchSingleRun fails over from #1 -> #2
    const failTask = mgr.saveTask({
      title: 'Failover Order',
      prompt: 'FAIL_FIRST',
      mode: 'auto',
      preferredNodeIds: ['n-mac1', 'n-mac2']
    });
    const rFail = await mgr._dispatchSingleRun(failTask, {
      targetNode: nMac1,
      cluster
    });
    assert.equal(rFail.ok, true);
    assert.equal(rFail.run.targetNodeId, 'n-mac2');
    assert.equal(rFail.failoverChain.length, 1);
    assert.equal(rFail.failoverChain[0].fromNodeId, 'n-mac1');
    assert.equal(rFail.failoverChain[0].toNodeId, 'n-mac2');

    // Project scope task uses preferred node as leadAi while preserving hostNodeId/projectId
    submitted.length = 0;
    const projTask = mgr.saveTask({
      title: 'Project Pref Lead',
      prompt: 'Audit project',
      scope: 'project',
      projectId: 'p-demo',
      projectName: 'Demo',
      hostNodeId: 'n-linux',
      preferredNodeIds: ['n-mac2', 'n-mac1']
    });
    const rProj = await mgr._dispatchSingleRun(projTask, {
      targetNode: null,
      projectInfo: { id: 'p-demo', name: 'Demo', hostNodeId: 'n-linux', hostNodeName: 'TunU3080', path: '/repo' },
      cluster
    });
    assert.equal(rProj.ok, true);
    assert.equal(submitted[0].hostNodeId, 'n-linux');
    assert.equal(submitted[0].projectId, 'p-demo');
    assert.equal(submitted[0].leadAi.nodeId, 'n-mac2');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OvernightDailyController.runNow & OvernightEvolver.runCycle forward preferredNodeIds', async () => {
  const dir = makeTmpDir();
  const normalized = normalizeOvernightDailyConfig({
    enabled: true,
    preferred_node_ids: ['n-mac1', 'n-mac2', 'n-mac1', '']
  });
  assert.deepEqual(normalized.preferred_node_ids, ['n-mac1', 'n-mac2']);

  let reflectPrefs = null;
  let devPrefs = null;
  const evolver = new OvernightEvolver({
    dataDir: dir,
    config: { enabled: true, autonomousDevelopEnabled: true },
    runRegressionTestsFn: async () => ({ ok: true, total: 1, pass: 1, fail: 0, durationMs: 5, excerpt: 'ok' }),
    reflectWithLocalAiFn: async (_snap, _test, opts) => {
      reflectPrefs = opts?.preferredNodeIds;
      return [];
    },
    autonomousDevelopFn: async ({ preferredNodeIds }) => {
      devPrefs = preferredNodeIds;
      return { ok: true, published: false };
    }
  });

  const ctrl = new OvernightDailyController({
    filePath: path.join(dir, 'overnight-daily-config.json'),
    getOvernightEvolver: () => evolver
  });
  ctrl.updateConfig({ enabled: true, preferred_node_ids: ['n-mac1', 'n-mac2'] });

  try {
    const out1 = await ctrl.runNow({ force: true, reason: 'test_default' });
    assert.equal(out1.ok, true);
    assert.deepEqual(out1.cycle.preferredNodeIds, ['n-mac1', 'n-mac2']);
    assert.deepEqual(reflectPrefs, ['n-mac1', 'n-mac2']);
    assert.deepEqual(devPrefs, ['n-mac1', 'n-mac2']);

    const out2 = await ctrl.runNow({ force: true, reason: 'test_override', preferredNodeIds: ['n-mac2'] });
    assert.equal(out2.ok, true);
    assert.deepEqual(out2.cycle.preferredNodeIds, ['n-mac2']);
    assert.deepEqual(reflectPrefs, ['n-mac2']);
    assert.deepEqual(devPrefs, ['n-mac2']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pickStrongestAiNodesForEvolution ranks preferredNodeIds first ahead of other top-tier nodes', () => {
  const nLinux = makeNode('n-linux', 'Linux-3080', {
    platform: 'linux',
    splashAvailable: false,
    ollama: { available: true },
    detected_engines: [{ type: 'ollama', running: true, models: ['qwen2.5-coder:32b'] }]
  });
  const nMac1 = makeNode('n-mac1', 'Tungs-Mac-Mini.local');
  const nMac2 = makeNode('n-mac2', 'Quangs-Mac-Mini.local');

  const ranked = pickStrongestAiNodesForEvolution([nLinux, nMac1, nMac2], 'n-linux', {
    preferredNodeIds: ['n-mac2', 'n-mac1']
  });
  assert.equal(ranked[0].targetNodeId, 'n-mac2');
  assert.equal(ranked[1].targetNodeId, 'n-mac1');
});
