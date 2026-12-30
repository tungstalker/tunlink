import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { OwnerSovereigntyGuard } from '../src/owner-sovereignty.mjs';
import { handleProfileSettingsRoutes } from '../src/routes/profile-settings-routes.mjs';
import {
  handlePeerAiProjectsRoutes,
  validateTarEntriesSafe,
  isForbiddenTransferTarget
} from '../src/routes/peer-ai-projects-routes.mjs';

function makeMockRes() {
  return { statusCode: 0, body: null };
}

const sendJson = (res, status, data) => {
  res.statusCode = status;
  res.body = data;
};

test('PATCH /api/profiles/settings blocks owner_dev_mode (including nested body.settings & false) without Owner session', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-prof-sec-'));
  try {
    const owner = new OwnerSovereigntyGuard({ dataDir: tmp });
    owner.enrollOwner({ ownerName: 'TungStalker', masterPassphrase: 'Strong-Owner-Pass-42!' });
    const verified = owner.verifyOwner({ ownerName: 'TungStalker', masterPassphrase: 'Strong-Owner-Pass-42!' });
    assert.equal(verified.ok, true);

    let updatedCalls = 0;
    const store = {
      normalizeId: (id) => id || 'default',
      getSettings: () => ({ owner_dev_mode: false, workflow_mode: 'balanced' }),
      updateSettings: (id, patch) => { updatedCalls += 1; return { ok: true, profile_id: id, settings: patch }; }
    };

    const baseCtx = {
      phase: 'auth',
      pathname: '/api/profiles/settings',
      url: new URL('http://127.0.0.1:48788/api/profiles/settings'),
      sendJson,
      profileSettingsStore: store,
      ownerSovereignty: owner
    };

    // Direct owner_dev_mode=true without token -> 403
    const r1 = makeMockRes();
    await handleProfileSettingsRoutes({ method: 'PATCH', headers: {} }, r1, { ...baseCtx, readJsonBody: async () => ({ owner_dev_mode: true }) });
    assert.equal(r1.statusCode, 403);
    assert.equal(updatedCalls, 0);

    // Nested body.settings.owner_dev_mode=false without token -> 403
    const r2 = makeMockRes();
    await handleProfileSettingsRoutes({ method: 'POST', headers: {} }, r2, { ...baseCtx, readJsonBody: async () => ({ settings: { owner_dev_mode: false } }) });
    assert.equal(r2.statusCode, 403);
    assert.equal(updatedCalls, 0);

    // Valid Owner token -> 200
    const r3 = makeMockRes();
    await handleProfileSettingsRoutes(
      { method: 'PATCH', headers: { 'x-tunlink-owner-token': verified.token } },
      r3,
      { ...baseCtx, readJsonBody: async () => ({ settings: { owner_dev_mode: true } }) }
    );
    assert.equal(r3.statusCode, 200);
    assert.equal(updatedCalls, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validateTarEntriesSafe & isForbiddenTransferTarget block Zip-Slip and dangerous system/data paths', () => {
  assert.equal(validateTarEntriesSafe(['src/index.mjs', 'public/app.js', 'docs/README.md']).ok, true);
  assert.equal(validateTarEntriesSafe(['../escape.txt']).ok, false);
  assert.equal(validateTarEntriesSafe(['a/../../b.txt']).ok, false);
  assert.equal(validateTarEntriesSafe(['/etc/passwd']).ok, false);
  assert.equal(validateTarEntriesSafe(['C:\\Windows\\evil.exe']).ok, false);
  assert.equal(validateTarEntriesSafe(['bad\x00name.txt']).ok, false);
  assert.equal(validateTarEntriesSafe(['bad\nname.txt']).ok, false);

  const dataDir = '/tmp/tunlink-test-data';
  assert.equal(isForbiddenTransferTarget('/', { dataDir }), true);
  assert.equal(isForbiddenTransferTarget('/etc', { dataDir }), true);
  assert.equal(isForbiddenTransferTarget('/usr/local/bin', { dataDir }), true);
  assert.equal(isForbiddenTransferTarget('/home/demo/.ssh', { dataDir }), true);
  assert.equal(isForbiddenTransferTarget('/home/demo/.ssh/keys', { dataDir }), true);
  assert.equal(isForbiddenTransferTarget(dataDir, { dataDir }), true);
  assert.equal(isForbiddenTransferTarget(`${dataDir}/vault`, { dataDir }), true);
  assert.equal(isForbiddenTransferTarget('/home/demo/projects/my-app', { dataDir }), false);
});

test('POST /api/peer-ai/projects/transfer-unpack rejects forbidden target (403) and Zip-Slip tar.gz (400)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-xfer-sec-'));
  const dataDir = path.join(tmp, 'data');
  const archiveDir = path.join(tmp, 'archives');
  const payloadDir = path.join(tmp, 'payload');
  const dstDir = path.join(tmp, 'dst');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.mkdirSync(payloadDir, { recursive: true });
  fs.writeFileSync(path.join(payloadDir, 'evil.txt'), 'boom');
  const evilTar = path.join(tmp, 'evil.tar.gz');
  execFileSync('tar', ['-czf', evilTar, '-C', payloadDir, '--transform=s,^evil.txt,../evil.txt,', 'evil.txt']);
  const b64 = fs.readFileSync(evilTar).toString('base64');

  const ctxBase = {
    phase: 'peer-control',
    pathname: '/api/peer-ai/projects/transfer-unpack',
    url: new URL('http://127.0.0.1:48788/api/peer-ai/projects/transfer-unpack'),
    dataDir,
    config: { nodeId: 'node-host', projects: [] },
    saveConfig: () => {},
    sendJson,
    projectArchiveManager: { resolveHostArchiveDir: () => archiveDir }
  };

  try {
    // Forbidden target -> 403
    const r1 = makeMockRes();
    await handlePeerAiProjectsRoutes({ method: 'POST', headers: {} }, r1, {
      ...ctxBase,
      readJsonBody: async () => ({ targetPath: '/etc/tunlink-evil', format: 'tar.gz', base64: b64 })
    });
    assert.equal(r1.statusCode, 403);
    assert.equal(r1.body.code, 'FORBIDDEN_TRANSFER_TARGET');

    // Malicious tar entry -> 400 UNSAFE_ARCHIVE_ENTRIES without extracting
    const r2 = makeMockRes();
    await handlePeerAiProjectsRoutes({ method: 'POST', headers: {} }, r2, {
      ...ctxBase,
      readJsonBody: async () => ({ targetPath: dstDir, format: 'tar.gz', base64: b64 })
    });
    assert.equal(r2.statusCode, 400);
    assert.equal(r2.body.code, 'UNSAFE_ARCHIVE_ENTRIES');
    assert.equal(fs.existsSync(path.join(tmp, 'evil.txt')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
