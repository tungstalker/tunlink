import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRepoPath,
  isDomainModulePath,
  classifyFileTier,
  classifyEvolutionTier,
  evaluateChangedFilesPolicy
} from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath handles basic paths, slashes, and edge cases', () => {
  assert.equal(normalizeRepoPath('./src/auth.mjs'), 'src/auth.mjs');
  assert.equal(normalizeRepoPath('src\\routing\\index.mjs'), 'src/routing/index.mjs');
  assert.equal(normalizeRepoPath('///src/config.mjs'), 'src/config.mjs');
  assert.equal(normalizeRepoPath(''), '');
  assert.equal(normalizeRepoPath(null), '');
});

test('isDomainModulePath identifies modular domain mjs files correctly', () => {
  assert.equal(isDomainModulePath('src/routing/index.mjs'), true);
  assert.equal(isDomainModulePath('src/evolution/tier-policy.mjs'), true);
  assert.equal(isDomainModulePath('src/auth.mjs'), false);
  assert.equal(isDomainModulePath('README.md'), false);
  assert.equal(isDomainModulePath(''), false);
});

test('classifyFileTier distinguishes tiers correctly', () => {
  const l1 = classifyFileTier('src/auth.mjs');
  assert.equal(l1.tier, 1);
  assert.equal(l1.category, 'frozen-kernel');

  const sec = classifyFileTier('src/secret-guard.mjs');
  assert.equal(sec.tier, 1);
  assert.equal(sec.category, 'security-guard');

  const prot = classifyFileTier('data/vault.json');
  assert.equal(prot.tier, 1);
  assert.equal(prot.category, 'protected-path');

  const l2 = classifyFileTier('src/routing/index.mjs');
  assert.equal(l2.tier, 2);
  assert.equal(l2.category, 'modular-domain-code');

  const l3 = classifyFileTier('docs/guide.md');
  assert.equal(l3.tier, 3);
  assert.equal(l3.category, 'hot-evolvable');

  const emptyRes = classifyFileTier('');
  assert.equal(emptyRes.tier, 3);
  assert.equal(emptyRes.category, 'empty');
});

test('classifyEvolutionTier is an alias for classifyFileTier', () => {
  assert.equal(classifyEvolutionTier, classifyFileTier);
});

test('evaluateChangedFilesPolicy handles various actor policies and changed files', () => {
  const localAiBlock = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'local-ai' });
  assert.equal(localAiBlock.allowed, false);
  assert.equal(localAiBlock.decision, 'BLOCK_LAYER1');
  assert.equal(localAiBlock.tier, 1);

  const humanRequire = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'human-owner' });
  assert.equal(humanRequire.allowed, true);
  assert.equal(humanRequire.decision, 'REQUIRE_APPROVAL');

  const l2Policy = evaluateChangedFilesPolicy(['src/routing/index.mjs'], { actor: 'local-ai' });
  assert.equal(l2Policy.allowed, true);
  assert.equal(l2Policy.decision, 'REQUIRE_APPROVAL');
  assert.deepEqual(l2Policy.layer2Files, ['src/routing/index.mjs']);

  const l3Policy = evaluateChangedFilesPolicy(['README.md'], { actor: 'local-ai' });
  assert.equal(l3Policy.allowed, true);
  assert.equal(l3Policy.decision, 'AUTO_PROMOTE');
  assert.equal(l3Policy.tier, 3);
});

test('evaluateChangedFilesPolicy edge cases with non-array inputs and empty lists', () => {
  const emptyInput = evaluateChangedFilesPolicy(null, { actor: 'local-ai' });
  assert.equal(emptyInput.allowed, true);
  assert.equal(emptyInput.decision, 'AUTO_PROMOTE');
  assert.equal(emptyInput.tier, 3);

  const nonArrayInput = evaluateChangedFilesPolicy('some/path.md', { actor: 'local-ai' });
  assert.equal(nonArrayInput.allowed, true);
  assert.equal(nonArrayInput.decision, 'AUTO_PROMOTE');
  assert.equal(nonArrayInput.tier, 3);
});
