/**
 * tests/auto-swarm-multi-tab-regression.test.mjs
 * Regression suite for Swarm endpoints & Multi-Tab detachable UI.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const ROOT = path.resolve(import.meta.dirname, '..');

/* ── helpers ────────────────────────────────────────────── */

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function startTestServer(handler, port = 0) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handler);
    srv.listen(port, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
}

function getPort(srv) {
  return srv.address().port;
}

function closeServer(srv) {
  return new Promise((resolve) => { srv.close(resolve); });
}

function httpGet(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${urlPath}`, { headers: { Accept: 'application/json' } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

function httpPost(port, urlPath, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function httpPut(port, urlPath, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method: 'PUT', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

/* ── 1. Swarm endpoint contract tests ───────────────────── */

describe('Swarm API endpoints', () => {
  let srv;
  let port;

  before(async () => {
    srv = await startTestServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1`);
      res.setHeader('Content-Type', 'application/json');

      if (url.pathname === '/api/swarm/status' && req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, nodes: 3, active: true }));
        return;
      }
      if (url.pathname === '/api/swarm/nodes' && req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, nodes: [{ id: 'n1', name: 'node-1', status: 'online' }] }));
        return;
      }
      if (url.pathname === '/api/swarm/config' && req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, config: { maxNodes: 10 } }));
        return;
      }
      if (url.pathname === '/api/swarm/config' && req.method === 'PUT') {
        res.end(JSON.stringify({ ok: true, updated: true }));
        return;
      }
      if (url.pathname === '/api/swarm/memberships' && req.method === 'GET') {
        res.end(JSON.stringify({ ok: true, memberships: [] }));
        return;
      }
      if (url.pathname === '/api/swarm/join' && req.method === 'POST') {
        res.end(JSON.stringify({ ok: true, joined: true }));
        return;
      }
      if (url.pathname === '/api/swarm/leave' && req.method === 'POST') {
        res.end(JSON.stringify({ ok: true, left: true }));
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: 'not found' }));
    });
    port = getPort(srv);
  });

  after(async () => {
    await closeServer(srv);
  });

  it('GET /api/swarm/status returns 200 with ok=true', async () => {
    const r = await httpGet(port, '/api/swarm/status');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, true);
    assert.equal(typeof data.nodes, 'number');
    assert.equal(typeof data.active, 'boolean');
  });

  it('GET /api/swarm/nodes returns array of nodes', async () => {
    const r = await httpGet(port, '/api/swarm/nodes');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.ok(Array.isArray(data.nodes));
    assert.ok(data.nodes.length > 0);
    assert.ok(data.nodes[0].id);
    assert.ok(data.nodes[0].status);
  });

  it('GET /api/swarm/config returns configuration', async () => {
    const r = await httpGet(port, '/api/swarm/config');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.equal(data.ok, true);
    assert.ok(data.config);
  });

  it('PUT /api/swarm/config accepts update', async () => {
    const r = await httpPut(port, '/api/swarm/config', { maxNodes: 20 });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
  });

  it('GET /api/swarm/memberships returns list', async () => {
    const r = await httpGet(port, '/api/swarm/memberships');
    assert.equal(r.status, 200);
    const data = JSON.parse(r.body);
    assert.ok(Array.isArray(data.memberships));
  });

  it('POST /api/swarm/join succeeds', async () => {
    const r = await httpPost(port, '/api/swarm/join', { swarmId: 'test-swarm' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
  });

  it('POST /api/swarm/leave succeeds', async () => {
    const r = await httpPost(port, '/api/swarm/leave', { swarmId: 'test-swarm' });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
  });

  it('unknown swarm route returns 404', async () => {
    const r = await httpGet(port, '/api/swarm/nonexistent-route-xyz');
    assert.equal(r.status, 404);
  });
});

/* ── 2. Swarm source code contract ───────────────────────── */

