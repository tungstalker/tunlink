import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA_DIR } from './config.mjs';
import { getEnhancedEnv } from './ai-models.mjs';
import { LinuxAutoScreenOffEnforcer } from './linux-dpms-guard.mjs';

export const POWER_GUARD_STATE_PATH = path.join(DATA_DIR, 'power-guard.state.json');

export function defaultPowerGuardPolicy() {
  return {
    disableAutoSleep: false,
    disableAutoScreenOff: false,
    disableAutoShutdown: false,
    lidIgnore: false,
    alwaysOn247: false,
    autoScreenOffSeconds: null,
    scheduledShutdownAt: null,
    updatedAt: null
  };
}

/**
 * Compute canonical active power-guard lock names for a policy.
 */
export function getRequestedLocks(policy = {}) {
  const locks = [];
  const sleep = Boolean(policy.disableAutoSleep || policy.disableAutoShutdown || policy.alwaysOn247);
  const idle = Boolean(policy.disableAutoScreenOff || policy.alwaysOn247);
  const lid = Boolean(policy.lidIgnore || policy.alwaysOn247);
  if (idle) locks.push('idle');
  if (sleep) locks.push('sleep');
  if (lid) locks.push('handle-lid-switch');
  return locks;
}

/**
 * Compute Win32 SetThreadExecutionState bitmask from power-guard policy.
 */
export function computeWindowsExecutionMask(policy = {}) {
  const sleep = Boolean(policy.disableAutoSleep || policy.disableAutoShutdown || policy.alwaysOn247);
  const idle = Boolean(policy.disableAutoScreenOff || policy.alwaysOn247);
  const lid = Boolean(policy.lidIgnore || policy.alwaysOn247);
  if (!sleep && !idle && !lid) return 0;

  let mask = 0x80000000; // ES_CONTINUOUS
  if (sleep || lid) mask = (mask | 0x00000001) >>> 0; // ES_SYSTEM_REQUIRED
  if (lid) mask = (mask | 0x00000040) >>> 0; // ES_AWAYMODE_REQUIRED
  if (idle) mask = (mask | 0x00000002) >>> 0; // ES_DISPLAY_REQUIRED
  return mask >>> 0;
}

/**
 * Build PowerShell loop script calling Win32 SetThreadExecutionState every 30s.
 */
