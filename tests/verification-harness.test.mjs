import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateTestContentNotVacuous,
  enforceNoLiesGate,
  AutoBugTracker,
  detectDishonestNoOpClaim,
  parseNodeTestSummary
} from '../src/verification-harness.mjs';

test('validateTestContentNotVacuous rejects empty, no-test, and assert.ok(true)-only files', () => {
  assert.equal(validateTestContentNotVacuous('').ok, false);
  assert.equal(validateTestContentNotVacuous('console.log("hi");').ok, false);
  assert.equal(validateTestContentNotVacuous("test('fake', () => { assert.ok(true); });").ok, false);
  assert.equal(validateTestContentNotVacuous("test('fake2', () => { assert.strictEqual(true, true); });").ok, false);
  assert.equal(validateTestContentNotVacuous("test('fake3', () => { expect(1).toBe(1); });").ok, false);
  const good = validateTestContentNotVacuous("test('real', () => { assert.equal(2 + 2, 4); });");
  assert.equal(good.ok, true);
  assert.equal(good.testCount, 1);
});

test('enforceNoLiesGate rejects fake done with 0 diff/files', () => {
  const res = enforceNoLiesGate({
    taskKind: 'code-fix',
    modifiedFiles: [],
    executedCommands: [],
    verifyResult: null,
    gitDiff: ''
  });
  assert.equal(res.passed, false);
  assert.equal(res.rejectedAsDishonest, true);
  assert.ok(res.reasons.some((r) => /Không có thay đổi|diff/i.test(r)));
});

test('enforceNoLiesGate rejects newly added TODO/not-implemented stubs and vacuous tests', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-harness-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tests', 'fake.test.mjs'), "test('x', () => { assert.ok(true); });\n", 'utf8');
    const res = enforceNoLiesGate({
      taskKind: 'code-fix',
      worktreeDir: tmp,
      modifiedFiles: ['src/foo.mjs', 'tests/fake.test.mjs'],
      gitDiff: "+throw new Error('not implemented');\n",
      verifyResult: { ok: true, checks: [{ label: 't', kind: 'test', ok: true, exitCode: 0, output: 'ℹ pass 1\nℹ fail 0' }] }
    });
    assert.equal(res.passed, false);
    assert.ok(res.reasons.some((r) => /stub|not implemented/i.test(r)));
    assert.ok(res.reasons.some((r) => /gian dối/i.test(r)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('enforceNoLiesGate accepts valid code fix with real diff, real test, and passing receipts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-harness-ok-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tests', 'real.test.mjs'), "test('adds', () => { assert.equal(1 + 2, 3); });\n", 'utf8');
    const res = enforceNoLiesGate({
      taskKind: 'code-fix',
      worktreeDir: tmp,
      modifiedFiles: ['src/foo.mjs', 'tests/real.test.mjs'],
      gitDiff: '+export const add = (a, b) => a + b;\n',
      executedCommands: [{ command: 'node --test tests/real.test.mjs', exitCode: 0 }],
      verifyResult: { ok: true, checks: [{ label: 't', kind: 'test', ok: true, exitCode: 0, output: 'ℹ pass 3\nℹ fail 0' }] }
    });
    assert.equal(res.passed, true);
    assert.equal(res.rejectedAsDishonest, false);
    assert.match(res.evidenceSummary, /testPass=3/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('enforceNoLiesGate rejects command task with missing or failing executedCommands', () => {
  assert.equal(enforceNoLiesGate({ taskKind: 'command', executedCommands: [] }).passed, false);
  assert.equal(enforceNoLiesGate({ taskKind: 'command', executedCommands: [{ command: 'ls', exitCode: 2 }] }).passed, false);
  assert.equal(enforceNoLiesGate({ taskKind: 'command', executedCommands: [{ command: 'ls', exitCode: 0 }] }).passed, true);
});

test('AutoBugTracker enforces open -> reject dishonest fix -> verified_fixed cycle', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-bugs-'));
  try {
    const tracker = new AutoBugTracker({ storePath: path.join(tmp, 'bugs.json'), repoRoot: tmp });
    const bug = tracker.registerBug({ source: 'syntax', severity: 'high', title: 'Bad syntax in foo.mjs', file: 'src/foo.mjs' });
    assert.equal(bug.status, 'open');

    const fakeAttempt = tracker.recordFixAttempt(bug.id, {
      harnessResult: { passed: false, reasons: ['no diff'] },
      retestPassed: false
    });
    assert.equal(fakeAttempt.verified, false);
    assert.equal(tracker.listBugs({ status: 'open' }).length, 1);

    const realAttempt = tracker.recordFixAttempt(bug.id, {
      harnessResult: { passed: true, evidenceSummary: 'testPass=2' },
      retestPassed: true
    });
    assert.equal(realAttempt.verified, true);
    assert.equal(tracker.listBugs({ status: 'open' }).length, 0);
    assert.equal(tracker.listBugs({ status: 'verified_fixed' }).length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectDishonestNoOpClaim and parseNodeTestSummary work accurately', () => {
  assert.equal(detectDishonestNoOpClaim({ taskKind: 'code-fix', modifiedFiles: [], executedCommands: [], gitDiff: '' }), true);
  assert.equal(detectDishonestNoOpClaim({ taskKind: 'code-fix', modifiedFiles: ['src/a.mjs'], gitDiff: '+x' }), false);
  const parsed = parseNodeTestSummary('ℹ tests 5\nℹ pass 4\nℹ fail 1');
  assert.deepEqual(parsed, { found: true, passCount: 4, failCount: 1 });
});

test('AutoBugTracker recovers bugs and verified fixes from WAL after corrupted JSON store', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-bug-wal-'));
  try {
    const storePath = path.join(tmp, 'bugs.json');
    const t1 = new AutoBugTracker({ storePath, repoRoot: tmp });
    const bug = t1.registerBug({ source: 'http-probe', severity: 'high', title: 'Timeout /api/x', file: '/api/x' });
    t1.recordFixAttempt(bug.id, { harnessResult: { passed: true, evidenceSummary: 'ok' }, retestPassed: true });

    // Corrupt primary JSON store to simulate sudden crash mid-write
    fs.writeFileSync(storePath, '{"bugs":[corrupted', 'utf8');

    const t2 = new AutoBugTracker({ storePath, repoRoot: tmp });
    assert.equal(t2.listBugs().length, 1);
    assert.equal(t2.listBugs()[0].title, 'Timeout /api/x');
    assert.equal(t2.listBugs()[0].status, 'verified_fixed');
    assert.equal(t2.state.recoveredFromWal, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
