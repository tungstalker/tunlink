/**
 * Night QA fixes — regression tests for the 2026-12-12 overnight round.
 *
 * Covers:
 *   1. Hub API-key rate windows survive a restart (they used to live in memory only).
 *   2. Unattended PoUW keystore passphrase is stable per machine, 0600, and never
 *      derived from anything that leaves the machine.
 *   3. The single-instance exit codes the launcher depends on stay stable.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HubKeyStore } from '../hub/auth-keys.mjs';
import { localKeystorePassphrase, POUW_LOCAL_SECRET_FILENAME } from '../ledger/index.mjs';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('hub rate limit survives a restart within the same minute', () => {
  const dir = tmpDir('tunlink-rate-');
  try {
    const file = path.join(dir, 'hub-keys.json');
    const store = new HubKeyStore({ dataDir: dir, fileName: 'hub-keys.json' });
    const created = store.createKey({ name: 'qa', rpmLimit: 2, dailyRequestLimit: 0 });
    const rec = store.state.keys[0];
    assert.ok(created.secret.startsWith('sk-hub-'), 'createKey returns the one-time secret');
    assert.ok(rec, 'key should be stored');

    const now = Date.now();
    assert.equal(store.checkRateLimit(rec, now).ok, true);
    assert.equal(store.checkRateLimit(rec, now + 10).ok, true);
    const blocked = store.checkRateLimit(rec, now + 20);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 429);
    store.flush();

    // Simulate a process restart: fresh store instance on the same file.
    const restarted = new HubKeyStore({ dataDir: dir, fileName: 'hub-keys.json' });
    const rec2 = restarted.state.keys[0];
    const stillBlocked = restarted.checkRateLimit(rec2, now + 30);
    assert.equal(stillBlocked.ok, false, 'restart must not reset the per-minute quota');
    assert.equal(stillBlocked.code, 'RATE_LIMITED');

    // After the 60s window, the quota frees up again.
    assert.equal(restarted.checkRateLimit(rec2, now + 61_000).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hub rate windows are pruned and capped when persisted', () => {
  const dir = tmpDir('tunlink-rate-prune-');
  try {
    const store = new HubKeyStore({ dataDir: dir, fileName: 'hub-keys.json' });
    const created = store.createKey({ name: 'prune', rpmLimit: 5000 });
    const rec = store.state.keys[0];
    const now = Date.now();
    store.rpmBuckets.set(rec.id, [now - 120_000, now - 90_000, now - 1_000, now - 30_000]);
    const exported = store.exportRateWindows(now);
    assert.deepEqual(exported[rec.id].sort((a, b) => a - b), [now - 30_000, now - 1_000]);
    assert.ok(created.secret.startsWith('sk-hub-'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unattended keystore passphrase is stable, private and per-directory', () => {
  const dirA = tmpDir('tunlink-pouw-a-');
  const dirB = tmpDir('tunlink-pouw-b-');
  try {
    const first = localKeystorePassphrase(dirA);
    const second = localKeystorePassphrase(dirA);
    assert.equal(first, second, 'passphrase must be stable across restarts');
    assert.ok(first.length >= 32, 'passphrase must have enough entropy');

    const secretFile = path.join(dirA, POUW_LOCAL_SECRET_FILENAME);
    const stat = fs.statSync(secretFile);
    assert.equal(stat.mode & 0o777, 0o600, 'secret file must be owner-only');

    const other = localKeystorePassphrase(dirB);
    assert.notEqual(first, other, 'each data dir derives its own passphrase');
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('single-instance exit codes stay distinct from update and port-conflict codes', async () => {
  const serverSrc = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const launcherSrc = fs.readFileSync(new URL('../src/launcher.mjs', import.meta.url), 'utf8');
  assert.match(serverSrc, /const PORT_CONFLICT_CODE = 76;/);
  assert.match(serverSrc, /const INSTANCE_ALREADY_SERVING_CODE = 77;/);
  assert.match(launcherSrc, /code === INSTANCE_ALREADY_SERVING_CODE/);
});
