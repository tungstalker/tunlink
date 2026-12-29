import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';
import { runLinuxAdminCommand } from './machine-credentials.mjs';
import { powerGuard, restorePowerGuardOnStartup, stopPowerGuard, updatePowerGuardPolicy } from './power-guard.mjs';
import { parseXsetDpmsOutput, resolveLinuxGuiEnv } from './linux-dpms-guard.mjs';
import { CHAT_MEDIA_MIME_EXT, inferChatMediaMime, normalizeLocalMediaPath } from './chat-media-utils.mjs';
import { WaylandRdpBridge } from './wayland-rdp-bridge.mjs';

export { powerGuard, restorePowerGuardOnStartup, stopPowerGuard, updatePowerGuardPolicy };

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

function formatTelemetryGpuNames(gpus = []) {
  const names = gpus.map((g) => String(g?.name || '').trim()).filter(Boolean);
  if (names.length === 0) return 'GPU';
  if (names.length === 1) return names[0];
  const counts = new Map();
  for (const name of names) {
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const entries = Array.from(counts.entries());
  if (entries.length === 1) return `${entries[0][1]}× ${entries[0][0]}`;
  return entries.map(([name, cnt]) => (cnt > 1 ? `${cnt}× ${name}` : name)).join(' + ');
}

function aggregateGpuTelemetryEntries(gpus = []) {
  if (!Array.isArray(gpus) || gpus.length === 0) return null;
  const utils = gpus.map((g) => g.utilPercent).filter((v) => Number.isFinite(v));
  const temps = gpus.map((g) => g.tempC).filter((v) => v != null && Number.isFinite(v));
  const fans = gpus.map((g) => g.fanPct).filter((v) => v != null && Number.isFinite(v));
  const totalUsed = Math.round(gpus.reduce((s, g) => s + (Number(g.vramUsedGb) || 0), 0) * 10) / 10;
  const totalCap = Math.round(gpus.reduce((s, g) => s + (Number(g.vramTotalGb) || 0), 0) * 10) / 10;
  return {
    count: gpus.length,
    name: formatTelemetryGpuNames(gpus),
    utilPercent: utils.length > 0 ? Math.round(utils.reduce((s, v) => s + v, 0) / utils.length) : 0,
    tempC: temps.length > 0 ? Math.max(...temps) : null,
    fanPct: fans.length > 0 ? Math.max(...fans) : null,
    vramUsedGb: totalUsed,
    vramTotalGb: totalCap,
    gpus
  };
}

export function parseNvidiaSmiTelemetry(stdout = '') {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const gpus = [];
  for (let i = 0; i < lines.length; i += 1) {
    const parts = lines[i].split(',').map((s) => s.trim());
    if (parts.length >= 6 && /^\d+$/.test(parts[0])) {
      const [idxStr, name, util, temp, usedMb, totalMb, powerW, powerLimitW, fanSpeed] = parts;
      const pDraw = Number(powerW);
      const pLim = Number(powerLimitW);
      const fanNum = Number(fanSpeed);
      gpus.push({
        index: Number(idxStr),
        name: name || `NVIDIA GPU #${idxStr}`,
        utilPercent: Math.round(Number(util) || 0),
        tempC: Number.isFinite(Number(temp)) ? Math.round(Number(temp)) : null,
        vramUsedGb: Math.round(((Number(usedMb) || 0) / 1024) * 10) / 10,
        vramTotalGb: Math.round(((Number(totalMb) || 0) / 1024) * 10) / 10,
        powerW: Number.isFinite(pDraw) ? Math.round(pDraw) : null,
        powerLimitW: Number.isFinite(pLim) ? Math.round(pLim) : null,
        fanPct: fanSpeed !== undefined && fanSpeed !== '' && Number.isFinite(fanNum) ? Math.round(fanNum) : null
      });
    } else if (parts.length >= 5) {
      const [name, util, temp, usedMb, totalMb] = parts;
      gpus.push({
        index: i,
        name: name || `NVIDIA GPU #${i}`,
        utilPercent: Math.round(Number(util) || 0),
        tempC: Number.isFinite(Number(temp)) ? Math.round(Number(temp)) : null,
        vramUsedGb: Math.round(((Number(usedMb) || 0) / 1024) * 10) / 10,
        vramTotalGb: Math.round(((Number(totalMb) || 0) / 1024) * 10) / 10,
        powerW: null,
        powerLimitW: null,
        fanPct: null
      });
    }
  }
  return aggregateGpuTelemetryEntries(gpus);
}

async function getGpuTelemetry() {
  const smiBins = process.platform === 'win32'
    ? ['nvidia-smi']
    : ['nvidia-smi', '/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi', '/opt/nvidia/bin/nvidia-smi'];

  for (const bin of smiBins) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        ['--query-gpu=index,name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw,power.limit,fan.speed', '--format=csv,noheader,nounits'],
        { timeout: 2500, windowsHide: true }
      );
      const parsed = parseNvidiaSmiTelemetry(stdout);
      if (parsed) return parsed;
    } catch {}
  }

  if (process.platform === 'linux' && fs.existsSync('/sys/class/drm')) {
    try {
      const drmGpus = [];
      for (const entry of fs.readdirSync('/sys/class/drm')) {
        if (!/^card\d+$/.test(entry)) continue;
        const dev = `/sys/class/drm/${entry}/device`;
        const totalPath = `${dev}/mem_info_vram_total`;
        if (!fs.existsSync(totalPath)) continue;
        const totalBytes = Number(fs.readFileSync(totalPath, 'utf8').trim()) || 0;
        if (totalBytes <= 0) continue;
        const usedBytes = fs.existsSync(`${dev}/mem_info_vram_used`)
          ? Number(fs.readFileSync(`${dev}/mem_info_vram_used`, 'utf8').trim()) || 0
          : 0;
        const busyPct = fs.existsSync(`${dev}/gpu_busy_percent`)
          ? Number(fs.readFileSync(`${dev}/gpu_busy_percent`, 'utf8').trim()) || 0
          : 0;
        drmGpus.push({
          index: drmGpus.length,
          name: '',
          utilPercent: busyPct,
          tempC: null,
          vramUsedGb: Math.round((usedBytes / (1024 ** 3)) * 10) / 10,
          vramTotalGb: Math.round((totalBytes / (1024 ** 3)) * 10) / 10,
          powerW: null,
          powerLimitW: null
        });
      }
      if (drmGpus.length > 0) {
        const agg = aggregateGpuTelemetryEntries(drmGpus);
        if (drmGpus.every((g) => !g.name)) agg.name = '';
        return agg;
      }
    } catch {}
  }

  return null;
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
    if (act === 'unlock') {
      return {
        ok: true,
        message: 'Trên Windows, dùng Tự động đăng nhập khi khởi động hoặc kết nối ⚡ RDP để mở khóa phiên.'
      };
    }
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
    if (act === 'unlock') {
      let unlocked = false;
      try {
        await execFileAsync('sh', ['-c', 'loginctl unlock-session || loginctl unlock-sessions'], { timeout: 4000 });
        unlocked = true;
      } catch {}
      if (!unlocked) {
        const adm = await runLinuxAdminCommand('loginctl unlock-sessions', '', 8000).catch((e) => ({ ok: false, error: e.message }));
        if (!adm.ok) {
          if (adm.needsSudoPassword) {
            return {
              ok: false,
              needsSudoPassword: true,
              error: 'Cần lưu mật khẩu Ubuntu trên TunLink để mở khóa màn hình từ xa.'
            };
          }
          return { ok: false, error: adm.error || 'Không mở khóa được màn hình Ubuntu.' };
        }
      }
      execFile('sh', ['-c', 'xset dpms force on 2>/dev/null || true'], { env: linuxGuiEnv() }, () => {});
      return { ok: true, message: '🔓 Đã gửi lệnh mở khóa màn hình Ubuntu!' };
    }
    if (act === 'sleep') {
      setTimeout(() => {
        execFile('sh', ['-c', 'systemctl suspend'], () => {});
      }, 600);
      return { ok: true, message: 'Máy sẽ chuyển sang chế độ Suspend (Sleep).' };
    }
    if (act === 'restart') {
      setTimeout(() => {
        execFile('sh', ['-c', 'systemctl reboot'], (err) => {
          if (err) {
            runLinuxAdminCommand('reboot', '', 10000).catch(() => {});
          }
        });
      }, 1500);
      return { ok: true, message: 'Đang gửi lệnh khởi động lại Ubuntu...' };
    }
    if (act === 'shutdown') {
      setTimeout(() => {
        execFile('sh', ['-c', 'systemctl poweroff'], (err) => {
          if (err) {
            runLinuxAdminCommand('poweroff', '', 10000).catch(() => {});
          }
        });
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

/**
 * Read binary image or local media file URI directly from the OS clipboard
 * (critical fallback for WebKit2GTK / Wayland / X11 when DOM ClipboardEvent omits image blobs).
 */
export async function readOsClipboardMedia() {
  try {
    if (process.platform === 'linux') {
      const env = linuxGuiEnv();
      const useWayland = Boolean(env.WAYLAND_DISPLAY);
      const listCmd = useWayland
        ? 'wl-paste --list-types 2>/dev/null || xclip -selection clipboard -t TARGETS -o 2>/dev/null || true'
        : 'xclip -selection clipboard -t TARGETS -o 2>/dev/null || wl-paste --list-types 2>/dev/null || true';
      const { stdout: targetsRaw } = await execFileAsync('sh', ['-c', listCmd], { timeout: 2500, env }).catch(() => ({ stdout: '' }));
      const targets = String(targetsRaw || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const imagePrefs = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/bmp'];
      const pickedImageMime = imagePrefs.find((t) => targets.includes(t))
        || targets.find((t) => /^image\/[a-z0-9.+-]+$/i.test(t) && CHAT_MEDIA_MIME_EXT[t.toLowerCase()]);

      if (pickedImageMime) {
        const readCmd = useWayland
          ? `wl-paste --type '${pickedImageMime}' 2>/dev/null || xclip -selection clipboard -t '${pickedImageMime}' -o 2>/dev/null`
          : `xclip -selection clipboard -t '${pickedImageMime}' -o 2>/dev/null || wl-paste --type '${pickedImageMime}' 2>/dev/null`;
        const { stdout: binBuf } = await execFileAsync(
          'sh',
          ['-c', readCmd],
          { timeout: 4000, env, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }
        ).catch(() => ({ stdout: Buffer.alloc(0) }));
        if (Buffer.isBuffer(binBuf) && binBuf.length > 0) {
          const canonMime = inferChatMediaMime(pickedImageMime, '', binBuf);
          const ext = CHAT_MEDIA_MIME_EXT[canonMime] || 'png';
          return {
            found: true,
            buf: binBuf,
            mimeType: canonMime || 'image/png',
            fileName: `clipboard-image.${ext}`
          };
        }
      }

      const uriTarget = targets.find((t) => t === 'text/uri-list' || t === 'x-special/gnome-copied-files');
      if (uriTarget) {
        const uriCmd = useWayland
          ? `wl-paste --type '${uriTarget}' 2>/dev/null || xclip -selection clipboard -t '${uriTarget}' -o 2>/dev/null || true`
          : `xclip -selection clipboard -t '${uriTarget}' -o 2>/dev/null || wl-paste --type '${uriTarget}' 2>/dev/null || true`;
        const { stdout: uriTxt } = await execFileAsync('sh', ['-c', uriCmd], { timeout: 2500, env }).catch(() => ({ stdout: '' }));
        for (const rawLine of String(uriTxt || '').split(/\r?\n/)) {
          const trimmed = rawLine.trim();
          if (!trimmed || trimmed.startsWith('#') || trimmed === 'copy' || trimmed === 'cut') continue;
          const localPath = normalizeLocalMediaPath(trimmed);
          if (!localPath || !fs.existsSync(localPath)) continue;
          const st = fs.statSync(localPath);
          if (!st.isFile() || st.size <= 0 || st.size > 100 * 1024 * 1024) continue;
          const fileBuf = fs.readFileSync(localPath);
          const fileName = path.basename(localPath);
          const mimeType = inferChatMediaMime('', fileName, fileBuf);
          if (mimeType && CHAT_MEDIA_MIME_EXT[mimeType]) {
            return { found: true, buf: fileBuf, mimeType, fileName };
          }
        }
      }
      return { found: false };
    }

    if (process.platform === 'win32') {
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        'Add-Type -AssemblyName System.Drawing;',
        'if ([System.Windows.Forms.Clipboard]::ContainsImage()) {',
        '  $img = [System.Windows.Forms.Clipboard]::GetImage();',
        '  if ($img -ne $null) {',
        '    $ms = New-Object System.IO.MemoryStream;',
        '    $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png);',
        '    Write-Output ("IMG:" + [Convert]::ToBase64String($ms.ToArray()));',
        '  }',
        '} elseif ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {',
        '  $list = [System.Windows.Forms.Clipboard]::GetFileDropList();',
        '  if ($list.Count -gt 0) { Write-Output ("FILE:" + $list[0]); }',
        '}'
      ].join(' ');
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-STA', '-Command', psScript],
        { timeout: 5000, windowsHide: true, maxBuffer: 40 * 1024 * 1024 }
      ).catch(() => ({ stdout: '' }));
      const line = String(stdout || '').trim();
      if (line.startsWith('IMG:')) {
        const buf = Buffer.from(line.slice(4), 'base64');
        if (buf.length > 0) return { found: true, buf, mimeType: 'image/png', fileName: 'clipboard-image.png' };
      } else if (line.startsWith('FILE:')) {
        const localPath = normalizeLocalMediaPath(line.slice(5));
        if (localPath && fs.existsSync(localPath)) {
          const st = fs.statSync(localPath);
          if (st.isFile() && st.size > 0 && st.size <= 100 * 1024 * 1024) {
            const fileBuf = fs.readFileSync(localPath);
            const fileName = path.basename(localPath);
            const mimeType = inferChatMediaMime('', fileName, fileBuf);
            if (mimeType && CHAT_MEDIA_MIME_EXT[mimeType]) {
              return { found: true, buf: fileBuf, mimeType, fileName };
            }
          }
        }
      }
      return { found: false };
    }

    if (process.platform === 'darwin') {
      const { stdout: pngBuf } = await execFileAsync('pngpaste', ['-'], {
        timeout: 3000,
        encoding: 'buffer',
        maxBuffer: 32 * 1024 * 1024
      }).catch(() => ({ stdout: Buffer.alloc(0) }));
      if (Buffer.isBuffer(pngBuf) && pngBuf.length > 0) {
        return { found: true, buf: pngBuf, mimeType: 'image/png', fileName: 'clipboard-image.png' };
      }
      const { stdout: osaOut } = await execFileAsync(
        'osascript',
        ['-e', 'try\nset d to (the clipboard as «class PNGf»)\nreturn d\non error\nreturn ""\nend try'],
        { timeout: 3000, maxBuffer: 32 * 1024 * 1024 }
      ).catch(() => ({ stdout: '' }));
      const hexMatch = /^«data PNGf([0-9A-Fa-f]+)»$/i.exec(String(osaOut || '').trim());
      if (hexMatch && hexMatch[1]) {
        const buf = Buffer.from(hexMatch[1], 'hex');
        if (buf.length > 0) return { found: true, buf, mimeType: 'image/png', fileName: 'clipboard-image.png' };
      }
    }
  } catch {}
  return { found: false };
}

export async function openRdpClient(host, port = 3389, { username = '', password = '', targetName = '' } = {}) {
  const cleanHost = String(host || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '');
  const cleanPort = Number(port) || 3389;
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  const cleanTitle = String(targetName || cleanHost).replace(/[\r\n"]/g, '').trim() || cleanHost;
  if (!cleanHost) throw new Error('Thiếu địa chỉ IP/Host của máy đích để mở RDP.');

  if (process.platform === 'win32') {
    spawn('mstsc.exe', [`/v:${cleanHost}:${cleanPort}`], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, client: 'mstsc.exe', target: `${cleanHost}:${cleanPort}` };
  }
  const env = linuxGuiEnv();
  for (const freerdpBin of ['xfreerdp3', 'xfreerdp']) {
    try {
      await execFileAsync('which', [freerdpBin], { timeout: 2000 });
      const args = [
        `/v:${cleanHost}:${cleanPort}`,
        ...(cleanUser ? [`/u:${cleanUser}`] : []),
        '/d:',
        ...(cleanPass ? ['/from-stdin'] : []),
        '/cert:ignore',
        '/dynamic-resolution',
        '+clipboard',
        '/gfx',
        `/t:TunLink — ${cleanTitle}`
      ];
      const child = spawn(freerdpBin, args, {
        detached: true,
        stdio: [cleanPass ? 'pipe' : 'ignore', 'ignore', 'ignore'],
        env
      });
      if (cleanPass && child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.write(`${cleanPass}\n`);
        child.stdin.end();
      }
      child.unref();
      return { ok: true, client: freerdpBin, target: `${cleanHost}:${cleanPort}`, stdinAuth: Boolean(cleanPass) };
    } catch {}
  }
  throw new Error('Ubuntu chưa cài xfreerdp3 / xfreerdp (FreeRDP). Cài nhanh: sudo apt install -y freerdp3-x11 (hoặc freerdp2-x11).');
}

export async function openUrlOnMachine(rawUrl) {
  let clean = String(rawUrl || '').trim();
  if (/^(localhost|127\.0\.0\.1|[\w.-]+\.[a-z]{2,})(:\d+)?(\/|$)/i.test(clean) && !/^[a-z][a-z0-9+.-]*:/i.test(clean)) {
    clean = `http://${clean}`;
  }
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
export function clearCachedPythonBinary() {
  cachedPython = null;
}

function getRealWindowsPythonList() {
  const list = [];
  const seen = new Set();
  const add = (bin, prefix = []) => {
    const clean = String(bin || '').trim();
    if (!clean || /\\Microsoft\\WindowsApps\\python/i.test(clean)) return;
    const key = `${clean.toLowerCase()}|${prefix.join(' ')}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ bin: clean, prefix });
  };
  const roots = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'),
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'C:\\'
  ];
  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    try {
      const dirs = fs.readdirSync(root).filter((d) => /^Python3\d+$/i.test(d)).sort().reverse();
      for (const d of dirs) {
        const exe = path.join(root, d, 'python.exe');
        if (fs.existsSync(exe)) add(exe, []);
      }
    } catch {}
  }
  const launcherLocal = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Launcher', 'py.exe');
  if (fs.existsSync(launcherLocal)) add(launcherLocal, ['-3']);
  add('python', []);
  add('py', ['-3']);
  return list;
}

async function findPythonBinary() {
  if (cachedPython) return cachedPython;
  const env = getEnhancedEnv();
  const candidates = process.platform === 'win32'
    ? getRealWindowsPythonList()
    : [{ bin: 'python3', prefix: [] }, { bin: 'python', prefix: [] }];

  for (const { bin, prefix } of candidates) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        [...prefix, '-c', 'import sys, PIL.Image; print(sys.executable)'],
        { timeout: 4000, windowsHide: true, env }
      );
      const exe = String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || bin;
      if (process.platform === 'win32' && /\\Microsoft\\WindowsApps\\python/i.test(exe)) continue;
      cachedPython = { bin: exe, prefix: [] };
      return cachedPython;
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
    const pyFound = await findPythonBinary();
    if (!pyFound) {
      throw new Error('Windows Remote Desktop cần Python 3 + Pillow (pip install pillow).');
    }
    const args = [...(pyFound.prefix || []), '-u', this.scriptPath];
    this.proc = spawn(pyFound.bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: getEnhancedEnv()
    });
    this.proc.stdin?.on('error', () => {});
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
    try {
      this.proc.stdin.write(JSON.stringify(item.payload) + '\n', 'utf8');
    } catch (err) {
      this.queue.shift();
      clearTimeout(item.timer);
      this.busy = false;
      item.reject(new Error(`Remote desktop worker write failed: ${err?.message || err}`));
      this.pump();
    }
  }
}

const winWorker = new WindowsRemoteWorker();

export function stopRemoteWorkers() {
  winWorker.stop();
}

// Linux GUI display auto-detection (works even under systemd --user on Ubuntu 24.04!)
function linuxGuiEnv() {
  return resolveLinuxGuiEnv(process.env);
}

async function linuxScreenSize() {
  const env = linuxGuiEnv();
  // On GNOME Wayland, query Mutter DisplayConfig for exact physical monitor resolution.
  if (isGnomeWaylandSession(env)) {
    try {
      const { stdout } = await execFileAsync(
        'gdbus',
        [
          'call', '--session',
          '--dest', 'org.gnome.Mutter.DisplayConfig',
          '--object-path', '/org/gnome/Mutter/DisplayConfig',
          '--method', 'org.gnome.Mutter.DisplayConfig.GetCurrentState'
        ],
        { env, timeout: 2500 }
      );
      const mMode = /\((\d+),\s*(\d+),\s*[0-9.]+,\s*[0-9.]+,\s*\[[^\]]*\],\s*\{[^}]*'is-current':\s*<true>/i.exec(String(stdout || ''));
      const mw = Number(mMode?.[1]);
      const mh = Number(mMode?.[2]);
      if (mw > 0 && mh > 0) return { width: mw, height: mh };
    } catch {}
  }
  // Prefer xrandr virtual framebuffer size so multi-monitor X11 desktops match full scrot captures 1:1.
  try {
    const { stdout } = await execFileAsync('xrandr', ['--current'], { env, timeout: 2000 });
    const m = /current\s+(\d+)\s*x\s*(\d+)/i.exec(stdout);
    const w = Number(m?.[1]);
    const h = Number(m?.[2]);
    if (w > 0 && h > 0) return { width: w, height: h };
  } catch {}
  try {
    const { stdout } = await execFileAsync('xdotool', ['getdisplaygeometry'], { env, timeout: 2000 });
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

export const waylandRdpBridge = new WaylandRdpBridge({
  normalizeInputFn: normalizeRemoteInputPayload
});

export function closeWaylandRdpBridges() {
  waylandRdpBridge.closeAll();
}

let cachedMonitors = { at: 0, list: null };

export function parseXrandrMonitors(stdout = '') {
  const out = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = /^\s*(\d+):\s+([+*]*\S+)\s+(\d+)(?:\/\d+)?x(\d+)(?:\/\d+)?([+-]\d+)([+-]\d+)\s+(\S+)/.exec(line);
    if (!m) continue;
    const idx = Number(m[1]);
    const flags = m[2] || '';
    const w = Number(m[3]);
    const h = Number(m[4]);
    const x = Number(m[5]);
    const y = Number(m[6]);
    const name = m[7] || `Display ${idx + 1}`;
    if (w > 0 && h > 0) {
      out.push({
        id: String(idx),
        index: idx,
        name,
        x,
        y,
        width: w,
        height: h,
        primary: flags.includes('*')
      });
    }
  }
  if (out.length > 0 && !out.some((m) => m.primary)) out[0].primary = true;
  return out;
}

export function resolveMonitorRect(monitors = [], monitorId = '') {
  const list = Array.isArray(monitors) ? monitors.filter((m) => m && m.width > 0 && m.height > 0) : [];
  if (list.length === 0) return null;
  const raw = String(monitorId ?? '').trim();
  if (!raw || raw.toLowerCase() === 'all') return null;
  if (raw.toLowerCase() === 'primary') {
    const p = list.find((m) => m.primary) || list[0];
    return { id: p.id, name: p.name, x: Number(p.x) || 0, y: Number(p.y) || 0, width: Number(p.width), height: Number(p.height) };
  }
  const hit = list.find((m) => String(m.id) === raw || String(m.index) === raw || String(m.name || '').toLowerCase() === raw.toLowerCase());
  if (!hit) return null;
  return { id: hit.id, name: hit.name, x: Number(hit.x) || 0, y: Number(hit.y) || 0, width: Number(hit.width), height: Number(hit.height) };
}

export function formatMonitorShortLabel(m = {}, fallbackIdx = 0) {
  const dn = String(m?.displayName || m?.name || m?.connector || '').trim();
  if (dn) return dn.length > 26 ? `${dn.slice(0, 25)}…` : dn;
  return `Màn ${fallbackIdx + 1}`;
}

export function parseMutterMonitorsState(rawJson = '') {
  try {
    const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson || '{}') : rawJson;
    const arr = Array.isArray(parsed?.monitors) ? parsed.monitors : [];
    const out = arr
      .filter((m) => m && Number(m.width) > 0 && Number(m.height) > 0)
      .map((m, idx) => {
        const connector = String(m.connector || m.name || `Display-${idx + 1}`).trim();
        const displayName = String(m.displayName || m.display_name || connector || `Display ${idx + 1}`).trim();
        return {
          id: String(m.id ?? idx),
          index: idx,
          connector,
          name: connector,
          displayName,
          vendor: String(m.vendor || '').trim(),
          product: String(m.product || '').trim(),
          isBuiltin: Boolean(m.isBuiltin ?? m.is_builtin),
          x: Number(m.x) || 0,
          y: Number(m.y) || 0,
          width: Math.round(Number(m.width) || 0),
          height: Math.round(Number(m.height) || 0),
          scale: Number(m.scale) > 0 ? Number(m.scale) : 1,
          primary: Boolean(m.primary)
        };
      });
    if (out.length > 0 && !out.some((m) => m.primary)) out[0].primary = true;
    return out;
  } catch {
    return [];
  }
}

const MUTTER_LIST_MONITORS_PY = `
import json, gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
res = bus.call_sync(
    "org.gnome.Mutter.DisplayConfig",
    "/org/gnome/Mutter/DisplayConfig",
    "org.gnome.Mutter.DisplayConfig",
    "GetCurrentState",
    None, None, Gio.DBusCallFlags.NONE, 1800, None
)
serial, monitors, logical_monitors, props = res.unpack()
phys_map = {}
for m in monitors:
    (conn, vendor, product, sn), modes, mprops = m
    cur = next((md for md in modes if md[6].get("is-current")), None)
    phys_map[conn] = {
        "connector": conn,
        "vendor": vendor or "",
        "product": product or "",
        "displayName": str(mprops.get("display-name") or conn),
        "isBuiltin": bool(mprops.get("is-builtin", False)),
        "width": int(cur[1]) if cur else 0,
        "height": int(cur[2]) if cur else 0,
    }
out = []
for idx, lm in enumerate(logical_monitors):
    x, y, scale, transform, is_primary, lm_mons, lm_props = lm
    conn = lm_mons[0][0] if lm_mons else f"Display-{idx+1}"
    p = phys_map.get(conn, {})
    pw = int(p.get("width") or 0)
    ph = int(p.get("height") or 0)
    sc = float(scale or 1.0)
    if sc > 0 and pw > 0 and ph > 0:
        lw, lh = int(round(pw / sc)), int(round(ph / sc))
    else:
        lw, lh = pw, ph
    out.append({
        "id": str(idx),
        "index": idx,
        "connector": conn,
        "name": conn,
        "displayName": str(p.get("displayName") or conn),
        "vendor": str(p.get("vendor") or ""),
        "product": str(p.get("product") or ""),
        "isBuiltin": bool(p.get("isBuiltin", False)),
        "x": int(x),
        "y": int(y),
        "width": lw,
        "height": lh,
        "scale": sc,
        "primary": bool(is_primary),
    })
print(json.dumps({"serial": serial, "monitors": out}))
`.trim();

const MUTTER_SET_PRIMARY_PY = `
import json, sys, gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib
target = json.loads(sys.argv[1])
t_conn = str(target.get("connector") or "").strip().lower()
t_id = str(target.get("monitorId") or "").strip().lower()
t_name = str(target.get("name") or "").strip().lower()
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
res = bus.call_sync(
    "org.gnome.Mutter.DisplayConfig",
    "/org/gnome/Mutter/DisplayConfig",
    "org.gnome.Mutter.DisplayConfig",
    "GetCurrentState",
    None, None, Gio.DBusCallFlags.NONE, 2000, None
)
serial, monitors, logical_monitors, props = res.unpack()
cur_mode_by_conn = {}
disp_name_by_conn = {}
for m in monitors:
    (conn, vendor, product, sn), modes, mprops = m
    cur = next((md for md in modes if md[6].get("is-current")), None)
    if cur:
        cur_mode_by_conn[conn] = str(cur[0])
    disp_name_by_conn[conn] = str(mprops.get("display-name") or conn).strip().lower()
target_idx = -1
for idx, lm in enumerate(logical_monitors):
    _x, _y, _sc, _tr, _prim, lm_mons, _lp = lm
    conns = [str(c[0]).strip().lower() for c in lm_mons]
    dnames = [disp_name_by_conn.get(str(c[0]), "") for c in lm_mons]
    if t_conn and t_conn in conns:
        target_idx = idx
        break
    if t_id != "" and (str(idx) == t_id or t_id in conns):
        target_idx = idx
        break
    if t_name and (t_name in conns or t_name in dnames):
        target_idx = idx
        break
if target_idx < 0:
    print(json.dumps({"ok": False, "error": "Monitor not found"}))
    sys.exit(0)
new_logical = []
for idx, lm in enumerate(logical_monitors):
    x, y, scale, transform, _prim, lm_mons, _lp = lm
    mon_specs = []
    for c in lm_mons:
        conn = str(c[0])
        mode_id = cur_mode_by_conn.get(conn, "")
        if not mode_id:
            print(json.dumps({"ok": False, "error": f"No current mode for {conn}"}))
            sys.exit(0)
        mon_specs.append((conn, mode_id, {}))
    new_logical.append((int(x), int(y), float(scale), int(transform), bool(idx == target_idx), mon_specs))
params = GLib.Variant("(uua(iiduba(ssa{sv}))a{sv})", (int(serial), 1, new_logical, {}))
bus.call_sync(
    "org.gnome.Mutter.DisplayConfig",
    "/org/gnome/Mutter/DisplayConfig",
    "org.gnome.Mutter.DisplayConfig",
    "ApplyMonitorsConfig",
    params, None, Gio.DBusCallFlags.NONE, 4000, None
)
chosen_conn = str(logical_monitors[target_idx][5][0][0]) if logical_monitors[target_idx][5] else ""
print(json.dumps({"ok": True, "method": "mutter-dbus", "connector": chosen_conn, "index": target_idx}))
`.trim();

export async function listDesktopMonitors({ force = false } = {}) {
  if (!force && cachedMonitors.list && Date.now() - cachedMonitors.at < 4000) {
    return cachedMonitors.list;
  }
  let list = [];
  if (process.platform === 'win32') {
    try {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms',
        '$wmi = @{}',
        'try { Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorID -ErrorAction SilentlyContinue | ForEach-Object { $n = ($_.UserFriendlyName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ }) -join ""; if ($n) { $wmi[$_.InstanceName] = $n } } } catch {}',
        '$names = @($wmi.Values)',
        '$i = 0',
        '[System.Windows.Forms.Screen]::AllScreens | ForEach-Object { $dn = if ($i -lt $names.Count) { $names[$i] } else { $_.DeviceName }; "$($_.DeviceName)|$dn|$($_.Bounds.X)|$($_.Bounds.Y)|$($_.Bounds.Width)|$($_.Bounds.Height)|$($_.Primary)"; $i++ }'
      ].join('; ');
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { timeout: 3500, windowsHide: true });
      list = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, idx) => {
        const [conn, disp, x, y, w, h, prim] = l.split('|');
        const c = (conn || `DISPLAY${idx + 1}`).trim();
        return {
          id: String(idx),
          index: idx,
          connector: c,
          name: c,
          displayName: (disp || c).trim(),
          isBuiltin: false,
          x: Number(x) || 0,
          y: Number(y) || 0,
          width: Number(w) || 1920,
          height: Number(h) || 1080,
          scale: 1,
          primary: /^true$/i.test(prim || '')
        };
      });
    } catch {}
    if (list.length === 0) list = [{ id: '0', index: 0, connector: 'DISPLAY1', name: 'Display 1', displayName: 'Display 1', isBuiltin: false, x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true }];
  } else if (process.platform === 'linux') {
    const env = linuxGuiEnv();
    try {
      const { stdout } = await execFileAsync('python3', ['-c', MUTTER_LIST_MONITORS_PY], { env, timeout: 2500 });
      list = parseMutterMonitorsState(stdout);
    } catch {}
    if (list.length === 0) {
      try {
        const { stdout } = await execFileAsync('xrandr', ['--listmonitors'], { env, timeout: 2000 });
        list = parseXrandrMonitors(stdout).map((m) => ({
          ...m,
          connector: m.name,
          displayName: m.name,
          isBuiltin: /^eDP|^LVDS/i.test(m.name),
          scale: 1
        }));
      } catch {}
    }
    if (list.length === 0) {
      const sz = await linuxScreenSize();
      list = [{ id: '0', index: 0, connector: 'Display-1', name: 'Display 1', displayName: 'Display 1', isBuiltin: false, x: 0, y: 0, width: sz.width, height: sz.height, scale: 1, primary: true }];
    }
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('system_profiler', ['SPDisplaysDataType', '-json'], { timeout: 3500 });
      const data = JSON.parse(String(stdout || '{}'));
      let idx = 0;
      for (const gpu of data?.SPDisplaysDataType || []) {
        for (const nd of gpu?.spdisplays_ndrvs || []) {
          const resStr = String(nd?._spdisplays_pixels || nd?._spdisplays_resolution || '');
          const m = /(\d+)\s*x\s*(\d+)/.exec(resStr);
          const w = m ? Number(m[1]) : 1920;
          const h = m ? Number(m[2]) : 1080;
          const dn = String(nd?._name || `Display ${idx + 1}`).trim();
          list.push({
            id: String(idx),
            index: idx,
            connector: `Display-${idx + 1}`,
            name: dn,
            displayName: dn,
            isBuiltin: /built-in|color lcd/i.test(dn) || nd?.spdisplays_connection_type === 'spdisplays_internal',
            x: 0,
            y: 0,
            width: w,
            height: h,
            scale: 1,
            primary: nd?.spdisplays_main === 'spdisplays_yes' || idx === 0
          });
          idx += 1;
        }
      }
    } catch {}
    if (list.length === 0) list = [{ id: '0', index: 0, connector: 'Display-1', name: 'Display 1', displayName: 'Display 1', isBuiltin: false, x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true }];
  } else {
    list = [{ id: '0', index: 0, connector: 'Display-1', name: 'Display 1', displayName: 'Display 1', isBuiltin: false, x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true }];
  }
  if (list.length > 0 && !list.some((m) => m.primary)) list[0].primary = true;
  cachedMonitors = { at: Date.now(), list };
  return list;
}

export async function setPrimaryDesktopMonitor(
  { monitorId = '', connector = '', name = '' } = {},
  { platform = process.platform, execFileFn = execFileAsync } = {}
) {
  if (platform !== 'linux') {
    return { ok: false, error: 'Chuyển màn hình chính tự động hiện hỗ trợ Linux GNOME/X11.' };
  }
  const env = linuxGuiEnv();
  const payload = JSON.stringify({
    monitorId: monitorId === undefined || monitorId === null ? '' : String(monitorId),
    connector: String(connector || '').trim(),
    name: String(name || '').trim()
  });

  let switched = false;
  let method = '';
  let lastErr = '';

  // Priority 1: GNOME Mutter DisplayConfig D-Bus (works natively on Wayland & GNOME X11, makes gnome-remote-desktop mirror chosen monitor)
  try {
    const { stdout } = await execFileFn('python3', ['-c', MUTTER_SET_PRIMARY_PY, payload], { env, timeout: 5000 });
    const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
    if (parsed?.ok) {
      switched = true;
      method = parsed.method || 'mutter-dbus';
    } else if (parsed?.error) {
      lastErr = String(parsed.error);
    }
  } catch (err) {
    lastErr = err?.message || 'mutter-dbus failed';
  }

  // Priority 2: xrandr fallback for non-GNOME X11 sessions
  if (!switched) {
    try {
      const curList = await listDesktopMonitors({ force: true });
      const rawKey = String(connector || monitorId || name || '').trim().toLowerCase();
      const target = curList.find((m) =>
        (connector && String(m.connector || m.name || '').toLowerCase() === String(connector).trim().toLowerCase()) ||
        (rawKey !== '' && (String(m.id) === rawKey || String(m.index) === rawKey || String(m.name || '').toLowerCase() === rawKey || String(m.displayName || '').toLowerCase() === rawKey))
      );
      if (target && (target.connector || target.name)) {
        const outName = String(target.connector || target.name);
        await execFileFn('xrandr', ['--output', outName, '--primary'], { env, timeout: 3000 });
        switched = true;
        method = 'xrandr';
      }
    } catch (err) {
      if (!lastErr) lastErr = err?.message || 'xrandr failed';
    }
  }

  if (!switched) {
    return { ok: false, error: lastErr || 'Không chuyển được màn hình chính trên máy đích.' };
  }

  cachedMonitors = { at: 0, list: null };
  await new Promise((r) => setTimeout(r, 250));
  const monitors = await listDesktopMonitors({ force: true }).catch(() => []);
  const selectedMonitor = monitors.find((m) => m.primary) || monitors[0] || null;
  return { ok: true, method, selectedMonitor, monitors };
}

async function linuxCaptureScreen(quality = 60, maxWidth = 1280, { monitor = '', waylandRdpFallback = null } = {}) {
  const env = linuxGuiEnv();
  const gnomeWayland = isGnomeWaylandSession(env);
  const monitors = await listDesktopMonitors().catch(() => []);
  const monitorRect = resolveMonitorRect(monitors, monitor);

  // On Ubuntu GNOME Wayland, route Remote Web through the headless Web-RDP bridge pointed at 127.0.0.1:3389 when available.
  // Use FULL physical monitor resolution for Xvfb so GNOME RDP is never top-left cropped, then crop (optional monitor) & scale down to maxWidth.
  if (gnomeWayland) {
    if (waylandRdpFallback?.username && waylandRdpFallback?.password && await waylandRdpBridge.isAvailable().catch(() => false)) {
      const phys = await linuxScreenSize();
      const capW = Math.max(1280, Math.min(3840, Number(phys.width) || 1920));
      const capH = Math.max(720, Math.min(2160, Number(phys.height) || 1080));
      return waylandRdpBridge.captureFrame(
        {
          key: waylandRdpFallback.key || 'local',
          host: waylandRdpFallback.host || '127.0.0.1',
          port: Number(waylandRdpFallback.port) || 3389,
          username: waylandRdpFallback.username,
          password: waylandRdpFallback.password,
          width: capW,
          height: capH
        },
        { quality, maxWidth, monitorRect }
      );
    }
    const err = new Error('Máy đích đang chạy GNOME Wayland — tự chuyển sang RDP 60fps hoặc Wayland Web-RDP bridge.');
    err.code = 'WAYLAND_NOT_SUPPORTED';
    throw err;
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

    // Optionally crop to the selected monitor, then resize smoothly with Pillow (never crops top-left unintentionally!)
    let rawWidth = 0;
    let rawHeight = 0;
    let outWidth = 0;
    let outHeight = 0;
    const cropSpec = monitorRect
      ? `${Math.max(0, Math.round(monitorRect.x))},${Math.max(0, Math.round(monitorRect.y))},${Math.round(monitorRect.width)},${Math.round(monitorRect.height)}`
      : '';
    try {
      const { stdout: dimOut } = await execFileAsync(
        'python3',
        [
          '-c',
          `from PIL import Image; im=Image.open("${tmpFile}"); w,h=im.size; ` +
          (cropSpec
            ? `mx,my,mw0,mh0=map(int,"${cropSpec}".split(",")); x0=max(0,min(w-1,mx)); y0=max(0,min(h-1,my)); x1=max(x0+1,min(w,mx+mw0)); y1=max(y0+1,min(h,my+mh0)); im=im.crop((x0,y0,x1,y1)) if (x1-x0<w or y1-y0<h) else im; w,h=im.size; `
            : '') +
          `nw,nh=(${mw}, max(1, int(round(h*${mw}/w)))) if w>${mw} else (w,h); ` +
          `resample=getattr(getattr(Image,"Resampling",Image),"LANCZOS",Image.BILINEAR); ` +
          `im=(im.resize((nw, nh), resample) if (nw,nh)!=(w,h) else im); ` +
          `im.convert("RGB").save("${tmpFile}", "JPEG", quality=${q}); print(f"{w}x{h}->{nw}x{nh}")`
        ],
        { timeout: 4000 }
      );
      const dm = /^(\d+)x(\d+)->(\d+)x(\d+)$/.exec(String(dimOut || '').trim());
      if (dm) {
        rawWidth = Number(dm[1]);
        rawHeight = Number(dm[2]);
        outWidth = Number(dm[3]);
        outHeight = Number(dm[4]);
      }
    } catch {
      // keep raw captured file if python3/PIL unavailable
    }

    const buf = fs.readFileSync(tmpFile);
    const { width, height } = await linuxScreenSize();
    return {
      buffer: buf,
      width: outWidth || (monitorRect ? monitorRect.width : width),
      height: outHeight || (monitorRect ? monitorRect.height : height),
      rawWidth: rawWidth || (monitorRect ? monitorRect.width : width),
      rawHeight: rawHeight || (monitorRect ? monitorRect.height : height),
      ...(monitorRect ? { monitorRect } : {})
    };
  } catch (err) {
    if (String(err.stderr || '').includes('__NO_SCREEN_TOOL__')) {
      throw new Error('Ubuntu chưa có công cụ chụp màn hình. Chạy: sudo apt install -y scrot xdotool xclip');
    }
    throw new Error(`Không chụp được màn hình Linux: ${err.stderr || err.message}`);
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
  }
}

export function normalizeRemoteInputPayload(payload = {}, screenSize = { width: 1920, height: 1080 }) {
  const raw = payload && typeof payload === 'object' ? { ...payload } : {};
  const w = Math.max(1, Number(screenSize?.width) || 1920);
  const h = Math.max(1, Number(screenSize?.height) || 1080);

  let cmd = String(raw.cmd || raw.type || raw.action || '').trim().toLowerCase();
  let button = String(raw.button || 'left').trim().toLowerCase();

  if (cmd === 'text') cmd = 'type';
  else if (cmd === 'mousemove' || cmd === 'mouse_move') cmd = 'move';
  else if (cmd === 'scroll') cmd = 'wheel';
  else if (cmd === 'right_click' || cmd === 'rightclick') {
    cmd = 'click';
    button = 'right';
  } else if (cmd === 'double_click' || cmd === 'doubleclick') {
    cmd = 'dblclick';
  }

  const normCoord = (val, dim, fallback = 0) => {
    if (val === undefined || val === null || val === '') return fallback;
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    if (n > 1) return Math.max(0, Math.min(1, n / dim));
    return Math.max(0, Math.min(1, n));
  };

  const out = {
    ...raw,
    cmd,
    button
  };

  if (raw.nx !== undefined || raw.x !== undefined) {
    out.nx = normCoord(raw.nx !== undefined ? raw.nx : raw.x, w, 0.5);
  }
  if (raw.ny !== undefined || raw.y !== undefined) {
    out.ny = normCoord(raw.ny !== undefined ? raw.ny : raw.y, h, 0.5);
  }
  if (cmd === 'drag') {
    out.fromNx = normCoord(raw.fromNx !== undefined ? raw.fromNx : raw.fromX, w, out.nx ?? 0.3);
    out.fromNy = normCoord(raw.fromNy !== undefined ? raw.fromNy : raw.fromY, h, out.ny ?? 0.5);
    out.toNx = normCoord(raw.toNx !== undefined ? raw.toNx : raw.toX, w, 0.7);
    out.toNy = normCoord(raw.toNy !== undefined ? raw.toNy : raw.toY, h, out.ny ?? 0.5);
  }
  if (cmd === 'wheel') {
    out.delta = Number.isFinite(Number(raw.delta)) ? Number(raw.delta) : -120;
  }
  if (cmd === 'type' || cmd === 'paste') {
    out.text = String(raw.text ?? '');
  }
  if (cmd === 'key') {
    out.key = String(raw.key || 'enter');
  }
  return out;
}

async function linuxRemoteInput(payload, { waylandRdpFallback = null } = {}) {
  const env = linuxGuiEnv();
  if (isGnomeWaylandSession(env)) {
    if (waylandRdpFallback?.username && waylandRdpFallback?.password && await waylandRdpBridge.isAvailable().catch(() => false)) {
      return waylandRdpBridge.sendInput(
        {
          key: waylandRdpFallback.key || 'local',
          host: waylandRdpFallback.host || '127.0.0.1',
          port: Number(waylandRdpFallback.port) || 3389,
          username: waylandRdpFallback.username,
          password: waylandRdpFallback.password
        },
        payload
      );
    }
    // Check Wayland-native input tools (ydotool / dotool) before failing cleanly
    const normWl = normalizeRemoteInputPayload(payload, await linuxScreenSize());
    try {
      await execFileAsync('which', ['ydotool'], { env, timeout: 1500 });
      if (normWl.cmd === 'click' || normWl.cmd === 'dblclick') {
        await execFileAsync('ydotool', ['click', normWl.button === 'right' ? '0xC1' : '0xC0'], { env, timeout: 2500 });
        return { ok: true, method: 'ydotool' };
      }
      if (normWl.cmd === 'wheel') {
        await execFileAsync('ydotool', ['mousemove', '--wheel', '-y', String(Number(normWl.delta) > 0 ? 3 : -3)], { env, timeout: 2500 }).catch(() => {});
        return { ok: true, method: 'ydotool' };
      }
    } catch {}
    const err = new Error('Đích chạy GNOME Wayland — hãy dùng RDP 60fps hoặc Wayland Web-RDP bridge để điều khiển chuột/phím.');
    err.code = 'WAYLAND_NOT_SUPPORTED';
    throw err;
  }
  const size = await linuxScreenSize();
  const { width, height } = size;
  const monRect = (payload?.monitorRect && Number(payload.monitorRect.width) > 0 && Number(payload.monitorRect.height) > 0)
    ? {
        x: Number(payload.monitorRect.x) || 0,
        y: Number(payload.monitorRect.y) || 0,
        width: Number(payload.monitorRect.width),
        height: Number(payload.monitorRect.height)
      }
    : (payload?.monitor ? resolveMonitorRect(await listDesktopMonitors().catch(() => []), payload.monitor) : null);
  const norm = normalizeRemoteInputPayload(payload, monRect ? { width: monRect.width, height: monRect.height } : size);
  const cmd = norm.cmd;
  const mapX = (nxVal) => (monRect ? monRect.x + Math.round(Number(nxVal ?? 0.5) * monRect.width) : Math.round(Number(nxVal ?? 0.5) * width));
  const mapY = (nyVal) => (monRect ? monRect.y + Math.round(Number(nyVal ?? 0.5) * monRect.height) : Math.round(Number(nyVal ?? 0.5) * height));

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
    await ensureXdotool(['mousemove', String(mapX(norm.nx)), String(mapY(norm.ny))]);
    return { ok: true };
  }
  if (cmd === 'mousedown' || cmd === 'mouseup') {
    const btn = norm.button === 'right' ? '3' : norm.button === 'middle' ? '2' : '1';
    await ensureXdotool(['mousemove', String(mapX(norm.nx)), String(mapY(norm.ny)), cmd, btn]);
    return { ok: true };
  }
  if (cmd === 'click' || cmd === 'dblclick') {
    const btn = norm.button === 'right' ? '3' : norm.button === 'middle' ? '2' : '1';
    const args = ['mousemove', String(mapX(norm.nx)), String(mapY(norm.ny)), 'click'];
    if (cmd === 'dblclick') args.push('--repeat', '2', '--delay', '60');
    args.push(btn);
    await ensureXdotool(args);
    return { ok: true };
  }
  if (cmd === 'drag') {
    const btn = norm.button === 'right' ? '3' : norm.button === 'middle' ? '2' : '1';
    await ensureXdotool([
      'mousemove', String(mapX(norm.fromNx ?? 0.3)), String(mapY(norm.fromNy ?? 0.5)),
      'mousedown', btn,
      'mousemove', String(mapX(norm.toNx ?? 0.7)), String(mapY(norm.toNy ?? 0.5)),
      'mouseup', btn
    ]);
    return { ok: true };
  }
  if (cmd === 'wheel') {
    const btn = Number(norm.delta) > 0 ? '4' : '5';
    await ensureXdotool(['click', '--repeat', '3', '--delay', '25', btn]).catch(() => {});
    return { ok: true };
  }
  if (cmd === 'paste' || (cmd === 'type' && (norm.useClipboard || /[^\x20-\x7E]/.test(String(norm.text || ''))))) {
    const txt = String(norm.text || '');
    try {
      await setClipboardText(txt);
      await ensureXdotool(['key', 'ctrl+v']);
      return { ok: true, method: 'clipboard-paste' };
    } catch {
      if (cmd === 'paste') throw new Error('Không thể dán văn bản qua clipboard.');
    }
  }
  if (cmd === 'type') {
    await ensureXdotool(['type', '--delay', '12', String(norm.text || '')]);
    return { ok: true };
  }
  if (cmd === 'key') {
    const map = {
      enter: 'Return', return: 'Return', backspace: 'BackSpace', tab: 'Tab',
      escape: 'Escape', esc: 'Escape', space: 'space', delete: 'Delete', del: 'Delete',
      home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down',
      left: 'Left', up: 'Up', right: 'Right', down: 'Down',
      ctrl: 'Control_L', control: 'Control_L', alt: 'Alt_L', shift: 'Shift_L',
      win: 'Super_L', super: 'Super_L', meta: 'Super_L',
      f1: 'F1', f2: 'F2', f3: 'F3', f4: 'F4', f5: 'F5', f6: 'F6',
      f7: 'F7', f8: 'F8', f9: 'F9', f10: 'F10', f11: 'F11', f12: 'F12',
      volume_up: 'XF86AudioRaiseVolume', volume_down: 'XF86AudioLowerVolume', volume_mute: 'XF86AudioMute'
    };
    const parts = String(norm.key || '').split('+').map((p) => {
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
    `  "key" { $raw = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${keyB64}")).Trim().ToLower(); $map = @{"enter"="{ENTER}";"return"="{ENTER}";"backspace"="{BS}";"tab"="{TAB}";"escape"="{ESC}";"esc"="{ESC}";"space"=" ";"delete"="{DEL}";"del"="{DEL}";"left"="{LEFT}";"up"="{UP}";"right"="{RIGHT}";"down"="{DOWN}";"home"="{HOME}";"end"="{END}";"pageup"="{PGUP}";"pagedown"="{PGDN}"}; $parts = $raw -split '\\+'; $mods = ''; foreach ($p in $parts[0..([Math]::Max(0,$parts.Length-2))]) { if ($p -eq 'ctrl' -or $p -eq 'control') { $mods += '^' } elseif ($p -eq 'alt') { $mods += '%' } elseif ($p -eq 'shift') { $mods += '+' } }; $leaf = if ($parts.Length -gt 0) { $parts[$parts.Length-1] } else { '' }; if ($parts.Length -eq 1 -and ($leaf -eq 'win' -or $leaf -eq 'super' -or $leaf -eq 'meta')) { [System.Windows.Forms.SendKeys]::SendWait("^{ESC}") } elseif ($map.ContainsKey($leaf)) { [System.Windows.Forms.SendKeys]::SendWait($mods + $map[$leaf]) } elseif ($leaf.Length -eq 1) { [System.Windows.Forms.SendKeys]::SendWait($mods + $leaf) } else { [System.Windows.Forms.SendKeys]::SendWait($mods + $leaf) } }`,
    '}'
  ].join(' ');

  await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
    timeout: 6000,
    windowsHide: true
  });
  return { ok: true, fallback: 'powershell' };
}

export async function captureScreenJpeg({ quality = 60, maxWidth = 1280, monitor = '', waylandRdpFallback = null } = {}) {
  const q = Math.max(20, Math.min(90, Number(quality) || 60));
  const mw = Math.max(640, Math.min(1920, Number(maxWidth) || 1280));

  if (process.platform === 'win32') {
    const monitors = await listDesktopMonitors().catch(() => []);
    const monitorRect = resolveMonitorRect(monitors, monitor);
    try {
      const res = await winWorker.send({ cmd: 'screen', quality: q, maxWidth: mw, ...(monitorRect ? { monitorRect } : {}) }, 10000);
      return {
        buffer: Buffer.from(res.jpeg, 'base64'),
        width: res.width,
        height: res.height,
        ...(monitorRect ? { monitorRect } : {})
      };
    } catch (err) {
      if (/(Python|Pillow|PIL|exit|No module)/i.test(String(err?.message || ''))) {
        return windowsPowerShellCaptureJpeg(q, mw);
      }
      throw err;
    }
  }
  return linuxCaptureScreen(q, mw, { monitor, waylandRdpFallback });
}

export async function sendRemoteInput(payload, { waylandRdpFallback = null } = {}) {
  const norm = normalizeRemoteInputPayload(payload);
  if (process.platform === 'win32') {
    const sendWin = async (p) => {
      try {
        return await winWorker.send(p, 5000);
      } catch (err) {
        if (/(Python|Pillow|PIL|exit|No module)/i.test(String(err?.message || ''))) {
          return windowsPowerShellInput(p);
        }
        throw err;
      }
    };
    if (norm.cmd === 'drag') {
      await sendWin({ cmd: 'mousedown', nx: norm.fromNx, ny: norm.fromNy, button: norm.button });
      await sendWin({ cmd: 'move', nx: norm.toNx, ny: norm.toNy });
      return sendWin({ cmd: 'mouseup', nx: norm.toNx, ny: norm.toNy, button: norm.button });
    }
    if (norm.cmd === 'paste') {
      return sendWin({ cmd: 'type', text: norm.text });
    }
    return sendWin(norm);
  }
  return linuxRemoteInput(payload, { waylandRdpFallback });
}

export async function getActiveDesktopWindow() {
  if (process.platform === 'win32') {
    try {
      const ps = [
        'Add-Type -MemberDefinition "[DllImport(\\"user32.dll\\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\\"user32.dll\\")] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int count);" -Name WinApi -Namespace TunLink;',
        '$h = [TunLink.WinApi]::GetForegroundWindow();',
        '$sb = New-Object System.Text.StringBuilder 256;',
        '[void][TunLink.WinApi]::GetWindowText($h, $sb, 256);',
        'Write-Output "$h|$($sb.ToString())"'
      ].join(' ');
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 4000, windowsHide: true });
      const [id, ...rest] = String(stdout || '').trim().split('|');
      return { ok: true, windowId: id || '', title: rest.join('|').trim() };
    } catch (err) {
      return { ok: false, windowId: '', title: '', error: err.message };
    }
  }
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true'], { timeout: 3000 });
      return { ok: true, windowId: '', title: String(stdout || '').trim() };
    } catch (err) {
      return { ok: false, windowId: '', title: '', error: err.message };
    }
  }
  const env = linuxGuiEnv();
  if (isGnomeWaylandSession(env)) {
    return { ok: false, windowId: '', title: '', error: 'GNOME Wayland không hỗ trợ đọc cửa sổ qua xdotool.' };
  }
  try {
    const { stdout: widRaw } = await execFileAsync('xdotool', ['getactivewindow'], { env, timeout: 2500 });
    const wid = String(widRaw || '').trim();
    if (!wid) return { ok: true, windowId: '', title: '' };
    const { stdout: nameRaw } = await execFileAsync('xdotool', ['getwindowname', wid], { env, timeout: 2500 }).catch(() => ({ stdout: '' }));
    return { ok: true, windowId: wid, title: String(nameRaw || '').trim() };
  } catch (err) {
    return { ok: false, windowId: '', title: '', error: err.message };
  }
}

