import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const execFileAsync = promisify(execFile);

// =========================================================
// 1. Live System Telemetry & Process Manager
// =========================================================
function sampleCpuTimes() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const val of Object.values(cpu.times)) total += val;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

async function measureCpuPercent() {
  const t1 = sampleCpuTimes();
  await new Promise((r) => setTimeout(r, 180));
  const t2 = sampleCpuTimes();
  const idleDiff = t2.idle - t1.idle;
  const totalDiff = t2.total - t1.total;
  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
}

async function getGpuTelemetry() {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 2500, windowsHide: true }
    );
    const line = stdout.trim().split(/\r?\n/)[0];
    if (!line) return null;
    const [name, util, temp, usedMb, totalMb] = line.split(',').map((s) => s.trim());
    return {
      name,
      utilPercent: Number(util) || 0,
      tempC: Number(temp) || 0,
      vramUsedGb: Math.round(((Number(usedMb) || 0) / 1024) * 10) / 10,
      vramTotalGb: Math.round(((Number(totalMb) || 0) / 1024) * 10) / 10
    };
  } catch {
    return null;
  }
}

async function getBatteryInfo() {
  try {
    if (process.platform === 'linux') {
      const capPath = '/sys/class/power_supply/BAT0/capacity';
      const statPath = '/sys/class/power_supply/BAT0/status';
      if (fs.existsSync(capPath)) {
        return {
          percent: Number(fs.readFileSync(capPath, 'utf8').trim()),
          status: fs.existsSync(statPath) ? fs.readFileSync(statPath, 'utf8').trim() : 'Unknown'
        };
      }
      return null;
    }
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', '$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining)|$($b.BatteryStatus)" }'],
        { timeout: 2500, windowsHide: true }
      );
      const out = stdout.trim();
      if (!out) return null;
      const [pct, st] = out.split('|');
      return { percent: Number(pct) || 0, status: st === '2' ? 'Charging' : 'Battery' };
    }
  } catch {
    // desktop PC without battery
  }
  return null;
}

let cachedDisk = { at: 0, data: null };
let cachedCpuTemp = { at: 0, value: null };
let cachedLiveSnapshot = { at: 0, data: null, pending: null };

export function getDiskTelemetry() {
  const now = Date.now();
  if (cachedDisk.data && now - cachedDisk.at < 15000) {
    return cachedDisk.data;
  }
  const drives = [];
  const checkMount = (mountLabel, targetPath) => {
    try {
      if (!fs.existsSync(targetPath)) return;
      const st = fs.statfsSync(targetPath);
      const bsize = Number(st.bsize) || 4096;
      const totalBytes = (Number(st.blocks) || 0) * bsize;
      const freeBytes = (Number(st.bavail ?? st.bfree) || 0) * bsize;
      if (totalBytes <= 0) return;
      const totalGb = Math.round((totalBytes / 1024 / 1024 / 1024) * 10) / 10;
      const freeGb = Math.round((freeBytes / 1024 / 1024 / 1024) * 10) / 10;
      const usedGb = Math.max(0, Math.round((totalGb - freeGb) * 10) / 10);
      const usedPercent = Math.max(0, Math.min(100, Math.round((usedGb / totalGb) * 100)));
      drives.push({ mount: mountLabel, freeGb, totalGb, usedGb, usedPercent });
    } catch {
      // ignore inaccessible drive
    }
  };

  if (process.platform === 'win32') {
    const letters = ['C', 'D', 'E', 'F', 'G'];
    for (const l of letters) {
      checkMount(`${l}:`, `${l}:\\`);
    }
  } else {
    checkMount('/', '/');
    if (fs.existsSync('/home')) {
      try {
        const rootSt = fs.statfsSync('/');
        const homeSt = fs.statfsSync('/home');
        if (rootSt.blocks !== homeSt.blocks) {
          checkMount('/home', '/home');
        }
      } catch {}
    }
  }

  // Pick primary drive (prefer drive containing current working directory on Windows, else first)
  const cwdDrive = process.platform === 'win32' ? String(process.cwd() || '').slice(0, 2).toUpperCase() : '/';
  const primary = drives.find((d) => d.mount === cwdDrive) || drives[0] || null;
  const totalFreeGb = Math.round(drives.reduce((s, d) => s + d.freeGb, 0) * 10) / 10;
  const totalGb = Math.round(drives.reduce((s, d) => s + d.totalGb, 0) * 10) / 10;
  const result = { primary, drives, totalFreeGb, totalGb };
  cachedDisk = { at: now, data: result };
  return result;
}

