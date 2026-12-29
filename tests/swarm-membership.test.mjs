import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ownSwarmId,
  ensureSwarmState,
  addMemberSwarm,
  tagPeerSwarm,
  getPeerSwarmIds,
  getActiveSwarmId,
  setActiveSwarm,
  isNodeInSwarm,
  getSwarmMemberIds,
  sharedSwarmIds,
  leaveSwarm,
  renameSwarm,
  listSwarmViews,
  reconcileJoinedHubSwarmState
} from '../src/swarm-membership.mjs';
import {
  syncNodeSlots,
  assignNodeSlot,
  adoptSwarmNodeSlots,
  isAllowedGatewayApiPath,
  isAllowedPortalSlotApiPath
} from '../src/slots.mjs';
import { SwarmOrchestrator } from '../src/swarm.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeLegacyConfig() {
  return {
    nodeId: 'node-self',
    nodeName: 'Self-PC',
    nodeSlots: { '1': 'node-self', '2': 'node-own-peer' },
    nodeSlotsUpdatedAt: 1000,
    trustedPeers: {
      'node-own-peer': {
        nodeId: 'node-own-peer',
        nodeName: 'Own-Worker',
        pairedAt: '2026-01-01T00:00:00.000Z'
      }
    }
  };
}

test('ensureSwarmState migrates legacy config into own swarm and seeds nodeSlots', () => {
  const cfg = makeLegacyConfig();
  const changed = ensureSwarmState(cfg);
  assert.equal(changed, true);

  const ownId = ownSwarmId(cfg);
  assert.equal(ownId, 'swarm-node-self');
  assert.equal(cfg.activeSwarmId, ownId);
  assert.equal(cfg.swarms[ownId].role, 'owner');
  assert.deepEqual(cfg.swarms[ownId].nodeSlots, { '1': 'node-self', '2': 'node-own-peer' });
  assert.deepEqual(cfg.trustedPeers['node-own-peer'].swarmIds, [ownId]);

  // Second run is idempotent
  assert.equal(ensureSwarmState(cfg), false);
});

test('one machine can join multiple isolated swarms with separate membership sets', () => {
  const cfg = makeLegacyConfig();
  ensureSwarmState(cfg);
  const ownId = ownSwarmId(cfg);

  // Join Swarm A (Hub A) and Swarm B (Hub B)
  cfg.trustedPeers['node-hub-a'] = {
    nodeId: 'node-hub-a',
    nodeName: 'Hub-Alpha',
    pairedAt: '2026-01-02T00:00:00.000Z',
    swarmIds: []
  };
  const swA = addMemberSwarm(cfg, { hubNodeId: 'node-hub-a', hubNodeName: 'Hub-Alpha' });

  cfg.trustedPeers['node-hub-b'] = {
    nodeId: 'node-hub-b',
    nodeName: 'Hub-Beta',
    pairedAt: '2026-01-03T00:00:00.000Z',
    swarmIds: []
  };
  const swB = addMemberSwarm(cfg, { hubNodeId: 'node-hub-b', hubNodeName: 'Hub-Beta' });
  ensureSwarmState(cfg);

  assert.equal(swA.swarmId, 'swarm-node-hub-a');
  assert.equal(swB.swarmId, 'swarm-node-hub-b');
  assert.equal(swA.role, 'member');
  assert.equal(swB.role, 'member');

  // Strict isolation: Hub A is only in Swarm A, Hub B is only in Swarm B, Own-Worker is only in Own Swarm
  assert.equal(isNodeInSwarm(cfg, 'node-hub-a', swA.swarmId), true);
  assert.equal(isNodeInSwarm(cfg, 'node-hub-a', swB.swarmId), false);
  assert.equal(isNodeInSwarm(cfg, 'node-hub-a', ownId), false);
  assert.equal(isNodeInSwarm(cfg, 'node-hub-b', swB.swarmId), true);
  assert.equal(isNodeInSwarm(cfg, 'node-hub-b', swA.swarmId), false);
  assert.equal(isNodeInSwarm(cfg, 'node-own-peer', ownId), true);
  assert.equal(isNodeInSwarm(cfg, 'node-own-peer', swA.swarmId), false);

  // Self belongs to all 3 swarms
  assert.deepEqual(new Set(getPeerSwarmIds(cfg, 'node-self')), new Set([ownId, swA.swarmId, swB.swarmId]));
  assert.deepEqual(Array.from(getSwarmMemberIds(cfg, swA.swarmId)).sort(), ['node-hub-a', 'node-self']);
  assert.deepEqual(Array.from(getSwarmMemberIds(cfg, swB.swarmId)).sort(), ['node-hub-b', 'node-self']);
  assert.deepEqual(sharedSwarmIds(cfg, 'node-hub-a'), [swA.swarmId]);
  assert.deepEqual(sharedSwarmIds(cfg, 'node-hub-b'), [swB.swarmId]);
});