export async function listDesktopWindows(limit = 20) {
  const maxItems = Math.max(1, Math.min(50, Number(limit) || 20));
  if (process.platform === 'win32') {
    try {
      const ps = `Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First ${maxItems} Id, MainWindowTitle | ConvertTo-Json -Compress`;
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 5000, windowsHide: true });
      const raw = JSON.parse(String(stdout || '[]'));
      const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
      return { ok: true, windows: arr.map((w) => ({ id: String(w.Id || ''), title: String(w.MainWindowTitle || '').trim() })) };
    } catch (err) {
      return { ok: false, windows: [], error: err.message };
    }
  }
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', 'tell application "System Events" to get name of every application process whose background only is false'], { timeout: 3000 });
      const windows = String(stdout || '').split(',').map((s, idx) => ({ id: String(idx + 1), title: s.trim() })).filter((w) => w.title).slice(0, maxItems);
      return { ok: true, windows };
    } catch (err) {
      return { ok: false, windows: [], error: err.message };
    }
  }
  const env = linuxGuiEnv();
  if (isGnomeWaylandSession(env)) {
    return { ok: false, windows: [], error: 'GNOME Wayland chặn liệt kê cửa sổ X11.' };
  }
  try {
    const { stdout } = await execFileAsync('xdotool', ['search', '--onlyvisible', '--name', '.*'], { env, timeout: 3500 });
    const ids = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const windows = [];
    for (const id of ids.slice(0, maxItems * 2)) {
      if (windows.length >= maxItems) break;
      const { stdout: titleRaw } = await execFileAsync('xdotool', ['getwindowname', id], { env, timeout: 1500 }).catch(() => ({ stdout: '' }));
      const title = String(titleRaw || '').trim();
      if (title) windows.push({ id, title });
    }
    return { ok: true, windows };
  } catch (err) {
    return { ok: false, windows: [], error: err.message };
  }
}

