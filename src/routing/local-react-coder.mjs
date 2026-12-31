/**
 * Local ReAct Coding Loop (Layer 2 `routing` domain).
 * Bounded tools (list_files, read_file, replace_in_file, run_verify) on an
 * isolated `ai-nightly/<timestamp>` branch with Frozen Kernel / 400-LOC guards
 * and auto-rollback on verification failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
// Synced with PROTECTED_DEV_PATH_RE in src/dev-worktree.mjs (avoids circular dep via verification-harness -> evolution/index -> routing/index).
const PROTECTED_DEV_PATH_RE = /(^|\/)(\.git\/|node_modules\/|data\/|\.env(\.|$)|.*\.vault\.json$|.*\.key$|.*\.pem$)/i;

const execFileAsync = promisify(execFile);

export const MAX_REACT_ITERATIONS = 15;
export const MAX_FILE_LINES = 400;
export const FROZEN_KERNEL_FILES = new Set([
  'src/auth.mjs', 'src/brain-vault.mjs', 'src/control-acl.mjs', 'src/config.mjs',
  'src/atomic-fs.mjs', 'src/dev-worktree.mjs', 'src/host-first-updater.mjs', 'src/arch-link.mjs',
  'src/help-requests.mjs', 'src/secret-guard.mjs', 'src/owner-sovereignty.mjs', 'src/tunlink-rules.mjs'
]);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'data']);
const toPosix = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\/+/, '');
const countLines = (text) => (text ? String(text).split(/\r?\n/).length : 0);
const makeError = (code, message) => Object.assign(new Error(message), { code });
const execGit = (repoRoot, args) => execFileAsync('git', args, { cwd: repoRoot, maxBuffer: 2 * 1024 * 1024 });

export function createNightlyBranchName(now = new Date(), slug = '') {
  const d = now instanceof Date ? now : new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  const cleanSlug = String(slug || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  const rand = crypto.randomBytes(2).toString('hex');
  return cleanSlug ? `ai-nightly/${stamp}-${cleanSlug}-${rand}` : `ai-nightly/${stamp}-${rand}`;
}

export function assertEditableRepoPath(repoRoot, relPath) {
  const rootAbs = path.resolve(String(repoRoot || ''));
  const raw = String(relPath || '').trim();
  if (!raw || path.isAbsolute(raw)) throw makeError('PROTECTED_PATH', `Invalid repository path: ${raw}`);
  const absPath = path.resolve(rootAbs, raw);
  const rel = toPosix(path.relative(rootAbs, absPath));
  if (!rel || rel.startsWith('..') || rel.includes('/../')) {
    throw makeError('PROTECTED_PATH', `Path escapes repository root: ${raw}`);
  }
  if (PROTECTED_DEV_PATH_RE.test(rel) || PROTECTED_DEV_PATH_RE.test(`${rel}/`)) {
    throw makeError('PROTECTED_PATH', `Path matches PROTECTED_DEV_PATH_RE: ${rel}`);
  }
  if (FROZEN_KERNEL_FILES.has(rel)) {
    throw makeError('PROTECTED_PATH', `Frozen Kernel/security file is read-only: ${rel}`);
  }
  return { absPath, relPath: rel };
}

export function createLocalReactTools({
  repoRoot,
  createdFiles = new Set(),
  changedFiles = new Set(),
  runVerifyFn = null
} = {}) {
  const rootAbs = path.resolve(String(repoRoot || ''));

  async function list_files({ dir = '.', maxEntries = 200 } = {}) {
    const startAbs = path.resolve(rootAbs, String(dir || '.'));
    const startRel = toPosix(path.relative(rootAbs, startAbs));
    if (startRel.startsWith('..')) throw makeError('PROTECTED_PATH', `Directory escapes repo root: ${dir}`);
    const cap = Math.max(1, Math.min(1000, Number(maxEntries) || 200));
    const files = [];
    const walk = (absDir) => {
      if (files.length >= cap || !fs.existsSync(absDir)) return;
      for (const ent of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (files.length >= cap) return;
        const nextAbs = path.join(absDir, ent.name);
        const rel = toPosix(path.relative(rootAbs, nextAbs));
        if (ent.isDirectory()) {
          if (!SKIP_DIRS.has(ent.name) && !PROTECTED_DEV_PATH_RE.test(`${rel}/`)) walk(nextAbs);
        } else if (!PROTECTED_DEV_PATH_RE.test(rel)) {
          files.push(rel);
        }
      }
    };
    walk(startAbs);
    return { ok: true, dir: startRel || '.', files };
  }

  async function read_file({ path: relPath, startLine = 1, endLine = 200 } = {}) {
    const raw = String(relPath || '').trim();
    const resolved = path.resolve(rootAbs, raw);
    const rel = toPosix(path.relative(rootAbs, resolved));
    if (!rel || path.isAbsolute(raw) || rel.startsWith('..')) {
      throw makeError('PROTECTED_PATH', `Path escapes repository root: ${raw}`);
    }
    if (PROTECTED_DEV_PATH_RE.test(rel)) throw makeError('PROTECTED_PATH', `Protected path cannot be read: ${rel}`);
    if (!fs.existsSync(resolved)) throw makeError('ENOENT', `File not found: ${rel}`);
    const lines = fs.readFileSync(resolved, 'utf8').split(/\r?\n/);
    const s = Math.max(1, Number(startLine) || 1);
    const e = Math.min(lines.length, Math.max(s, Number(endLine) || Math.min(lines.length, s + 199)));
    return { ok: true, path: rel, totalLines: lines.length, startLine: s, endLine: e, content: lines.slice(s - 1, e).join('\n') };
  }

  async function replace_in_file({ path: relPath, target = '', replacement = '', createIfMissing = false } = {}) {
    const { absPath, relPath: rel } = assertEditableRepoPath(rootAbs, relPath);
    const exists = fs.existsSync(absPath);
    let nextContent = '';
    if (!exists) {
      if (!createIfMissing) throw makeError('ENOENT', `File not found: ${rel}`);
      nextContent = String(replacement ?? '');
    } else {
      const current = fs.readFileSync(absPath, 'utf8');
      const needle = String(target ?? '');
      if (!needle || !current.includes(needle)) throw makeError('TARGET_NOT_FOUND', `Target text not found in ${rel}`);
      nextContent = current.replace(needle, String(replacement ?? ''));
    }
    const lineCount = countLines(nextContent);
    if (lineCount > MAX_FILE_LINES) {
      throw makeError('FILE_LINE_LIMIT_EXCEEDED', `${rel} would have ${lineCount} lines (max ${MAX_FILE_LINES})`);
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, nextContent, 'utf8');
    if (!exists) createdFiles.add(rel);
    changedFiles.add(rel);
    return { ok: true, path: rel, lines: lineCount, created: !exists };
  }

  async function run_verify({ testFiles = [] } = {}) {
    if (typeof runVerifyFn === 'function') {
      return runVerifyFn({ repoRoot: rootAbs, testFiles, changedFiles: [...changedFiles] });
    }
    const logs = [];
    let boundariesOk = false;
    let smokeOk = false;
    let testsOk = true;
    const runStep = async (label, args, timeout) => {
      try {
        const res = await execFileAsync('node', args, { cwd: rootAbs, timeout });
        logs.push(res.stdout.slice(0, 700));
        return true;
      } catch (err) {
        logs.push(`${label}_FAIL: ${(err.stdout || err.stderr || err.message || '').slice(0, 700)}`);
        return false;
      }
    };
    boundariesOk = await runStep('BOUNDARIES', ['scripts/check-boundaries.mjs', '--strict'], 60_000);
    smokeOk = await runStep('SMOKE', ['--test', 'tests/smoke-architecture.test.mjs'], 60_000);
    const safeTests = (Array.isArray(testFiles) ? testFiles : [])
      .map(toPosix)
      .filter((f) => /^tests\/[\w./-]+\.mjs$/.test(f) && !f.includes('..'));
    if (safeTests.length > 0 && boundariesOk && smokeOk) {
      testsOk = await runStep('TESTS', ['--test', ...safeTests], 90_000);
    }
    return { ok: Boolean(boundariesOk && smokeOk && testsOk), boundariesOk, smokeOk, testsOk, output: logs.join('\n---\n').slice(0, 2400) };
  }

  return { list_files, read_file, replace_in_file, run_verify };
}

function parseModelStep(raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw || '').trim();
  const match = text.match(/\{[\s\S]*\}/);
  return match ? JSON.parse(match[0]) : { action: 'done', summary: text };
}

export async function runLocalReactCodingLoop({
  repoRoot,
  task = '',
  callModelFn,
  maxIterations = MAX_REACT_ITERATIONS,
  useGitBranch = true,
  useWorktree = false,
  runVerifyFn = null,
  testFiles = [],
  now = new Date(),
  branchSlug = ''
} = {}) {
  if (typeof callModelFn !== 'function') throw makeError('BAD_ARGUMENT', 'callModelFn must be a function');
  const rootAbs = path.resolve(String(repoRoot || ''));
  const limit = Math.min(MAX_REACT_ITERATIONS, Math.max(1, Number(maxIterations) || MAX_REACT_ITERATIONS));
  const createdFiles = new Set();
  const changedFiles = new Set();
  const history = [];
  const messages = [];

  let originalBranch = '';
  let branch = '';
  let workDir = rootAbs;
  let worktreePath = '';
  let usedWorktree = false;
  let committed = false;

  if (useGitBranch) {
    originalBranch = String((await execGit(rootAbs, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout || '').trim() || 'HEAD';
    branch = createNightlyBranchName(now, branchSlug);
    if (useWorktree) {
      worktreePath = path.join(os.tmpdir(), `tunlink-react-wt-${crypto.randomBytes(4).toString('hex')}`);
      await execGit(rootAbs, ['worktree', 'add', '-b', branch, worktreePath, 'HEAD']);
      workDir = worktreePath;
      usedWorktree = true;
    } else {
      await execGit(rootAbs, ['checkout', '-b', branch]);
    }
  }

  const tools = createLocalReactTools({ repoRoot: workDir, createdFiles, changedFiles, runVerifyFn });

  async function cleanupWorktree() {
    if (!usedWorktree || !worktreePath) return;
    try { await execGit(rootAbs, ['worktree', 'remove', '--force', worktreePath]); } catch {}
    try { fs.rmSync(worktreePath, { recursive: true, force: true }); } catch {}
    try { await execGit(rootAbs, ['worktree', 'prune']); } catch {}
    worktreePath = '';
  }

  let rolledBack = false;
  async function rollback() {
    if (rolledBack) return;
    rolledBack = true;
    if (usedWorktree) {
      await cleanupWorktree();
      if (branch) {
        try { await execGit(rootAbs, ['branch', '-D', branch]); } catch {}
      }
      return;
    }
    for (const rel of createdFiles) {
      try { fs.unlinkSync(path.join(workDir, rel)); } catch {}
    }
    if (useGitBranch && originalBranch && branch) {
      try { await execGit(rootAbs, ['checkout', '--', '.']); } catch {}
      try { await execGit(rootAbs, ['checkout', originalBranch]); } catch {}
      try { await execGit(rootAbs, ['branch', '-D', branch]); } catch {}
    }
  }

  let finished = false;
  let summary = '';
  let iterations = 0;
  let lastError = null;
  try {
    for (let i = 1; i <= limit; i += 1) {
      iterations = i;
      const step = parseModelStep(await callModelFn({
        iteration: i,
        maxIterations: limit,
        branch,
        task,
        messages,
        tools: ['list_files', 'read_file', 'replace_in_file', 'run_verify']
      }));
      const action = String(step?.action || step?.tool || '').trim();
      const args = step?.args && typeof step.args === 'object' ? step.args : {};
      if (action === 'done') {
        finished = true;
        summary = String(step?.summary || '').trim();
        history.push({ iteration: i, action: 'done', ok: true });
        break;
      }
      if (!Object.prototype.hasOwnProperty.call(tools, action)) {
        const res = { ok: false, code: 'UNKNOWN_TOOL', error: `Unknown tool: ${action}` };
        history.push({ iteration: i, action, ok: false, error: res.error });
        messages.push({ role: 'tool', name: action, result: res });
        continue;
      }
      try {
        const res = await tools[action](args);
        history.push({ iteration: i, action, ok: Boolean(res?.ok !== false) });
        messages.push({ role: 'tool', name: action, result: res });
      } catch (err) {
        const res = { ok: false, code: err.code || 'TOOL_ERROR', error: err.message };
        history.push({ iteration: i, action, ok: false, code: res.code, error: res.error });
        messages.push({ role: 'tool', name: action, result: res });
      }
    }
  } catch (err) {
    lastError = err;
  }

  let verify = { ok: false, boundariesOk: false, smokeOk: false, testsOk: false, output: lastError?.message || '' };
  if (!lastError) {
    try {
      verify = await tools.run_verify({ testFiles });
    } catch (err) {
      verify = { ok: false, boundariesOk: false, smokeOk: false, testsOk: false, output: err.message };
    }
  }

  const failed = Boolean(lastError || !verify.ok || !finished);
  if (failed) {
    await rollback();
  } else if (usedWorktree) {
    try {
      const st = String((await execGit(workDir, ['status', '--porcelain'])).stdout || '').trim();
      if (st) {
        await execGit(workDir, ['add', '-A']);
        await execGit(workDir, ['commit', '-m', `fix(${branchSlug || 'react'}): ${String(summary || task || 'auto-fix').slice(0, 72)}`]);
        committed = true;
      }
    } catch (commitErr) {
      lastError = commitErr;
      await rollback();
      return {
        ok: false,
        rolledBack: true,
        reason: 'COMMIT_FAILED',
        branch,
        originalBranch,
        usedWorktree,
        committed: false,
        iterations,
        changedFiles: [...changedFiles],
        verify,
        summary,
        history
      };
    }
    await cleanupWorktree();
  }
  return {
    ok: !failed,
    rolledBack: failed,
    reason: lastError ? 'MODEL_ERROR' : (!verify.ok ? 'VERIFY_FAILED' : (finished ? 'DONE' : 'MAX_ITERATIONS_EXCEEDED')),
    branch,
    originalBranch,
    usedWorktree,
    committed,
    iterations,
    changedFiles: [...changedFiles],
    verify,
    summary,
    history
  };
}
