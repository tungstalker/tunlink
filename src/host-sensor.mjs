/**
 * Host Sensor & Adaptive Model Switching for TunLink host nodes.
 *
 * Monitors external (non-LLM) GPU VRAM usage, fullscreen/game processes, and user
 * idle time every 2–3s with graceful fallbacks on Windows and Linux. Transitions
 * immediately to GAMING / HEAVY_GPU (hard-evicting Ollama VRAM via keep_alive: 0)
 * and uses hysteresis cooldown before returning to IDLE / full tier to avoid
 * alt-tab model thrashing.
 */

import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const HOST_STATES = Object.freeze({
  IDLE: 'IDLE',
  ACTIVE_LIGHT: 'ACTIVE_LIGHT',
  GAMING: 'GAMING',
  HEAVY_GPU: 'HEAVY_GPU'
});

export const NODE_ROUTING_STATES = Object.freeze({
  READY: 'READY',
  LIGHT: 'LIGHT',
  DRAINED: 'DRAINED',
  CPU_ONLY: 'CPU_ONLY'
});

export const DEFAULT_GAME_BLACKLIST = Object.freeze([
  'steam',
  'steamwebhelper',
  'cs2',
  'valorant',
  'valorant-win64-shipping',
  'genshinimpact',
  'genshin',
  'blender',
  'adobe premiere pro',
  'premiere',
  'cyberpunk2077',
  'eldenring',
  'dota2',
  'leagueoflegends',
  'gta5',
  'obs64',
  'davinci resolve'
]);

export const DEFAULT_EXCLUDED_LLM_PROCESSES = Object.freeze([
  'ollama',
  'ollama_llama_server',
  'llama-server',
  'llama.cpp',
  'strata',
  'basalt',
  'vllm'
]);

export const DEFAULT_HOST_SENSOR_CONFIG = Object.freeze({
  enabled: true,
  pollIntervalMs: 2500,
  idleThresholdSec: 300,
  recoveryCooldownSec: 180,
  externalVramHeavyMb: 2048,
  externalVramLightMb: 512,
  gamingFallbackMode: 'pause', // 'pause' | 'cpu_only'
  cpuOnlyMaxThreads: 4,
  lightTierMaxCtx: 4096,
  fullTierMaxCtx: 0,
  configuredNumCtx: 0,
  lightModelTier: 'light',
  fullModelTier: 'full',
  lightModel: '',
  fullModel: '',
  processBlacklist: [...DEFAULT_GAME_BLACKLIST],
  excludedLlmProcesses: [...DEFAULT_EXCLUDED_LLM_PROCESSES]
});

/**
 * Check whether a process name matches any excluded LLM runtime token.
 * @param {string} processName
 * @param {string[]} excludedList
 * @returns {boolean}
 */
export function isExcludedLlmProcess(processName = '', excludedList = DEFAULT_EXCLUDED_LLM_PROCESSES) {
  const raw = String(processName || '').trim().toLowerCase();
  if (!raw) return false;
  const base = path.win32.basename(raw).replace(/\.exe$/i, '');
  const posixBase = path.posix.basename(raw).replace(/\.exe$/i, '');
  return (excludedList || []).some((token) => {
    const t = String(token || '').trim().toLowerCase();
    if (!t) return false;
    return base === t || posixBase === t || raw.includes(t);
  });
}

/**
 * Parse `nvidia-smi --query-gpu=memory.total,memory.free,memory.used --format=csv,noheader,nounits`.
 * @param {string} stdout
 * @returns {{ totalMb: number, freeMb: number, usedMb: number }}
 */
export function parseNvidiaSmiMemory(stdout = '') {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let totalMb = 0;
  let freeMb = 0;
  let usedMb = 0;
  for (const line of lines) {
    const parts = line.split(',').map((s) => Number(s.trim()));
    if (parts.length >= 3 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
      totalMb += parts[0];
      freeMb += parts[1];
      usedMb += parts[2];
    }
  }
  return { totalMb, freeMb, usedMb };
}

/**
 * Parse `nvidia-smi --query-compute-apps=pid,process_name,used_gpu_memory --format=csv,noheader,nounits`
 * and exclude known LLM runtimes so only external VRAM pressure is counted.
 * @param {string} stdout
 * @param {string[]} excludedLlmProcesses
 * @returns {{ externalVramMb: number, externalApps: Array<{ pid: number, name: string, usedMb: number }>, excludedApps: Array<{ pid: number, name: string, usedMb: number }> }}
 */