export async function focusDesktopWindow(query = '') {
  const clean = String(query || '').trim();
  if (!clean) throw new Error('Thiếu tên cửa sổ cần kích hoạt.');
  if (process.platform === 'win32') {
    const b64 = Buffer.from(clean, 'utf8').toString('base64');
    const ps = [
      `$q = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${b64}")).ToLower();`,
      '$p = Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.ToLower().Contains($q) } | Select-Object -First 1;',
      'if (-not $p) { throw "Không tìm thấy cửa sổ phù hợp" }',
      'Add-Type -AssemblyName Microsoft.VisualBasic;',
      '[Microsoft.VisualBasic.Interaction]::AppActivate($p.Id);',
      'Write-Output "$($p.Id)|$($p.MainWindowTitle)"'
    ].join(' ');
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 5000, windowsHide: true });
    const [id, ...rest] = String(stdout || '').trim().split('|');
    return { ok: true, windowId: id || '', title: rest.join('|').trim() };
  }
  if (process.platform === 'darwin') {
    await execFileAsync('osascript', ['-e', `tell application "${clean.replace(/"/g, '\\"')}" to activate`], { timeout: 4000 });
    return { ok: true, windowId: '', title: clean };
  }
  const env = linuxGuiEnv();
  if (isGnomeWaylandSession(env)) {
    throw new Error('Ubuntu đang dùng GNOME Wayland (chặn focus cửa sổ qua xdotool).');
  }
  const listRes = await listDesktopWindows(40);
  const low = clean.toLowerCase();
  const match = (listRes.windows || []).find((w) => w.title.toLowerCase().includes(low));
  if (!match) {
    throw new Error(`Không tìm thấy cửa sổ nào khớp "${clean}".`);
  }
  await execFileAsync('xdotool', ['windowactivate', '--sync', match.id], { env, timeout: 4000 });
  return { ok: true, windowId: match.id, title: match.title };
}

