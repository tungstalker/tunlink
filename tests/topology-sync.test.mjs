import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { syncSwarmKnownPeers } from '../src/control-acl.mjs';
import { ActivityMatrix, buildNodeAiServices } from '../src/activity-matrix.mjs';
import {
  sanitizeSwarmMemberSnapshot,
  hydrateHubSiblingNode,
  mergeHubLiveMatrix
} from '../src/topology-sync.mjs';

test('sanitizeSwarmMemberSnapshot + syncSwarmKnownPeers + hydrateHubSiblingNode preserve RAM, GPU, CLIs, engines, and AI pool summary', () => {
  const liveDesktop = {
    nodeId: 'node-win-01',
    nodeName: 'DESKTOP-NNDGK3C',
    platform: 'win32',
    deviceType: 'desktop',
    version: '5.25.190',
    online: true,
    busy: false,
    aiRole: 'auto',
    preferredLocalEngine: 'ollama',
    remoteReady: true,
    ram: { totalGb: 15.8 },
    gpu: {
      name: 'NVIDIA GeForce RTX 3060 Ti',
      vramGb: 8,
      gpus: [{ index: 0, name: 'NVIDIA GeForce RTX 3060 Ti', vramGb: 8, vendor: 'NVIDIA' }]
    },
    activeModel: 'qwen3.5:4b',
    ollama: {
      available: true,
      models: [{ name: 'qwen3.5:4b' }, { name: 'qwen2.5-coder:7b' }],
      loadedModels: [{ name: 'qwen3.5:4b', vramGb: 3.6 }]
    },
    strata: { available: false, installed: true, starting: false, activeModel: '' },
    magnitude: { available: true, installed: true, activeModel: 'mag-7b', models: [{ name: 'mag-7b' }] },
    agents: {
      opencode: { id: 'opencode', available: true, version: '1.2.3' },
      gemini: { id: 'gemini', available: true, version: '0.9.0' },
      claude: { id: 'claude', available: false }
    },
    clis: ['opencode', 'gemini'],
    capabilities: ['chat', 'cli', 'gpu', 'local-llm', 'vision'],
    maxContext: 32768,
    aiPoolSummary: {
      sharedApiCount: 1,
      configuredApis: [{ id: 'p1', provider: 'gemini', name: 'Gemini', model: 'gemini-2.5-flash', enabled: true, shareWithMesh: true, verified: true }],
      webAiChannels: [{ id: 'w1', name: 'Gemini Web', enabled: true, verified: true }]
    },
    projects: [{ id: 'proj1', name: 'TunLink', path: 'C:\\TunLink' }]
  };

  const snap = sanitizeSwarmMemberSnapshot(liveDesktop, { nodeId: 'node-win-01', nodeName: 'DESKTOP-NNDGK3C' }, 5);
  assert.equal(snap.ramGb, 15.8);
  assert.equal(snap.vramGb, 8);
  assert.equal(snap.gpuName, 'NVIDIA GeForce RTX 3060 Ti');
  assert.deepEqual(snap.clis, ['opencode', 'gemini']);
  assert.equal(snap.loadedModels.length, 1);
  assert.equal(snap.magnitude.available, true);

  const memberConfig = {
    nodeId: 'node-3080',
    trustedPeers: { 'node-hub': { nodeId: 'node-hub', nodeName: 'tungstalker-ubuntu24' } },
    blockedPeers: [],
    swarms: {
      'swarm-node-hub': {
        swarmId: 'swarm-node-hub',
        role: 'member',
        hubNodeId: 'node-hub',
        knownPeers: {}
      }
    }
  };

  const changed = syncSwarmKnownPeers(memberConfig, 'node-hub', { swarmMembers: [snap] });
  assert.equal(changed, true);

  const saved = memberConfig.swarms['swarm-node-hub'].knownPeers['node-win-01'];
  assert.ok(saved, 'knownPeer should be saved');
  assert.equal(saved.ramGb, 15.8);
  assert.equal(saved.gpuName, 'NVIDIA GeForce RTX 3060 Ti');
  assert.deepEqual(saved.clis, ['opencode', 'gemini']);
  assert.equal(saved.deviceType, 'desktop');

  const hydrated = hydrateHubSiblingNode('node-win-01', saved, {
    activeSwarmId: 'swarm-node-hub',
    hubNodeId: 'node-hub',
    hubName: 'tungstalker-ubuntu24',
    hubOnline: true,
    hubBase: 'https://hub.example.com',
    hubLan: 'http://192.168.34.191:48788',
    slot: 5
  });

  assert.equal(hydrated.ram?.totalGb, 15.8);
  assert.equal(hydrated.ramGb, 15.8);
  assert.equal(hydrated.gpu?.name, 'NVIDIA GeForce RTX 3060 Ti');
  assert.equal(hydrated.gpu?.vramGb, 8);
  assert.equal(hydrated.ollama?.loadedModels?.length, 1);
  assert.deepEqual(hydrated.clis, ['opencode', 'gemini']);
  assert.equal(hydrated.agents?.opencode?.available, true);
  assert.equal(hydrated.magnitude?.available, true);
  assert.equal(hydrated.aiPoolSummary?.configuredApis?.length, 1);
});