async function getCpuTemperatureC() {
  const now = Date.now();
  if (now - cachedCpuTemp.at < 8000) {
    return cachedCpuTemp.value;
  }
  let tempC = null;
  try {
    if (process.platform === 'linux') {
      const base = '/sys/class/thermal';
      if (fs.existsSync(base)) {
        const zones = fs.readdirSync(base).filter((d) => d.startsWith('thermal_zone'));
        let bestPreferred = null;
        let bestFallback = null;
        for (const z of zones) {
          try {
            const type = fs.existsSync(path.join(base, z, 'type'))
              ? fs.readFileSync(path.join(base, z, 'type'), 'utf8').trim().toLowerCase()
              : '';
            const raw = Number(fs.readFileSync(path.join(base, z, 'temp'), 'utf8').trim());
            const c = raw > 1000 ? Math.round(raw / 1000) : Math.round(raw);
            if (!Number.isFinite(c) || c < 15 || c > 115) continue;
            if (/(x86_pkg_temp|coretemp|k10temp|cpu|tctl|package)/i.test(type)) {
              bestPreferred = bestPreferred == null ? c : Math.max(bestPreferred, c);
            } else if (!/(gpu|nvme|iwlwifi|wifi|bat)/i.test(type)) {
              bestFallback = bestFallback == null ? c : Math.max(bestFallback, c);
            }
          } catch {}
        }
        tempC = bestPreferred ?? bestFallback;
      }
    } else if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '$t = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1; if ($t -and $t.CurrentTemperature) { [math]::Round(($t.CurrentTemperature / 10) - 273.15) }'
        ],
        { timeout: 2200, windowsHide: true }
      );
      const parsed = Number(String(stdout || '').trim());
      if (Number.isFinite(parsed) && parsed >= 15 && parsed <= 115) {
        tempC = parsed;
      }
    }
  } catch {
    // thermal sensor not exposed on this OS/hardware
  }
  cachedCpuTemp = { at: now, value: tempC };
  return tempC;
}

export async function getLiveTelemetry() {
  const [cpuPercent, cpuTempC, gpu, battery] = await Promise.all([
    measureCpuPercent(),
    getCpuTemperatureC(),
    getGpuTelemetry(),
    getBatteryInfo()
  ]);

  const disk = getDiskTelemetry();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  const snap = {
    platform: os.platform(),
    hostname: os.hostname(),
    uptimeSec: Math.round(os.uptime()),
    cpuPercent,
    cpuTempC,
    cpuCores: os.cpus().length,
    ramUsedGb: Math.round((usedMem / 1024 / 1024 / 1024) * 10) / 10,
    ramTotalGb: Math.round((totalMem / 1024 / 1024 / 1024) * 10) / 10,
    ramPercent: Math.round((usedMem / totalMem) * 100),
    gpu,
    disk,
    battery,
    timestamp: new Date().toISOString()
  };
  cachedLiveSnapshot = { at: Date.now(), data: snap, pending: null };
  return snap;
}

export async function getCachedLiveSnapshot(maxAgeMs = 4500) {
  const now = Date.now();
  if (cachedLiveSnapshot.data && now - cachedLiveSnapshot.at < maxAgeMs) {
    return cachedLiveSnapshot.data;
  }
  if (!cachedLiveSnapshot.pending) {
    cachedLiveSnapshot.pending = getLiveTelemetry()
      .catch(() => cachedLiveSnapshot.data || null)
      .finally(() => {
        cachedLiveSnapshot.pending = null;
      });
  }
  return cachedLiveSnapshot.pending;
}

export async function getTopProcesses(limit = 15) {
  const max = Math.max(5, Math.min(30, Number(limit) || 15));
  if (process.platform === 'win32') {
    const psCmd = `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${max} Id, ProcessName, @{N='MemMb';E={[math]::Round($_.WorkingSet64/1MB,1)}}, MainWindowTitle | ConvertTo-Json -Compress`;
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      timeout: 5000,
      windowsHide: true
    });
    const parsed = JSON.parse(stdout.trim() || '[]');
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map((p) => ({
      pid: p.Id,
      name: p.ProcessName,
      memMb: p.MemMb,
      title: p.MainWindowTitle || ''
    }));
  }

  const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,comm=,%cpu=,rss=', '--sort=-rss'], {
    timeout: 4000
  });
  return stdout
    .trim()
    .split(/\r?\n/)
    .slice(0, max)
    .map((line) => {
      const m = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)/);
      if (!m) return null;
      return {
        pid: Number(m[1]),
        name: m[2],
        cpu: Number(m[3]),
        memMb: Math.round((Number(m[4]) / 1024) * 10) / 10,
        title: ''
      };
    })
    .filter(Boolean);
}

