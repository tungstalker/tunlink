import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRepoPath,
  isDomainModulePath,
  classifyFileTier,
  classifyEvolutionTier,
  evaluateChangedFilesPolicy
} from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath handles edge cases and malformed inputs', () => {
  assert.strictEqual(normalizeRepoPath('src/evolution/tier-policy.mjs'), 'src/evolution/tier-policy.mjs');
  assert.strictEqual(normalizeRepoPath('./src/evolution/tier-policy.mjs'), 'src/evolution/tier-policy.mjs');
  assert.strictEqual(normalizeRepoPath('src\\evolution\\tier-policy.mjs'), 'src/evolution/tier-policy.mjs');
  assert.strictEqual(normalizeRepoPath(null), '');
  assert.strictEqual(normalizeRepoPath(undefined), '');
  assert.strictEqual(normalizeRepoPath(123), '123');
});

test('isDomainModulePath correctly identifies domain modules', () => {
  assert.strictEqual(isDomainModulePath('src/evolution/tier-policy.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/routing/index.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/config.mjs'), false);
  assert.strictEqual(isDomainModulePath('src/secret-guard.mjs'), false);
  assert.strictEqual(isDomainModulePath(''), false);
});

test('classifyFileTier distinguishes tiers correctly', () => {
  const frozen = classifyFileTier('src/auth.mjs');
  assert.strictEqual(frozen.tier, 1);
  assert.strictEqual(frozen.category, 'frozen-kernel');

  const security = classifyFileTier('src/secret-guard.mjs');
  assert.strictEqual(security.tier, 1);
  assert.strictEqual(security.category, 'security-guard');

  const protectedPath = classifyFileTier('.env');
  assert.strictEqual(protectedPath.tier, 1);
  assert.strictEqual(protectedPath.category, 'protected-path');

  const domainCode = classifyFileTier('src/evolution/tier-policy.mjs');
  assert.strictEqual(domainCode.tier, 2);
  assert.strictEqual(domainCode.category, 'modular-domain-code');

  const hotAsset = classifyFileTier('public/app.js');
  assert.strictEqual(hotAsset.tier, 3);
  assert.strictEqual(hotAsset.category, 'hot-evolvable');
});

test('evaluateChangedFilesPolicy enforces policies based on actor and tiers', () => {
  const localAiFrozen = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'local-ai' });
  assert.strictEqual(localAiFrozen.allowed, false);
  assert.strictEqual(localAiFrozen.decision, 'BLOCK_LAYER1');

  const humanFrozen = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'owner' });
  assert.strictEqual(humanFrozen.allowed, true);
  assert.strictEqual(humanFrozen.decision, 'REQUIRE_APPROVAL');

  const domainPolicy = evaluateChangedFilesPolicy(['src/evolution/tier-policy.mjs'], { actor: 'local-ai' });
  assert.strictEqual(domainPolicy.allowed, true);
  assert.strictEqual(domainPolicy.tier, 2);
  assert.strictEqual(domainPolicy.decision, 'REQUIRE_APPROVAL');

  const hotPolicy = evaluateChangedFilesPolicy(['public/app.js'], { actor: 'local-ai' });
  assert.strictEqual(hotPolicy.allowed, true);
  assert.strictEqual(hotPolicy.tier, 3);
  assert.strictEqual(hotPolicy.decision, 'AUTO_PROMOTE');
});

test('evaluateChangedFilesPolicy handles empty input and actor variations robustly', () => {
  const resEmpty = evaluateChangedFilesPolicy([], { actor: 'local-ai' });
  assert.strictEqual(resEmpty.allowed, true);
  assert.strictEqual(resEmpty.tier, 3);
  assert.strictEqual(resEmpty.decision, 'AUTO_PROMOTE');

  const resNonArray = evaluateChangedFilesPolicy(null, { actor: 'local-ai' });
  assert.strictEqual(resNonArray.allowed, true);
  assert.strictEqual(resNonArray.tier, 3);
});

test('tier-policy robust handling of non-string inputs', () => {
  const res1 = classifyFileTier({});
  assert.equal(res1.tier, 3);
  assert.equal(res1.category, 'empty');
  const res2 = classifyFileTier([]);
  assert.equal(res2.tier, 3);
  assert.equal(res2.category, 'empty');
});

test('tier-policy defensive checks for edge cases', () => {
  assert.strictEqual(normalizeRepoPath({}), '');
  assert.strictEqual(normalizeRepoPath(['path']), '');
  assert.strictEqual(isDomainModulePath(null), false);
  assert.strictEqual(isDomainModulePath(123), false);
  const result = classifyFileTier(null);
  assert.strictEqual(result.tier, 3);
  assert.strictEqual(result.category, 'empty');
});

test('evaluateChangedFilesPolicy handles empty input and actor variations robustly', () => {
  const res1 = evaluateChangedFilesPolicy(null, { actor: 'local-ai' });
  assert.strictEqual(res1.allowed, true);
  assert.strictEqual(res1.tier, 3);
  assert.strictEqual(res1.decision, 'AUTO_PROMOTE');

  const res2 = evaluateChangedFilesPolicy([], { actor: 'human-owner' });
  assert.strictEqual(res2.allowed, true);
  assert.strictEqual(res2.tier, 3);

  const res3 = evaluateChangedFilesPolicy('src/auth.mjs', { actor: 'local-ai' });
  assert.strictEqual(res3.allowed, false);
  assert.strictEqual(res3.tier, 1);
  assert.strictEqual(res3.decision, 'BLOCK_LAYER1');
});
