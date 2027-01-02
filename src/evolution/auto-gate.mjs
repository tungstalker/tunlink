import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  evaluateChangedFilesPolicy,
  isDomainModulePath,
  normalizeRepoPath
} from './tier-policy.mjs';
import { precheckTestRelativeImports } from './worktree-patch-guards.mjs';

export const DOMAIN_MAX_LOC = 400;

function countLines(text = '') {
  const s = String(text || '');
  if (!s) return 0;
  return s.split(/\r?\n/).length;
}

function buildChildEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

export function checkDomainFileSizeGuard({
  worktreeDir = process.cwd(),
  changedFiles = [],
  maxLoc = DOMAIN_MAX_LOC
} = {}) {
  const root = path.resolve(worktreeDir || process.cwd());
  const limit = Math.max(1, Number(maxLoc) || DOMAIN_MAX_LOC);
  const violations = [];
  const checked = [];

  if (!Array.isArray(changedFiles)) return { ok: true, maxLoc: limit, checked: [], violations: [], reason: 'Invalid input: changedFiles must be an array.' };

  for (const rawPath of changedFiles) {
    const rel = normalizeRepoPath(rawPath);
    if (!isDomainModulePath(rel)) continue;
    const full = path.resolve(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const loc = countLines(fs.readFileSync(full, 'utf8'));
    checked.push({ path: rel, loc, maxLoc: limit });
    if (loc > limit) {
      violations.push({ path: rel, loc, maxLoc: limit });
    }
  }

  const ok = violations.length === 0;
  return {
    ok,
    maxLoc: limit,
    checked,
    violations,
    reason: ok
      ? `All ${checked.length} changed domain file(s) <= ${limit} LOC.`
      : `Domain file(s) exceed ${limit} LOC: ${violations.map((v) => `${v.path} (${v.loc})`).join(', ')}`
  };
}

export function runBoundariesStrictCheck({
  worktreeDir = process.cwd(),
  timeoutMs = 30_000,
  requireScript = false
} = {}) {
  const root = path.resolve(worktreeDir || process.cwd());
  const scriptPath = path.join(root, 'scripts', 'check-boundaries.mjs');
  if (!fs.existsSync(scriptPath)) {
    if (requireScript) {
      return { ok: false, skipped: false, exitCode: -1, output: '', error: 'Missing scripts/check-boundaries.mjs' };
    }
    return { ok: true, skipped: true, exitCode: 0, output: '', error: '' };
  }

  const res = spawnSync(process.execPath, [scriptPath, '--strict', '--root', root], {
    cwd: root,
    env: buildChildEnv(),
    encoding: 'utf8',
    timeout: Math.max(5_000, Number(timeoutMs) || 30_000)
  });

  const output = `${res.stdout || ''}${res.stderr ? `\n${res.stderr}` : ''}`.trim();
  const exitCode = typeof res.status === 'number' ? res.status : -1;
  const ok = exitCode === 0 && !res.error;
  return {
    ok,
    skipped: false,
    exitCode,
    output: output.slice(0, 4000),
    error: ok ? '' : (res.error?.message || `check-boundaries --strict exited with ${exitCode}`)
  };
}

export function runSmokeAndTargetedTests({
  worktreeDir = process.cwd(),
  testFiles = [],
  timeoutMs = 60_000
} = {}) {
  const root = path.resolve(worktreeDir || process.cwd());
  const targets = [];
  const smokeRel = 'tests/smoke-architecture.test.mjs';
  if (fs.existsSync(path.join(root, smokeRel))) {
    targets.push(smokeRel);
  }
  const safeTestFiles = Array.isArray(testFiles) ? testFiles : [];
  for (const tf of safeTestFiles) {
    const rel = normalizeRepoPath(tf);
    if (!rel || targets.includes(rel)) continue;
    if (fs.existsSync(path.join(root, rel))) {
      targets.push(rel);
    }
  }

  if (targets.length === 0) {
    return { ok: true, skipped: true, targets: [], exitCode: 0, output: '', error: '' };
  }

  for (const tRel of targets) {
    const pre = precheckTestRelativeImports({ worktreeDir: root, testRelPath: tRel });
    if (!pre.ok) {
      return {
        ok: false,
        skipped: false,
        targets,
        exitCode: 1,
        output: pre.error,
        error: pre.error
      };
    }
  }

  const res = spawnSync(process.execPath, ['--test', ...targets], {
    cwd: root,
    env: buildChildEnv(),
    encoding: 'utf8',
    timeout: Math.max(5_000, Number(timeoutMs) || 60_000)
  });

  const output = `${res.stdout || ''}${res.stderr ? `\n${res.stderr}` : ''}`.trim();
  const exitCode = typeof res.status === 'number' ? res.status : -1;
  const ok = exitCode === 0 && !res.error;
  return {
    ok,
    skipped: false,
    targets,
    exitCode,
    output: output.slice(0, 4000),
    error: ok ? '' : (res.error?.message || `node --test exited with ${exitCode}`)
  };
}

export function runEvolutionAutoGate(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const {
    worktreeDir = process.cwd(),
    changedFiles = [],
    actor = 'local-ai',
    testFiles = [],
    maxLoc = DOMAIN_MAX_LOC,
    requireBoundaryScript = false
  } = opts;
  if (options !== null && typeof options !== 'object') {
    return {
      ok: false,
      decision: 'INVALID_OPTIONS',
      tier: 'unknown',
      checks: {},
      summary: 'Invalid options: must be an object.'
    };
  }
  const safeChangedFiles = Array.isArray(changedFiles) ? changedFiles : [];
  const policy = evaluateChangedFilesPolicy(safeChangedFiles, { actor });

  if (!policy.allowed || policy.decision === 'BLOCK_LAYER1') {
    return {
      ok: false,
      decision: policy.decision,
      tier: policy.tier,
      checks: {
        policy,
        sizeGuard: { ok: false, skipped: true, reason: 'Short-circuited on Layer 1 block.', checked: [], violations: [] },
        boundaries: { ok: false, skipped: true, exitCode: 0, output: '', error: 'Short-circuited on Layer 1 block.' },
        tests: { ok: false, skipped: true, targets: [], exitCode: 0, output: '', error: 'Short-circuited on Layer 1 block.' }
      },
      summary: policy.reason
    };
  }

  const sizeGuard = checkDomainFileSizeGuard({ worktreeDir, changedFiles, maxLoc });
  const boundaries = runBoundariesStrictCheck({ worktreeDir, requireScript: requireBoundaryScript });
  const tests = runSmokeAndTargetedTests({ worktreeDir, testFiles });

  const ok = Boolean(policy.allowed && sizeGuard.ok && boundaries.ok && tests.ok);
  const parts = [];
  if (!sizeGuard.ok) parts.push(sizeGuard.reason);
  if (!boundaries.ok) parts.push(boundaries.error);
  if (!tests.ok) parts.push(tests.error);

  return {
    ok,
    decision: ok ? policy.decision : 'GATE_FAILED',
    tier: policy.tier,
    checks: {
      policy,
      sizeGuard,
      boundaries,
      tests
    },
    summary: ok
      ? `Gate PASS (tier=${policy.tier}, decision=${policy.decision}).`
      : `Gate FAIL: ${parts.join(' | ')}`
  };
}