export async function killProcessById(rawPid) {
  const pid = Number(rawPid);
  if (!Number.isInteger(pid) || pid <= 4) {
    throw new Error('PID không hợp lệ hoặc tiến trình hệ thống được bảo vệ.');
  }
  if (pid === process.pid || pid === process.ppid) {
    throw new Error('Không thể tự tắt chính TunLink từ mục này.');
  }
  process.kill(pid, 'SIGTERM');
  return { ok: true, pid };
}

// =========================================================
// 2. Power, Clipboard, Volume & Open URL Controls
// =========================================================
export async function executePowerAction(action) {
  const act = String(action || '').toLowerCase();
  if (process.platform === 'win32') {
    if (act === 'lock') {
      await execFileAsync('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true });
      return { ok: true, message: 'Đã khóa màn hình Windows.' };
    }
    if (act === 'sleep') {
      setTimeout(() => {
        execFile('powershell.exe', [
          '-NoProfile',
          '-Command',
          "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"
        ], { windowsHide: true }, () => {});
      }, 600);
      return { ok: true, message: 'Máy sẽ chuyển sang chế độ Sleep ngay lập tức.' };
    }
    if (act === 'restart') {
      await execFileAsync('shutdown.exe', ['/r', '/t', '5', '/c', 'TunLink Remote Restart'], { windowsHide: true });
      return { ok: true, message: 'Máy sẽ khởi động lại sau 5 giây.' };
    }
    if (act === 'shutdown') {
      await execFileAsync('shutdown.exe', ['/s', '/t', '5', '/c', 'TunLink Remote Shutdown'], { windowsHide: true });
      return { ok: true, message: 'Máy sẽ tắt nguồn sau 5 giây.' };
    }
    if (act === 'cancel_shutdown') {
      await execFileAsync('shutdown.exe', ['/a'], { windowsHide: true });
      return { ok: true, message: 'Đã hủy lệnh tắt/khởi động lại máy.' };
    }
  } else {
    if (act === 'lock') {
      await execFileAsync('sh', ['-c', 'loginctl lock-session || xdg-screensaver lock || gnome-screensaver-command -l'], { timeout: 4000 });
      return { ok: true, message: 'Đã khóa màn hình Linux/Ubuntu.' };
    }
    if (act === 'sleep') {
      setTimeout(() => {
        execFile('sh', ['-c', 'systemctl suspend'], () => {});
      }, 600);
      return { ok: true, message: 'Máy sẽ chuyển sang chế độ Suspend (Sleep).' };
    }
    if (act === 'restart') {
      setTimeout(() => {
        execFile('sh', ['-c', 'systemctl reboot || sudo -n reboot'], () => {});
      }, 1500);
      return { ok: true, message: 'Đang gửi lệnh khởi động lại Ubuntu...' };
    }
    if (act === 'shutdown') {
      setTimeout(() => {
        execFile('sh', ['-c', 'systemctl poweroff || sudo -n poweroff'], () => {});
      }, 1500);
      return { ok: true, message: 'Đang gửi lệnh tắt nguồn Ubuntu...' };
    }
    if (act === 'cancel_shutdown') {
      await execFileAsync('sh', ['-c', 'shutdown -c || true'], { timeout: 3000 });
      return { ok: true, message: 'Đã gửi lệnh hủy tắt máy.' };
    }
  }
  throw new Error(`Hành động nguồn không hỗ trợ: ${action}`);
}

export async function getClipboardText() {
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw'],
      { timeout: 3000, windowsHide: true }
    );
    return { ok: true, text: stdout };
  }
  const env = linuxGuiEnv();
  const { stdout } = await execFileAsync(
    'sh',
    ['-c', 'wl-paste 2>/dev/null || xclip -o -selection clipboard 2>/dev/null || xsel -ob 2>/dev/null'],
    { timeout: 3000, env }
  );
  return { ok: true, text: stdout };
}