export function buildWindowsAwakeScript(mask) {
  const hexMask = `0x${(mask >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
  return [
    '$ErrorActionPreference="SilentlyContinue";',
    'Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public class TunLinkAwake { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags); }\';',
    `$flags = [uint32](${hexMask});`,
    'while ($true) {',
    '  [TunLinkAwake]::SetThreadExecutionState($flags) | Out-Null;',
    '  Start-Sleep -Seconds 30;',
    '}'
  ].join(' ');
}

function resolveBackendName(platform) {
  if (platform === 'linux') return 'systemd-inhibit';
  if (platform === 'win32') return 'SetThreadExecutionState';
  if (platform === 'darwin') return 'caffeinate';
  return 'none';
}

function buildKeeperSpec(platform, policy) {
  const locks = getRequestedLocks(policy);
  if (locks.length === 0) return null;

  if (platform === 'linux') {
    return {
      backend: 'systemd-inhibit',
      bin: 'systemd-inhibit',
      args: [
        `--what=${locks.join(':')}`,
        '--who=TunLink',
        '--why=TunLink Anti-Sleep / Lid Guard 24/7',
        '--mode=block',
        'sleep',
        'infinity'
      ]
    };
  }

  if (platform === 'win32') {
    const mask = computeWindowsExecutionMask(policy);
    if (!mask) return null;
    const psScript = buildWindowsAwakeScript(mask);
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    return {
      backend: 'SetThreadExecutionState',
      bin: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]
    };
  }

  if (platform === 'darwin') {
    const hasSleep = locks.includes('sleep');
    const hasIdle = locks.includes('idle');
    const flags = hasSleep && hasIdle
      ? ['-dims']
      : hasSleep
        ? ['-ims']
        : ['-d'];
    return {
      backend: 'caffeinate',
      bin: 'caffeinate',
      args: flags
    };
  }

  return null;
}

/**
 * Supervises an OS-level anti-sleep / lid-close inhibitor child process and persists policy.
 */
export class PowerGuardManager {
  constructor({
    statePath = POWER_GUARD_STATE_PATH,
    platform = process.platform,
    spawnImpl = spawn,
    dpmsEnforcer = null,
    enableDpmsEnforcer = (spawnImpl === spawn)
  } = {}) {
    this.statePath = statePath;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
    this.policy = this.loadState();
    this.child = null;
    this.activeSpecKey = '';
    this.respawnTimer = null;
    this.recentRestarts = [];
    this.stopped = false;
    this.lastError = null;
    this._osIdleTimeoutSeconds = 0;
    this.dpmsEnforcer = dpmsEnforcer || (
      enableDpmsEnforcer && this.platform === 'linux'
        ? new LinuxAutoScreenOffEnforcer({ platform: this.platform })
        : null
    );
    this._exitHandler = () => {
      this.stop();
    };
    process.once('exit', this._exitHandler);
  }

  loadState() {
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        return { ...defaultPowerGuardPolicy(), ...(parsed || {}) };
      }
    } catch {}
    return defaultPowerGuardPolicy();
  }

  saveState() {
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(this.policy, null, 2), 'utf8');
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      this.lastError = err?.message || 'Failed to persist power-guard state';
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

  syncOsIdleTimeout(seconds) {
    const num = Number(seconds);
    if (Number.isFinite(num) && num >= 10) {
      this._osIdleTimeoutSeconds = Math.min(86400, Math.round(num));
    } else if (num <= 0) {
      this._osIdleTimeoutSeconds = 0;
    }
    this.syncDpmsEnforcer();
    return this._osIdleTimeoutSeconds;
  }

  syncDpmsEnforcer() {
    if (!this.dpmsEnforcer) return;
    const explicitSecs = this.policy.autoScreenOffSeconds != null
      ? Number(this.policy.autoScreenOffSeconds)
      : null;
    const effectiveSecs = explicitSecs !== null ? explicitSecs : this._osIdleTimeoutSeconds;
    const wantsAutoOff =
      !this.stopped &&
      !this.policy.disableAutoScreenOff &&
      !this.policy.alwaysOn247 &&
      Number.isFinite(effectiveSecs) &&
      effectiveSecs > 0;
    this.dpmsEnforcer.configure({
      enabled: wantsAutoOff,
      timeoutSeconds: wantsAutoOff ? effectiveSecs : 0
    });
  }

  async forceLinuxScreenOffNow(opts = {}) {
    if (!this.dpmsEnforcer || typeof this.dpmsEnforcer.forceScreenOffNow !== 'function') {
      return null;
    }
    return this.dpmsEnforcer.forceScreenOffNow(opts);
  }

  reconcile() {
    if (this.stopped) return this.getStatus();
    this.syncDpmsEnforcer();
    const spec = buildKeeperSpec(this.platform, this.policy);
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
    this.startKeeper(spec, specKey);
    return this.getStatus();
  }

  startKeeper(spec, specKey) {
    if (this.stopped) return;
    let proc;
    try {
      proc = this.spawnImpl(spec.bin, spec.args, {
        stdio: 'ignore',
        windowsHide: true,
        env: getEnhancedEnv(process.env)
      });
    } catch (err) {
      this.lastError = err?.message || `Không khởi chạy được ${spec.bin}`;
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
      const wanted = buildKeeperSpec(this.platform, this.policy);
      if (!wanted) return;

      const now = Date.now();
      this.recentRestarts = this.recentRestarts.filter((t) => now - t < 60_000);
      if (this.recentRestarts.length >= 5) {
        this.lastError = `${spec.bin} thoát liên tục (code=${code}, signal=${signal}); tạm dừng tự khởi động lại.`;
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

  applyPolicyPatch(patch = {}) {
    this.stopped = false;
    this.policy = {
      ...this.policy,
      ...(patch || {}),
      updatedAt: new Date().toISOString()
    };
    this.saveState();
    return this.reconcile();
  }

  restoreOnStartup({ probeOsIdle = false } = {}) {
    this.stopped = false;
    this.policy = this.loadState();
    const status = this.reconcile();
    if (
      probeOsIdle &&
      this.dpmsEnforcer &&
      !this.policy.disableAutoScreenOff &&
      !this.policy.alwaysOn247 &&
      this.policy.autoScreenOffSeconds == null
    ) {
      Promise.resolve(this.dpmsEnforcer.syncTimeoutFromOsIfUnset())
        .then((val) => {
          const num = Number(val);
          if (Number.isFinite(num) && num >= 10) {
            this._osIdleTimeoutSeconds = Math.min(86400, Math.round(num));
            this.syncDpmsEnforcer();
          }
        })
        .catch(() => {});
    }
    return status;
  }

  stop() {
    this.stopped = true;
    this.dpmsEnforcer?.stop();
    this.killChild();
    if (this._exitHandler) {
      try {
        process.removeListener('exit', this._exitHandler);
      } catch {}
      this._exitHandler = null;
    }
  }

  getStatus() {
    const locks = getRequestedLocks(this.policy);
    const active = Boolean(this.child && !this.child.killed && locks.length > 0);
    return {
      active,
      pid: active && this.child?.pid ? this.child.pid : null,
      platform: this.platform,
      locks,
      policy: { ...this.policy },
      backend: active || locks.length > 0 ? resolveBackendName(this.platform) : 'none',
      dpmsEnforcer: this.dpmsEnforcer ? this.dpmsEnforcer.getStatus() : null,
      lastError: this.lastError
    };
  }
}

export const powerGuard = new PowerGuardManager();

export function getPowerGuardStatus() {
  return powerGuard.getStatus();
}

export function updatePowerGuardPolicy(patch = {}) {
  return powerGuard.applyPolicyPatch(patch);
}

export async function restorePowerGuardOnStartup() {
  return powerGuard.restoreOnStartup({ probeOsIdle: true });
}

export function stopPowerGuard() {
  powerGuard.stop();
}
