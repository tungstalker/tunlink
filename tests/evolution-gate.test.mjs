import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROTECTED_DEV_PATH_RE as DEV_PROTECTED_RE } from '../src/dev-worktree.mjs';
import { HelpRequestManager } from '../src/help-requests.mjs';
import { enforceNoLiesGate } from '../src/verification-harness.mjs';
import {
  LAYER1_FROZEN_KERNEL,
  PROTECTED_DEV_PATH_RE,
  classifyFileTier,
  classifyEvolutionTier,
  evaluateChangedFilesPolicy,
  checkDomainFileSizeGuard,
  runEvolutionAutoGate,
  EvolutionStrikeTracker,
  buildEvolutionEscalationPayload
} from '../src/evolution/index.mjs';

test('PROTECTED_DEV_PATH_RE stays strictly synced with src/dev-worktree.mjs', () => {
  assert.equal(PROTECTED_DEV_PATH_RE.source, DEV_PROTECTED_RE.source);
  assert.equal(PROTECTED_DEV_PATH_RE.flags, DEV_PROTECTED_RE.flags);
  assert.equal(LAYER1_FROZEN_KERNEL.length, 9);
  assert.equal(classifyEvolutionTier, classifyFileTier);
});

test('tier-policy classifies Layer 1, Layer 2, and Layer 3 correctly', () => {
  // Layer 1 frozen kernel & protected paths
  assert.equal(classifyFileTier('src/auth.mjs').tier, 1);
  assert.equal(classifyFileTier('src/dev-worktree.mjs').tier, 1);
  assert.equal(classifyFileTier('src/secret-guard.mjs').tier, 1);
  assert.equal(classifyFileTier('.env.production').tier, 1);
  assert.equal(classifyFileTier('data/config.json').tier, 1);

  const l1Local = evaluateChangedFilesPolicy(['src/auth.mjs', 'docs/guide.md'], { actor: 'local-ai' });
  assert.equal(l1Local.allowed, false);
  assert.equal(l1Local.tier, 1);
  assert.equal(l1Local.decision, 'BLOCK_LAYER1');
  assert.deepEqual(l1Local.blockedFiles, ['src/auth.mjs']);

  const l1Owner = evaluateChangedFilesPolicy(['src/config.mjs'], { actor: 'owner' });
  assert.equal(l1Owner.allowed, true);
  assert.equal(l1Owner.tier, 1);
  assert.equal(l1Owner.decision, 'REQUIRE_APPROVAL');

  // Layer 2 code files
  assert.equal(classifyFileTier('src/routing/context-policy.mjs').tier, 2);
  assert.equal(classifyFileTier('hub/index.mjs').tier, 2);
  assert.equal(classifyFileTier('ledger/survival-ledger.mjs').tier, 2);
  const l2 = evaluateChangedFilesPolicy(['src/routing/context-policy.mjs', 'tests/context-policy.test.mjs'], { actor: 'local-ai' });
  assert.equal(l2.allowed, true);
  assert.equal(l2.tier, 2);
  assert.equal(l2.decision, 'REQUIRE_APPROVAL');

  // Layer 3 hot-evolvable assets
  assert.equal(classifyFileTier('docs/USER_GUIDE.md').tier, 3);
  assert.equal(classifyFileTier('tests/evolution-gate.test.mjs').tier, 3);
  assert.equal(classifyFileTier('prompts/planner.md').tier, 3);
  assert.equal(classifyFileTier('policies/routing-weights.json').tier, 3);
  const l3 = evaluateChangedFilesPolicy(['docs/guide.md', 'tests/foo.test.mjs', 'policies/weights.json'], { actor: 'local-ai' });
  assert.equal(l3.allowed, true);
  assert.equal(l3.tier, 3);
  assert.equal(l3.decision, 'AUTO_PROMOTE');
});