test('buildNodeAiServices attaches unassigned shared APIs to Swarm Host instead of member isSelf', () => {
  const aiPoolPublic = {
    apiProviders: [
      { id: 'p-gem', provider: 'gemini', name: 'Gemini', model: 'gemini-2.5-flash', enabled: true, shareWithMesh: true, hasKey: true, verified: true }
    ],
    webAiChannels: [
      { id: 'w-gem', name: 'Gemini Web', enabled: true, shareWithMesh: true, verified: true }
    ],
    cliAccounts: []
  };

  const memberSelf = { nodeId: 'node-3080', nodeName: 'tun-ubun-3080', isSelf: true, online: true, ollama: { available: true, models: [{ name: 'qwen' }] } };
  const hubPeer = { nodeId: 'node-hub', nodeName: 'tungstalker-ubuntu24', isSelf: false, online: true, ollama: { available: true, models: [{ name: 'qwen' }] } };

  const memberServices = buildNodeAiServices(memberSelf, {
    aiPoolPublic,
    allNodes: [memberSelf, hubPeer],
    swarmHostNodeId: 'node-hub'
  });
  const hubServices = buildNodeAiServices(hubPeer, {
    aiPoolPublic,
    allNodes: [memberSelf, hubPeer],
    swarmHostNodeId: 'node-hub'
  });

  assert.equal(memberServices.some((s) => s.id === 'api:gemini'), false, 'member should not claim unassigned Hub API as its own direct API');
  assert.equal(memberServices.some((s) => s.id === 'api:hub-shared'), true, 'member should show shared API badge from Hub');
  assert.equal(hubServices.some((s) => s.id === 'api:gemini'), true, 'Swarm Host should own unassigned shared API');
  assert.equal(hubServices.some((s) => s.id === 'api:hub-shared'), false, 'Swarm Host should never show api:hub-shared pointing to itself');
});

