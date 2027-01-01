import test from 'node:test';
import assert from 'node:assert/strict';

import { handleVmRoutes } from '../../src/routes/vm-routes.mjs';

function makeResponse() {
  return { statusCode: null, body: null };
}

function makeSendJson(res) {
  return (target, status, payload) => {
    target.statusCode = status;
    target.body = payload;
  };
}

test('handleVmRoutes returns false for non-peer-control phase', async () => {
  const res = makeResponse();
  const result = await handleVmRoutes({ method: 'GET' }, res, {
    phase: 'other',
    pathname: '/api/vm/catalog',
    url: new URL('http://localhost/api/vm/catalog')
  });
  assert.equal(result, false);
});

test('handleVmRoutes returns false for non-vm pathname', async () => {
  const res = makeResponse();
  const result = await handleVmRoutes({ method: 'GET' }, res, {
    phase: 'peer-control',
    pathname: '/api/other',
    url: new URL('http://localhost/api/other')
  });
  assert.equal(result, false);
});

test('handleVmRoutes returns false for unknown vm route', async () => {
  const res = makeResponse();
  const result = await handleVmRoutes({ method: 'GET' }, res, {
    phase: 'peer-control',
    pathname: '/api/vm/unknown',
    url: new URL('http://localhost/api/vm/unknown')
  });
  assert.equal(result, false);
});

test('handleVmRoutes GET catalog calls dependencies and returns catalog', async () => {
  const res = makeResponse();
  const locations = { nasHubLocation: { rootPath: '/hub' } };
  const catalog = { items: [{ id: 'image-1' }] };
  let catalogArgs = null;
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/vm/catalog',
    url: new URL('http://localhost/api/vm/catalog?engine=docker&arch=amd64'),
    auth: { isLocal: true },
    config: { nodeId: 'node-1' },
    sendJson: makeSendJson(res),
    getVmLocationsSafe: async () => locations,
    getCatalogWithNasStatus: (args) => {
      catalogArgs = args;
      return catalog;
    }
  };

  const result = await handleVmRoutes({ method: 'GET' }, res, ctx);

  assert.equal(result, true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, ...catalog, locations });
  assert.deepEqual(catalogArgs, { hubRoot: '/hub', engineId: 'docker', hostArch: 'amd64' });
});

test('handleVmRoutes GET locations returns locations', async () => {
  const res = makeResponse();
  const locations = { nasHubLocation: { rootPath: '/hub' }, runtimeStorageDir: '/tmp/vm' };
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/vm/locations',
    url: new URL('http://localhost/api/vm/locations'),
    auth: { isLocal: true },
    config: { nodeId: 'node-1' },
    sendJson: makeSendJson(res),
    getVmLocationsSafe: async () => locations
  };

  const result = await handleVmRoutes({ method: 'GET' }, res, ctx);

  assert.equal(result, true);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { ok: true, ...locations });
});

test('handleVmRoutes PUT locations denies peer without vm:admin', async () => {
  const res = makeResponse();
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/vm/locations',
    url: new URL('http://localhost/api/vm/locations'),
    auth: { isLocal: false, peerNodeId: 'peer-1' },
    config: { nodeId: 'node-1' },
    sendJson: makeSendJson(res),
    isPeerScopeAllowed: () => false,
    readJsonBody: async () => ({})
  };

  const result = await handleVmRoutes({ method: 'PUT' }, res, ctx);

  assert.equal(result, true);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, {
    ok: false,
    code: 'VM_ADMIN_REQUIRED',
    error: 'Cần quyền vm:admin để thay đổi vị trí lưu VM/NAS.'
  });
});

test('handleVmRoutes GET auth status returns local full access', async () => {
  const res = makeResponse();
  const ctx = {
    phase: 'peer-control',
    pathname: '/api/vm/auth/status',
    url: new URL('http://localhost/api/vm/auth/status'),
    auth: { isLocal: true },
    config: {
      nodeId: 'node-1',
      nodeName: 'Node One',
      controlPin: '1234',
      pairPassword: ''
    },
    sendJson: makeSendJson(res),
    VM_AUTH_SCOPES: ['vm:control', 'vm:admin']
  };

  const result = await handleVmRoutes({ method: 'GET' }, res, ctx);

  assert.equal(result, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.nodeId, 'node-1');
  assert.equal(res.body.allowed, true);
  assert.deepEqual(res.body.grantedScopes, ['control.all', 'vm:control', 'vm:admin']);
  assert.equal(res.body.hasPin, true);
  assert.equal(res.body.pendingRequest, null);
});
