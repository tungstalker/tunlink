import test from 'node:test';
import assert from 'node:assert/strict';

import { handleNodeAliasRoutes } from '../../src/routes/node-alias-routes.mjs';

function makeResponse() {
  const state = { statusCode: null, body: null };
  return {
    state,
    sendJson(res, status, body) {
      state.statusCode = status;
      state.body = body;
    }
  };
}

function makeContext(overrides = {}) {
  const response = makeResponse();
  const ctx = {
    phase: 'auth',
    pathname: '',
    sendJson: response.sendJson.bind(response),
    nodeAliasStore: {
      getAll: () => ({ alpha: 'Alpha' }),
      set: (nodeId, alias) => ({ ok: true, nodeId, alias })
    },
    readJsonBody: async () => ({}),
    buildLiveTopologySnapshot: async () => ({ nodes: ['n1'], edges: [] }),
    ...overrides
  };
  return { ctx, response };
}

test('handleNodeAliasRoutes returns false outside auth phase', async () => {
  const { ctx, response } = makeContext({ phase: 'boot' });
  const result = await handleNodeAliasRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(result, false);
  assert.equal(response.state.statusCode, null);
});

test('handleNodeAliasRoutes lists aliases on GET /api/nodes/aliases', async () => {
  const { ctx, response } = makeContext({ pathname: '/api/nodes/aliases' });
  const result = await handleNodeAliasRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(result, true);
  assert.equal(response.state.statusCode, 200);
  assert.deepEqual(response.state.body, { ok: true, aliases: { alpha: 'Alpha' } });
});

test('handleNodeAliasRoutes returns 503 when alias store is unavailable', async () => {
  const { ctx, response } = makeContext({
    pathname: '/api/nodes/node-1/alias',
    nodeAliasStore: null
  });
  const result = await handleNodeAliasRoutes({ method: 'PATCH' }, {}, ctx);
  assert.equal(result, true);
  assert.equal(response.state.statusCode, 503);
  assert.deepEqual(response.state.body, { ok: false, error: 'NodeAliasStore unavailable' });
});

test('handleNodeAliasRoutes sets alias from display_name and decodes node id', async () => {
  const calls = [];
  const { ctx, response } = makeContext({
    pathname: '/api/nodes/node%201/alias',
    nodeAliasStore: {
      getAll: () => ({ 'node 1': 'Friendly' }),
      set: (nodeId, alias) => {
        calls.push({ nodeId, alias });
        return { ok: true, nodeId, alias };
      }
    },
    readJsonBody: async () => ({ display_name: 'Friendly' })
  });
  const result = await handleNodeAliasRoutes({ method: 'PATCH' }, {}, ctx);
  assert.equal(result, true);
  assert.deepEqual(calls, [{ nodeId: 'node 1', alias: 'Friendly' }]);
  assert.equal(response.state.statusCode, 200);
  assert.deepEqual(response.state.body, {
    ok: true,
    nodeId: 'node 1',
    alias: 'Friendly',
    aliases: { 'node 1': 'Friendly' }
  });
});

test('handleNodeAliasRoutes falls back to alias and handles readJsonBody failure', async () => {
  const calls = [];
  const { ctx, response } = makeContext({
    pathname: '/api/nodes/node-2/alias',
    nodeAliasStore: {
      getAll: () => ({}),
      set: (nodeId, alias) => {
        calls.push({ nodeId, alias });
        return { ok: false, error: 'invalid alias' };
      }
    },
    readJsonBody: async () => {
      throw new Error('bad body');
    }
  });
  const result = await handleNodeAliasRoutes({ method: 'PATCH' }, {}, ctx);
  assert.equal(result, true);
  assert.deepEqual(calls, [{ nodeId: 'node-2', alias: '' }]);
  assert.equal(response.state.statusCode, 400);
  assert.deepEqual(response.state.body, { ok: false, error: 'invalid alias' });
});

test('handleNodeAliasRoutes returns live topology snapshot', async () => {
  const { ctx, response } = makeContext({ pathname: '/api/topology/live' });
  const result = await handleNodeAliasRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(result, true);
  assert.equal(response.state.statusCode, 200);
  assert.deepEqual(response.state.body, { ok: true, nodes: ['n1'], edges: [] });
});

test('handleNodeAliasRoutes supports /api/topology alias', async () => {
  const { ctx, response } = makeContext({ pathname: '/api/topology' });
  const result = await handleNodeAliasRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(result, true);
  assert.equal(response.state.statusCode, 200);
  assert.deepEqual(response.state.body, { ok: true, nodes: ['n1'], edges: [] });
});

test('handleNodeAliasRoutes returns 503 when topology builder is unavailable', async () => {
  const { ctx, response } = makeContext({
    pathname: '/api/topology/live',
    buildLiveTopologySnapshot: undefined
  });
  const result = await handleNodeAliasRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(result, true);
  assert.equal(response.state.statusCode, 503);
  assert.deepEqual(response.state.body, { ok: false, error: 'Live topology builder unavailable' });
});

test('handleNodeAliasRoutes returns false for unmatched routes', async () => {
  const { ctx, response } = makeContext({ pathname: '/api/unknown' });
  const result = await handleNodeAliasRoutes({ method: 'GET' }, {}, ctx);
  assert.equal(result, false);
  assert.equal(response.state.statusCode, null);
});

test('handleNodeAliasRoutes rejects empty or whitespace-only nodeId with 400', async () => {
  const { ctx, response } = makeContext({
    pathname: '/api/nodes/%20/alias',
    nodeAliasStore: {
      getAll: () => ({}),
      set: () => ({ ok: true })
    }
  });
  const result = await handleNodeAliasRoutes({ method: 'PATCH' }, {}, ctx);
  assert.equal(result, true);
  assert.equal(response.state.statusCode, 400);
  assert.deepEqual(response.state.body, { ok: false, error: 'Invalid nodeId' });
});
