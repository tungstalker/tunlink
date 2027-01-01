import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePeerAiEnginesRoutes } from '../../src/routes/peer-ai-engines-routes.mjs';

test('handlePeerAiEnginesRoutes handles HEALTH_MONITOR_FAIL gracefully', async () => {
  const req = { method: 'POST' };
  let responseStatus = 0;
  let responseBody = null;
  const res = {
    writeHead: (status) => { responseStatus = status; },
    end: (body) => { responseBody = JSON.parse(body); }
  };
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/start-ollama',
    readJsonBody: async () => ({}),
    detectGpu: async () => ({ count: 1 }),
    switchLocalAiRuntime: async () => {
      throw new Error('HEALTH_MONITOR_FAIL: Ollama runtime unhealthy');
    },
    sendJson: (resObj, status, payload) => {
      responseStatus = status;
      responseBody = payload;
    }
  };

  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(responseStatus, 400);
  assert.strictEqual(responseBody.ok, false);
  assert.ok(responseBody.error.includes('HEALTH_MONITOR_FAIL'));
});

test('handlePeerAiEnginesRoutes handles peer_not_found gracefully', async () => {
  const req = { method: 'POST' };
  let responseStatus = 0;
  let responseBody = null;
  const res = {};
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/start-strata',
    readJsonBody: async () => ({}),
    detectGpu: async () => ({ count: 1 }),
    switchLocalAiRuntime: async () => {
      throw new Error('peer_not_found: Target peer node is offline');
    },
    sendJson: (resObj, status, payload) => {
      responseStatus = status;
      responseBody = payload;
    }
  };

  const handled = await handlePeerAiEnginesRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(responseStatus, 400);
  assert.strictEqual(responseBody.ok, false);
  assert.ok(responseBody.error.includes('peer_not_found'));
});