export function parseNvidiaSmiComputeApps(stdout = '', excludedLlmProcesses = DEFAULT_EXCLUDED_LLM_PROCESSES) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let externalVramMb = 0;
  const externalApps = [];
  const excludedApps = [];
  for (const line of lines) {
    if (/no running processes found/i.test(line)) continue;
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const name = parts.slice(1, -1).join(', ').trim();
    const rawMem = parts[parts.length - 1];
    const usedMb = Number(String(rawMem).replace(/[^\d.]/g, ''));
    if (!Number.isFinite(usedMb) || usedMb < 0) continue;
    const entry = {
      pid: Number.isFinite(pid) ? pid : 0,
      name,
      usedMb
    };
    if (isExcludedLlmProcess(name, excludedLlmProcesses)) {
      excludedApps.push(entry);
    } else {
      externalVramMb += usedMb;
      externalApps.push(entry);
    }
  }
  return { externalVramMb, externalApps, excludedApps };
}

/**
 * Match running process names against a configurable game/heavy-app blacklist.
 * @param {string[]} processNames
 * @param {string[]} blacklist
 * @returns {string[]}
 */
export function matchBlacklistedProcesses(processNames = [], blacklist = DEFAULT_GAME_BLACKLIST) {
  const normalizedBlacklist = (Array.isArray(blacklist) ? blacklist : [])
    .map((s) => String(s || '').trim().toLowerCase())
    .filter(Boolean);
  if (normalizedBlacklist.length === 0) return [];
  const matched = new Set();
  for (const rawName of Array.isArray(processNames) ? processNames : []) {
    const clean = String(rawName || '').trim().toLowerCase().replace(/\.exe$/i, '');
    if (!clean) continue;
    const base = path.win32.basename(clean);
    for (const token of normalizedBlacklist) {
      if (clean === token || base === token || (token.length >= 4 && clean.includes(token))) {
        matched.add(token);
      }
    }
  }
  return [...matched];
}

/**
 * Parse Windows SHQueryUserNotificationState numeric output.
 * 3 = QUNS_RUNNING_D3D_FULL_SCREEN, 4 = QUNS_PRESENTATION_MODE / busy fullscreen.
 * @param {string} stdout
 * @returns {{ state: number | null, fullscreenD3D: boolean }}
 */
export function parseWindowsQunsOutput(stdout = '') {
  const m = String(stdout || '').trim().match(/-?\d+/);
  if (!m) return { state: null, fullscreenD3D: false };
  const state = Number(m[0]);
  return {
    state: Number.isFinite(state) ? state : null,
    fullscreenD3D: state === 3 || state === 4
  };
}

/**
 * Parse `xprintidle` stdout (milliseconds) into seconds.
 * @param {string} stdout
 * @returns {number | null}
 */
export function parseXprintidleOutput(stdout = '') {
  const m = String(stdout || '').trim().match(/^\d+$/);
  if (!m) return null;
  const ms = Number(m[0]);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 1000);
}

/**
 * Parse GNOME Mutter IdleMonitor gdbus output `(uint64 12345,)` into seconds.
 * @param {string} stdout
 * @returns {number | null}
 */
export function parseGdbusIdleOutput(stdout = '') {
  const s = String(stdout || '');
  const m = s.match(/(?:uint64|int64)\s+(\d+)/i) || s.match(/\b(\d+)\b/);
  if (!m) return null;
  const ms = Number(m[1]);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 1000);
}

export function computeVramContextCap(vramTotalMb = 0) {
  const vramGb = (Number(vramTotalMb) || 0) / 1024;
  if (vramGb >= 64) return 131072;
  if (vramGb >= 24) return 65536;
  if (vramGb >= 12) return 32768;
  if (vramGb >= 8) return 16384;
  return 8192;
}

