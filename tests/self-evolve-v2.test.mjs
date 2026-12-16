import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  SelfEvolveManager,
  PROTECTED_SELF_HEAL_RE,
  safeRepoPath,
  createWorktreeToolkit,
  evaluateCanaryWatchdog,
  resolveSelfEvolveAiTarget,
  extractContextWindows
} from '../src/self-evolve.mjs';
import { LearningSignalsManager } from '../src/learning-signals.mjs';

function makeTempGitRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-se2-'));
  const repoRoot = path.join(base, 'repo');
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(path.join(repoRoot, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repoRoot, 'tests'), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  fs.writeFileSync(path.join(repoRoot, 'package.json'), JSON.stringify({ name: 'tmp-repo', type: 'module', version: '1.0.0' }, null, 2));
  fs.writeFileSync(path.join(repoRoot, 'src', 'calc.mjs'), 'export function add(a, b) {\n  return a - b;\n}\n', 'utf8');
  fs.writeFileSync(
    path.join(repoRoot, 'tests', 'calc.test.mjs'),
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/calc.mjs';\ntest('add adds numbers', () => { assert.equal(add(2, 3), 5); });\n",
    'utf8'
  );

  execFileSync('git', ['init', '-b', 'main'], { cwd: repoRoot });
  execFileSync('git', ['config', 'user.email', 'test@tunlink.local'], { cwd: repoRoot });
  execFileSync('git', ['config', 'user.name', 'TunLink Test'], { cwd: repoRoot });
  execFileSync('git', ['add', '-A'], { cwd: repoRoot });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repoRoot });

  return { repoRoot, dataDir };
}

test('PROTECTED_SELF_HEAL_RE blocks critical paths', () => {
  for (const p of ['data/secrets.json', '.env', 'keys/hub.pem', 'src/self-evolve.mjs', 'src/auth.mjs', 'src/secret-guard.mjs']) {
    assert.ok(PROTECTED_SELF_HEAL_RE.test(p), `Should match protected: ${p}`);
    assert.throws(() => safeRepoPath(p), /bảo vệ|không hợp lệ/i);
  }
});

test('createWorktreeToolkit provides grepSearch, readLines, applyExactEdit, and createRegressionTest', () => {
  const { repoRoot } = makeTempGitRepo();
  const tk = createWorktreeToolkit(repoRoot);
  const hits = tk.grepSearch('return a - b');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, 'src/calc.mjs');

  const lines = tk.readLines('src/calc.mjs', 1, 5);
  assert.ok(lines.content.includes('1: export function add'));

  const ed = tk.applyExactEdit('src/calc.mjs', 'return a - b;', 'return a + b;');
  assert.equal(ed.ok, true);
  assert.ok(fs.readFileSync(path.join(repoRoot, 'src', 'calc.mjs'), 'utf8').includes('return a + b;'));

  const rt = tk.createRegressionTest('tests/auto-fix.test.mjs', "import { test } from 'node:test'; test('ok', () => {});");
  assert.equal(rt.ok, true);
});

