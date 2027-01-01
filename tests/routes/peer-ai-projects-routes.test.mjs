import test from 'node:test';
import assert from 'node:assert/strict';
import { validateTarEntriesSafe, isForbiddenTransferTarget, handlePeerAiProjectsRoutes } from '../../src/routes/peer-ai-projects-routes.mjs';

test('validateTarEntriesSafe accepts safe paths and rejects dangerous entries', () => {
  const safe = validateTarEntriesSafe(['project/src/index.js', 'package.json']);
  assert.strictEqual(safe.ok, true);

  const absPath = validateTarEntriesSafe(['/etc/passwd']);
  assert.strictEqual(absPath.ok, false);
  assert.strictEqual(absPath.reason, 'absolute path');

  const traversal = validateTarEntriesSafe(['../secret.txt']);
  assert.strictEqual(traversal.ok, false);

  const controlChar = validateTarEntriesSafe(['file\0name.js']);
  assert.strictEqual(controlChar.ok, false);
});

test('isForbiddenTransferTarget blocks sensitive system roots and data dirs', () => {
  assert.strictEqual(isForbiddenTransferTarget('/etc'), true);
  assert.strictEqual(isForbiddenTransferTarget('/usr/bin'), true);
  assert.strictEqual(isForbiddenTransferTarget('/home/user/.ssh'), true);
  assert.strictEqual(isForbiddenTransferTarget('/safe/project/path', { dataDir: '/safe/project' }), true);
  assert.strictEqual(isForbiddenTransferTarget('/safe/other/path', { dataDir: '/safe/project' }), false);
});

test('handlePeerAiProjectsRoutes handles non-peer-ai routes or wrong phase gracefully', async () => {
  const req = { method: 'GET', url: new URL('http://localhost/other') };
  let sent = false;
  const res = {};
  const ctx = { phase: 'peer-control', pathname: '/api/other', sendJson: () => { sent = true; } };
  const handled = await handlePeerAiProjectsRoutes(req, res, ctx);
  assert.strictEqual(handled, false);
  assert.strictEqual(sent, false);
});
