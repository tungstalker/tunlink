import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshDiscovery } from '../src/discovery.mjs';
import { computeNonceProof } from '../src/pairing.mjs';
import { DesktopOutboundTunnelClient } from '../src/agent-tunnel.mjs';

function makeDiscoveryFixture(overrides = {}) {
  const cfg = {
    nodeId: 'node-hub',
    nodeName: 'Hub-Node',
    publicUrl: 'https://hub.example.com',
    blockedPeers: [],
    trustedPeers: {
      'node-worker': {
        nodeId: 'node-worker',
        nodeName: 'Worker-PC',
        lanIp: '',
        httpPort: 48788,
        lanUrl: '',
        remoteUrl: 'https://hub.example.com',
        sharedSecret: 'secret-worker-123',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      }
    },
    swarms: {
      'swarm-node-hub': {
        swarmId: 'swarm-node-hub',
        hubNodeId: 'node-hub',
        hubNodeName: 'Hub-Node',
        role: 'owner',
        nodeSlots: { '1': 'node-hub', '2': 'node-worker' }
      }
    },
    ...overrides
  };
  let saveCount = 0;
  const discovery = new MeshDiscovery(
    () => cfg,
    () => ({ nodeId: cfg.nodeId, nodeName: cfg.nodeName }),
    () => { saveCount += 1; }
  );
  return { cfg, discovery, getSaveCount: () => saveCount };
}

