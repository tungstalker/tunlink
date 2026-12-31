import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  MAX_UPDATE_ATTEMPTS,
  UPDATE_RECOVERY_ERROR_CODES,
  readRecoveryPlan,
  classifyUpdateFailure,
  buildActionableRecoveryPlan,
  recordKnownGoodBoot,
  recordUpdateFailureAttempt,
  resetRecoveryPlanForRetry,
  skipBlockedTargetVersion,
  isShaBlockedByRecoveryPlan
} from '../src/update-recovery-plan.mjs';
import {
  isValidHomepageHtml,
  verifyPostRestartDualHealth,
  evaluateHostFirstRolloutGate
} from '../src/update-safety.mjs';
import { startSafeModeRecoveryServer } from '../src/safe-mode-http.mjs';
import { AutoUpdater } from '../src/updater.mjs';
import { readSystemIncident } from '../src/update-mirror.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim();
}

function makeTempGitRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-self-heal-'));
  const bare = path.join(root, 'origin.git');
  const pub = path.join(root, 'pub');
  const node = path.join(root, 'node');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  git(root, ['init', '--bare', bare]);
  git(root, ['clone', bare, pub]);
  git(pub, ['checkout', '-B', 'main']);
  fs.mkdirSync(path.join(pub, 'src', 'routes'), { recursive: true });
  fs.writeFileSync(path.join(pub, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.388' }, null, 2));
  fs.writeFileSync(path.join(pub, 'src', 'routes', 'ok.mjs'), 'export const ok = 1;\n');
  fs.writeFileSync(path.join(pub, 'src', 'server.mjs'), "import { ok } from './routes/ok.mjs';\nexport const v = ok;\n");
  fs.writeFileSync(path.join(pub, 'src', 'launcher.mjs'), 'console.log("ok");\n');
  git(pub, ['add', '.']);
  git(pub, ['commit', '-m', 'v5.25.388: good']);
  git(pub, ['push', '-u', 'origin', 'main']);
  const goodSha = git(pub, ['rev-parse', 'HEAD']);
  git(root, ['clone', '-b', 'main', bare, node]);
  return { root, bare, pub, node, dataDir, goodSha, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('classifier & actionable recovery plan cover all 8 error codes with non-empty fix commands', () => {
  assert.equal(classifyUpdateFailure({ reason: 'Repo kẹt .git/index.lock' }), 'GIT_LOCK');
  assert.equal(classifyUpdateFailure({ reason: 'status=dirty: src/app.mjs' }), 'GIT_DIRTY_TREE');
  assert.equal(classifyUpdateFailure({ stage: 'syntax', reason: 'SyntaxError' }), 'SYNTAX_OR_IMPORT_ERROR');
  assert.equal(classifyUpdateFailure({ stage: 'missing-export', reason: 'Missing named export foo' }), 'SYNTAX_OR_IMPORT_ERROR');
  assert.equal(classifyUpdateFailure({ reason: 'EADDRINUSE :::48788' }), 'PORT_CONFLICT');
  assert.equal(classifyUpdateFailure({ reason: 'EACCES permission denied systemctl' }), 'PERMISSION_OR_SYSTEMD');
  assert.equal(classifyUpdateFailure({ reason: 'ENOSPC: no space left on device' }), 'DISK_FULL');
  assert.equal(classifyUpdateFailure({ stage: 'homepage', reason: 'GET / HTTP 500' }), 'HOMEPAGE_UNREACHABLE');
  assert.equal(classifyUpdateFailure({ stage: 'version_stuck', reason: 'kẹt lại bản cũ' }), 'HOMEPAGE_UNREACHABLE');
  assert.equal(classifyUpdateFailure({ reason: 'something weird happened' }), 'UNKNOWN');

  for (const code of UPDATE_RECOVERY_ERROR_CODES) {
    const plan = buildActionableRecoveryPlan({
      errorCode: code,
      repoDir: '/opt/my-app',
      port: 48788,
      targetVersion: '5.25.389',
      lastKnownGoodVersion: '5.25.388'
    });
    assert.equal(plan.errorCode, code);
    assert.ok(plan.title.length > 5);
    assert.ok(plan.userSummary.length > 10);
    assert.ok(Array.isArray(plan.manualSteps) && plan.manualSteps.length >= 2);
    assert.ok(plan.fixCommand.length > 10);
    assert.doesNotMatch(plan.fixCommand, /192\.168\.|10\.0\.|tungstalker/i);
  }
});

test('dual health verification passes only when BOTH /api/health (version ok) AND GET / (valid HTML) return 200 OK', async () => {
  const validHtml = '<!doctype html><html lang="vi"><body><div id="app">TunLink Dashboard Ready And Working Cleanly</div></body></html>';
  assert.equal(isValidHomepageHtml(validHtml), true);
  assert.equal(isValidHomepageHtml(''), false);
  assert.equal(isValidHomepageHtml('{"ok":true}'), false);

  let mode = 'good';
  const srv = http.createServer((req, res) => {
    const p = String(req.url || '/').split('?')[0];
    if (p === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: mode === 'stuck' ? '5.25.388' : '5.25.389' }));
      return;
    }
    if (mode === 'bad_html') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Error');
      return;
    }
    if (mode === 'blank_html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(validHtml);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const okRes = await verifyPostRestartDualHealth({ port, expectedVersion: '5.25.389', timeoutMs: 2000, intervalMs: 100 });
    assert.equal(okRes.ok, true);

    mode = 'bad_html';
    const badHp = await verifyPostRestartDualHealth({ port, expectedVersion: '5.25.389', timeoutMs: 450, intervalMs: 100 });
    assert.equal(badHp.ok, false);
    assert.equal(badHp.stage, 'homepage');

    mode = 'blank_html';
    const blankHp = await verifyPostRestartDualHealth({ port, expectedVersion: '5.25.389', timeoutMs: 450, intervalMs: 100 });
    assert.equal(blankHp.ok, false);
    assert.equal(blankHp.stage, 'homepage');

    mode = 'stuck';
    const stuckRes = await verifyPostRestartDualHealth({ port, expectedVersion: '5.25.389', timeoutMs: 450, intervalMs: 100 });
    assert.equal(stuckRes.ok, false);
    assert.equal(stuckRes.stage, 'version_stuck');
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('max-3-retry threshold rolls back every time, blocks after 3 attempts, writes recovery plan, supports retry & skip', async () => {
  const fx = makeTempGitRepo();
  try {
    recordKnownGoodBoot(fx.dataDir, { sha: fx.goodSha, version: '5.25.388' });
    fs.writeFileSync(path.join(fx.pub, 'src', 'routes', 'bad.mjs'), 'export const bad = (;\n');
    fs.writeFileSync(path.join(fx.pub, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.389' }, null, 2));
    git(fx.pub, ['add', '.']);
    git(fx.pub, ['commit', '-m', 'v5.25.389: broken syntax']);
    git(fx.pub, ['push', 'origin', 'main']);
    const badSha = git(fx.pub, ['rev-parse', 'HEAD']);

    let blockedCallbackCount = 0;
    const updater = new AutoUpdater({
      repoDir: fx.node,
      dataDir: fx.dataDir,
      getConfig: () => ({ autoUpdate: true }),
      isBusy: () => false,
      getAppVersion: () => '5.25.388',
      isSwarmHost: () => true,
      onRecoveryPlanBlocked: () => { blockedCallbackCount += 1; }
    });

    for (let i = 1; i <= MAX_UPDATE_ATTEMPTS; i += 1) {
      updater._resetApplyFailures();
      const res = await updater.applyUpdateNow();
      assert.equal(res.ok, false);
      assert.equal(res.rolledBack, true);
      assert.equal(res.attempts, i);
      assert.equal(res.blockedByMaxAttempts, i === MAX_UPDATE_ATTEMPTS);
      assert.equal(git(fx.node, ['rev-parse', 'HEAD']), fx.goodSha);
    }

    assert.equal(blockedCallbackCount, 1);
    assert.equal(isShaBlockedByRecoveryPlan(fx.dataDir, badSha), true);
    assert.equal(readSystemIncident(fx.dataDir)?.blockedFailedSha, badSha);
    assert.equal(updater._isHostMandatoryAutoUpdate(), false);

    const plan = readRecoveryPlan(fx.dataDir);
    assert.equal(plan.lastKnownGoodSha, fx.goodSha);
    assert.equal(plan.blockedFailedSha, badSha);
    assert.equal(plan.activeFailure.attempts, 3);
    assert.equal(plan.activeFailure.blocked, true);
    assert.equal(plan.activeFailure.errorCode, 'SYNTAX_OR_IMPORT_ERROR');
    assert.ok(plan.activeFailure.actionPlan.fixCommand.includes('node --check'));

    // 4th attempt is skipped immediately without modifying working tree
    const skipped = await updater.applyUpdateNow();
    assert.equal(skipped.ok, false);
    assert.equal(skipped.skippedBlockedSha, true);
    assert.equal(skipped.blockedByMaxAttempts, true);

    // Retry resets counter & unblocks; skip marks skippedShas
    resetRecoveryPlanForRetry(fx.dataDir);
    assert.equal(isShaBlockedByRecoveryPlan(fx.dataDir, badSha), false);
    recordUpdateFailureAttempt(fx.dataDir, { targetSha: badSha, targetVersion: '5.25.389', fromSha: fx.goodSha, stage: 'syntax', reason: 'SyntaxError' });
    skipBlockedTargetVersion(fx.dataDir, badSha);
    assert.equal(isShaBlockedByRecoveryPlan(fx.dataDir, badSha), true);
  } finally {
    fx.cleanup();
  }
});

test('Tier-2 Safe-Mode Recovery HTTP server is < 100 LOC, serves HTML on /, 503 on /api/health, and triggers rollback POST', async () => {
  const safeModePath = path.join(ROOT_DIR, 'src', 'safe-mode-http.mjs');
  const lineCount = fs.readFileSync(safeModePath, 'utf8').trimEnd().split(/\r?\n/).length;
  assert.ok(lineCount < 100, `Expected safe-mode-http.mjs < 100 lines, got ${lineCount}`);

  let rollbackCalled = 0;
  const srv = await startSafeModeRecoveryServer({
    port: 0,
    host: '127.0.0.1',
    errorLog: 'Boom crash in server.mjs',
    lastKnownGoodSha: 'abc1234567',
    lastKnownGoodVersion: '5.25.388',
    onRollbackAndRetry: () => { rollbackCalled += 1; }
  });
  try {
    const hRes = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
    assert.equal(hRes.status, 503);
    const hJson = await hRes.json();
    assert.equal(hJson.ok, false);
    assert.equal(hJson.safeMode, true);

    const hpRes = await fetch(`http://127.0.0.1:${srv.port}/`);
    assert.equal(hpRes.status, 200);
    const html = await hpRes.text();
    assert.match(html, /Safe-Mode/);
    assert.match(html, /Boom crash in server\.mjs/);
    assert.match(html, /Rollback/);

    const rbRes = await fetch(`http://127.0.0.1:${srv.port}/api/safe-mode/rollback`, { method: 'POST' });
    assert.equal(rbRes.status, 200);
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(rollbackCalled, 1);
  } finally {
    await srv.close();
  }
});

test('Host-First Rollout Gate rejects Host safeMode=true or homepageOk=false and allows healthy Host', () => {
  assert.equal(evaluateHostFirstRolloutGate({
    hasConfiguredHost: true,
    hostHealth: { ok: true, statusCode: 200, version: '5.25.389', safeMode: true, homepageOk: true },
    targetVersion: '5.25.389'
  }).reason, 'host_homepage_unhealthy');

  assert.equal(evaluateHostFirstRolloutGate({
    hasConfiguredHost: true,
    hostHealth: { ok: true, statusCode: 200, version: '5.25.389', safeMode: false, homepageOk: false },
    targetVersion: '5.25.389'
  }).reason, 'host_homepage_unhealthy');

  assert.equal(evaluateHostFirstRolloutGate({
    hasConfiguredHost: true,
    hostHealth: { ok: true, statusCode: 200, version: '5.25.389', safeMode: false, homepageOk: true },
    targetVersion: '5.25.389'
  }).allow, true);
});

test('recordKnownGoodBoot auto-clears temp-test polluted and version-superseded activeFailure records', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-plan-clean-'));
  try {
    recordUpdateFailureAttempt(dataDir, {
      targetSha: '83eb2b17a6248a02be93d16727eef41b10c7c070',
      targetVersion: '',
      fromSha: 'd008274c',
      fromVersion: '5.25.409',
      stage: 'dirty',
      reason: 'status=dirty: src/app.mjs',
      repoDir: '/tmp/tunlink-updater-test-abc/runtime'
    });
    assert.ok(readRecoveryPlan(dataDir).activeFailure);

    const cleaned = recordKnownGoodBoot(dataDir, { sha: 'bb2962b1f', version: '5.25.410' });
    assert.equal(cleaned.activeFailure, null);
    assert.equal(cleaned.blockedFailedSha, '');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
