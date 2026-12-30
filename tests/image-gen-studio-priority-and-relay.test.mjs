import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { detectOrchestrationIntent } from '../src/project-orchestrator.mjs';
import { analyzePromptIntent, selectSmartComputeStrategy } from '../src/autonomous-router.mjs';
import {
  shouldRouteImageGenBeforeStudio,
  shouldRouteVideoGenComfyBeforeStudio,
  selectBestComfyMediaWorker
} from '../src/routing/index.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const CAFE_PROMPT = 'Tạo ảnh một quán cà phê Sài Gòn buổi tối mưa nhẹ, ánh đèn vàng ấm, phong cách điện ảnh';

function makeHubAndWorkerNodes({ withVideoPreset = false } = {}) {
  const presets = withVideoPreset
    ? ['z-image-turbo-int8', 'wan2.2-ti2v-5b']
    : ['z-image-turbo-int8'];
  return [
    {
      nodeId: 'node-9888bc6c',
      nodeName: 'tungstalker-ubuntu24',
      isSelf: true,
      online: true,
      platform: 'linux',
      deviceType: 'desktop',
      gpu: { name: 'GTX 1050', vramGb: 4 },
      vramGb: 4,
      ram: { totalGb: 16 },
      ramGb: 16,
      ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] },
      ollamaAvailable: true,
      models: ['qwen2.5:3b'],
      activeModel: 'qwen2.5:3b',
      clis: [],
      imageEngine: { installed: false, running: false, installedPresets: [] }
    },
    {
      nodeId: 'node-679f1574',
      nodeName: 'TunU3080',
      isSelf: false,
      online: true,
      platform: 'linux',
      deviceType: 'desktop',
      gpu: { name: 'RTX 3080', vramGb: 12 },
      vramGb: 12,
      ram: { totalGb: 64 },
      ramGb: 64,
      ollama: { available: true, models: [{ name: 'qwen2.5-coder:7b' }] },
      ollamaAvailable: true,
      models: ['qwen2.5-coder:7b'],
      activeModel: 'qwen2.5-coder:7b',
      clis: [],
      imageEngine: {
        installed: true,
        running: true,
        activePreset: 'z-image-turbo-int8',
        installedPresets: presets
      }
    }
  ];
}

