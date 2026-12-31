import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRepoPath,
  isDomainModulePath,
  classifyFileTier,
  evaluateChangedFilesPolicy
} from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath handles empty, strings, and slashes', () => {
  assert.strictEqual(normalizeRepoPath(''), '');
  assert.strictEqual(normalizeRepoPath('src/routing/index.mjs'), 'src/routing/index.mjs');
  assert.strictEqual(normalizeRepoPath('./src/evolution/tier-policy.mjs'), 'src/evolution/tier-policy.mjs');
  assert.strictEqual(normalizeRepoPath('//src/auth.mjs'), 'src/auth.mjs');
  assert.strictEqual(normalizeRepoPath('foo\\bar.mjs'), 'foo/bar.mjs');
});

test('isDomainModulePath identifies domain modular paths correctly', () => {
  assert.strictEqual(isDomainModulePath('src/routing/local-first-policy.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/orchestrator/index.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/evolution/tier-policy.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/routes/api.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/server.mjs'), false);
  assert.strictEqual(isDomainModulePath('README.md'), false);
});

test('classifyFileTier categorizes Layer 1, Layer 2, and Layer 3 files', () => {
  const l1 = classifyFileTier('src/auth.mjs');
  assert.strictEqual(l1.tier, 1);
  assert.strictEqual(l1.category, 'frozen-kernel');

  const l1Sec = classifyFileTier('src/secret-guard.mjs');
  assert.strictEqual(l1Sec.tier, 1);
  assert.strictEqual(l1Sec.category, 'security-guard');

  const l1Protected = classifyFileTier('.env');
  assert.strictEqual(l1Protected.tier, 1);
  assert.strictEqual(l1Protected.category, 'protected-path');

  const l2Code = classifyFileTier('src/routing/local-first-policy.mjs');
  assert.strictEqual(l2Code.tier, 2);
  assert.strictEqual(l2Code.category, 'modular-domain-code');

  const l3Asset = classifyFileTier('public/index.html');
  assert.strictEqual(l3Asset.tier, 3);
  assert.strictEqual(l3Asset.category, 'hot-evolvable');

  const emptyRes = classifyFileTier('');
  assert.strictEqual(emptyRes.tier, 3);
  assert.strictEqual(emptyRes.category, 'empty');
});

test('evaluateChangedFilesPolicy handles local-ai vs owner actor rules and mixed tiers', () => {
  const resL3 = evaluateChangedFilesPolicy(['public/index.html'], { actor: 'local-ai' });
  assert.strictEqual(resL3.allowed, true);
  assert.strictEqual(resL3.tier, 3);
  assert.strictEqual(resL3.decision, 'AUTO_PROMOTE');

  const resL2 = evaluateChangedFilesPolicy(['src/routing/local-first-policy.mjs'], { actor: 'local-ai' });
  assert.strictEqual(resL2.allowed, true);
  assert.strictEqual(resL2.tier, 2);
  assert.strictEqual(resL2.decision, 'REQUIRE_APPROVAL');

  const resL1Local = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'local-ai' });
  assert.strictEqual(resL1Local.allowed, false);
  assert.strictEqual(resL1Local.tier, 1);
  assert.strictEqual(resL1Local.decision, 'BLOCK_LAYER1');

  const resL1Owner = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'owner' });
  assert.strictEqual(resL1Owner.allowed, true);
  assert.strictEqual(resL1Owner.tier, 1);
  assert.strictEqual(resL1Owner.decision, 'REQUIRE_APPROVAL');
});