test('SelfEvolve v2 runs 3-round Test Gate in isolated Git worktree, supports Review Diff + Approve Merge', async () => {
  const { repoRoot, dataDir } = makeTempGitRepo();

  let patchCallCount = 0;
  const fakeSwarm = {
    async callNodeAi({ prompt }) {
      if (prompt.includes('"readFiles"')) {
        return { reply: JSON.stringify({ readFiles: ['src/calc.mjs'], hypothesis: 'Wrong operator' }) };
      }
      patchCallCount += 1;
      if (patchCallCount === 1) {
        // Round 1 produces a failing fix (returns a * b) + includes regression test
        return {
          reply: JSON.stringify({
            canFix: true,
            summary: 'Round 1 attempt',
            edits: [{ path: 'src/calc.mjs', find: 'return a - b;', replace: 'return a * b;' }],
            regressionTest: {
              path: 'tests/auto-calc.test.mjs',
              content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/calc.mjs';\ntest('regression add', () => { assert.equal(add(2, 3), 5); });\n"
            }
          })
        };
      }
      // Round 2 fixes it cleanly after seeing Round 1 test failure
      return {
        reply: JSON.stringify({
          canFix: true,
          summary: 'Fixed add(a, b) to use + operator',
          edits: [{ path: 'src/calc.mjs', find: 'return a * b;', replace: 'return a + b;' }]
        })
      };
    }
  };

  const mgr = new SelfEvolveManager({
    getConfig: () => ({ nodeId: 'hub', nodeName: 'Hub' }),
    swarm: fakeSwarm,
    dataDir,
    repoRoot
  });

  const issue = mgr.reportIssue({ kind: 'error', severity: 'high', source: 'user', title: 'add() subtracts instead of adding', fileHint: 'src/calc.mjs' });
  const res = await mgr.runSelfHealV2(issue.id, { mode: 'review', maxRounds: 3, autoPublish: false });

  assert.equal(res.ok, true);
  assert.equal(res.awaitingReview, true);
  assert.equal(res.issue.status, 'awaiting_review');
  assert.equal(patchCallCount, 2);

  // Main repo still untouched until review is approved!
  assert.ok(fs.readFileSync(path.join(repoRoot, 'src', 'calc.mjs'), 'utf8').includes('return a - b;'));

  const diffRes = mgr.getReviewDiff(issue.id);
  assert.ok(diffRes.diff.includes('return a + b;'));

  const merged = await mgr.approveReviewAndMerge(issue.id, { autoPublish: false });
  assert.equal(merged.ok, true);
  assert.ok(fs.readFileSync(path.join(repoRoot, 'src', 'calc.mjs'), 'utf8').includes('return a + b;'));
});

test('Canary Watchdog rolls back merge commit on health failure within 5 minutes and promotes after window', async () => {
  const { repoRoot, dataDir } = makeTempGitRepo();
  const fakeSwarm = {
    async callNodeAi({ prompt }) {
      if (prompt.includes('"readFiles"')) {
        return { reply: JSON.stringify({ readFiles: ['src/calc.mjs'], hypothesis: 'Bug' }) };
      }
      return {
        reply: JSON.stringify({
          canFix: true,
          summary: 'Fix add()',
          edits: [{ path: 'src/calc.mjs', find: 'return a - b;', replace: 'return a + b;' }],
          regressionTest: {
            path: 'tests/auto-canary.test.mjs',
            content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/calc.mjs';\ntest('canary add', () => { assert.equal(add(1, 2), 3); });\n"
          }
        })
      };
    }
  };

  const mgr = new SelfEvolveManager({
    getConfig: () => ({ nodeId: 'hub' }),
    swarm: fakeSwarm,
    dataDir,
    repoRoot
  });
  const issue = mgr.reportIssue({ kind: 'error', severity: 'high', title: 'Fix add in canary', fileHint: 'src/calc.mjs' });
  const cRes = await mgr.runSelfHealV2(issue.id, { mode: 'canary', autoPublish: false });
  assert.equal(cRes.ok, true);
  assert.ok(fs.readFileSync(path.join(repoRoot, 'src', 'calc.mjs'), 'utf8').includes('return a + b;'));

  // Simulate Watchdog failing health check 60s later -> auto-revert
  const wdFail = await evaluateCanaryWatchdog({ dataDir, repoRoot, healthOk: false, nowMs: Date.now() + 60_000 });
  assert.equal(wdFail.rolledBack, true);
  assert.equal(wdFail.status, 'rolled_back');
  assert.ok(fs.readFileSync(path.join(repoRoot, 'src', 'calc.mjs'), 'utf8').includes('return a - b;'));

  // Simulate healthy canary past 5 minutes -> promoted
  fs.writeFileSync(
    path.join(dataDir, 'evolve-canary.json'),
    JSON.stringify({ issueId: 'x', mergeCommit: '', startedAt: new Date(Date.now() - 360_000).toISOString(), windowMs: 300_000, status: 'monitoring' })
  );
  const wdOk = await evaluateCanaryWatchdog({ dataDir, repoRoot, healthOk: true, nowMs: Date.now() });
  assert.equal(wdOk.promoted, true);
  assert.equal(wdOk.status, 'promoted');
});

