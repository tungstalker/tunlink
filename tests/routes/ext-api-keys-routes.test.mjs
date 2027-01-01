import test from 'node:test';
import assert from 'node:assert/strict';
import { handleExtApiKeysRoutes } from '../../src/routes/ext-api-keys-routes.mjs';

test('handleExtApiKeysRoutes - skips non-keys path', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/api/other') };
  let sentStatus = null;
  const res = {};
  const ctx = { pathname: '/api/other', sendJson: (r, status) => { sentStatus = status; } };
  const handled = await handleExtApiKeysRoutes(req, res, ctx);
  assert.equal(handled, false);
});

test('handleExtApiKeysRoutes - handles missing key on rotate error gracefully', async () => {
  const req = { method: 'POST', url: new URL('http://localhost/api/ext-api/keys/nonexistent/rotate') };
  let responseBody = null;
  let responseStatus = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/ext-api/keys/nonexistent/rotate',
    url: new URL('http://localhost/api/ext-api/keys/nonexistent/rotate'),
    config: { nodeId: 'node-1', nodeName: 'Node 1' },
    sendJson: (r, status, body) => { responseStatus = status; responseBody = body; },
    readJsonBody: async () => ({}),
    buildExternalApiEndpoints: async () => ({ machines: [], swarmV1Url: 'http://localhost/v1' }),
    externalApi: {
      rotateKey: () => { throw new Error('Không tìm thấy API Key.'); }
    }
  };
  const handled = await handleExtApiKeysRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(responseStatus, 404);
  assert.equal(responseBody.ok, false);
  assert.equal(responseBody.code, 'KEY_NOT_FOUND');
});
