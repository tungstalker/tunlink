/**
 * Safe Opt-In Auto-Release helper for Generic Project Self-Healer (Layer 2 `evolution`).
 * Only runs when explicitly enabled (autoPublish=true). Enforces Layer 1 Frozen Kernel &
 * secret/data exclusions, bumps version if scripts/bump-version.mjs exists, re-verifies,
 * commits ONLY version-bumped files, pushes, and auto-resets on verification failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { LAYER1_FROZEN_KERNEL, LAYER1_SECURITY_FILES, PROTECTED_DEV_PATH_RE } from './tier-policy.mjs';
import { auditProject } from './project-audit-scanner.mjs';

export const FORBIDDEN_RELEASE_PATH_RE = /(?:^|\/)(?:data\/|\.env(?:\.|$)|.*\.key$|.*\.pem$|.*vault.*)/i;
const LAYER1_SET = new Set([...LAYER1_FROZEN_KERNEL, ...LAYER1_SECURITY_FILES]);
const VERSION_FILES = ['package.json', 'src/server.mjs', 'public/index.html'];

function defaultExec(cwd, cmd, args, timeout = 90_000) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe', timeout, maxBuffer: 4 * 1024 * 1024 }).trim();
}

export function validateAutoReleaseSafety(changedFiles = []) {
  const blockedFiles = [];
  for (const raw of (Array.isArray(changedFiles) ? changedFiles : [])) {
    const rel = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!rel) continue;
    if (LAYER1_SET.has(rel) || PROTECTED_DEV_PATH_RE.test(rel) || FORBIDDEN_RELEASE_PATH_RE.test(rel)) {
      blockedFiles.push(rel);
    }
  }
  return { ok: blockedFiles.length === 0, blockedFiles };
}

function defaultPostBumpVerify(rootAbs, exec) {
  const checks = [];
  const run = (label, cmd, args) => {
    try {
      exec(rootAbs, cmd, args, 60_000);
      checks.push({ label, ok: true });
    } catch (err) {
      checks.push({ label, ok: false, error: String(err?.stderr || err?.stdout || err?.message || label).slice(0, 300) });
    }
  };
  if (fs.existsSync(path.join(rootAbs, 'src', 'server.mjs'))) run('syntax:server', 'node', ['--check', 'src/server.mjs']);
  if (fs.existsSync(path.join(rootAbs, 'scripts', 'check-boundaries.mjs'))) run('boundaries', 'node', ['scripts/check-boundaries.mjs', '--strict']);
  if (fs.existsSync(path.join(rootAbs, 'tests', 'smoke-architecture.test.mjs'))) run('smoke', 'node', ['--test', 'tests/smoke-architecture.test.mjs']);
  const audit = auditProject(rootAbs, { runTests: true });
  checks.push({ label: 'audit', ok: audit.summary.p0 === 0, summary: audit.summary });
  const failed = checks.filter((c) => !c.ok);
  return { ok: failed.length === 0, checks, output: failed.map((f) => `${f.label}: ${f.error || 'FAIL'}`).join(' | ') || 'OK' };
}

function readPackageVersion(rootAbs) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootAbs, 'package.json'), 'utf8'));
    return String(pkg?.version || '').trim();
  } catch {
    return '';
  }
}

export async function autoReleaseMergedProject(options = {}) {
  if (!options || typeof options !== 'object') {
    return { ok: false, skipped: true, reason: 'PROJECT_PATH_MISSING' };
  }
  const {
    projectPath = '',
    proposal = {},
    baseBranch = 'main',
    pushRemote = 'origin',
    runVerifyFn = null,
    execFn = null
  } = options;
  const rawProjectPath = String(projectPath || '').trim();
  if (!rawProjectPath) {
    return { ok: false, skipped: true, reason: 'PROJECT_PATH_MISSING' };
  }
  const rootAbs = path.resolve(rawProjectPath);
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(rootAbs).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    return { ok: false, skipped: true, reason: 'PROJECT_PATH_MISSING' };
  }
  const safety = validateAutoReleaseSafety(proposal?.changedFiles || []);
  if (!safety.ok) {
    return { ok: false, skipped: true, reason: 'PROTECTED_OR_FORBIDDEN_FILE', blockedFiles: safety.blockedFiles };
  }

  const exec = typeof execFn === 'function' ? execFn : defaultExec;
  let prevHead = '';
  try {
    prevHead = exec(rootAbs, 'git', ['rev-parse', 'HEAD']);
  } catch (err) {
    return { ok: false, skipped: true, reason: 'NOT_A_GIT_REPO', error: String(err?.message || err) };
  }

  let version = readPackageVersion(rootAbs);
  const bumpScript = path.join(rootAbs, 'scripts', 'bump-version.mjs');
  let bumped = false;

  if (fs.existsSync(bumpScript)) {
    try {
      exec(rootAbs, 'node', ['scripts/bump-version.mjs', 'patch'], 30_000);
      version = readPackageVersion(rootAbs);
      bumped = Boolean(version);
    } catch (err) {
      try { exec(rootAbs, 'git', ['reset', '--hard', prevHead]); } catch {}
      return { ok: false, rolledBack: true, reason: 'BUMP_VERSION_FAILED', error: String(err?.stderr || err?.message || err).slice(0, 300) };
    }

    let verify;
    try {
      verify = typeof runVerifyFn === 'function'
        ? await runVerifyFn({ repoRoot: rootAbs, changedFiles: proposal?.changedFiles || [], phase: 'post_bump' })
        : defaultPostBumpVerify(rootAbs, exec);
    } catch (err) {
      verify = { ok: false, output: String(err?.message || err) };
    }

    if (!verify?.ok) {
      try { exec(rootAbs, 'git', ['reset', '--hard', prevHead]); } catch {}
      try { exec(rootAbs, 'git', ['checkout', '--', ...VERSION_FILES.filter((f) => fs.existsSync(path.join(rootAbs, f)))]); } catch {}
      return { ok: false, rolledBack: true, reason: 'POST_BUMP_VERIFY_FAILED', verify };
    }

    const toStage = VERSION_FILES.filter((f) => {
      if (!fs.existsSync(path.join(rootAbs, f))) return false;
      try {
        const st = exec(rootAbs, 'git', ['status', '--porcelain', '--', f]);
        return Boolean(st);
      } catch {
        return false;
      }
    });
    if (toStage.length > 0) {
      try {
        exec(rootAbs, 'git', ['add', '--', ...toStage]);
        const shortSummary = String(proposal?.summary || proposal?.issue?.message || 'fix issue')
          .replace(/\s+/g, ' ').trim().slice(0, 64);
        exec(rootAbs, 'git', ['commit', '-m', `v${version}: auto-heal ${shortSummary}`]);
      } catch (err) {
        return { ok: false, committed: false, version, reason: 'GIT_COMMIT_FAILED', error: String(err?.stderr || err?.message || err).slice(0, 300) };
      }
    }
  }

  if (pushRemote) {
    try {
      exec(rootAbs, 'git', ['push', pushRemote, baseBranch], 60_000);
    } catch (err) {
      return { ok: false, pushed: false, committed: bumped, version, reason: 'GIT_PUSH_FAILED', error: String(err?.stderr || err?.message || err).slice(0, 300) };
    }
  }

  return { ok: true, released: true, pushed: Boolean(pushRemote), bumped, version, baseBranch };
}
