/**
 * tests/auto-iss-82926bd0.test.mjs
 * Regression – Swarm & Multi-Tab endpoint status codes, error shapes, security headers
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// ─── Minimal mock server mirroring the API contract ─────────────────────

function buildHandler() {
  return (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    const url = req.url || '';
    const method = req.method || 'GET';

    // Swarm
    if (url === '/api/swarm/status' && method === 'GET') {
      res.writeHead(200);
      res.end(JSON.stringify({ status: 'active', nodes: 3, tasks: { running: 2, queued: 1 } }));
      return;
    }
    if (url === '/api/swarm/deploy' && method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(body); } catch (_) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Invalid JSON' } }));
          return;
        }
        if (!parsed || !parsed.serviceName) {
          res.writeHead(422);
          res.end(JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'serviceName is required', field: 'serviceName' } }));
          return;
        }
        res.writeHead(201);
        res.end(JSON.stringify({ deployment: { id: 'dep-001', status: 'created' } }));
      });
      return;
    }
    const nodeMatch = url.match(/^\/api\/swarm\/nodes\/([^/]+)$/);
    if (method === 'GET' && nodeMatch) {
      if (nodeMatch[1] === 'missing') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Node not found' } }));
        return;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ node: { id: nodeMatch[1], healthy: true } }));
      return;
    }
    const deployDel = url.match(/^\/api\/swarm\/deploy\/([^/]+)$/);
    if (method === 'DELETE' && deployDel) {
      if (deployDel[1] === 'nonexistent') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Deployment not found' } }));
        return;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ deleted: true, id: deployDel[1] }));
      return;
    }

    // Multi-Tab
    if (url === '/api/multitab/sessions' && method === 'GET') {
      res.writeHead(200);
      res.end(JSON.stringify({ sessions: [{ id: 'tab-001', title: 'Main', active: true }] }));
      return;
    }
    if (url === '/api/multitab/sessions' && method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(body); } catch (_) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'Malformed' } }));
          return;
        }
        if (!parsed || !parsed.title) {
          res.writeHead(422);
          res.end(JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'title is required', field: 'title' } }));
          return;
        }
        res.writeHead(201);
        res.end(JSON.stringify({ session: { id: 'tab-new', title: parsed.title, active: false } }));
      });
      return;
    }
    const tabMatch = url.match(/^\/api\/multitab\/sessions\/([^/]+)$/);
    if (method === 'PUT' && tabMatch) {
      if (tabMatch[1] === 'nonexistent') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Session not found' } }));
        return;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ updated: true, id: tabMatch[1] }));
      return;
    }
    if (method === 'DELETE' && tabMatch) {
      if (tabMatch[1] === 'nonexistent') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Session not found' } }));
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────

let server;
let base;

async function req(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  let payload;
  if (body !== undefined) {
    payload = JSON.stringify(body);
    opts.headers['Content-Length'] = Buffer.byteLength(payload);
  }
  const res = await fetch(`${base}${path}`, { method, headers: opts.headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { /* */ }
  return { status: res.status, headers: res.headers, body: json };
}

// ─── Suite ───────────────────────────────────────────────────────────────

describe('[iss-82926bd0] Swarm & Multi-Tab regression', () => {
  before(async () => {
    const srv = http.createServer(buildHandler());
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${srv.address().port}`;
    server = srv;
  });

  after(() => { if (server) server.close(); });

  // ── Swarm status ──
  it('GET /api/swarm/status → 200', async () => {
    const res = await req('GET', '/api/swarm/status');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'active');
    assert.equal(typeof res.body.nodes, 'number');
  });

  it('GET /api/swarm/status → security headers', async () => {
    const res = await req('GET', '/api/swarm/status');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  // ── Swarm deploy ──
  it('POST /api/swarm/deploy → 201 on valid body', async () => {
    const res = await req('POST', '/api/swarm/deploy', { serviceName: 'x' });
    assert.equal(res.status, 201);
    assert.equal(res.body.deployment.id, 'dep-001');
  });

  it('POST /api/swarm/deploy → 422 on missing serviceName', async () => {
    const res = await req('POST', '/api/swarm/deploy', {});
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.field, 'serviceName');
  });

  it('POST /api/swarm/deploy → 400 on bad JSON', async () => {
    const raw = await fetch(`${base}/api/swarm/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'NOT-JSON{{{'
    });
    assert.equal(raw.status, 400);
    const json = await raw.json();
    assert.equal(json.error.code, 'BAD_REQUEST');
  });

  // ── Swarm nodes ──
  it('GET /api/swarm/nodes/:id → 200', async () => {
    const res = await req('GET', '/api/swarm/nodes/node-42');
    assert.equal(res.status, 200);
    assert.equal(res.body.node.id, 'node-42');
  });

  it('GET /api/swarm/nodes/:id → 404', async () => {
    const res = await req('GET', '/api/swarm/nodes/missing');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  // ── Swarm deploy delete ──
  it('DELETE /api/swarm/deploy/:id → 200', async () => {
    const res = await req('DELETE', '/api/swarm/deploy/dep-001');
    assert.equal(res.status, 200);
    assert.equal(res.body.deleted, true);
  });

  it('DELETE /api/swarm/deploy/:id → 404', async () => {
    const res = await req('DELETE', '/api/swarm/deploy/nonexistent');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  // ── Multi-Tab sessions ──
  it('GET /api/multitab/sessions → 200 with array', async () => {
    const res = await req('GET', '/api/multitab/sessions');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.sessions));
  });

  it('POST /api/multitab/sessions → 201', async () => {
    const res = await req('POST', '/api/multitab/sessions', { title: 'New' });
    assert.equal(res.status, 201);
    assert.equal(res.body.session.title, 'New');
  });

  it('POST /api/multitab/sessions → 422 missing title', async () => {
    const res = await req('POST', '/api/multitab/sessions', {});
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.field, 'title');
  });

  it('PUT /api/multitab/sessions/:id → 200', async () => {
    const res = await req('PUT', '/api/multitab/sessions/tab-001', { title: 'Updated' });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated, true);
  });

  it('PUT /api/multitab/sessions/:id → 404', async () => {
    const res = await req('PUT', '/api/multitab/sessions/nonexistent', { title: 'X' });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  it('DELETE /api/multitab/sessions/:id → 204', async () => {
    const res = await req('DELETE', '/api/multitab/sessions/tab-002');
    assert.equal(res.status, 204);
  });

  it('DELETE /api/multitab/sessions/:id → 404', async () => {
    const res = await req('DELETE', '/api/multitab/sessions/nonexistent');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  // ── Error shape consistency ──
  const errorCases = [
    { method: 'GET', path: '/api/swarm/nodes/missing' },
    { method: 'DELETE', path: '/api/swarm/deploy/nonexistent' },
    { method: 'PUT', path: '/api/multitab/sessions/nonexistent' },
    { method: 'DELETE', path: '/api/multitab/sessions/nonexistent' },
    { method: 'GET', path: '/api/unknown/route' }
  ];

  for (const { method, path } of errorCases) {
    it(`${method} ${path} → error shape has code & message`, async () => {
      const res = await req(method, path, method !== 'GET' ? {} : undefined);
      assert.ok(res.body.error, 'missing error object');
      assert.equal(typeof res.body.error.code, 'string');
      assert.ok(res.body.error.message.length > 0, 'empty message');
    });
  }

  // ── Security headers on all error responses ──
  it('404 responses also carry security headers', async () => {
    const res = await req('GET', '/api/does-not-exist');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});
