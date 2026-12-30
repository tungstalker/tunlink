import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ORCHESTRATOR_MODES,
  NodeAliasStore,
  OrchestratorBrainStore,
  extractBrainCandidates,
  selectOrchestratorBrain
} from '../src/routing/index.mjs';
import { handleOrchestratorRoutingRoutes } from '../src/routes/index.mjs';
import { createTier1SwarmCaller } from '../src/evolution/index.mjs';
import { ProvisionModelLedger } from '../ledger/index.mjs';

const makeSwarmNodes = () => ([
  {
    nodeId: 'node-ubuntu-3080',
    nodeName: 'tun-ubun-3080',
    platform: 'linux',
    online: true,
    gpu: { name: 'RTX 3080 + RTX 3060', vramGb: 24 },
    ollama: { available: true, models: [{ name: 'qwen2.5-coder:7b' }, { name: 'qwen2.5:3b' }] },
    fact_sheet: {
      host_state: 'IDLE',
      compute_slots: [
        { slot_id: 'gpu0', kind: 'cuda', vram_total_gb: 12, engines: ['ollama', 'comfyui'], loaded_models: ['qwen2.5-coder:7b'] },
        { slot_id: 'gpu1', kind: 'cuda', vram_total_gb: 12, engines: ['ollama'], loaded_models: ['qwen2.5:3b'] }
      ]
    }
  },
  {
    nodeId: 'node-mac-m4',
    nodeName: 'Tungs-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    gpu: { name: 'Apple M4', vramGb: 24 },
    splashModels: ['mlx-community/Qwen4-35B-A3B-4bit'],
    detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
  },
  {
    nodeId: 'node-huge-vram-small-model',
    nodeName: 'big-vram-7b',
    platform: 'linux',
    online: true,
    gpu: { name: 'Dual 24GB', vramGb: 48 },
    ollama: { available: true, models: [{ name: 'qwen2.5-coder:7b' }] }
  }
]);

