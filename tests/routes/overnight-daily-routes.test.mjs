import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOvernightDailyRoutes } from '../../src/routes/overnight-daily-routes.mjs';

test('handleOvernightDailyRoutes ignores non-auth phase', async () => {
  const req = { method: 'GET', url: '/api/daily-tasks/overnight', headers: {} };
  let sent = false;
  const res = {};
  const ctx = { phase: 'pre-auth', pathname: '/api/daily-tasks/overnight', sendJson: () => { sent = true; } };
  const handled = await handleOvernightDailyRoutes(req, res, ctx);
  assert.equal(handled, false);
  assert.equal(sent, false);
});

test('handleOvernightDailyRoutes returns 503 when controller missing', async () => {
  const req = { method: 'GET', url: '/api/daily-tasks/overnight', headers: {} };
  let status = 0;
  let payload = null;
  const res = {};
  const ctx = {
    phase: 'auth',
    pathname: '/api/daily-tasks/overnight',
    sendJson: (r, s, p) => { status = s; payload = p; return true; },
    readJsonBody: async () => ({})
  };
  const handled = await handleOvernightDailyRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 503);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, 'overnight_daily_unavailable');
});

test('handleOvernightDailyRoutes handles GET /api/daily-tasks/overnight successfully', async () => {
  const req = { method: 'GET', url: '/api/daily-tasks/overnight', headers: {} };
  let status = 0;
  let payload = null;
  const res = {};
  const ctrl = {
    getState: () => ({ running: false, lastRun: 12345 }) 
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/daily-tasks/overnight',
    overnightDailyController: ctrl,
    sendJson: (r, s, p) => { status = s; payload = p; return true; },
    readJsonBody: async () => ({})
  };
  const handled = await handleOvernightDailyRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.lastRun, 12345);
});

test('handleOvernightDailyRoutes handles custom-modules list', async () => {
  const req = { method: 'GET', url: '/api/custom-modules', headers: {} };
  let status = 0;
  let payload = null;
  const res = {};
  const modMgr = {
    listModules: () => ({ modules: [{ id: 'test-mod' }] })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/custom-modules',
    customModuleManager: modMgr,
    sendJson: (r, s, p) => { status = s; payload = p; return true; },
    readJsonBody: async () => ({})
  };
  const handled = await handleOvernightDailyRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.modules.length, 1);
});
