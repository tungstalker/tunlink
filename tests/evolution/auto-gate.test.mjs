import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  checkDomainFileSizeGuard,
  runBoundariesStrictCheck,
  runSmokeAndTargetedTests,
  runEvolutionAutoGate,
  DOMAIN_MAX_LOC
} from '../../src/evolution/auto-gate.mjs';

test('auto-gate: checkDomainFileSizeGuard with non-existent or ignored files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const res = checkDomainFileSizeGuard({
      worktreeDir: tmpDir,
      changedFiles: ['src/auth.mjs', 'src/routing/non-existent.mjs'],
      maxLoc: 100
    });
    assert.equal(res.ok, true);
    assert.equal(res.checked.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: checkDomainFileSizeGuard enforcing domain max LOC limit', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const domainFile = path.join(tmpDir, 'src', 'routing', 'sample-domain.mjs');
    fs.mkdirSync(path.dirname(domainFile), { recursive: true });
    const lines = Array.from({ length: 50 }, (_, i) => `// line ${i}`).join('\n');
    fs.writeFileSync(domainFile, lines, 'utf8');

    const passRes = checkDomainFileSizeGuard({
      worktreeDir: tmpDir,
      changedFiles: ['src/routing/sample-domain.mjs'],
      maxLoc: 100
    });
    assert.equal(passRes.ok, true);
    assert.equal(passRes.checked.length, 1);

    const failRes = checkDomainFileSizeGuard({
      worktreeDir: tmpDir,
      changedFiles: ['src/routing/sample-domain.mjs'],
      maxLoc: 10
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.violations.length, 1);
    assert.equal(failRes.violations[0].loc, 50);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: runBoundariesStrictCheck handles missing script gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const res = runBoundariesStrictCheck({
      worktreeDir: tmpDir,
      requireScript: false
    });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);

    const strictRes = runBoundariesStrictCheck({
      worktreeDir: tmpDir,
      requireScript: true
    });
    assert.equal(strictRes.ok, false);
    assert.match(strictRes.error, /Missing scripts\/check-boundaries\.mjs/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: runSmokeAndTargetedTests handles empty targets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const res = runSmokeAndTargetedTests({
      worktreeDir: tmpDir,
      testFiles: []
    });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: runEvolutionAutoGate blocks Layer 1 modifications immediately', () => {
  const res = runEvolutionAutoGate({
    changedFiles: ['src/auth.mjs'],
    actor: 'local-ai'
  });
  assert.equal(res.ok, false);
  assert.equal(res.decision, 'BLOCK_LAYER1');
  assert.equal(res.checks.sizeGuard.skipped, true);
});

test('auto-gate: runEvolutionAutoGate allows valid domain file evolution and checks execution', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const domainFile = path.join(tmpDir, 'src', 'evolution', 'sample-allowed.mjs');
    fs.mkdirSync(path.dirname(domainFile), { recursive: true });
    fs.writeFileSync(domainFile, '// safe domain code\n', 'utf8');

    const res = runEvolutionAutoGate({
      worktreeDir: tmpDir,
      changedFiles: ['src/evolution/sample-allowed.mjs'],
      actor: 'local-ai'
    });
    assert.equal(res.checks.policy.allowed, true);
    assert.equal(res.checks.sizeGuard.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: checkDomainFileSizeGuard handles invalid input types gracefully', () => {
  const res = checkDomainFileSizeGuard({ changedFiles: null });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.violations.length, 0);
  assert.strictEqual(res.reason.includes('Invalid input'), true);
});

test('auto-gate: runBoundariesStrictCheck handles timeout and non-zero exit codes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const scriptDir = path.join(tmpDir, 'scripts');
    fs.mkdirSync(scriptDir);
    const scriptPath = path.join(scriptDir, 'check-boundaries.mjs');
    fs.writeFileSync(scriptPath, 'process.exit(1);', 'utf8');

    const res = runBoundariesStrictCheck({ worktreeDir: tmpDir, requireScript: true });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: runSmokeAndTargetedTests validates test file existence', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gate-'));
  try {
    const res = runSmokeAndTargetedTests({
      worktreeDir: tmpDir,
      testFiles: ['tests/non-existent.test.mjs']
    });
    assert.equal(res.ok, true);
    assert.equal(res.skipped, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-gate: runEvolutionAutoGate with unexpected input parameters', () => {
  const res = runEvolutionAutoGate(null);
  assert.equal(typeof res.ok, 'boolean');
  assert.equal(typeof res.summary, 'string');
});

test('checkDomainFileSizeGuard handles invalid changedFiles input gracefully', () => {
  const res = checkDomainFileSizeGuard({ changedFiles: null });
  assert.equal(res.ok, true);
  assert.deepEqual(res.checked, []);
  assert.deepEqual(res.violations, []);
});

test('runBoundariesStrictCheck executes safely without throwing on missing scripts', () => {
  const res = runBoundariesStrictCheck({ worktreeDir: process.cwd(), requireScript: false });
  assert.equal(typeof res.ok, 'boolean');
});

test('runSmokeAndTargetedTests handles empty test files', () => {
  const res = runSmokeAndTargetedTests({ worktreeDir: process.cwd(), testFiles: [] });
  assert.equal(typeof res.ok, 'boolean');
});

test('runEvolutionAutoGate handles null or invalid options safely', () => {
  const res = runEvolutionAutoGate(null);
  assert.equal(typeof res.ok, 'boolean');
  assert.ok(res.checks);
});

test('auto-gate: runSmokeAndTargetedTests handles non-array testFiles input robustly', () => {
  const res = runSmokeAndTargetedTests({
    worktreeDir: process.cwd(),
    testFiles: 'not-an-array'
  });
  assert.equal(typeof res.ok, 'boolean');
});

test('auto-gate: runEvolutionAutoGate handles non-object options input robustly', () => {
  const res = runEvolutionAutoGate('invalid-options-string');
  assert.equal(res.ok, false);
  assert.equal(res.decision, 'INVALID_OPTIONS');
});
