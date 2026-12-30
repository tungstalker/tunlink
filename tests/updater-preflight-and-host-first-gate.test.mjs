import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AutoUpdater, UPDATE_RESTART_CODE } from '../src/updater.mjs';
import { readSystemIncident } from '../src/update-mirror.mjs';
import {
  parseRelativeStaticImports,
  evaluateHostFirstRolloutGate,
  probeLocalHealth,
  detectRestartSupervisor
} from '../src/update-safety.mjs';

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

function makeTempGitFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-preflight-test-'));
  const bare = path.join(root, 'origin.git');
  const publisher = path.join(root, 'publisher');
  const worker = path.join(root, 'worker');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  git(root, ['init', '--bare', bare]);
  git(root, ['clone', bare, publisher]);
  git(publisher, ['checkout', '-B', 'main']);

  fs.mkdirSync(path.join(publisher, 'src', 'routes'), { recursive: true });
  fs.writeFileSync(path.join(publisher, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.386' }, null, 2));
  fs.writeFileSync(path.join(publisher, 'src', 'routes', 'ok.mjs'), 'export function okRoute() { return 42; }\n');
  fs.writeFileSync(path.join(publisher, 'src', 'server.mjs'), "import { okRoute } from './routes/ok.mjs';\nexport const val = okRoute();\n");
  fs.writeFileSync(path.join(publisher, 'src', 'launcher.mjs'), 'console.log("launcher");\n');
  git(publisher, ['add', '.']);
  git(publisher, ['commit', '-m', 'v5.25.386: initial good']);
  git(publisher, ['push', '-u', 'origin', 'main']);
  const v1Sha = git(publisher, ['rev-parse', 'HEAD']);

  git(root, ['clone', '-b', 'main', bare, worker]);

  return {
    root,
    bare,
    publisher,
    worker,
    dataDir,
    v1Sha,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
}

test('parseRelativeStaticImports parses default, multi-line named, aliased, namespace, and side-effect imports', () => {
  const src = [
    '// import { ignored } from "./commented.mjs";',
    "import defFn, {",
    '  alpha,',
    '  beta as betaAlias,',
    '} from "./routes/a.mjs";',
    "import * as ns from './utils/b.mjs';",
    "import './side-effect.mjs';"
  ].join('\n');
  const parsed = parseRelativeStaticImports(src);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], { spec: './routes/a.mjs', named: ['alpha', 'beta'], hasDefault: true });
  assert.deepEqual(parsed[1], { spec: './utils/b.mjs', named: [], hasDefault: false });
  assert.deepEqual(parsed[2], { spec: './side-effect.mjs', named: [], hasDefault: false });
});

test('(a1) Pre-Restart Preflight catches syntax error in subdirectory, cancels restart, rolls back, saves blockedFailedSha & cooldown', async () => {
  const fx = makeTempGitFixture();
  try {
    fs.writeFileSync(path.join(fx.publisher, 'src', 'routes', 'broken.mjs'), 'export const x = (;\n');
    fs.writeFileSync(path.join(fx.publisher, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.387' }, null, 2));
    git(fx.publisher, ['add', '.']);
    git(fx.publisher, ['commit', '-m', 'v5.25.387: broken route syntax']);
    git(fx.publisher, ['push', 'origin', 'main']);
    const badSha = git(fx.publisher, ['rev-parse', 'HEAD']);

    let exitCalled = 0;
    const updater = new AutoUpdater({
      repoDir: fx.worker,
      dataDir: fx.dataDir,
      getConfig: () => ({ autoUpdate: true }),
      isBusy: () => false,
      getAppVersion: () => '5.25.386',
      isSwarmHost: () => true,
      exitFn: () => { exitCalled += 1; }
    });

    const res = await updater.applyUpdateNow();
    assert.equal(res.ok, false);
    assert.equal(res.blockedPreflight, true);
    assert.equal(res.blockedSyntax, true);
    assert.equal(res.restarting, false);
    assert.equal(res.rolledBack, true);
    assert.equal(res.stage, 'syntax');
    assert.equal(res.failedSha, badSha);
    assert.equal(res.restoredSha, fx.v1Sha);
    assert.equal(exitCalled, 0);
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), fx.v1Sha);

    const inc = readSystemIncident(fx.dataDir);
    assert.equal(inc?.failedSha, badSha);
    assert.equal(inc?.restoredSha, fx.v1Sha);
    assert.equal(inc?.blockedFailedSha, '');
    assert.equal(res.attempts, 1);
    assert.equal(res.blockedByMaxAttempts, false);
    assert.ok(updater.state.consecutiveFailures >= 1);
    assert.ok(updater.state.cooldownUntil);
  } finally {
    fx.cleanup();
  }
});

