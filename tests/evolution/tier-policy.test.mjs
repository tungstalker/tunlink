import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { classifyFileTier, classifyEvolutionTier, normalizeRepoPath, evaluateChangedFilesPolicy } from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath and isDomainModulePath handle diverse inputs', () => {
  assert.equal(normalizeRepoPath('src/routing/index.mjs'), 'src/routing/index.mjs');
  assert.equal(normalizeRepoPath('./src/auth.mjs'), 'src/auth.mjs');
  assert.equal(normalizeRepoPath(''), '');
});

test('classifyEvolutionTier alias matches classifyFileTier', () => {
  assert.equal(classifyEvolutionTier, classifyFileTier);
  assert.deepEqual(classifyEvolutionTier('src/auth.mjs'), classifyFileTier('src/auth.mjs'));
});

test('classifyFileTier handles edge cases', () => {
  assert.deepEqual(classifyFileTier(), {
    path: '',
    tier: 3,
    category: 'empty',
    reason: 'Empty path treated as non-code.'
  });
  assert.deepEqual(classifyFileTier(null), {
    path: '',
    tier: 3,
    category: 'empty',
    reason: 'Empty path treated as non-code.'
  });
  assert.deepEqual(classifyFileTier('src/auth.mjs'), {
    path: 'src/auth.mjs',
    tier: 1,
    category: 'frozen-kernel',
    reason: 'Layer 1 protected file (src/auth.mjs): forbidden for Local AI self-modification.'
  });
  assert.deepEqual(classifyFileTier('data/secrets.vault.json'), {
    path: 'data/secrets.vault.json',
    tier: 1,
    category: 'protected-path',
    reason: 'Matches PROTECTED_DEV_PATH_RE (data/secrets.vault.json): secrets/data/git paths are blocked.'
  });
  assert.deepEqual(classifyFileTier('src/routing/index.mjs'), {
    path: 'src/routing/index.mjs',
    tier: 2,
    category: 'modular-domain-code',
    reason: 'Layer 2 code file (src/routing/index.mjs): requires approval before promoting.'
  });
  assert.deepEqual(classifyFileTier('public/app.js'), {
    path: 'public/app.js',
    tier: 3,
    category: 'hot-evolvable',
    reason: 'Layer 3 hot-evolvable asset (public/app.js): eligible for auto-promote after gates pass.'
  });
});

test('evaluateChangedFilesPolicy handles edge cases', () => {
  assert.deepEqual(evaluateChangedFilesPolicy(), {
    allowed: true,
    tier: 3,
    decision: 'AUTO_PROMOTE',
    reason: 'All changes stay within Layer 3 hot-evolvable assets.',
    blockedFiles: [],
    layer1Files: [],
    layer2Files: [],
    classifications: []
  });
  assert.deepEqual(evaluateChangedFilesPolicy(null, { actor: 'owner' }), {
    allowed: true,
    tier: 3,
    decision: 'AUTO_PROMOTE',
    reason: 'All changes stay within Layer 3 hot-evolvable assets.',
    blockedFiles: [],
    layer1Files: [],
    layer2Files: [],
    classifications: []
  });
  const result = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'local-ai' });
  assert.equal(result.allowed, false);
  assert.equal(result.decision, 'BLOCK_LAYER1');
  assert.deepEqual(result.blockedFiles, ['src/auth.mjs']);

  const ownerResult = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'owner' });
  assert.equal(ownerResult.allowed, true);
  assert.equal(ownerResult.decision, 'REQUIRE_APPROVAL');
  assert.deepEqual(ownerResult.blockedFiles, []);
});

test('evaluateChangedFilesPolicy handles mixed tiers', () => {
  const result = evaluateChangedFilesPolicy([
    'src/auth.mjs',
    'src/routing/index.mjs',
    'public/app.js'
  ], { actor: 'local-ai' });
  assert.equal(result.allowed, false);
  assert.equal(result.decision, 'BLOCK_LAYER1');
  assert.deepEqual(result.blockedFiles, ['src/auth.mjs']);
  assert.deepEqual(result.layer1Files, ['src/auth.mjs']);
  assert.deepEqual(result.layer2Files, ['src/routing/index.mjs']);
});