test('per-swarm slot tables stay isolated across active swarm switches and hub slot adoption', () => {
  const cfg = makeLegacyConfig();
  ensureSwarmState(cfg);
  const ownId = ownSwarmId(cfg);

  cfg.trustedPeers['node-hub-a'] = { nodeId: 'node-hub-a', nodeName: 'Hub-Alpha', pairedAt: '2026-01-02T00:00:00.000Z', swarmIds: [] };
  const swA = addMemberSwarm(cfg, { hubNodeId: 'node-hub-a', hubNodeName: 'Hub-Alpha' });

  cfg.trustedPeers['node-hub-b'] = { nodeId: 'node-hub-b', nodeName: 'Hub-Beta', pairedAt: '2026-01-03T00:00:00.000Z', swarmIds: [] };
  const swB = addMemberSwarm(cfg, { hubNodeId: 'node-hub-b', hubNodeName: 'Hub-Beta' });
  ensureSwarmState(cfg);

  // Active swarm is ownId -> only self & node-own-peer get slots
  const ownSlots = syncNodeSlots(cfg, null);
  assert.deepEqual(ownSlots.slotToNode, { '1': 'node-self', '2': 'node-own-peer' });

  // Hub A advertises canonical slots where Hub A is /1 and Self is /3 (plus another node we don't know)
  const adoptA = adoptSwarmNodeSlots(cfg, swA.swarmId, { '1': 'node-hub-a', '2': 'node-stranger', '3': 'node-self' }, 5000, null);
  assert.equal(adoptA.changed, true);
  // Active swarm is STILL ownId, so top-level config.nodeSlots must NOT be overwritten!
  assert.deepEqual(cfg.nodeSlots, { '1': 'node-self', '2': 'node-own-peer' });
  // Swarm A saved its own isolated table (filtering out unknown node-stranger)
  assert.deepEqual(cfg.swarms[swA.swarmId].nodeSlots, { '1': 'node-hub-a', '3': 'node-self' });

  // Attempting to adopt peer slots into own swarm is rejected
  const rejectOwn = adoptSwarmNodeSlots(cfg, ownId, { '1': 'node-hub-a', '2': 'node-self' }, 9999, null);
  assert.equal(rejectOwn.changed, false);

  // Switch active swarm to Swarm A -> config.nodeSlots swaps to Swarm A's table
  setActiveSwarm(cfg, swA.swarmId);
  const swASlots = syncNodeSlots(cfg, null);
  assert.equal(getActiveSwarmId(cfg), swA.swarmId);
  assert.deepEqual(swASlots.slotToNode, { '1': 'node-hub-a', '3': 'node-self' });

  // Cannot assign a Swarm B peer into Swarm A's slots
  assert.throws(() => assignNodeSlot(cfg, null, { slot: 2, nodeId: 'node-hub-b' }), /Swarm đang hoạt động/);

  // Switch to Swarm B -> independent table with self & Hub B
  setActiveSwarm(cfg, swB.swarmId);
  const swBSlots = syncNodeSlots(cfg, null);
  assert.equal(swBSlots.nodeToSlot['node-hub-a'], undefined);
  assert.equal(swBSlots.nodeToSlot['node-own-peer'], undefined);
  assert.ok(swBSlots.nodeToSlot['node-self'] >= 1);
  assert.ok(swBSlots.nodeToSlot['node-hub-b'] >= 1);

  // Switch back to Own Swarm -> original /1 /2 preserved
  setActiveSwarm(cfg, ownId);
  const backOwn = syncNodeSlots(cfg, null);
  assert.deepEqual(backOwn.slotToNode, { '1': 'node-self', '2': 'node-own-peer' });
});

