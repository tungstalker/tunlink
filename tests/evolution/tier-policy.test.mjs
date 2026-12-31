import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRepoPath,
  isDomainModulePath,
  classifyFileTier,
  evaluateChangedFilesPolicy,
  LAYER1_FROZEN_KERNEL,
  LAYER1_SECURITY_FILES
} from '../../src/evolution/tier-policy.mjs';

test('normalizeRepoPath handles empty, backslashes, and dot-slashes', () => {
  assert.equal(normalizeRepoPath(''), '');
  assert.equal(normalizeRepoPath(null), '');
  assert.equal(normalizeRepoPath('./src/auth.mjs'), 'src/auth.mjs');
  assert.equal(normalizeRepoPath('src\\evolution\\tier-policy.mjs'), 'src/evolution/tier-policy.mjs');
  assert.equal(normalizeRepoPath('///src/config.mjs'), 'src/config.mjs');
});

test('isDomainModulePath identifies modular domain mjs files correctly', () => {
  assert.equal(isDomainModulePath('src/routing/index.mjs'), true);
  assert.equal(isDomainModulePath('src/orchestrator/chat.mjs'), true);
  assert.equal(isDomainModulePath('src/evolution/tier-policy.mjs'), true);
  assert.equal(isDomainModulePath('src/routes/api.mjs'), true);
  assert.equal(isDomainModulePath('src/auth.mjs'), false);
  assert.equal(isDomainModulePath('src/routing/notes.txt'), false);
  assert.equal(isDomainModulePath(''), false);
});

test('classifyFileTier correctly classifies Layer 1, Layer 2, and Layer 3 files', () => {
  // Layer 1 frozen kernel
  const f1 = classifyFileTier('src/auth.mjs');
  assert.equal(f1.tier, 1);
  assert.equal(f1.category, 'frozen-kernel');

  // Layer 1 security guard
  const f2 = classifyFileTier('src/secret-guard.mjs');
  assert.equal(f2.tier, 1);
  assert.equal(f2.category, 'security-guard');

  // Protected dev path (git / env / vault)
  const f3 = classifyFileTier('.git/config');
  assert.equal(f3.tier, 1);
  assert.equal(f3.category, 'protected-path');

  const f4 = classifyFileTier('.env');
  assert.equal(f4.tier, 1);
  assert.equal(f4.category, 'protected-path');

  const f5 = classifyFileTier('secrets.vault.json');
  assert.equal(f5.tier, 1);
  assert.equal(f5.category, 'protected-path');

  // Layer 2 modular domain code
  const f6 = classifyFileTier('src/evolution/tier-policy.mjs');
  assert.equal(f6.tier, 2);
  assert.equal(f6.category, 'modular-domain-code');

  // Layer 2 package.json
  const f7 = classifyFileTier('package.json');
  assert.equal(f7.tier, 2);
  assert.equal(f7.category, 'core-or-script-code');

  // Layer 3 hot evolvable asset
  const f8 = classifyFileTier('public/app.js');
  assert.equal(f8.tier, 3);
  assert.equal(f8.category, 'hot-evolvable');

  // Empty path
  const f9 = classifyFileTier('');
  assert.equal(f9.tier, 3);
  assert.equal(f9.category, 'empty');
});

test('evaluateChangedFilesPolicy enforces blocks and approval requirements', () => {
  // Local AI actor modifying Layer 1 -> blocked
  const res1 = evaluateChangedFilesPolicy(['src/auth.mjs', 'src/evolution/tier-policy.mjs'], { actor: 'local-ai' });
  assert.equal(res1.allowed, false);
  assert.equal(res1.decision, 'BLOCK_LAYER1');
  assert.equal(res1.tier, 1);
  assert.ok(res1.layer1Files.includes('src/auth.mjs'));

  // Non-local-ai actor modifying Layer 1 -> require approval
  const res2 = evaluateChangedFilesPolicy(['src/auth.mjs'], { actor: 'owner' });
  assert.equal(res2.allowed, true);
  assert.equal(res2.decision, 'REQUIRE_APPROVAL');
  assert.equal(res2.tier, 1);

  // Layer 2 changes -> require approval
  const res3 = evaluateChangedFilesPolicy(['src/evolution/tier-policy.mjs'], { actor: 'local-ai' });
  assert.equal(res3.allowed, true);
  assert.equal(res3.decision, 'REQUIRE_APPROVAL');
  assert.equal(res3.tier, 2);

  // Layer 3 changes -> auto-promote
  const res4 = evaluateChangedFilesPolicy(['public/app.js', 'README.md'], { actor: 'local-ai' });
  assert.equal(res4.allowed, true);
  assert.equal(res4.decision, 'AUTO_PROMOTE');
  assert.equal(res4.tier, 3);
});
