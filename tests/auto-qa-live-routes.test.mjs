import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { extractRoutes, probePage } from '../scripts/qa-live.mjs';

test('extractRoutes filters GET routes and skips POST/PUT/DELETE/PATCH and allowlist lines', () => {
  const sample = `
    if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, {});
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/mobile/apk') return;
    if (
      req.method === 'GET' &&
      pathname === '/api/wrapped/status'
    ) return;
    if (req.method === 'POST' && pathname === '/api/chat/send') return;
    if (req.method === 'DELETE' && pathname === '/api/items/clear') return;
    if (req.method === 'PUT' && pathname === '/api/items/put') return;
    if (req.method === 'PATCH' && pathname === '/api/items/patch') return;
    const isMediaBody = pathname === '/api/chat/attachments/upload';
  `;
  const routes = extractRoutes(sample);
  assert.deepEqual(routes, ['/api/health', '/api/mobile/apk', '/api/wrapped/status']);
});

test('extractRoutes against src/server.mjs includes /api/health and excludes POST-only routes', () => {
  const routes = extractRoutes();
  assert.ok(routes.includes('/api/health'));
  assert.ok(!routes.includes('/api/chat/send'));
  assert.ok(!routes.includes('/api/pair/request'));
  assert.ok(!routes.includes('/api/peer-ai/switch-model'));
});

test('probePage reports expectVersion once without double vv prefix', async () => {
  const srv = http.createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>' + 'x'.repeat(600) + '</body></html>');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = srv.address();
    const out = await probePage('/', 'v5.24.49', `http://127.0.0.1:${port}`);
    assert.equal(out.ok, false);
    assert.equal(out.code, 'VERSION_MISMATCH');
    assert.ok(!out.error.includes('vv'), `unexpected double v in "${out.error}"`);
    assert.ok(out.error.includes('v5.24.49'));
  } finally {
    srv.close();
  }
});