test('leaveSwarm blocks leaving own swarm, unpairs only orphaned peers, and resets activeSwarmId', () => {
  const cfg = makeLegacyConfig();
  ensureSwarmState(cfg);
  const ownId = ownSwarmId(cfg);

  // Hub A belongs ONLY to Swarm A
  cfg.trustedPeers['node-hub-a'] = { nodeId: 'node-hub-a', nodeName: 'Hub-Alpha', pairedAt: '2026-01-02T00:00:00.000Z', swarmIds: [] };
  const swA = addMemberSwarm(cfg, { hubNodeId: 'node-hub-a', hubNodeName: 'Hub-Alpha' });

  // Shared peer belongs to BOTH own swarm AND Swarm A
  tagPeerSwarm(cfg, 'node-own-peer', swA.swarmId);
  ensureSwarmState(cfg);

  // Cannot leave own swarm
  assert.throws(() => leaveSwarm(cfg, ownId), /Không thể rời khỏi Swarm của chính máy này/);

  // Switch active to Swarm A, then leave Swarm A
  setActiveSwarm(cfg, swA.swarmId);
  const res = leaveSwarm(cfg, swA.swarmId);
  assert.equal(res.left, swA.swarmId);
  assert.deepEqual(res.unpairNodeIds, ['node-hub-a']); // shared peer stays paired!
  assert.equal(cfg.swarms[swA.swarmId], undefined);
  assert.equal(cfg.activeSwarmId, ownId);
  assert.deepEqual(cfg.trustedPeers['node-own-peer'].swarmIds, [ownId]);
  assert.deepEqual(cfg.nodeSlots, { '1': 'node-self', '2': 'node-own-peer' });
});

test('renameSwarm and listSwarmViews format owner-first sorted views with live online counts', () => {
  const cfg = makeLegacyConfig();
  ensureSwarmState(cfg);
  const ownId = ownSwarmId(cfg);

  cfg.trustedPeers['node-hub-a'] = { nodeId: 'node-hub-a', nodeName: 'Hub-Alpha', pairedAt: '2026-01-02T00:00:00.000Z', swarmIds: [] };
  const swA = addMemberSwarm(cfg, { hubNodeId: 'node-hub-a', hubNodeName: 'Hub-Alpha' });
  ensureSwarmState(cfg);

  renameSwarm(cfg, swA.swarmId, '  Team Công Ty  ');
  assert.equal(cfg.swarms[swA.swarmId].name, 'Team Công Ty');
  assert.throws(() => renameSwarm(cfg, swA.swarmId, '   '), /không được để trống/);

  const views = listSwarmViews(cfg, [
    { nodeId: 'node-self', nodeName: 'Self-PC', isSelf: true, online: true },
    { nodeId: 'node-own-peer', nodeName: 'Own-Worker', online: false },
    { nodeId: 'node-hub-a', nodeName: 'Hub-Alpha', online: true }
  ]);
  assert.equal(views.length, 2);
  assert.equal(views[0].swarmId, ownId);
  assert.equal(views[0].role, 'owner');
  assert.equal(views[0].isActive, true);
  assert.equal(views[0].memberCount, 2);
  assert.equal(views[0].onlineCount, 1);

  assert.equal(views[1].swarmId, swA.swarmId);
  assert.equal(views[1].name, 'Team Công Ty');
  assert.equal(views[1].role, 'member');
  assert.equal(views[1].memberCount, 2);
  assert.equal(views[1].onlineCount, 2);
  assert.equal(views[1].hubOnline, true);
});

