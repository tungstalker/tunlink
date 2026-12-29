import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ENGINE_DEFAULT_PORTS,
  resolveEnginePort,
  sanitizeModelId,
  fingerprintEngineEndpoint,
  validateAndPinRemoteEndpoint,
  enforcePinnedHostForHeartbeat,
  formatApiKeyState,
  redactAuthHeaders,
  sanitizeEnginePublicView,
  createEngineOpQueue,
  createRemoteEngineRegistry
} from '../src/engines/index.mjs';
import { handleEngineControlRoutes } from '../src/routes/index.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-engines-test-'));
}

test('port source of truth defaults & TUNLINK_* env overrides', () => {
  assert.equal(ENGINE_DEFAULT_PORTS.splash, 8000);
  assert.equal(ENGINE_DEFAULT_PORTS.omlx, 8001);
  assert.equal(ENGINE_DEFAULT_PORTS.ollama, 11434);
  assert.equal(ENGINE_DEFAULT_PORTS.lmstudio, 1234);
  assert.equal(resolveEnginePort('splash', {}), 8000);
  assert.equal(resolveEnginePort('omlx', {}), 8001);
  assert.equal(resolveEnginePort('splash', { TUNLINK_SPLASH_PORT: '8088', SPLASH_PORT: '8099' }), 8088);
  assert.equal(resolveEnginePort('omlx', { TUNLINK_OMLX_PORT: '8011' }), 8011);
  assert.equal(resolveEnginePort('splash', { SPLASH_PORT: '8099' }), 8099);
});

test('sanitizeModelId strictly rejects leading hyphen and injection characters', () => {
  for (const bad of ['', ' ', '-flag', '--model=x', '../secret', 'a;id', 'a b', '$(id)']) {
    assert.equal(sanitizeModelId(bad), '', `should reject ${JSON.stringify(bad)}`);
  }
  assert.equal(sanitizeModelId('Qwen4-35B-A3B'), 'Qwen4-35B-A3B');
  assert.equal(sanitizeModelId('org/model:q4_k_m'), 'org/model:q4_k_m');
});

test('fingerprintEngineEndpoint detects port squatting instead of blind HTTP 200', () => {
  const ollamaOnSplash = fingerprintEngineEndpoint({
    expectedType: 'splash',
    ollamaTagsStatus: 200,
    ollamaTagsJson: { models: [{ name: 'qwen2.5:7b' }] }
  });
  assert.equal(ollamaOnSplash.matched, false);
  assert.equal(ollamaOnSplash.port_squatted_by, 'ollama');

  const omlxOnSplash = fingerprintEngineEndpoint({
    expectedType: 'splash',
    modelsStatus: 200,
    modelsHeaders: { server: 'oMLX/1.2' },
    modelsJson: { data: [{ id: 'mlx-model' }] }
  });
  assert.equal(omlxOnSplash.matched, false);
  assert.equal(omlxOnSplash.port_squatted_by, 'omlx');

  const okSplash = fingerprintEngineEndpoint({
    expectedType: 'splash',
    healthStatus: 200,
    healthJson: { status: 'ok' },
    modelsStatus: 200,
    modelsJson: { data: [{ id: 'Qwen4-35B-A3B', owned_by: 'splash' }] }
  });
  assert.equal(okSplash.matched, true);
  assert.equal(okSplash.port_squatted_by, null);

  const nonLlm200 = fingerprintEngineEndpoint({
    expectedType: 'splash',
    healthStatus: 200,
    healthJson: { hello: 'world' },
    modelsStatus: 200,
    modelsJson: { html: '<h1>hi</h1>' }
  });
  assert.equal(nonLlm200.detectedType, 'unknown');
  assert.equal(nonLlm200.matched, false);
});