test('collectPriorityBacklog imports incidents, feedback forum upvotes, and learning dislike clusters sorted by priority', () => {
  const { repoRoot, dataDir } = makeTempGitRepo();
  const sigMgr = new LearningSignalsManager({ dataDir });
  sigMgr.recordInteraction({ messageId: 's1', taskCategory: 'code', model: 'qwen', userVote: 'down', userNote: 'Sai cú pháp' });
  sigMgr.recordInteraction({ messageId: 's2', taskCategory: 'code', model: 'qwen', userVote: 'down', userNote: 'Sai cú pháp' });

  const mgr = new SelfEvolveManager({ getConfig: () => ({}), dataDir, repoRoot });
  const out = mgr.collectPriorityBacklog({
    logAuditor: { listIncidents: () => [{ severity: 'critical', title: 'Uncaught exception in RPC', sample: 'TypeError' }] },
    feedbackForum: { listPosts: () => [{ category: 'ux', title: 'Thêm nút Copy nhanh', upvotes: 5 }] },
    learningSignals: sigMgr,
    minNegativeCount: 2
  });

  assert.equal(out.ok, true);
  assert.equal(out.imported, 3);
  assert.ok(out.backlog[0].priorityScore >= out.backlog[1].priorityScore);
});

test('resolveSelfEvolveAiTarget falls back from __auto__/auto-smart to local nodeId and local-ai', () => {
  assert.deepEqual(
    resolveSelfEvolveAiTarget({
      nodeId: 'node-679f1574',
      activeModel: 'qwen4:35b-a3b',
      leadAi: { nodeId: '__auto__', engine: 'auto-smart', model: '' }
    }),
    { targetNodeId: 'node-679f1574', engine: 'local-ai', model: 'qwen4:35b-a3b' }
  );
  assert.deepEqual(
    resolveSelfEvolveAiTarget({
      nodeId: 'hub',
      leadAi: { nodeId: 'worker-1', engine: 'external-api', model: 'gpt-4o-mini' }
    }),
    { targetNodeId: 'worker-1', engine: 'external-api', model: 'gpt-4o-mini' }
  );
});

