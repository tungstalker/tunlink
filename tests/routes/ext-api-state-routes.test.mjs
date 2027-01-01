import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  syncSwarmKeyToPeers,
  revealSecretFromOnlinePeers,
  handleExtApiStateRoutes
} from '../../src/routes/ext-api-state-routes.mjs';

// ---------------------------------------------------------------------------
// syncSwarmKeyToPeers
// ---------------------------------------------------------------------------

test('syncSwarmKeyToPeers returns zero counts when there are no peers', async () => {
  const ctx = {
    config: {},
    getActiveSwarmId: () => null,
    getLinkedNodes: async () => [{ nodeId: 'local', isSelf: true, online: true }],
    isNodeInSwarm: () => true,
    findLinkedTarget: () => null,
    peerFetch: async () => ({ ok: true })
  };
  const result = await syncSwarmKeyToPeers(ctx, 'upsert', {});
  assert.deepEqual(result, { syncedCount: 0, attemptedCount: 0 });
});

test('syncSwarmKeyToPeers counts successful peer syncs', async () => {
  const ctx = {
    config: {},
    getActiveSwarmId: () => null,
    getLinkedNodes: async () => [
      { nodeId: 'local', isSelf: true, online: true },
      { nodeId: 'peer-a', isSelf: false, online: true }
    ],
    isNodeInSwarm: () => true,
    findLinkedTarget: (id) => ({ nodeId: id, node: { online: true } }),
    peerFetch: async () => ({ ok: true })
  };
  const result = await syncSwarmKeyToPeers(ctx, 'upsert', { record: { id: 'k1' } });
  assert.deepEqual(result, { syncedCount: 1, attemptedCount: 1 });
});

test('syncSwarmKeyToPeers does not count failed peer fetches', async () => {
  const ctx = {
    config: {},
    getActiveSwarmId: () => null,
    getLinkedNodes: async () => [{ nodeId: 'peer-a', isSelf: false, online: true }],
    isNodeInSwarm: () => true,
    findLinkedTarget: (id) => ({ nodeId: id, node: { online: true } }),
    peerFetch: async () => { throw new Error('network'); }
  };
  const result = await syncSwarmKeyToPeers(ctx, 'upsert', {});
  assert.deepEqual(result, { syncedCount: 0, attemptedCount: 1 });
});

test('syncSwarmKeyToPeers skips peers that resolve to self', async () => {
  const ctx = {
    config: {},
    getActiveSwarmId: () => null,
    getLinkedNodes: async () => [{ nodeId: 'peer-a', isSelf: false, online: true }],
    isNodeInSwarm: () => true,
    findLinkedTarget: () => ({ nodeId: 'peer-a', isSelf: true }),
    peerFetch: async () => ({ ok: true })
  };
  const result = await syncSwarmKeyToPeers(ctx, 'upsert', {});
  assert.deepEqual(result, { syncedCount: 0, attemptedCount: 1 });
});

// ---------------------------------------------------------------------------
// revealSecretFromOnlinePeers
// ---------------------------------------------------------------------------

test('revealSecretFromOnlinePeers returns the first peer secret', async () => {
  const ctx = {
    findLinkedTarget: (id) => ({ nodeId: id, node: { online: true } }),
    peerFetch: async () => ({ ok: true, status: 200 }),
    readJsonSafe: async () => ({ secret: 'sec-1', key: { id: 'k1' } })
  };
  const endpoints = {
    machines: [
      { nodeId: 'local', isSelf: true, online: true },
      { nodeId: 'peer-a', online: true }
    ]
  };
  const result = await revealSecretFromOnlinePeers(ctx, 'k1', endpoints);
  assert.deepEqual(result, { secret: 'sec-1', key: { id: 'k1' } });
});

test('revealSecretFromOnlinePeers skips self, offline, and skipped nodes', async () => {
  const ctx = {
    findLinkedTarget: () => ({ nodeId: 'x', node: { online: true } }),
    peerFetch: async () => ({ ok: true }),
    readJsonSafe: async () => ({ secret: 'nope' })
  };
  const endpoints = {
    machines: [
      { nodeId: 'local', isSelf: true, online: true },
      { nodeId: 'peer-off', online: false },
      { nodeId: 'peer-skip', online: true }
    ]
  };
  const result = await revealSecretFromOnlinePeers(ctx, 'k1', endpoints, new Set(['peer-skip']));
  assert.equal(result, null);
});

