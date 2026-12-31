import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  computeIssueFingerprint,
  scanStaticUiIssues,
  ProjectHealQueue,
  HEAL_QUEUE_FILENAME,
  isInfraFailureReason
} from '../src/evolution/index.mjs';
import { handleOvernightDailyRoutes } from '../src/routes/overnight-daily-routes.mjs';
import { DailyTaskManager } from '../src/daily-tasks.mjs';

function makeTmpDir(prefix = 'tunlink-heal-q-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function makeIssue(overrides = {}) {
  const base = {
    priority: 'P1',
    category: 'ui_static',
    file: 'public/index.html',
    line: 10,
    symbol: 'sym',
    message: 'Sample issue',
    ...overrides
  };
  return { ...base, fingerprint: base.fingerprint || computeIssueFingerprint(base) };
}

function makeMockMatrix() {
  const begun = [];
  const ended = [];
  return {
    begun,
    ended,
    beginFlow(payload) {
      const id = `flow-${begun.length + 1}`;
      begun.push({ id, ...payload });
      return id;
    },
    endFlow(id, payload) {
      ended.push({ id, ...payload });
    }
  };
}

function makeMockRes() {
  return {
    statusCode: 0,
    body: null,
    setHeader() {},
    end(str) { this.body = str ? JSON.parse(str) : null; }
  };
}

