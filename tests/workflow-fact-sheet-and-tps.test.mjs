/**
 * Tests for Fact-Sheet Workflow Hardware, Capability Stages, Per-Profile Settings,
 * and Real tok_per_sec Propagation (no fabricated numbers).
 * Based on Tungs-Mac-Mini.local draft (aligned to exact TunLink API signatures by Agy).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  inspectNodeComputeProfile,
  summarizeClusterCompute,
  buildCapabilityStages,
  buildCanonicalTopologyPayload,
  callOpenAiEngineChat,
  ProfileSettingsStore
} from '../src/routing/index.mjs';
import { handleProfileSettingsRoutes } from '../src/routes/profile-settings-routes.mjs';
import { WorkflowEngine } from '../src/workflow-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let TunLinkTopoHelpers;

function loadTopologyHelpers() {
  const code = fs.readFileSync(path.resolve(__dirname, '../public/topology-helpers.js'), 'utf8');
  const sandbox = { globalThis: {}, window: {} };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  TunLinkTopoHelpers = sandbox.globalThis.TunLinkTopoHelpers;
  assert.ok(TunLinkTopoHelpers, 'TunLinkTopoHelpers must be attached to globalThis');
}

describe('Fact Sheet Hardware Recognition', () => {
  const appleSiliconNode = {
    nodeId: 'mac-mini-tung',
    nodeName: 'Tungs-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    fact_sheet: {
      compute_slots: [
        {
          slot_id: 'unified0',
          kind: 'unified_ram',
          vram_total_gb: 48,
          vram_free_gb: 36,
          engines: ['splash'],
          loaded_models: ['mlx-community/Qwen4-35B-A3B-4bit']
        }
      ]
    },
    detected_engines: [
      {
        type: 'splash',
        running: true,
        max_concurrency: 4,
        active_models: ['mlx-community/Qwen4-35B-A3B-4bit']
      }
    ]
  };

  const splitGpuNode = {
    nodeId: 'tunu3080',
    nodeName: 'TunU3080',
    platform: 'linux',
    online: true,
    fact_sheet: {
      compute_slots: [
        { slot_id: 'gpu0', kind: 'cuda', name: 'RTX 3080', vram_total_gb: 12, vram_free_gb: 10, engines: ['ollama'], loaded_models: [] },
        { slot_id: 'gpu1', kind: 'cuda', name: 'RTX 3060', vram_total_gb: 12, vram_free_gb: 11, engines: ['ollama'], loaded_models: [] }
      ]
    }
  };

  const gtx1050Node = {
    nodeId: 'ubuntu24',
    nodeName: 'tungstalker-ubuntu24',
    platform: 'linux',
    online: true,
    fact_sheet: {
      compute_slots: [
        { slot_id: 'gpu0', kind: 'cuda', name: 'GTX 1050', vram_total_gb: 4, vram_free_gb: 3.5, engines: ['ollama'], loaded_models: [] }
      ]
    }
  };

  it('recognizes Apple Silicon Mac Mini with unified RAM and Splash concurrency', () => {
    const p = inspectNodeComputeProfile(appleSiliconNode);
    assert.equal(p.isAppleSilicon, true);
    assert.equal(p.unifiedRamTotalGb, 48);
    assert.equal(p.unifiedRamFreeGb, 36);
    assert.equal(p.maxConcurrency, 4);
    assert.equal(p.primaryRole, 'llm-worker');
    assert.equal(p.primaryEngine, 'splash');
  });

  it('keeps Mode B split-GPU slots separate (maxSlotVramGb=12, not 24)', () => {
    const p = inspectNodeComputeProfile(splitGpuNode);
    assert.equal(p.slots.length, 2);
    assert.equal(p.maxSlotVramGb, 12);
    assert.equal(p.dedicatedVramTotalGb, 24);
    assert.equal(p.primaryRole, 'llm-worker');
  });

  it('classifies <=4GB GPU (GTX 1050) as embed/ocr/cpu', () => {
    const p = inspectNodeComputeProfile(gtx1050Node);
    assert.equal(p.slots[0].role, 'embed/ocr/cpu');
    assert.equal(p.slots[0].isPrimaryLlm, false);
    assert.equal(p.primaryRole, 'embed/ocr/cpu');
  });

  it('summarizeClusterCompute aggregates Apple Silicon, split CUDA, and <=4GB nodes', () => {
    const s = summarizeClusterCompute([appleSiliconNode, splitGpuNode, gtx1050Node]);
    assert.equal(s.onlineDesktopCount, 3);
    assert.equal(s.appleSiliconNodes, 1);
    assert.equal(s.totalUnifiedRamGb, 48);
    assert.equal(s.cudaGpuNodes, 2);
    assert.equal(s.cudaSlotCount, 3);
    assert.equal(s.embedOnlyGpuNodes, 1);
    assert.equal(s.maxSingleSlotVramGb, 12);
    assert.ok(s.totalEffectiveConcurrency >= 6, `Expected >=6, got ${s.totalEffectiveConcurrency}`);
  });
});

describe('Capability-Based 5 Stages', () => {
  const nodes = [
    { nodeId: 'embed-1', nodeName: 'Nitro5', platform: 'linux', online: true, fact_sheet: { compute_slots: [{ slot_id: 'gpu0', kind: 'cuda', vram_total_gb: 4, vram_free_gb: 3 }] } }
  ];

  it('builds 5 capability stages with Brain planner, RemGraph researcher, cross-review, and shell tester', () => {
    const stages = buildCapabilityStages({
      presetId: 'hardware-optimal',
      nodes,
      orchestratorBrain: { node_id: 'mac-1', engine: 'splash', model: 'Qwen4-35B-A3B' },
      contextOptimizer: { enabled: true, provider: 'rem-graph' },
      remGraphAvailable: true
    });
    assert.equal(stages.length, 5);
    assert.equal(stages[0].id, 'planner');
    assert.equal(stages[0].preferredNodeId, 'mac-1');
    assert.equal(stages[0].preferredEngine, 'splash');
    assert.equal(stages[1].id, 'researcher');
    assert.equal(stages[1].useRemGraph, true);
    assert.equal(stages[1].preferredNodeId, 'embed-1');
    assert.equal(stages[2].id, 'coder');
    assert.equal(stages[2].parallel, true);
    assert.equal(stages[3].id, 'reviewer');
    assert.equal(stages[3].enabled, true);
    assert.equal(stages[3].crossNodeReview, true);
    assert.equal(stages[3].swarmShield, true);
    assert.equal(stages[4].id, 'tester');
    assert.equal(stages[4].preferredEngine, 'shell');
    assert.equal(stages[4].gpuRequired, false);
  });

  it('disables researcher.useRemGraph when contextOptimizer.enabled is false', () => {
    const stages = buildCapabilityStages({
      nodes,
      contextOptimizer: { enabled: false, provider: 'rem-graph' }
    });
    assert.equal(stages[1].useRemGraph, false);
  });
});

describe('Per-Profile Workflow Settings Route', () => {
  let tmpDir;
  let store;
  let workflowEngine;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-wf-prof-'));
    store = new ProfileSettingsStore({ filePath: path.join(tmpDir, 'profile-settings.json') });
    workflowEngine = new WorkflowEngine({ dataDir: tmpDir });
  });

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function callRoute(method, pathname, query = {}, body = {}) {
    let status = 0;
    let payload = null;
    const url = new URL(`http://127.0.0.1${pathname}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const req = { method, headers: {} };
    const res = {};
    await handleProfileSettingsRoutes(req, res, {
      pathname,
      url,
      profileSettingsStore: store,
      workflowEngine,
      sendJson: (_r, code, data) => { status = code; payload = data; },
      readJsonBody: async () => body
    });
    return { status, payload };
  }

  it('persists workflow_mode independently for default vs work profiles', async () => {
    const p1 = await callRoute('PATCH', '/api/profiles/settings', {}, { profile_id: 'default', workflow_mode: 'gpu-vram-first' });
    assert.equal(p1.status, 200);
    assert.equal(p1.payload.workflow_preset_id, 'parallel-gpu-swarm');

    const p2 = await callRoute('PATCH', '/api/profiles/settings', {}, { profile_id: 'work', workflow_mode: 'quality-first' });
    assert.equal(p2.status, 200);
    assert.equal(p2.payload.workflow_preset_id, 'code-review-verify');

    const g1 = await callRoute('GET', '/api/profiles/settings', { profile: 'default' });
    const g2 = await callRoute('GET', '/api/profiles/settings', { profile: 'work' });
    assert.equal(g1.payload.settings.workflow_mode, 'gpu-vram-first');
    assert.equal(g1.payload.workflow_preset_id, 'parallel-gpu-swarm');
    assert.equal(g2.payload.settings.workflow_mode, 'quality-first');
    assert.equal(g2.payload.workflow_preset_id, 'code-review-verify');
    assert.equal(workflowEngine.getGlobalProfile().presetId, 'parallel-gpu-swarm');
  });
});

describe('Real tok_per_sec (no fake numbers)', () => {
  before(() => {
    loadTopologyHelpers();
  });

  it('callOpenAiEngineChat returns real tok_per_sec from timings', async () => {
    const res = await callOpenAiEngineChat({
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen4-35B-A3B',
      prompt: 'hi',
      fetchFn: async () => ({
        ok: true,
        text: async () => JSON.stringify({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          timings: { predicted_per_second: 142.4 }
        })
      })
    });
    assert.equal(res.tok_per_sec, 142.4);
  });

  it('callOpenAiEngineChat returns tok_per_sec null when timings/usage absent', async () => {
    const res = await callOpenAiEngineChat({
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Qwen4-35B-A3B',
      prompt: 'hi',
      fetchFn: async () => ({
        ok: true,
        text: async () => JSON.stringify({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
        })
      })
    });
    assert.equal(res.tok_per_sec, null);
  });

  it('buildCanonicalTopologyPayload preserves tok_per_sec on edges and nodes', () => {
    const payload = buildCanonicalTopologyPayload({
      nodes: [
        { nodeId: 'a', nodeName: 'Mac Mini', tok_per_sec: 142.4, avg_tok_per_sec: 118.2 },
        { nodeId: 'b', nodeName: 'Ubuntu', tok_per_sec: null, avg_tok_per_sec: null }
      ],
      flows: [
        { id: 'f1', source_id: 'a', target_id: 'b', status: 'running', tok_per_sec: 142.4 },
        { id: 'f2', source_id: 'b', target_id: 'a', status: 'running', tok_per_sec: null }
      ]
    });
    assert.equal(payload.edges[0].tok_per_sec, 142.4);
    assert.equal(payload.edges[1].tok_per_sec, null);
    assert.equal(payload.nodes[0].tok_per_sec, 142.4);
    assert.equal(payload.nodes[0].avg_tok_per_sec, 118.2);
    assert.equal(payload.nodes[1].tok_per_sec, null);
    assert.equal(payload.nodes[1].avg_tok_per_sec, null);
  });

  it('TunLinkTopoHelpers.buildEdgeTooltipData formats ~142 tok/s or empty when null', () => {
    const t1 = TunLinkTopoHelpers.buildEdgeTooltipData({ from: 'a', to: 'b', tok_per_sec: 142.4, active: true });
    const t2 = TunLinkTopoHelpers.buildEdgeTooltipData({ from: 'a', to: 'b', tok_per_sec: null, active: true });
    assert.equal(t1.tokPerSecText, '~142 tok/s');
    assert.equal(t2.tokPerSecText, '');
  });
});
