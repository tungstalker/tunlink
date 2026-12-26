import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inferNodeCapabilities,
  classifyTaskWeight,
  pickBalancedNodeForTask
} from '../src/capability-routing.mjs';
import { buildAiRoster, SwarmOrchestrator } from '../src/swarm.mjs';
import { checkModelPullResources, startPullOllamaModelVerified } from '../src/ai-models.mjs';

test('inferNodeCapabilities classifies 4GB local-AI node as gpu-light/light (not penalized thin)', () => {
  const light = inferNodeCapabilities({
    nodeId: 'n-1050',
    nodeName: 'tungstalker-ubuntu24',
    online: true,
    platform: 'linux',
    gpu: { name: 'GTX 1050', vramGb: 4 },
    ram: { totalGb: 11.1 },
    ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] }
  });
  assert.equal(light.tier, 'gpu-light');
  assert.equal(light.swarmTier, 'light');
  assert.ok(light.capabilities.includes('light'));

  const heavy = inferNodeCapabilities({
    nodeId: 'n-3080',
    nodeName: 'tun-ubun-3080',
    online: true,
    platform: 'linux',
    gpu: { name: 'RTX 3080 + 3060', vramGb: 24 },
    ram: { totalGb: 62 },
    ollama: { available: true, models: [{ name: 'qwen4:35b-a3b', capabilities: ['completion', 'vision'] }] }
  });
  assert.equal(heavy.tier, 'gpu-heavy');
  assert.equal(heavy.swarmTier, 'heavy');
  assert.ok(heavy.capabilities.includes('heavy'));
  assert.ok(heavy.capabilities.includes('vision'));
});

test('classifyTaskWeight separates light, heavy, and vision tasks accurately', () => {
  assert.equal(classifyTaskWeight('Lọc log lỗi 500 và tóm tắt'), 'light');
  assert.equal(classifyTaskWeight('Viết unit test ngắn cho hàm formatDate'), 'light');
  assert.equal(classifyTaskWeight('Refactor toàn bộ kiến trúc auth đa file'), 'heavy');
  assert.equal(classifyTaskWeight('Phân tích sâu', { contextLength: 16000 }), 'heavy');
  assert.equal(classifyTaskWeight('Xem ảnh chụp màn hình', { hasMedia: true }), 'vision');
});

test('pickBalancedNodeForTask round-robins light tasks across light nodes and shields heavy GPU', () => {
  const nodes = [
    {
      nodeId: 'node-heavy',
      nodeName: 'RTX-3080',
      online: true,
      gpu: { vramGb: 24 },
      ram: { totalGb: 62 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }
    },
    {
      nodeId: 'node-light-a',
      nodeName: 'GTX-1050',
      online: true,
      gpu: { vramGb: 4 },
      ram: { totalGb: 11.1 },
      ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] }
    },
    {
      nodeId: 'node-light-b',
      nodeName: 'WIN-8GB',
      online: true,
      gpu: { vramGb: 8 },
      ram: { totalGb: 16 },
      ollama: { available: true, models: [{ name: 'qwen3.5:4b' }] }
    }
  ];
  const rr = { lightCursor: 0 };
  const p1 = pickBalancedNodeForTask(nodes, { instruction: 'Tóm tắt đoạn log này' }, { roundRobinState: rr });
  const p2 = pickBalancedNodeForTask(nodes, { instruction: 'Viết boilerplate JSON schema' }, { roundRobinState: rr });
  assert.equal(p1.weight, 'light');
  assert.equal(p2.weight, 'light');
  assert.notEqual(p1.node.nodeId, 'node-heavy');
  assert.notEqual(p2.node.nodeId, 'node-heavy');
  assert.notEqual(p1.node.nodeId, p2.node.nodeId);

  const pHeavy = pickBalancedNodeForTask(nodes, { instruction: 'Refactor toàn bộ kiến trúc đa file' }, { roundRobinState: rr });
  assert.equal(pHeavy.weight, 'heavy');
  assert.equal(pHeavy.node.nodeId, 'node-heavy');
});

