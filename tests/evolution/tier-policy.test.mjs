import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRepoPath,
  isDomainModulePath,
  classifyFileTier,
  classifyEvolutionTier,
  evaluateChangedFilesPolicy
} from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath handles empty, strings, slashes, and backslashes', () => {
  assert.equal(normalizeRepoPath(''), '');
  assert.equal(normalizeRepoPath(null), '');
  assert.equal(normalizeRepoPath('   src\\routing\\index.mjs   '), 'src/routing/index.mjs');
  assert.equal(normalizeRepoPath('./src/config.mjs'), 'src/config.mjs');
  assert.equal(normalizeRepoPath('////src/evolution/index.mjs'), 'src/evolution/index.mjs');
});

test('isDomainModulePath identifies modular domain mjs files correctly', () => {
  assert.equal(isDomainModulePath('src/routing/index.mjs'), true);
  assert.equal(isDomainModulePath('src/orchestrator/chat.mjs'), true);
  assert.equal(isDomainModulePath('src/evolution/tier-policy.mjs'), true);
  assert.equal(isDomainModulePath('src/auth.mjs'), false);
  assert.equal(isDomainModulePath('src/routing/other.js'), false);
  assert.equal(isDomainModulePath(''), false);
});

test('classifyFileTier classifies Layer 1, Layer 2, and Layer 3 files correctly', () => {
  const l1 = classifyFileTier('src/auth.mjs');
  assert.equal(l1.tier, 1);
  assert.equal(l1.category, 'frozen-kernel');

  const sec = classifyFileTier('src/secret-guard.mjs');
  assert.equal(sec.tier, 1);
  assert.equal(sec.category, 'security-guard');

  const prot = classifyFileTier('.git/config');
  assert.equal(prot.tier, 1);
  assert.equal(prot.category, 'protected-path');

  const l2 = classifyFileTier('src/evolution/tier-policy.mjs');
  assert.equal(l2.tier, 2);
  assert.equal(l2.category, 'modular-domain-code');

  const pkg = classifyFileTier('package.json');
  assert.equal(pkg.tier, 2);

  const l3 = classifyFileTier('public/app.js');
  assert.equal(l3.tier, 3);
  assert.equal(l3.category, 'hot-evolvable');

  const emptyRes = classifyFileTier('');
  assert.equal(emptyRes.tier, 3);
  assert.equal(emptyRes.category, 'empty');
});

test('classifyEvolutionTier alias matches classifyFileTier', () => {
  assert.equal(classifyEvolutionTier, classifyFileTier);
});

test('evaluateChangedFilesPolicy blocks Layer 1 for local-ai and requires approval for owner', () => {
  const resLocal = evaluateChangedFilesPolicy(['src/auth.mjs', 'src/evolution/tier-policy.mjs'], { actor: 'local-ai' });
  assert.equal(resLocal.allowed, false);
  assert.equal(resLocal.tier, 1);
  assert.equal(resLocal.decision, 'BLOCK_LAYER1');
  assert.ok(resLocal.blockedFiles.includes('src/auth.mjs'));

  const resOwner = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'owner' });
  assert.equal(resOwner.allowed, true);
  assert.equal(resOwner.tier, 1);
  assert.equal(resOwner.decision, 'REQUIRE_APPROVAL');
});

test('evaluateChangedFilesPolicy handles Layer 2 code changes and Layer 3 hot assets', () => {
  const resL2 = evaluateChangedFilesPolicy(['src/evolution/tier-policy.mjs']);
  assert.equal(resL2.allowed, true);
  assert.equal(resL2.tier, 2);
  assert.equal(resL2.decision, 'REQUIRE_APPROVAL');

  const resL3 = evaluateChangedFilesPolicy(['public/index.html']);
  assert.equal(resL3.allowed, true);
  assert.equal(resL3.tier, 3);
  assert.equal(resL3.decision, 'AUTO_PROMOTE');
});
