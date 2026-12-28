import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferNodeCapabilities,
  rankNodesForTask,
  routeTaskWithFallback
} from '../src/capability-routing.mjs';
import { selectDynamicNumCtx } from '../src/bandit-router.mjs';
import { inferContextWindowForLead } from '../src/swarm.mjs';

test('inferNodeCapabilities prioritizes loadedModels, model meta, ollamaNumCtx, and hostSensor.max_ctx', () => {
  const fromLoaded = inferNodeCapabilities({
    nodeId: 'n-loaded',
    nodeName: 'Node Loaded',
    gpu: { vramGb: 24 },
    ollama: {
      available: true,
      loadedModels: [{ name: 'qwen3:14b', contextLength: 65536 }],
      models: [{ name: 'qwen3:14b', contextLength: 32768 }]
    }
  });
  assert.equal(fromLoaded.maxContext, 65536);

  const fromCfg = inferNodeCapabilities({
    nodeId: 'n-cfg',
    nodeName: 'Node Cfg',
    gpu: { vramGb: 24 },
    localAiConfig: { ollama: { ollamaNumCtx: 49152 } },
    ollama: { available: true, models: [{ name: 'llama3:8b' }] }
  });
  assert.equal(fromCfg.maxContext, 49152);

  const fromSensor = inferNodeCapabilities({
    nodeId: 'n-sensor',
    nodeName: 'Node Sensor',
    gpu: { vramGb: 24 },
    hostSensor: { node_state: 'READY', max_ctx: 65536, vram_free: 20 },
    ollama: { available: true, models: ['custom-model'] }
  });
  assert.equal(fromSensor.maxContext, 65536);
});

test('rankNodesForTask skips 8GB node (max_ctx=8192) for 20k-token request and picks 24GB node (65536)', () => {
  const node8gb = {
    nodeId: 'node-8gb',
    nodeName: 'PC 8GB',
    online: true,
    gpu: { vramGb: 8 },
    ram: { totalGb: 16 },
    hostSensor: { node_state: 'READY', max_ctx: 8192, vram_free: 7 },
    ollama: { available: true, models: ['qwen2.5-coder:7b'] }
  };
  const node24gb = {
    nodeId: 'node-24gb',
    nodeName: 'PC 24GB',
    online: true,
    gpu: { vramGb: 24 },
    ram: { totalGb: 64 },
    hostSensor: { node_state: 'READY', max_ctx: 65536, vram_free: 22 },
    ollama: { available: true, models: ['qwen3-coder:30b'] }
  };

  const ranked = rankNodesForTask([node8gb, node24gb], {
    instruction: 'Analyze architecture and refactor module',
    contextLength: 20000
  });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].nodeId, 'node-24gb');

  const cloudFallback = routeTaskWithFallback([node8gb], {
    instruction: 'Long refactor task',
    contextLength: 20000,
    allowCloudFallback: true
  });
  assert.equal(cloudFallback.target, 'cloud');
  assert.equal(cloudFallback.reason, 'NO_QUALIFIED_LOCAL_NODE');
});

test('selectDynamicNumCtx picks tiered ctx clamped to node maxContext and inferContextWindowForLead reads max_ctx', () => {
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 2000, outputHeadroom: 2048, nodeMaxContext: 65536 }), 8192);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 18000, outputHeadroom: 2048, nodeMaxContext: 65536 }), 32768);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 45000, outputHeadroom: 2048, nodeMaxContext: 65536 }), 65536);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 90000, outputHeadroom: 2048, nodeMaxContext: 131072 }), 131072);
  assert.equal(selectDynamicNumCtx({ estimatedInputTokens: 45000, outputHeadroom: 2048, nodeMaxContext: 16384 }), 16384);

  const win = inferContextWindowForLead({
    leadAi: { nodeId: 'node-24', engine: 'local-ai', model: 'qwen3:14b' },
    roster: [{ nodeId: 'node-24', max_ctx: 65536, loadedModels: [] }],
    config: { ollamaNumCtx: 0 }
  });
  assert.equal(win, 65536);
});