export async function setClipboardText(text) {
  const str = String(text || '');
  if (process.platform === 'win32') {
    await new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-Command', '[Console]::InputEncoding=[Text.Encoding]::UTF8; $t=[Console]::In.ReadToEnd(); Set-Clipboard -Value $t'],
        { windowsHide: true }
      );
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Set-Clipboard thất bại'))));
      child.stdin.end(str, 'utf8');
    });
    return { ok: true, length: str.length };
  }
  const env = linuxGuiEnv();
  await new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', 'wl-copy 2>/dev/null || xclip -selection clipboard 2>/dev/null || xsel -ib'], { env });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Không tìm thấy xclip/wl-copy trên Linux. Cài bằng: sudo apt install -y xclip'))));
    child.stdin.end(str, 'utf8');
  });
  return { ok: true, length: str.length };
}

export async function openRdpClient(host, port = 3389) {
  const cleanHost = String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
  const cleanPort = Number(port) || 3389;
  if (!cleanHost) throw new Error('Thiếu địa chỉ IP/Host của máy đích để mở RDP.');

  if (process.platform === 'win32') {
    spawn('mstsc.exe', [`/v:${cleanHost}:${cleanPort}`], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, client: 'mstsc.exe', target: `${cleanHost}:${cleanPort}` };
  }
  const env = linuxGuiEnv();
  const cmd = `if command -v remmina >/dev/null 2>&1; then nohup remmina -c "rdp://${cleanHost}:${cleanPort}" >/dev/null 2>&1 & elif command -v xfreerdp >/dev/null 2>&1; then nohup xfreerdp /v:${cleanHost}:${cleanPort} /dynamic-resolution >/dev/null 2>&1 & else echo "__NO_RDP_CLIENT__" >&2; exit 127; fi`;
  try {
    await execFileAsync('sh', ['-c', cmd], { env, timeout: 4000 });
    return { ok: true, client: 'linux-rdp', target: `${cleanHost}:${cleanPort}` };
  } catch (err) {
    if (String(err.stderr || '').includes('__NO_RDP_CLIENT__')) {
      throw new Error('Ubuntu chưa cài ứng dụng RDP client. Cài nhanh: sudo apt install -y remmina');
    }
    throw err;
  }
}

export async function openUrlOnMachine(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error('Chỉ hỗ trợ mở liên kết http:// hoặc https://');
  }
  if (process.platform === 'win32') {
    await execFileAsync('cmd.exe', ['/c', 'start', '', clean], { windowsHide: true });
  } else {
    const env = linuxGuiEnv();
    await execFileAsync('xdg-open', [clean], { env, timeout: 4000 });
  }
  return { ok: true, url: clean };
}

// =========================================================
// 3. Remote Desktop Engine (Windows Python Worker + Linux X11/Wayland)
// =========================================================
let cachedPython = null;
async function findPythonBinary() {
  if (cachedPython) return cachedPython;
  const candidates = ['python', 'py'];
  for (const bin of candidates) {
    try {
      const args = bin === 'py' ? ['-3', '--version'] : ['--version'];
      await execFileAsync(bin, args, { timeout: 3000, windowsHide: true });
      cachedPython = bin;
      return bin;
    } catch {}
  }
  return null;
}