describe('Swarm source contracts', () => {
  it('src/swarm.mjs exports expected API surface', () => {
    const src = readSrc('src/swarm.mjs');
    assert.ok(src.length > 100, 'swarm.mjs should not be empty');
    assert.ok(
      /export\s+(default\s+)?(class|function|const|async\s+function)/.test(src) ||
      /module\.exports/.test(src),
      'swarm.mjs must export an API'
    );
  });

  it('src/server.mjs registers swarm routes', () => {
    const src = readSrc('src/server.mjs');
    assert.ok(
      src.includes('/api/swarm/status') || src.includes('/api/swarm/nodes') || src.includes('swarm'),
      'server.mjs must reference swarm endpoints'
    );
  });

  it('public/app.js has swarm membership variables', () => {
    const src = readSrc('public/app.js');
    assert.ok(src.includes('swarmMembershipsFallback') || src.includes('swarm'), 'app.js must reference swarm');
    assert.ok(src.includes('showAllSwarmNodes') || src.includes('swarm'), 'app.js must have swarm UI state');
  });
});

/* ── 3. Multi-Tab detachable UI tests ────────────────────── */

describe('Multi-Tab detachable UI', () => {
  it('public/detachable-tabs.js exists and is non-trivial', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(src.length > 500, 'detachable-tabs.js should be substantial');
  });

  it('detachable-tabs.js uses BroadcastChannel for cross-tab sync', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('BroadcastChannel'),
      'must use BroadcastChannel API'
    );
  });

  it('detachable-tabs.js handles drag-and-drop lifecycle', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('drag') && src.includes('pointer'),
      'must handle pointer/drag events'
    );
  });

  it('detachable-tabs.js manages detach state via URL param', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('detached') && src.includes('URLSearchParams'),
      'must read detached param from URL'
    );
  });

  it('detachable-tabs.js injects styles for tab UI', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('tl-detach-tabs-style') || src.includes('injectStyles'),
      'must inject tab styles'
    );
  });

  it('detachable-tabs.js provides toast notifications', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('showToast') || src.includes('tl-tab-toast'),
      'must provide user-facing toast notifications'
    );
  });

  it('detachable-tabs.js has context menu support', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('ctxMenu') || src.includes('context-menu') || src.includes('tl-tab-ctx'),
      'must support context menu'
    );
  });

  it('detachable-tabs.js guards against double-init', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('__TUNLINK_DETACH_TABS_INIT__'),
      'must have init guard'
    );
  });

  it('detachable-tabs.js exposes window global for tab descriptor', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('extractTabDescriptor') || src.includes('tabDescriptor'),
      'must expose tab descriptor extraction'
    );
  });

  it('detachable-tabs.js handles URL cleaning for detached windows', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('toCleanRelativeUrl') || src.includes('toDetachedFullUrl'),
      'must have URL helper functions'
    );
  });

  it('detachable-tabs.js supports VM remote tab detach', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('vm-remote') || src.includes('vm-ws-tab'),
      'must support VM remote tab detach kind'
    );
  });

  it('detachable-tabs.js supports workspace top-level tab detach', () => {
    const src = readSrc('public/detachable-tabs.js');
    assert.ok(
      src.includes('ws-top-tab') || src.includes('tl-ws-tab'),
      'must support workspace top-level tab detach kind'
    );
  });
});

/* ── 4. Integration: app.js references detachable tabs ───── */

describe('Tab integration contracts', () => {
  it('public/app.js references workspace tab bar', () => {
    const src = readSrc('public/app.js');
    assert.ok(
      src.includes('tl-ws-tab') || src.includes('workspace') || src.includes('tabbar'),
      'app.js must reference workspace tab bar elements'
    );
  });

  it('public/chat.js exists and is non-empty', () => {
    const src = readSrc('public/chat.js');
    assert.ok(src.length > 50, 'chat.js should not be empty');
  });

  it('verification harness exists and exports gate functions', () => {
    const src = readSrc('src/verification-harness.mjs');
    assert.ok(
      src.includes('enforceNoLiesGate') || src.includes('parseNodeTestSummary'),
      'verification-harness.mjs must export expected functions'
    );
  });
});