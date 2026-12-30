import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, ROOT_DIR } from './config.mjs';
import { readUpdateTransaction, writeUpdateTransaction, recordSystemIncident } from './update-mirror.mjs';
import { verifyPostRestartDualHealth, readConfiguredHttpPort } from './update-safety.mjs';
import { readRecoveryPlan, recordKnownGoodBoot, recordUpdateFailureAttempt } from './update-recovery-plan.mjs';
import { startSafeModeRecoveryServer } from './safe-mode-http.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.join(__dirname, 'server.mjs');
const UPDATE_RESTART_CODE = 75;
const PORT_CONFLICT_CODE = 76;
const INSTANCE_ALREADY_SERVING_CODE = 77;
const HEALTH_VERIFY_TIMEOUT_MS = Number(process.env.TUNLINK_HEALTH_VERIFY_MS) || 20_000;

let child = null;
let shuttingDown = false;
let lastSpawnAt = 0;
let lastUpdateRestartAt = 0;
let alreadyServingRetries = 0;
let activeHealthToken = 0;
let activeRollbackChild = null;
let consecutiveBootCrashes = 0;
let lastCrashError = '';
let activeSafeModeServer = null;
let rolledBackOnce = false;

function readCurrentHeadSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT_DIR, encoding: 'utf8', timeout: 5000, windowsHide: true }).trim();
  } catch {
    return '';
  }
}

function restoreExecPermissions() {
  if (process.platform === 'win32') return;
  for (const rel of ['start-tunlink.sh', 'setup-ubuntu.sh', 'update-tunlink.sh']) {
    const full = path.join(ROOT_DIR, rel);
    if (fs.existsSync(full)) {
      try { fs.chmodSync(full, 0o755); } catch {}
    }
  }
}

function rollbackGitToSha(targetSha) {
  if (!targetSha) return false;
  try {
    execFileSync('git', ['reset', '--hard', targetSha], { cwd: ROOT_DIR, timeout: 25000, windowsHide: true });
  } catch {
    execFileSync('git', ['checkout', '--force', targetSha], { cwd: ROOT_DIR, timeout: 25000, windowsHide: true });
  }
  restoreExecPermissions();
  return true;
}

function rollbackBrokenUpdateInLauncher(tx, exitReason, { rollbackSha = '', attemptRec = null } = {}) {
  const plan = readRecoveryPlan(DATA_DIR);
  const targetRollbackSha = rollbackSha || tx?.fromSha || plan.lastKnownGoodSha;
  if (!targetRollbackSha) return false;
  try {
    rollbackGitToSha(targetRollbackSha);
    rolledBackOnce = true;
    if (tx) {
      tx.status = 'rolled_back';
      tx.rolledBackAt = new Date().toISOString();
      tx.rollbackReason = exitReason;
      writeUpdateTransaction(DATA_DIR, tx);
    }
    const isBlocked = !attemptRec || attemptRec.blocked === true;
    recordSystemIncident(DATA_DIR, {
      type: 'update_rollback',
      title: isBlocked && attemptRec
        ? `🛡️ Đã chặn bản cập nhật lỗi sau ${attemptRec.attempts}/${attemptRec.maxAttempts} lần thử`
        : 'Đã tự động Rollback bản cập nhật bị lỗi khởi động',
      reason: `Bản mới ${tx?.toVersion || tx?.toSha?.slice(0, 7) || ''} không khỏe sau khi khởi động (${exitReason}). Hệ thống đã tự khôi phục về ${targetRollbackSha.slice(0, 7)}.`,
      fromVersion: tx?.fromVersion || plan.lastKnownGoodVersion || '',
      failedVersion: tx?.toVersion || '',
      failedSha: tx?.toSha || '',
      restoredSha: targetRollbackSha,
      blockedFailedSha: isBlocked ? (tx?.toSha || '') : '',
      ...(attemptRec ? { attempts: attemptRec.attempts, maxAttempts: attemptRec.maxAttempts, errorCode: attemptRec.errorCode } : {})
    });
    console.error(`[TunLink Supervisor] 🛡️ Đã tự động rollback về ${targetRollbackSha.slice(0, 7)} do lỗi (${exitReason})!`);
    return true;
  } catch (err) {
    lastCrashError = `Rollback git thất bại: ${err?.message || err}`;
    console.error('[TunLink Supervisor]', lastCrashError);
    return false;
  }
}

