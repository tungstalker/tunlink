import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ExternalApiAntiBanPacer,
  DEFAULT_PROVIDER_LIMITS,
  collectNodeExternalModelsAndEngines,
  filterSwarmMachinesForExternalApi
} from '../../src/routing/ext-api-pacer.mjs';

test('ExternalApiAntiBanPacer - basic dispatch and spacing', () => {
  let now = 1000000;
  const pacer = new ExternalApiAntiBanPacer({
    nowFn: () => now
  });

  const keyId = 'test-key-1';
  const gate1 = pacer.canDispatch(keyId, 'gemini');
  assert.equal(gate1.ok, true);
  assert.equal(gate1.reason, 'OK');

  pacer.recordDispatch(keyId, 'gemini', { now });

  // Immediate next dispatch should fail due to minSpacingMs (5000ms for gemini)
  const gate2 = pacer.canDispatch(keyId, 'gemini', { now: now + 2000 });
  assert.equal(gate2.ok, false);
  assert.equal(gate2.reason, 'SPACING');
  assert.equal(gate2.waitMs, 3000);

  // After spacing elapses, should be ok
  const gate3 = pacer.canDispatch(keyId, 'gemini', { now: now + 5000 });
  assert.equal(gate3.ok, true);
});

test('ExternalApiAntiBanPacer - RPM sliding window limit', () => {
  let now = 2000000;
  const limits = {
    default: { minSpacingMs: 100, maxPerMin: 2 }
  };
  const pacer = new ExternalApiAntiBanPacer({
    limits,
    nowFn: () => now
  });

  const keyId = 'test-key-rpm';

  assert.equal(pacer.canDispatch(keyId, 'default', { now }).ok, true);
  pacer.recordDispatch(keyId, 'default', { now });

  now += 200;
  assert.equal(pacer.canDispatch(keyId, 'default', { now }).ok, true);
  pacer.recordDispatch(keyId, 'default', { now });

  // 3rd request in the same minute exceeds maxPerMin: 2
  now += 200;
  const gate = pacer.canDispatch(keyId, 'default', { now });
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'RPM_LIMIT');
  assert.ok(gate.waitMs > 0);
});

test('ExternalApiAntiBanPacer - cooldown and error handling', () => {
  let now = 3000000;
  const pacer = new ExternalApiAntiBanPacer({
    baseCooldownMs: 1000,
    maxCooldownMs: 10000,
    nowFn: () => now
  });

  const keyId = 'test-key-cooldown';
  assert.equal(pacer.canDispatch(keyId, 'default', { now }).ok, true);

  // Record 429 rate limit
  const res = pacer.recordRateLimit(keyId, { retryAfterMs: 5000, now });
  assert.equal(res.strikes, 1);
  assert.equal(res.cooldownUntil, now + 5000);

  const gate = pacer.canDispatch(keyId, 'default', { now: now + 1000 });
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'COOLDOWN');
  assert.equal(gate.waitMs, 4000);

  // After cooldown expires
  const gateAfter = pacer.canDispatch(keyId, 'default', { now: now + 5001 });
  assert.equal(gateAfter.ok, true);

  // Test recordError with 500
  pacer.recordError(keyId, { status: 500, now: now + 5001 });
  const tel = pacer.getTelemetry({ now: now + 5001 });
  assert.equal(tel.activeCooldowns, 1);

  // Test recordSuccess clears strikes/cooldown
  pacer.recordSuccess(keyId);
  const gateSuccess = pacer.canDispatch(keyId, 'default', { now: now + 5002 });
  assert.equal(gateSuccess.ok, true);
});

test('ExternalApiAntiBanPacer - pickNextHealthyAccount', () => {
  let now = 4000000;
  const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now });

  const accounts = [
    { id: 'acc-1', provider: 'gemini', enabled: true },
    { id: 'acc-2', provider: 'openrouter', enabled: true },
    { id: 'acc-3', provider: 'gemini', inCooldown: true }
  ];

  const picked = pacer.pickNextHealthyAccount(accounts, { now });
  assert.equal(picked.account.id, 'acc-1');

  // Empty or invalid accounts
  const emptyPick = pacer.pickNextHealthyAccount([], { now });
  assert.equal(emptyPick.account, null);
  assert.equal(emptyPick.reason, 'NO_ACCOUNTS');
});

test('collectNodeExternalModelsAndEngines and filterSwarmMachinesForExternalApi', () => {
  const node = {
    ollama: { available: true, models: ['llama3', 'mistral'] },
    detected_engines: [
      { type: 'magnitude', running: true, active_models: ['mag-model'] }
    ],
    gpu: { vramGb: 16 }
  };

  const collected = collectNodeExternalModelsAndEngines(node);
  assert.deepEqual(collected.engines.ollama, true);
  assert.deepEqual(collected.engines.magnitude, true);
  assert.equal(collected.vramGb, 16);
  assert.ok(collected.models.includes('llama3'));
  assert.ok(collected.models.includes('mag-model'));

  const nodes = [
    { nodeId: 'node-self', isSelf: true },
    { nodeId: 'node-swarm', swarmId: 'swarm-1' },
    { nodeId: 'node-hub', viaHub: true, swarmId: 'swarm-1' },
    { nodeId: 'node-other', swarmId: 'swarm-2' }
  ];

  const filtered = filterSwarmMachinesForExternalApi(nodes, {}, 'swarm-1', (cfg, id, swarm) => id === 'node-swarm' && swarm === 'swarm-1');
  assert.equal(filtered.length, 3);
  assert.ok(filtered.some((n) => n.nodeId === 'node-self'));
  assert.ok(filtered.some((n) => n.nodeId === 'node-swarm'));
  assert.ok(filtered.some((n) => n.nodeId === 'node-hub'));
});

