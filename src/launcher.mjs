import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, ROOT_DIR } from './config.mjs';
import { readUpdateTransaction, writeUpdateTransaction, recordSystemIncident } from './update-mirror.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.join(__dirname, 'server.mjs');
const UPDATE_RESTART_CODE = 75;
const PORT_CONFLICT_CODE = 76;
const INSTANCE_ALREADY_SERVING_CODE = 77;

let child = null;
let shuttingDown = false;
let lastSpawnAt = 0;

function rollbackBrokenUpdateInLauncher(tx, exitReason) {
  if (!tx || !tx.fromSha) return false;
  try {
    try {
      execFileSync('git', ['checkout', '--force', tx.fromSha], {
        cwd: ROOT_DIR,
        timeout: 25000,
        windowsHide: true
      });
    } catch {
      execFileSync('git', ['reset', '--hard', tx.fromSha], {
        cwd: ROOT_DIR,
        timeout: 25000,
        windowsHide: true
      });
    }
    tx.status = 'rolled_back';
    tx.rolledBackAt = new Date().toISOString();
    tx.rollbackReason = exitReason;
    writeUpdateTransaction(DATA_DIR, tx);
    recordSystemIncident(DATA_DIR, {
      type: 'update_rollback',
      title: 'Đã tự động Rollback bản cập nhật bị lỗi khởi động',
      reason: `Bản mới ${tx.toVersion || tx.toSha?.slice(0, 7) || ''} sập ngay khi khởi động (${exitReason}). Hệ thống đã tự khôi phục về bản ổn định trước đó.`,
      fromVersion: tx.fromVersion || '',
      failedVersion: tx.toVersion || '',
      failedSha: tx.toSha || '',
      restoredSha: tx.fromSha || '',
      blockedFailedSha: tx.toSha || ''
    });
    console.error(`[TunLink Supervisor] 🛡️ Đã tự động rollback về ${tx.fromSha.slice(0, 7)} do bản cập nhật mới bị crash (${exitReason})!`);
    return true;
  } catch (err) {
    console.error('[TunLink Supervisor] Không thể tự rollback qua git:', err.message);
    return false;
  }
}

function startServer() {
  lastSpawnAt = Date.now();
  child = spawn(process.execPath, [SERVER_PATH], {
    stdio: 'inherit',
    env: {
      ...process.env,
      TUNLINK_SUPERVISED: '1'
    }
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) {
      process.exit(0);
      return;
    }
    if (code === UPDATE_RESTART_CODE) {
      console.log('[TunLink Supervisor] Đang khởi động lại TunLink với phiên bản mới...');
      setTimeout(startServer, 600);
      return;
    }
    if (code === INSTANCE_ALREADY_SERVING_CODE) {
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
      if (tx && tx.status === 'verifying' && tx.fromSha && livedMs < 35000) {
        tx.bootAttempts = (Number(tx.bootAttempts) || 0) + 1;
        writeUpdateTransaction(DATA_DIR, tx);
        if (livedMs < 8000 || tx.bootAttempts >= 2) {
          const reason = `code=${code}, signal=${signal || 'none'}, lived=${Math.round(livedMs / 1000)}s`;
          if (rollbackBrokenUpdateInLauncher(tx, reason)) {
            setTimeout(startServer, 1000);
            return;
          }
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
  if (child) {
    try { child.kill(sig); } catch {}
  }
  setTimeout(() => process.exit(0), 1500);
}

process.on('SIGINT', () => handleStop('SIGINT'));
process.on('SIGTERM', () => handleStop('SIGTERM'));

startServer();
