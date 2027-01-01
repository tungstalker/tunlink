import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProposalTitle, extractTopicTokens, isSemanticallyDuplicateProposal, filterAndDedupRoadmapProposals, validateNewModuleFilePolicy } from '../../src/evolution/evolve-quality-guards.mjs';

test('normalizeProposalTitle strips prefix and symbols', () => {
  assert.equal(normalizeProposalTitle('Khắc phục lỗi: Fix memory leak in orchestrator!'), 'fix memory leak in orchestrator');
});

test('extractTopicTokens filters out filler words', () => {
  const tokens = extractTopicTokens('implement resilient caching layer');
  assert.deepEqual(tokens, ['caching', 'layer']);
});

test('isSemanticallyDuplicateProposal detects duplicate proposals accurately', () => {
  const settled = ['fix memory leak in orchestrator worker'];
  assert.equal(isSemanticallyDuplicateProposal('Fix memory leak in orchestrator worker', settled), true);
  assert.equal(isSemanticallyDuplicateProposal('Add quantum warp drive', settled), false);
});

test('filterAndDedupRoadmapProposals separates accepted and rejected candidates', () => {
  const candidates = [
    { title: 'Optimize database indexing' },
    { title: 'Optimize database indexing' },
    { title: 'Build new notification engine' }
  ];
  const result = filterAndDedupRoadmapProposals(candidates, []);
  assert.equal(result.accepted.length, 2);
  assert.equal(result.rejected.length, 1);
});

test('validateNewModuleFilePolicy validates allowed paths and LOC limits', () => {
  const valid = validateNewModuleFilePolicy('src/routing/my-new-router.mjs', 'export function run() { return true; }');
  assert.equal(valid.ok, true);

  const invalidPath = validateNewModuleFilePolicy('src/auth.mjs', 'export function run() { return true; }');
  assert.equal(invalidPath.ok, false);
});