async function enterSafeModeRecovery(errorLog) {
  if (shuttingDown || activeSafeModeServer) return;
  const plan = readRecoveryPlan(DATA_DIR);
  const port = readConfiguredHttpPort(DATA_DIR);
  const lastKnownGoodSha = plan.lastKnownGoodSha || '';
  const lastKnownGoodVersion = plan.lastKnownGoodVersion || '';
  console.error(`[TunLink Supervisor] 🆘 Khởi động Tier-2 Safe-Mode Recovery HTTP Server trên cổng :${port}...`);
  try {
    activeSafeModeServer = await startSafeModeRecoveryServer({
      port,
      errorLog: errorLog || lastCrashError || 'Server chính liên tục thoát khi khởi động.',
      recoveryPlan: plan,
      lastKnownGoodSha,
      lastKnownGoodVersion,
      onRollbackAndRetry: async () => {
        if (lastKnownGoodSha) {
          try { rollbackGitToSha(lastKnownGoodSha); } catch (err) { console.error('[Safe-Mode] Rollback error:', err?.message || err); }
        }
        const srv = activeSafeModeServer;
        activeSafeModeServer = null;
        if (srv) await srv.close().catch(() => {});
        consecutiveBootCrashes = 0;
        rolledBackOnce = false;
        if (!shuttingDown) startServer();
      }
    });
    console.error(`[TunLink Supervisor] 🛡️ Safe-Mode Recovery UI đang mở tại http://127.0.0.1:${activeSafeModeServer.port}/`);
  } catch (err) {
    console.error('[TunLink Supervisor] Không mở được Safe-Mode server:', err?.message || err);
    setTimeout(() => { if (!shuttingDown) startServer(); }, 5000);
  }
}

async function waitForHandoffParentExit() {
  const waitPid = Number(process.env.TUNLINK_HANDOFF_WAIT_PID || 0);
  if (!Number.isInteger(waitPid) || waitPid <= 0 || waitPid === process.pid) return;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try { process.kill(waitPid, 0); } catch (err) { if (err?.code === 'ESRCH') return; return; }
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function terminateHungChild(target) {
  if (!target || target.exitCode !== null || target.killed) return;
  try { target.kill('SIGTERM'); } catch {}
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline && target.exitCode === null) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (target.exitCode === null) {
    try { target.kill('SIGKILL'); } catch {}
  }
}

function startPostRestartHealthWatchdog(spawnedChild, shouldVerify, txAtSpawn) {
  if (!shouldVerify) return;
  const token = ++activeHealthToken;
  const port = readConfiguredHttpPort(DATA_DIR);
  verifyPostRestartDualHealth({
    port,
    expectedVersion: txAtSpawn?.toVersion || '',
    timeoutMs: HEALTH_VERIFY_TIMEOUT_MS,
    intervalMs: 1000,
    shouldAbort: () => shuttingDown || token !== activeHealthToken || child !== spawnedChild
  })
    .then(async (res) => {
      if (shuttingDown || token !== activeHealthToken || child !== spawnedChild) return;
      if (res.ok) {
        alreadyServingRetries = 0;
        consecutiveBootCrashes = 0;
        rolledBackOnce = false;
        const sha = readCurrentHeadSha() || txAtSpawn?.toSha || '';
        recordKnownGoodBoot(DATA_DIR, { sha, version: res.health?.version || txAtSpawn?.toVersion || '' });
        console.log(`[TunLink Supervisor] ✅ Xác thực kép (/api/health + trang chủ /) thành công sau cập nhật (${res.elapsedMs}ms).`);
        return;
      }
      if (res.aborted) return;
      lastCrashError = `${res.stage || 'health'}: ${res.reason || 'failed'}`;
      console.error(`[TunLink Supervisor] 🚨 Kiểm tra kép sau cập nhật thất bại trong ${HEALTH_VERIFY_TIMEOUT_MS}ms (${lastCrashError}) — dừng tiến trình và tự Rollback!`);
      activeRollbackChild = spawnedChild;
      await terminateHungChild(spawnedChild);
      const tx = readUpdateTransaction(DATA_DIR);
      const plan = readRecoveryPlan(DATA_DIR);
      const rollbackSha = plan.lastKnownGoodSha || tx?.fromSha || '';
      const attemptRec = (tx && tx.status === 'verifying')
        ? recordUpdateFailureAttempt(DATA_DIR, {
          targetSha: tx.toSha || '',
          targetVersion: tx.toVersion || '',
          fromSha: rollbackSha,
          fromVersion: tx.fromVersion || plan.lastKnownGoodVersion || '',
          stage: res.stage || 'homepage',
          reason: res.reason || 'health_timeout_20s',
          repoDir: ROOT_DIR,
          port
        })
        : null;
      if (tx && tx.status === 'verifying' && rollbackSha) {
        rollbackBrokenUpdateInLauncher(tx, res.stage === 'version_stuck' ? 'version_stuck' : (res.reason || 'health_timeout_20s'), { rollbackSha, attemptRec });
      }
      consecutiveBootCrashes += 1;
      if (!shuttingDown && child === spawnedChild) {
        setTimeout(() => {
          activeRollbackChild = null;
          if (shuttingDown) return;
          if (consecutiveBootCrashes >= 2 && rolledBackOnce) {
            enterSafeModeRecovery(lastCrashError);
          } else {
            startServer();
          }
        }, 1000);
      } else {
        activeRollbackChild = null;
      }
    })
    .catch(() => {});
}