test('(a2) Pre-Restart Preflight catches missing named export & TDZ crash even when node --check passes', async () => {
  const fx = makeTempGitFixture();
  try {
    // Missing named export (all files individually valid syntax)
    fs.writeFileSync(
      path.join(fx.publisher, 'src', 'server.mjs'),
      "import { okRoute, missingExportFn } from './routes/ok.mjs';\nexport const val = okRoute() + missingExportFn();\n"
    );
    fs.writeFileSync(path.join(fx.publisher, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.387' }, null, 2));
    git(fx.publisher, ['add', '.']);
    git(fx.publisher, ['commit', '-m', 'v5.25.387: missing export']);
    git(fx.publisher, ['push', 'origin', 'main']);
    const badExportSha = git(fx.publisher, ['rev-parse', 'HEAD']);

    let exitCalled = 0;
    const updater = new AutoUpdater({
      repoDir: fx.worker,
      dataDir: fx.dataDir,
      getConfig: () => ({ autoUpdate: true }),
      isBusy: () => false,
      getAppVersion: () => '5.25.386',
      isSwarmHost: () => true,
      exitFn: () => { exitCalled += 1; }
    });

    const res1 = await updater.applyUpdateNow();
    assert.equal(res1.ok, false);
    assert.equal(res1.blockedPreflight, true);
    assert.equal(res1.stage, 'missing-export');
    assert.equal(res1.rolledBack, true);
    assert.equal(exitCalled, 0);
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), fx.v1Sha);
    assert.equal(readSystemIncident(fx.dataDir)?.failedSha, badExportSha);
    assert.equal(res1.attempts, 1);

    // Top-level TDZ crash in newly added module
    updater._resetApplyFailures();
    fs.writeFileSync(path.join(fx.publisher, 'src', 'server.mjs'), "import { okRoute } from './routes/ok.mjs';\nexport const val = okRoute();\n");
    fs.writeFileSync(path.join(fx.publisher, 'src', 'routes', 'tdz.mjs'), 'export const a = b;\nexport const b = 1;\n');
    fs.writeFileSync(path.join(fx.publisher, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.388' }, null, 2));
    git(fx.publisher, ['add', '.']);
    git(fx.publisher, ['commit', '-m', 'v5.25.388: tdz crash']);
    git(fx.publisher, ['push', 'origin', 'main']);
    const badTdzSha = git(fx.publisher, ['rev-parse', 'HEAD']);

    const res2 = await updater.applyUpdateNow();
    assert.equal(res2.ok, false);
    assert.equal(res2.blockedPreflight, true);
    assert.equal(res2.stage, 'import');
    assert.equal(res2.rolledBack, true);
    assert.equal(exitCalled, 0);
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), fx.v1Sha);
    assert.equal(readSystemIncident(fx.dataDir)?.failedSha, badTdzSha);
    assert.equal(res2.attempts, 1);
  } finally {
    fx.cleanup();
  }
});

