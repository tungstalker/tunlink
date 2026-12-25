import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isVisionModel,
  getVisionModelsForNode,
  VISION_MODEL_MISSING_HINT
} from '../src/capability-routing.mjs';
import { selectSmartComputeStrategy } from '../src/autonomous-router.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

test('isVisionModel detects vision capabilities array and modern vision model names', () => {
  assert.equal(isVisionModel({ name: 'custom-local:latest', capabilities: ['completion', 'vision'] }), true);
  assert.equal(isVisionModel({ name: 'qwen2.5:3b', capabilities: ['completion', 'tools'] }), false);
  assert.equal(isVisionModel('qwen4:35b-a3b'), true);
  assert.equal(isVisionModel('qwen3.5:4b'), true);
  assert.equal(isVisionModel('gemma3:4b'), true);
  assert.equal(isVisionModel('moondream'), true);
  assert.equal(isVisionModel('qwen2.5:3b'), false);
  assert.equal(isVisionModel('deepseek-r1:8b'), false);
});

test('selectSmartComputeStrategy reroutes pinned text-only node to Vision node when image attached', () => {
  const roster = [
    {
      nodeId: 'node-text',
      nodeName: 'Text-Node',
      online: true,
      deviceType: 'desktop',
      platform: 'linux',
      vramGb: 4,
      ramGb: 11,
      ollamaAvailable: true,
      activeModel: 'qwen2.5:3b',
      models: ['qwen2.5:3b'],
      engines: ['local-ai']
    },
    {
      nodeId: 'node-vision',
      nodeName: 'Vision-Node',
      online: true,
      deviceType: 'desktop',
      platform: 'linux',
      vramGb: 24,
      ramGb: 62,
      ollamaAvailable: true,
      activeModel: 'qwen4:35b-a3b',
      models: ['qwen4:35b-a3b'],
      engines: ['local-ai']
    }
  ];
  const strat = selectSmartComputeStrategy({
    instruction: 'Ảnh này có gì?',
    roster,
    hasMedia: true,
    needsVision: true,
    preferredLead: { nodeId: 'node-text', engine: 'local-ai', model: 'qwen2.5:3b' }
  });
  assert.equal(strat.visionUnavailable, undefined);
  assert.equal(strat.leadAi?.nodeId, 'node-vision');
  assert.equal(strat.leadAi?.model, 'qwen4:35b-a3b');
  assert.match(strat.reason, /Vision/);
});

test('selectSmartComputeStrategy reports clear Vietnamese error when cluster has zero Vision models', () => {
  const roster = [
    {
      nodeId: 'node-text-only',
      nodeName: 'Text-Only',
      online: true,
      deviceType: 'desktop',
      platform: 'linux',
      vramGb: 4,
      ramGb: 8,
      ollamaAvailable: true,
      activeModel: 'qwen2.5:3b',
      models: ['qwen2.5:3b'],
      engines: ['local-ai']
    }
  ];
  const strat = selectSmartComputeStrategy({
    instruction: 'Đọc ảnh này giúp tôi',
    roster,
    hasMedia: true,
    needsVision: true
  });
  assert.equal(strat.visionUnavailable, true);
  assert.equal(strat.leadAi, null);
  assert.equal(strat.reason, VISION_MODEL_MISSING_HINT);
  assert.match(strat.reason, /moondream/);
  assert.match(strat.reason, /qwen2\.5vl:3b/);
  assert.match(strat.reason, /gemma3:4b/);
});

test('getVisionModelsForNode extracts vision models from ollama.models details', () => {
  const list = getVisionModelsForNode({
    ollama: {
      models: [
        { name: 'qwen2.5:3b', capabilities: ['completion'] },
        { name: 'my-vl-custom:7b', capabilities: ['completion', 'vision'] }
      ]
    },
    models: ['qwen2.5:3b', 'my-vl-custom:7b']
  });
  assert.deepEqual(list, ['my-vl-custom:7b']);
});

test('swarm.mjs direct mode always appends current user message and never attaches images to system role', () => {
  const src = fs.readFileSync(new URL('../src/swarm.mjs', import.meta.url), 'utf8');
  assert.equal(src.includes('messages: [...directMessages, { role: \'user\', content: directUserPrompt }]'), true);
  assert.equal(src.includes('imgTargetIdx'), true);
  assert.equal(src.includes("vErr.code = 'VISION_MODEL_REQUIRED'"), true);
});

test('SwarmOrchestrator._callNodeAiCore rejects with VISION_MODEL_REQUIRED when cluster has zero vision models', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vision-test-'));
  try {
  const orch = new SwarmOrchestrator({
    dataDir: tmpDir,
    getConfig: () => ({
      nodeId: 'n1',
      nodeName: 'TextNode',
      ollamaUrl: 'http://127.0.0.1:1',
      activeModel: 'qwen2.5:3b'
    }),
    getLinkedNodes: async () => [
      { nodeId: 'n1', nodeName: 'TextNode', online: true, ollama: { available: true, models: [{ name: 'qwen2.5:3b', capabilities: ['completion'] }] } }
    ],
    resolveTarget: () => ({
      isSelf: true,
      node: { nodeId: 'n1', nodeName: 'TextNode', online: true, ollama: { available: true, models: [{ name: 'qwen2.5:3b', capabilities: ['completion'] }] } }
    }),
    peerAuthHeaders: () => ({})
  });
  await assert.rejects(
    () => orch._callNodeAiCore({
      targetNodeId: 'n1',
      engine: 'local-ai',
      model: 'qwen2.5:3b',
      messages: [{ role: 'system', content: 'sys' }],
      prompt: 'Mô tả ảnh này',
      images: ['iVBORw0KGgo=']
    }),
    (err) => err?.code === 'VISION_MODEL_REQUIRED' && /moondream/.test(err.message)
  );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