function normalizeConfig(input = {}) {
  const merged = {
    ...DEFAULT_HOST_SENSOR_CONFIG,
    ...(input && typeof input === 'object' ? input : {})
  };
  merged.enabled = merged.enabled !== false;
  merged.pollIntervalMs = Math.max(1000, Math.min(30000, Number(merged.pollIntervalMs) || DEFAULT_HOST_SENSOR_CONFIG.pollIntervalMs));
  merged.idleThresholdSec = Math.max(30, Number(merged.idleThresholdSec) || DEFAULT_HOST_SENSOR_CONFIG.idleThresholdSec);
  merged.recoveryCooldownSec = Math.max(0, Number.isFinite(Number(merged.recoveryCooldownSec)) ? Number(merged.recoveryCooldownSec) : DEFAULT_HOST_SENSOR_CONFIG.recoveryCooldownSec);
  merged.externalVramHeavyMb = Math.max(128, Number(merged.externalVramHeavyMb) || DEFAULT_HOST_SENSOR_CONFIG.externalVramHeavyMb);
  merged.externalVramLightMb = Math.max(0, Number.isFinite(Number(merged.externalVramLightMb)) ? Number(merged.externalVramLightMb) : DEFAULT_HOST_SENSOR_CONFIG.externalVramLightMb);
  merged.gamingFallbackMode = String(merged.gamingFallbackMode || 'pause').toLowerCase() === 'cpu_only' ? 'cpu_only' : 'pause';
  merged.cpuOnlyMaxThreads = Math.max(1, Math.min(64, Number(merged.cpuOnlyMaxThreads) || DEFAULT_HOST_SENSOR_CONFIG.cpuOnlyMaxThreads));
  merged.lightTierMaxCtx = Math.max(512, Number(merged.lightTierMaxCtx) || DEFAULT_HOST_SENSOR_CONFIG.lightTierMaxCtx);
  const rawFullCtx = Number(input?.fullTierMaxCtx);
  merged.fullTierMaxCtx = Number.isFinite(rawFullCtx) && rawFullCtx > 0
    ? Math.max(merged.lightTierMaxCtx, Math.round(rawFullCtx))
    : 0;
  merged.configuredNumCtx = Math.max(0, Math.round(Number(merged.configuredNumCtx) || 0));
  merged.processBlacklist = Array.isArray(merged.processBlacklist)
    ? merged.processBlacklist.map((s) => String(s || '').trim()).filter(Boolean)
    : [...DEFAULT_GAME_BLACKLIST];
  merged.excludedLlmProcesses = Array.isArray(merged.excludedLlmProcesses)
    ? merged.excludedLlmProcesses.map((s) => String(s || '').trim()).filter(Boolean)
    : [...DEFAULT_EXCLUDED_LLM_PROCESSES];
  return merged;
}

const PYNVML_SCRIPT = [
  'import json, sys',
  'try:',
  '  import pynvml',
  'except Exception:',
  '  sys.exit(2)',
  'pynvml.nvmlInit()',
  'count = pynvml.nvmlDeviceGetCount()',
  'total=0; free=0; apps=[]',
  'for i in range(count):',
  '  h = pynvml.nvmlDeviceGetHandleByIndex(i)',
  '  m = pynvml.nvmlDeviceGetMemoryInfo(h)',
  '  total += m.total // (1024*1024)',
  '  free += m.free // (1024*1024)',
  '  for fn in (pynvml.nvmlDeviceGetGraphicsRunningProcesses, pynvml.nvmlDeviceGetComputeRunningProcesses):',
  '    try:',
  '      for p in fn(h):',
  '        used = int((p.usedGpuMemory or 0) // (1024*1024)) if getattr(p, "usedGpuMemory", None) else 0',
  '        try:',
  '          with open(f"/proc/{p.pid}/comm") as f: nm = f.read().strip()',
  '        except Exception:',
  '          nm = f"pid:{p.pid}"',
  '        apps.append({"pid": int(p.pid), "name": nm, "usedMb": used})',
  '    except Exception:',
  '      pass',
  'pynvml.nvmlShutdown()',
  'print(json.dumps({"totalMb": total, "freeMb": free, "apps": apps}))'
].join('\n');

const WIN_QUNS_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class TLQuns {',
  '  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int pquns);',
  '  public static int Get() { int s = 0; SHQueryUserNotificationState(out s); return s; }',
  '}',
  '"@ -ErrorAction SilentlyContinue',
  'Write-Output ([TLQuns]::Get())'
].join('\n');