describe('OrchestratorBrain 3-mode selection', () => {
  it('auto mode picks Mac Mini Qwen4-35B-A3B over qwen2.5-coder:7b regardless of raw VRAM', () => {
    assert.deepEqual(ORCHESTRATOR_MODES, ['auto', 'by_task', 'manual']);
    const aliasStore = new NodeAliasStore();
    aliasStore.set('node-mac-m4', 'Mac1');
    const ledger = new ProvisionModelLedger();
    ledger.recordModel({ node_id: 'node-mac-m4', engine: 'splash', model_id: 'mlx-community/Qwen4-35B-A3B-4bit', status: 'active', tok_per_sec: 45 });

    const picked = selectOrchestratorBrain({
      config: { mode: 'auto' },
      nodes: makeSwarmNodes(),
      ledger,
      aliasStore
    });
    assert.equal(picked.mode, 'auto');
    assert.equal(picked.node_id, 'node-mac-m4');
    assert.equal(picked.display_name, 'Mac1');
    assert.match(picked.model, /Qwen4-35B-A3B/);
    assert.match(picked.summary_label, /Tự động · Mac1/);
  });

  it('by_task routes reasoning to Qwen4-35B, media to CUDA slot, and triage to small model', () => {
    const nodes = makeSwarmNodes();
    const reasoning = selectOrchestratorBrain({ config: { mode: 'by_task' }, nodes, taskType: 'reasoning' });
    assert.equal(reasoning.node_id, 'node-mac-m4');

    const media = selectOrchestratorBrain({ config: { mode: 'by_task' }, nodes, taskType: 'media' });
    assert.equal(media.node_id === 'node-ubuntu-3080' || media.node_id === 'node-huge-vram-small-model', true);

    const ledger = new ProvisionModelLedger();
    ledger.recordModel({ node_id: 'node-ubuntu-3080', engine: 'ollama', model_id: 'qwen2.5:3b', status: 'active', tok_per_sec: 90 });
    const triage = selectOrchestratorBrain({ config: { mode: 'by_task' }, nodes, taskType: 'triage', ledger });
    assert.equal(triage.model, 'qwen2.5:3b');
  });

  it('manual mode pins online node and falls back safely with warning when offline', () => {
    const nodes = makeSwarmNodes();
    const pinned = selectOrchestratorBrain({
      config: { mode: 'manual', manual_node_id: 'node-ubuntu-3080', manual_model_id: 'qwen2.5-coder:7b' },
      nodes
    });
    assert.equal(pinned.node_id, 'node-ubuntu-3080');
    assert.equal(pinned.model, 'qwen2.5-coder:7b');
    assert.equal(pinned.fallback_used, false);
    assert.equal(pinned.warning, '');

    const offlineNodes = nodes.map((n) => (n.nodeId === 'node-ubuntu-3080' ? { ...n, online: false } : n));
    const fallback = selectOrchestratorBrain({
      config: { mode: 'manual', manual_node_id: 'node-ubuntu-3080', manual_model_id: 'qwen2.5-coder:7b' },
      nodes: offlineNodes
    });
    assert.equal(fallback.fallback_used, true);
    assert.equal(fallback.node_id, 'node-mac-m4');
    assert.match(fallback.warning, /offline/i);
  });

  it('auto disqualifies TunU3080 Mode B 12GB slot for Qwen4-35B-A3B and picks Mac Mini M6', () => {
    const nodes = [
      {
        nodeId: 'node-tunu3080',
        nodeName: 'TunU3080',
        platform: 'linux',
        online: true,
        gpu: { name: 'RTX 3080 + RTX 3060', vramGb: 24, count: 2 },
        ollama: { available: true, models: [{ name: 'Qwen4-35B-A3B-Q4' }, { name: 'qwen2.5-coder:7b' }] },
        fact_sheet: {
          host_state: 'IDLE',
          compute_slots: [
            { slot_id: 'gpu0', kind: 'cuda', vram_total_gb: 12, engines: ['ollama'], loaded_models: ['Qwen4-35B-A3B-Q4'] },
            { slot_id: 'gpu1', kind: 'cuda', vram_total_gb: 12, engines: ['ollama'], loaded_models: ['qwen2.5-coder:7b'] }
          ]
        }
      },
      {
        nodeId: 'node-mac-m6',
        nodeName: 'Mac Mini M6',
        platform: 'darwin',
        online: true,
        ram: { totalGb: 32 },
        gpu: { name: 'Apple M6', vramGb: 32 },
        splashModels: ['mlx-community/Qwen4-35B-A3B-4bit'],
        detected_engines: [{ type: 'splash', running: true, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
      }
    ];
    const ledger = new ProvisionModelLedger();
    ledger.recordModel({ node_id: 'node-mac-m6', engine: 'splash', model_id: 'mlx-community/Qwen4-35B-A3B-4bit', status: 'active', tok_per_sec: 52 });
    const picked = selectOrchestratorBrain({ config: { mode: 'auto' }, nodes, ledger });
    assert.equal(picked.node_id, 'node-mac-m6');
    assert.match(picked.model, /Qwen4-35B-A3B/);
    assert.notEqual(picked.node_id, 'node-tunu3080');
  });
});

describe('OrchestratorBrainStore, HTTP routes & ai-provisioner integration', () => {
  it('persists config across reloads and serves GET/PATCH /api/routing/orchestrator', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-brain-'));
    try {
      const filePath = path.join(tmpDir, 'brain.json');
      const store1 = new OrchestratorBrainStore({ filePath });
      const callRoute = async (method, body = {}) => {
        let out = null;
        const matched = await handleOrchestratorRoutingRoutes(
          { method },
          {},
          {
            phase: 'auth',
            pathname: '/api/routing/orchestrator',
            url: new URL('http://127.0.0.1:48788/api/routing/orchestrator'),
            orchestratorBrainStore: store1,
            sendJson: (_r, status, data) => { out = { status, data }; },
            readJsonBody: async () => body,
            resolveOrchestratorBrainState: async () => {
              const candidates = extractBrainCandidates(makeSwarmNodes());
              const cfg = store1.getConfig();
              return { config: cfg, candidates, resolved: selectOrchestratorBrain({ config: cfg, candidates }) };
            }
          }
        );
        assert.equal(matched, true);
        return out;
      };

      const bad = await callRoute('PATCH', { mode: 'invalid' });
      assert.equal(bad.status, 400);

      const saved = await callRoute('PATCH', { mode: 'by_task' });
      assert.equal(saved.status, 200);
      assert.equal(saved.data.config.mode, 'by_task');

      const store2 = new OrchestratorBrainStore({ filePath });
      assert.equal(store2.getConfig().mode, 'by_task');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('createTier1SwarmCaller respects resolveBrainFn before roster auto-discovery', async () => {
    let sentBody = null;
    const caller = createTier1SwarmCaller({
      resolveBrainFn: async () => ({ node_id: 'node-mac-m4', engine: 'splash', model: 'mlx-community/Qwen4-35B-A3B-4bit' }),
      fetchFn: async (url, opts) => {
        if (String(url).includes('/api/ai-bus/ask')) sentBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ ok: true, reply: '{}' }) };
      }
    });
    await caller('plan prompt');
    assert.equal(sentBody.targetNodeId, 'node-mac-m4');
    assert.equal(sentBody.engine, 'splash');
    assert.equal(sentBody.model, 'mlx-community/Qwen4-35B-A3B-4bit');
  });
});