test('revealSecretFromOnlinePeers returns null when endpoints is undefined', async () => {
  const ctx = {
    findLinkedTarget: () => null,
    peerFetch: async () => ({ ok: true }),
    readJsonSafe: async () => ({})
  };
  const result = await revealSecretFromOnlinePeers(ctx, 'k1', undefined);
  assert.equal(result, null);
});

// ---------------------------------------------------------------------------
// handleExtApiStateRoutes
// ---------------------------------------------------------------------------

test('handleExtApiStateRoutes returns false when phase is not auth', async () => {
  const result = await handleExtApiStateRoutes(
    { method: 'GET' },
    {},
    { phase: 'render', pathname: '/api/ext-api/state' }
  );
  assert.equal(result, false);
});

test('handleExtApiStateRoutes returns false for non ext-api pathname', async () => {
  const result = await handleExtApiStateRoutes(
    { method: 'GET' },
    {},
    { phase: 'auth', pathname: '/api/other' }
  );
  assert.equal(result, false);
});

test('handleExtApiStateRoutes handles sync-key upsert', async () => {
  let sentStatus = null;
  let sentBody = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/sync-key',
    config: { nodeId: 'local' },
    readJsonBody: async () => ({ action: 'upsert', record: { id: 'k1' } }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; },
    externalApi: {
      upsertSyncedKey: (rec) => ({ id: rec.id, ok: true })
    }
  };
  const handled = await handleExtApiStateRoutes({ method: 'POST' }, {}, ctx);
  assert.equal(handled, true);
  assert.equal(sentStatus, 200);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.action, 'upsert');
});

test('handleExtApiStateRoutes rejects unsupported sync-key action', async () => {
  let sentStatus = null;
  let sentBody = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/sync-key',
    config: {},
    readJsonBody: async () => ({ action: 'bogus' }),
    sendJson: (r, status, body) => { sentStatus = status; sentBody = body; },
    externalApi: {}
  };
  const handled = await handleExtApiStateRoutes({ method: 'POST' }, {}, ctx);
  assert.equal(handled, true);
  assert.equal(sentStatus, 400);
  assert.equal(sentBody.ok, false);
});

test('handleExtApiStateRoutes returns state', async () => {
  let sentBody = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/state',
    config: { nodeId: 'local', nodeName: 'Local Node' },
    sendJson: (r, status, body) => { sentBody = body; },
    externalApi: {
      getPublicState: () => ({ keys: [], settings: {}, recentLogs: [] })
    },
    buildExternalApiEndpoints: async () => ({ machines: [] })
  };
  const handled = await handleExtApiStateRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(handled, true);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.nodeId, 'local');
});

test('handleExtApiStateRoutes updates local settings', async () => {
  let sentBody = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/settings',
    config: { nodeId: 'local' },
    readJsonBody: async () => ({ targetNodeId: 'local', enabled: true }),
    sendJson: (r, status, body) => { sentBody = body; },
    externalApi: {
      updateSettings: (body) => ({ ...body })
    }
  };
  const handled = await handleExtApiStateRoutes({ method: 'POST' }, {}, ctx);
  assert.equal(handled, true);
  assert.equal(sentBody.ok, true);
});

test('handleExtApiStateRoutes builds snippets', async () => {
  let sentBody = null;
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/snippets',
    config: { nodeId: 'local', nodeName: 'Local' },
    readJsonBody: async () => ({ apiKey: 'real-key', model: 'gpt' }),
    sendJson: (r, status, body) => { sentBody = body; },
    externalApi: {},
    buildExternalApiEndpoints: async () => ({
      machines: [{ nodeId: 'local', isSelf: true, online: true }],
      swarmV1Url: 'http://local/v1'
    }),
    buildIntegrationSnippets: (opts) => ({ generated: true, opts })
  };
  const handled = await handleExtApiStateRoutes({ method: 'POST' }, {}, ctx);
  assert.equal(handled, true);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.hasStoredSecret, true);
});