class WindowsRemoteWorker {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.queue = [];
    this.busy = false;
    this.idleTimer = null;
    this.stderrBuf = '';
    this.scriptPath = path.join(__dirname, 'win_remote.py');
  }

  async ensureStarted() {
    if (this.proc && !this.proc.killed) {
      this.resetIdleTimer();
      return;
    }
    const pyBin = await findPythonBinary();
    if (!pyBin) {
      throw new Error('Windows Remote Desktop cần Python 3 + Pillow (pip install pillow).');
    }
    const args = pyBin === 'py' ? ['-3', '-u', this.scriptPath] : ['-u', this.scriptPath];
    this.proc = spawn(pyBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.stderrBuf = '';
    this.proc.stderr.on('data', (chunk) => {
      this.stderrBuf = (this.stderrBuf + chunk.toString('utf8')).slice(-2000);
    });

    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      const current = this.queue.shift();
      this.busy = false;
      if (current) {
        clearTimeout(current.timer);
        try {
          const parsed = JSON.parse(line);
          if (parsed.ok) current.resolve(parsed);
          else current.reject(new Error(parsed.error || 'Remote worker error'));
        } catch (err) {
          current.reject(new Error(`Invalid worker response: ${err.message}`));
        }
      }
      this.pump();
    });

    this.proc.on('exit', () => {
      this.proc = null;
      this.busy = false;
      const errDetail = this.stderrBuf ? `: ${this.stderrBuf.trim().slice(0, 400)}` : '';
      while (this.queue.length > 0) {
        const item = this.queue.shift();
        clearTimeout(item.timer);
        item.reject(new Error(`Windows remote worker exited unexpectedly${errDetail}`));
      }
    });

    this.resetIdleTimer();
  }

  resetIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), 45000);
  }

  stop() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
  }

  async send(payload, timeoutMs = 8000) {
    await this.ensureStarted();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.queue.findIndex((q) => q.timer === timer);
        if (idx >= 0) this.queue.splice(idx, 1);
        this.busy = false;
        this.stop();
        reject(new Error('Remote desktop command timed out'));
      }, timeoutMs);

      this.queue.push({ payload, resolve, reject, timer });
      this.pump();
    });
  }

  pump() {
    if (this.busy || this.queue.length === 0 || !this.proc) return;
    this.busy = true;
    const item = this.queue[0];
    this.proc.stdin.write(JSON.stringify(item.payload) + '\n', 'utf8');
  }
}

const winWorker = new WindowsRemoteWorker();

export function stopRemoteWorkers() {
  winWorker.stop();
}

// Linux GUI display auto-detection (works even under systemd --user on Ubuntu 24.04!)
function linuxGuiEnv() {
  const env = { ...process.env };
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  if (fs.existsSync(runtimeDir)) {
    env.XDG_RUNTIME_DIR = runtimeDir;
    if (!env.WAYLAND_DISPLAY) {
      try {
        const wl = fs.readdirSync(runtimeDir).find((f) => /^wayland-\d+$/.test(f));
        if (wl) env.WAYLAND_DISPLAY = wl;
      } catch {}
    }
    if (!env.XAUTHORITY) {
      const candidates = [
        path.join(os.homedir(), '.Xauthority'),
        path.join(runtimeDir, 'gdm', 'Xauthority')
      ];
      try {
        for (const f of fs.readdirSync(runtimeDir)) {
          if (f.startsWith('.mutter-Xwaylandauth')) candidates.unshift(path.join(runtimeDir, f));
        }
      } catch {}
      const found = candidates.find((p) => fs.existsSync(p));
      if (found) env.XAUTHORITY = found;
    }
  }
  if (!env.DISPLAY) {
    try {
      const xSockets = fs.existsSync('/tmp/.X11-unix') ? fs.readdirSync('/tmp/.X11-unix') : [];
      const firstX = xSockets.find((s) => /^X\d+$/.test(s));
      env.DISPLAY = firstX ? `:${firstX.slice(1)}` : ':0';
    } catch {
      env.DISPLAY = ':0';
    }
  }
  return env;
}

async function linuxScreenSize() {
  try {
    const { stdout } = await execFileAsync('xdotool', ['getdisplaygeometry'], { env: linuxGuiEnv(), timeout: 2000 });
    const [w, h] = stdout.trim().split(/\s+/).map(Number);
    if (w > 0 && h > 0) return { width: w, height: h };
  } catch {}
  return { width: 1920, height: 1080 };
}