test('slots gateway allowlist strictly blocks /api/swarm/memberships* from remote peers/gateways', () => {
  assert.equal(isAllowedGatewayApiPath('/api/swarm/memberships'), false);
  assert.equal(isAllowedGatewayApiPath('/api/swarm/memberships/active'), false);
  assert.equal(isAllowedGatewayApiPath('/api/swarm/memberships/leave'), false);
  assert.equal(isAllowedGatewayApiPath('/api/swarm/memberships/rename'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/swarm/memberships'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/swarm/memberships/leave'), false);

  // Public handshake paths remain allowed
  assert.equal(isAllowedGatewayApiPath('/api/swarm/membership'), true);
  assert.equal(isAllowedGatewayApiPath('/api/swarm/join-request'), true);
});

test('SwarmOrchestrator.submitChatRequest scopes roster strictly to requested swarmId', async () => {
  const cfg = makeLegacyConfig();
  ensureSwarmState(cfg);
  const ownId = ownSwarmId(cfg);

  cfg.trustedPeers['node-hub-b'] = { nodeId: 'node-hub-b', nodeName: 'Hub-Beta', pairedAt: '2026-01-03T00:00:00.000Z', swarmIds: [] };
  const swB = addMemberSwarm(cfg, { hubNodeId: 'node-hub-b', hubNodeName: 'Hub-Beta' });
  ensureSwarmState(cfg);

  const allNodes = [
    {
      nodeId: 'node-self',
      nodeName: 'Self-PC',
      isSelf: true,
      online: true,
      ollama: { available: false, models: [] },
      gpu: { name: 'CPU', vramGb: 0 },
      ram: { totalGb: 16, freeGb: 8 },
      projects: [],
      agents: {}
    },
    {
      nodeId: 'node-own-peer',
      nodeName: 'Own-Worker',
      isSelf: false,
      online: true,
      ollama: { available: true, models: [{ name: 'qwen3:8b' }] },
      gpu: { name: 'RTX 3060', vramGb: 12 },
      ram: { totalGb: 32, freeGb: 20 },
      projects: [],
      agents: {}
    },
    {
      nodeId: 'node-hub-b',
      nodeName: 'Hub-Beta',
      isSelf: false,
      online: true,
      ollama: { available: true, models: [{ name: 'deepseek-r1:32b' }] },
      gpu: { name: 'RTX 4090', vramGb: 24 },
      ram: { totalGb: 64, freeGb: 40 },
      projects: [],
      agents: {}
    }
  ];

  const seenRosters = [];
  const orchestrator = new SwarmOrchestrator({
    getConfig: () => cfg,
    getLinkedNodes: async () => allNodes,
    resolveTarget: () => null,
    peerAuthHeaders: () => ({})
  });
  orchestrator.executeJobAsync = async (job, roster) => {
    seenRosters.push({ swarmId: job.swarmId, nodeIds: roster.map((r) => r.nodeId).sort() });
  };

  // Job targeted at own swarm MUST NOT include Hub-Beta (even though Hub-Beta has 24GB VRAM!)
  const resOwn = await orchestrator.submitChatRequest({
    text: 'Test isolated own swarm',
    mode: 'direct',
    swarmId: ownId
  });
  assert.equal(resOwn.job.swarmId, ownId);
  assert.equal(resOwn.job.leadAi.nodeId, 'node-own-peer');

  // Job targeted at Swarm B MUST NOT include Own-Worker
  const resB = await orchestrator.submitChatRequest({
    text: 'Test isolated swarm B',
    mode: 'direct',
    swarmId: swB.swarmId
  });
  assert.equal(resB.job.swarmId, swB.swarmId);
  assert.equal(resB.job.leadAi.nodeId, 'node-hub-b');

  // Invalid swarmId rejected
  await assert.rejects(
    () => orchestrator.submitChatRequest({ text: 'bad', swarmId: 'swarm-nonexistent' }),
    /Không tìm thấy Swarm/
  );

  assert.deepEqual(seenRosters, [
    { swarmId: ownId, nodeIds: ['node-own-peer', 'node-self'] },
    { swarmId: swB.swarmId, nodeIds: ['node-hub-b', 'node-self'] }
  ]);
});