const WIN_IDLE_SCRIPT = [
  'Add-Type -TypeDefinition @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'public class TLIdle {',
  '  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }',
  '  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);',
  '  public static long Seconds() {',
  '    LASTINPUTINFO lii = new LASTINPUTINFO(); lii.cbSize = (uint)Marshal.SizeOf(lii);',
  '    if (!GetLastInputInfo(ref lii)) return -1;',
  '    uint elapsed = unchecked((uint)Environment.TickCount - lii.dwTime);',
  '    return (long)(elapsed / 1000);',
  '  }',
  '}',
  '"@ -ErrorAction SilentlyContinue',
  'Write-Output ([TLIdle]::Seconds())'
].join('\n');

export class HostSensorManager {
  /**
   * @param {object} options
   * @param {object} [options.config]
   * @param {string|Function} [options.ollamaUrl]
   * @param {Function} [options.unloadOllamaModel]
   * @param {Function} [options.switchModel]
   * @param {object} [options.probes]
   * @param {object} [options.actions]
   * @param {Function} [options.nowFn]
   * @param {Function} [options.onStateChange]
   * @param {string} [options.platform]
   */
  constructor({
    config = {},
    ollamaUrl = 'http://127.0.0.1:11434',
    unloadOllamaModel = null,
    switchModel = null,
    probes = {},
    actions = {},
    nowFn = () => Date.now(),
    onStateChange = null,
    platform = process.platform
  } = {}) {
    this._explicitLightTierMaxCtx = Boolean(config && typeof config === 'object' && config.lightTierMaxCtx !== undefined);
    this._explicitFullTierMaxCtx = Boolean(config && typeof config === 'object' && config.fullTierMaxCtx !== undefined && Number(config.fullTierMaxCtx) > 0);
    this.config = normalizeConfig(config);
    this._ollamaUrl = ollamaUrl;
    this._unloadOllamaModel = unloadOllamaModel;
    this._switchModel = switchModel;
    this._nowFn = nowFn;
    this._onStateChange = onStateChange;
    this._platform = platform;

    this._pynvmlAvailable = null; // cached true/false once probed
    this._timer = null;
    this._ticking = false;

    this.state = HOST_STATES.IDLE;
    this.nodeState = NODE_ROUTING_STATES.READY;
    this.activeModelTier = this.config.fullModelTier;
    this.effectiveMaxCtx = this.resolveFullTierMaxCtx(0);
    this.lastHeavyTriggerAt = null;
    this.lastActiveAt = null;
    this.lastPollAt = 0;
    this.evictedForEpisode = false;
    this.lightPriorityApplied = false;
    this.lastSample = null;
    this.lastError = '';
    this.stats = {
      polls: 0,
      evictions: 0,
      transitions: 0,
      errors: 0
    };

    this._probes = {
      vram: probes.vram || (() => this.probeExternalVram()),
      game: probes.game || (() => this.probeGameOrFullscreen()),
      idle: probes.idle || (() => this.probeUserIdleSec())
    };
    this._actions = {
      evictVram: actions.evictVram || (() => this._defaultEvictVram()),
      applyLightMode: actions.applyLightMode || ((ctx) => this._defaultApplyLightMode(ctx)),
      restoreNormalPriority: actions.restoreNormalPriority || (() => this._defaultRestoreNormalPriority())
    };
  }

  _resolveOllamaUrl() {
    if (typeof this._ollamaUrl === 'function') {
      return String(this._ollamaUrl() || 'http://127.0.0.1:11434');
    }
    return String(this._ollamaUrl || 'http://127.0.0.1:11434');
  }

  async _defaultEvictVram() {
    if (typeof this._unloadOllamaModel === 'function') {
      return this._unloadOllamaModel(this._resolveOllamaUrl());
    }
    return { ok: false, skipped: true };
  }

  async _defaultApplyLightMode({ numCtx, model } = {}) {
    if (typeof this._switchModel === 'function' && model) {
      await Promise.resolve(this._switchModel({
        ollamaUrl: this._resolveOllamaUrl(),
        model,
        numCtx
      })).catch(() => {});
    }
    if (this._platform === 'linux') {
      const targetNames = ['ollama', 'llama-server', 'ollama_llama_server'];
      try {
        const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,comm='], { timeout: 2000 });
        const pids = String(stdout || '')
          .split(/\r?\n/)
          .map((line) => line.trim().match(/^(\d+)\s+(.+)$/))
          .filter((m) => m && targetNames.some((n) => m[2].toLowerCase().includes(n)))
          .map((m) => m[1]);
        for (const pid of pids) {
          await execFileAsync('renice', ['-n', '10', '-p', pid], { timeout: 1500 }).catch(() => {});
        }
      } catch {}
    } else if (this._platform === 'win32') {
      const cmd = "(Get-Process -Name ollama,ollama_llama_server,llama-server -ErrorAction SilentlyContinue) | ForEach-Object { try { $_.PriorityClass = 'BelowNormal' } catch {} }";
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: 3000 }).catch(() => {});
    }
    return { ok: true };
  }

  async _defaultRestoreNormalPriority() {
    if (this._platform === 'linux') {
      const targetNames = ['ollama', 'llama-server', 'ollama_llama_server'];
      try {
        const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,comm='], { timeout: 2000 });
        const pids = String(stdout || '')
          .split(/\r?\n/)
          .map((line) => line.trim().match(/^(\d+)\s+(.+)$/))
          .filter((m) => m && targetNames.some((n) => m[2].toLowerCase().includes(n)))
          .map((m) => m[1]);
        for (const pid of pids) {
          await execFileAsync('renice', ['-n', '0', '-p', pid], { timeout: 1500 }).catch(() => {});
        }
      } catch {}
    } else if (this._platform === 'win32') {
      const cmd = "(Get-Process -Name ollama,ollama_llama_server,llama-server -ErrorAction SilentlyContinue) | ForEach-Object { try { $_.PriorityClass = 'Normal' } catch {} }";
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: 3000 }).catch(() => {});
    }
    return { ok: true };
  }

  /**
   * Probe GPU VRAM used by external (non-LLM) processes.
   * Uses pynvml when available (cached probe), falling back immediately to nvidia-smi.
   */
  async probeExternalVram() {
    const empty = { available: false, vramTotalMb: 0, vramFreeMb: 0, externalVramMb: 0, externalApps: [] };

    if (this._pynvmlAvailable !== false) {
      try {
        const pyBin = this._platform === 'win32' ? 'python' : 'python3';
        const { stdout } = await execFileAsync(pyBin, ['-c', PYNVML_SCRIPT], { timeout: 2500 });
        const parsed = JSON.parse(String(stdout || '{}'));
        this._pynvmlAvailable = true;
        const excluded = this.config.excludedLlmProcesses;
        const externalApps = (Array.isArray(parsed.apps) ? parsed.apps : [])
          .filter((a) => !isExcludedLlmProcess(a?.name, excluded));
        const externalVramMb = externalApps.reduce((acc, a) => acc + (Number(a.usedMb) || 0), 0);
        return {
          available: true,
          source: 'pynvml',
          vramTotalMb: Number(parsed.totalMb) || 0,
          vramFreeMb: Number(parsed.freeMb) || 0,
          externalVramMb,
          externalApps
        };
      } catch (err) {
        if (err?.code === 2 || err?.code === 'ENOENT') {
          this._pynvmlAvailable = false;
        } else {
          this._pynvmlAvailable = false;
        }
      }
    }

    try {
      const { stdout: memOut } = await execFileAsync(
        'nvidia-smi',
        ['--query-gpu=memory.total,memory.free,memory.used', '--format=csv,noheader,nounits'],
        { timeout: 2500 }
      );
      const mem = parseNvidiaSmiMemory(memOut);
      let externalVramMb = 0;
      let externalApps = [];
      try {
        const { stdout: appOut } = await execFileAsync(
          'nvidia-smi',
          ['--query-compute-apps=pid,process_name,used_gpu_memory', '--format=csv,noheader,nounits'],
          { timeout: 2500 }
        );
        const parsed = parseNvidiaSmiComputeApps(appOut, this.config.excludedLlmProcesses);
        externalVramMb = parsed.externalVramMb;
        externalApps = parsed.externalApps;
      } catch {}
      return {
        available: mem.totalMb > 0,
        source: 'nvidia-smi',
        vramTotalMb: mem.totalMb,
        vramFreeMb: mem.freeMb,
        externalVramMb,
        externalApps
      };
    } catch {
      return empty;
    }
  }

  /**
   * Detect D3D fullscreen apps (Windows) / X11 fullscreen (Linux) and blacklisted games/creative apps.
   */
  async probeGameOrFullscreen() {
    let fullscreenD3D = false;
    let processNames = [];

    if (this._platform === 'win32') {
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WIN_QUNS_SCRIPT],
          { timeout: 2500 }
        );
        fullscreenD3D = parseWindowsQunsOutput(stdout).fullscreenD3D;
      } catch {}
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', 'Get-Process | Select-Object -ExpandProperty ProcessName'],
          { timeout: 2500 }
        );
        processNames = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      } catch {}
    } else if (this._platform === 'linux') {
      try {
        const { stdout } = await execFileAsync('ps', ['-eo', 'comm='], { timeout: 2000 });
        processNames = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      } catch {}
      if (process.env.DISPLAY) {
        try {
          const { stdout: activeOut } = await execFileAsync('xprop', ['-root', '_NET_ACTIVE_WINDOW'], { timeout: 1500 });
          const winMatch = String(activeOut || '').match(/0x[0-9a-fA-F]+/);
          if (winMatch && winMatch[0] !== '0x0') {
            const { stdout: propOut } = await execFileAsync('xprop', ['-id', winMatch[0], '_NET_WM_STATE'], { timeout: 1500 });
            if (/_NET_WM_STATE_FULLSCREEN/.test(String(propOut || ''))) {
              fullscreenD3D = true;
            }
          }
        } catch {}
      }
    }

    const matchedProcesses = matchBlacklistedProcesses(processNames, this.config.processBlacklist);
    return {
      fullscreenD3D,
      matchedProcesses,
      isGameOrHeavyApp: Boolean(fullscreenD3D || matchedProcesses.length > 0)
    };
  }

  /**
   * Read user idle time in seconds (Windows GetLastInputInfo, Linux xprintidle / GNOME Mutter DBus).
   */
  async probeUserIdleSec() {
    if (this._platform === 'win32') {
      try {
        const { stdout } = await execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WIN_IDLE_SCRIPT],
          { timeout: 2500 }
        );
        const sec = Number(String(stdout || '').trim());
        if (Number.isFinite(sec) && sec >= 0) {
          return { available: true, idleSec: Math.floor(sec) };
        }
      } catch {}
      return { available: false, idleSec: null };
    }

    if (this._platform === 'linux') {
      try {
        const { stdout } = await execFileAsync('xprintidle', [], { timeout: 1500 });
        const sec = parseXprintidleOutput(stdout);
        if (sec !== null) return { available: true, idleSec: sec };
      } catch {}
      try {
        const { stdout } = await execFileAsync(
          'gdbus',
          [
            'call',
            '--session',
            '--dest', 'org.gnome.Mutter.IdleMonitor',
            '--object-path', '/org/gnome/Mutter/IdleMonitor/Core',
            '--method', 'org.gnome.Mutter.IdleMonitor.GetIdletime'
          ],
          { timeout: 1500 }
        );
        const sec = parseGdbusIdleOutput(stdout);
        if (sec !== null) return { available: true, idleSec: sec };
      } catch {}
    }

    return { available: false, idleSec: null };
  }

  /**
   * Evaluate one sensor sample against the 3-level state machine with hysteresis.
   * Escalation to GAMING / HEAVY_GPU is immediate (0 delay).
   * Recovery out of GAMING / HEAVY_GPU waits `recoveryCooldownSec` since the last trigger.
   */
  async evaluateSample(sample = {}, nowMs = this._nowFn()) {
    const cfg = this.config;
    const vram = sample?.vram || { available: false, vramTotalMb: 0, vramFreeMb: 0, externalVramMb: 0, externalApps: [] };
    const game = sample?.game || { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false };
    const idle = sample?.idle || { available: false, idleSec: null };

    this.lastSample = { vram, game, idle };
    this.lastPollAt = nowMs;

    const prevState = this.state;
    const prevNodeState = this.nodeState;
    const prevTier = this.activeModelTier;
    const prevCtx = this.effectiveMaxCtx;

    const isGameTrigger = Boolean(game.isGameOrHeavyApp);
    const isHeavyVramTrigger = Boolean(vram.available && Number(vram.externalVramMb) >= cfg.externalVramHeavyMb);
    const heavyTriggerActive = isGameTrigger || isHeavyVramTrigger;

    if (heavyTriggerActive) {
      this.lastHeavyTriggerAt = nowMs;
      const targetState = isGameTrigger ? HOST_STATES.GAMING : HOST_STATES.HEAVY_GPU;
      this.state = targetState;
      this.nodeState = cfg.gamingFallbackMode === 'cpu_only' ? NODE_ROUTING_STATES.CPU_ONLY : NODE_ROUTING_STATES.DRAINED;
      this.activeModelTier = cfg.gamingFallbackMode === 'cpu_only' ? 'cpu-only' : 'evicted';
      this.effectiveMaxCtx = cfg.gamingFallbackMode === 'cpu_only' ? Math.min(2048, cfg.lightTierMaxCtx) : 0;

      if (!this.evictedForEpisode) {
        this.evictedForEpisode = true;
        this.stats.evictions += 1;
        await Promise.resolve(this._actions.evictVram()).catch(() => {});
      }
    } else {
      const currentlyHeavy = this.state === HOST_STATES.GAMING || this.state === HOST_STATES.HEAVY_GPU;
      const cooldownMs = cfg.recoveryCooldownSec * 1000;
      const sinceHeavyMs = this.lastHeavyTriggerAt !== null ? (nowMs - this.lastHeavyTriggerAt) : Infinity;
      const inHeavyCooldown = currentlyHeavy && sinceHeavyMs < cooldownMs;

      if (inHeavyCooldown) {
        // Hold current GAMING / HEAVY_GPU state to prevent alt-tab thrashing
        this.nodeState = cfg.gamingFallbackMode === 'cpu_only' ? NODE_ROUTING_STATES.CPU_ONLY : NODE_ROUTING_STATES.DRAINED;
      } else {
        const idleSec = (idle && idle.idleSec !== null && idle.idleSec !== undefined && Number.isFinite(Number(idle.idleSec)))
          ? Number(idle.idleSec)
          : null;
        const extVramLow = !vram.available || Number(vram.externalVramMb || 0) < cfg.externalVramLightMb;
        const shouldBeIdle = idleSec !== null && idleSec >= cfg.idleThresholdSec && extVramLow && sinceHeavyMs >= cooldownMs;

        if (shouldBeIdle) {
          this.state = HOST_STATES.IDLE;
          this.nodeState = NODE_ROUTING_STATES.READY;
          this.activeModelTier = cfg.fullModelTier;
          this.effectiveMaxCtx = this.resolveFullTierMaxCtx(vram.available ? Number(vram.vramTotalMb) || 0 : 0);
          this.evictedForEpisode = false;
          if (this.lightPriorityApplied) {
            this.lightPriorityApplied = false;
            await Promise.resolve(this._actions.restoreNormalPriority()).catch(() => {});
          }
        } else {
          this.state = HOST_STATES.ACTIVE_LIGHT;
          this.nodeState = NODE_ROUTING_STATES.LIGHT;
          this.activeModelTier = cfg.lightModelTier;
          const vramTotalMb = vram.available ? (Number(vram.vramTotalMb) || 0) : 0;
          const vramFreeMb = vram.available ? (Number(vram.vramFreeMb) || 0) : 0;
          const extVramLowForCtx = !vram.available || Number(vram.externalVramMb || 0) < cfg.externalVramLightMb;
          const envCtx = Math.max(0, Math.round(Number(process.env.OLLAMA_CONTEXT_LENGTH) || 0));
          const vramCap = computeVramContextCap(vramTotalMb);
          const safeConfiguredCeiling = vramTotalMb >= 65536 ? 131072 : (vramTotalMb >= 16384 ? 65536 : 32768);
          const configuredLightCtx = (!this._explicitLightTierMaxCtx && extVramLowForCtx && cfg.configuredNumCtx >= 8192)
            ? Math.min(cfg.configuredNumCtx, safeConfiguredCeiling)
            : 0;
          let activeLightCtx;
          if (this._explicitLightTierMaxCtx) {
            activeLightCtx = cfg.lightTierMaxCtx;
          } else if (vram.available && vramFreeMb >= 16384) {
            activeLightCtx = Math.max(32768, envCtx, configuredLightCtx, extVramLowForCtx ? vramCap : 32768);
          } else if (vram.available && vramFreeMb >= 8192) {
            activeLightCtx = Math.max(16384, configuredLightCtx, extVramLowForCtx ? Math.min(32768, vramCap) : 16384);
          } else {
            activeLightCtx = Math.max(
              cfg.lightTierMaxCtx,
              configuredLightCtx,
              (vram.available && vramFreeMb >= 4096 && extVramLowForCtx) ? 8192 : 0
            );
          }
          this.effectiveMaxCtx = activeLightCtx;
          this.lastActiveAt = nowMs;
          this.evictedForEpisode = false;
          if (!this.lightPriorityApplied) {
            this.lightPriorityApplied = true;
            await Promise.resolve(this._actions.applyLightMode({
              model: cfg.lightModel,
              numCtx: activeLightCtx,
              ollamaUrl: this._resolveOllamaUrl()
            })).catch(() => {});
          }
        }
      }
    }

    const changed =
      prevState !== this.state ||
      prevNodeState !== this.nodeState ||
      prevTier !== this.activeModelTier ||
      prevCtx !== this.effectiveMaxCtx;

    if (changed) {
      this.stats.transitions += 1;
      if (typeof this._onStateChange === 'function') {
        try {
          this._onStateChange({
            from: prevState,
            to: this.state,
            nodeState: this.nodeState,
            payload: this.getHeartbeatPayload(nowMs)
          });
        } catch {}
      }
    }

    return this.getHeartbeatPayload(nowMs);
  }

  /**
   * Collect all probes gracefully and advance the state machine by one tick.
   */
  async tick(nowMs = this._nowFn()) {
    if (this._ticking) return this.getHeartbeatPayload(nowMs);
    this._ticking = true;
    try {
      const [vramRes, gameRes, idleRes] = await Promise.allSettled([
        this._probes.vram(),
        this._probes.game(),
        this._probes.idle()
      ]);
      const sample = {
        vram: vramRes.status === 'fulfilled' && vramRes.value
          ? vramRes.value
          : { available: false, vramTotalMb: 0, vramFreeMb: 0, externalVramMb: 0, externalApps: [] },
        game: gameRes.status === 'fulfilled' && gameRes.value
          ? gameRes.value
          : { fullscreenD3D: false, matchedProcesses: [], isGameOrHeavyApp: false },
        idle: idleRes.status === 'fulfilled' && idleRes.value
          ? idleRes.value
          : { available: false, idleSec: null }
      };
      this.stats.polls += 1;
      this.lastError = '';
      return await this.evaluateSample(sample, nowMs);
    } catch (err) {
      this.stats.errors += 1;
      this.lastError = String(err?.message || err || 'HOST_SENSOR_ERROR');
      return this.getHeartbeatPayload(nowMs);
    } finally {
      this._ticking = false;
    }
  }

  getCooldownRemainingSec(nowMs = this._nowFn()) {
    if (this.state !== HOST_STATES.GAMING && this.state !== HOST_STATES.HEAVY_GPU) return 0;
    if (this.lastHeavyTriggerAt === null) return 0;
    const remMs = (this.lastHeavyTriggerAt + this.config.recoveryCooldownSec * 1000) - nowMs;
    return remMs > 0 ? Math.ceil(remMs / 1000) : 0;
  }

  resolveFullTierMaxCtx(vramTotalMb = 0) {
    const envCtx = Math.max(0, Math.round(Number(process.env.OLLAMA_CONTEXT_LENGTH) || 0));
    const cfgCtx = Number(this.config.configuredNumCtx) || 0;
    const explicitCap = this._explicitFullTierMaxCtx ? (Number(this.config.fullTierMaxCtx) || 0) : 0;
    return Math.max(envCtx, cfgCtx, explicitCap, computeVramContextCap(vramTotalMb));
  }

  getInferenceOverrides() {
    if (this.state === HOST_STATES.IDLE) {
      return {
        blocked: false,
        num_ctx: this.effectiveMaxCtx || this.resolveFullTierMaxCtx(Number(this.lastSample?.vram?.vramTotalMb) || 0),
        model_tier: this.config.fullModelTier
      };
    }
    if (this.state === HOST_STATES.ACTIVE_LIGHT) {
      return {
        blocked: false,
        num_ctx: this.effectiveMaxCtx || this.config.lightTierMaxCtx,
        model_tier: this.config.lightModelTier
      };
    }
    if (this.config.gamingFallbackMode === 'cpu_only') {
      return {
        blocked: false,
        num_gpu: 0,
        num_thread: this.config.cpuOnlyMaxThreads,
        num_ctx: Math.min(2048, this.config.lightTierMaxCtx),
        model_tier: 'cpu-only'
      };
    }
    return {
      blocked: true,
      reason: 'HOST_GAMING_DRAINED'
    };
  }

  getHeartbeatPayload(nowMs = this._nowFn()) {
    const vramFreeMb = Number(this.lastSample?.vram?.vramFreeMb) || 0;
    const vramTotalMb = Number(this.lastSample?.vram?.vramTotalMb) || 0;
    const externalVramMb = Number(this.lastSample?.vram?.externalVramMb) || 0;
    return {
      host_state: this.state,
      node_state: this.nodeState,
      vram_free: Number((vramFreeMb / 1024).toFixed(2)),
      vram_free_mb: Math.round(vramFreeMb),
      vram_total_mb: Math.round(vramTotalMb),
      external_vram_mb: Math.round(externalVramMb),
      max_ctx: this.effectiveMaxCtx,
      active_model_tier: this.activeModelTier,
      idle_sec: this.lastSample?.idle?.idleSec ?? null,
      game_detected: Boolean(this.lastSample?.game?.isGameOrHeavyApp),
      matched_processes: Array.isArray(this.lastSample?.game?.matchedProcesses) ? [...this.lastSample.game.matchedProcesses] : [],
      gaming_fallback_mode: this.config.gamingFallbackMode,
      cooldown_remaining_sec: this.getCooldownRemainingSec(nowMs),
      inference_overrides: this.getInferenceOverrides(),
      updated_at: new Date(this.lastPollAt || nowMs).toISOString()
    };
  }

  getStatus() {
    return {
      enabled: this.config.enabled,
      running: Boolean(this._timer),
      config: { ...this.config },
      stats: { ...this.stats },
      lastError: this.lastError,
      heartbeat: this.getHeartbeatPayload()
    };
  }

  updateConfig(patch = {}) {
    const wasRunning = Boolean(this._timer);
    if (patch && typeof patch === 'object' && patch.lightTierMaxCtx !== undefined) {
      this._explicitLightTierMaxCtx = true;
    }
    this.config = normalizeConfig({ ...this.config, ...(patch && typeof patch === 'object' ? patch : {}) });
    if (wasRunning && !this.config.enabled) {
      this.stop();
    } else if (wasRunning) {
      this.stop();
      this.start();
    } else if (this.config.enabled && patch?.enabled === true) {
      this.start();
    }
    return this.getStatus();
  }

  start() {
    if (this._timer || !this.config.enabled) return false;
    this.tick().catch(() => {});
    this._timer = setInterval(() => {
      this.tick().catch(() => {});
    }, this.config.pollIntervalMs);
    this._timer.unref?.();
    return true;
  }

  stop() {
    if (!this._timer) return false;
    clearInterval(this._timer);
    this._timer = null;
    return true;
  }
}
