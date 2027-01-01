import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHealthRoutes } from '../../src/routes/health-routes.mjs';

test('health-routes handles /api/health successfully', async () => {
  let statusCode = 0;
  let sentBody = null;
  let sentHeaders = null;

  const req = { method: 'GET' };
  const res = {
    headersSent: false,
    writeHead(code, headers) {
      statusCode = code;
      sentHeaders = headers;
    },
    end(body) {
      sentBody = body;
    }
  };

  const ctx = {
    phase: 'public',
    pathname: '/api/health',
    appVersion: '1.0.0',
    serverBootId: 'boot-123',
    serverStartedAt: 123456789,
    getOsUsername: () => 'testuser',
    detectAdminPrivileged: async () => ({ admin_privileged: true, method: 'sudo' }),
    getMachineHardwareId: () => 'mach-1',
    computePhysicalHostId: () => 'host-1',
    tunnel: { getActivePublicUrl: () => 'http://localhost' },
    readBootIdentity: () => ({ mismatch: false, reason: '', digest: 'abc' }),
    readDiskHealth: () => ({ level: 'healthy', volumes: [], warnings: [] }),
    sendJson: (resObj, code, data, headers) => {
      statusCode = code;
      sentBody = JSON.stringify(data);
      sentHeaders = headers;
    }
  };

  const handled = await handleHealthRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 200);
  const parsed = JSON.parse(sentBody);
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.bootIdentity.digest, 'abc');
});

test('health-routes catches boot identity mismatch and returns IDENTITY_MISMATCH', async () => {
  let statusCode = 0;
  let sentBody = null;

  const req = { method: 'GET' };
  const res = {};
  const ctx = {
    phase: 'public',
    pathname: '/api/health',
    readBootIdentity: () => ({ mismatch: true, reason: 'Identity signature invalid' }),
    sendJson: (resObj, code, data) => {
      statusCode = code;
      sentBody = JSON.stringify(data);
    }
  };

  const handled = await handleHealthRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(statusCode, 500);
  const parsed = JSON.parse(sentBody);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'IDENTITY_MISMATCH');
});
