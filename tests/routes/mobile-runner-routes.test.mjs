import test from 'node:test';
import assert from 'node:assert/strict';
import {
  handleMobileRunnerRoutes,
  handleMobileRunnerStudioUpgrade,
  MOBILE_RUNNER_API_PREFIX,
  MOBILE_RUNNER_STUDIO_PREFIX
} from '../../src/routes/mobile-runner-routes.mjs';

test('mobile-runner constants and exports', () => {
  assert.strictEqual(MOBILE_RUNNER_API_PREFIX, '/api/mobile-runner');
  assert.strictEqual(MOBILE_RUNNER_STUDIO_PREFIX, '/api/mobile-runner/studio');
  assert.strictEqual(typeof handleMobileRunnerRoutes, 'function');
  assert.strictEqual(typeof handleMobileRunnerStudioUpgrade, 'function');
});

test('handleMobileRunnerRoutes rejects unauthenticated requests', async () => {
  const req = { method: 'GET', url: '/api/mobile-runner/status' };
  let statusCode = 0;
  let responseBody = '';
  const res = {
    writeHead(code) { statusCode = code; },
    end(body) { responseBody = body; }
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/mobile-runner/status',
    authenticated: false,
    sendJson: (r, st, data) => {
      statusCode = st;
      responseBody = JSON.stringify(data);
    }
  };

  const handled = await handleMobileRunnerRoutes(req, res, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 401);
  const parsed = JSON.parse(responseBody);
  assert.strictEqual(parsed.ok, false);
  assert.strictEqual(parsed.code, 'AUTH_REQUIRED');
});

test('handleMobileRunnerRoutes handles missing mobileRunner adapter', async () => {
  const req = { method: 'GET', url: '/api/mobile-runner/status' };
  let statusCode = 0;
  let responseBody = '';
  const ctx = {
    phase: 'auth',
    pathname: '/api/mobile-runner/status',
    authenticated: true,
    mobileRunner: null,
    sendJson: (r, st, data) => {
      statusCode = st;
      responseBody = JSON.stringify(data);
    }
  };

  const handled = await handleMobileRunnerRoutes(req, {}, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 503);
  const parsed = JSON.parse(responseBody);
  assert.strictEqual(parsed.ok, false);
  assert.strictEqual(parsed.code, 'MOBILE_RUNNER_UNAVAILABLE');
});

test('handleMobileRunnerRoutes handles status endpoint successfully', async () => {
  const req = { method: 'GET', url: '/api/mobile-runner/status?refresh=1' };
  let statusCode = 0;
  let responseData = null;
  const mockMobileRunner = {
    getStatus: async ({ refresh }) => ({
      ok: true,
      running: true,
      refresh
    })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/mobile-runner/status',
    authenticated: true,
    mobileRunner: mockMobileRunner,
    url: new URL('http://127.0.0.1/api/mobile-runner/status?refresh=1'),
    sendJson: (r, st, data) => {
      statusCode = st;
      responseData = data;
    }
  };

  const handled = await handleMobileRunnerRoutes(req, {}, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.deepStrictEqual(responseData, { ok: true, running: true, refresh: true });
});

test('handleMobileRunnerRoutes handles start studio endpoint with payload', async () => {
  const req = { method: 'POST', url: '/api/mobile-runner/start' };
  let statusCode = 0;
  let responseData = null;
  const mockMobileRunner = {
    startStudio: async ({ port, requestedDevices }) => ({
      ok: true,
      port: port || 48990,
      devices: requestedDevices || []
    })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/mobile-runner/start',
    authenticated: true,
    mobileRunner: mockMobileRunner,
    readJsonBody: async () => ({ port: 50000, requestedDevices: ['emulator-5554'] }),
    sendJson: (r, st, data) => {
      statusCode = st;
      responseData = data;
    }
  };

  const handled = await handleMobileRunnerRoutes(req, {}, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.deepStrictEqual(responseData, { ok: true, port: 50000, devices: ['emulator-5554'] });
});

test('handleMobileRunnerRoutes handles devices endpoint successfully', async () => {
  const req = { method: 'GET', url: '/api/mobile-runner/devices' };
  let statusCode = 0;
  let responseData = null;
  const mockMobileRunner = {
    listDevices: async () => ({ ok: true, devices: ['emulator-5554'] })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/mobile-runner/devices',
    authenticated: true,
    mobileRunner: mockMobileRunner,
    sendJson: (r, st, data) => {
      statusCode = st;
      responseData = data;
    }
  };

  const handled = await handleMobileRunnerRoutes(req, {}, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.deepStrictEqual(responseData, { ok: true, devices: ['emulator-5554'] });
});

test('handleMobileRunnerRoutes handles run scenario endpoint successfully', async () => {
  const req = { method: 'POST', url: '/api/mobile-runner/run' };
  let statusCode = 0;
  let responseData = null;
  const mockMobileRunner = {
    runScenario: async ({ scenarioPath }) => ({ ok: true, scenario: scenarioPath })
  };
  const ctx = {
    phase: 'auth',
    pathname: '/api/mobile-runner/run',
    authenticated: true,
    mobileRunner: mockMobileRunner,
    readJsonBody: async () => ({ scenarioPath: 'test.yaml' }),
    sendJson: (r, st, data) => {
      statusCode = st;
      responseData = data;
    }
  };

  const handled = await handleMobileRunnerRoutes(req, {}, ctx);
  assert.strictEqual(handled, true);
  assert.strictEqual(statusCode, 200);
  assert.deepStrictEqual(responseData, { ok: true, scenario: 'test.yaml' });
});
