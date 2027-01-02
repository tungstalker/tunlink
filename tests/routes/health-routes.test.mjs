import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHealthRoutes } from '../../src/routes/health-routes.mjs';

test('handleHealthRoutes - handles public health check successfully', async () => {
  let sentStatus = 0;
  let sentBody = null;
  const req = { method: 'GET' };
  const res = {
    headersSent: false
  };
  const ctx = {
    phase: 'public',
    pathname: '/api/health',
    appVersion: '1.0.0',
    serverBootId: 'boot-123',
    serverStartedAt: Date.now(),
    readBootIdentity: () => ({ mismatch: false, reason: '', error: '' }),
    detectAdminPrivileged: async () => ({ admin_privileged: true, method: 'sudo' }),
    readDiskHealth: () => ({ level: 'ok', volumes: [], warnings: [], error: '' }),
    getOsUsername: () => 'testuser',
    getMachineHardwareId: () => 'mach-123',
    computePhysicalHostId: () => 'host-123',
    tunnel: { getActivePublicUrl: () => 'http://localhost:8080' },
    sendJson: (r, status, data) => {
      sentStatus = status;
      sentBody = data;
    }
  };

  const handled = await handleHealthRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentStatus, 200);
  assert.equal(sentBody.ok, true);
  assert.equal(sentBody.app, 'TunLink');
  assert.equal(sentBody.admin_privileged, true);
});

test('handleHealthRoutes - handles identity mismatch with 500 error', async () => {
  let sentStatus = 0;
  let sentBody = null;
  const req = { method: 'GET' };
  const res = {
    headersSent: false
  };
  const ctx = {
    phase: 'public',
    pathname: '/health',
    readBootIdentity: () => ({ mismatch: true, reason: 'Disk hash mismatch', error: '' }),
    sendJson: (r, status, data) => {
      sentStatus = status;
      sentBody = data;
    }
  };

  const handled = await handleHealthRoutes(req, res, ctx);
  assert.equal(handled, true);
  assert.equal(sentStatus, 500);
  assert.equal(sentBody.ok, false);
  assert.equal(sentBody.error.code, 'IDENTITY_MISMATCH');
});