function isGnomeWaylandSession(env) {
  const isWayland = Boolean(env.WAYLAND_DISPLAY) || String(env.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland';
  if (!isWayland) return false;
  const desktop = String(env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || '').toLowerCase();
  if (desktop.includes('gnome') || desktop.includes('ubuntu')) return true;
  const runtimeDir = env.XDG_RUNTIME_DIR || '';
  if (runtimeDir && fs.existsSync(path.join(runtimeDir, 'gnome-shell'))) return true;
  return false;
}

async function linuxCaptureScreen(quality = 60, maxWidth = 1280) {
  const env = linuxGuiEnv();
  const gnomeWayland = isGnomeWaylandSession(env);

  // On Ubuntu GNOME Wayland, scrot only sees XWayland (returns solid black!) and GNOME blocks DBus Screenshot.
  // Give a crystal-clear actionable message pointing to built-in 60 FPS RDP or switching to Ubuntu on Xorg (X11).
  if (gnomeWayland) {
    throw new Error(
      'Máy Ubuntu đang chạy chế độ GNOME Wayland (Wayland chặn chụp màn hình & điều khiển chuột của scrot/xdotool). ' +
      'Cách 1 (Khuyên dùng — Mượt 60 FPS ngay lập tức): Bấm nút "⚡ Mở RDP 60 FPS" ở thanh trên. ' +
      'Cách 2 (Muốn điều khiển trực tiếp trong trình duyệt TunLink): Đăng xuất Ubuntu → chọn biểu tượng bánh răng góc dưới → chọn "Ubuntu on Xorg (X11)" rồi đăng nhập lại.'
    );
  }

  const tmpFile = path.join(os.tmpdir(), `tunlink-scr-${crypto.randomBytes(4).toString('hex')}.jpg`);
  try {
    const q = Math.max(20, Math.min(95, Number(quality) || 60));
    const mw = Math.max(640, Math.min(1920, Number(maxWidth) || 1280));
    const cmd = [
      `if command -v scrot >/dev/null 2>&1; then scrot -o -q ${q} "${tmpFile}";`,
      `elif command -v grim >/dev/null 2>&1; then grim -t jpeg -q ${q} "${tmpFile}";`,
      `elif command -v import >/dev/null 2>&1; then import -window root -quality ${q} "${tmpFile}";`,
      `elif command -v gnome-screenshot >/dev/null 2>&1; then gnome-screenshot -f "${tmpFile}";`,
      `else echo "__NO_SCREEN_TOOL__" >&2; exit 127; fi`
    ].join(' ');
    await execFileAsync('sh', ['-c', cmd], { env, timeout: 6000 });

    // Resize smoothly with Pillow if wider than maxWidth (great for dual-monitor 3840x1080!)
    try {
      await execFileAsync(
        'python3',
        [
          '-c',
          `from PIL import Image; im=Image.open("${tmpFile}"); w,h=im.size; ` +
          `im=im.resize((${mw}, max(1, int(h*${mw}/w))), Image.BILINEAR) if w>${mw} else im; ` +
          `im.convert("RGB").save("${tmpFile}", "JPEG", quality=${q})`
        ],
        { timeout: 4000 }
      );
    } catch {
      // keep raw captured file if python3/PIL unavailable
    }

    const buf = fs.readFileSync(tmpFile);
    const { width, height } = await linuxScreenSize();
    return { buffer: buf, width, height };
  } catch (err) {
    if (String(err.stderr || '').includes('__NO_SCREEN_TOOL__')) {
      throw new Error('Ubuntu chưa có công cụ chụp màn hình. Chạy: sudo apt install -y scrot xdotool xclip');
    }
    throw new Error(`Không chụp được màn hình Linux: ${err.stderr || err.message}`);
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
  }
}

async function linuxRemoteInput(payload) {
  const env = linuxGuiEnv();
  if (isGnomeWaylandSession(env)) {
    throw new Error('Ubuntu đang dùng GNOME Wayland (chặn xdotool). Hãy bấm "⚡ Mở RDP 60 FPS" hoặc chuyển sang phiên "Ubuntu on Xorg (X11)".');
  }
  const { width, height } = await linuxScreenSize();
  const cmd = payload.cmd;

  const ensureXdotool = async (args) => {
    try {
      await execFileAsync('xdotool', args, { env, timeout: 4000 });
    } catch (err) {
      if (err.code === 'ENOENT') {
        throw new Error('Ubuntu chưa cài xdotool để điều khiển chuột/phím. Chạy: sudo apt install -y scrot xdotool xclip');
      }
      throw err;
    }
  };

  if (cmd === 'move') {
    const px = Math.round(Number(payload.nx) * width);
    const py = Math.round(Number(payload.ny) * height);
    await ensureXdotool(['mousemove', '--sync', String(px), String(py)]);
    return { ok: true };
  }
  if (cmd === 'mousedown' || cmd === 'mouseup') {
    const px = Math.round(Number(payload.nx) * width);
    const py = Math.round(Number(payload.ny) * height);
    const btn = payload.button === 'right' ? '3' : payload.button === 'middle' ? '2' : '1';
    await ensureXdotool(['mousemove', '--sync', String(px), String(py), cmd, btn]);
    return { ok: true };
  }
  if (cmd === 'click' || cmd === 'dblclick') {
    const px = Math.round(Number(payload.nx) * width);
    const py = Math.round(Number(payload.ny) * height);
    const btn = payload.button === 'right' ? '3' : payload.button === 'middle' ? '2' : '1';
    const args = ['mousemove', '--sync', String(px), String(py), 'click'];
    if (cmd === 'dblclick') args.push('--repeat', '2', '--delay', '60');
    args.push(btn);
    await ensureXdotool(args);
    return { ok: true };
  }
  if (cmd === 'wheel') {
    const btn = Number(payload.delta) > 0 ? '4' : '5';
    await ensureXdotool(['click', '--repeat', '3', btn]);
    return { ok: true };
  }
  if (cmd === 'type') {
    await ensureXdotool(['type', '--delay', '12', String(payload.text || '')]);
    return { ok: true };
  }
  if (cmd === 'key') {
    const map = {
      enter: 'Return', return: 'Return', backspace: 'BackSpace', tab: 'Tab',
      escape: 'Escape', esc: 'Escape', space: 'space', delete: 'Delete', del: 'Delete',
      left: 'Left', up: 'Up', right: 'Right', down: 'Down', win: 'Super_L', super: 'Super_L',
      volume_up: 'XF86AudioRaiseVolume', volume_down: 'XF86AudioLowerVolume', volume_mute: 'XF86AudioMute'
    };
    const parts = String(payload.key || '').split('+').map((p) => {
      const low = p.trim().toLowerCase();
      return map[low] || p.trim();
    });
    await ensureXdotool(['key', parts.join('+')]);
    return { ok: true };
  }
  throw new Error(`Lệnh input không hỗ trợ: ${cmd}`);
}

async function windowsPowerShellCaptureJpeg(quality = 60, maxWidth = 1280) {
  const q = Math.max(20, Math.min(92, Number(quality) || 60));
  const mw = Math.max(640, Math.min(1920, Number(maxWidth) || 1280));
  const ps = [
    '$ErrorActionPreference = "Stop";',
    'Add-Type -AssemblyName System.Windows.Forms, System.Drawing;',
    '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;',
    '$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height);',
    '$g = [System.Drawing.Graphics]::FromImage($bmp);',
    '$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size);',
    '$g.Dispose();',
    '$outBmp = $bmp;',
    `if ($b.Width -gt ${mw}) { $nh = [int][Math]::Max(1, [Math]::Round($b.Height * (${mw} / [double]$b.Width))); $scaled = New-Object System.Drawing.Bitmap(${mw}, $nh); $sg = [System.Drawing.Graphics]::FromImage($scaled); $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear; $sg.DrawImage($bmp, 0, 0, ${mw}, $nh); $sg.Dispose(); $bmp.Dispose(); $outBmp = $scaled; }`,
    '$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1;',
    '$ep = New-Object System.Drawing.Imaging.EncoderParameters(1);',
    `$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${q});`,
    '$ms = New-Object System.IO.MemoryStream;',
    '$outBmp.Save($ms, $enc, $ep);',
    '$outBmp.Dispose();',
    '$b64 = [Convert]::ToBase64String($ms.ToArray());',
    '$ms.Dispose();',
    'Write-Output "$($b.Width)|$($b.Height)|$b64"'
  ].join(' ');

  const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    timeout: 12000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true
  });
  const line = String(stdout || '').trim();
  const parts = line.split('|');
  if (parts.length < 3 || !parts[2]) {
    throw new Error('Không chụp được màn hình bằng PowerShell (.NET).');
  }
  return {
    buffer: Buffer.from(parts[2], 'base64'),
    width: Number(parts[0]) || 1920,
    height: Number(parts[1]) || 1080
  };
}

