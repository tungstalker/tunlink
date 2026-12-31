import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  MAX_REACT_ITERATIONS,
  MAX_FILE_LINES,
  createNightlyBranchName,
  assertEditableRepoPath,
  createLocalReactTools,
  runLocalReactCodingLoop
} from '../src/routing/index.mjs';

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-react-coder-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'TunLink Test');
  git('config', 'user.email', 'test@example.com');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'hello.mjs'), 'export const greet = () => "hi";\n', 'utf8');
  git('add', '.');
  git('commit', '-m', 'init');
  return { dir, git };
}

function getCurrentBranch(dir) {
  return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
}

function listBranches(dir) {
  return execFileSync('git', ['branch', '--list'], { cwd: dir, encoding: 'utf8' });
}

describe('local-react-coder', () => {
  it('blocks PROTECTED_DEV_PATH_RE, Frozen Kernel files, and traversal outside repo', () => {
    const { dir } = makeTempGitRepo();
    try {
      for (const bad of ['.env', '.env.local', 'data/secret.json', 'node_modules/pkg/index.js', 'src/auth.mjs', 'src/dev-worktree.mjs', '../escape.mjs']) {
        assert.throws(
          () => assertEditableRepoPath(dir, bad),
          (err) => err.code === 'PROTECTED_PATH',
          `Expected PROTECTED_PATH for ${bad}`
        );
      }
      const ok = assertEditableRepoPath(dir, 'src/hello.mjs');
      assert.equal(ok.relPath, 'src/hello.mjs');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces MAX_FILE_LINES (400) on replace_in_file', async () => {
    const { dir } = makeTempGitRepo();
    try {
      const tools = createLocalReactTools({ repoRoot: dir });
      const bigContent = Array.from({ length: MAX_FILE_LINES + 5 }, (_, i) => `export const v${i} = ${i};`).join('\n');
      await assert.rejects(
        () => tools.replace_in_file({ path: 'src/too-big.mjs', createIfMissing: true, replacement: bigContent }),
        (err) => err.code === 'FILE_LINE_LIMIT_EXCEEDED'
      );
      assert.equal(fs.existsSync(path.join(dir, 'src', 'too-big.mjs')), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs ReAct loop on isolated ai-nightly branch and passes verification', async () => {
    const { dir } = makeTempGitRepo();
    try {
      const plan = [
        { action: 'list_files', args: { dir: 'src' } },
        { action: 'read_file', args: { path: 'src/hello.mjs', startLine: 1, endLine: 10 } },
        { action: 'replace_in_file', args: { path: 'src/hello.mjs', target: '"hi"', replacement: '"hello"' } },
        { action: 'run_verify', args: {} },
        { action: 'done', summary: 'Updated greeting' }
      ];
      let stepIdx = 0;
      const result = await runLocalReactCodingLoop({
        repoRoot: dir,
        task: 'Change greeting to hello',
        callModelFn: async () => plan[stepIdx++],
        runVerifyFn: async () => ({ ok: true, boundariesOk: true, smokeOk: true, testsOk: true, output: 'OK' })
      });

      assert.equal(result.ok, true);
      assert.equal(result.rolledBack, false);
      assert.match(result.branch, /^ai-nightly\/\d{8}-\d{6}-[0-9a-f]{4}$/);
      assert.equal(result.originalBranch, 'main');
      assert.equal(getCurrentBranch(dir), result.branch);
      assert.deepEqual(result.changedFiles, ['src/hello.mjs']);
      assert.match(fs.readFileSync(path.join(dir, 'src', 'hello.mjs'), 'utf8'), /"hello"/);
      assert.match(createNightlyBranchName(new Date('2026-12-31T07:00:00Z')), /^ai-nightly\/20261231-070000-[0-9a-f]{4}$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps loop at MAX_REACT_ITERATIONS (15) and auto-rolls back incomplete runs', async () => {
    const { dir } = makeTempGitRepo();
    try {
      let calls = 0;
      const result = await runLocalReactCodingLoop({
        repoRoot: dir,
        task: 'Infinite loop test',
        maxIterations: 30,
        callModelFn: async ({ iteration }) => {
          calls += 1;
          if (iteration === 1) {
            return { action: 'replace_in_file', args: { path: 'src/new-temp.mjs', createIfMissing: true, replacement: 'export const x = 1;\n' } };
          }
          return { action: 'list_files', args: { dir: '.' } };
        },
        runVerifyFn: async () => ({ ok: true, boundariesOk: true, smokeOk: true, testsOk: true, output: 'OK' })
      });

      assert.equal(calls, MAX_REACT_ITERATIONS);
      assert.equal(MAX_REACT_ITERATIONS, 15);
      assert.equal(result.ok, false);
      assert.equal(result.rolledBack, true);
      assert.equal(result.reason, 'MAX_ITERATIONS_EXCEEDED');
      assert.equal(getCurrentBranch(dir), 'main');
      assert.equal(fs.existsSync(path.join(dir, 'src', 'new-temp.mjs')), false);
      assert.equal(listBranches(dir).includes('ai-nightly/'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-rolls back edits, removes created files, and deletes branch when verification fails', async () => {
    const { dir } = makeTempGitRepo();
    try {
      const steps = [
        { action: 'replace_in_file', args: { path: 'src/hello.mjs', target: '"hi"', replacement: '"broken"' } },
        { action: 'replace_in_file', args: { path: 'src/extra.mjs', createIfMissing: true, replacement: 'export const bad = true;\n' } },
        { action: 'done', summary: 'Attempted patch' }
      ];
      let idx = 0;
      const result = await runLocalReactCodingLoop({
        repoRoot: dir,
        task: 'Introduce bad change',
        callModelFn: async () => steps[idx++],
        runVerifyFn: async () => ({ ok: false, boundariesOk: false, smokeOk: true, testsOk: true, output: 'BOUNDARIES_FAIL' })
      });

      assert.equal(result.ok, false);
      assert.equal(result.rolledBack, true);
      assert.equal(result.reason, 'VERIFY_FAILED');
      assert.equal(getCurrentBranch(dir), 'main');
      assert.equal(fs.readFileSync(path.join(dir, 'src', 'hello.mjs'), 'utf8'), 'export const greet = () => "hi";\n');
      assert.equal(fs.existsSync(path.join(dir, 'src', 'extra.mjs')), false);
      assert.equal(listBranches(dir).includes('ai-nightly/'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Local ReAct Coding Loop isolated git worktree mode', () => {
  it('commits fix on ai-nightly/* inside isolated worktree while keeping live repo clean on main', async () => {
    const { dir } = makeTempGitRepo();
    try {
      const plan = [
        { action: 'replace_in_file', args: { path: 'src/hello.mjs', target: '"hi"', replacement: '"worktree-ok"' } },
        { action: 'run_verify', args: {} },
        { action: 'done', summary: 'Fixed inside isolated worktree' }
      ];
      let stepIdx = 0;
      let sawBranchInsideLoop = '';
      const result = await runLocalReactCodingLoop({
        repoRoot: dir,
        task: 'Fix inside worktree',
        useWorktree: true,
        callModelFn: async () => {
          sawBranchInsideLoop = getCurrentBranch(dir);
          return plan[stepIdx++];
        },
        runVerifyFn: async () => ({ ok: true, boundariesOk: true, smokeOk: true, testsOk: true, output: 'OK' })
      });

      assert.equal(result.ok, true);
      assert.equal(result.usedWorktree, true);
      assert.equal(result.committed, true);
      assert.equal(sawBranchInsideLoop, 'main', 'live repo must NEVER leave main while ReAct runs');
      assert.equal(getCurrentBranch(dir), 'main', 'live repo must stay on main after ReAct finishes');
      assert.match(fs.readFileSync(path.join(dir, 'src', 'hello.mjs'), 'utf8'), /"hi"/, 'live working tree must stay untouched');
      const diff = execFileSync('git', ['diff', `main..${result.branch}`], { cwd: dir, encoding: 'utf8' });
      assert.match(diff, /worktree-ok/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