// =========================================================
// 4. Machine Display, Brightness, Power & Lid Settings
// =========================================================
export const MACHINE_SETTING_ACTIONS = new Set([
  'screen_off',
  'screen_on',
  'brightness_up',
  'brightness_down',
  'brightness_max',
  'brightness_min',
  'brightness_set',
  'disable_auto_sleep',
  'enable_auto_sleep',
  'disable_auto_screen_off',
  'enable_auto_screen_off',
  'disable_auto_shutdown',
  'enable_auto_shutdown',
  'lid_ignore',
  'lid_sleep',
  'power_plan_performance',
  'power_plan_balanced',
  'always_on_mode',
  'disable_always_on_mode'
]);

function buildLinuxScreenOffCmd() {
  return (
    'sleep 0.4; ' +
    'if [ "$XDG_SESSION_TYPE" = "wayland" ] || [ -n "$WAYLAND_DISPLAY" ]; then ' +
    'busctl --user call org.gnome.Mutter.DisplayConfig /org/gnome/Mutter/DisplayConfig org.freedesktop.DBus.Properties Set ssv org.gnome.Mutter.DisplayConfig PowerSaveMode i 3 2>/dev/null || ' +
    'gdbus call --session --dest org.gnome.Mutter.DisplayConfig --object-path /org/gnome/Mutter/DisplayConfig --method org.freedesktop.DBus.Properties.Set org.gnome.Mutter.DisplayConfig PowerSaveMode "<int32 3>" 2>/dev/null || ' +
    '(xset s off && xset +dpms && xset dpms force off) 2>/dev/null || true; ' +
    'else ' +
    '(xset s off && xset +dpms && xset dpms force off) 2>/dev/null || true; ' +
    'busctl --user call org.gnome.Mutter.DisplayConfig /org/gnome/Mutter/DisplayConfig org.freedesktop.DBus.Properties Set ssv org.gnome.Mutter.DisplayConfig PowerSaveMode i 3 2>/dev/null || ' +
    'gdbus call --session --dest org.gnome.Mutter.DisplayConfig --object-path /org/gnome/Mutter/DisplayConfig --method org.freedesktop.DBus.Properties.Set org.gnome.Mutter.DisplayConfig PowerSaveMode "<int32 3>" 2>/dev/null || true; ' +
    'fi'
  );
}

function buildLinuxScreenOnCmd() {
  return '(xset +dpms && xset dpms force on && xset s reset) 2>/dev/null || true; busctl --user call org.gnome.Mutter.DisplayConfig /org/gnome/Mutter/DisplayConfig org.freedesktop.DBus.Properties Set ssv org.gnome.Mutter.DisplayConfig PowerSaveMode i 0 2>/dev/null || gdbus call --session --dest org.gnome.Mutter.DisplayConfig --object-path /org/gnome/Mutter/DisplayConfig --method org.freedesktop.DBus.Properties.Set org.gnome.Mutter.DisplayConfig PowerSaveMode "<int32 0>" 2>/dev/null || true; brightnessctl --restore 2>/dev/null || true';
}