test('Anti-SSRF validation & heartbeat host pinning', () => {
  for (const blocked of [
    'http://127.0.0.1:8000',
    'http://localhost:8000',
    'http://169.254.169.254/latest/meta-data',
    'http://metadata.google.internal:8000',
    'http://user:pass@100.64.10.20:8000',
    'file:///etc/passwd'
  ]) {
    const r = validateAndPinRemoteEndpoint({ baseUrl: blocked, engine: 'splash' });
    assert.equal(r.ok, false, `must block ${blocked}`);
    assert.equal(r.code, 'SSRF_BLOCKED');
  }

  const okTs = validateAndPinRemoteEndpoint({ host: '100.64.10.20', port: 8000, engine: 'splash' });
  assert.equal(okTs.ok, true);
  assert.equal(okTs.pinned_host, '100.64.10.20');
  assert.equal(okTs.base_url, 'http://100.64.10.20:8000/v1');

  assert.equal(enforcePinnedHostForHeartbeat('100.64.10.20', 'http://100.64.10.20:8000/v1').allowed, true);
  const mismatch = enforcePinnedHostForHeartbeat('100.64.10.20', 'http://100.64.99.99:8000/v1');
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.code, 'PINNED_HOST_MISMATCH');
});

test('api_key_state and single choke-point redaction never leak keys', () => {
  assert.equal(formatApiKeyState('secret'), 'SET');
  assert.equal(formatApiKeyState(''), 'UNSET');
  const pub = sanitizeEnginePublicView({ type: 'splash', apiKey: 'raw-key-123', api_key: 'raw-key-123' }, { hasKey: true });
  assert.equal(pub.api_key_state, 'SET');
  assert.equal('apiKey' in pub, false);
  assert.equal('api_key' in pub, false);

  const redactedStr = redactAuthHeaders('Authorization: Bearer super-secret-tok failed with raw-x999', ['raw-x999']);
  assert.ok(!redactedStr.includes('super-secret-tok'));
  assert.ok(!redactedStr.includes('raw-x999'));
  assert.ok(redactedStr.includes('[REDACTED]'));

  const redactedObj = redactAuthHeaders({ Authorization: 'Bearer abcdef1234', 'Content-Type': 'application/json' });
  assert.equal(redactedObj.Authorization, '[REDACTED]');
  assert.equal(redactedObj['Content-Type'], 'application/json');
});

test('createEngineOpQueue deduplicates Idempotency-Key and serializes per-node ops', async () => {
  const q = createEngineOpQueue();
  let runningNow = 0;
  let maxConcurrent = 0;
  let callCount = 0;

  const op1 = q.enqueue({
    nodeId: 'mac-a',
    opType: 'assign-model',
    idempotencyKey: 'idem-1',
    runFn: async () => {
      callCount += 1;
      runningNow += 1;
      maxConcurrent = Math.max(maxConcurrent, runningNow);
      await new Promise((r) => setTimeout(r, 30));
      runningNow -= 1;
      return { ok: true, model: 'm1' };
    }
  });
  const op1Dup = q.enqueue({
    nodeId: 'mac-a',
    opType: 'assign-model',
    idempotencyKey: 'idem-1',
    runFn: async () => {
      callCount += 1;
      return { ok: true, model: 'dup' };
    }
  });
  assert.equal(op1Dup.op_id, op1.op_id);
  assert.equal(op1Dup.deduplicated, true);

  const op2 = q.enqueue({
    nodeId: 'mac-a',
    opType: 'setup',
    idempotencyKey: 'idem-2',
    runFn: async () => {
      runningNow += 1;
      maxConcurrent = Math.max(maxConcurrent, runningNow);
      await new Promise((r) => setTimeout(r, 20));
      runningNow -= 1;
      return { ok: true, restarted: true };
    }
  });

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(callCount, 1);
  assert.equal(maxConcurrent, 1, 'max 1 concurrent op per nodeId');
  assert.equal(q.getOp(op1.op_id).status, 'succeeded');
  assert.equal(q.getOp(op2.op_id).status, 'succeeded');
});

