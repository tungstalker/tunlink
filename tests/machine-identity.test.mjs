import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const {
  normalizeMacList,
  getMachineHardwareId,
  maybeInheritCanonicalData,
  recordCanonicalInstance,
  reconcileDuplicatePeerByHardware
} = await import('../src/machine-identity.mjs');
const { MeshDiscovery } = await import('../src/discovery.mjs');
const { computeNonceProof } = await import('../src/pairing.mjs');

test('getMachineHardwareId returns deterministic hw-<16hex> and normalizeMacList sanitizes MACs', () => {
  const id1 = getMachineHardwareId();
  const id2 = getMachineHardwareId({ forceRefresh: true });
  assert.match(id1, /^hw-[0-9a-f]{16}$/);
  assert.equal(id1, id2);

  assert.deepEqual(
    normalizeMacList(['AA-BB-CC-11-22-33', 'aa:bb:cc:11:22:33', '00:00:00:00:00:00', 'invalid', 'ff:ff:ff:ff:ff:ff']),
    ['aa:bb:cc:11:22:33']
  );
});

test('recordCanonicalInstance and maybeInheritCanonicalData preserve paired data without letting empty install overwrite', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-inst-test-'));
  const regPath = path.join(tmpRoot, 'registry', 'instance.json');
  const canonData = path.join(tmpRoot, 'old-install', 'data');
  const emptyData = path.join(tmpRoot, 'empty-install', 'data');
  const freshData = path.join(tmpRoot, 'new-install', 'data');

  try {
    fs.mkdirSync(path.join(canonData, 'inbox'), { recursive: true });
    fs.writeFileSync(
      path.join(canonData, 'tunlink.config.json'),
      JSON.stringify({
        nodeId: 'node-real001',
        nodeName: 'Main-PC',
        inboxDir: path.join(canonData, 'inbox'),
        trustedPeers: { 'node-hub': { nodeId: 'node-hub' } }
      }, null, 2),
      'utf8'
    );
    fs.writeFileSync(path.join(canonData, 'cloud-hub.vault.json'), '{"ok":true}', 'utf8');
    fs.writeFileSync(path.join(canonData, 'tunlink.config.json.corrupt-1.bak'), 'skip', 'utf8');

    const r1 = recordCanonicalInstance({
      dataDir: canonData,
      rootDir: path.join(tmpRoot, 'old-install'),
      nodeId: 'node-real001',
      nodeName: 'Main-PC',
      machineId: 'hw-1111222233334444',
      macAddresses: ['aa:bb:cc:dd:ee:01'],
      trustedPeersCount: 1,
      registryPath: regPath
    });
    assert.equal(r1.ok, true);
    assert.equal(path.resolve(r1.canonicalDataDir), path.resolve(canonData));

    // Empty install with 0 peers MUST NOT overwrite the paired canonical instance
    fs.mkdirSync(emptyData, { recursive: true });
    fs.writeFileSync(path.join(emptyData, 'tunlink.config.json'), JSON.stringify({ nodeId: 'node-empty999', trustedPeers: {} }), 'utf8');
    const r2 = recordCanonicalInstance({
      dataDir: emptyData,
      rootDir: path.join(tmpRoot, 'empty-install'),
      nodeId: 'node-empty999',
      nodeName: 'Main-PC',
      machineId: 'hw-1111222233334444',
      trustedPeersCount: 0,
      registryPath: regPath
    });
    assert.equal(path.resolve(r2.canonicalDataDir), path.resolve(canonData));

    // Fresh install without tunlink.config.json inherits real node-real001 data + rewrites inboxDir
    const inh = maybeInheritCanonicalData({
      dataDir: freshData,
      rootDir: path.join(tmpRoot, 'new-install'),
      registryPath: regPath
    });
    assert.equal(inh.inherited, true);
    assert.equal(inh.nodeId, 'node-real001');
    const copiedCfg = JSON.parse(fs.readFileSync(path.join(freshData, 'tunlink.config.json'), 'utf8'));
    assert.equal(copiedCfg.nodeId, 'node-real001');
    assert.equal(path.resolve(copiedCfg.inboxDir), path.resolve(path.join(freshData, 'inbox')));
    assert.equal(fs.existsSync(path.join(freshData, 'cloud-hub.vault.json')), true);
    assert.equal(fs.existsSync(path.join(freshData, 'tunlink.config.json.corrupt-1.bak')), false);

    // Calling again skips because already initialized
    const inh2 = maybeInheritCanonicalData({ dataDir: freshData, registryPath: regPath });
    assert.equal(inh2.inherited, false);
    assert.equal(inh2.reason, 'already-initialized');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('reconcileDuplicatePeerByHardware merges by machineId and legacy MAC, preserves slot/ACL, and never evicts active peers', () => {
  const cfg = {
    nodeId: 'node-hub',
    nodeSlots: { '1': 'node-hub', '2': 'node-old-win', '3': 'node-new-win' },
    controlAllowedPeers: { 'node-old-win': true },
    swarms: {
      'swarm-node-hub': {
        swarmId: 'swarm-node-hub',
        nodeSlots: { '1': 'node-hub', '2': 'node-old-win', '3': 'node-new-win' },
        memberNodeIds: ['node-hub', 'node-old-win', 'node-new-win']
      }
    },
    trustedPeers: {
      'node-old-win': {
        nodeId: 'node-old-win',
        nodeName: 'Tung-PC',
        platform: 'win32',
        machineId: 'hw-aaaa1111bbbb2222',
        macAddress: 'aa:bb:cc:11:22:33',
        macAddresses: ['aa:bb:cc:11:22:33'],
        rustdeskId: '123456789',
        swarmIds: ['swarm-node-hub']
      },
      'node-new-win': {
        nodeId: 'node-new-win',
        nodeName: 'Tung-PC',
        platform: 'win32',
        machineId: 'hw-aaaa1111bbbb2222',
        macAddress: 'dd:ee:ff:44:55:66',
        macAddresses: ['dd:ee:ff:44:55:66'],
        swarmIds: ['swarm-node-hub']
      }
    }
  };

  // Must NOT evict if old peer is currently active/online
  const blocked = reconcileDuplicatePeerByHardware(cfg, 'node-new-win', {}, { isPeerActive: (id) => id === 'node-old-win' });
  assert.equal(blocked.merged, false);
  assert.ok(cfg.trustedPeers['node-old-win']);

  // When old peer is offline, merges cleanly into slot /2 and preserves ACL + MACs + RustDesk ID
  let removedId = '';
  const merged = reconcileDuplicatePeerByHardware(
    cfg,
    'node-new-win',
    {},
    { isPeerActive: () => false, onRemovedPeer: (id) => { removedId = id; } }
  );
  assert.equal(merged.merged, true);
  assert.equal(merged.reason, 'machineId');
  assert.equal(merged.oldNodeId, 'node-old-win');
  assert.equal(removedId, 'node-old-win');
  assert.equal(cfg.trustedPeers['node-old-win'], undefined);
  assert.equal(cfg.nodeSlots['2'], 'node-new-win');
  assert.equal(cfg.nodeSlots['3'], undefined);
  assert.equal(cfg.swarms['swarm-node-hub'].nodeSlots['2'], 'node-new-win');
  assert.deepEqual(cfg.swarms['swarm-node-hub'].memberNodeIds, ['node-hub', 'node-new-win']);
  assert.equal(cfg.controlAllowedPeers['node-new-win'], true);
  assert.equal(cfg.controlAllowedPeers['node-old-win'], undefined);
  assert.equal(cfg.trustedPeers['node-new-win'].rustdeskId, '123456789');
  assert.deepEqual(cfg.trustedPeers['node-new-win'].macAddresses, ['aa:bb:cc:11:22:33', 'dd:ee:ff:44:55:66']);
});

test('MeshDiscovery.pollTrustedPeers auto-deduplicates legacy MAC duplicate when reinstalled peer comes online', async () => {
  const cfg = {
    nodeId: 'node-hub',
    nodeName: 'Ubuntu-Hub',
    nodeSlots: { '1': 'node-hub', '2': 'node-stale-pc', '3': 'node-fresh-pc' },
    trustedPeers: {
      'node-stale-pc': {
        nodeId: 'node-stale-pc',
        nodeName: 'Tung-PC',
        platform: 'win32',
        lanIp: '192.168.1.20',
        httpPort: 48788,
        lanUrl: 'http://192.168.1.20:48788',
        macAddress: '11:22:33:44:55:66',
        macAddresses: ['11:22:33:44:55:66'],
        sharedSecret: 'old-secret',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      },
      'node-fresh-pc': {
        nodeId: 'node-fresh-pc',
        nodeName: 'Tung-PC',
        platform: 'win32',
        lanIp: '192.168.1.21',
        httpPort: 48788,
        lanUrl: 'http://192.168.1.21:48788',
        sharedSecret: 'new-secret',
        pairedAt: '2026-01-02T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      }
    },
    swarms: {
      'swarm-node-hub': {
        swarmId: 'swarm-node-hub',
        nodeSlots: { '1': 'node-hub', '2': 'node-stale-pc', '3': 'node-fresh-pc' },
        memberNodeIds: ['node-hub', 'node-stale-pc', 'node-fresh-pc']
      }
    }
  };

  let saved = 0;
  const discovery = new MeshDiscovery(() => cfg, () => ({ nodeId: cfg.nodeId }), () => { saved += 1; });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (urlStr) => {
    const u = new URL(urlStr);
    if (u.hostname === '192.168.1.20') {
      throw new Error('ECONNREFUSED');
    }
    const nonce = u.searchParams.get('nonce') || '';
    const proof = computeNonceProof('new-secret', nonce);
    return new Response(
      JSON.stringify({
        nodeId: 'node-fresh-pc',
        nodeName: 'Tung-PC',
        platform: 'win32',
        machineId: 'hw-9999888877776666',
        macAddress: '11:22:33:44:55:66',
        macAddresses: ['11:22:33:44:55:66'],
        lanIp: '192.168.1.21',
        httpPort: 48788
      }),
      { status: 200, headers: { 'content-type': 'application/json', 'x-tunlink-proof': proof } }
    );
  };

  try {
    await discovery.pollTrustedPeers();
    assert.equal(cfg.trustedPeers['node-stale-pc'], undefined);
    assert.ok(cfg.trustedPeers['node-fresh-pc']);
    assert.equal(cfg.trustedPeers['node-fresh-pc'].machineId, 'hw-9999888877776666');
    assert.equal(cfg.nodeSlots['2'], 'node-fresh-pc');
    assert.equal(discovery.trustedProfiles.get('node-fresh-pc')?.online, true);
    assert.ok(saved >= 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});