test('SelfEvolve v2 targets deep lines (>400) via stack line & symbol grep and resolves __auto__ leadAi', async () => {
  const { repoRoot, dataDir } = makeTempGitRepo();
  const padding = Array.from({ length: 420 }, (_, i) => `// padding line ${i + 1}`).join('\n');
  fs.writeFileSync(
    path.join(repoRoot, 'src', 'big.mjs'),
    `${padding}\nexport function brokenDeepFn() {\n  return deepMissingVar + 1;\n}\n`,
    'utf8'
  );
  execFileSync('git', ['add', '-A'], { cwd: repoRoot });
  execFileSync('git', ['commit', '-m', 'add big file'], { cwd: repoRoot });

  const calls = [];
  let seenDeepContext = false;
  const fakeSwarm = {
    async callNodeAi(args) {
      calls.push(args);
      if (args.prompt.includes('"readFiles"')) {
        return { reply: JSON.stringify({ readFiles: ['src/big.mjs'], searchTerms: ['brokenDeepFn'], hypothesis: 'TDZ/undef' }) };
      }
      if (args.prompt.includes('deepMissingVar')) {
        seenDeepContext = true;
      }
      return {
        reply: JSON.stringify({
          canFix: true,
          summary: 'Define deepMissingVar default',
          edits: [{ path: 'src/big.mjs', find: 'return deepMissingVar + 1;', replace: 'const deepMissingVar = 41;\n  return deepMissingVar + 1;' }]
        })
      };
    }
  };

  const mgr = new SelfEvolveManager({
    getConfig: () => ({
      nodeId: 'node-local-gpu',
      activeModel: 'qwen4:35b-a3b',
      leadAi: { nodeId: '__auto__', engine: 'auto-smart', model: '' }
    }),
    swarm: fakeSwarm,
    dataDir,
    repoRoot
  });

  const issue = mgr.reportIssue({
    kind: 'error',
    severity: 'high',
    source: 'server',
    title: 'deepMissingVar is not defined',
    stack: 'ReferenceError: deepMissingVar is not defined\n    at brokenDeepFn (http://127.0.0.1:48788/src/big.mjs?v=123:423:3)',
    fileHint: 'src/big.mjs'
  });

  const tk = createWorktreeToolkit(repoRoot);
  const win = extractContextWindows(tk, 'src/big.mjs', issue);
  assert.ok(win.content.includes('deepMissingVar'));

  // Even when an earlier stack frame (line 15) appears alongside a deep error symbol (line 423),
  // priority windowing must retain the deep symbol & declaration/usage lines within a tight budget.
  const tightWin = extractContextWindows(
    tk,
    'src/big.mjs',
    {
      title: "Cannot access 'deepMissingVar' before initialization",
      stack: 'ReferenceError\n    at brokenDeepFn (src/big.mjs:423:3)\n    at earlyCaller (src/big.mjs:15:1)'
    },
    null,
    140
  );
  assert.ok(tightWin.content.includes('deepMissingVar'), 'deep error symbol should not be starved by early stack line');

  // Unquoted camelCase function names mentioned in detail (e.g. brokenDeepFn) must also be grepped
  const camelWin = extractContextWindows(
    tk,
    'src/big.mjs',
    { title: 'Fix brokenDeepFn', detail: 'Use brokenDeepFn when handling errors' },
    null,
    120
  );
  assert.ok(camelWin.content.includes('brokenDeepFn'), 'camelCase symbol in detail should be captured');

  const res = await mgr.runSelfHealV2(issue.id, { mode: 'review', autoPublish: false });
  assert.equal(res.ok, true);
  assert.equal(seenDeepContext, true);
  assert.ok(calls.length >= 2);
  assert.equal(calls[0].targetNodeId, 'node-local-gpu');
  assert.equal(calls[0].engine, 'local-ai');
  assert.equal(calls[0].model, 'qwen4:35b-a3b');
});

test('SelfEvolve v2 does not abort Round 1 when an edit has empty find (recovers in Round 2)', async () => {
  const { repoRoot, dataDir } = makeTempGitRepo();
  let patchRound = 0;
  const fakeSwarm = {
    async callNodeAi({ prompt }) {
      if (prompt.includes('"readFiles"')) {
        return { reply: JSON.stringify({ readFiles: ['src/calc.mjs'], hypothesis: 'Wrong operator' }) };
      }
      patchRound += 1;
      if (patchRound === 1) {
        return {
          reply: JSON.stringify({
            canFix: true,
            summary: 'Round 1 empty find',
            edits: [{ path: 'src/calc.mjs', find: '', replace: 'export function add(a,b){return a+b;}' }]
          })
        };
      }
      return {
        reply: JSON.stringify({
          canFix: true,
          summary: 'Round 2 valid find/replace',
          edits: [{ path: 'src/calc.mjs', find: 'return a - b;', replace: 'return a + b;' }]
        })
      };
    }
  };
  const mgr = new SelfEvolveManager({
    getConfig: () => ({ nodeId: 'hub' }),
    swarm: fakeSwarm,
    dataDir,
    repoRoot
  });
  const issue = mgr.reportIssue({ kind: 'error', severity: 'high', title: 'add broken', fileHint: 'src/calc.mjs' });
  const res = await mgr.runSelfHealV2(issue.id, { mode: 'review', maxRounds: 3, autoPublish: false });
  assert.equal(res.ok, true);
  assert.equal(patchRound, 2);
});

