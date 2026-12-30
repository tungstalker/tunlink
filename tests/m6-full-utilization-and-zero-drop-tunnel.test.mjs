import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopOutboundTunnelClient } from '../src/agent-tunnel.mjs';
import {
  pickStrongestAiNodeForEvolution,
  pickStrongestAiNodesForEvolution,
  buildSwarmResearchFanOutSubtasks
} from '../src/evolution/index.mjs';
import { SelfEvolveManager } from '../src/self-evolve.mjs';

describe('Zero-drop NAT-safe tunnel candidate priority', () => {
  it('orders public remoteUrl -> Tailscale -> LAN for reliable cross-NAT reconnect', () => {
    const client = new DesktopOutboundTunnelClient({ getConfig: () => ({}) });
    const cands = client.getPeerCandidates(
      {
        remoteUrl: 'https://hub.example.com',
        tailscaleIp: '100.64.0.10',
        lanIp: '192.168.1.100',
        httpPort: 48788
      },
      {}
    );
    assert.deepEqual(cands, [
      'https://hub.example.com',
      'http://100.64.0.10:48788',
      'http://192.168.1.100:48788'
    ]);
  });
});

describe('Mac Mini M6 Splash 4x saturation routing', () => {
  it('picks Apple M6 Splash 24GB (4x concurrency) over RTX 3080 Ollama 24GB and GTX 1050 4GB', () => {
    const nodes = [
      { nodeId: 'node-gpu', nodeName: 'GPU-3080', online: true, vramGb: 24, ollama: { available: true }, activeModel: 'qwen2.5-coder:7b' },
      { nodeId: 'node-hub', nodeName: 'Hub-1050', online: true, vramGb: 4, ollama: { available: true }, activeModel: 'qwen2.5-coder:3b' },
      {
        nodeId: 'node-mac',
        nodeName: 'Mac-M6',
        online: true,
        platform: 'darwin',
        ram: { totalGb: 32 },
        splashAvailable: true,
        splashModels: ['model-m6-4bit'],
        maxConcurrency: 4
      }
    ];
    const picked = pickStrongestAiNodeForEvolution(nodes, 'node-gpu');
    assert.equal(picked.targetNodeId, 'node-mac');
    assert.equal(picked.engine, 'splash');
    assert.equal(picked.model, 'model-m6-4bit');
    assert.equal(picked.maxConcurrency, 4);
  });

  it('falls back cleanly when no online node has an engine', () => {
    const picked = pickStrongestAiNodeForEvolution([{ nodeId: 'node-off', online: false }], 'node-self');
    assert.deepEqual(picked, { targetNodeId: 'node-self', engine: 'local-ai', model: '', maxConcurrency: 1, nodeName: '' });
  });

  it('buildSwarmResearchFanOutSubtasks pins 4 heavy tasks to strongestNodeId and leaves 2 for siblings', () => {
    const subs = buildSwarmResearchFanOutSubtasks({ strongestNodeId: 'node-mac' });
    assert.equal(subs.length, 6);
    const pinned = subs.filter((s) => s.targetNodeId === 'node-mac');
    const unpinned = subs.filter((s) => !s.targetNodeId);
    assert.equal(pinned.length, 4);
    assert.equal(unpinned.length, 2);
  });

  it('SelfEvolveManager._resolveBestAiTarget picks online Mac M6 Splash when leadAi is __auto__', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-m6-target-'));
    try {
      const mgr = new SelfEvolveManager({
        dataDir: tmp,
        getConfig: () => ({ nodeId: 'node-gpu', leadAi: { nodeId: '__auto__' } }),
        swarm: {
          getLinkedNodes: async () => [
            { nodeId: 'node-gpu', online: true, vramGb: 24, ollama: { available: true } },
            { nodeId: 'node-mac', online: true, platform: 'darwin', ram: { totalGb: 32 }, splashAvailable: true, splashModels: ['m6-fast'], maxConcurrency: 4 }
          ]
        }
      });
      const best = await mgr._resolveBestAiTarget({ nodeId: 'node-gpu', leadAi: { nodeId: '__auto__' } });
      assert.equal(best.targetNodeId, 'node-mac');
      assert.equal(best.engine, 'splash');
      assert.equal(best.model, 'm6-fast');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('splits 4 heavy R&D tasks 2+2 across TWO Mac Mini M6 Splash nodes and prefers idle M6 over busy M6', () => {
    const nodes = [
      {
        nodeId: 'node-mac-quang',
        nodeName: 'Quangs-Mac-Mini.local',
        online: true,
        platform: 'darwin',
        vramGb: 24,
        ram: { totalGb: 32 },
        busy: true,
        detected_engines: [{ type: 'splash', running: true, max_concurrency: 4, active_models: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'] }]
      },
      {
        nodeId: 'node-mac-tung',
        nodeName: 'Tungs-Mac-Mini.local',
        online: true,
        platform: 'darwin',
        vramGb: 24,
        ram: { totalGb: 32 },
        busy: false,
        detected_engines: [{ type: 'splash', running: true, max_concurrency: 4, active_models: ['mlx-community/Qwen4-35B-A3B-4bit'] }]
      }
    ];

    const pool = pickStrongestAiNodesForEvolution(nodes, 'node-hub');
    assert.equal(pool.length, 2);
    // Idle Mac Mini must be ranked ahead of busy Mac Mini
    assert.equal(pool[0].targetNodeId, 'node-mac-tung');
    assert.equal(pool[0].model, 'mlx-community/Qwen4-35B-A3B-4bit');
    assert.equal(pool[1].targetNodeId, 'node-mac-quang');

    const subs = buildSwarmResearchFanOutSubtasks({
      strongestNodeIds: pool.map((p) => p.targetNodeId)
    });
    assert.equal(subs.filter((s) => s.targetNodeId === 'node-mac-tung').length, 2);
    assert.equal(subs.filter((s) => s.targetNodeId === 'node-mac-quang').length, 2);

    // When both are idle, roundRobinState alternates single-node evolution calls evenly
    const idleNodes = nodes.map((n) => ({ ...n, busy: false }));
    const rr = { evolutionCursor: 0 };
    const p1 = pickStrongestAiNodeForEvolution(idleNodes, 'node-hub', { roundRobinState: rr });
    const p2 = pickStrongestAiNodeForEvolution(idleNodes, 'node-hub', { roundRobinState: rr });
    assert.notEqual(p1.targetNodeId, p2.targetNodeId);
  });
});
