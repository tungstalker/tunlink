import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHelpRoutes, helpRoutesTelemetry } from '../../src/routes/help-routes.mjs';

test('handleHelpRoutes returns 503 when helpRequests store is missing', async () => {
  const req = { method: 'GET', headers: {} };
  let statusCode = 200;
  let sentBody = null;
  const res = {
    writeHead() {},
    end(body) { sentBody = body; }
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/help/requests',
    sendJson(_res, status, payload) {
      statusCode = status;
      sentBody = payload;
    }
  };

  const handled = await handleHelpRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 503);
  assert.equal(sentBody.ok, false);
  assert.equal(sentBody.error.code, 'STORE_UNAVAILABLE');
});

test('handleHelpRoutes lists requests when store is valid', async () => {
  const itemsList = [{ id: 'req-1', status: 'open' }];
  const fakeStore = {
    counts: () => ({ open: 1, done: 0 }),
    list: () => itemsList
  };
  const req = { method: 'GET', headers: {} };
  let statusCode = 0;
  let sentBody = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/help/requests',
    helpRequests: fakeStore,
    url: new URL('http://localhost/api/help/requests'),
    sendJson(_res, status, payload) {
      statusCode = status;
      sentBody = payload;
    }
  };

  const handled = await handleHelpRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 200);
  assert.equal(sentBody.ok, true);
  assert.deepEqual(sentBody.items, itemsList);
  assert.equal(helpRoutesTelemetry.requests_total > 0, true);
});