test('SelfEvolve v2 includes scripts/ in tree and passes AbortSignal timeout per AI call', async () => {
  const { repoRoot, dataDir } = makeTempGitRepo();
  fs.mkdirSync(path.join(repoRoot, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'scripts', 'helper.mjs'), 'export const val = 1 - 1;\n', 'utf8');
  execFileSync('git', ['add', 'scripts/helper.mjs'], { cwd: repoRoot });
  execFileSync('git', ['commit', '-m', 'add script'], { cwd: repoRoot });

  let sawScriptInLocate = false;
  let signalsCount = 0;
  let roundCount = 0;
  const fakeSwarm = {
    async callNodeAi({ prompt, signal }) {
      assert.ok(signal instanceof AbortSignal, 'callNodeAi must receive AbortSignal');
      signalsCount += 1;
      if (prompt.includes('"readFiles"')) {
        sawScriptInLocate = prompt.includes('scripts/helper.mjs');
        return { reply: JSON.stringify({ readFiles: ['scripts/helper.mjs'], hypothesis: 'val is 0' }) };
      }
      roundCount += 1;
      if (roundCount === 1) {
        const err = new Error('The operation timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      return {
        reply: JSON.stringify({
          canFix: true,
          summary: 'Fix script value',
          edits: [{ path: 'scripts/helper.mjs', find: 'export const val = 1 - 1;', replace: 'export const val = 1 + 1;' }]
        })
      };
    }
  };
  const mgr = new SelfEvolveManager({
    getConfig: () => ({ nodeId: 'hub' }),
    swarm: fakeSwarm,
    dataDir,
    repoRoot
  });
  const issue = mgr.reportIssue({ kind: 'bug', severity: 'medium', title: 'fix script val', fileHint: 'scripts/helper.mjs' });
  const res = await mgr.runSelfHealV2(issue.id, { mode: 'review', maxRounds: 3, autoPublish: false });
  assert.equal(res.ok, true);
  assert.equal(sawScriptInLocate, true);
  assert.equal(signalsCount, 3);
  assert.equal(roundCount, 2);
});

test('SelfEvolve v2 exposes modified regression test in round 2 context and allows test-only repair', async () => {
  const { repoRoot, dataDir } = makeTempGitRepo();
  let roundCount = 0;
  let round2SawBrokenTest = false;
  const fakeSwarm = {
    async callNodeAi({ prompt }) {
      if (prompt.includes('"readFiles"')) {
        return { reply: JSON.stringify({ readFiles: ['src/calc.mjs'], hypothesis: 'wrong op' }) };
      }
      roundCount += 1;
      if (roundCount === 1) {
        return {
          reply: JSON.stringify({
            canFix: true,
            summary: 'Fix calc and add broken test',
            edits: [{ path: 'src/calc.mjs', find: 'return a - b;', replace: 'return a + b;' }],
            regressionTest: {
              path: 'tests/auto-calc-round2.test.mjs',
              content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('broken', () => { assert.equal(1, 2); });\n"
            }
          })
        };
      }
      round2SawBrokenTest = prompt.includes('tests/auto-calc-round2.test.mjs') && prompt.includes('assert.equal(1, 2)');
      return {
        reply: JSON.stringify({
          canFix: true,
          summary: 'Fix regressionTest only in round 2',
          edits: [],
          regressionTest: {
            path: 'tests/auto-calc-round2.test.mjs',
            content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../src/calc.mjs';\ntest('fixed', () => { assert.equal(add(1, 2), 3); });\n"
          }
        })
      };
    }
  };
  const mgr = new SelfEvolveManager({
    getConfig: () => ({ nodeId: 'hub' }),
    swarm: fakeSwarm,
    dataDir,
    repoRoot
  });
  const issue = mgr.reportIssue({ kind: 'bug', severity: 'high', title: 'fix add op', fileHint: 'src/calc.mjs' });
  const res = await mgr.runSelfHealV2(issue.id, { mode: 'review', maxRounds: 3, autoPublish: false });
  assert.equal(res.ok, true);
  assert.equal(roundCount, 2);
  assert.equal(round2SawBrokenTest, true);
});
