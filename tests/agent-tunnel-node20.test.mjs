import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  AgentTunnelManager,
  DesktopOutboundTunnelClient,
  NodeNativeWebSocket
} from '../src/agent-tunnel.mjs';

test('NodeNativeWebSocket connects DesktopOutboundTunnelClient to AgentTunnelManager (Node 20 fallback)', async () => {
  const sharedSecret = 'test-shared-secret-node20-ws';
  const hubNodeId = 'node-hub-test';
  const peerNodeId = 'node-x1-test';

  let hubPort = 0;
  let peerPort = 0;
  let receivedHello = null;
  let receivedProfile = null;
  let resolveConnected;
  const connectedPromise = new Promise((resolve) => {
    resolveConnected = resolve;
  });

  // Minimal local peer HTTP server that receives tunneled requests
  const peerServer = http.createServer((req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, nodeId: peerNodeId, fromTunnel: true }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise((resolve) => peerServer.listen(0, '127.0.0.1', resolve));
  peerPort = peerServer.address().port;

  const hubCfg = {
    nodeId: hubNodeId,
    nodeName: 'Hub-Test',
    trustedPeers: {
      [peerNodeId]: {
        nodeId: peerNodeId,
        nodeName: 'X1-Test',
        sharedSecret
      }
    },
    blockedPeers: []
  };

  const agentTunnel = new AgentTunnelManager({
    getConfig: () => hubCfg,
    getLocalMacInfo: () => ({}),
    onPeerUpdated: (nodeId, profile) => {
      if (nodeId === peerNodeId) {
        receivedProfile = profile;
        resolveConnected();
      }
    },
    heartbeatIntervalMs: 5000,
    appTimeoutMs: 15000
  });

  const hubServer = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  hubServer.on('upgrade', (req, socket, head) => {
    agentTunnel.handleUpgrade(req, socket, head);
  });
  await new Promise((resolve) => hubServer.listen(0, '127.0.0.1', resolve));
  hubPort = hubServer.address().port;

  const peerCfg = {
    nodeId: peerNodeId,
    nodeName: 'X1-Test',
    httpPort: peerPort,
    trustedPeers: {
      [hubNodeId]: {
        nodeId: hubNodeId,
        nodeName: 'Hub-Test',
        lanUrl: `http://127.0.0.1:${hubPort}`,
        sharedSecret
      }
    },
    blockedPeers: []
  };

  const client = new DesktopOutboundTunnelClient({
    getConfig: () => peerCfg,
    getLocalProfile: async () => ({ nodeId: peerNodeId, nodeName: 'X1-Test', platform: 'linux' }),
    isPeerAllowed: () => false,
    onHello: (peerId, msg) => {
      receivedHello = { peerId, msg };
    },
    wsCtor: NodeNativeWebSocket,
    pingIntervalMs: 5000,
    pongTimeoutMs: 15000
  });

  try {
    client.syncPeers();
    await Promise.race([
      connectedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for NodeNativeWebSocket tunnel')), 5000))
    ]);

    assert.equal(agentTunnel.hasSession(peerNodeId), true);
    assert.equal(receivedProfile?.nodeId, peerNodeId);
    assert.equal(receivedProfile?.platform, 'linux');
    assert.equal(receivedHello?.peerId, hubNodeId);

    const tunnelRes = await agentTunnel.fetchLike(peerNodeId, '/api/health', { method: 'GET', timeoutMs: 3000 });
    assert.equal(tunnelRes.status, 200);
    const body = await tunnelRes.json();
    assert.deepEqual(body, { ok: true, nodeId: peerNodeId, fromTunnel: true });
  } finally {
    client.stop('test-done');
    agentTunnel.disconnectPeer(peerNodeId, 'test-done');
    if (agentTunnel.pingTimer) clearInterval(agentTunnel.pingTimer);
    await new Promise((resolve) => hubServer.close(resolve));
    await new Promise((resolve) => peerServer.close(resolve));
  }
});
