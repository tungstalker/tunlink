import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './config.mjs';
import { getEnhancedEnv } from './ai-models.mjs';
import { resolveLinuxGuiEnv } from './linux-dpms-guard.mjs';

const execFileAsync = promisify(execFile);

export const POWER_MANAGER_STATE_PATH = path.join(DATA_DIR, 'power-manager.json');
export const DEFAULT_SCREEN_OFF_SECONDS = 300;
export const MIN_SCREEN_OFF_SECONDS = 10;
export const MAX_SCREEN_OFF_SECONDS = 86400;

export function defaultPowerManagerConfig() {
  return {
    keepAwake: true,
    screenOffSeconds: DEFAULT_SCREEN_OFF_SECONDS,
    updatedAt: null
  };
}

export function normalizeScreenOffSeconds(value, fallback = DEFAULT_SCREEN_OFF_SECONDS) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  if (n <= 0) return 0;
  return Math.max(MIN_SCREEN_OFF_SECONDS, Math.min(MAX_SCREEN_OFF_SECONDS, n));
}

function defaultWhichSync(bin, env = process.env) {
  if (process.platform === 'win32') return false;
  try {
    execFileSync('which', [bin], { stdio: 'ignore', env: getEnhancedEnv(env) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect host OS, display session type (wayland / x11 / headless), desktop, and power tools.
 */
export function detectHostEnvironment({
  platform = process.platform,
  env = process.env,
  whichImpl = null
} = {}) {
  const hasBin = typeof whichImpl === 'function'
    ? (bin) => Boolean(whichImpl(bin))
    : (bin) => defaultWhichSync(bin, env);

  const rawSession = String(env?.XDG_SESSION_TYPE || '').trim().toLowerCase();
  const desktop = String(env?.XDG_CURRENT_DESKTOP || env?.DESKTOP_SESSION || '').trim();
  const waylandDisplay = String(env?.WAYLAND_DISPLAY || '').trim();
  const x11Display = String(env?.DISPLAY || '').trim();

  let sessionType = 'headless';
  if (platform === 'win32') {
    sessionType = 'win32';
  } else if (platform === 'darwin') {
    sessionType = 'aqua';
  } else if (rawSession === 'wayland' || waylandDisplay) {
    sessionType = 'wayland';
  } else if (rawSession === 'x11' || x11Display) {
    sessionType = 'x11';
  }

  const tools = platform === 'linux'
    ? {
        systemdInhibit: hasBin('systemd-inhibit'),
        gsettings: hasBin('gsettings'),
        xset: hasBin('xset'),
        gdbus: hasBin('gdbus'),
        busctl: hasBin('busctl')
      }
    : {
        systemdInhibit: false,
        gsettings: false,
        xset: false,
        gdbus: false,
        busctl: false
      };

  const isGnome = /gnome|ubuntu|unity|budgie/i.test(desktop);
  let displayBackend = 'headless-stub';
  if (platform === 'win32') displayBackend = 'win32-stub';
  else if (platform === 'darwin') displayBackend = 'macos-stub';
  else if (isGnome && tools.gsettings) displayBackend = 'gnome-gsettings';
  else if (sessionType === 'x11' && tools.xset) displayBackend = 'x11-dpms';
  else if (tools.gsettings) displayBackend = 'gnome-gsettings';
  else if (tools.xset) displayBackend = 'x11-dpms';

  return {
    platform,
    sessionType,
    desktop: desktop || 'unknown',
    isGnome,
    displayBackend,
    tools
  };
}

/**
 * Build cross-platform keep-awake inhibitor command specification.
 * Crucially, this ONLY inhibits system sleep and NEVER blocks display blanking/idle.
 */
export function buildInhibitorSpec(platform = process.platform, keepAwake = true) {
  if (!keepAwake) return null;

  if (platform === 'linux') {
    return {
      backend: 'systemd-inhibit',
      bin: 'systemd-inhibit',
      args: [
        '--what=sleep',
        '--who=TunLink',
        '--why=Autonomous AI Node Active',
        '--mode=block',
        'sleep',
        'infinity'
      ]
    };
  }

  if (platform === 'win32') {
    // ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001) — intentionally omits ES_DISPLAY_REQUIRED
    const psScript = [
      '$ErrorActionPreference="SilentlyContinue";',
      'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class TunLinkAwake { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags); }\';',
      'while ($true) {',
      '  [TunLinkAwake]::SetThreadExecutionState([uint32]0x80000001) | Out-Null;',
      '  Start-Sleep -Seconds 30;',
      '}'
    ].join(' ');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    return {
      backend: 'SetThreadExecutionState',
      bin: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]
    };
  }

  if (platform === 'darwin') {
    // -i prevents idle system sleep only (omits -d so display can still sleep)
    return {
      backend: 'caffeinate',
      bin: 'caffeinate',
      args: ['-i']
    };
  }

  return null;
}

async function defaultExecImpl(bin, args, env = process.env) {
  return execFileAsync(bin, args, {
    timeout: 4000,
    env: getEnhancedEnv(env)
  });
}

export class PowerManager {
  constructor({
    statePath = POWER_MANAGER_STATE_PATH,
    platform = process.platform,
    env = process.env,
    spawnImpl = spawn,
    execImpl = defaultExecImpl,
    whichImpl = null,
    autoRegisterExitHooks = true
  } = {}) {
    this.statePath = statePath;
    this.platform = platform;
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.execImpl = execImpl;
    this.whichImpl = whichImpl;
    this.config = this.loadState();
    this.child = null;
    this.activeSpecKey = '';
    this.respawnTimer = null;
    this.recentRestarts = [];
    this.stopped = false;
    this.lastError = null;
    this.lastDisplayAppliedAt = null;
    this._exitHandler = null;
    if (autoRegisterExitHooks) {
      this._registerExitHook();
    }
  }

  _registerExitHook() {
    if (this._exitHandler) return;
    this._exitHandler = () => {
      this.stop();
    };
    process.once('exit', this._exitHandler);
  }

  _unregisterExitHook() {
    if (!this._exitHandler) return;
    try {
      process.removeListener('exit', this._exitHandler);
    } catch {}
    this._exitHandler = null;
  }

  loadState() {
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        return {
          keepAwake: parsed?.keepAwake !== undefined ? Boolean(parsed.keepAwake) : true,
          screenOffSeconds: normalizeScreenOffSeconds(parsed?.screenOffSeconds, DEFAULT_SCREEN_OFF_SECONDS),
          updatedAt: parsed?.updatedAt || null
        };
      }
    } catch {}
    return defaultPowerManagerConfig();
  }

  saveState() {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      this.lastError = err?.message || 'Failed to persist power-manager state';
    }
  }

  clearRespawnTimer() {
    if (this.respawnTimer) {
      clearTimeout(this.respawnTimer);
      this.respawnTimer = null;
    }
  }

  killChild() {
    this.clearRespawnTimer();
    const proc = this.child;
    this.child = null;
    this.activeSpecKey = '';
    if (proc) {
      try {
        proc.kill('SIGTERM');
      } catch {}
    }
  }

  reconcile() {
    if (this.stopped) return this.getStatus();
    const spec = buildInhibitorSpec(this.platform, this.config.keepAwake);
    if (!spec) {
      this.killChild();
      this.lastError = null;
      return this.getStatus();
    }

    const specKey = `${spec.bin}|${spec.args.join(' ')}`;
    if (this.child && !this.child.killed && this.activeSpecKey === specKey) {
      return this.getStatus();
    }

    this.killChild();
    this._startInhibitor(spec, specKey);
    return this.getStatus();
  }

  _startInhibitor(spec, specKey) {
    if (this.stopped) return;
    let proc;
    try {
      proc = this.spawnImpl(spec.bin, spec.args, {
        stdio: 'ignore',
        detached: false,
        windowsHide: true,
        env: getEnhancedEnv(this.env)
      });
    } catch (err) {
      this.lastError = err?.message || `Failed to spawn ${spec.bin}`;
      return;
    }

    this.child = proc;
    this.activeSpecKey = specKey;
    this.lastError = null;

    proc.on?.('error', (err) => {
      if (this.child === proc) {
        this.child = null;
        this.activeSpecKey = '';
        this.lastError = err?.message || `${spec.bin} error`;
      }
    });

    proc.on?.('exit', (code, signal) => {
      if (this.child !== proc) return;
      this.child = null;
      this.activeSpecKey = '';
      if (this.stopped) return;
      const wanted = buildInhibitorSpec(this.platform, this.config.keepAwake);
      if (!wanted) return;

      const now = Date.now();
      this.recentRestarts = this.recentRestarts.filter((t) => now - t < 60_000);
      if (this.recentRestarts.length >= 5) {
        this.lastError = `${spec.bin} exited repeatedly (code=${code}, signal=${signal}); paused auto-restart.`;
        return;
      }
      this.recentRestarts.push(now);
      this.clearRespawnTimer();
      this.respawnTimer = setTimeout(() => {
        this.respawnTimer = null;
        this.reconcile();
      }, 2000);
      if (typeof this.respawnTimer.unref === 'function') {
        this.respawnTimer.unref();
      }
    });
  }

  _effectiveEnv() {
    if (this.platform === 'linux' && this.execImpl === defaultExecImpl) {
      return resolveLinuxGuiEnv(this.env);
    }
    return this.env;
  }

  getEnvironment() {
    return detectHostEnvironment({
      platform: this.platform,
      env: this._effectiveEnv(),
      whichImpl: this.whichImpl
    });
  }

  async applyScreenOffTimeout(seconds = this.config.screenOffSeconds) {
    const cleanSeconds = normalizeScreenOffSeconds(seconds, this.config.screenOffSeconds);
    const targetEnv = this._effectiveEnv();
    const host = this.getEnvironment();
    const commands = [];

    if (this.platform === 'win32') {
      const mins = cleanSeconds > 0 ? Math.max(1, Math.round(cleanSeconds / 60)) : 0;
      const psCmd = `powercfg /change monitor-timeout-ac ${mins}; powercfg /change monitor-timeout-dc ${mins}; powercfg /setactive SCHEME_CURRENT`;
      try {
        await this.execImpl('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd], targetEnv);
        commands.push(psCmd);
        this.lastDisplayAppliedAt = new Date().toISOString();
        return {
          ok: true,
          applied: true,
          screenOffSeconds: cleanSeconds,
          backend: 'win32-powercfg',
          sessionType: host.sessionType,
          commands
        };
      } catch (err) {
        this.lastError = err?.message || 'Failed to apply Windows screen-off timeout';
        return {
          ok: false,
          applied: false,
          screenOffSeconds: cleanSeconds,
          backend: 'win32-powercfg',
          sessionType: host.sessionType,
          error: this.lastError,
          commands
        };
      }
    }

    if (this.platform === 'darwin') {
      return {
        ok: true,
        applied: false,
        stub: true,
        screenOffSeconds: cleanSeconds,
        backend: host.displayBackend,
        commands
      };
    }

    if (this.platform !== 'linux') {
      return {
        ok: true,
        applied: false,
        stub: true,
        screenOffSeconds: cleanSeconds,
        backend: host.displayBackend,
        commands
      };
    }

    try {
      if (host.tools.gsettings && (host.isGnome || host.sessionType === 'wayland')) {
        await this.execImpl('gsettings', ['set', 'org.gnome.desktop.session', 'idle-delay', String(cleanSeconds)], targetEnv);
        commands.push(`gsettings set org.gnome.desktop.session idle-delay ${cleanSeconds}`);
        if (cleanSeconds > 0) {
          await this.execImpl('gsettings', ['set', 'org.gnome.desktop.screensaver', 'idle-activation-enabled', 'true'], targetEnv).catch(() => {});
          commands.push('gsettings set org.gnome.desktop.screensaver idle-activation-enabled true');
        }
        if (this.config.keepAwake) {
          await this.execImpl('gsettings', ['set', 'org.gnome.settings-daemon.plugins.power', 'sleep-inactive-ac-type', 'nothing'], targetEnv);
          commands.push("gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing'");
        }
      }

      if (host.tools.xset && (host.sessionType === 'x11' || (host.sessionType !== 'wayland' && targetEnv?.DISPLAY))) {
        await this.execImpl('xset', ['s', 'off'], targetEnv).catch(() => {});
        commands.push('xset s off');
        if (cleanSeconds === 0) {
          await this.execImpl('xset', ['-dpms'], targetEnv);
          commands.push('xset -dpms');
        } else {
          await this.execImpl('xset', ['+dpms'], targetEnv);
          await this.execImpl('xset', ['dpms', String(cleanSeconds), String(cleanSeconds), String(cleanSeconds)], targetEnv);
          commands.push('xset +dpms', `xset dpms ${cleanSeconds} ${cleanSeconds} ${cleanSeconds}`);
        }
      }

      this.lastDisplayAppliedAt = new Date().toISOString();
      return {
        ok: true,
        applied: commands.length > 0,
        screenOffSeconds: cleanSeconds,
        backend: host.displayBackend,
        sessionType: host.sessionType,
        commands
      };
    } catch (err) {
      this.lastError = err?.message || 'Failed to apply screen-off timeout';
      return {
        ok: false,
        applied: false,
        screenOffSeconds: cleanSeconds,
        backend: host.displayBackend,
        sessionType: host.sessionType,
        error: this.lastError,
        commands
      };
    }
  }

  async _tryMutterPowerSaveOff(host, targetEnv) {
    if (host.tools.busctl) {
      try {
        await this.execImpl('busctl', [
          '--user', 'call',
          'org.gnome.Mutter.DisplayConfig',
          '/org/gnome/Mutter/DisplayConfig',
          'org.freedesktop.DBus.Properties',
          'Set', 'ssv',
          'org.gnome.Mutter.DisplayConfig',
          'PowerSaveMode', 'i', '3'
        ], targetEnv);
        return true;
      } catch {}
    }
    if (host.tools.gdbus) {
      try {
        await this.execImpl('gdbus', [
          'call', '--session',
          '--dest', 'org.gnome.Mutter.DisplayConfig',
          '--object-path', '/org/gnome/Mutter/DisplayConfig',
          '--method', 'org.freedesktop.DBus.Properties.Set',
          'org.gnome.Mutter.DisplayConfig',
          'PowerSaveMode',
          '<int32 3>'
        ], targetEnv);
        return true;
      } catch {}
    }
    return false;
  }

  async turnScreenOffNow() {
    const targetEnv = this._effectiveEnv();
    const host = this.getEnvironment();

    if (this.platform === 'win32') {
      const psScript = [
        'Start-Sleep -Milliseconds 350;',
        'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class TunLinkMon { [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult); }\';',
        '$r = [IntPtr]::Zero;',
        '[TunLinkMon]::SendMessageTimeout([IntPtr]0xFFFF, 0x0112, [IntPtr]0xF170, [IntPtr]2, 0x0002, 2000, [ref]$r) | Out-Null;'
      ].join(' ');
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      try {
        await this.execImpl('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], targetEnv);
        return { ok: true, method: 'win32-SendMessageTimeout-SC_MONITORPOWER', sessionType: host.sessionType };
      } catch (err) {
        return { ok: false, method: 'win32-SendMessageTimeout-SC_MONITORPOWER', sessionType: host.sessionType, error: err?.message || String(err) };
      }
    }
    if (this.platform === 'darwin') {
      try {
        await this.execImpl('pmset', ['displaysleepnow'], targetEnv);
        return { ok: true, method: 'macos-pmset-displaysleepnow', sessionType: host.sessionType };
      } catch (err) {
        return { ok: false, method: 'macos-pmset-displaysleepnow', sessionType: host.sessionType, error: err?.message || String(err) };
      }
    }

    if (host.sessionType === 'x11' && host.tools.xset) {
      try {
        await this.execImpl('xset', ['s', 'off'], targetEnv).catch(() => {});
        await this.execImpl('xset', ['+dpms'], targetEnv).catch(() => {});
        await this.execImpl('xset', ['dpms', 'force', 'off'], targetEnv);
        if (host.isGnome) {
          await this._tryMutterPowerSaveOff(host, targetEnv).catch(() => {});
        }
        return { ok: true, method: 'xset dpms force off', sessionType: host.sessionType };
      } catch (err) {
        return { ok: false, method: 'xset dpms force off', sessionType: host.sessionType, error: err?.message || String(err) };
      }
    }

    let screenSaverOk = false;
    let screenSaverErr = null;
    if (host.tools.gdbus) {
      try {
        await this.execImpl('gdbus', [
          'call', '--session',
          '--dest', 'org.gnome.ScreenSaver',
          '--object-path', '/org/gnome/ScreenSaver',
          '--method', 'org.gnome.ScreenSaver.SetActive', 'true'
        ], targetEnv);
        screenSaverOk = true;
      } catch (err) {
        screenSaverErr = err?.message || String(err);
      }
    }

    if (host.tools.busctl || host.tools.gdbus) {
      const mutterOffOk = await this._tryMutterPowerSaveOff(host, targetEnv);
      if (mutterOffOk) {
        return { ok: true, method: 'mutter-powersave-off', sessionType: host.sessionType };
      }
      if (screenSaverOk) {
        return { ok: true, method: 'gdbus org.gnome.ScreenSaver.SetActive', sessionType: host.sessionType };
      }
    }

    if (host.tools.xset) {
      try {
        await this.execImpl('xset', ['s', 'off'], targetEnv).catch(() => {});
        await this.execImpl('xset', ['+dpms'], targetEnv).catch(() => {});
        await this.execImpl('xset', ['dpms', 'force', 'off'], targetEnv);
        return { ok: true, method: 'xset dpms force off', sessionType: host.sessionType };
      } catch (err) {
        return { ok: false, method: 'xset dpms force off', sessionType: host.sessionType, error: err?.message || String(err) };
      }
    }

    if (screenSaverErr) {
      return {
        ok: false,
        method: 'gdbus org.gnome.ScreenSaver.SetActive',
        sessionType: host.sessionType,
        error: screenSaverErr
      };
    }

    return {
      ok: false,
      method: 'none',
      sessionType: host.sessionType,
      note: 'No display blanking tool available in headless environment'
    };
  }

  async start({ applyDisplay = true } = {}) {
    this.stopped = false;
    this._registerExitHook();
    this.config = this.loadState();
    this.reconcile();
    let displayResult = null;
    if (applyDisplay) {
      displayResult = await this.applyScreenOffTimeout(this.config.screenOffSeconds);
    }
    return { ...this.getStatus(), displayResult };
  }

  async updateConfig({ keepAwake, screenOffSeconds, screenOffNow = false } = {}) {
    this.stopped = false;
    this._registerExitHook();
    const next = { ...this.config };
    let changed = false;

    if (keepAwake !== undefined) {
      next.keepAwake = Boolean(keepAwake);
      changed = true;
    }
    if (screenOffSeconds !== undefined) {
      next.screenOffSeconds = normalizeScreenOffSeconds(screenOffSeconds, next.screenOffSeconds);
      changed = true;
    }

    if (changed) {
      next.updatedAt = new Date().toISOString();
      this.config = next;
      this.saveState();
      this.reconcile();
    }

    let displayResult = null;
    if (screenOffSeconds !== undefined || keepAwake !== undefined) {
      displayResult = await this.applyScreenOffTimeout(this.config.screenOffSeconds);
    }

    let screenOffResult = null;
    if (screenOffNow) {
      screenOffResult = await this.turnScreenOffNow();
    }

    return {
      ...this.getStatus(),
      displayResult,
      screenOffResult
    };
  }

  stop() {
    this.stopped = true;
    this.killChild();
    this._unregisterExitHook();
  }

  dispose() {
    this.stop();
  }

  getStatus() {
    const host = this.getEnvironment();
    const spec = buildInhibitorSpec(this.platform, this.config.keepAwake);
    const inhibitorActive = Boolean(this.child && !this.child.killed && this.config.keepAwake);
    return {
      keepAwake: Boolean(this.config.keepAwake),
      screenOffSeconds: this.config.screenOffSeconds,
      inhibitorActive,
      inhibitorPid: inhibitorActive && this.child?.pid ? this.child.pid : null,
      backend: spec ? spec.backend : 'none',
      platform: host.platform,
      sessionType: host.sessionType,
      desktop: host.desktop,
      displayBackend: host.displayBackend,
      tools: host.tools,
      lastDisplayAppliedAt: this.lastDisplayAppliedAt,
      lastError: this.lastError,
      updatedAt: this.config.updatedAt
    };
  }
}

export const powerManager = new PowerManager({ autoRegisterExitHooks: false });

export function getSystemPowerStatus() {
  return powerManager.getStatus();
}

export async function updateSystemPowerConfig(patch = {}) {
  return powerManager.updateConfig(patch);
}

export async function triggerScreenOffNow() {
  return powerManager.turnScreenOffNow();
}

export async function startPowerManager(options = {}) {
  return powerManager.start(options);
}

export function stopPowerManager() {
  powerManager.stop();
}