function buildLinuxEnableAutoScreenOffCmd(seconds = 900) {
  const sec = Math.max(60, Math.min(86400, Math.round(Number(seconds) || 900)));
  return (
    `gsettings set org.gnome.desktop.session idle-delay ${sec} 2>/dev/null || true; ` +
    'gsettings set org.gnome.desktop.screensaver idle-activation-enabled true 2>/dev/null || true; ' +
    'gsettings set org.gnome.settings-daemon.plugins.power idle-dim true 2>/dev/null || true; ' +
    `(xset s off && xset +dpms && xset dpms ${sec} ${sec} ${sec}) 2>/dev/null || true`
  );
}

/**
 * Parse AC and DC hex values from `powercfg /query` output (English + localized fallback).
 */
export function parsePowercfgIndices(raw) {
  const text = String(raw || '');
  const acMatch = text.match(/Current AC Power Setting Index:\s*0x([0-9a-fA-F]+)/i);
  const dcMatch = text.match(/Current DC Power Setting Index:\s*0x([0-9a-fA-F]+)/i);
  if (acMatch || dcMatch) {
    return {
      ac: acMatch ? parseInt(acMatch[1], 16) : null,
      dc: dcMatch ? parseInt(dcMatch[1], 16) : null
    };
  }
  const hexMatches = [...text.matchAll(/:\s*0x([0-9a-fA-F]{6,8})\b/g)];
  if (hexMatches.length >= 2) {
    const lastTwo = hexMatches.slice(-2);
    return {
      ac: parseInt(lastTwo[0][1], 16),
      dc: parseInt(lastTwo[1][1], 16)
    };
  }
  if (hexMatches.length === 1) {
    return {
      ac: parseInt(hexMatches[0][1], 16),
      dc: null
    };
  }
  return { ac: null, dc: null };
}

async function runPowerShellCommand(psScript, timeout = 8000) {
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  return execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { timeout, windowsHide: true }
  );
}

function buildWinResilientPowercfgPs(commands = []) {
  const safeBody = commands
    .filter(Boolean)
    .map((c) => `try { ${c} 2>$null | Out-Null } catch {}`)
    .join('; ');
  return `$ErrorActionPreference = "Continue"; ${safeBody}; try { powercfg /setactive SCHEME_CURRENT 2>$null | Out-Null } catch {}`;
}

async function getWindowsMachineSettingsStatus() {
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue";',
    '$b = $null;',
    '$wmi = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Select-Object -First 1;',
    'if ($wmi) { $b = [int]$wmi.CurrentBrightness }',
    '$scheme = (powercfg /getactivescheme) -join " ";',
    '$sleepQ = (powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE) -join "`n";',
    '$hibQ = (powercfg /query SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE) -join "`n";',
    '$vidQ = (powercfg /query SCHEME_CURRENT SUB_VIDEO VIDEOIDLE) -join "`n";',
    '$lidQ = (powercfg /query SCHEME_CURRENT SUB_BUTTONS LIDACTION) -join "`n";',
    '$bat = Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1;',
    '@{ brightness = $b; scheme = $scheme; sleepQ = $sleepQ; hibQ = $hibQ; vidQ = $vidQ; lidQ = $lidQ; hasBattery = [bool]$bat } | ConvertTo-Json -Compress'
  ].join(' ');

  let parsed = {};
  try {
    const { stdout } = await runPowerShellCommand(ps, 6000);
    parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
  } catch {}

  const sleepIdx = parsePowercfgIndices(parsed.sleepQ);
  const hibIdx = parsePowercfgIndices(parsed.hibQ);
  const vidIdx = parsePowercfgIndices(parsed.vidQ);
  const lidIdx = parsePowercfgIndices(parsed.lidQ);
  const hasLid = Boolean(parsed.hasBattery) || lidIdx.ac !== null || lidIdx.dc !== null;
  const schemeText = String(parsed.scheme || '');
  const plan = /8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c/i.test(schemeText)
    ? 'high_performance'
    : /a1841308-3541-4fab-bc81-f71556f20b4a/i.test(schemeText)
    ? 'power_saver'
    : 'balanced';

  const guard = powerGuard.getStatus();
  const osSleepOff = sleepIdx.ac === 0 && (sleepIdx.dc === null || sleepIdx.dc === 0);
  const osScreenOff = vidIdx.ac === 0 && (vidIdx.dc === null || vidIdx.dc === 0);
  const osHibOff = hibIdx.ac === 0 && (hibIdx.dc === null || hibIdx.dc === 0);
  const osLidIgnore = lidIdx.ac === 0 && (lidIdx.dc === null || lidIdx.dc === 0);

  return {
    ok: true,
    platform: 'win32',
    brightness: {
      supported: typeof parsed.brightness === 'number',
      percent: typeof parsed.brightness === 'number' ? parsed.brightness : null
    },
    autoSleep: {
      supported: sleepIdx.ac !== null || guard.locks.includes('sleep'),
      disabled: osSleepOff || guard.locks.includes('sleep'),
      guardActive: guard.locks.includes('sleep'),
      acMinutes: sleepIdx.ac != null ? Math.round(sleepIdx.ac / 60) : null,
      dcMinutes: sleepIdx.dc != null ? Math.round(sleepIdx.dc / 60) : null
    },
    autoScreenOff: {
      supported: vidIdx.ac !== null || guard.locks.includes('idle'),
      disabled: osScreenOff || guard.locks.includes('idle'),
      guardActive: guard.locks.includes('idle'),
      acMinutes: vidIdx.ac != null ? Math.round(vidIdx.ac / 60) : null,
      dcMinutes: vidIdx.dc != null ? Math.round(vidIdx.dc / 60) : null
    },
    autoShutdown: {
      supported: true,
      disabled: osHibOff || Boolean(guard.policy.disableAutoShutdown || guard.locks.includes('sleep')),
      guardActive: Boolean(guard.policy.disableAutoShutdown || guard.locks.includes('sleep')),
      scheduled: Boolean(guard.policy.scheduledShutdownAt),
      scheduledAt: guard.policy.scheduledShutdownAt || null,
      hibernateAcMinutes: hibIdx.ac != null ? Math.round(hibIdx.ac / 60) : null,
      hibernateDcMinutes: hibIdx.dc != null ? Math.round(hibIdx.dc / 60) : null
    },
    lidAction: {
      supported: hasLid,
      ignoreOnLidClose: hasLid ? (osLidIgnore || guard.locks.includes('handle-lid-switch')) : false,
      guardActive: guard.locks.includes('handle-lid-switch'),
      acAction: lidIdx.ac,
      dcAction: lidIdx.dc
    },
    powerPlan: {
      supported: Boolean(schemeText),
      current: plan
    },
    powerGuard: guard
  };
}

function readLogindLidSetting() {
  const files = ['/etc/systemd/logind.conf'];
  try {
    const dir = '/etc/systemd/logind.conf.d';
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir).sort()) {
        if (f.endsWith('.conf')) files.push(path.join(dir, f));
      }
    }
  } catch {}
  let val = '';
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue;
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const clean = line.replace(/#.*$/, '').trim();
        const m = /^HandleLidSwitch\s*=\s*(\S+)/i.exec(clean);
        if (m) val = m[1].toLowerCase();
      }
    } catch {}
  }
  return val;
}

function readLinuxScheduledShutdown() {
  try {
    const p = '/run/systemd/shutdown/scheduled';
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    const m = /^USEC=(\d+)/m.exec(raw);
    if (!m) return null;
    const ms = Math.round(Number(m[1]) / 1000);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
  } catch {
    return null;
  }
}

function mapLinuxPowerProfile(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'performance') return 'high_performance';
  if (s === 'power-saver') return 'power_saver';
  if (s === 'balanced') return 'balanced';
  return '';
}

async function getLinuxMachineSettingsStatus() {
  const env = linuxGuiEnv();
  let brightnessPercent = null;
  let brightnessSupported = false;
  try {
    const { stdout } = await execFileAsync('sh', ['-c', 'brightnessctl -m 2>/dev/null || true'], { timeout: 2500 });
    const m = String(stdout || '').match(/,(\d+)%,/);
    if (m) {
      brightnessPercent = Number(m[1]);
      brightnessSupported = true;
    }
  } catch {}
  if (!brightnessSupported) {
    try {
      const base = '/sys/class/backlight';
      if (fs.existsSync(base)) {
        const dev = fs.readdirSync(base)[0];
        if (dev) {
          const cur = Number(fs.readFileSync(path.join(base, dev, 'brightness'), 'utf8').trim());
          const max = Number(fs.readFileSync(path.join(base, dev, 'max_brightness'), 'utf8').trim());
          if (max > 0) {
            brightnessPercent = Math.round((cur / max) * 100);
            brightnessSupported = true;
          }
        }
      }
    } catch {}
  }

  let sleepAcType = '';
  let sleepAcTimeout = null;
  let sleepBatType = '';
  let idleDelay = null;
  let lidAc = '';
  let powerProfileRaw = '';
  let dpmsRaw = '';
  try {
    const { stdout } = await execFileAsync(
      'sh',
      [
        '-c',
        'echo "SLEEP=$(gsettings get org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 2>/dev/null || true)"; ' +
        'echo "SLEEPT=$(gsettings get org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 2>/dev/null || true)"; ' +
        'echo "SLEEPB=$(gsettings get org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 2>/dev/null || true)"; ' +
        'echo "IDLE=$(gsettings get org.gnome.desktop.session idle-delay 2>/dev/null || true)"; ' +
        'echo "LID=$(gsettings get org.gnome.settings-daemon.plugins.power lid-close-ac-action 2>/dev/null || true)"; ' +
        'echo "PROF=$(powerprofilesctl get 2>/dev/null || true)"; ' +
        'echo "DPMS=$(xset q 2>/dev/null | grep -E \'Standby:|DPMS is\' | tr \'\\n\' \' \' || true)"'
      ],
      { env, timeout: 3000 }
    );
    const sMatch = stdout.match(/SLEEP='?([^'\r\n]+)'?/);
    if (sMatch) sleepAcType = sMatch[1].trim();
    const stMatch = stdout.match(/SLEEPT=(?:int32\s+|uint32\s+)?(\d+)/);
    if (stMatch) sleepAcTimeout = Number(stMatch[1]);
    const sbMatch = stdout.match(/SLEEPB='?([^'\r\n]+)'?/);
    if (sbMatch) sleepBatType = sbMatch[1].trim();
    const iMatch = stdout.match(/IDLE=(?:uint32\s+)?(\d+)/);
    if (iMatch) idleDelay = Number(iMatch[1]);
    const lMatch = stdout.match(/LID='?([^'\r\n]+)'?/);
    if (lMatch) lidAc = lMatch[1].trim();
    const pMatch = stdout.match(/PROF=([^\r\n]+)/);
    if (pMatch) powerProfileRaw = pMatch[1].trim();
    const dMatch = stdout.match(/DPMS=([^\r\n]+)/);
    if (dMatch) dpmsRaw = dMatch[1].trim();
  } catch {}

  let hasBattery = false;
  let hasLidButton = false;
  try {
    hasBattery = fs.existsSync('/sys/class/power_supply/BAT0') || fs.existsSync('/sys/class/power_supply/BAT1');
    hasLidButton = fs.existsSync('/proc/acpi/button/lid') && fs.readdirSync('/proc/acpi/button/lid').length > 0;
  } catch {}

  const logindLid = readLogindLidSetting();
  const scheduledShutdownIso = readLinuxScheduledShutdown();
  const guard = powerGuard.getStatus();
  const mappedPlan = mapLinuxPowerProfile(powerProfileRaw);
  if (idleDelay === null) {
    const dpmsParsed = parseXsetDpmsOutput(dpmsRaw);
    if (dpmsParsed.dpmsEnabled && dpmsParsed.off > 0) {
      idleDelay = dpmsParsed.off;
    } else if (Number(guard.policy?.autoScreenOffSeconds) > 0) {
      idleDelay = Number(guard.policy.autoScreenOffSeconds);
    }
  }

  const sleepDisabled = sleepAcType === 'nothing' || guard.locks.includes('sleep');
  const screenDisabled = idleDelay === 0 || guard.locks.includes('idle');
  const lidSupported = hasLidButton || hasBattery || Boolean(lidAc) || Boolean(logindLid);
  const lidIgnored =
    guard.locks.includes('handle-lid-switch') ||
    logindLid === 'ignore' ||
    (lidAc === 'nothing' && (guard.policy.lidIgnore || !hasLidButton));

  return {
    ok: true,
    platform: 'linux',
    brightness: { supported: brightnessSupported, percent: brightnessPercent },
    autoSleep: {
      supported: true,
      disabled: sleepDisabled,
      guardActive: guard.locks.includes('sleep'),
      acMinutes: sleepDisabled ? 0 : (sleepAcTimeout != null ? Math.round(sleepAcTimeout / 60) : null),
      dcMinutes: sleepBatType === 'nothing' ? 0 : null
    },
    autoScreenOff: {
      supported: true,
      disabled: screenDisabled,
      guardActive: guard.locks.includes('idle'),
      dpmsEnforcerActive: Boolean(guard.dpmsEnforcer?.active),
      acMinutes: screenDisabled ? 0 : (idleDelay !== null ? Math.round(idleDelay / 60) : null),
      dcMinutes: null
    },
    autoShutdown: {
      supported: true,
      scheduled: Boolean(scheduledShutdownIso),
      scheduledAt: scheduledShutdownIso,
      disabled: !scheduledShutdownIso && (sleepAcType === 'nothing' || Boolean(guard.policy.disableAutoShutdown || guard.locks.includes('sleep'))),
      guardActive: Boolean(guard.policy.disableAutoShutdown || guard.locks.includes('sleep')),
      hibernateAcMinutes: sleepAcType === 'hibernate' ? Math.round((sleepAcTimeout || 3600) / 60) : 0,
      hibernateDcMinutes: 0
    },
    lidAction: {
      supported: lidSupported,
      ignoreOnLidClose: lidIgnored,
      guardActive: guard.locks.includes('handle-lid-switch'),
      acAction: guard.locks.includes('handle-lid-switch') ? 'inhibit' : (logindLid || lidAc),
      dcAction: lidAc
    },
    powerPlan: {
      supported: Boolean(mappedPlan),
      current: mappedPlan || 'balanced'
    },
    powerGuard: guard
  };
}

export const MACOS_TCC_LINKS = {
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
};

export async function getMacOsTccStatus({
  platform = process.platform,
  execFileFn = execFileAsync
} = {}) {
  if (platform !== 'darwin') {
    return { supported: false };
  }
  let screenGranted = null;
  let accessGranted = null;
  try {
    const { stdout } = await execFileFn('swift', ['-e', 'import CoreGraphics; print(CGPreflightScreenCaptureAccess())'], { timeout: 4000 });
    const val = String(stdout || '').trim().toLowerCase();
    if (val === 'true') screenGranted = true;
    else if (val === 'false') screenGranted = false;
  } catch {}
  try {
    const { stdout } = await execFileFn('swift', ['-e', 'import ApplicationServices; print(AXIsProcessTrusted())'], { timeout: 4000 });
    const val = String(stdout || '').trim().toLowerCase();
    if (val === 'true') accessGranted = true;
    else if (val === 'false') accessGranted = false;
  } catch {
    try {
      const { stdout } = await execFileFn('osascript', ['-e', 'tell application "System Events" to return UI elements enabled'], { timeout: 3000 });
      const val = String(stdout || '').trim().toLowerCase();
      if (val === 'true') accessGranted = true;
      else if (val === 'false') accessGranted = false;
    } catch {}
  }
  return {
    supported: true,
    checkedAt: new Date().toISOString(),
    screenRecording: {
      granted: screenGranted,
      deepLink: MACOS_TCC_LINKS.screen_recording
    },
    accessibility: {
      granted: accessGranted,
      deepLink: MACOS_TCC_LINKS.accessibility
    }
  };
}