async function windowsPowerShellInput(payload) {
  const cmd = String(payload?.cmd || '');
  const nx = Number(payload?.nx) || 0;
  const ny = Number(payload?.ny) || 0;
  const button = String(payload?.button || 'left');
  const delta = Number(payload?.delta) || -120;
  const textB64 = Buffer.from(String(payload?.text || ''), 'utf8').toString('base64');
  const keyB64 = Buffer.from(String(payload?.key || ''), 'utf8').toString('base64');

  const ps = [
    '$ErrorActionPreference = "Stop";',
    'Add-Type -AssemblyName System.Windows.Forms;',
    'Add-Type -MemberDefinition "[DllImport(\\"user32.dll\\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\\"user32.dll\\")] public static extern void mouse_event(int dwFlags, int dx, int dy, int cButtons, int dwExtraInfo);" -Name U32 -Namespace TunLink;',
    '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;',
    `$px = [int][Math]::Round(${nx} * $b.Width);`,
    `$py = [int][Math]::Round(${ny} * $b.Height);`,
    `switch ("${cmd}") {`,
    '  "move" { [TunLink.U32]::SetCursorPos($px, $py) | Out-Null }',
    `  "mousedown" { [TunLink.U32]::SetCursorPos($px, $py) | Out-Null; $f = if ("${button}" -eq "right") { 8 } elseif ("${button}" -eq "middle") { 32 } else { 2 }; [TunLink.U32]::mouse_event($f,0,0,0,0) }`,
    `  "mouseup" { [TunLink.U32]::SetCursorPos($px, $py) | Out-Null; $f = if ("${button}" -eq "right") { 16 } elseif ("${button}" -eq "middle") { 64 } else { 4 }; [TunLink.U32]::mouse_event($f,0,0,0,0) }`,
    `  "click" { [TunLink.U32]::SetCursorPos($px, $py) | Out-Null; $d = if ("${button}" -eq "right") { 8 } elseif ("${button}" -eq "middle") { 32 } else { 2 }; $u = $d * 2; [TunLink.U32]::mouse_event($d,0,0,0,0); [TunLink.U32]::mouse_event($u,0,0,0,0) }`,
    `  "dblclick" { [TunLink.U32]::SetCursorPos($px, $py) | Out-Null; $d = if ("${button}" -eq "right") { 8 } elseif ("${button}" -eq "middle") { 32 } else { 2 }; $u = $d * 2; [TunLink.U32]::mouse_event($d,0,0,0,0); [TunLink.U32]::mouse_event($u,0,0,0,0); Start-Sleep -Milliseconds 40; [TunLink.U32]::mouse_event($d,0,0,0,0); [TunLink.U32]::mouse_event($u,0,0,0,0) }`,
    `  "wheel" { [TunLink.U32]::mouse_event(2048, 0, 0, ${Math.round(delta)}, 0) }`,
    `  "type" { $txt = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${textB64}")); [System.Windows.Forms.Clipboard]::SetText($txt); [System.Windows.Forms.SendKeys]::SendWait("^v") }`,
    `  "key" { $k = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${keyB64}")).ToLower(); $map = @{"enter"="{ENTER}";"return"="{ENTER}";"backspace"="{BS}";"tab"="{TAB}";"escape"="{ESC}";"esc"="{ESC}";"space"=" ";"delete"="{DEL}";"del"="{DEL}";"left"="{LEFT}";"up"="{UP}";"right"="{RIGHT}";"down"="{DOWN}"}; if ($map.ContainsKey($k)) { [System.Windows.Forms.SendKeys]::SendWait($map[$k]) } else { [System.Windows.Forms.SendKeys]::SendWait($k) } }`,
    '}'
  ].join(' ');

  await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    timeout: 6000,
    windowsHide: true
  });
  return { ok: true, fallback: 'powershell' };
}

export async function captureScreenJpeg({ quality = 60, maxWidth = 1280 } = {}) {
  const q = Math.max(20, Math.min(90, Number(quality) || 60));
  const mw = Math.max(640, Math.min(1920, Number(maxWidth) || 1280));

  if (process.platform === 'win32') {
    try {
      const res = await winWorker.send({ cmd: 'screen', quality: q, maxWidth: mw }, 10000);
      return {
        buffer: Buffer.from(res.jpeg, 'base64'),
        width: res.width,
        height: res.height
      };
    } catch (err) {
      if (/(Python|Pillow|PIL|exit|No module)/i.test(String(err?.message || ''))) {
        return windowsPowerShellCaptureJpeg(q, mw);
      }
      throw err;
    }
  }
  return linuxCaptureScreen(q, mw);
}

export async function sendRemoteInput(payload) {
  if (process.platform === 'win32') {
    try {
      return await winWorker.send(payload, 5000);
    } catch (err) {
      if (/(Python|Pillow|PIL|exit|No module)/i.test(String(err?.message || ''))) {
        return windowsPowerShellInput(payload);
      }
      throw err;
    }
  }
  return linuxRemoteInput(payload);
}
