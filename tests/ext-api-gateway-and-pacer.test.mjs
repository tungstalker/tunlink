import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_PROVIDER_LIMITS,
  ExternalApiAntiBanPacer,
  collectNodeExternalModelsAndEngines
} from '../src/routing/index.mjs';

test('ExternalApiAntiBanPacer enforces min spacing between calls', () => {
  const pacer = new ExternalApiAntiBanPacer();
  const now = 1_000_000;
  assert.equal(pacer.canDispatch('key-1', 'gemini', { now }).ok, true);
  pacer.recordDispatch('key-1', 'gemini', { now });
  const blocked = pacer.canDispatch('key-1', 'gemini', { now: now + 1000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'SPACING');
  assert.equal(blocked.waitMs, DEFAULT_PROVIDER_LIMITS.gemini.minSpacingMs - 1000);
  assert.equal(pacer.canDispatch('key-1', 'gemini', { now: now + 5000 }).ok, true);
});

test('ExternalApiAntiBanPacer enforces sliding-window RPM ceiling', () => {
  const pacer = new ExternalApiAntiBanPacer({
    limits: { default: { minSpacingMs: 0, maxPerMin: 3 } }
  });
  const base = 2_000_000;
  for (let i = 0; i < 3; i += 1) {
    assert.equal(pacer.canDispatch('key-1', 'default', { now: base + i * 1000 }).ok, true);
    pacer.recordDispatch('key-1', 'default', { now: base + i * 1000 });
  }
  const blocked = pacer.canDispatch('key-1', 'default', { now: base + 5000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'RPM_LIMIT');
  assert.equal(blocked.rpmUsed, 3);
  assert.equal(blocked.maxPerMin, 3);
  // After 60s window expires, dispatch is permitted again
  assert.equal(pacer.canDispatch('key-1', 'default', { now: base + 61_000 }).ok, true);
});

test('ExternalApiAntiBanPacer rotates 4 accounts via LRU without hammering one key', () => {
  const pacer = new ExternalApiAntiBanPacer();
  const accounts = [
    { id: 'key-1', provider: 'gemini', enabled: true },
    { id: 'key-2', provider: 'openrouter', enabled: true },
    { id: 'key-3', provider: 'freellmapi', enabled: true },
    { id: 'key-4', provider: 'nvidia', enabled: true }
  ];
  const base = 3_000_000;
  const picked = [];
  for (let i = 0; i < 4; i += 1) {
    const t = base + i * 100;
    const out = pacer.pickNextHealthyAccount(accounts, { now: t });
    assert.ok(out.account);
    picked.push(out.account.id);
    pacer.recordDispatch(out.account.id, out.account.provider, { now: t });
  }
  assert.equal(new Set(picked).size, 4);
  assert.deepEqual(picked, ['key-1', 'key-2', 'key-3', 'key-4']);
  // Calling immediately when all 4 are in spacing returns ALL_PACED_OR_COOLDOWN
  const paced = pacer.pickNextHealthyAccount(accounts, { now: base + 500 });
  assert.equal(paced.account, null);
  assert.equal(paced.reason, 'ALL_PACED_OR_COOLDOWN');
  assert.ok(paced.waitMs > 0);
});

test('ExternalApiAntiBanPacer applies exponential backoff on 429 and resets on success', () => {
  const pacer = new ExternalApiAntiBanPacer({ baseCooldownMs: 60_000, maxCooldownMs: 15 * 60_000 });
  const now = 4_000_000;
  const r1 = pacer.recordRateLimit('key-1', { now });
  const r2 = pacer.recordRateLimit('key-1', { now: now + 1000 });
  const r3 = pacer.recordRateLimit('key-1', { now: now + 2000 });
  const r4 = pacer.recordRateLimit('key-1', { retryAfterMs: 600_000, now: now + 3000 });
  assert.equal(r1.backoffMs, 60_000);
  assert.equal(r2.backoffMs, 120_000);
  assert.equal(r3.backoffMs, 240_000);
  assert.equal(r4.backoffMs, 600_000);

  pacer.recordSuccess('key-1');
  const tel = pacer.getTelemetry({ now: now + 4000 });
  const acc = tel.accounts.find((a) => a.keyId === 'key-1');
  assert.equal(acc.strikes, 0);
  assert.equal(acc.cooldownUntil, 0);
  assert.equal(tel.totalRateLimited, 4);
  assert.equal(tel.activeCooldowns, 0);
});

test('collectNodeExternalModelsAndEngines merges macOS Splash/oMLX models and unified VRAM', () => {
  const out = collectNodeExternalModelsAndEngines({
    nodeId: 'demo-mac-m6',
    platform: 'darwin',
    ramGb: 32,
    splashAvailable: true,
    splashModels: ['Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'],
    detected_engines: [{ type: 'omlx', running: true, active_models: ['demo-omlx-model'] }]
  });
  assert.equal(out.engines.splash, true);
  assert.equal(out.engines.omlx, true);
  assert.equal(out.engines.ollama, false);
  assert.equal(out.vramGb, 24);
  assert.ok(out.models.includes('Shiftedx/Qwen4-35B-A3B-MLX-4bit-Abliterated'));
  assert.ok(out.models.includes('demo-omlx-model'));
});

test('src/server.mjs wires ExternalApiAntiBanPacer, includeHubSiblings, macOS engines & review routes', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'server.mjs'), 'utf8');
  assert.ok(src.includes('ExternalApiAntiBanPacer'));
  assert.ok(src.includes('collectNodeExternalModelsAndEngines'));
  assert.ok(src.includes('getLinkedNodes({ includeHubSiblings: true })'));
  assert.ok(/\\\/api\\\/evolve\\\/review\\\/|\/api\/evolve\/review\//.test(src));
  assert.ok(src.includes('approveReviewAndMerge'));
  assert.ok(src.includes('discardReview'));
});
