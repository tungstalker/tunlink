import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFileTier, evaluateChangedFilesPolicy, normalizeRepoPath, isDomainModulePath } from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath handles edge cases', () => {
  assert.strictEqual(normalizeRepoPath(), '');
  assert.strictEqual(normalizeRepoPath(null), '');
  assert.strictEqual(normalizeRepoPath(undefined), '');
  assert.strictEqual(normalizeRepoPath(''), '');
  assert.strictEqual(normalizeRepoPath('  '), '');
  assert.strictEqual(normalizeRepoPath('./src/file.mjs'), 'src/file.mjs');
  assert.strictEqual(normalizeRepoPath('/src/file.mjs'), 'src/file.mjs');
  assert.strictEqual(normalizeRepoPath('\\src\\file.mjs'), 'src/file.mjs');
});

test('classifyFileTier handles edge cases', () => {
  assert.deepStrictEqual(classifyFileTier(), { path: '', tier: 3, category: 'empty', reason: 'Empty path treated as non-code.' });
  assert.deepStrictEqual(classifyFileTier(null), { path: '', tier: 3, category: 'empty', reason: 'Empty path treated as non-code.' });
  assert.deepStrictEqual(classifyFileTier('src/auth.mjs'), {
    path: 'src/auth.mjs',
    tier: 1,
    category: 'frozen-kernel',
    reason: 'Layer 1 protected file (src/auth.mjs): forbidden for Local AI self-modification.'
  });
  assert.deepStrictEqual(classifyFileTier('src/routing/file.mjs'), {
    path: 'src/routing/file.mjs',
    tier: 2,
    category: 'modular-domain-code',
    reason: 'Layer 2 code file (src/routing/file.mjs): requires approval before promoting.'
  });
});

test('evaluateChangedFilesPolicy handles edge cases', () => {
  assert.deepStrictEqual(evaluateChangedFilesPolicy(), {
    allowed: true,
    tier: 3,
    decision: 'AUTO_PROMOTE',
    reason: 'All changes stay within Layer 3 hot-evolvable assets.',
    blockedFiles: [],
    layer1Files: [],
    layer2Files: [],
    classifications: []
  });
  assert.deepStrictEqual(evaluateChangedFilesPolicy(null), {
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
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.decision, 'BLOCK_LAYER1');
});

test('evaluateChangedFilesPolicy handles mixed tiers and actor permissions', () => {
  const mixedFiles = ['src/auth.mjs', 'src/routing/index.mjs', 'assets/data.json'];
  
  // Test as local-ai (should block Layer 1)
  const resultAi = evaluateChangedFilesPolicy(mixedFiles, { actor: 'local-ai' });
  assert.strictEqual(resultAi.allowed, false);
  assert.strictEqual(resultAi.decision, 'BLOCK_LAYER1');
  assert.ok(resultAi.layer1Files.includes('src/auth.mjs'));

  // Test as human (should require approval for Layer 1/2)
  const resultHuman = evaluateChangedFilesPolicy(mixedFiles, { actor: 'admin' });
  assert.strictEqual(resultHuman.allowed, true);
  assert.strictEqual(resultHuman.decision, 'REQUIRE_APPROVAL');
  assert.ok(resultHuman.layer1Files.includes('src/auth.mjs'));
  assert.ok(resultHuman.layer2Files.includes('src/routing/index.mjs'));
});

test('evaluateChangedFilesPolicy handles Layer 2 only changes', () => {
  const result = evaluateChangedFilesPolicy(['src/evolution/tier-policy.mjs'], { actor: 'local-ai' });
  assert.strictEqual(result.allowed, true);
  assert.strictEqual(result.tier, 2);
  assert.strictEqual(result.decision, 'REQUIRE_APPROVAL');
});

test('isDomainModulePath correctly identifies modular domain paths', () => {
  assert.strictEqual(isDomainModulePath('src/routing/index.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/evolution/tier-policy.mjs'), true);
  assert.strictEqual(isDomainModulePath('src/auth.mjs'), false);
  assert.strictEqual(isDomainModulePath('src/data.json'), false);
  assert.strictEqual(isDomainModulePath(''), false);
});
