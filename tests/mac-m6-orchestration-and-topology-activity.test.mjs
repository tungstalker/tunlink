import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActivityMatrix } from '../src/activity-matrix.mjs';
import { mergeHubLiveMatrix } from '../src/topology-sync.mjs';
import { buildCanonicalTopologyPayload } from '../src/routing/index.mjs';
import { DailyTaskManager, scoreNodeForDailyOrchestration } from '../src/daily-tasks.mjs';

const MAC_QUANG = {
  nodeId: 'node-mac-quang',
  nodeName: 'Quangs-Mac-Mini.local',
  online: true,
  platform: 'darwin',
  deviceType: 'desktop',
  vramGb: 24,
  ramGb: 32,
  splashAvailable: true,
  splashModels: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
  detected_engines: [{ type: 'splash', running: true, active_models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'] }],
  gpu: { name: 'Apple M6', vramGb: 24 },
  ram: { totalGb: 32 }
};

const MAC_TUNG = {
  nodeId: 'node-mac-tung',
  nodeName: 'Tungs-Mac-Mini.local',
  online: true,
  platform: 'darwin',
  deviceType: 'desktop',
  vramGb: 24,
  ramGb: 32,
  splashAvailable: true,
  splashModels: ['mlx-community/Qwen4-35B-A3B-4bit'],
  detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }],
  gpu: { name: 'Apple M6', vramGb: 24 },
  ram: { totalGb: 32 }
};

const RTX_3080 = {
  nodeId: 'node-u3080',
  nodeName: 'TunU3080',
  online: true,
  platform: 'linux',
  deviceType: 'desktop',
  vramGb: 24,
  ramGb: 62,
  strataAvailable: true,
  strataModels: ['qwen2.5-coder:7b'],
  gpu: { name: 'RTX 3080 + 3060', vramGb: 24 },
  ram: { totalGb: 62 }
};

test('scoreNodeForDailyOrchestration ranks 35B Qwen4 Mac M6s far above 7B RTX 3080 even with lower RAM', () => {
  const sQuang = scoreNodeForDailyOrchestration(MAC_QUANG);
  const sTung = scoreNodeForDailyOrchestration(MAC_TUNG);
  const s3080 = scoreNodeForDailyOrchestration(RTX_3080);

  assert.equal(sQuang.engine, 'splash');
  assert.equal(sTung.engine, 'splash');
  assert.ok(sQuang.score > s3080.score + 50, `Expected Mac M6 (${sQuang.score}) >> RTX 3080 (${s3080.score})`);
  assert.ok(sTung.score > s3080.score + 50, `Expected Mac M6 (${sTung.score}) >> RTX 3080 (${s3080.score})`);
});

