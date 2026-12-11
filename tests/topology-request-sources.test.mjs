import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate data dir before importing TunLink modules.
const rootTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-sources-test-'));
process.env.TUNLINK_DATA_DIR = rootTempDir;

const { ActivityMatrix } = await import('../src/activity-matrix.mjs');
const { SwarmAllianceManager, computeGroupProof } = await import('../src/alliance.mjs');
const { generateWallet, deriveWalletAddress, sha256Hex, signPayload } = await import('../src/alliance-blockchain.mjs');

const dirs = [rootTempDir];
function makeTempDir(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

after(() => {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

describe('Live Topology request sources (Alliance & Private Friend Group)', () => {
  it('records per-source counters, keeps them after flows end, and exposes them to the topology payload', () => {
    const matrix = new ActivityMatrix();
    const allianceFlow = matrix.beginFlow({
      fromNodeId: '__alliance_peer__',
      fromNodeName: 'Alpha-PC',
      toNodeId: 'node-hub',
      toNodeName: 'Hub',
      actionType: 'alliance-api',
      source: 'alliance',
      model: 'qwen3.6'
    });
    const groupFlow = matrix.beginFlow({
      fromNodeId: '__friend_group__',
      fromNodeName: 'Team Dev',
      toNodeId: 'node-hub',
      toNodeName: 'Hub',
      actionType: 'group-api',
      source: 'friend-group',
      model: 'llama3.3'
    });

    let stats = matrix.getSourceStats();
    assert.equal(stats.alliance.count, 1);
    assert.equal(stats.alliance.running, 1);
    assert.equal(stats.alliance.lastPeer, 'Alpha-PC');
    assert.equal(stats['friend-group'].count, 1);
    assert.equal(stats['friend-group'].running, 1);

    const snap = matrix.getSnapshot([], null, { requestSources: stats });
    assert.equal(snap.topologyMeta.requestSources.alliance.count, 1);
    assert.equal(snap.topologyMeta.requestSources['friend-group'].lastPeer, 'Team Dev');
    const flow = snap.flows.find((f) => f.id === groupFlow);
    assert.equal(flow.source, 'friend-group');
    assert.equal(flow.actionType, 'group-api');

    matrix.endFlow(allianceFlow, { status: 'done' });
    matrix.endFlow(groupFlow, { status: 'error', detail: 'boom' });
    stats = matrix.getSourceStats();
    assert.equal(stats.alliance.running, 0, 'running counter must return to 0');
    assert.equal(stats['friend-group'].running, 0);
    assert.equal(stats.alliance.count, 1, 'total count survives flow completion');
  });

  it('counts persisted incoming jobs per source so numbers survive a restart', () => {
    const mgr = new SwarmAllianceManager({ dataDir: makeTempDir('alliance-stats-') });
    mgr.state.jobs = [
      { direction: 'provided', groupId: '', modelName: 'qwen3.6', peerName: 'Alpha-PC', createdAt: Date.now() - 5000, finishedAt: Date.now() - 4000 },
      { direction: 'provided', groupId: 'grp-1', groupName: 'Team Dev', modelName: 'llama3.3', peerName: 'Beta-PC', createdAt: Date.now() - 3000, finishedAt: Date.now() - 2000 },
      { direction: 'provided', groupId: 'grp-1', groupName: 'Team Dev', modelName: 'llama3.3', peerName: 'Gamma-PC', createdAt: Date.now() - 1000, finishedAt: Date.now() - 500 },
      { direction: 'sent', groupId: '', modelName: 'qwen3.6', peerName: 'Alpha-PC', createdAt: Date.now(), finishedAt: Date.now() }
    ];
    const stats = mgr.getRequestSourceStats();
    assert.equal(stats.alliance.count, 1);
    assert.equal(stats.alliance.lastPeer, 'Alpha-PC');
    assert.equal(stats['friend-group'].count, 2);
    assert.equal(stats['friend-group'].lastPeer, 'Gamma-PC');
    assert.equal(stats['friend-group'].billing, 'group-free');
  });

  it('records a live friend-group request as its own topology source when a peer job executes', async () => {
    const matrix = new ActivityMatrix();
    const mgr = new SwarmAllianceManager({
      dataDir: makeTempDir('alliance-exec-'),
      getConfig: () => ({ nodeId: 'node-hub', nodeName: 'Hub-PC' }),
      getLinkedNodes: async () => [
        {
          nodeId: 'node-hub',
          nodeName: 'Hub-PC',
          isSelf: true,
          online: true,
          gpu: { name: 'GTX 1050', vramGb: 4 },
          ollama: { available: true, models: [{ name: 'qwen3.6', size: 4 * 1024 ** 3 }] }
        }
      ],
      callLocalOllama: async ({ model }) => ({ content: 'ok', promptTokens: 10, completionTokens: 5, model })
    });
    const created = mgr.createPrivateGroup({ name: 'Team Dev' });
    assert.equal(created.ok, true);
    const groupId = created.group.groupId;
    const secret = mgr.state.privateGroups[groupId].inviteSecret;

    const requester = generateWallet();
    const prompt = 'Tóm tắt giúp mình log lỗi này';
    const jobId = 'job-test-friend-group-1';
    const timestamp = Date.now();
    const payload = {
      chainId: (await import('../src/alliance-blockchain.mjs')).ALLIANCE_CHAIN_ID,
      type: 'JOB_REQUEST',
      jobId,
      requesterAddress: deriveWalletAddress(requester.publicKeyPem),
      requesterPubKeyPem: requester.publicKeyPem,
      promptHash: sha256Hex(prompt),
      timestamp,
      maxTokenBudget: 4000,
      engineType: 'local-ai',
      preferredModel: 'qwen3.6'
    };
    const jobRequest = { ...payload, signature: signPayload(requester.privateKeyPem, payload) };
    const groupProof = computeGroupProof(secret, {
      groupId,
      walletAddress: payload.requesterAddress,
      refId: jobId,
      timestamp
    });

    // Simulate the matrix being wired in (server.mjs passes it into the manager)
    mgr.matrix = matrix;
    const out = await mgr.handleP2pExecute({ jobRequest, prompt, groupId, groupProof });
    assert.equal(out.status, 200, JSON.stringify(out.body));

    const stats = matrix.getSourceStats();
    assert.equal(stats['friend-group'].count, 1);
    assert.equal(stats['friend-group'].lastPeer, 'Team Dev');
    assert.equal(stats['friend-group'].running, 0);
    const flow = matrix.flows[0];
    assert.equal(flow.source, 'friend-group');
    assert.equal(flow.actionType, 'group-api');
    assert.equal(flow.status, 'done');
    assert.equal(mgr.getRequestSourceStats()['friend-group'].count, 1, 'persisted job also counted');
  });

  it('ships dedicated Alliance API and Friend Group nodes in the Live Topology UI', () => {
    const src = fs.readFileSync(new URL('../public/topology-flow.js', import.meta.url), 'utf8');
    assert.match(src, /id: 'alliance-api'/);
    assert.match(src, /id: 'group-api'/);
    assert.match(src, /requestSources/);
    assert.match(src, /edge-alliance-hub/);
    assert.match(src, /edge-group-hub/);
  });
});
