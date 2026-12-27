import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRoutingCategory,
  classifyTaskWeight,
  rankNodesForTask,
  pickBalancedNodeForTask
} from '../src/capability-routing.mjs';
import { selectBestLocalModelAcrossMesh } from '../src/autonomous-router.mjs';

const DUAL_GPU_NODE = {
  nodeId: 'node-679f1574',
  nodeName: 'tun-ubun-3080',
  online: true,
  isSelf: false,
  platform: 'linux',
  deviceType: 'desktop',
  vramGb: 24,
  vram_free: 23.19,
  ramGb: 62,
  node_state: 'LIGHT',
  active_model_tier: 'light',
  max_ctx: 65536,
  ollamaAvailable: true,
  models: ['qwen2.5-coder:7b', 'qwen4:35b-a3b'],
  activeModel: 'qwen4:35b-a3b',
  clis: ['agy', 'claude', 'codex', 'gemini'],
  engines: ['local-ai', 'external-api']
};

const HUB_1050_NODE = {
  nodeId: 'node-9888bc6c',
  nodeName: 'tungstalker-ubuntu24',
  online: true,
  isSelf: true,
  platform: 'linux',
  deviceType: 'desktop',
  vramGb: 4,
  vram_free: 1.01,
  ramGb: 11.1,
  node_state: 'READY',
  active_model_tier: 'full',
  max_ctx: 32768,
  ollamaAvailable: true,
  models: ['qwen2.5-coder:3b', 'qwen2.5:3b'],
  activeModel: 'qwen2.5:3b',
  clis: ['agy', 'opencode'],
  engines: ['local-ai', 'external-api']
};

test('website build prompts classify as coding & heavy', () => {
  const prompt = 'Làm 1 website bán phở hoàn chỉnh ở Mỹ có hình ảnh và video';
  assert.equal(classifyRoutingCategory(prompt), 'coding');
  assert.equal(classifyTaskWeight(prompt), 'heavy');
});

test('rankNodesForTask prioritizes 24GB dual-GPU LIGHT node over VRAM-starved 4GB GTX 1050', () => {
  const roster = [HUB_1050_NODE, DUAL_GPU_NODE];
  for (const cat of ['coding', 'reasoning', 'fast_chat']) {
    const ranked = rankNodesForTask(roster, {
      instruction: 'Làm 1 website bán phở hoàn chỉnh ở Mỹ',
      category: cat,
      heavyScore: 10
    });
    assert.equal(ranked[0].nodeId, DUAL_GPU_NODE.nodeId, `expected 3080+3060 first for ${cat}`);
    assert.ok(ranked[0].score > ranked[1].score);
  }
});

test('pickBalancedNodeForTask overflows light tasks to 24GB GPU when 4GB node has <2GB free VRAM', () => {
  const heavyPick = pickBalancedNodeForTask(
    [HUB_1050_NODE, DUAL_GPU_NODE],
    { instruction: 'Làm 1 website bán phở hoàn chỉnh' }
  );
  assert.equal(heavyPick.weight, 'heavy');
  assert.equal(heavyPick.node.nodeId, DUAL_GPU_NODE.nodeId);

  const lightOverflow = pickBalancedNodeForTask(
    [HUB_1050_NODE, DUAL_GPU_NODE],
    { instruction: 'Tóm tắt ngắn gọn đoạn log này' }
  );
  assert.equal(lightOverflow.weight, 'light');
  assert.equal(lightOverflow.node.nodeId, DUAL_GPU_NODE.nodeId);
});

test('selectBestLocalModelAcrossMesh picks 24GB dual-GPU over VRAM-starved 4GB Hub', () => {
  const res = selectBestLocalModelAcrossMesh({
    instruction: 'Làm 1 website bán phở hoàn chỉnh ở Mỹ',
    roster: [HUB_1050_NODE, DUAL_GPU_NODE]
  });
  assert.ok(res.recommended);
  assert.equal(res.recommended.nodeId, DUAL_GPU_NODE.nodeId);
});