test('mergeHubLiveMatrix keeps Hub canonical topology, flips isSelf, and preserves local running flow', () => {
  const hubMatrix = {
    activeCount: 0,
    summary: '🟢 Cụm đang rảnh',
    nodes: [
      { nodeId: 'node-hub', nodeName: 'tungstalker-ubuntu24', isSelf: true, online: true, ramGb: 11.1, vramGb: 4, aiServices: [{ id: 'local-ai', kind: 'local' }] },
      { nodeId: 'node-3080', nodeName: 'tun-ubun-3080', isSelf: false, online: true, ramGb: 62, vramGb: 24, aiServices: [{ id: 'local-ai', kind: 'local' }] },
      { nodeId: 'node-win', nodeName: 'DESKTOP-NNDGK3C', isSelf: false, online: true, ramGb: 15.8, vramGb: 8, aiServices: [{ id: 'local-ai', kind: 'local' }, { id: 'opencode', kind: 'cli' }] }
    ],
    flows: [],
    activeJobs: [],
    signalAlerts: [{ nodeId: 'node-hub', serviceId: 'api:nvidia', status: 'no-signal' }],
    topologyMeta: {
      activeSwarmId: 'swarm-node-hub',
      activeSwarmName: 'Swarm của tungstalker-ubuntu24',
      swarmHostNodeId: 'node-hub',
      requestSources: { 'friend-group': { count: 1, today: 0 } },
      worldGateway: { enabled: true, activeKeysCount: 3, publicUrl: 'https://hub.example.com' }
    }
  };
  const localMatrix = {
    activeCount: 1,
    nodes: [
      { nodeId: 'node-3080', nodeName: 'tun-ubun-3080', isSelf: true, online: true, ramGb: 62, vramGb: 24, aiServices: [{ id: 'local-ai', kind: 'local' }, { id: 'strata-ai', kind: 'local' }] }
    ],
    flows: [{ id: 'flow-local-1', status: 'running', fromNodeId: 'node-3080', toNodeId: 'node-3080', engine: 'local-ai', model: 'qwen2.5-coder:7b' }],
    activeJobs: []
  };

  const merged = mergeHubLiveMatrix(hubMatrix, localMatrix, {
    selfNodeId: 'node-3080',
    swarmHostNodeId: 'node-hub',
    swarmHostNodeName: 'tungstalker-ubuntu24'
  });

  assert.equal(merged.nodes.length, 3);
  const nHub = merged.nodes.find((n) => n.nodeId === 'node-hub');
  const n3080 = merged.nodes.find((n) => n.nodeId === 'node-3080');
  const nWin = merged.nodes.find((n) => n.nodeId === 'node-win');
  assert.equal(nHub.isSelf, false);
  assert.equal(n3080.isSelf, true);
  assert.equal(nWin.ramGb, 15.8);
  assert.equal(n3080.aiServices.some((s) => s.id === 'strata-ai'), true, 'local-only self service should be preserved');
  assert.equal(merged.signalAlerts.length, 1);
  assert.equal(merged.topologyMeta.worldGateway.publicUrl, 'https://hub.example.com');
  assert.equal(merged.topologyMeta.requestSources['friend-group'].count, 1);
  assert.equal(merged.flows.some((f) => f.id === 'flow-local-1'), true);
  assert.equal(merged.activeCount, 1);
});

test('ActivityMatrix.getSnapshot exposes swarmHostNodeId and privateGroups in topologyMeta', () => {
  const m = new ActivityMatrix();
  const snap = m.getSnapshot(
    [{ nodeId: 'node-3080', nodeName: 'tun-ubun-3080', isSelf: true, online: true }],
    null,
    {
      activeSwarmId: 'swarm-node-hub',
      activeSwarmName: 'Swarm Hub',
      swarmHostNodeId: 'node-hub',
      swarmHostNodeName: 'tungstalker-ubuntu24',
      privateGroups: [{ groupId: 'g1', name: 'Friends', active: true, memberCount: 2 }]
    }
  );
  assert.equal(snap.topologyMeta.swarmHostNodeId, 'node-hub');
  assert.equal(snap.topologyMeta.swarmHostNodeName, 'tungstalker-ubuntu24');
  assert.equal(snap.topologyMeta.privateGroups.length, 1);
});

test('GTK desktop wrapper resolves version dynamically from package.json instead of hardcoded 5.25.177', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gtk-ver-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.99.42' }));
    const out = execFileSync(
      'python3',
      [
        '-c',
        `import importlib.util, sys; spec = importlib.util.spec_from_file_location('tlg', 'desktop/linux/tunlink-desktop-gtk.py'); mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod); print(mod.resolve_app_version(sys.argv[1]))`,
        tmpDir
      ],
      { encoding: 'utf8' }
    ).trim();
    assert.equal(out, '5.99.42');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