test('DailyTaskManager coordinates 1 Swarm job led by a 35B Mac M6 with sibling Mac M6 + RTX 3080 as co-workers & fails over cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-m6-dt-'));
  try {
    const dispatched = [];
    const mgr = new DailyTaskManager({
      storagePath: path.join(tmp, 'daily-tasks.json'),
      getConfig: () => ({ nodeId: 'node-host', leadAi: { nodeId: '__auto__' } }),
      getLinkedNodes: async () => [RTX_3080, MAC_QUANG, MAC_TUNG],
      swarm: {
        submitChatRequest: async (req) => {
          dispatched.push(req);
          if (dispatched.length === 1) throw new Error('first Mac temporarily busy');
          return { job: { id: 'swarm-m6-1' } };
        }
      }
    });

    const task = mgr.saveTask({
      title: 'Tự tiến hóa TunLink',
      prompt: 'Kiểm tra & tối ưu',
      scope: 'machines',
      mode: 'swarm',
      autoFailover: true,
      targetNodeIds: [RTX_3080.nodeId, MAC_QUANG.nodeId, MAC_TUNG.nodeId]
    });

    const res = await mgr.runTaskNow(task.id);
    assert.equal(res.ok, true);
    assert.equal(res.dispatchedCount, 1);
    assert.equal(dispatched.length, 2);
    // First attempt MUST be one of the 35B Mac M6s on splash, failover MUST hit the sibling 35B Mac M6!
    assert.equal(dispatched[0].leadAi.engine, 'splash');
    assert.equal(dispatched[1].leadAi.engine, 'splash');
    assert.notEqual(dispatched[0].leadAi.nodeId, dispatched[1].leadAi.nodeId);
    assert.equal(res.run.failoverChain.length, 1);
    assert.equal(res.run.collaboratorNodes.length, 2);
    assert.ok(res.run.triggerDetail.includes('Đồng phối hợp song song'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ActivityMatrix exposes splashActive/splashModels and elevates nodes with activeWorkByNode', () => {
  const mat = new ActivityMatrix();
  const activeWorkByNode = new Map([[MAC_QUANG.nodeId, new Map([['t1', { rootTaskId: 'r1', model: MAC_QUANG.splashModels[0] }]])]]);
  const snap = mat.getSnapshot([MAC_QUANG, MAC_TUNG], null, { activeWorkByNode, orchestratorBrainNodeId: MAC_QUANG.nodeId });

  const q = snap.nodes.find((n) => n.nodeId === MAC_QUANG.nodeId);
  const t = snap.nodes.find((n) => n.nodeId === MAC_TUNG.nodeId);
  assert.equal(q.splashActive, true);
  assert.equal(q.splashAvailable, true);
  assert.equal(q.splashModels[0], MAC_QUANG.splashModels[0]);
  assert.equal(q.state, 'running');
  assert.equal(q.busy, true);
  assert.equal(q.isOrchestratorBrain, true);
  assert.equal(t.splashActive, true);
  assert.equal(t.activeEngine, 'splash');
  assert.equal(t.state, 'idle');
});

test('mergeHubLiveMatrix & buildCanonicalTopologyPayload elevate remote Mac M6 nodes when running edges/flows target them', () => {
  const hubMatrix = {
    activeCount: 0,
    summary: 'idle',
    nodes: [
      { nodeId: MAC_QUANG.nodeId, nodeName: MAC_QUANG.nodeName, online: true, state: 'idle', busy: false },
      { nodeId: MAC_TUNG.nodeId, nodeName: MAC_TUNG.nodeName, online: true, state: 'idle', busy: false }
    ],
    flows: []
  };
  const localMatrix = {
    activeCount: 1,
    nodes: [
      { nodeId: MAC_QUANG.nodeId, nodeName: MAC_QUANG.nodeName, online: true, state: 'running', busy: true, splashActive: true, splashAvailable: true, splashModels: MAC_QUANG.splashModels, activeModel: MAC_QUANG.splashModels[0], activeEngine: 'splash' }
    ],
    flows: [
      { id: 'f1', fromNodeId: RTX_3080.nodeId, toNodeId: MAC_TUNG.nodeId, status: 'running', engine: 'splash', model: MAC_TUNG.splashModels[0], actionLabel: '🤖 Xử lý AI' }
    ]
  };
  const merged = mergeHubLiveMatrix(hubMatrix, localMatrix, { selfNodeId: RTX_3080.nodeId });
  const qMerged = merged.nodes.find((n) => n.nodeId === MAC_QUANG.nodeId);
  const tMerged = merged.nodes.find((n) => n.nodeId === MAC_TUNG.nodeId);
  assert.equal(qMerged.state, 'running');
  assert.equal(qMerged.busy, true);
  assert.equal(qMerged.splashActive, true);
  assert.equal(tMerged.state, 'running');
  assert.equal(tMerged.busy, true);

  const topo = buildCanonicalTopologyPayload({
    nodes: [{ nodeId: MAC_TUNG.nodeId, nodeName: MAC_TUNG.nodeName, online: true, state: 'idle', busy: false }],
    flows: [],
    activeJobs: [{ id: 'j1', status: 'running', subtasks: [{ nodeId: MAC_TUNG.nodeId, status: 'running', engine: 'splash', model: MAC_TUNG.splashModels[0], label: 'Audit' }] }],
    orchestratorNodeId: 'node-host'
  });
  const elevated = topo.nodes.find((n) => n.nodeId === MAC_TUNG.nodeId);
  assert.equal(elevated.state, 'running');
  assert.equal(elevated.busy, true);
  assert.equal(elevated.activeModel, MAC_TUNG.splashModels[0]);
});
