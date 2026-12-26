// Security tests for TunLink Owner Sovereignty Guard.
// Uses dummy credentials only; real owner credentials never appear in source or tests.
// Run: node --test tests/owner-sovereignty.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { OwnerSovereigntyGuard, normalizeOwnerName } from '../src/owner-sovereignty.mjs';
import { checkPathAllowed } from '../src/secret-guard.mjs';
import { PROTECTED_SELF_HEAL_RE } from '../src/self-evolve.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-owner-'));
}

function cleanupDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

test('owner: enroll, NFC/case normalization, session lifecycle, and no-plaintext vault', () => {
  const dir = makeTempDir();
  try {
    const guard = new OwnerSovereigntyGuard({ dataDir: dir });
    assert.equal(guard.isConfigured(), false);
    assert.equal(guard.requireOwnerSession('', { allowWhenUnconfigured: true }).ok, true);

    const enrolled = guard.enrollOwner({ ownerName: '  Alice  Example  ', masterPassphrase: 'test-pass-999' });
    assert.equal(enrolled.ok, true);
    assert.match(enrolled.ownerKeyFingerprint, /^[a-f0-9]{32}$/);

    // Second enroll rejected without force.
    assert.equal(guard.enrollOwner({ ownerName: 'Bob', masterPassphrase: 'other' }).code, 'ALREADY_CONFIGURED');

    // Normalized name matches NFD/case/whitespace variants.
    const verified = guard.verifyOwner({ ownerName: 'ALICE example', masterPassphrase: 'test-pass-999' });
    assert.equal(verified.ok, true);
    assert.ok(verified.token.length === 64);

    assert.equal(guard.validateSession(verified.token).ok, true);
    assert.equal(guard.requireOwnerSession('', { allowWhenUnconfigured: true }).ok, false);
    assert.equal(guard.requireOwnerSession(verified.token, { allowWhenUnconfigured: true }).ok, true);

    guard.lockSession(verified.token);
    assert.equal(guard.validateSession(verified.token).ok, false);

    // Status and vault file contain zero plaintext ownerName or passphrase.
    const statusJson = JSON.stringify(guard.getStatus());
    const vaultRaw = fs.readFileSync(path.join(dir, 'owner-sovereignty.vault.json'), 'utf8');
    assert.equal(statusJson.toLowerCase().includes('alice'), false);
    assert.equal(statusJson.includes('test-pass-999'), false);
    assert.equal(vaultRaw.toLowerCase().includes('alice'), false);
    assert.equal(vaultRaw.includes('test-pass-999'), false);
    assert.equal(vaultRaw.includes('PRIVATE KEY'), false);
    assert.equal(normalizeOwnerName('  Tr\u0061\u0300n  '), 'tràn');
  } finally {
    cleanupDir(dir);
  }
});

test('owner: wrong name or wrong passphrase returns generic OWNER_AUTH_FAILED & 3-strike lockout persists', () => {
  const dir = makeTempDir();
  let now = 1_770_000_000_000;
  try {
    const guard = new OwnerSovereigntyGuard({ dataDir: dir, clock: () => now });
    guard.enrollOwner({ ownerName: 'Alice Example', masterPassphrase: 'test-pass-999' });

    const badName = guard.verifyOwner({ ownerName: 'Bob Example', masterPassphrase: 'test-pass-999' });
    const badPass = guard.verifyOwner({ ownerName: 'Alice Example', masterPassphrase: 'wrong-pass' });
    assert.equal(badName.ok, false);
    assert.equal(badName.code, 'OWNER_AUTH_FAILED');
    assert.equal(badPass.ok, false);
    assert.equal(badPass.code, 'OWNER_AUTH_FAILED');

    // 3rd failure triggers persistent lockout (5m).
    const third = guard.verifyOwner({ ownerName: 'Alice Example', masterPassphrase: 'wrong-again' });
    assert.equal(third.ok, false);
    assert.equal(third.code, 'OWNER_LOCKED_OUT');

    // Survives a fresh OwnerSovereigntyGuard instance on same dataDir.
    const restarted = new OwnerSovereigntyGuard({ dataDir: dir, clock: () => now + 60_000 });
    const lockedAttempt = restarted.verifyOwner({ ownerName: 'Alice Example', masterPassphrase: 'test-pass-999' });
    assert.equal(lockedAttempt.ok, false);
    assert.equal(lockedAttempt.code, 'OWNER_LOCKED_OUT');

    // Unlocks after lockout window expires.
    now += 6 * 60 * 1000;
    const afterUnlock = restarted.verifyOwner({ ownerName: 'Alice Example', masterPassphrase: 'test-pass-999' });
    assert.equal(afterUnlock.ok, true);
  } finally {
    cleanupDir(dir);
  }
});

test('owner: Ed25519 manifest signing, credential rotation, secret-guard & self-evolve protection', () => {
  const dir = makeTempDir();
  try {
    const guard = new OwnerSovereigntyGuard({ dataDir: dir });
    guard.enrollOwner({ ownerName: 'Alice Example', masterPassphrase: 'test-pass-999' });

    const payload = { version: '5.25.147', commit: 'abc123' };
    const signed = guard.signUpdateManifest({
      ownerName: 'Alice Example',
      masterPassphrase: 'test-pass-999',
      payload
    });
    assert.equal(signed.ok, true);
    assert.equal(guard.verifyUpdateManifest(payload, signed.signature), true);
    assert.equal(guard.verifyUpdateManifest({ ...payload, commit: 'evil999' }, signed.signature), false);

    // Rotation invalidates old credentials and active sessions.
    const oldSession = guard.verifyOwner({ ownerName: 'Alice Example', masterPassphrase: 'test-pass-999' });
    assert.equal(oldSession.ok, true);
    const rotated = guard.rotateCredentials({
      currentName: 'Alice Example',
      currentPassphrase: 'test-pass-999',
      newName: 'Alice Updated',
      newPassphrase: 'new-strong-pass-9876'
    });
    assert.equal(rotated.ok, true);
    assert.equal(guard.validateSession(oldSession.token).ok, false);
    assert.equal(guard.verifyOwner({ ownerName: 'Alice Example', masterPassphrase: 'test-pass-999' }).code, 'OWNER_AUTH_FAILED');
    assert.equal(guard.verifyOwner({ ownerName: 'Alice Updated', masterPassphrase: 'new-strong-pass-9876' }).ok, true);

    // Secret guard blocks all owner vault files from git staging/push.
    assert.equal(checkPathAllowed('data/owner-sovereignty.vault.json').allowed, false);
    assert.equal(checkPathAllowed('data/owner-sovereignty.key').allowed, false);
    assert.equal(checkPathAllowed('data/owner-sovereignty.lock.json').allowed, false);

    // Self-evolve hard-protects owner guard, updater, and Antigravity bridge.
    assert.equal(PROTECTED_SELF_HEAL_RE.test('src/owner-sovereignty.mjs'), true);
    assert.equal(PROTECTED_SELF_HEAL_RE.test('src/updater.mjs'), true);
    assert.equal(PROTECTED_SELF_HEAL_RE.test('src/antigravity-bridge.mjs'), true);
  } finally {
    cleanupDir(dir);
  }
});