test('scanStaticUiIssues detects empty <select> and dead <button>, skips wired elements, and dedupes fingerprints', () => {
  const dir = makeTmpDir('tunlink-scan-');
  const dataDir = makeTmpDir('tunlink-data-');
  try {
    writeFiles(dir, {
      'index.html': `
        <select id="empty-sel"></select>
        <select id="wired-sel"></select>
        <select id="static-sel"><option value="a">A</option></select>
        <button data-action="ghost-act">Ghost</button>
        <button data-action="live-act">Live</button>
        <button id="dead-btn">Dead</button>
        <button id="live-btn">Live</button>
        <button id="submit-btn" type="submit">Submit</button>
        <button id="inline-btn" onclick="doThing()">Inline</button>
      `,
      'app.js': `
        function doThing() {}
        document.getElementById('wired-sel').innerHTML = '<option>1</option>';
        document.getElementById('live-btn').addEventListener('click', doThing);
        document.querySelector('[data-action="live-act"]')?.addEventListener('click', doThing);
      `
    });
    const issues = scanStaticUiIssues(dir);
    const symbols = issues.map((i) => i.symbol);
    assert.ok(symbols.includes('empty-sel'), 'should detect empty <select id="empty-sel">');
    assert.ok(symbols.includes('ghost-act'), 'should detect dead data-action="ghost-act"');
    assert.ok(symbols.includes('dead-btn'), 'should detect dead button id="dead-btn"');
    assert.ok(!symbols.includes('wired-sel'), 'should skip JS-wired select');
    assert.ok(!symbols.includes('static-sel'), 'should skip select with <option>');
    assert.ok(!symbols.includes('live-act'), 'should skip JS-wired data-action');
    assert.ok(!symbols.includes('live-btn'), 'should skip JS-wired button id');
    assert.ok(!symbols.includes('submit-btn'), 'should skip type="submit" button');
    assert.ok(!symbols.includes('inline-btn'), 'should skip onclick button');
    assert.ok(issues.every((i) => typeof i.fingerprint === 'string' && i.fingerprint.length === 16));

    const queue = new ProjectHealQueue({ dataDir, selfHealer: { listProposals: () => ({ proposals: [] }) } });
    const first = queue.rescanProject(dir, { runTests: false });
    const second = queue.rescanProject(dir, { runTests: false });
    assert.equal(first.ok, true);
    assert.equal(first.added, 3);
    assert.equal(second.added, 0, 'repeated rescan must dedupe by fingerprint');
    assert.ok(fs.existsSync(path.join(dataDir, HEAL_QUEUE_FILENAME)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('continuous loop auto-advances across 3 issues to QUEUE_EMPTY and emits [Self-Heal X/Y] Live Activity Strip flow', async () => {
  const projDir = makeTmpDir('tunlink-proj-');
  const dataDir = makeTmpDir('tunlink-data-');
  try {
    const issues = [
      makeIssue({ file: 'a.js', line: 1, symbol: 'a', message: 'Issue A' }),
      makeIssue({ file: 'b.js', line: 2, symbol: 'b', message: 'Issue B' }),
      makeIssue({ file: 'c.js', line: 3, symbol: 'c', message: 'Issue C' })
    ];
    const proposals = [];
    const matrix = makeMockMatrix();
    const selfHealer = {
      listProposals: () => ({ proposals: proposals.filter((p) => p.status === 'pending') }),
      async runSelfHealForProject({ projectPath, targetIssue }) {
        const proposal = {
          id: `bp-${proposals.length + 1}`,
          status: 'pending',
          projectPath,
          branch: `ai-nightly/fix-${targetIssue.symbol}`,
          issueFingerprint: targetIssue.fingerprint
        };
        proposals.push(proposal);
        return { ok: true, proposal };
      }
    };
    const queue = new ProjectHealQueue({
      dataDir,
      selfHealer,
      auditFn: () => ({ issues }),
      matrix,
      getConfig: () => ({ nodeId: 'hub-1', nodeName: 'Hub' }),
      getLinkedNodes: () => [{ nodeId: 'mac-1', name: 'Tungs-Mac-Mini.local' }]
    });
    const out = await queue.startContinuous({ projectPath: projDir, preferredNodeIds: ['mac-1'], cooldownMs: 0 });
    assert.equal(out.ok, true);
    assert.equal(out.stopReason, 'QUEUE_EMPTY');
    assert.equal(out.proposed, 3);
    assert.equal(out.skipped, 0);
    assert.equal(out.counts.proposed, 3);
    assert.equal(out.counts.pending, 0);
    assert.equal(matrix.begun.length, 3);
    assert.equal(matrix.ended.length, 3);
    assert.equal(matrix.begun[0].sourceType, 'daily_task');
    assert.match(matrix.begun[0].taskLabel, /\[Self-Heal 1\/3\]/);
    assert.match(matrix.begun[2].taskLabel, /\[Self-Heal 3\/3\]/);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('2-strike code failure marks item skipped without halting remaining pipeline items', async () => {
  const projDir = makeTmpDir('tunlink-proj-');
  const dataDir = makeTmpDir('tunlink-data-');
  try {
    const issues = [
      makeIssue({ priority: 'P0', file: 'bad.js', symbol: 'bad', message: 'Unfixable bug' }),
      makeIssue({ priority: 'P1', file: 'good.js', symbol: 'good', message: 'Fixable bug' })
    ];
    const proposals = [];
    let badCalls = 0;
    const selfHealer = {
      listProposals: () => ({ proposals }),
      async runSelfHealForProject({ projectPath, targetIssue }) {
        if (targetIssue.symbol === 'bad') {
          badCalls += 1;
          return { ok: false, rolledBack: true, reason: 'VERIFY_FAILED' };
        }
        const proposal = { id: 'bp-good', status: 'pending', projectPath, branch: 'ai-nightly/good', issueFingerprint: targetIssue.fingerprint };
        proposals.push(proposal);
        return { ok: true, proposal };
      }
    };
    const queue = new ProjectHealQueue({ dataDir, selfHealer, auditFn: () => ({ issues }) });
    const out = await queue.startContinuous({ projectPath: projDir, cooldownMs: 0, maxRetries: 2 });
    assert.equal(badCalls, 2);
    assert.equal(out.stopReason, 'QUEUE_EMPTY');
    assert.equal(out.skipped, 1);
    assert.equal(out.proposed, 1);
    const badItem = queue.getQueueStatus({ projectPath: projDir }).items.find((i) => i.issue.symbol === 'bad');
    assert.equal(badItem.status, 'skipped');
    assert.equal(badItem.attempts, 2);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('circuit breakers stop cleanly on maxPendingProposals and 3 consecutive infra failures', async () => {
  const projDir = makeTmpDir('tunlink-proj-');
  const dataDir1 = makeTmpDir('tunlink-data1-');
  const dataDir2 = makeTmpDir('tunlink-data2-');
  try {
    assert.equal(isInfraFailureReason('ALL_PREFERRED_NODES_FAILED'), true);
    assert.equal(isInfraFailureReason('VERIFY_FAILED'), false);

    // 1. maxPendingProposals breaker
    const issues = [1, 2, 3, 4].map((n) => makeIssue({ file: `f${n}.js`, symbol: `s${n}`, message: `Bug ${n}` }));
    const proposals = [];
    const healer1 = {
      listProposals: () => ({ proposals }),
      async runSelfHealForProject({ projectPath, targetIssue }) {
        const proposal = { id: `bp-${proposals.length + 1}`, status: 'pending', projectPath, branch: `ai-nightly/${targetIssue.symbol}`, issueFingerprint: targetIssue.fingerprint };
        proposals.push(proposal);
        return { ok: true, proposal };
      }
    };
    const q1 = new ProjectHealQueue({ dataDir: dataDir1, selfHealer: healer1, auditFn: () => ({ issues }) });
    const out1 = await q1.startContinuous({ projectPath: projDir, cooldownMs: 0, maxPendingProposals: 2 });
    assert.equal(out1.stopReason, 'MAX_PENDING_PROPOSALS_REACHED');
    assert.equal(out1.proposed, 2);
    assert.equal(out1.counts.pending, 2);

    // 2. Infra failure breaker (does NOT mark item skipped)
    let infraCalls = 0;
    const healer2 = {
      listProposals: () => ({ proposals: [] }),
      async runSelfHealForProject() {
        infraCalls += 1;
        return { ok: false, reason: 'ALL_PREFERRED_NODES_FAILED' };
      }
    };
    const q2 = new ProjectHealQueue({ dataDir: dataDir2, selfHealer: healer2, auditFn: () => ({ issues }) });
    const out2 = await q2.startContinuous({ projectPath: projDir, cooldownMs: 0, infraFailLimit: 3 });
    assert.equal(infraCalls, 3);
    assert.equal(out2.stopReason, 'INFRA_CIRCUIT_BREAKER');
    assert.equal(out2.counts.skipped, 0);
    assert.equal(out2.counts.pending, 4);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir1, { recursive: true, force: true });
    fs.rmSync(dataDir2, { recursive: true, force: true });
  }
});

test('pause() aborts cooldown immediately and stops loop with PAUSED_BY_USER', async () => {
  const projDir = makeTmpDir('tunlink-proj-');
  const dataDir = makeTmpDir('tunlink-data-');
  try {
    const issues = [
      makeIssue({ file: 'one.js', symbol: 'one', message: 'First issue' }),
      makeIssue({ file: 'two.js', symbol: 'two', message: 'Second issue' })
    ];
    let queue;
    const healer = {
      listProposals: () => ({ proposals: [] }),
      async runSelfHealForProject({ projectPath, targetIssue }) {
        setTimeout(() => queue.pause(), 20);
        return { ok: true, proposal: { id: 'bp-1', status: 'pending', projectPath, branch: `ai-nightly/${targetIssue.symbol}`, issueFingerprint: targetIssue.fingerprint } };
      }
    };
    queue = new ProjectHealQueue({ dataDir, selfHealer: healer, auditFn: () => ({ issues }) });
    const startedAt = Date.now();
    const out = await queue.startContinuous({ projectPath: projDir, cooldownMs: 30_000 });
    const elapsedMs = Date.now() - startedAt;
    assert.equal(out.stopReason, 'PAUSED_BY_USER');
    assert.equal(out.proposed, 1);
    assert.ok(elapsedMs < 2000, `pause() should abort cooldown quickly (took ${elapsedMs}ms)`);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('HTTP heal-queue routes work end-to-end and default DailyTaskManager does not create TunLink self-heal task', async () => {
  const projDir = makeTmpDir('tunlink-proj-');
  const dataDir = makeTmpDir('tunlink-data-');
  try {
    const issues = [makeIssue({ file: 'x.js', symbol: 'x', message: 'Route test issue' })];
    const proposals = [];
    const selfHealer = {
      listProposals: () => ({ proposals }),
      async runSelfHealForProject({ projectPath, targetIssue }) {
        const proposal = { id: 'bp-r1', status: 'pending', projectPath, branch: 'ai-nightly/x', issueFingerprint: targetIssue.fingerprint };
        proposals.push(proposal);
        return { ok: true, proposal };
      }
    };
    const projectHealQueue = new ProjectHealQueue({ dataDir, selfHealer, auditFn: () => ({ issues }) });
    const callRoute = async (method, pathname, body = null, query = '') => {
      const res = makeMockRes();
      const handled = await handleOvernightDailyRoutes(
        { method, headers: {} },
        res,
        {
          phase: 'auth',
          pathname,
          url: new URL(`http://127.0.0.1:48788${pathname}${query}`),
          projectSelfHealer: selfHealer,
          projectHealQueue,
          readJsonBody: async () => body || {},
          sendJson: (r, code, data) => { r.statusCode = code; r.body = data; }
        }
      );
      assert.equal(handled, true);
      return res;
    };

    const r1 = await callRoute('POST', '/api/evolution/heal-queue/rescan', { projectPath: projDir, runTests: false });
    assert.equal(r1.statusCode, 200);
    assert.equal(r1.body.added, 1);

    const r2 = await callRoute('GET', '/api/evolution/heal-queue', null, `?projectPath=${encodeURIComponent(projDir)}`);
    assert.equal(r2.statusCode, 200);
    assert.equal(r2.body.counts.pending, 1);

    const r3 = await callRoute('POST', '/api/evolution/heal-queue/start', { projectPath: projDir, cooldownMs: 0, awaitCompletion: true, rescanFirst: false });
    assert.equal(r3.statusCode, 200);
    assert.equal(r3.body.stopReason, 'QUEUE_EMPTY');
    assert.equal(r3.body.proposed, 1);

    const r4 = await callRoute('POST', '/api/evolution/heal-queue/pause', {});
    assert.equal(r4.statusCode, 200);
    assert.equal(r4.body.paused, true);

    // Ensure regular users do NOT get a hardcoded TunLink self-heal Daily Task
    const dm = new DailyTaskManager({ storagePath: path.join(dataDir, 'daily-tasks.json'), getConfig: () => ({}), getLinkedNodes: () => [] });
    const hasHardcoded = dm.state.tasks.some((t) => t.systemAction === 'project_self_heal' || t.id === 'dt-tunlink-local-project-heal');
    assert.equal(hasHardcoded, false);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

import { execFileSync } from 'node:child_process';
import { validateAutoReleaseSafety, autoReleaseMergedProject } from '../src/evolution/index.mjs';
import { scoreNodeForDailyOrchestration } from '../src/daily-tasks.mjs';
import { evaluateForceDelegateGuard } from '../src/routing/force-delegate-guard.mjs';

test('dual-Mac round-robin rotates preferredNodeIds and autoPublish merges+releases+marks done', async () => {
  const projDir = makeTmpDir('tunlink-rr-');
  const dataDir = makeTmpDir('tunlink-rr-data-');
  try {
    const issues = [
      makeIssue({ file: 'a.js', symbol: 'a', message: 'Bug A' }),
      makeIssue({ file: 'b.js', symbol: 'b', message: 'Bug B' }),
      makeIssue({ file: 'c.js', symbol: 'c', message: 'Bug C' })
    ];
    const seenPrimary = [];
    const releasedBranches = [];
    const proposals = [];
    const selfHealer = {
      listProposals: () => ({ proposals: proposals.filter((p) => p.status === 'pending') }),
      async runSelfHealForProject({ projectPath, preferredNodeIds, targetIssue }) {
        seenPrimary.push(preferredNodeIds[0]);
        const proposal = {
          id: `bp-${proposals.length + 1}`,
          status: 'pending',
          projectPath,
          branch: `ai-nightly/${targetIssue.symbol}`,
          baseBranch: 'main',
          changedFiles: ['public/app.js'],
          issueFingerprint: targetIssue.fingerprint
        };
        proposals.push(proposal);
        return { ok: true, proposal };
      },
      async approveBranch(id) {
        const p = proposals.find((x) => x.id === id);
        if (p) p.status = 'approved';
        return { ok: true, merged: true, proposal: p };
      }
    };
    const queue = new ProjectHealQueue({
      dataDir,
      selfHealer,
      auditFn: () => ({ issues }),
      canAutoPublish: () => true,
      autoReleaseFn: async ({ proposal }) => {
        releasedBranches.push(proposal.branch);
        return { ok: true, released: true, pushed: true, version: `5.25.${405 + releasedBranches.length}` };
      }
    });
    const out = await queue.startContinuous({
      projectPath: projDir,
      preferredNodeIds: ['node-mac-tung', 'node-mac-quang'],
      cooldownMs: 0,
      maxPendingProposals: 1,
      autoPublish: true
    });
    assert.deepEqual(seenPrimary, ['node-mac-tung', 'node-mac-quang', 'node-mac-tung']);
    assert.equal(out.stopReason, 'QUEUE_EMPTY');
    assert.equal(out.released, 3);
    assert.equal(out.counts.done, 3);
    assert.equal(releasedBranches.length, 3);
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('validateAutoReleaseSafety blocks Layer 1 and secrets; autoReleaseMergedProject commits+pushes or rolls back', async () => {
  assert.equal(validateAutoReleaseSafety(['src/auth.mjs']).ok, false);
  assert.equal(validateAutoReleaseSafety(['data/daily-tasks.json']).ok, false);
  assert.equal(validateAutoReleaseSafety(['.env.local']).ok, false);
  assert.equal(validateAutoReleaseSafety(['public/app.js', 'src/evolution/x.mjs']).ok, true);

  const repo = makeTmpDir('tunlink-rel-');
  try {
    writeFiles(repo, {
      'package.json': JSON.stringify({ name: 'demo', version: '1.0.0' }, null, 2),
      'scripts/bump-version.mjs': `import fs from 'node:fs'; const p = JSON.parse(fs.readFileSync('package.json','utf8')); p.version = '1.0.1'; fs.writeFileSync('package.json', JSON.stringify(p, null, 2));`
    });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' });
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' });

    const failRel = await autoReleaseMergedProject({
      projectPath: repo,
      proposal: { changedFiles: ['public/app.js'], summary: 'bad bump' },
      pushRemote: '',
      runVerifyFn: async () => ({ ok: false, output: 'boom' })
    });
    assert.equal(failRel.ok, false);
    assert.equal(failRel.rolledBack, true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')).version, '1.0.0');

    const okRel = await autoReleaseMergedProject({
      projectPath: repo,
      proposal: { changedFiles: ['public/app.js'], summary: 'good fix' },
      pushRemote: '',
      runVerifyFn: async () => ({ ok: true, output: 'OK' })
    });
    assert.equal(okRel.ok, true);
    assert.equal(okRel.version, '1.0.1');
    const lastMsg = execFileSync('git', ['log', '-1', '--pretty=%s'], { cwd: repo, encoding: 'utf8' }).trim();
    assert.match(lastMsg, /^v1\.0\.1: auto-heal/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('Mac Mini Splash 35B scores above ubuntu24 Ollama 3B and self-evolve directive avoids status-dump hijack', () => {
  const mac = {
    nodeId: 'node-mac-f6ad990df4',
    nodeName: 'Tungs-Mac-Mini.local',
    platform: 'darwin',
    online: true,
    splashAvailable: true,
    ollamaAvailable: false,
    models: ['mlx-community/Qwen4-35B-A3B-4bit'],
    vramGb: 24,
    ramGb: 32
  };
  const ub24 = {
    nodeId: 'node-9888bc6c',
    nodeName: 'tungstalker-ubuntu24',
    platform: 'linux',
    online: true,
    splashAvailable: false,
    ollamaAvailable: true,
    models: ['qwen2.5-coder:3b'],
    vramGb: 4,
    ramGb: 11.1
  };
  const macScore = scoreNodeForDailyOrchestration(mac);
  const ubScore = scoreNodeForDailyOrchestration(ub24);
  assert.equal(macScore.engine, 'splash');
  assert.ok(macScore.score > ubScore.score, `Mac Mini (${macScore.score}) must outrank ubuntu24 (${ubScore.score})`);

  const execGuard = evaluateForceDelegateGuard('Tự tiến hóa TunLink toàn diện khi Swarm rảnh và tự sửa lỗi', { roster: [mac, ub24] });
  assert.equal(execGuard.forceDelegate, false);

  const statusGuard = evaluateForceDelegateGuard('Kiểm tra thực tế trạng thái tự tối ưu và các Daily Task đang chạy trên cụm', { roster: [mac, ub24] });
  assert.equal(statusGuard.forceDelegate, true);
});

test('server.mjs auth route gate whitelists /api/evolution/, /api/daily-tasks/, and /api/custom-modules', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src', 'server.mjs'), 'utf8');
  assert.ok(src.includes("pathname.startsWith('/api/evolution/')"), 'missing /api/evolution/ in auth route gate');
  assert.ok(src.includes("pathname.startsWith('/api/daily-tasks/')"), 'missing /api/daily-tasks/ in auth route gate');
  assert.ok(src.includes("pathname === '/api/custom-modules'"), 'missing /api/custom-modules in auth route gate');
  assert.ok(src.includes("pathname.startsWith('/api/custom-modules/')"), 'missing /api/custom-modules/ in auth route gate');
});
