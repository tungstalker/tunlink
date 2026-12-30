import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, ROOT_DIR } from './config.mjs';
import { readUpdateTransaction, writeUpdateTransaction, recordSystemIncident } from './update-mirror.mjs';
import { probeLocalHealth, readConfiguredHttpPort } from './update-safety.mjs';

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

function restoreExecPermissions() {
  if (process.platform === 'win32') return;
  for (const rel of ['start-tunlink.sh', 'setup-ubuntu.sh', 'update-tunlink.sh']) {
    const full = path.join(ROOT_DIR, rel);
    if (fs.existsSync(full)) {
      try { fs.chmodSync(full, 0o755); } catch {}
    }
  }
}

function rollbackBrokenUpdateInLauncher(tx, exitReason) {
  if (!tx || !tx.fromSha) return false;
  try {
    try {
      execFileSync('git', ['reset', '--hard', tx.fromSha], {
        cwd: ROOT_DIR,
        timeout: 25000,
        windowsHide: true
      });
    } catch {
      execFileSync('git', ['checkout', '--force', tx.fromSha], {
        cwd: ROOT_DIR,
        timeout: 25000,
        windowsHide: true
      });
    }
    restoreExecPermissions();
    tx.status = 'rolled_back';
    tx.rolledBackAt = new Date().toISOString();
    tx.rollbackReason = exitReason;
    writeUpdateTransaction(DATA_DIR, tx);
    recordSystemIncident(DATA_DIR, {
      type: 'update_rollback',
      title: 'Đã tự động Rollback bản cập nhật bị lỗi khởi động',
      reason: `Bản mới ${tx.toVersion || tx.toSha?.slice(0, 7) || ''} không khỏe sau khi khởi động (${exitReason}). Hệ thống đã tự khôi phục về bản ổn định trước đó.`,
      fromVersion: tx.fromVersion || '',
      failedVersion: tx.toVersion || '',
      failedSha: tx.toSha || '',
      restoredSha: tx.fromSha || '',
      blockedFailedSha: tx.toSha || ''
    });
    console.error(`[TunLink Supervisor] 🛡️ Đã tự động rollback về ${tx.fromSha.slice(0, 7)} do bản cập nhật mới lỗi (${exitReason})!`);
    return true;
  } catch (err) {
    console.error('[TunLink Supervisor] Không thể tự rollback qua git:', err.message);
    return false;
  }
}

async function waitForHandoffParentExit() {
  const waitPid = Number(process.env.TUNLINK_HANDOFF_WAIT_PID || 0);
  if (!Number.isInteger(waitPid) || waitPid <= 0 || waitPid === process.pid) return;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      process.kill(waitPid, 0);
    } catch (err) {
      if (err?.code === 'ESRCH') return;
      return;
    }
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

function startPostRestartHealthWatchdog(spawnedChild, shouldVerify) {
  if (!shouldVerify) return;
  const token = ++activeHealthToken;
  const port = readConfiguredHttpPort(DATA_DIR);
  probeLocalHealth({
    port,
    timeoutMs: HEALTH_VERIFY_TIMEOUT_MS,
    intervalMs: 1000,
    shouldAbort: () => shuttingDown || token !== activeHealthToken || child !== spawnedChild
  })
    .then(async (res) => {
      if (shuttingDown || token !== activeHealthToken || child !== spawnedChild) return;
      if (res.ok) {
        alreadyServingRetries = 0;
        console.log(`[TunLink Supervisor] ✅ Xác thực /api/health (200 OK) thành công sau cập nhật (${res.elapsedMs}ms).`);
        return;
      }
      if (res.aborted) return;
      console.error(`[TunLink Supervisor] 🚨 /api/health không lên 200 OK trong ${HEALTH_VERIFY_TIMEOUT_MS}ms (${res.reason}) — dừng tiến trình treo và tự Rollback!`);
      activeRollbackChild = spawnedChild;
      await terminateHungChild(spawnedChild);
      const tx = readUpdateTransaction(DATA_DIR);
      if (tx && tx.status === 'verifying' && tx.fromSha) {
        rollbackBrokenUpdateInLauncher(tx, 'health_timeout_20s');
      }
      if (!shuttingDown && child === spawnedChild) {
        setTimeout(() => {
          activeRollbackChild = null;
          if (!shuttingDown) startServer();
        }, 1000);
      } else {
        activeRollbackChild = null;
      }
    })
    .catch(() => {});
}

function startServer() {
  lastSpawnAt = Date.now();
  const txAtSpawn = readUpdateTransaction(DATA_DIR);
  const shouldVerifyHealth = Boolean(
    (txAtSpawn && txAtSpawn.status === 'verifying') ||
    (lastUpdateRestartAt > 0 && (Date.now() - lastUpdateRestartAt) < 30_000)
  );

  const spawnedChild = spawn(process.execPath, [SERVER_PATH], {
    stdio: 'inherit',
    env: {
      ...process.env,
      TUNLINK_SUPERVISED: '1'
    }
  });
  child = spawnedChild;
  startPostRestartHealthWatchdog(spawnedChild, shouldVerifyHealth);

  spawnedChild.on('exit', (code, signal) => {
    if (child === spawnedChild) {
      activeHealthToken += 1;
    }
    if (shuttingDown) {
      process.exit(0);
      return;
    }
    if (activeRollbackChild === spawnedChild) {
      // Health watchdog already terminated this child, rolled back, and scheduled respawn.
      return;
    }
    if (code === UPDATE_RESTART_CODE) {
      lastUpdateRestartAt = Date.now();
      alreadyServingRetries = 0;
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
      const tx = readUpdateTransaction(DATA_DIR);
      if (tx && tx.status === 'verifying' && tx.fromSha && livedMs < 25_000) {
        tx.bootAttempts = (Number(tx.bootAttempts) || 0) + 1;
        writeUpdateTransaction(DATA_DIR, tx);
        const reason = `code=${code}, signal=${signal || 'none'}, lived=${Math.round(livedMs / 1000)}s`;
        if (rollbackBrokenUpdateInLauncher(tx, reason)) {
          setTimeout(startServer, 1000);
          return;
        }
      }
      console.error(`[TunLink Supervisor] Server thoát bất ngờ (code=${code}, signal=${signal}). Khởi động lại sau 3 giây...`);
      setTimeout(startServer, 3000);
      return;
    }
    process.exit(0);
  });
}

function handleStop(sig) {
  shuttingDown = true;
  activeHealthToken += 1;
  if (child) {
    try { child.kill(sig); } catch {}
  }
  setTimeout(() => process.exit(0), 1500);
}

process.on('SIGINT', () => handleStop('SIGINT'));
process.on('SIGTERM', () => handleStop('SIGTERM'));

waitForHandoffParentExit()
  .catch(() => {})
  .finally(() => {
    startServer();
  });