export async function openMacOsTccSettings(kind, {
  platform = process.platform,
  execFileFn = execFileAsync
} = {}) {
  if (platform !== 'darwin') {
    throw new Error('Cài đặt quyền TCC chỉ hỗ trợ trên macOS.');
  }
  const url = MACOS_TCC_LINKS[String(kind || '').trim().toLowerCase()];
  if (!url) {
    throw new Error(`Loại quyền TCC không hợp lệ: ${kind}`);
  }
  await execFileFn('open', [url], { timeout: 4000 });
  return { ok: true, kind, url };
}

async function getDarwinMachineSettingsStatus() {
  const guard = powerGuard.getStatus();
  let pmsetSleepMin = null;
  let pmsetDisplaySleepMin = null;
  let pmsetPreventSleep = false;
  try {
    const { stdout } = await execFileAsync('pmset', ['-g'], { timeout: 3000 });
    const text = String(stdout || '');
    const mSleep = /^\s*sleep\s+(\d+)/mi.exec(text);
    const mDisp = /^\s*displaysleep\s+(\d+)/mi.exec(text);
    if (mSleep) pmsetSleepMin = Number(mSleep[1]);
    if (mDisp) pmsetDisplaySleepMin = Number(mDisp[1]);
    pmsetPreventSleep = /^\s*SleepDisabled\s+1\b/mi.test(text) || pmsetSleepMin === 0;
  } catch {}
  const macosTcc = await getMacOsTccStatus().catch(() => ({ supported: true, screenRecording: { granted: null, deepLink: MACOS_TCC_LINKS.screen_recording }, accessibility: { granted: null, deepLink: MACOS_TCC_LINKS.accessibility } }));
  const sleepDisabled = guard.locks.includes('sleep') || pmsetPreventSleep;
  const idleDisabled = guard.locks.includes('idle') || pmsetDisplaySleepMin === 0;
  return {
    ok: true,
    platform: 'darwin',
    brightness: { supported: false, percent: null },
    autoSleep: {
      supported: true,
      disabled: sleepDisabled,
      guardActive: guard.locks.includes('sleep'),
      acMinutes: sleepDisabled ? 0 : pmsetSleepMin,
      dcMinutes: null
    },
    autoScreenOff: {
      supported: true,
      disabled: idleDisabled,
      guardActive: guard.locks.includes('idle'),
      acMinutes: idleDisabled ? 0 : pmsetDisplaySleepMin,
      dcMinutes: null
    },
    autoShutdown: {
      supported: true,
      disabled: Boolean(guard.policy.disableAutoShutdown || sleepDisabled),
      guardActive: Boolean(guard.policy.disableAutoShutdown || guard.locks.includes('sleep')),
      scheduled: Boolean(guard.policy.scheduledShutdownAt),
      scheduledAt: guard.policy.scheduledShutdownAt || null
    },
    lidAction: {
      supported: true,
      ignoreOnLidClose: guard.locks.includes('handle-lid-switch'),
      guardActive: guard.locks.includes('handle-lid-switch')
    },
    pmsetPreventSleep,
    macosTcc,
    powerPlan: { supported: false, current: 'balanced' },
    powerGuard: guard
  };
}

export async function getMachineSettingsStatus() {
  if (process.platform === 'win32') return getWindowsMachineSettingsStatus();
  if (process.platform === 'linux') return getLinuxMachineSettingsStatus();
  if (process.platform === 'darwin') return getDarwinMachineSettingsStatus();
  return {
    ok: true,
    platform: process.platform,
    brightness: { supported: false, percent: null },
    autoSleep: { supported: true, disabled: false },
    autoScreenOff: { supported: true, disabled: false },
    autoShutdown: { supported: true, disabled: false },
    lidAction: { supported: false, ignoreOnLidClose: false },
    powerPlan: { supported: false, current: 'balanced' },
    powerGuard: powerGuard.getStatus()
  };
}

function buildWindowsBrightnessPsScript({ mode, value = null }) {
  const delta = mode === 'up' ? 15 : mode === 'down' ? -15 : 0;
  const targetVal = mode === 'max' ? 100 : mode === 'min' ? 10 : mode === 'set' ? Math.max(0, Math.min(100, Number(value) || 50)) : -1;

  return `$ErrorActionPreference="Stop";$w=Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue|Select -First 1;if($w){$t=if(${targetVal} -ge 0){${targetVal}}else{[Math]::Max(5,[Math]::Min(100,[int]$w.CurrentBrightness+(${delta})))};(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods|Select -First 1).WmiSetBrightness(1,[byte]$t)|Out-Null;"WMI|$t";exit 0};Add-Type 'using System;using System.Runtime.InteropServices;public class DB{[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Auto)]public struct PM{public IntPtr h;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)]public string s;}public delegate bool EP(IntPtr m,IntPtr d,IntPtr r,IntPtr p);[DllImport("user32.dll")]public static extern bool EnumDisplayMonitors(IntPtr h,IntPtr c,EP f,IntPtr p);[DllImport("dxva2.dll")]public static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr m,out uint n);[DllImport("dxva2.dll")]public static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr m,uint n,[Out]PM[] a);[DllImport("dxva2.dll")]public static extern bool DestroyPhysicalMonitors(uint n,PM[] a);[DllImport("dxva2.dll")]public static extern bool GetMonitorBrightness(IntPtr m,out uint mn,out uint c,out uint mx);[DllImport("dxva2.dll")]public static extern bool SetMonitorBrightness(IntPtr m,uint v);public static int Adj(int tp,int dp){int ap=-1;EnumDisplayMonitors(IntPtr.Zero,IntPtr.Zero,(hm,dc,rc,dt)=>{uint cnt=0;if(!GetNumberOfPhysicalMonitorsFromHMONITOR(hm,out cnt)||cnt==0)return true;var a=new PM[cnt];if(GetPhysicalMonitorsFromHMONITOR(hm,cnt,a)){foreach(var pm in a){uint mn,cu,mx;if(GetMonitorBrightness(pm.h,out mn,out cu,out mx)&&mx>mn){int cp=(int)Math.Round(((cu-mn)*100.0)/(mx-mn));int np=tp>=0?tp:Math.Max(0,Math.Min(100,cp+dp));uint rv=(uint)Math.Round(mn+(mx-mn)*(np/100.0));if(SetMonitorBrightness(pm.h,rv))ap=np;}}DestroyPhysicalMonitors(cnt,a);}return true;},IntPtr.Zero);return ap;}}';$r=[DB]::Adj(${targetVal},${delta});if($r -ge 0){"DDC|$r"}else{"UNSUPPORTED"}`;
}

async function setWindowsBrightness({ mode, value = null }) {
  const ps = buildWindowsBrightnessPsScript({ mode, value });
  const { stdout } = await runPowerShellCommand(ps, 10000);
  const out = String(stdout || '').trim();
  if (out.startsWith('WMI|') || out.startsWith('DDC|')) {
    const pct = Number(out.split('|')[1]);
    return { ok: true, brightnessPercent: pct, message: `Đã chỉnh độ sáng màn hình thành ${pct}%.` };
  }
  throw new Error('Màn hình này không hỗ trợ chỉnh độ sáng phần mềm (WMI/DDC-CI). Chỉ hỗ trợ laptop hoặc màn hình ngoài có bật DDC/CI.');
}

async function tryWriteLinuxLogindLidDropin(ignore) {
  const dropinPath = '/etc/systemd/logind.conf.d/99-tunlink-lid.conf';
  try {
    if (ignore) {
      const content = '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\nHandleLidSwitchDocked=ignore\n';
      const cmd = `sudo -n sh -c 'mkdir -p /etc/systemd/logind.conf.d && printf "%s" "${content.replace(/\n/g, '\\n')}" > ${dropinPath} && systemctl kill -s HUP systemd-logind 2>/dev/null || true'`;
      await execFileAsync('sh', ['-c', cmd], { timeout: 4000 });
    } else if (fs.existsSync(dropinPath)) {
      const cmd = `sudo -n sh -c 'rm -f ${dropinPath} && systemctl kill -s HUP systemd-logind 2>/dev/null || true'`;
      await execFileAsync('sh', ['-c', cmd], { timeout: 4000 });
    }
  } catch {
    // Non-root without passwordless sudo relies on systemd-inhibit block lock (already active via powerGuard)
  }
}

/**
 * FIX(iss-4f665585): POST /api/machine/settings trả 500 với
 * "Hệ điều hành linux chưa hỗ trợ thao tác \"power_plan_performance\"" vì nhánh Linux
 * chỉ dựa duy nhất vào `powerprofilesctl` (thiếu power-profiles-daemon là ném lỗi)
 * và không có đường lùi nào khác, cuối cùng rơi xuống dòng throw mặc định.
 *
 * Hàm này thử lần lượt: powerprofilesctl -> tlp -> cpufreq scaling_governor,
 * và KHÔNG bao giờ ném lỗi: luôn trả về { ok, backend, profile, message }
 * để API trả kết quả thân thiện thay vì 500.
 */
export async function applyLinuxPowerProfile(profile, env = process.env) {
  const want = String(profile || '').toLowerCase() === 'performance' ? 'performance' : 'balanced';
  const label = want === 'performance' ? 'Hiệu năng cao (Performance)' : 'Cân bằng (Balanced)';
  const tried = [];

  // 1) power-profiles-daemon (chuẩn GNOME/Ubuntu hiện đại)
  try {
    await execFileAsync('powerprofilesctl', ['set', want], { env, timeout: 5000 });
    return { ok: true, backend: 'powerprofilesctl', profile: want, message: `Đã chuyển sang chế độ ${label}.` };
  } catch (err) {
    tried.push(`powerprofilesctl: ${err?.message || err}`);
  }

  // 2) TLP (nhiều distro/server không có powerprofilesctl nhưng có tlp)
  try {
    await execFileAsync('tlp', [want === 'performance' ? 'performance' : 'balanced'], { env, timeout: 5000 });
    return { ok: true, backend: 'tlp', profile: want, message: `Đã chuyển sang chế độ ${label} (TLP).` };
  } catch (err) {
    tried.push(`tlp: ${err?.message || err}`);
  }

  // 3) cpufreq scaling_governor – fallback không cần daemon nào
  try {
    const gov = want === 'performance' ? 'performance' : 'schedutil';
    await execFileAsync(
      'sh',
      ['-c', `for f in /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor; do [ -w "$f" ] && echo ${gov} > "$f" 2>/dev/null || true; done`],
      { env, timeout: 5000 }
    );
    return { ok: true, backend: 'cpufreq', profile: want, message: `Đã chuyển sang chế độ ${label} (cpufreq governor=${gov}).` };
  } catch (err) {
    tried.push(`cpufreq: ${err?.message || err}`);
  }

  return {
    ok: false,
    backend: 'none',
    profile: want,
    message: `Không đổi được chế độ nguồn "${label}" trên Linux: máy không có power-profiles-daemon, TLP hoặc cpufreq governor khả dụng.`,
    detail: tried.join(' | ')
  };
}

