import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFileTier,
  classifyEvolutionTier,
  evaluateChangedFilesPolicy,
  LAYER1_FROZEN_KERNEL,
  LAYER1_SECURITY_FILES,
  PROTECTED_DEV_PATH_RE,
  MODULAR_DOMAIN_DIRS
} from '../../src/evolution/tier-policy.mjs';

test('classifyFileTier - Layer 1 Frozen Kernel', () => {
  const filePath = LAYER1_FROZEN_KERNEL[0];
  const result = classifyFileTier(filePath);
  assert.strictEqual(result.tier, 1);
  assert.strictEqual(result.category, 'frozen-kernel');
});

test('classifyFileTier - Layer 1 Security Files', () => {
  const filePath = LAYER1_SECURITY_FILES[0];
  const result = classifyFileTier(filePath);
  assert.strictEqual(result.tier, 1);
  assert.strictEqual(result.category, 'security-guard');
});

test('classifyFileTier - Protected Dev Path', () => {
  const filePath = '.git/config';
  const result = classifyFileTier(filePath);
  assert.strictEqual(result.tier, 1);
  assert.strictEqual(result.category, 'protected-path');
});

test('classifyFileTier - Layer 2 Modular Domain', () => {
  const filePath = MODULAR_DOMAIN_DIRS[0] + 'test.mjs';
  const result = classifyFileTier(filePath);
  assert.strictEqual(result.tier, 2);
  assert.strictEqual(result.category, 'modular-domain-code');
});

test('classifyEvolutionTier - Alias for classifyFileTier', () => {
  const filePath = 'src/test.mjs';
  assert.deepStrictEqual(classifyEvolutionTier(filePath), classifyFileTier(filePath));
});

test('evaluateChangedFilesPolicy - Block Layer 1 for Local AI', () => {
  const changedFiles = [LAYER1_FROZEN_KERNEL[0]];
  const result = evaluateChangedFilesPolicy(changedFiles, { actor: 'local-ai' });
  assert.strictEqual(result.allowed, false);
  assert.strictEqual(result.decision, 'BLOCK_LAYER1');
});

test('evaluateChangedFilesPolicy - Require Approval for Layer 1', () => {
  const changedFiles = [LAYER1_SECURITY_FILES[0]];
  const result = evaluateChangedFilesPolicy(changedFiles, { actor: 'human' });
  assert.strictEqual(result.allowed, true);
  assert.strictEqual(result.decision, 'REQUIRE_APPROVAL');
});

test('evaluateChangedFilesPolicy - Auto Promote Layer 3', () => {
  const changedFiles = ['public/test.css'];
  const result = evaluateChangedFilesPolicy(changedFiles);
  assert.strictEqual(result.allowed, true);
  assert.strictEqual(result.decision, 'AUTO_PROMOTE');
});