test('ExternalApiAntiBanPacer - exponential backoff and reset', () => {
  let now = 5000000;
  const pacer = new ExternalApiAntiBanPacer({
    baseCooldownMs: 1000,
    maxCooldownMs: 10000,
    nowFn: () => now
  });
  const keyId = 'test-key-backoff';
  const first = pacer.recordRateLimit(keyId, { now });
  assert.equal(first.strikes, 1);
  assert.equal(first.backoffMs, 1000);
  assert.equal(first.cooldownUntil, now + 1000);

  const second = pacer.recordRateLimit(keyId, { now: now + 100 });
  assert.equal(second.strikes, 2);
  assert.equal(second.backoffMs, 2000);
  assert.equal(second.cooldownUntil, now + 100 + 2000);

  const third = pacer.recordRateLimit(keyId, { now: now + 200 });
  assert.equal(third.strikes, 3);
  assert.equal(third.backoffMs, 4000);

  pacer.recordSuccess(keyId);
  const resetGate = pacer.canDispatch(keyId, 'default', { now: now + 300 });
  assert.equal(resetGate.ok, true);
  assert.equal(resetGate.reason, 'OK');
});

test('ExternalApiAntiBanPacer - high concurrency account rotation', () => {
  let now = 6000000;
  const pacer = new ExternalApiAntiBanPacer({
    limits: { default: { minSpacingMs: 0, maxPerMin: 1000 } },
    nowFn: () => now
  });
  const accounts = Array.from({ length: 100 }, (_, i) => ({ id: `acc-${i}`, provider: 'default', enabled: true }));
  for (let i = 0; i < 50; i++) {
    pacer.recordDispatch(accounts[i].id, 'default', { now });
  }
  const picked = pacer.pickNextHealthyAccount(accounts, { now });
  assert.equal(picked.account.id, 'acc-50');
  assert.equal(picked.reason, 'OK');
});

test('ExternalApiAntiBanPacer - all accounts rate limited returns best wait', () => {
  let now = 7000000;
  const pacer = new ExternalApiAntiBanPacer({
    limits: { default: { minSpacingMs: 0, maxPerMin: 1 } },
    nowFn: () => now
  });
  const accounts = [
    { id: 'rl-1', provider: 'default', enabled: true },
    { id: 'rl-2', provider: 'default', enabled: true },
    { id: 'rl-3', provider: 'default', enabled: true }
  ];
  for (const acc of accounts) pacer.recordDispatch(acc.id, 'default', { now });
  const picked = pacer.pickNextHealthyAccount(accounts, { now });
  assert.equal(picked.account, null);
  assert.equal(picked.reason, 'ALL_PACED_OR_COOLDOWN');
  assert.equal(picked.waitMs, 60000);
});

test('ExternalApiAntiBanPacer - fetchWithRetry success and transient backoff', async () => {
  let now = 8000000;
  const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now });
  const keyId = 'retry-key-1';

  let callCount = 0;
  const mockFetch = async () => {
    callCount++;
    if (callCount < 2) {
      return { status: 503, ok: false };
    }
    return { status: 200, ok: true, json: async () => ({ success: true }) };
  };

  const res = await pacer.fetchWithRetry(keyId, 'https://example.com/api', {}, { maxRetries: 3, fetchFn: mockFetch });
  assert.equal(res.status, 200);
  assert.equal(callCount, 2);
});

test('ExternalApiAntiBanPacer - fetchWithRetry rate limit open circuit', async () => {
  let now = 9000000;
  const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now });
  const keyId = 'retry-key-2';

  pacer.recordRateLimit(keyId, { retryAfterMs: 10000, now });

  await assert.rejects(async () => {
    await pacer.fetchWithRetry(keyId, 'https://example.com/api', {}, { fetchFn: async () => ({ status: 200 }) });
  }, (err) => {
    assert.equal(err.code, 'COOLDOWN');
    assert.ok(err.waitMs > 0);
    return true;
  });
});

test('ExternalApiAntiBanPacer - fetchWithRetry retries network failures then throws', async () => {
  let now = 10000000;
  const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now });
  const keyId = 'retry-key-network';

  let callCount = 0;
  const mockFetch = async () => {
    callCount++;
    throw new Error('network down');
  };

  await assert.rejects(
    async () => {
      await pacer.fetchWithRetry(keyId, 'https://example.com/api', {}, { maxRetries: 2, fetchFn: mockFetch });
    },
    (err) => {
      assert.equal(err.message, 'network down');
      return true;
    }
  );
  assert.equal(callCount, 3);
});

test('ExternalApiAntiBanPacer - fetchWithRetry with maxRetries 0 does not retry network failure', async () => {
  let now = 11000000;
  const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now });
  const keyId = 'retry-key-zero';

  let callCount = 0;
  const mockFetch = async () => {
    callCount++;
    throw new Error('boom');
  };

  await assert.rejects(
    async () => {
      await pacer.fetchWithRetry(keyId, 'https://example.com/api', {}, { maxRetries: 0, fetchFn: mockFetch });
    },
    (err) => {
      assert.equal(err.message, 'boom');
      return true;
    }
  );
  assert.equal(callCount, 1);
});

test('ExternalApiAntiBanPacer - fetchWithRetry returns final 5xx response after retries', async () => {
  let now = 12000000;
  const pacer = new ExternalApiAntiBanPacer({ nowFn: () => now });
  const keyId = 'retry-key-5xx';

  let callCount = 0;
  const mockFetch = async () => {
    callCount++;
    return { status: 502, ok: false };
  };

  const res = await pacer.fetchWithRetry(keyId, 'https://example.com/api', {}, { maxRetries: 1, fetchFn: mockFetch });
  assert.equal(res.status, 502);
  assert.equal(callCount, 2);
});