test('pickBalancedNodeForTask overflows light task to spare heavy GPU when 4GB light node is saturated', () => {
  const nodes = [
    {
      nodeId: 'node-heavy',
      nodeName: 'RTX-3080',
      online: true,
      gpu: { vramGb: 24 },
      ram: { totalGb: 62 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }
    },
    {
      nodeId: 'node-light-4g',
      nodeName: 'GTX-1050',
      online: true,
      gpu: { vramGb: 4 },
      ram: { totalGb: 11.1 },
      ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] }
    }
  ];
  const rr = { lightCursor: 0 };
  const idlePick = pickBalancedNodeForTask(nodes, { instruction: 'Tóm tắt log ngắn' }, { roundRobinState: rr, activeWorkByNode: new Map() });
  assert.equal(idlePick.node.nodeId, 'node-light-4g');

  const busyMap = new Map([['node-light-4g', 1]]);
  const overflowPick = pickBalancedNodeForTask(nodes, { instruction: 'Tóm tắt log ngắn thứ 2' }, { roundRobinState: rr, activeWorkByNode: busyMap });
  assert.equal(overflowPick.node.nodeId, 'node-heavy');
  assert.match(overflowPick.reason, /bão hòa/);
});

test('buildAiRoster separates online heartbeat from active_work and populates capabilities', () => {
  const activeWorkByNode = new Map();
  const bucket = new Map();
  bucket.set('w-1', { taskId: 'w-1', rootTaskId: 'root-1', model: 'qwen2.5:3b', startedAt: Date.now() });
  activeWorkByNode.set('n-1', bucket);
  const roster = buildAiRoster([
    {
      nodeId: 'n-1',
      nodeName: 'Light-1',
      online: true,
      platform: 'linux',
      gpu: { vramGb: 4 },
      ram: { totalGb: 11.1 },
      ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] }
    },
    {
      nodeId: 'n-2',
      nodeName: 'Idle-1',
      online: true,
      platform: 'linux',
      gpu: { vramGb: 24 },
      ram: { totalGb: 62 },
      ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] }
    }
  ], { activeWorkByNode });

  const r1 = roster.find((r) => r.nodeId === 'n-1');
  const r2 = roster.find((r) => r.nodeId === 'n-2');
  assert.equal(r1.online, true);
  assert.equal(r1.active_work.count, 1);
  assert.equal(r1.active_work.busy, true);
  assert.equal(r1.tier, 'light');
  assert.ok(r1.capabilities.includes('light'));

  assert.equal(r2.online, true);
  assert.equal(r2.active_work.count, 0);
  assert.equal(r2.active_work.busy, false);
  assert.equal(r2.tier, 'heavy');
  assert.ok(r2.capabilities.includes('vision'));
});

test('checkModelPullResources blocks oversized models on low disk or RAM+VRAM and allows light models', async () => {
  const lowDisk = checkModelPullResources('qwen2.5:7b', {
    diskFreeBytes: 4 * 1024 ** 3,
    ramTotalGb: 64,
    vramGb: 24
  });
  assert.equal(lowDisk.blocked, true);
  assert.match(lowDisk.reason, /ổ đĩa/);

  const lowMem = checkModelPullResources('llama3.1:405b', {
    diskFreeBytes: 500 * 1024 ** 3,
    ramTotalGb: 64,
    vramGb: 24
  });
  assert.equal(lowMem.blocked, true);
  assert.match(lowMem.reason, /RAM\+VRAM/);

  const lightOk = checkModelPullResources('moondream', {
    diskFreeBytes: 20 * 1024 ** 3,
    ramTotalGb: 8,
    vramGb: 0
  });
  assert.equal(lightOk.ok, true);
  assert.equal(lightOk.blocked, false);

  const blockedPull = await startPullOllamaModelVerified('http://127.0.0.1:1', 'llama3.1:405b', {
    resourceOverrides: { diskFreeBytes: 500 * 1024 ** 3, ramTotalGb: 16, vramGb: 4 }
  });
  assert.equal(blockedPull.ok, false);
  assert.equal(blockedPull.blockedByResourceGuard, true);
});

test('SwarmOrchestrator dispatch telemetry persists JSONL entries and reads them back', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-telemetry-test-'));
  try {
    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      getConfig: () => ({ nodeId: 'n1', nodeName: 'Self' }),
      getLinkedNodes: async () => [],
      resolveTarget: () => null,
      peerAuthHeaders: () => ({})
    });
    orch.recordDispatchTelemetry({
      root_task_id: 'root-xyz',
      subtask_id: 's1',
      node_id: 'node-9888bc6c',
      node_name: 'tungstalker-ubuntu24',
      model: 'qwen2.5:3b',
      weight: 'light',
      duration_ms: 1234,
      tokens: 88,
      ok: true
    });
    const entries = orch.getDispatchTelemetry(10);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].root_task_id, 'root-xyz');
    assert.equal(entries[0].node_id, 'node-9888bc6c');
    assert.equal(entries[0].duration_ms, 1234);
    assert.equal(entries[0].tokens, 88);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