export async function executeMachineSettingAction(action, value = null) {
  const act = String(action || '').toLowerCase().trim();
  if (!MACHINE_SETTING_ACTIONS.has(act)) {
    throw new Error(`Thao tác cài đặt máy không hỗ trợ: ${action}`);
  }

  if (process.platform === 'win32') {
    if (act === 'screen_off') {
      const ps = `
Start-Sleep -Milliseconds 400
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class MonCtrl { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult); }'
$r = [IntPtr]::Zero
[MonCtrl]::SendMessageTimeout([IntPtr]0xFFFF, 0x0112, [IntPtr]0xF170, [IntPtr]2, 0x0002, 2000, [ref]$r) | Out-Null
`;
      await runPowerShellCommand(ps, 6000);
      return { ok: true, message: 'Đã gửi lệnh tắt màn hình Windows.' };
    }
    if (act === 'screen_on') {
      const ps = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class MonCtrl { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int e); }'
[MonCtrl]::PostMessage([IntPtr](-1), 0x0112, [IntPtr]0xF170, [IntPtr](-1)) | Out-Null
[MonCtrl]::mouse_event(1, 0, 0, 0, 0)
`;
      await runPowerShellCommand(ps, 6000);
      return { ok: true, message: 'Đã bật / đánh thức màn hình Windows.' };
    }
    if (act === 'brightness_up') return setWindowsBrightness({ mode: 'up' });
    if (act === 'brightness_down') return setWindowsBrightness({ mode: 'down' });
    if (act === 'brightness_max') return setWindowsBrightness({ mode: 'max' });
    if (act === 'brightness_min') return setWindowsBrightness({ mode: 'min' });
    if (act === 'brightness_set') return setWindowsBrightness({ mode: 'set', value });

    if (act === 'disable_auto_sleep') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change standby-timeout-ac 0',
        'powercfg /change standby-timeout-dc 0',
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0',
        'powercfg /setdcvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0'
      ]));
      powerGuard.applyPolicyPatch({ disableAutoSleep: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt Auto Sleep trên Windows (powercfg + OS Guard đang khóa).' };
    }
    if (act === 'enable_auto_sleep') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change standby-timeout-ac 30',
        'powercfg /change standby-timeout-dc 15'
      ]));
      powerGuard.applyPolicyPatch({ disableAutoSleep: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại Auto Sleep (30 phút cắm sạc / 15 phút dùng pin).' };
    }
    if (act === 'disable_auto_screen_off') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change monitor-timeout-ac 0',
        'powercfg /change monitor-timeout-dc 0'
      ]));
      powerGuard.applyPolicyPatch({ disableAutoScreenOff: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt tự động tắt màn hình (Monitor Timeout = Never + OS Guard).' };
    }
    if (act === 'enable_auto_screen_off') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change monitor-timeout-ac 15',
        'powercfg /change monitor-timeout-dc 10'
      ]));
      powerGuard.applyPolicyPatch({ disableAutoScreenOff: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại tự động tắt màn hình (15 phút AC / 10 phút Pin).' };
    }
    if (act === 'disable_auto_shutdown') {
      await execFileAsync('shutdown.exe', ['/a'], { windowsHide: true }).catch(() => {});
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change hibernate-timeout-ac 0',
        'powercfg /change hibernate-timeout-dc 0'
      ]));
      powerGuard.applyPolicyPatch({ disableAutoShutdown: true, scheduledShutdownAt: null });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã hủy hẹn giờ Shutdown & tắt Auto Hibernate/Shutdown!' };
    }
    if (act === 'enable_auto_shutdown') {
      const mins = Number(value);
      if (Number.isFinite(mins) && mins >= 1) {
        const secs = Math.round(mins) * 60;
        await execFileAsync('shutdown.exe', ['/s', '/t', String(secs), '/c', `TunLink Auto Shutdown (${Math.round(mins)}m)`], { windowsHide: true });
        const at = new Date(Date.now() + secs * 1000).toISOString();
        powerGuard.applyPolicyPatch({ disableAutoShutdown: false, alwaysOn247: false, scheduledShutdownAt: at });
        return { ok: true, settings: await getMachineSettingsStatus(), message: `Đã hẹn giờ tắt máy Windows sau ${Math.round(mins)} phút.` };
      }
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /hibernate on',
        'powercfg /change hibernate-timeout-ac 60',
        'powercfg /change hibernate-timeout-dc 30'
      ]));
      powerGuard.applyPolicyPatch({ disableAutoShutdown: false, alwaysOn247: false, scheduledShutdownAt: null });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại Auto Hibernate sau 60 phút AC / 30 phút Pin.' };
    }
    if (act === 'lid_ignore') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0',
        'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0'
      ]));
      powerGuard.applyPolicyPatch({ lidIgnore: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật chống Sleep khi gập máy (Lid Close = Do Nothing + OS Away-Mode Guard)!' };
    }
    if (act === 'lid_sleep') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1',
        'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1'
      ]));
      powerGuard.applyPolicyPatch({ lidIgnore: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại Sleep khi gập máy.' };
    }
    if (act === 'power_plan_performance') {
      await runPowerShellCommand([
        '$ErrorActionPreference="Continue";',
        'powercfg /setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c 2>$null;',
        'if ($LASTEXITCODE -ne 0) {',
        '  $dup = (powercfg /duplicatescheme 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c 2>$null) -join " ";',
        '  if ($dup -match "([0-9a-fA-F-]{36})") { powercfg /setactive $Matches[1] 2>$null }',
        '  else { powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 100 2>$null; powercfg /setactive SCHEME_CURRENT 2>$null }',
        '}'
      ].join(' '));
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã chuyển sang chế độ Hiệu năng cao (High Performance).' };
    }
    if (act === 'power_plan_balanced') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /setactive 381b4222-f694-41f0-9685-ff5bb260df2e',
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 5'
      ]));
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã chuyển sang chế độ Cân bằng (Balanced).' };
    }
    if (act === 'always_on_mode') {
      await execFileAsync('shutdown.exe', ['/a'], { windowsHide: true }).catch(() => {});
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change standby-timeout-ac 0',
        'powercfg /change standby-timeout-dc 0',
        'powercfg /change hibernate-timeout-ac 0',
        'powercfg /change hibernate-timeout-dc 0',
        'powercfg /change monitor-timeout-ac 0',
        'powercfg /change monitor-timeout-dc 0',
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0',
        'powercfg /setdcvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0',
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0',
        'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0'
      ]));
      powerGuard.applyPolicyPatch({
        alwaysOn247: true,
        disableAutoSleep: true,
        disableAutoScreenOff: true,
        disableAutoShutdown: true,
        lidIgnore: true,
        scheduledShutdownAt: null
      });
      return { ok: true, settings: await getMachineSettingsStatus(), message: '⚡ Đã bật Chế độ Treo máy 24/7 trên Windows (powercfg + OS Guard khóa chống ngủ/tắt/gập)!' };
    }
    if (act === 'disable_always_on_mode') {
      await runPowerShellCommand(buildWinResilientPowercfgPs([
        'powercfg /change standby-timeout-ac 30',
        'powercfg /change standby-timeout-dc 15',
        'powercfg /change monitor-timeout-ac 15',
        'powercfg /change monitor-timeout-dc 10',
        'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1',
        'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1'
      ]));
      powerGuard.applyPolicyPatch({
        alwaysOn247: false,
        disableAutoSleep: false,
        disableAutoScreenOff: false,
        disableAutoShutdown: false,
        lidIgnore: false
      });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt chế độ Treo máy 24/7 và khôi phục cài đặt nguồn mặc định.' };
    }
  }

  if (process.platform === 'linux') {
    const env = linuxGuiEnv();
    if (act === 'screen_off') {
      await new Promise((r) => setTimeout(r, 400));
      const enforced = await powerGuard.forceLinuxScreenOffNow().catch(() => null);
      if (!enforced || !enforced.ok) {
        await execFileAsync('sh', ['-c', buildLinuxScreenOffCmd()], { env, timeout: 5000 });
      }
      return { ok: true, message: 'Đã tắt hẳn màn hình Linux/Ubuntu (DPMS Off).' };
    }
    if (act === 'screen_on') {
      await powerGuard.dpmsEnforcer?.wakeDisplayNow?.(env).catch(() => {});
      await execFileAsync('sh', ['-c', buildLinuxScreenOnCmd()], { env, timeout: 4000 });
      return { ok: true, message: 'Đã bật / đánh thức màn hình Linux/Ubuntu.' };
    }
    if (act.startsWith('brightness_')) {
      const arg = act === 'brightness_up'
        ? '+15%'
        : act === 'brightness_down'
        ? '15%-'
        : act === 'brightness_max'
        ? '100%'
        : act === 'brightness_min'
        ? '10%'
        : `${Math.max(5, Math.min(100, Number(value) || 50))}%`;
      const cmd = `if command -v brightnessctl >/dev/null 2>&1; then brightnessctl set "${arg}"; else echo "__NO_BRIGHTNESS__" >&2; exit 127; fi`;
      try {
        await execFileAsync('sh', ['-c', cmd], { env, timeout: 4000 });
        return { ok: true, settings: await getMachineSettingsStatus(), message: `Đã chỉnh độ sáng màn hình Ubuntu (${arg}).` };
      } catch (err) {
        if (String(err.stderr || '').includes('__NO_BRIGHTNESS__')) {
          throw new Error('Ubuntu chưa cài brightnessctl hoặc là màn hình desktop ngoài. Cài nhanh: sudo apt install -y brightnessctl');
        }
        throw err;
      }
    }
    if (act === 'disable_auto_sleep') {
      await execFileAsync('sh', ['-c', "gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 0 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-timeout 0 2>/dev/null || true"], { env, timeout: 4000 });
      powerGuard.applyPolicyPatch({ disableAutoSleep: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt Auto Sleep trên Ubuntu (GNOME + systemd-inhibit Guard).' };
    }
    if (act === 'enable_auto_sleep') {
      await execFileAsync('sh', ['-c', "gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 1800 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-timeout 900 2>/dev/null || true"], { env, timeout: 4000 });
      powerGuard.applyPolicyPatch({ disableAutoSleep: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại Auto Sleep (30p AC / 15p Pin) trên Ubuntu.' };
    }
    if (act === 'disable_auto_screen_off') {
      await execFileAsync('sh', ['-c', 'gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power idle-dim false 2>/dev/null || true; xset s off -dpms 2>/dev/null || true'], { env, timeout: 4000 });
      powerGuard.applyPolicyPatch({ disableAutoScreenOff: true, autoScreenOffSeconds: 0 });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt tự động tắt màn hình trên Ubuntu (GNOME + OS Guard).' };
    }
    if (act === 'enable_auto_screen_off') {
      const minsVal = Number(value);
      const secs = Number.isFinite(minsVal) && minsVal >= 1 ? Math.round(minsVal) * 60 : 900;
      const minsLabel = Math.round(secs / 60);
      await execFileAsync('sh', ['-c', buildLinuxEnableAutoScreenOffCmd(secs)], { env, timeout: 4000 });
      powerGuard.applyPolicyPatch({ disableAutoScreenOff: false, alwaysOn247: false, autoScreenOffSeconds: secs });
      return { ok: true, settings: await getMachineSettingsStatus(), message: `Đã bật tự động tắt hẳn màn hình (DPMS Off) sau ${minsLabel} phút trên Ubuntu — di chuột hoặc bấm phím sẽ sáng lại ngay.` };
    }
    if (act === 'disable_auto_shutdown') {
      await execFileAsync('sh', ['-c', 'shutdown -c 2>/dev/null || sudo -n shutdown -c 2>/dev/null || true; cur=$(gsettings get org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 2>/dev/null || true); if echo "$cur" | grep -qiE "hibernate|poweroff"; then gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type "nothing" 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type "nothing" 2>/dev/null || true; fi'], { env, timeout: 4000 });
      powerGuard.applyPolicyPatch({ disableAutoShutdown: true, scheduledShutdownAt: null });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã hủy hẹn giờ tắt máy & khóa chống Auto Shutdown trên Ubuntu!' };
    }
    if (act === 'enable_auto_shutdown') {
      const mins = Number(value);
      if (Number.isFinite(mins) && mins >= 1) {
        const cleanMins = Math.round(mins);
        await execFileAsync('sh', ['-c', `shutdown -h +${cleanMins} 2>/dev/null || sudo -n shutdown -h +${cleanMins}`], { env, timeout: 4000 });
        const at = new Date(Date.now() + cleanMins * 60 * 1000).toISOString();
        powerGuard.applyPolicyPatch({ disableAutoShutdown: false, alwaysOn247: false, scheduledShutdownAt: at });
        return { ok: true, settings: await getMachineSettingsStatus(), message: `Đã hẹn giờ tắt máy Ubuntu sau ${cleanMins} phút.` };
      }
      await execFileAsync('sh', ['-c', "act='suspend'; if [ \"$(systemctl can-hibernate 2>/dev/null || true)\" = 'yes' ]; then act='hibernate'; fi; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type \"$act\" 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 3600 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type \"$act\" 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-timeout 1800 2>/dev/null || true"], { env, timeout: 4000 });
      powerGuard.applyPolicyPatch({ disableAutoShutdown: false, alwaysOn247: false, scheduledShutdownAt: null });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại Auto Hibernate/Suspend sau 60 phút AC / 30 phút Pin trên Ubuntu.' };
    }
    if (act === 'lid_ignore') {
      await execFileAsync('sh', ['-c', "gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'nothing' 2>/dev/null || true"], { env, timeout: 4000 });
      await tryWriteLinuxLogindLidDropin(true);
      powerGuard.applyPolicyPatch({ lidIgnore: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã khóa chống Sleep khi gập máy trên Ubuntu (systemd-inhibit handle-lid-switch + GNOME)!' };
    }
    if (act === 'lid_sleep') {
      powerGuard.applyPolicyPatch({ lidIgnore: false, alwaysOn247: false });
      await tryWriteLinuxLogindLidDropin(false);
      await execFileAsync('sh', ['-c', "gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'suspend' 2>/dev/null || true"], { env, timeout: 4000 });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật lại Sleep khi gập máy trên Ubuntu.' };
    }
    if (act === 'power_plan_performance' || act === 'power_plan_balanced') {
      // FIX(iss-4f665585): nhiều backend + không throw cứng khi thiếu power-profiles-daemon
      const want = act === 'power_plan_performance' ? 'performance' : 'balanced';
      const res = await applyLinuxPowerProfile(want, env);
      const settings = await getMachineSettingsStatus().catch(() => null);
      return {
        ok: Boolean(res.ok),
        backend: res.backend,
        settings,
        message: res.message
      };
    }
    if (act === 'always_on_mode') {
      await execFileAsync('sh', ['-c', "shutdown -c 2>/dev/null || sudo -n shutdown -c 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 0 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-timeout 0 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'nothing' 2>/dev/null || true; gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power idle-dim false 2>/dev/null || true; xset s off -dpms 2>/dev/null || true"], { env, timeout: 5000 });
      await tryWriteLinuxLogindLidDropin(true);
      powerGuard.applyPolicyPatch({
        alwaysOn247: true,
        disableAutoSleep: true,
        disableAutoScreenOff: true,
        disableAutoShutdown: true,
        lidIgnore: true,
        autoScreenOffSeconds: 0,
        scheduledShutdownAt: null
      });
      return { ok: true, settings: await getMachineSettingsStatus(), message: '⚡ Đã bật Chế độ Treo máy 24/7 trên Ubuntu (systemd-inhibit khóa sleep/idle/lid + GNOME)!' };
    }
    if (act === 'disable_always_on_mode') {
      powerGuard.applyPolicyPatch({
        alwaysOn247: false,
        disableAutoSleep: false,
        disableAutoScreenOff: false,
        disableAutoShutdown: false,
        lidIgnore: false,
        autoScreenOffSeconds: 900
      });
      await tryWriteLinuxLogindLidDropin(false);
      await execFileAsync('sh', ['-c', "gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 1800 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-timeout 900 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'suspend' 2>/dev/null || true; gsettings set org.gnome.desktop.session idle-delay 900 2>/dev/null || true; gsettings set org.gnome.desktop.screensaver idle-activation-enabled true 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power idle-dim true 2>/dev/null || true; (xset s off && xset +dpms && xset dpms 900 900 900) 2>/dev/null || true"], { env, timeout: 5000 });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt chế độ Treo máy 24/7 và khôi phục cài đặt nguồn Ubuntu.' };
    }
  }

  if (process.platform === 'darwin') {
    if (act === 'screen_off') {
      await execFileAsync('pmset', ['displaysleepnow'], { timeout: 4000 });
      return { ok: true, message: 'Đã tắt màn hình macOS.' };
    }
    if (act === 'screen_on') {
      await execFileAsync('caffeinate', ['-u', '-t', '2'], { timeout: 4000 });
      return { ok: true, message: 'Đã đánh thức màn hình macOS.' };
    }
    if (act === 'disable_auto_sleep') {
      powerGuard.applyPolicyPatch({ disableAutoSleep: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật chống Sleep trên macOS (caffeinate).' };
    }
    if (act === 'enable_auto_sleep') {
      powerGuard.applyPolicyPatch({ disableAutoSleep: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt khóa chống Sleep trên macOS.' };
    }
    if (act === 'disable_auto_screen_off') {
      powerGuard.applyPolicyPatch({ disableAutoScreenOff: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật chống tắt màn hình trên macOS (caffeinate -d).' };
    }
    if (act === 'enable_auto_screen_off') {
      powerGuard.applyPolicyPatch({ disableAutoScreenOff: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt khóa giữ màn hình trên macOS.' };
    }
    if (act === 'disable_auto_shutdown') {
      powerGuard.applyPolicyPatch({ disableAutoShutdown: true, scheduledShutdownAt: null });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật khóa chống tự tắt máy trên macOS.' };
    }
    if (act === 'enable_auto_shutdown') {
      powerGuard.applyPolicyPatch({ disableAutoShutdown: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt khóa chống tự tắt máy trên macOS.' };
    }
    if (act === 'lid_ignore') {
      powerGuard.applyPolicyPatch({ lidIgnore: true });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã bật caffeinate giữ macOS thức.' };
    }
    if (act === 'lid_sleep') {
      powerGuard.applyPolicyPatch({ lidIgnore: false, alwaysOn247: false });
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã khôi phục mặc định gập máy macOS.' };
    }
    if (act === 'always_on_mode') {
      powerGuard.applyPolicyPatch({ alwaysOn247: true, disableAutoSleep: true, disableAutoScreenOff: true, disableAutoShutdown: true, lidIgnore: true });
      await execFileAsync('sudo', ['-n', 'pmset', '-a', 'disablesleep', '1'], { timeout: 3000 }).catch(() => {});
      return { ok: true, settings: await getMachineSettingsStatus(), message: '⚡ Đã bật Chế độ Treo máy 24/7 trên macOS (caffeinate -dims / pmset).' };
    }
    if (act === 'disable_always_on_mode') {
      powerGuard.applyPolicyPatch({ alwaysOn247: false, disableAutoSleep: false, disableAutoScreenOff: false, disableAutoShutdown: false, lidIgnore: false });
      await execFileAsync('sudo', ['-n', 'pmset', '-a', 'disablesleep', '0'], { timeout: 3000 }).catch(() => {});
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'Đã tắt chế độ Treo máy 24/7 trên macOS.' };
    }
    if (act === 'open_macos_tcc_screen_recording') {
      const opened = await openMacOsTccSettings('screen_recording');
      return { ...opened, settings: await getMachineSettingsStatus(), message: 'Đã mở Cài đặt Screen Recording trên macOS.' };
    }
    if (act === 'open_macos_tcc_accessibility') {
      const opened = await openMacOsTccSettings('accessibility');
      return { ...opened, settings: await getMachineSettingsStatus(), message: 'Đã mở Cài đặt Accessibility trên macOS.' };
    }
    if (act === 'power_plan_performance' || act === 'power_plan_balanced') {
      return { ok: true, settings: await getMachineSettingsStatus(), message: 'macOS tự quản lý hiệu năng nguồn.' };
    }
  }

  // FIX(iss-4f665585): fallback cuối – không để hành động đổi nguồn điện trên Linux
  // rơi xuống dòng throw gây 500 "Hệ điều hành linux chưa hỗ trợ thao tác ...".
  if (process.platform === 'linux' && (act === 'power_plan_performance' || act === 'power_plan_balanced')) {
    const res = await applyLinuxPowerProfile(act === 'power_plan_performance' ? 'performance' : 'balanced');
    const settings = await getMachineSettingsStatus().catch(() => null);
    return {
      ok: Boolean(res.ok),
      backend: res.backend,
      settings,
      message: res.message
    };
  }

  throw new Error(`Hệ điều hành ${process.platform} chưa hỗ trợ thao tác "${act}".`);
}

export function buildRemoteMachineSettingCommand(rawPlatform, action, value = null) {
  const act = String(action || '').toLowerCase().trim();
  if (!MACHINE_SETTING_ACTIONS.has(act)) return null;

  const p = String(rawPlatform || '').toLowerCase().trim();
  const platform = p === 'win32' || p === 'windows'
    ? 'win32'
    : p === 'darwin' || p === 'macos' || p === 'mac'
    ? 'darwin'
    : 'linux';

  if (platform === 'win32') {
    const mins = Number(value);
    const map = {
      screen_off: {
        ps: `Start-Sleep -Milliseconds 400; Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class MonCtrl { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult); }'; $r = [IntPtr]::Zero; [MonCtrl]::SendMessageTimeout([IntPtr]0xFFFF, 0x0112, [IntPtr]0xF170, [IntPtr]2, 0x0002, 2000, [ref]$r) | Out-Null`,
        successMessage: 'Đã gửi lệnh tắt màn hình Windows.'
      },
      screen_on: {
        ps: `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class MonCtrl { [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam); [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int e); }'; [MonCtrl]::PostMessage([IntPtr](-1), 0x0112, [IntPtr]0xF170, [IntPtr](-1)) | Out-Null; [MonCtrl]::mouse_event(1, 0, 0, 0, 0)`,
        successMessage: 'Đã bật / đánh thức màn hình Windows.'
      },
      brightness_up: {
        ps: buildWindowsBrightnessPsScript({ mode: 'up' }),
        successMessage: 'Đã tăng độ sáng màn hình Windows.'
      },
      brightness_down: {
        ps: buildWindowsBrightnessPsScript({ mode: 'down' }),
        successMessage: 'Đã giảm độ sáng màn hình Windows.'
      },
      brightness_max: {
        ps: buildWindowsBrightnessPsScript({ mode: 'max' }),
        successMessage: 'Đã đặt độ sáng màn hình Windows 100%.'
      },
      brightness_min: {
        ps: buildWindowsBrightnessPsScript({ mode: 'min' }),
        successMessage: 'Đã giảm độ sáng màn hình Windows.'
      },
      brightness_set: {
        ps: buildWindowsBrightnessPsScript({ mode: 'set', value }),
        successMessage: 'Đã chỉnh độ sáng màn hình Windows.'
      },
      disable_auto_sleep: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /change standby-timeout-ac 0',
          'powercfg /change standby-timeout-dc 0',
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0',
          'powercfg /setdcvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0'
        ]),
        successMessage: 'Đã tắt Auto Sleep trên Windows (AC & Pin = Never).'
      },
      enable_auto_sleep: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /change standby-timeout-ac 30',
          'powercfg /change standby-timeout-dc 15'
        ]),
        successMessage: 'Đã bật lại Auto Sleep (30 phút AC / 15 phút Pin).'
      },
      disable_auto_screen_off: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /change monitor-timeout-ac 0',
          'powercfg /change monitor-timeout-dc 0'
        ]),
        successMessage: 'Đã tắt tự động tắt màn hình (Monitor Timeout = Never).'
      },
      enable_auto_screen_off: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /change monitor-timeout-ac 15',
          'powercfg /change monitor-timeout-dc 10'
        ]),
        successMessage: 'Đã bật lại tự động tắt màn hình (15 phút AC / 10 phút Pin).'
      },
      disable_auto_shutdown: {
        ps: buildWinResilientPowercfgPs([
          'shutdown.exe /a',
          'powercfg /change hibernate-timeout-ac 0',
          'powercfg /change hibernate-timeout-dc 0'
        ]),
        successMessage: 'Đã hủy hẹn giờ Shutdown (nếu có) & tắt Auto Hibernate/Shutdown!'
      },
      enable_auto_shutdown: {
        ps: Number.isFinite(mins) && mins >= 1
          ? `shutdown.exe /s /t ${Math.round(mins) * 60}`
          : buildWinResilientPowercfgPs([
              'powercfg /hibernate on',
              'powercfg /change hibernate-timeout-ac 60',
              'powercfg /change hibernate-timeout-dc 30'
            ]),
        successMessage: Number.isFinite(mins) && mins >= 1
          ? `Đã hẹn giờ tắt máy Windows sau ${Math.round(mins)} phút.`
          : 'Đã bật lại Auto Hibernate sau 60 phút AC / 30 phút Pin.'
      },
      lid_ignore: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0',
          'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0'
        ]),
        successMessage: 'Đã tắt Sleep khi gập máy (Lid Close = Do Nothing)!'
      },
      lid_sleep: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1',
          'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1'
        ]),
        successMessage: 'Đã bật lại Sleep khi gập máy.'
      },
      power_plan_performance: {
        ps: '$ErrorActionPreference="Continue"; powercfg /setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c 2>$null; if($LASTEXITCODE -ne 0){ powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 100 2>$null; powercfg /setactive SCHEME_CURRENT 2>$null }',
        successMessage: 'Đã chuyển sang chế độ Hiệu năng cao (High Performance).'
      },
      power_plan_balanced: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /setactive 381b4222-f694-41f0-9685-ff5bb260df2e',
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 5'
        ]),
        successMessage: 'Đã chuyển sang chế độ Cân bằng (Balanced).'
      },
      always_on_mode: {
        ps: buildWinResilientPowercfgPs([
          'shutdown.exe /a',
          'powercfg /change standby-timeout-ac 0',
          'powercfg /change standby-timeout-dc 0',
          'powercfg /change hibernate-timeout-ac 0',
          'powercfg /change hibernate-timeout-dc 0',
          'powercfg /change monitor-timeout-ac 0',
          'powercfg /change monitor-timeout-dc 0',
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0',
          'powercfg /setdcvalueindex SCHEME_CURRENT SUB_SLEEP 7bc4a2f9-d8fc-4469-b07b-33eb785aaca0 0',
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0',
          'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0'
        ]),
        successMessage: '⚡ Đã bật Chế độ Treo máy 24/7 (tắt Auto Sleep, Auto Hibernate, tắt màn hình & không Sleep khi gập máy)!'
      },
      disable_always_on_mode: {
        ps: buildWinResilientPowercfgPs([
          'powercfg /change standby-timeout-ac 30',
          'powercfg /change standby-timeout-dc 15',
          'powercfg /change monitor-timeout-ac 15',
          'powercfg /change monitor-timeout-dc 10',
          'powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1',
          'powercfg /setdcvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 1'
        ]),
        successMessage: 'Đã tắt chế độ Treo máy 24/7 và khôi phục cài đặt nguồn mặc định.'
      }
    };
    const item = map[act];
    if (!item) return null;
    const encoded = Buffer.from(item.ps, 'utf16le').toString('base64');
    return {
      command: `powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
      successMessage: item.successMessage
    };
  }

  if (platform === 'linux') {
    const envPrefix = 'DISPLAY="${DISPLAY:-:0}" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/bus}" WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-$(ls "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" 2>/dev/null | grep -m1 -E "^wayland-[0-9]+$" || true)}"';
    const bArg = act === 'brightness_up'
      ? '+15%'
      : act === 'brightness_down'
      ? '15%-'
      : act === 'brightness_max'
      ? '100%'
      : act === 'brightness_min'
      ? '10%'
      : `${Math.max(5, Math.min(100, Number(value) || 50))}%`;
    const mins = Number(value);
    const map = {
      screen_off: {
        cmd: `${envPrefix} sh -c '${buildLinuxScreenOffCmd()}'`,
        successMessage: 'Đã tắt hẳn màn hình Linux/Ubuntu (DPMS Off).'
      },
      screen_on: {
        cmd: `${envPrefix} sh -c '${buildLinuxScreenOnCmd()}'`,
        successMessage: 'Đã bật / đánh thức màn hình Linux/Ubuntu.'
      },
      brightness_up: { cmd: `brightnessctl set "${bArg}"`, successMessage: `Đã chỉnh độ sáng màn hình Ubuntu (${bArg}).` },
      brightness_down: { cmd: `brightnessctl set "${bArg}"`, successMessage: `Đã chỉnh độ sáng màn hình Ubuntu (${bArg}).` },
      brightness_max: { cmd: `brightnessctl set "${bArg}"`, successMessage: `Đã chỉnh độ sáng màn hình Ubuntu (${bArg}).` },
      brightness_min: { cmd: `brightnessctl set "${bArg}"`, successMessage: `Đã chỉnh độ sáng màn hình Ubuntu (${bArg}).` },
      brightness_set: { cmd: `brightnessctl set "${bArg}"`, successMessage: `Đã chỉnh độ sáng màn hình Ubuntu (${bArg}).` },
      disable_auto_sleep: {
        cmd: `${envPrefix} sh -c "gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' 2>/dev/null || true"`,
        successMessage: 'Đã tắt Auto Sleep trên Ubuntu (AC & Battery = Nothing).'
      },
      enable_auto_sleep: {
        cmd: `${envPrefix} sh -c "gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'suspend' 2>/dev/null || true"`,
        successMessage: 'Đã bật lại Auto Sleep (Suspend) trên Ubuntu.'
      },
      disable_auto_screen_off: {
        cmd: `${envPrefix} sh -c 'gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null || true; xset s off -dpms 2>/dev/null || true'`,
        successMessage: 'Đã tắt tự động tắt màn hình trên Ubuntu.'
      },
      enable_auto_screen_off: {
        cmd: `${envPrefix} sh -c '${buildLinuxEnableAutoScreenOffCmd(900)}'`,
        successMessage: 'Đã bật lại tự động tắt hẳn màn hình Ubuntu (DPMS Off sau 15 phút).'
      },
      disable_auto_shutdown: {
        cmd: `${envPrefix} sh -c 'shutdown -c 2>/dev/null || sudo -n shutdown -c 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type "nothing" 2>/dev/null || true'`,
        successMessage: 'Đã hủy hẹn giờ tắt máy & tắt Auto Sleep trên Ubuntu!'
      },
      enable_auto_shutdown: {
        cmd: Number.isFinite(mins) && mins >= 1
          ? `${envPrefix} sh -c 'shutdown -h +${Math.round(mins)} 2>/dev/null || sudo -n shutdown -h +${Math.round(mins)}'`
          : `${envPrefix} sh -c "gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-timeout 3600 2>/dev/null || true"`,
        successMessage: Number.isFinite(mins) && mins >= 1
          ? `Đã hẹn giờ tắt máy Ubuntu sau ${Math.round(mins)} phút.`
          : 'Đã bật lại Auto Suspend/Hibernate sau 60 phút trên Ubuntu.'
      },
      lid_ignore: {
        cmd: `${envPrefix} sh -c "gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'nothing' 2>/dev/null || true; pkill -f 'TunLink-Remote-Guard' 2>/dev/null || true; nohup systemd-inhibit --what=handle-lid-switch:sleep --who=TunLink-Remote-Guard --why='TunLink Remote Guard' --mode=block sleep infinity >/dev/null 2>&1 &"`,
        successMessage: 'Đã tắt Sleep khi gập máy trên Ubuntu!'
      },
      lid_sleep: {
        cmd: `${envPrefix} sh -c "pkill -f 'TunLink-Remote-Guard' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'suspend' 2>/dev/null || true"`,
        successMessage: 'Đã bật lại Sleep khi gập máy trên Ubuntu.'
      },
      power_plan_performance: {
        cmd: `${envPrefix} powerprofilesctl set performance`,
        successMessage: 'Đã chuyển sang chế độ Hiệu năng cao (Performance).'
      },
      power_plan_balanced: {
        cmd: `${envPrefix} powerprofilesctl set balanced`,
        successMessage: 'Đã chuyển sang chế độ Cân bằng (Balanced).'
      },
      always_on_mode: {
        cmd: `${envPrefix} sh -c "shutdown -c 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'nothing' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'nothing' 2>/dev/null || true; gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null || true; xset s off -dpms 2>/dev/null || true; pkill -f 'TunLink-Remote-Guard' 2>/dev/null || true; nohup systemd-inhibit --what=idle:sleep:handle-lid-switch --who=TunLink-Remote-Guard --why='TunLink Remote Guard 24/7' --mode=block sleep infinity >/dev/null 2>&1 &"`,
        successMessage: '⚡ Đã bật Chế độ Treo máy 24/7 trên Ubuntu!'
      },
      disable_always_on_mode: {
        cmd: `${envPrefix} sh -c "pkill -f 'TunLink-Remote-Guard' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-ac-action 'suspend' 2>/dev/null || true; gsettings set org.gnome.settings-daemon.plugins.power lid-close-battery-action 'suspend' 2>/dev/null || true; gsettings set org.gnome.desktop.session idle-delay 900 2>/dev/null || true; gsettings set org.gnome.desktop.screensaver idle-activation-enabled true 2>/dev/null || true; (xset s off && xset +dpms && xset dpms 900 900 900) 2>/dev/null || true"`,
        successMessage: 'Đã tắt chế độ Treo máy 24/7 trên Ubuntu.'
      }
    };
    const item = map[act];
    return item ? { command: item.cmd, successMessage: item.successMessage } : null;
  }

  if (platform === 'darwin') {
    const map = {
      screen_off: { command: 'pmset displaysleepnow', successMessage: 'Đã tắt màn hình macOS.' },
      screen_on: { command: 'caffeinate -u -t 2', successMessage: 'Đã đánh thức màn hình macOS.' },
      disable_auto_sleep: { command: 'nohup caffeinate -i -s >/dev/null 2>&1 &', successMessage: 'Đã bật chống Sleep macOS.' },
      enable_auto_sleep: { command: 'pkill -f caffeinate || true', successMessage: 'Đã tắt chống Sleep macOS.' },
      disable_auto_screen_off: { command: 'nohup caffeinate -d >/dev/null 2>&1 &', successMessage: 'Đã giữ màn hình macOS.' },
      enable_auto_screen_off: { command: 'pkill -f caffeinate || true', successMessage: 'Đã khôi phục tắt màn hình macOS.' },
      disable_auto_shutdown: { command: 'nohup caffeinate -i -s >/dev/null 2>&1 &', successMessage: 'Đã khóa chống tắt máy macOS.' },
      enable_auto_shutdown: { command: 'pkill -f caffeinate || true', successMessage: 'Đã mở lại mặc định macOS.' },
      lid_ignore: { command: 'nohup caffeinate -i -s -m >/dev/null 2>&1 &', successMessage: 'Đã bật caffeinate macOS.' },
      lid_sleep: { command: 'pkill -f caffeinate || true', successMessage: 'Đã khôi phục gập máy macOS.' },
      always_on_mode: { command: 'nohup caffeinate -d -i -s -m >/dev/null 2>&1 &', successMessage: '⚡ Đã bật Chế độ Treo máy 24/7 trên macOS!' },
      disable_always_on_mode: { command: 'pkill -f caffeinate || true', successMessage: 'Đã tắt Chế độ Treo máy 24/7 trên macOS.' },
      power_plan_performance: { command: 'true', successMessage: 'macOS tự quản lý hiệu năng.' },
      power_plan_balanced: { command: 'true', successMessage: 'macOS tự quản lý hiệu năng.' },
      brightness_up: { command: 'true', successMessage: 'Đã gửi lệnh.' },
      brightness_down: { command: 'true', successMessage: 'Đã gửi lệnh.' },
      brightness_max: { command: 'true', successMessage: 'Đã gửi lệnh.' },
      brightness_min: { command: 'true', successMessage: 'Đã gửi lệnh.' },
      brightness_set: { command: 'true', successMessage: 'Đã gửi lệnh.' }
    };
    return map[act] || null;
  }

  return null;
}
