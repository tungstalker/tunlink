import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  readPackageVersion,
  readGitHead,
  shortCommit,
  computeBootIdentity,
  createBootIdentityReader
} from '../src/boot-identity.mjs';

function makeRepo({ version = '1.0.0', head = 'ref: refs/heads/main', refs = {}, packed = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-boot-id-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 't', version }));
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), `${head}\n`);
  for (const [ref, sha] of Object.entries(refs)) {
    const file = path.join(dir, '.git', ref);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${sha}\n`);
  }
  if (packed) fs.writeFileSync(path.join(dir, '.git', 'packed-refs'), packed);
  return dir;
}

test('readGitHead resolves a loose branch ref', () => {
  const sha = 'a'.repeat(40);
  const dir = makeRepo({ refs: { 'refs/heads/main': sha } });
  const head = readGitHead(dir);
  assert.equal(head.commit, sha);
  assert.equal(head.ref, 'refs/heads/main');
  assert.equal(head.detached, false);
});

test('readGitHead resolves packed-refs and reports a detached checkout', () => {
  const packedSha = 'b'.repeat(40);
  const packed = makeRepo({ packed: `# pack-refs with: peeled fully-peeled\n${packedSha} refs/heads/main\n` });
  assert.equal(readGitHead(packed).commit, packedSha);

  const detachedSha = 'cd8fefa7ade45b0245ec4983ce5cb719b54f5e05';
  const detached = makeRepo({ head: detachedSha });
  const head = readGitHead(detached);
  assert.equal(head.commit, detachedSha);
  assert.equal(head.detached, true);
  assert.equal(head.ref, '');
});

test('readGitHead and readPackageVersion survive a missing repo', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-boot-empty-'));
  assert.deepEqual(readGitHead(empty), { commit: '', ref: '', detached: false });
  assert.equal(readPackageVersion(empty), '');
});

test('computeBootIdentity flags a rollback under the running process', () => {
  const result = computeBootIdentity({
    bootVersion: '5.23.2',
    bootCommit: '46cee0b1111111111111111111111111111111111',
    diskVersion: '5.22.0',
    diskCommit: 'cd8fefa7ade45b0245ec4983ce5cb719b54f5e05'
  });
  assert.equal(result.mismatch, true);
  assert.equal(result.versionChanged, true);
  assert.equal(result.commitChanged, true);
  assert.equal(result.diskCommit, shortCommit('cd8fefa7ade45b0245ec4983ce5cb719b54f5e05'));
  assert.match(result.reason, /5\.23\.2 → 5\.22\.0/);
  assert.match(result.hint, /Restart TunLink/);
});

test('computeBootIdentity stays quiet when disk matches boot', () => {
  const result = computeBootIdentity({
    bootVersion: '5.23.3',
    bootCommit: 'abcdef1234567',
    diskVersion: '5.23.3',
    diskCommit: 'abcdef1234567'
  });
  assert.equal(result.mismatch, false);
  assert.equal(result.reason, '');
  assert.equal(result.hint, '');
});

test('computeBootIdentity ignores unknown disk values instead of crying wolf', () => {
  const result = computeBootIdentity({ bootVersion: '5.23.3', bootCommit: 'abcdef1', diskVersion: '', diskCommit: '' });
  assert.equal(result.mismatch, false);
});

test('createBootIdentityReader notices a checkout that changed the files on disk', () => {
  const sha = 'd'.repeat(40);
  const dir = makeRepo({ version: '5.23.3', refs: { 'refs/heads/main': sha } });
  const read = createBootIdentityReader(dir, '5.23.3');

  assert.equal(read().mismatch, false);

  // Simulate a rollback under the running process
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '5.22.0' }));
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'e'.repeat(40));

  const cached = read();
  assert.equal(cached.mismatch, false, 'cached value is reused inside the TTL');

  const fresh = read({ fresh: true });
  assert.equal(fresh.mismatch, true);
  assert.equal(fresh.versionChanged, true);
  assert.equal(fresh.commitChanged, true);
  assert.equal(fresh.detached, true);
});

test('/api/health exposes the boot identity check', () => {
  const serverSource = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const healthSource = fs.readFileSync(new URL('../src/routes/health-routes.mjs', import.meta.url), 'utf8');
  assert.ok(healthSource.includes('bootIdentity'), 'health-routes.mjs payload must include bootIdentity');
  assert.ok(serverSource.includes('createBootIdentityReader(ROOT_DIR, APP_VERSION)'));
});