test('401 SELF_LOOPBACK on remoteUrl does not remove peer and clears bad remoteUrl', async () => {
  const { cfg, discovery, getSaveCount } = makeDiscoveryFixture();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ code: 'SELF_LOOPBACK', responderNodeId: 'node-hub', error: 'loopback' }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
  try {
    for (let i = 0; i < 5; i++) {
      await discovery.pollTrustedPeers();
    }
    assert.ok(cfg.trustedPeers['node-worker'], 'Peer must not be deleted on self-loopback');
    assert.equal(cfg.trustedPeers['node-worker'].remoteUrl, '');
    assert.equal(discovery.unpairedStrikes.get('node-worker') || 0, 0);
    assert.ok(getSaveCount() >= 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('401 UNPAIRED from wrong responderNodeId does not remove peer and clears bad remoteUrl', async () => {
  const { cfg, discovery } = makeDiscoveryFixture();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ code: 'UNPAIRED', responderNodeId: 'node-other', error: 'unpaired' }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
  try {
    for (let i = 0; i < 5; i++) {
      await discovery.pollTrustedPeers();
    }
    assert.ok(cfg.trustedPeers['node-worker'], 'Peer must not be deleted when responderNodeId differs');
    assert.equal(cfg.trustedPeers['node-worker'].remoteUrl, '');
    assert.equal(discovery.unpairedStrikes.get('node-worker') || 0, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('401 UNPAIRED without responderNodeId (legacy peer) on remoteUrl does not remove peer', async () => {
  const { cfg, discovery } = makeDiscoveryFixture();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ code: 'UNPAIRED', error: 'legacy 401' }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
  try {
    for (let i = 0; i < 5; i++) {
      await discovery.pollTrustedPeers();
    }
    assert.ok(cfg.trustedPeers['node-worker'], 'Peer must not be deleted on ambiguous remote 401 without responderNodeId');
    assert.equal(discovery.unpairedStrikes.get('node-worker') || 0, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('401 UNPAIRED with matching responderNodeId deletes peer after 3 strikes past grace period', async () => {
  const { cfg, discovery, getSaveCount } = makeDiscoveryFixture();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ code: 'UNPAIRED', responderNodeId: 'node-worker', error: 'unpaired' }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
  try {
    await discovery.pollTrustedPeers();
    assert.ok(cfg.trustedPeers['node-worker']);
    await discovery.pollTrustedPeers();
    assert.ok(cfg.trustedPeers['node-worker']);
    await discovery.pollTrustedPeers();
    assert.equal(cfg.trustedPeers['node-worker'], undefined, 'Peer should be removed after 3 verified UNPAIRED strikes');
    assert.ok(getSaveCount() >= 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('trycloudflare quick tunnel does not overwrite custom domain remoteUrl and self publicUrl is ignored', async () => {
  const { cfg, discovery } = makeDiscoveryFixture({
    publicUrl: 'https://self-domain.example.com',
    trustedPeers: {
      'node-worker': {
        nodeId: 'node-worker',
        nodeName: 'Hub-Linux',
        lanIp: '10.0.0.10',
        httpPort: 48788,
        lanUrl: 'http://10.0.0.10:48788',
        remoteUrl: 'https://hub.example.com',
        sharedSecret: 'secret-worker-123',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      },
      'node-self-url-peer': {
        nodeId: 'node-self-url-peer',
        nodeName: 'Peer-B',
        lanIp: '10.0.0.11',
        httpPort: 48788,
        lanUrl: 'http://10.0.0.11:48788',
        remoteUrl: '',
        sharedSecret: 'secret-peer-b',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      }
    }
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (urlStr) => {
    const u = new URL(urlStr);
    const nonce = u.searchParams.get('nonce') || '';
    if (u.hostname === '10.0.0.10') {
      const proof = computeNonceProof('secret-worker-123', nonce);
      return new Response(
        JSON.stringify({
          nodeId: 'node-worker',
          nodeName: 'Hub-Linux',
          lanIp: '10.0.0.10',
          httpPort: 48788,
          publicUrl: 'https://random-quick.trycloudflare.com'
        }),
        { status: 200, headers: { 'content-type': 'application/json', 'x-tunlink-proof': proof } }
      );
    }
    const proof = computeNonceProof('secret-peer-b', nonce);
    return new Response(
      JSON.stringify({
        nodeId: 'node-self-url-peer',
        nodeName: 'Peer-B',
        lanIp: '10.0.0.11',
        httpPort: 48788,
        publicUrl: 'https://self-domain.example.com'
      }),
      { status: 200, headers: { 'content-type': 'application/json', 'x-tunlink-proof': proof } }
    );
  };

  try {
    await discovery.pollTrustedPeers();
    assert.equal(cfg.trustedPeers['node-worker'].remoteUrl, 'https://hub.example.com');
    assert.equal(cfg.trustedPeers['node-self-url-peer'].remoteUrl, '');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('transient poll timeouts keep peer online with reconnecting=true during grace window and recover on next OK', async () => {
  const { cfg, discovery } = makeDiscoveryFixture({
    trustedPeers: {
      'node-worker': {
        nodeId: 'node-worker',
        nodeName: 'Worker-PC',
        lanIp: '10.0.0.10',
        httpPort: 48788,
        lanUrl: 'http://10.0.0.10:48788',
        remoteUrl: '',
        sharedSecret: 'secret-worker-123',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      }
    }
  });

  const origFetch = globalThis.fetch;
  let shouldFail = false;
  globalThis.fetch = async (urlStr) => {
    if (shouldFail) throw new Error('ETIMEDOUT');
    const u = new URL(urlStr);
    const nonce = u.searchParams.get('nonce') || '';
    const proof = computeNonceProof('secret-worker-123', nonce);
    return new Response(
      JSON.stringify({ nodeId: 'node-worker', nodeName: 'Worker-PC', lanIp: '10.0.0.10', httpPort: 48788 }),
      { status: 200, headers: { 'content-type': 'application/json', 'x-tunlink-proof': proof } }
    );
  };

  try {
    await discovery.pollTrustedPeers();
    assert.equal(discovery.trustedProfiles.get('node-worker').online, true);

    shouldFail = true;
    await discovery.pollTrustedPeers(); // strike 1
    assert.equal(discovery.trustedProfiles.get('node-worker').online, true);
    assert.equal(discovery.trustedProfiles.get('node-worker').reconnecting, true);

    await discovery.pollTrustedPeers(); // strike 2
    assert.equal(discovery.trustedProfiles.get('node-worker').online, true);
    assert.equal(discovery.trustedProfiles.get('node-worker').reconnecting, true);

    await discovery.pollTrustedPeers(); // strike 3 -> offline
    assert.equal(discovery.trustedProfiles.get('node-worker').online, false);
    assert.equal(discovery.trustedProfiles.get('node-worker').offlineReason, 'UNREACHABLE');

    // Recovers cleanly and resets offlineStrikes
    shouldFail = false;
    await discovery.pollTrustedPeers();
    assert.equal(discovery.trustedProfiles.get('node-worker').online, true);
    assert.equal(discovery.trustedProfiles.get('node-worker').reconnecting, false);
    assert.equal(discovery.offlineStrikes.get('node-worker') || 0, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('wrong-peer on LAN/remote flags PORT_CONFLICT_WRONG_NODE without deleting peer', async () => {
  const { cfg, discovery } = makeDiscoveryFixture({
    trustedPeers: {
      'node-worker': {
        nodeId: 'node-worker',
        nodeName: 'Worker-PC',
        lanIp: '192.168.1.50',
        httpPort: 48788,
        lanUrl: 'http://192.168.1.50:48788',
        remoteUrl: '',
        sharedSecret: 'secret-worker-123',
        pairedAt: '2026-01-01T00:00:00.000Z',
        swarmIds: ['swarm-node-hub']
      }
    }
  });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ code: 'UNPAIRED', responderNodeId: 'node-impostor-999' }),
    { status: 401, headers: { 'content-type': 'application/json' } }
  );
  try {
    await discovery.pollTrustedPeers();
    assert.ok(cfg.trustedPeers['node-worker']);
    const prof = discovery.trustedProfiles.get('node-worker');
    assert.equal(prof.online, false);
    assert.equal(prof.offlineReason, 'PORT_CONFLICT_WRONG_NODE');
    assert.equal(prof.conflictNodeId, 'node-impostor-999');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('DesktopOutboundTunnelClient zombie WebSocket watchdog closes silent socket and reconnects', async () => {
  const origWs = globalThis.WebSocket;
  const createdSockets = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      this.sent = [];
      this.closedCount = 0;
      createdSockets.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.emit('open', {});
      }, 5);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, ev) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      this.closedCount += 1;
      this.readyState = 3;
      this.emit('close', {});
    }
  }
  globalThis.WebSocket = FakeWebSocket;

  const cfg = {
    nodeId: 'node-worker',
    nodeName: 'Worker-PC',
    trustedPeers: {
      'node-hub': {
        nodeId: 'node-hub',
        sharedSecret: 'secret-hub-123',
        lanUrl: 'http://127.0.0.1:48788'
      }
    }
  };
  const client = new DesktopOutboundTunnelClient({
    getConfig: () => cfg,
    pingIntervalMs: 30,
    pongTimeoutMs: 70
  });

  try {
    client.syncPeers();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(createdSockets.length, 1);

    // Wait > pongTimeoutMs without sending any pong -> zombie watchdog closes first socket and schedules reconnect
    await new Promise((r) => setTimeout(r, 140));
    assert.ok(createdSockets[0].closedCount >= 1, 'Silent zombie WebSocket should be closed by watchdog');

    // Wait for reconnect timer (1500ms) -> second WebSocket should be opened automatically
    await new Promise((r) => setTimeout(r, 1650));
    assert.ok(createdSockets.length >= 2, `Expected reconnect WebSocket, got ${createdSockets.length}`);
  } finally {
    client.stop();
    globalThis.WebSocket = origWs;
  }
});