async function waitForJobTerminal(swarm, job, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!swarm.activeJobIds.has(job.id) && !['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(job.status)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Job ${job.id} stuck in status=${job.status}`);
}

describe('Image-gen ComfyUI priority over Design Studio', () => {
  it('routes Saigon cafe image prompt to image-gen (ComfyUI on TunU3080), NOT Design Studio', () => {
    assert.equal(shouldRouteImageGenBeforeStudio(CAFE_PROMPT), true);
    const orch = detectOrchestrationIntent(CAFE_PROMPT);
    assert.equal(orch.mode, 'normal_chat');
    assert.deepEqual(orch.targetProducts, []);
    assert.equal(orch.reason, 'prefer_image_gen_comfyui');

    const intent = analyzePromptIntent(CAFE_PROMPT);
    assert.equal(intent.wantsImageGen, true);

    const roster = makeHubAndWorkerNodes();
    const strat = selectSmartComputeStrategy({
      instruction: CAFE_PROMPT,
      roster,
      aiPool: { getPublicState: () => ({ rotation: {}, apiProviders: [], cliAccounts: [], webAiChannels: [] }), buildCliQuotaGraph: () => ({ items: [] }) }
    });
    assert.equal(strat.leadAi.engine, 'image-gen');
    assert.equal(strat.leadAi.nodeId, 'node-679f1574');
    assert.equal(strat.leadAi.nodeName, 'TunU3080');
    assert.equal(strat.leadAi.model, 'z-image-turbo-int8');
  });

  it('keeps explicit SVG/vector/UI/web prompts routed to Design Studio / Orchestrator', () => {
    const svgPrompt = 'Thiết kế logo SVG vector cho quán cà phê';
    assert.equal(shouldRouteImageGenBeforeStudio(svgPrompt), false);
    assert.equal(analyzePromptIntent(svgPrompt).wantsImageGen, false);
    const svgOrch = detectOrchestrationIntent(svgPrompt);
    assert.equal(svgOrch.mode, 'delta_subtask');
    assert.deepEqual(svgOrch.targetProducts, ['design']);

    const webOrch = detectOrchestrationIntent('Làm 1 website hoàn chỉnh về quán cà phê Sài Gòn');
    assert.equal(webOrch.mode, 'full_project');
    assert.ok(webOrch.targetProducts.includes('design'));
    assert.ok(webOrch.targetProducts.includes('web'));
  });

  it('routes standalone Wan 2.2 video prompt to ComfyUI video worker instead of Design/Video Studio', () => {
    const videoPrompt = 'Tạo video Wan 2.2 cảnh mưa Sài Gòn buổi tối';
    assert.equal(shouldRouteVideoGenComfyBeforeStudio(videoPrompt), true);
    const orch = detectOrchestrationIntent(videoPrompt);
    assert.equal(orch.mode, 'normal_chat');
    assert.equal(orch.reason, 'prefer_video_gen_comfyui');

    const nodes = makeHubAndWorkerNodes({ withVideoPreset: true });
    const pick = selectBestComfyMediaWorker(nodes, { mediaKind: 'video' });
    assert.ok(pick);
    assert.equal(pick.node.nodeId, 'node-679f1574');
    assert.equal(pick.presetId, 'wan2.2-ti2v-5b');

    const strat = selectSmartComputeStrategy({
      instruction: videoPrompt,
      roster: nodes,
      aiPool: { getPublicState: () => ({ rotation: {}, apiProviders: [], cliAccounts: [], webAiChannels: [] }), buildCliQuotaGraph: () => ({ items: [] }) }
    });
    assert.equal(strat.leadAi.engine, 'image-gen');
    assert.equal(strat.leadAi.nodeId, 'node-679f1574');
    assert.equal(strat.leadAi.model, 'wan2.2-ti2v-5b');
  });

  it('E2E: Hub chat dispatches image-gen directly to callMeshGenerateImage and renders image inline without subtasks/projects', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-comfy-relay-'));
    try {
      const nodes = makeHubAndWorkerNodes();
      const cfg = {
        nodeId: 'node-9888bc6c',
        nodeName: 'tungstalker-ubuntu24',
        swarms: {},
        ollamaUrl: 'http://127.0.0.1:11434',
        activeModel: 'qwen2.5:3b',
        projects: []
      };
      const meshCalls = [];
      const swarm = new SwarmOrchestrator({
        dataDir: tmp,
        getConfig: () => cfg,
        getLinkedNodes: async () => nodes,
        resolveTarget: (id) => {
          const n = nodes.find((x) => x.nodeId === id) || nodes[0];
          return { isSelf: n.isSelf, node: n, baseUrl: '', peer: {} };
        },
        peerAuthHeaders: () => ({}),
        callMeshGenerateImage: async (args) => {
          meshCalls.push(args);
          return {
            ok: true,
            mode: 'local-comfyui',
            providerName: 'Local ComfyUI',
            model: 'z-image-turbo-int8',
            mimeType: 'image/png',
            imageUrl: '/api/ai-pool/images/cafe.png',
            servedByNodeId: 'node-679f1574',
            servedByNodeName: 'TunU3080'
          };
        }
      });
      swarm.scheduleAutoTitleConversation = () => {};

      const { job } = await swarm.submitChatRequest({ text: CAFE_PROMPT, mode: 'auto' });
      await waitForJobTerminal(swarm, job);

      assert.equal(job.mode, 'direct');
      assert.equal(job.subtasks.length, 0);
      assert.equal(cfg.projects.length, 0);
      assert.equal(meshCalls.length, 1);
      assert.equal(meshCalls[0].prompt, CAFE_PROMPT);
      assert.equal(meshCalls[0].model, 'z-image-turbo-int8');
      assert.match(job.finalSummary, /!\[.*\]\(\/api\/ai-pool\/images\/cafe\.png\)/);
      assert.match(job.finalSummary, /TunU3080/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
