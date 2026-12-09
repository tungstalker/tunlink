import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  isGitRepository,
  createIsolatedWorktree,
  collectWorktreeChanges,
  detectAutoHarnessCommands,
  runHarnessVerification,
  buildRepairInstruction,
  shouldEscalatePlanner
} from '../src/dev-worktree.mjs';
import { runIsolatedWorkerSubtask } from '../src/executor.mjs';
import { LocalAiSkillManager } from '../src/local-ai-skills.mjs';

const execFileAsync = promisify(execFile);
const ROOT_DIR = path.resolve(new URL('..', import.meta.url).pathname);

async function makeTempGitRepo() {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-dev-repo-'));
  await execFileAsync('git', ['init'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.email', 'test@tunlink.local'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.name', 'TunLink Test'], { cwd: repoDir });

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoDir, 'tests'), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, 'package.json'),
    JSON.stringify({ name: 'sample-app', type: 'module', scripts: { test: 'node --test tests/*.test.mjs' } }, null, 2),
    'utf8'
  );
  fs.writeFileSync(
    path.join(repoDir, 'src', 'math.mjs'),
    'export function add(a, b) {\n  return a + b;\n}\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(repoDir, 'tests', 'math.test.mjs'),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/math.mjs';\n\ntest('add works', () => {\n  assert.equal(add(2, 3), 5);\n});\n",
    'utf8'
  );

  await execFileAsync('git', ['add', '.'], { cwd: repoDir });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });
  return repoDir;
}