test('runEvolutionAutoGate short-circuits Layer 1, rejects >400 LOC domain files, and passes valid changes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evo-gate-'));
  try {
    // 1) Short-circuit Layer 1
    const blocked = runEvolutionAutoGate({
      worktreeDir: tmpDir,
      changedFiles: ['src/brain-vault.mjs'],
      actor: 'local-ai'
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.decision, 'BLOCK_LAYER1');
    assert.equal(blocked.checks.sizeGuard.skipped, true);
    assert.equal(blocked.checks.boundaries.skipped, true);
    assert.equal(blocked.checks.tests.skipped, true);

    // 2) >400 LOC domain file fails sizeGuard
    fs.mkdirSync(path.join(tmpDir, 'src', 'evolution'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'evolution', 'huge.mjs'),
      Array.from({ length: 405 }, (_, i) => `export const v${i} = ${i};`).join('\n'),
      'utf8'
    );
    const sizeOnly = checkDomainFileSizeGuard({
      worktreeDir: tmpDir,
      changedFiles: ['src/evolution/huge.mjs']
    });
    assert.equal(sizeOnly.ok, false);
    assert.equal(sizeOnly.violations.length, 1);
    assert.equal(sizeOnly.violations[0].loc, 405);

    const oversizedGate = runEvolutionAutoGate({
      worktreeDir: tmpDir,
      changedFiles: ['src/evolution/huge.mjs'],
      actor: 'local-ai'
    });
    assert.equal(oversizedGate.ok, false);
    assert.equal(oversizedGate.decision, 'GATE_FAILED');
    assert.equal(oversizedGate.checks.sizeGuard.ok, false);

    // 3) Valid <=400 LOC domain file + smoke test passes
    fs.writeFileSync(path.join(tmpDir, 'src', 'evolution', 'small.mjs'), 'export const ok = true;\n', 'utf8');
    fs.mkdirSync(path.join(tmpDir, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'tests', 'smoke-architecture.test.mjs'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => { assert.equal(1 + 1, 2); });\n",
      'utf8'
    );
    const passed = runEvolutionAutoGate({
      worktreeDir: tmpDir,
      changedFiles: ['src/evolution/small.mjs'],
      actor: 'local-ai'
    });
    assert.equal(passed.ok, true);
    assert.equal(passed.decision, 'REQUIRE_APPROVAL');
    assert.equal(passed.tier, 2);
    assert.equal(passed.checks.sizeGuard.ok, true);
    assert.equal(passed.checks.tests.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('EvolutionStrikeTracker escalates on 2nd strike and resets on success', () => {
  const tracker = new EvolutionStrikeTracker({ maxStrikes: 2 });
  assert.equal(tracker.getStrikes('issue-1'), 0);

  const f1 = tracker.recordFailure('issue-1', { reason: 'first failure', decision: 'GATE_FAILED', tier: 2 });
  assert.equal(f1.strikes, 1);
  assert.equal(f1.shouldEscalate, false);

  const f2 = tracker.recordFailure('issue-1', { reason: 'second failure', decision: 'GATE_FAILED', tier: 2 });
  assert.equal(f2.strikes, 2);
  assert.equal(f2.shouldEscalate, true);

  tracker.recordSuccess('issue-1');
  assert.equal(tracker.getStrikes('issue-1'), 0);

  const f3 = tracker.recordFailure('issue-1', { reason: 'fresh failure' });
  assert.equal(f3.strikes, 1);
  assert.equal(f3.shouldEscalate, false);
});

test('buildEvolutionEscalationPayload satisfies HelpRequestManager autonomous gate', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evo-help-'));
  try {
    const mgr = new HelpRequestManager({ storePath: path.join(tmpDir, 'help-requests.json') });
    const payload = buildEvolutionEscalationPayload({
      taskKey: 'issue-99',
      title: 'Evolution Gate Blocked',
      changedFiles: ['src/routing/context-policy.mjs'],
      gateResult: {
        decision: 'GATE_FAILED',
        tier: 2,
        summary: 'Domain file exceeded 400 LOC',
        checks: {
          sizeGuard: { ok: false, violations: [{ path: 'src/routing/context-policy.mjs', loc: 420, maxLoc: 400 }] }
        }
      },
      archLinkUrl: 'https://example.com/arch/token.md',
      strikes: 2,
      maxStrikes: 2
    });
    const created = mgr.create(payload);
    assert.equal(created.kind, 'ai_advice');
    assert.equal(created.severity, 'high');
    assert.match(created.detail, /https:\/\/example\.com\/arch\/token\.md/);
    assert.equal(mgr.counts().pending, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('enforceNoLiesGate blocks Layer 1 modifications by local-ai', () => {
  const res = enforceNoLiesGate({
    taskKind: 'code-fix',
    modifiedFiles: ['src/auth.mjs'],
    gitDiff: '+console.log("x");\n',
    verifyResult: { ok: true, checks: [{ label: 't', kind: 'test', ok: true, exitCode: 0, output: 'ℹ pass 1\nℹ fail 0' }] },
    actor: 'local-ai'
  });
  assert.equal(res.passed, false);
  assert.equal(res.evolutionPolicy?.decision, 'BLOCK_LAYER1');
  assert.ok(res.reasons.some((r) => /Layer 1/i.test(r)));
});
