import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  scanStaticUiIssues,
  scanWindowsShellBugs,
  auditProject,
  pickTopReliableIssue,
  ProjectSelfHealer,
  BRANCH_PROPOSALS_FILENAME
} from '../src/evolution/index.mjs';
import { DailyTaskManager, ensureBuiltInDailyTasks } from '../src/daily-tasks.mjs';
import { handleOvernightDailyRoutes } from '../src/routes/overnight-daily-routes.mjs';

function makeTmpDir(prefix = 'tunlink-proj-heal-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeRel(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function initGit(dir) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.com');
  git('add', '.');
  git('commit', '-m', 'init');
  return git;
}

describe('project-audit-scanner (generic, non-TunLink)', () => {
  it('detects P0 JS syntax error, P1 missing getElementById, P1 undeclared onclick, P1 unbalanced CSS, and P1 Windows shell bug', () => {
    const dir = makeTmpDir();
    try {
      writeRel(dir, 'package.json', JSON.stringify({ name: 'sample-web-app', scripts: { start: 'node app.js' } }));
      writeRel(dir, 'index.html', '<html><body><div id="app"></div><button onclick="missingHandler()">Go</button><script src="app.js"></script></body></html>');
      writeRel(dir, 'app.js', 'function broken( {\nconst el = document.getElementById("ghost-id");\n');
      writeRel(dir, 'style.css', '.box { color: red;\n');
      writeRel(dir, 'start.bat', '@echo off\nnode app.js 2>/dev/null\nnode app.js | head -n 5\n');

      const audit = auditProject(dir, { runTests: true });
      assert.equal(audit.ok, false);
      assert.equal(audit.features.hasBoundariesScript, false);
      assert.ok(audit.summary.p0 >= 1);
      assert.ok(audit.summary.p1 >= 4);

      const ui = scanStaticUiIssues(dir);
      assert.ok(ui.some((i) => i.category === 'ui_static' && i.symbol === 'ghost-id'));
      assert.ok(ui.some((i) => i.category === 'ui_static' && i.symbol === 'missingHandler'));
      assert.ok(ui.some((i) => i.category === 'css_syntax' && i.file === 'style.css'));

      const win = scanWindowsShellBugs(dir);
      assert.ok(win.length >= 2);
      assert.ok(win.every((i) => i.priority === 'P1' && i.category === 'windows_shell_syntax'));

      const top = pickTopReliableIssue(audit.issues);
      assert.equal(top.priority, 'P0');
      assert.equal(top.file, 'app.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ProjectSelfHealer lifecycle & HTTP routes', () => {
  let repoDir;
  let dataDir;
  let git;

  beforeEach(() => {
    repoDir = makeTmpDir('tunlink-heal-repo-');
    dataDir = makeTmpDir('tunlink-heal-data-');
    writeRel(repoDir, 'package.json', JSON.stringify({ name: 'demo-app', version: '1.0.0' }));
    writeRel(repoDir, 'src/math.mjs', 'export function add(a, b) { return a - b;\n');
    git = initGit(repoDir);
  });

  afterEach(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('fixes top issue on isolated ai-nightly/<ts>-<slug> branch, switches back to main, and supports 1-click approve/reject', async () => {
    const healer = new ProjectSelfHealer({ dataDir });
    const steps = [
      { action: 'replace_in_file', args: { path: 'src/math.mjs', target: 'return a - b;', replacement: 'return a + b; }' } },
      { action: 'done', summary: 'Fixed missing brace and operator' }
    ];
    let idx = 0;
    const res = await healer.runSelfHealForProject({
      projectPath: repoDir,
      preferredNodeIds: ['node-mac-1', 'node-mac-2'],
      callModelFn: async () => steps[idx++],
      runVerifyFn: async () => ({ ok: true, boundariesOk: true, smokeOk: true, testsOk: true, output: 'PASS' })
    });

    assert.equal(res.ok, true);
    assert.equal(res.rolledBack, false);
    assert.match(res.proposal.branch, /^ai-nightly\/\d{8}-\d{6}-[a-z0-9-]+-[0-9a-f]{4}$/);
    assert.equal(res.proposal.status, 'pending');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    assert.ok(fs.existsSync(path.join(dataDir, BRANCH_PROPOSALS_FILENAME)));

    // Approve via HTTP route
    const invokeRoute = async (method, pathname, body = {}) => {
      let statusCode = 0;
      let payload = null;
      const url = new URL(`http://127.0.0.1${pathname}`);
      await handleOvernightDailyRoutes(
        { method, headers: {} },
        {},
        {
          phase: 'auth',
          pathname: url.pathname,
          url,
          projectSelfHealer: healer,
          readJsonBody: async () => body,
          sendJson: (_res, code, data) => { statusCode = code; payload = data; }
        }
      );
      return { statusCode, payload };
    };

    const listRes = await invokeRoute('GET', '/api/evolution/branch-proposals?status=pending');
    assert.equal(listRes.statusCode, 200);
    assert.equal(listRes.payload.proposals.length, 1);

    const appRes = await invokeRoute('POST', '/api/evolution/approve-branch', { id: res.proposal.id });
    assert.equal(appRes.statusCode, 200);
    assert.equal(appRes.payload.merged, true);
    assert.equal(appRes.payload.proposal.status, 'approved');
    assert.match(fs.readFileSync(path.join(repoDir, 'src/math.mjs'), 'utf8'), /return a \+ b; \}/);
    assert.equal(git('branch', '--list', res.proposal.branch).trim(), '');

    // Reject flow on a second proposal
    writeRel(repoDir, 'src/bad.mjs', 'export const x = (\n');
    git('add', '.');
    git('commit', '-m', 'add bad');
    let j = 0;
    const steps2 = [
      { action: 'replace_in_file', args: { path: 'src/bad.mjs', target: 'export const x = (', replacement: 'export const x = 1;' } },
      { action: 'done', summary: 'Fixed bad.mjs' }
    ];
    const res2 = await healer.runSelfHealForProject({
      projectPath: repoDir,
      callModelFn: async () => steps2[j++],
      runVerifyFn: async () => ({ ok: true, boundariesOk: true, smokeOk: true, testsOk: true, output: 'PASS' })
    });
    assert.equal(res2.ok, true);
    const rejRes = await invokeRoute('POST', '/api/evolution/reject-branch', { id: res2.proposal.id, reason: 'skip' });
    assert.equal(rejRes.statusCode, 200);
    assert.equal(rejRes.payload.rejected, true);
    assert.equal(rejRes.payload.proposal.status, 'rejected');
    assert.equal(git('branch', '--list', res2.proposal.branch).trim(), '');
  });

  it('auto-rolls back and deletes temp branch when post-fix verification fails', async () => {
    const healer = new ProjectSelfHealer({ dataDir });
    let idx = 0;
    const steps = [
      { action: 'replace_in_file', args: { path: 'src/math.mjs', target: 'return a - b;', replacement: 'return a * b;' } },
      { action: 'done', summary: 'Bad fix' }
    ];
    const res = await healer.runSelfHealForProject({
      projectPath: repoDir,
      callModelFn: async () => steps[idx++],
      runVerifyFn: async () => ({ ok: false, boundariesOk: false, smokeOk: true, testsOk: false, output: 'FAIL' })
    });
    assert.equal(res.ok, false);
    assert.equal(res.rolledBack, true);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    assert.equal(fs.readFileSync(path.join(repoDir, 'src/math.mjs'), 'utf8'), 'export function add(a, b) { return a - b;\n');
    assert.equal(healer.listProposals().proposals.length, 0);
  });
});

describe('DailyTaskManager generic self-heal default safety', () => {
  it('never auto-creates or enables a TunLink self-evolution task for default users, and delegates project_self_heal with preferredNodeIds', async () => {
    const dir = makeTmpDir('tunlink-dt-heal-');
    try {
      const storagePath = path.join(dir, 'daily-tasks.json');
      const calls = [];
      const mockHealer = {
        async runSelfHealForProject(args) {
          calls.push(args);
          return {
            ok: true,
            proposal: { branch: 'ai-nightly/20261231-080000-test-ab12' },
            issue: { priority: 'P1', file: 'index.html' }
          };
        }
      };

      const built = ensureBuiltInDailyTasks([], new Date().toISOString());
      assert.equal(built.tasks.some((t) => t.id === 'dt-tunlink-self-evolve-idle'), false);
      const ov = built.tasks.find((t) => t.id === 'dt-overnight-evolver');
      assert.equal(ov.enabled, false);

      const mgr = new DailyTaskManager({ storagePath, projectSelfHealer: mockHealer });
      assert.equal(mgr.state.tasks.some((t) => t.id === 'dt-tunlink-self-evolve-idle'), false);
      assert.equal(mgr.state.tasks.find((t) => t.id === 'dt-overnight-evolver').enabled, false);

      const task = mgr.saveTask({
        title: 'Audit My Web App',
        prompt: 'Audit and fix issues safely',
        scope: 'project',
        projectId: 'my-web-app',
        projectName: 'My Web App',
        projectPath: '/tmp/my-web-app',
        systemAction: 'project_self_heal',
        preferredNodeIds: ['node-mac-f6ad990df4', 'node-mac-19eccb934e']
      });
      assert.equal(task.systemAction, 'project_self_heal');

      const out = await mgr.executeTask(task, { triggerType: 'manual' });
      assert.equal(out.ok, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].projectPath, '/tmp/my-web-app');
      assert.deepEqual(calls[0].preferredNodeIds, ['node-mac-f6ad990df4', 'node-mac-19eccb934e']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
