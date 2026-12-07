import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.join(__dirname, 'server.mjs');
const UPDATE_RESTART_CODE = 75;
const PORT_CONFLICT_CODE = 76;

let child = null;
let shuttingDown = false;

function startServer() {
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
    if (code === PORT_CONFLICT_CODE) {
      console.warn('[TunLink Supervisor] Cổng TunLink đang được một tiến trình khác sử dụng. Thử kiểm tra lại sau 15 giây...');
      setTimeout(startServer, 15000);
      return;
    }
    if (code !== 0 && code !== null) {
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
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', () => handleStop('SIGINT'));
process.on('SIGTERM', () => handleStop('SIGTERM'));

startServer();
