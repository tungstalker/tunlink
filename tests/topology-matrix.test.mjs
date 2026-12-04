import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityMatrix, ACTION_META } from '../src/activity-matrix.mjs';

test('ActivityMatrix exposes remote-control, ext-api, local-llm, swarm-alliance metadata & backwards-compatible 2-arg getSnapshot', () => {
  assert.ok(ACTION_META['remote-control']);
  assert.ok(ACTION_META['ext-api']);
  assert.ok(ACTION_META['local-llm']);
  assert.ok(ACTION_META['swarm-alliance']);

  const matrix = new ActivityMatrix();
  const nodes = [
    {
      nodeId: 'n1',
      nodeName: 'Hub-Win',
      isSelf: true,
      online: true,
      platform: 'win32',
      gpu: { name: 'RTX 4090', vramGb: 24 },
      ram: { totalGb: 64 },
      ollama: {
        available: true,
        models: [{ name: 'qwen2.5:14b' }, { name: 'llama3.1:8b' }],
        loadedModels: [{ name: 'qwen2.5:14b', vramGb: 9.2 }]
      }
    },
    {
      nodeId: 'n2',
      nodeName: 'Ubuntu-Worker',
      isSelf: false,
      online: true,
      platform: 'linux',
      gpu: { name: 'RTX 3060', vramGb: 12 },
      ram: { totalGb: 32 },
      ollama: { available: true, models: [{ name: 'llama3.1:8b' }], loadedModels: [] }
    }
  ];

  // Legacy 2-arg call remains intact
  const legacy = matrix.getSnapshot(nodes, { activeApiCount: 0, apiProviders: [] });
  assert.equal(legacy.nodes.length, 2);
  assert.equal(legacy.nodes[0].loadedModels[0].name, 'qwen2.5:14b');
  assert.equal(legacy.nodes[0].loadedModels[0].vramGb, 9.2);
  assert.equal(legacy.topologyMeta, undefined);

  // Record a remote-control flow & an external API flow
  const ctrlId = matrix.beginFlow({
    fromNodeId: 'n1',
    fromNodeName: 'Hub-Win',
    toNodeId: 'n2',
    toNodeName: 'Ubuntu-Worker',
    actionType: 'remote-control',
    actionLabel: '🖥️ Remote màn hình 60fps'
  });
  const extId = matrix.beginFlow({
    fromNodeId: '__external_client__',
    fromNodeName: 'API: Hermes',
    toNodeId: 'n1',
    toNodeName: 'Hub-Win',
    actionType: 'ext-api',
    model: 'qwen2.5:14b'
  });

  const rich = matrix.getSnapshot(
    nodes,
    { activeApiCount: 1, apiProviders: [{ enabled: true, provider: 'openrouter', name: 'OR', model: 'gpt-4o' }] },
    {
      nodeToSlot: { n1: 1, n2: 2 },
      activeSwarmId: 'swarm-n1',
      activeSwarmName: 'Swarm Nhà Tùng',
      swarms: [{ swarmId: 'swarm-n1', name: 'Swarm Nhà Tùng', active: true, onlineCount: 2, memberCount: 2 }],
      allianceJoined: true,
      worldGateway: { enabled: true, activeKeysCount: 2, todayRequests: 14, publicUrl: 'https://demo.trycloudflare.com' }
    }
  );

  assert.equal(rich.activeCount, 2);
  assert.equal(rich.nodes.find((n) => n.nodeId === 'n1').slot, 1);
  assert.equal(rich.nodes.find((n) => n.nodeId === 'n2').slot, 2);
  assert.ok(rich.nodes.some((n) => n.nodeId === '__external_api__'));
  assert.ok(rich.nodes.some((n) => n.nodeId === '__external_client__'));
  assert.equal(rich.topologyMeta.activeSwarmName, 'Swarm Nhà Tùng');
  assert.equal(rich.topologyMeta.allianceJoined, true);
  assert.equal(rich.topologyMeta.worldGateway.activeKeysCount, 2);

  matrix.endFlow(ctrlId, { status: 'done' });
  matrix.endFlow(extId, { status: 'done' });
  assert.equal(matrix.getSnapshot(nodes).activeCount, 0);
});