test('(b) Strict Host-First Rollout Gate blocks Worker ahead of Host or unhealthy Host, allows after Host healthy or dev/Host role', async () => {
  assert.equal(evaluateHostFirstRolloutGate({ isSwarmHost: true }).allow, true);
  assert.equal(evaluateHostFirstRolloutGate({ isLocalDevRepo: true }).allow, true);
  assert.equal(evaluateHostFirstRolloutGate({ hasConfiguredHost: false }).allow, true);
  assert.equal(evaluateHostFirstRolloutGate({
    hasConfiguredHost: true,
    hostHealth: { ok: false, statusCode: 503 },
    targetVersion: '5.25.387'
  }).reason, 'host_unhealthy_or_unreachable');
  assert.equal(evaluateHostFirstRolloutGate({
    hasConfiguredHost: true,
    hostHealth: { ok: true, statusCode: 200, version: '5.25.386' },
    targetVersion: '5.25.387'
  }).reason, 'target_newer_than_host');
  assert.equal(evaluateHostFirstRolloutGate({
    hasConfiguredHost: true,
    hostHealth: { ok: true, statusCode: 200, version: '5.25.387' },
    targetVersion: '5.25.387'
  }).allow, true);

  const fx = makeTempGitFixture();
  try {
    fs.writeFileSync(path.join(fx.publisher, 'package.json'), JSON.stringify({ name: 'tunlink', version: '5.25.387' }, null, 2));
    fs.writeFileSync(path.join(fx.publisher, 'src', 'routes', 'ok.mjs'), 'export function okRoute() { return 99; }\n');
    git(fx.publisher, ['add', '.']);
    git(fx.publisher, ['commit', '-m', 'v5.25.387: good update']);
    git(fx.publisher, ['push', 'origin', 'main']);
    const v2Sha = git(fx.publisher, ['rev-parse', 'HEAD']);

    let hostHealth = { ok: true, statusCode: 200, version: '5.25.386' };
    const updater = new AutoUpdater({
      repoDir: fx.worker,
      dataDir: fx.dataDir,
      getConfig: () => ({ autoUpdate: true }),
      isBusy: () => false,
      getAppVersion: () => '5.25.386',
      isSwarmHost: () => false,
      isLocalDevRepo: () => false,
      getHostRolloutStatus: async () => ({
        hasConfiguredHost: true,
        hostNodeId: 'host-1',
        hostName: 'demo-host',
        health: hostHealth
      })
    });

    // 1. Host still on 5.25.386 -> Worker MUST NOT pull 5.25.387
    const blockedCheck = await updater.checkAndMaybeUpdate({ trigger: 'scheduled', skipRestart: true });
    assert.equal(blockedCheck.blockedByHostFirst, true);
    assert.equal(blockedCheck.updated, false);
    assert.equal(blockedCheck.reason, 'target_newer_than_host');
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), fx.v1Sha);
    assert.equal(updater.state.consecutiveFailures, 0);

    const blockedApply = await updater.applyUpdateNow({ skipRestart: true });
    assert.equal(blockedApply.blockedByHostFirst, true);
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), fx.v1Sha);

    // 2. Host unhealthy (503) -> Worker MUST NOT pull
    hostHealth = { ok: false, statusCode: 503, version: '5.25.387' };
    const blockedUnhealthy = await updater.checkAndMaybeUpdate({ trigger: 'scheduled', skipRestart: true });
    assert.equal(blockedUnhealthy.blockedByHostFirst, true);
    assert.equal(blockedUnhealthy.reason, 'host_unhealthy_or_unreachable');
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), fx.v1Sha);

    // 3. Host upgraded & healthy (200 OK) at 5.25.387 -> Worker updates cleanly!
    hostHealth = { ok: true, statusCode: 200, version: '5.25.387' };
    const allowed = await updater.checkAndMaybeUpdate({ trigger: 'scheduled', skipRestart: true });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.updated, true);
    assert.equal(git(fx.worker, ['rev-parse', 'HEAD']), v2Sha);
  } finally {
    fx.cleanup();
  }
});