test('createIsolatedWorktree opens full git worktree with dirty overlay, filters untouched dirty/secrets, and cleans up completely', async () => {
  const repoDir = await makeTempGitRepo();
  try {
    assert.equal(await isGitRepository(repoDir), true);

    // Pre-existing uncommitted dirty file on host repo (CLI won't touch it)
    fs.writeFileSync(path.join(repoDir, 'dirty-note.txt'), 'user-wip-change\n', 'utf8');

    const wt = await createIsolatedWorktree(repoDir, { label: 'claude', copyDirtyFiles: true });
    assert.equal(wt.mode, 'git-worktree');
    assert.ok(fs.existsSync(path.join(wt.worktreeDir, 'src', 'math.mjs')));
    assert.equal(fs.readFileSync(path.join(wt.worktreeDir, 'dirty-note.txt'), 'utf8'), 'user-wip-change\n');

    // Simulate CLI editing src/math.mjs + attempting to write .env & secret file
    fs.writeFileSync(
      path.join(wt.worktreeDir, 'src', 'math.mjs'),
      'export function add(a, b) {\n  return a + b;\n}\nexport function mul(a, b) {\n  return a * b;\n}\n',
      'utf8'
    );
    fs.writeFileSync(path.join(wt.worktreeDir, '.env'), 'SECRET_VAL=12345\n', 'utf8');
    fs.writeFileSync(path.join(wt.worktreeDir, 'src', 'leaked.mjs'), 'export const k = "-----BEGIN PRIVATE KEY-----\\nabc";\n', 'utf8');

    const delta = await collectWorktreeChanges(wt);
    assert.equal(delta.patches.length, 1);
    assert.equal(delta.patches[0].path, 'src/math.mjs');
    assert.ok(!delta.patches.some((p) => p.path === 'dirty-note.txt'), 'Untouched pre-existing dirty file must not become a patch');
    assert.ok(delta.blockedFiles.some((b) => b.path === 'src/leaked.mjs'), 'File with private key must be blocked');
    assert.ok(delta.gitDiff.includes('export function mul'));

    await wt.cleanup();
    assert.equal(fs.existsSync(wt.worktreeDir), false);
    const { stdout: wtList } = await execFileAsync('git', ['worktree', 'list'], { cwd: repoDir });
    const lines = wtList.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, `Expected stale worktrees cleaned up, found: ${wtList}`);
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('dir-mirror fallback handles non-git project folders cleanly', async () => {
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-nongit-'));
  try {
    fs.writeFileSync(path.join(nonGitDir, 'index.mjs'), 'export const ok = true;\n', 'utf8');
    assert.equal(await isGitRepository(nonGitDir), false);

    const wt = await createIsolatedWorktree(nonGitDir, { label: 'codex' });
    assert.equal(wt.mode, 'dir-mirror');
    assert.ok(fs.existsSync(path.join(wt.worktreeDir, 'index.mjs')));

    fs.writeFileSync(path.join(wt.worktreeDir, 'helper.mjs'), 'export const sum = (a, b) => a + b;\n', 'utf8');
    const delta = await collectWorktreeChanges(wt);
    assert.equal(delta.patches.length, 1);
    assert.equal(delta.patches[0].path, 'helper.mjs');

    await wt.cleanup();
    assert.equal(fs.existsSync(wt.worktreeDir), false);
  } finally {
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test('runIsolatedWorkerSubtask executes CLI in isolated worktree, auto-repairs failed Harness, and passes verify gate', async () => {
  const repoDir = await makeTempGitRepo();
  try {
    let calls = 0;
    const seenCwds = [];
    const seenInstructions = [];

    const mockCliRunner = async ({ cwd, instruction }) => {
      calls += 1;
      seenCwds.push(cwd);
      seenInstructions.push(instruction);

      // Verify CLI sees 100% of real repository files right in cwd!
      assert.ok(fs.existsSync(path.join(cwd, 'tests', 'math.test.mjs')));

      if (calls === 1) {
        // Round 1: intentionally introduce a bug breaking tests/math.test.mjs
        fs.writeFileSync(
          path.join(cwd, 'src', 'math.mjs'),
          'export function add(a, b) {\n  return a - b; // bug!\n}\n',
          'utf8'
        );
        return { exitCode: 0, usedEngine: 'claude', model: 'claude-sonnet', output: 'Drafted initial edit', logs: [] };
      }

      // Round 2 (self-repair): CLI inspects error traceback & fixes root cause
      fs.writeFileSync(
        path.join(cwd, 'src', 'math.mjs'),
        'export function add(a, b) {\n  return a + b;\n}\nexport function sub(a, b) {\n  return a - b;\n}\n',
        'utf8'
      );
      return { exitCode: 0, usedEngine: 'claude', model: 'claude-sonnet', output: 'Fixed add() logic and added sub()', logs: [] };
    };

    const res = await runIsolatedWorkerSubtask({
      instruction: 'Thêm hàm sub(a, b) vào src/math.mjs và giữ add() đúng',
      engine: 'claude',
      config: { nodeId: 'host-1', nodeName: 'Host', projects: [] },
      projectPath: repoDir,
      harness: { testCommand: 'node --test tests/math.test.mjs', autoVerify: true },
      maxRepairRounds: 2,
      _cliRunner: mockCliRunner
    });

    assert.equal(calls, 2, 'Should trigger 1 repair round after test failure');
    assert.equal(seenCwds[0], seenCwds[1], 'Repair round must run in the exact same worktree directory');
    assert.ok(seenInstructions[1].includes('VÒNG TỰ KIỂM CHỨNG & SỬA LỖI HARNESS 1/2'));
    assert.ok(seenInstructions[1].includes('math.test.mjs'), 'Repair prompt must include failing test traceback');

    assert.equal(res.ok, true);
    assert.equal(res.worktreeMode, 'git-worktree');
    assert.equal(res.verification?.ok, true);
    assert.equal(res.verification?.repairRounds, 1);
    assert.equal(res.patches.length, 1);
    assert.equal(res.patches[0].path, 'src/math.mjs');
    assert.ok(res.patches[0].content.includes('export function sub'));
    // Host repo working tree itself stays untouched until Swarm applies verified patches!
    assert.ok(!fs.readFileSync(path.join(repoDir, 'src', 'math.mjs'), 'utf8').includes('export function sub'));
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('Verify Gate blocks unverified patches when Harness continues failing after maxRepairRounds', async () => {
  const repoDir = await makeTempGitRepo();
  try {
    let calls = 0;
    const alwaysBrokenCli = async ({ cwd }) => {
      calls += 1;
      fs.writeFileSync(path.join(cwd, 'src', 'math.mjs'), 'export function add(a, b { broken syntax!\n', 'utf8');
      return { exitCode: 0, usedEngine: 'codex', model: 'codex-cli', output: 'Attempted edit', logs: [] };
    };

    const { commands } = detectAutoHarnessCommands(repoDir, {
      changedFiles: ['src/math.mjs'],
      configuredHarness: { testCommand: 'node --test tests/math.test.mjs' }
    });
    assert.ok(commands.some((c) => c.kind === 'syntax'));
    assert.ok(commands.some((c) => c.kind === 'test'));

    const res = await runIsolatedWorkerSubtask({
      instruction: 'Sửa src/math.mjs',
      engine: 'codex',
      config: { nodeId: 'host-1', nodeName: 'Host', projects: [] },
      projectPath: repoDir,
      harness: { testCommand: 'node --test tests/math.test.mjs', autoVerify: true },
      maxRepairRounds: 1,
      _cliRunner: alwaysBrokenCli
    });

    assert.equal(calls, 2); // initial + 1 repair round
    assert.equal(res.ok, false);
    assert.equal(res.verification?.ok, false);
    assert.equal(res.verification?.repairRounds, 1);
    assert.ok(res.output.includes('Verify Gate'));

    const postVerify = await runHarnessVerification(repoDir, { changedFiles: ['src/math.mjs'] });
    assert.equal(postVerify.ok, true, 'Original host repository must remain clean and passing');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('shouldEscalatePlanner & LocalAiSkillManager.getEffectiveHarness make sound architectural routing decisions', () => {
  // Respects Local Privacy mode
  assert.equal(
    shouldEscalatePlanner({
      instruction: 'Phát triển tính năng mới nhiều file cho module auth và viết unit test',
      projectPath: '/tmp/repo',
      wantsLocalPrivacy: true,
      leadAi: { engine: 'local-ai', model: 'qwen2.5:3b' },
      hasOnlineApi: true,
      hasCli: true
    }).escalate,
    false
  );

  // Stays local when already using External API or CLI
  assert.equal(
    shouldEscalatePlanner({
      instruction: 'Phát triển tính năng mới và tái cấu trúc backend',
      projectPath: '/tmp/repo',
      leadAi: { engine: 'external-api', model: 'gpt-4o' },
      hasOnlineApi: true,
      hasCli: true
    }).escalate,
    false
  );

  // Escalates complex project coding from small Local AI to External API / CLI
  const escApi = shouldEscalatePlanner({
    instruction: 'Phát triển tính năng auth OAuth2 nhiều file cho backend và viết unit test đầy đủ',
    projectPath: '/tmp/repo',
    leadAi: { engine: 'local-ai', model: 'qwen2.5:3b' },
    hasOnlineApi: true,
    hasCli: true
  });
  assert.equal(escApi.escalate, true);
  assert.equal(escApi.preferredEngine, 'external-api');

  const escCli = shouldEscalatePlanner({
    instruction: 'Refactor kiến trúc workflow và sửa lỗi đa module cùng với unit test',
    projectPath: '/tmp/repo',
    leadAi: { engine: 'strata', model: 'qwen3-14b' },
    hasOnlineApi: false,
    hasCli: true
  });
  assert.equal(escCli.escalate, true);
  assert.equal(escCli.preferredEngine, 'auto-rotate');

  // getEffectiveHarness merges global & project settings
  const mgr = new LocalAiSkillManager();
  assert.equal(typeof mgr.getEffectiveHarness, 'function');
  const h = mgr.getEffectiveHarness('nonexistent:proj');
  assert.equal(typeof h.autoVerify, 'boolean');
});

test('Server, Swarm, Executor & Guide Library wire worktree execution, verify gate, and Smart Planner escalation', () => {
  const execJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'executor.mjs'), 'utf8');
  const swarmJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'swarm.mjs'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const guideLibJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'guide-library.mjs'), 'utf8');

  assert.match(execJs, /createIsolatedWorktree/);
  assert.match(execJs, /runHarnessVerification/);
  assert.match(execJs, /buildRepairInstruction/);

  assert.match(swarmJs, /shouldEscalatePlanner/);
  assert.match(swarmJs, /getEffectiveHarness/);
  assert.match(swarmJs, /blockedByVerify/);
  assert.match(swarmJs, /blockedVerifySubtasks/);

  assert.match(serverJs, /\/api\/swarm\/worker-run/);
  assert.match(serverJs, /matchedProj\?\.path/);
  assert.match(guideLibJs, /dev-worktree-harness/);
});