test('createRemoteEngineRegistry register/probe/SQUATTED/STALE/toLinkedNodes & secret isolation', async () => {
  const dir = makeTmpDir();
  let mode = 'running';
  try {
    const reg = createRemoteEngineRegistry({
      dataDir: dir,
      fetchFn: async (url) => {
        if (mode === 'offline') throw new Error('ECONNREFUSED');
        if (mode === 'squatted') {
          if (url.endsWith('/api/tags')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ models: [{ name: 'qwen:7b' }] }) };
          return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
        }
        if (url.endsWith('/health')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ status: 'ok' }) };
        if (url.endsWith('/v1/models')) return { ok: true, status: 200, headers: new Map(), json: async () => ({ data: [{ id: 'Qwen4-35B-A3B', owned_by: 'splash' }] }) };
        return { ok: false, status: 404, headers: new Map(), json: async () => ({}) };
      }
    });

    const added = await reg.register({
      node_name: 'demo-mac-mini',
      engine: 'splash',
      host: '100.64.10.20',
      port: 8000,
      api_key: 'never-expose-this-key',
      max_concurrency: 4
    });
    assert.equal(added.ok, true);
    assert.equal(added.entry.status, 'RUNNING');
    assert.equal(added.entry.api_key_state, 'SET');
    assert.ok(!JSON.stringify(reg.listPublic()).includes('never-expose-this-key'));
    const pubJson = fs.readFileSync(path.join(dir, 'remote-engines.json'), 'utf8');
    assert.ok(!pubJson.includes('never-expose-this-key'));
    assert.equal(reg.getSecretKey(added.entry.node_id), 'never-expose-this-key');

    const linked = reg.toLinkedNodes();
    assert.equal(linked.length, 1);
    assert.equal(linked[0].agentless, true);
    assert.equal(linked[0].online, true);
    assert.equal(linked[0].detected_engines[0].max_concurrency, 4);

    mode = 'offline';
    const stale = await reg.probe(added.entry.node_id);
    assert.equal(stale.entry.status, 'STALE');

    mode = 'squatted';
    const sq = await reg.probe(added.entry.node_id);
    assert.equal(sq.entry.status, 'SQUATTED');
    assert.equal(sq.entry.port_squatted_by, 'ollama');

    const rem = reg.remove(added.entry.node_id);
    assert.equal(rem.ok, true);
    assert.equal(reg.listPublic().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('handleEngineControlRoutes returns 202 Accepted + poll URL for async setup/assign-model & rejects agentless setup', async () => {
  const queue = createEngineOpQueue();
  let resp = null;
  const ctxBase = {
    phase: 'auth',
    config: { nodeId: 'mac-1', nodeName: 'demo-mac-mini' },
    sendJson: (_r, code, body) => { resp = { code, body }; },
    readJsonBody: async () => ({ engine: 'splash', model_id: 'Qwen4-35B-A3B' }),
    isLocalRequest: () => true,
    engineOpQueue: queue,
    macEngineManager: {
      assignModel: async () => ({ ok: true, engine: 'splash', model_id: 'Qwen4-35B-A3B' })
    }
  };
  await handleEngineControlRoutes({ method: 'POST', headers: { 'idempotency-key': 'k1' } }, {}, { ...ctxBase, pathname: '/api/node/engines/assign-model' });
  assert.equal(resp.code, 202);
  assert.equal(resp.body.accepted, true);
  assert.ok(resp.body.op_id);

  await new Promise((r) => setTimeout(r, 25));
  await handleEngineControlRoutes({ method: 'GET' }, {}, { ...ctxBase, pathname: `/api/node/engines/ops/${resp.body.op_id}` });
  assert.equal(resp.code, 200);
  assert.equal(resp.body.op.status, 'succeeded');

  // Agentless node rejects setup with 400
  await handleEngineControlRoutes({ method: 'POST', headers: {} }, {}, {
    ...ctxBase,
    pathname: '/api/nodes/remote-mac/engines/setup',
    readJsonBody: async () => ({ engine: 'splash', action: 'restart' }),
    findLinkedTarget: () => ({ isSelf: false, agentless: true, node: { nodeId: 'remote-mac', agentless: true } })
  });
  assert.equal(resp.code, 400);
  assert.equal(resp.body.code, 'AGENTLESS_NODE_UNSUPPORTED');
});