test('(c) Safe Restart handles supervised exit(75), unsupervised launcher handoff, and refuses exit when handoff fails', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-restart-test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    const launcherPath = path.join(tmp, 'src', 'launcher.mjs');
    fs.writeFileSync(launcherPath, '// stub\n');

    // Supervised -> calls onBeforeRestart then exit(75)
    const events = [];
    const supUpdater = new AutoUpdater({
      repoDir: tmp,
      dataDir: tmp,
      getConfig: () => ({}),
      isBusy: () => false,
      onBeforeRestart: async () => { events.push('before'); },
      detectSupervisorFn: async () => ({ supervised: true, kind: 'launcher' }),
      exitFn: (code) => { events.push(`exit:${code}`); }
    });
    const supRes = await supUpdater.requestSafeRestart('test');
    assert.equal(supRes.ok, true);
    assert.equal(supRes.mode, 'launcher');
    assert.deepEqual(events, ['before', `exit:${UPDATE_RESTART_CODE}`]);

    // Unsupervised + valid handoff -> spawns launcher detached then exit(0)
    const handoffEvents = [];
    const unsupUpdater = new AutoUpdater({
      repoDir: tmp,
      dataDir: tmp,
      getConfig: () => ({}),
      isBusy: () => false,
      onBeforeRestart: async () => { handoffEvents.push('before'); },
      detectSupervisorFn: async () => ({ supervised: false, kind: 'none' }),
      spawnHandoffFn: async ({ env }) => {
        handoffEvents.push(`spawn:${env.TUNLINK_HANDOFF_WAIT_PID}`);
        return { pid: 12345, unref() { handoffEvents.push('unref'); } };
      },
      exitFn: (code) => { handoffEvents.push(`exit:${code}`); }
    });
    const handoffRes = await unsupUpdater.requestSafeRestart('test');
    assert.equal(handoffRes.ok, true);
    assert.equal(handoffRes.mode, 'detached-launcher-handoff');
    assert.equal(handoffRes.pid, 12345);
    assert.deepEqual(handoffEvents, ['before', `spawn:${process.pid}`, 'unref', 'exit:0']);

    // Unsupervised + spawn fails -> MUST NOT exit!
    let failExitCalls = 0;
    const failUpdater = new AutoUpdater({
      repoDir: tmp,
      dataDir: tmp,
      getConfig: () => ({}),
      isBusy: () => false,
      detectSupervisorFn: async () => ({ supervised: false, kind: 'none' }),
      spawnHandoffFn: async () => { throw new Error('EACCES'); },
      exitFn: () => { failExitCalls += 1; }
    });
    const failRes = await failUpdater.requestSafeRestart('test');
    assert.equal(failRes.ok, false);
    assert.equal(failRes.restarted, false);
    assert.equal(failExitCalls, 0);

    // Unsupervised + missing launcher.mjs -> MUST NOT exit!
    fs.unlinkSync(launcherPath);
    let missingExitCalls = 0;
    const missingUpdater = new AutoUpdater({
      repoDir: tmp,
      dataDir: tmp,
      getConfig: () => ({}),
      isBusy: () => false,
      detectSupervisorFn: async () => ({ supervised: false, kind: 'none' }),
      exitFn: () => { missingExitCalls += 1; }
    });
    const missRes = await missingUpdater.requestSafeRestart('test');
    assert.equal(missRes.ok, false);
    assert.equal(missRes.refusedUnsupervised, true);
    assert.equal(missingExitCalls, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectRestartSupervisor & probeLocalHealth behave correctly on ephemeral port 0', async () => {
  assert.deepEqual(await detectRestartSupervisor({ env: { TUNLINK_SUPERVISED: '1' } }), { supervised: true, kind: 'launcher' });
  assert.deepEqual(
    await detectRestartSupervisor({
      env: { INVOCATION_ID: 'abc123' },
      platform: 'linux',
      readFileSyncFn: () => '0::/user.slice/user-1000.slice/tunlink.service\n',
      execFileAsyncFn: async () => ({ stdout: 'Restart=always\nActiveState=active\n' })
    }),
    { supervised: true, kind: 'systemd', unit: 'tunlink.service' }
  );
  assert.deepEqual(
    await detectRestartSupervisor({ env: {}, platform: 'linux' }),
    { supervised: false, kind: 'none' }
  );

  // Ephemeral healthy server
  const goodSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, app: 'TunLink' }));
  });
  await new Promise((r) => goodSrv.listen(0, '127.0.0.1', r));
  const goodPort = goodSrv.address().port;
  try {
    const okRes = await probeLocalHealth({ port: goodPort, timeoutMs: 2000, intervalMs: 100 });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 200);
  } finally {
    await new Promise((r) => goodSrv.close(r));
  }

  // Ephemeral unhealthy server (503) -> times out cleanly
  const badSrv = http.createServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((r) => badSrv.listen(0, '127.0.0.1', r));
  const badPort = badSrv.address().port;
  try {
    const failRes = await probeLocalHealth({ port: badPort, timeoutMs: 400, intervalMs: 100 });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.reason, 'HTTP_503');
  } finally {
    await new Promise((r) => badSrv.close(r));
  }
});

test('launcher.mjs & server.mjs wire 20s health rollback, Host-First rollout status, and deferred peer notify', () => {
  const launcherSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'launcher.mjs'), 'utf8');
  assert.match(launcherSrc, /verifyPostRestartDualHealth/);
  assert.match(launcherSrc, /startSafeModeRecoveryServer/);
  assert.match(launcherSrc, /HEALTH_VERIFY_TIMEOUT_MS/);
  assert.match(launcherSrc, /health_timeout_20s/);
  assert.match(launcherSrc, /TUNLINK_HANDOFF_WAIT_PID/);

  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverSrc, /getHostRolloutStatus:/);
  assert.match(serverSrc, /isLocalDevRepo:/);
  assert.match(serverSrc, /updater\.requestSafeRestart\('watchdog'\)/);
  assert.match(serverSrc, /hostUnhealthyAfterUpdate:\s*true/);

  const notifyIdx = serverSrc.indexOf('onNotifyPeersBeforeRestart:');
  assert.ok(notifyIdx > 0);
  const notifyBlock = serverSrc.slice(notifyIdx, notifyIdx + 400);
  assert.doesNotMatch(notifyBlock, /apply:\s*true/);
});