test('Live HTTP smoke: /api/swarm/memberships*, /api/mesh/nodes, and /api/node/profile isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-multiswarm-'));
  const port = 49000 + Math.floor(Math.random() * 8000);
  const discPort = port + 1;
  const hubASecret = 'a'.repeat(64);
  const ownPeerSecret = 'b'.repeat(64);

  const seedConfig = {
    nodeId: 'node-smoke-self',
    nodeName: 'Smoke-Self',
    defaultNodeName: 'Smoke-Self',
    pairPassword: '111-222',
    controlPin: '111-222',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    httpPort: port,
    discoveryPort: discPort,
    autoUpdate: false,
    autoPush: false,
    nodeSlots: { '1': 'node-smoke-self', '2': 'node-own-only' },
    nodeSlotsUpdatedAt: 2000,
    activeSwarmId: 'swarm-node-smoke-self',
    swarms: {
      'swarm-node-smoke-self': {
        swarmId: 'swarm-node-smoke-self',
        hubNodeId: 'node-smoke-self',
        hubNodeName: 'Smoke-Self',
        name: 'Swarm Của Tôi',
        role: 'owner',
        joinedAt: '2026-01-01T00:00:00.000Z',
        nodeSlots: { '1': 'node-smoke-self', '2': 'node-own-only' },
        nodeSlotsUpdatedAt: 2000
      },
      'swarm-node-hub-a': {
        swarmId: 'swarm-node-hub-a',
        hubNodeId: 'node-hub-a',
        hubNodeName: 'Hub-Alpha',
        name: 'Swarm Alpha',
        role: 'member',
        joinedAt: '2026-01-02T00:00:00.000Z',
        nodeSlots: { '1': 'node-hub-a', '2': 'node-smoke-self' },
        nodeSlotsUpdatedAt: 3000
      }
    },
    trustedPeers: {
      'node-own-only': {
        nodeId: 'node-own-only',
        nodeName: 'Own-Only',
        lanIp: '',
        httpPort: 48788,
        lanUrl: '',
        remoteUrl: '',
        platform: 'linux',
        sharedSecret: ownPeerSecret,
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-smoke-self']
      },
      'node-hub-a': {
        nodeId: 'node-hub-a',
        nodeName: 'Hub-Alpha',
        lanIp: '',
        httpPort: 48788,
        lanUrl: '',
        remoteUrl: '',
        platform: 'win32',
        sharedSecret: hubASecret,
        pairedAt: '2026-01-02T00:00:00.000Z',
        swarmIds: ['swarm-node-hub-a']
      }
    },
    blockedPeers: [],
    manualPeers: [],
    projects: []
  };
  fs.writeFileSync(path.join(tmpDir, 'tunlink.config.json'), JSON.stringify(seedConfig, null, 2), 'utf8');

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: tmpDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort)
    },
    stdio: 'ignore'
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated TunLink server should start');

    // 1. GET /api/swarm/memberships
    const mRes = await fetch(`${baseUrl}/api/swarm/memberships`);
    assert.equal(mRes.status, 200);
    const mData = await mRes.json();
    assert.equal(mData.ok, true);
    assert.equal(mData.activeSwarmId, 'swarm-node-smoke-self');
    assert.equal(mData.swarms.length, 2);

    // 2. GET /api/mesh/nodes includes swarms, activeSwarmId, and per-node isolation flags
    const nRes = await fetch(`${baseUrl}/api/mesh/nodes`);
    assert.equal(nRes.status, 200);
    const nData = await nRes.json();
    assert.equal(nData.activeSwarmId, 'swarm-node-smoke-self');
    assert.equal(nData.swarms.length, 2);
    const ownNode = nData.nodes.find((n) => n.nodeId === 'node-own-only');
    const hubANode = nData.nodes.find((n) => n.nodeId === 'node-hub-a');
    assert.equal(ownNode.inActiveSwarm, true);
    assert.equal(hubANode.inActiveSwarm, false);
    assert.equal(hubANode.slot, null);

    // 3. Peer profile isolation: Hub-Alpha (member swarm only) MUST NOT receive own swarm's nodeSlots!
    const profHubA = await fetch(`${baseUrl}/api/node/profile`, {
      headers: { 'X-TunLink-Node': 'node-hub-a', Authorization: `Bearer ${hubASecret}` }
    });
    assert.equal(profHubA.status, 200);
    const profHubAData = await profHubA.json();
    assert.deepEqual(profHubAData.nodeSlots, {});
    assert.equal(profHubAData.nodeSlotsAuthority, false);

    // Own-Only peer (member of own swarm) DOES receive own swarm's nodeSlots (and NOT Hub-Alpha!)
    const profOwn = await fetch(`${baseUrl}/api/node/profile`, {
      headers: { 'X-TunLink-Node': 'node-own-only', Authorization: `Bearer ${ownPeerSecret}` }
    });
    assert.equal(profOwn.status, 200);
    const profOwnData = await profOwn.json();
    assert.equal(Object.values(profOwnData.nodeSlots).includes('node-own-only'), true);
    assert.equal(Object.values(profOwnData.nodeSlots).includes('node-hub-a'), false);

    // 4. Rename Swarm Alpha
    const renRes = await fetch(`${baseUrl}/api/swarm/memberships/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId: 'swarm-node-hub-a', name: 'Swarm Văn Phòng' })
    });
    assert.equal(renRes.status, 200);
    const renData = await renRes.json();
    assert.equal(renData.swarms.find((s) => s.swarmId === 'swarm-node-hub-a').name, 'Swarm Văn Phòng');

    // 5. Switch active swarm to Swarm Alpha
    const actRes = await fetch(`${baseUrl}/api/swarm/memberships/active`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId: 'swarm-node-hub-a' })
    });
    assert.equal(actRes.status, 200);
    const actData = await actRes.json();
    assert.equal(actData.activeSwarmId, 'swarm-node-hub-a');

    // 6. Leaving own swarm is blocked (400)
    const badLeave = await fetch(`${baseUrl}/api/swarm/memberships/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId: 'swarm-node-smoke-self' })
    });
    assert.equal(badLeave.status, 400);

    // 7. Leaving member swarm unpairs Hub-Alpha and restores own swarm as active
    const okLeave = await fetch(`${baseUrl}/api/swarm/memberships/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swarmId: 'swarm-node-hub-a' })
    });
    assert.equal(okLeave.status, 200);
    const leaveData = await okLeave.json();
    assert.equal(leaveData.left, 'swarm-node-hub-a');
    assert.deepEqual(leaveData.unpaired, ['node-hub-a']);
    assert.equal(leaveData.activeSwarmId, 'swarm-node-smoke-self');
    assert.equal(leaveData.swarms.length, 1);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

test('isNodeInSwarm rejects Object.prototype keys in both default and includeKnownPeers modes', () => {
  const cfg = {
    nodeId: 'self-1',
    activeSwarmId: 'swarm-1',
    trustedPeers: { 'hub-1': { nodeId: 'hub-1', swarmIds: ['swarm-1'] } },
    swarms: { 'swarm-1': { swarmId: 'swarm-1', role: 'member', hubNodeId: 'hub-1', knownPeers: {} } }
  };
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal(isNodeInSwarm(cfg, key, 'swarm-1'), false);
    assert.equal(isNodeInSwarm(cfg, key, 'swarm-1', { includeKnownPeers: true }), false);
  }
});

test('reconcileJoinedHubSwarmState heals stuck macOS 2/2 owner state into 6/6 member Swarm and never demotes a real Hub', () => {
  const stuckCfg = {
    nodeId: 'node-macos',
    nodeName: 'macOS',
    activeSwarmId: 'swarm-node-macos',
    trustedPeers: {
      'node-host': {
        nodeId: 'node-host',
        nodeName: 'tungstalker-ubuntu24',
        remoteUrl: 'https://hub.example.com',
        pairedAt: '2026-12-29T00:00:00.000Z',
        swarmIds: ['swarm-node-macos'],
        knownPeers: {
          'node-sib-1': { nodeId: 'node-sib-1', nodeName: 'ThinkPad', platform: 'linux', online: true, ramGb: 16 },
          'node-sib-2': { nodeId: 'node-sib-2', nodeName: 'Win-PC', platform: 'win32', online: true, ramGb: 32, vramGb: 8 },
          'node-sib-3': { nodeId: 'node-sib-3', nodeName: 'Android-Phone', platform: 'android', deviceType: 'mobile', online: true, ramGb: 6 },
          'node-sib-4': { nodeId: 'node-sib-4', nodeName: 'GPU-Box', platform: 'linux', online: true, ramGb: 64, vramGb: 24 }
        }
      }
    },
    swarms: {
      'swarm-node-macos': {
        swarmId: 'swarm-node-macos',
        hubNodeId: 'node-macos',
        hubNodeName: 'macOS',
        name: 'Swarm của macOS',
        role: 'owner',
        nodeSlots: { '1': 'node-macos', '2': 'node-host' }
      }
    }
  };

  const rec = reconcileJoinedHubSwarmState(stuckCfg, [
    { nodeId: 'node-host', nodeName: 'tungstalker-ubuntu24', swarmName: 'Swarm chính', nodeSlotsAuthority: true, online: true }
  ]);
  assert.equal(rec.changed, true);
  assert.equal(rec.switchedTo, 'swarm-node-host');
  assert.equal(stuckCfg.activeSwarmId, 'swarm-node-host');
  assert.deepEqual(stuckCfg.trustedPeers['node-host'].swarmIds, ['swarm-node-host']);
  assert.equal(stuckCfg.trustedPeers['node-host'].knownPeers, undefined);
  assert.equal(stuckCfg.swarms['swarm-node-host'].role, 'member');
  assert.equal(stuckCfg.swarms['swarm-node-host'].name, 'Swarm chính');
  assert.equal(Object.keys(stuckCfg.swarms['swarm-node-host'].knownPeers).length, 4);

  const views = listSwarmViews(stuckCfg, [
    { nodeId: 'node-macos', nodeName: 'macOS', isSelf: true, online: true },
    { nodeId: 'node-host', nodeName: 'tungstalker-ubuntu24', online: true }
  ]);
  const ownView = views.find((v) => v.swarmId === 'swarm-node-macos');
  const hostView = views.find((v) => v.swarmId === 'swarm-node-host');
  assert.equal(ownView.memberCount, 1);
  assert.equal(ownView.onlineCount, 1);
  assert.equal(hostView.role, 'member');
  assert.equal(hostView.hubNodeName, 'tungstalker-ubuntu24');
  assert.equal(hostView.memberCount, 6);
  assert.equal(hostView.onlineCount, 6);

  // Real authoritative Hub must NEVER be demoted
  const hubCfg = {
    nodeId: 'node-real-hub',
    nodeName: 'Real-Hub',
    slotAuthority: true,
    publicUrl: 'https://hub.example.com',
    activeSwarmId: 'swarm-node-real-hub',
    trustedPeers: {
      'node-other': {
        nodeId: 'node-other',
        nodeName: 'Other',
        remoteUrl: 'https://other.example.com',
        swarmIds: ['swarm-node-real-hub'],
        knownPeers: { 'node-x': { nodeId: 'node-x', online: true } }
      }
    },
    swarms: {
      'swarm-node-real-hub': {
        swarmId: 'swarm-node-real-hub',
        hubNodeId: 'node-real-hub',
        role: 'owner'
      }
    }
  };
  const hubRec = reconcileJoinedHubSwarmState(hubCfg, []);
  assert.equal(hubRec.changed, false);
  assert.equal(hubCfg.activeSwarmId, 'swarm-node-real-hub');
});