function startServer() {
  if (activeSafeModeServer) return;
  lastSpawnAt = Date.now();
  const txAtSpawn = readUpdateTransaction(DATA_DIR);
  const shouldVerifyHealth = Boolean(
    (txAtSpawn && txAtSpawn.status === 'verifying') ||
    (lastUpdateRestartAt > 0 && (Date.now() - lastUpdateRestartAt) < 30_000)
  );

  const spawnedChild = spawn(process.execPath, [SERVER_PATH], {
    stdio: 'inherit',
    env: { ...process.env, TUNLINK_SUPERVISED: '1' }
  });
  child = spawnedChild;
  startPostRestartHealthWatchdog(spawnedChild, shouldVerifyHealth, txAtSpawn);

  spawnedChild.on('exit', (code, signal) => {
    if (child === spawnedChild) activeHealthToken += 1;
    if (shuttingDown) { process.exit(0); return; }
    if (activeRollbackChild === spawnedChild) return;

    if (code === UPDATE_RESTART_CODE) {
      lastUpdateRestartAt = Date.now();
      alreadyServingRetries = 0;
      consecutiveBootCrashes = 0;
      console.log('[TunLink Supervisor] Đang khởi động lại TunLink với phiên bản mới...');
      setTimeout(startServer, 800);
      return;
    }
    if (code === INSTANCE_ALREADY_SERVING_CODE) {
      const inHandoffWindow = lastUpdateRestartAt > 0 && (Date.now() - lastUpdateRestartAt) < 12_000;
      if (inHandoffWindow && alreadyServingRetries < 3) {
        alreadyServingRetries += 1;
        console.warn(`[TunLink Supervisor] Cổng đang bàn giao sau restart (lần thử ${alreadyServingRetries}/3). Đợi 1.5 giây rồi khởi động lại...`);
        setTimeout(startServer, 1500);
        return;
      }
      console.warn('[TunLink Supervisor] Một bản TunLink khác đang phục vụ cổng này. Dừng giám sát để tránh tranh cổng.');
      process.exit(0);
      return;
    }
    if (code === PORT_CONFLICT_CODE) {
      console.warn('[TunLink Supervisor] Cổng TunLink đang được một tiến trình khác sử dụng. Thử kiểm tra lại sau 15 giây...');
      setTimeout(startServer, 15000);
      return;
    }
    if (code !== 0 && code !== null) {
      const livedMs = Date.now() - lastSpawnAt;
      const reason = `code=${code}, signal=${signal || 'none'}, lived=${Math.round(livedMs / 1000)}s`;
      lastCrashError = `Server thoát bất ngờ (${reason})`;
      consecutiveBootCrashes = livedMs < 30_000 ? consecutiveBootCrashes + 1 : 1;

      const tx = readUpdateTransaction(DATA_DIR);
      const plan = readRecoveryPlan(DATA_DIR);
      if (tx && tx.status === 'verifying' && (tx.fromSha || plan.lastKnownGoodSha) && livedMs < 25_000) {
        tx.bootAttempts = (Number(tx.bootAttempts) || 0) + 1;
        writeUpdateTransaction(DATA_DIR, tx);
        const rollbackSha = plan.lastKnownGoodSha || tx.fromSha;
        const attemptRec = recordUpdateFailureAttempt(DATA_DIR, {
          targetSha: tx.toSha || '',
          targetVersion: tx.toVersion || '',
          fromSha: rollbackSha,
          fromVersion: tx.fromVersion || plan.lastKnownGoodVersion || '',
          stage: 'boot_crash',
          reason,
          repoDir: ROOT_DIR,
          port: readConfiguredHttpPort(DATA_DIR)
        });
        if (rollbackBrokenUpdateInLauncher(tx, reason, { rollbackSha, attemptRec })) {
          setTimeout(startServer, 1000);
          return;
        }
      }
      if ((rolledBackOnce && consecutiveBootCrashes >= 2) || consecutiveBootCrashes >= 3) {
        enterSafeModeRecovery(lastCrashError);
        return;
      }
      console.error(`[TunLink Supervisor] ${lastCrashError}. Khởi động lại sau 3 giây...`);
      setTimeout(startServer, 3000);
      return;
    }
    process.exit(0);
  });
}

function handleStop(sig) {
  shuttingDown = true;
  activeHealthToken += 1;
  if (activeSafeModeServer) {
    activeSafeModeServer.close().catch(() => {});
    activeSafeModeServer = null;
  }
  if (child) {
    try { child.kill(sig); } catch {}
  }
  setTimeout(() => process.exit(0), 1500);
}

process.on('SIGINT', () => handleStop('SIGINT'));
process.on('SIGTERM', () => handleStop('SIGTERM'));

waitForHandoffParentExit()
  .catch(() => {})
  .finally(() => { startServer(); });
