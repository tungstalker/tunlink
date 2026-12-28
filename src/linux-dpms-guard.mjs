import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';

const execFileAsync = promisify(execFile);

const MUTTER_DISPLAY_DEST = 'org.gnome.Mutter.DisplayConfig';
const MUTTER_DISPLAY_PATH = '/org/gnome/Mutter/DisplayConfig';
const DBUS_PROPS_IFACE = 'org.freedesktop.DBus.Properties';
const INTERNAL_PANEL_RE = /(?:^|-)(?:eDP|LVDS|DSI)(?:-|\d|$)/i;
const GNOME_DESKTOP_RE = /gnome|ubuntu|unity|budgie/i;

async function defaultExecFileAsync(bin, args = [], opts = {}) {
  return execFileAsync(bin, args, { timeout: 3500, ...opts });
}

/**
 * Determine whether the session environment represents a Wayland session.
 */
export function isWaylandSession(env = {}) {
  const st = String(env?.XDG_SESSION_TYPE || '').trim().toLowerCase();
  if (st === 'wayland') return true;
  if (st === 'x11') return false;
  return Boolean(env?.WAYLAND_DISPLAY);
}

/**
 * Inspect Linux DRM connectors and internal backlight sysfs nodes to detect
 * whether hardware display output or backlight power is still active.
 */
export function readLinuxDisplayHardwareState({
  drmRoot = '/sys/class/drm',
  backlightRoot = '/sys/class/backlight'
} = {}) {
  const connectorsOn = [];
  const backlightsOn = [];
  let sawAnyConnector = false;
  let hasInternalPanelEnabled = false;
  let sawAnyBacklight = false;

  const readTrimmed = (filePath) => {
    try {
      if (!fs.existsSync(filePath)) return '';
      return String(fs.readFileSync(filePath, 'utf8') || '').trim();
    } catch {
      return '';
    }
  };

  try {
    if (drmRoot && fs.existsSync(drmRoot)) {
      const entries = fs.readdirSync(drmRoot);
      for (const entry of entries) {
        if (!/^card\d+-/.test(entry)) continue;
        const dir = path.join(drmRoot, entry);
        const status = readTrimmed(path.join(dir, 'status'));
        if (!status) continue;
        sawAnyConnector = true;
        const enabled = readTrimmed(path.join(dir, 'enabled'));
        if (status !== 'connected' || enabled !== 'enabled') continue;
        if (INTERNAL_PANEL_RE.test(entry)) {
          hasInternalPanelEnabled = true;
        }
        const dpms = readTrimmed(path.join(dir, 'dpms'));
        if (/^on$/i.test(dpms)) {
          connectorsOn.push(entry);
        }
      }
    }
  } catch {}

  if (hasInternalPanelEnabled || !sawAnyConnector) {
    try {
      if (backlightRoot && fs.existsSync(backlightRoot)) {
        const entries = fs.readdirSync(backlightRoot);
        for (const entry of entries) {
          const dir = path.join(backlightRoot, entry);
          const blPower = readTrimmed(path.join(dir, 'bl_power'));
          const actualRaw = readTrimmed(path.join(dir, 'actual_brightness')) || readTrimmed(path.join(dir, 'brightness'));
          if (blPower === '' && actualRaw === '') continue;
          sawAnyBacklight = true;
          const actual = Number(actualRaw);
          if ((blPower === '' || blPower === '0') && Number.isFinite(actual) && actual > 0) {
            backlightsOn.push(entry);
          }
        }
      }
    } catch {}
  }

  return {
    known: sawAnyConnector || sawAnyBacklight,
    hardwareOn: connectorsOn.length > 0 || backlightsOn.length > 0,
    connectorsOn,
    backlightsOn
  };
}

/**
 * Resolve X11/Wayland/D-Bus GUI environment variables for headless or systemd-user processes.
 */
export function resolveLinuxGuiEnv(baseEnv = process.env) {
  const env = getEnhancedEnv(baseEnv);
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  if (fs.existsSync(runtimeDir)) {
    env.XDG_RUNTIME_DIR = runtimeDir;
    const busSock = path.join(runtimeDir, 'bus');
    if (!env.DBUS_SESSION_BUS_ADDRESS && fs.existsSync(busSock)) {
      env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busSock}`;
    }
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
  if (!env.XDG_SESSION_TYPE && env.WAYLAND_DISPLAY) {
    env.XDG_SESSION_TYPE = 'wayland';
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

/**
 * Parse `xset q` DPMS section into enabled state, monitor power state, and timeouts.
 */
export function parseXsetDpmsOutput(raw) {
  const text = String(raw || '');
  const dpmsEnabled = /DPMS is Enabled/i.test(text);
  let monitorState = 'unknown';
  if (/Monitor is On/i.test(text)) {
    monitorState = 'on';
  } else if (/Monitor is (?:Off|in Standby|in Suspend)/i.test(text)) {
    monitorState = 'off';
  }

  let standby = null;
  let suspend = null;
  let off = null;
  const tm = /Standby:\s*(\d+)\s+Suspend:\s*(\d+)\s+Off:\s*(\d+)/i.exec(text);
  if (tm) {
    standby = Number(tm[1]);
    suspend = Number(tm[2]);
    off = Number(tm[3]);
  }

  return { dpmsEnabled, monitorState, standby, suspend, off };
}

/**
 * Parse `gdbus` Mutter IdleMonitor GetIdletime output such as `(uint64 12345,)`.
 */
export function parseMutterIdleTimeMs(raw) {
  const text = String(raw || '');
  const m = /uint64\s+(\d+)/i.exec(text) || /^\s*(\d+)\s*$/.exec(text);
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

/**
 * Parse `xrandr --query` output to capture currently active (CRTC-enabled) outputs
 * along with their exact mode, refresh rate, position, rotation, and primary flag.
 */
export function parseXrandrActiveOutputs(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const outputs = [];
  let current = null;
  for (const line of lines) {
    const connMatch = /^([A-Za-z0-9._-]+)\s+connected\s+(?:(primary)\s+)?(\d+x\d+)\+(\d+)\+(\d+)\s*(.*)$/.exec(line);
    if (connMatch) {
      const rest = connMatch[6] || '';
      const rotMatch = /^\s*(normal|left|right|inverted)\b/.exec(rest);
      current = {
        name: connMatch[1],
        primary: Boolean(connMatch[2]),
        mode: connMatch[3],
        pos: `${connMatch[4]}x${connMatch[5]}`,
        rotate: rotMatch ? rotMatch[1] : 'normal',
        rate: ''
      };
      outputs.push(current);
      continue;
    }
    if (/^[A-Za-z0-9._-]+\s+(?:connected|disconnected)\b/.test(line)) {
      current = null;
      continue;
    }
    if (current && /^\s+\d+x\d+\b/.test(line) && line.includes('*')) {
      const modeMatch = /^\s+(\d+x\d+)\s+(.*)$/.exec(line);
      if (modeMatch) {
        current.mode = modeMatch[1];
        const rateMatch = /(\d+(?:\.\d+)?)\*/.exec(modeMatch[2]);
        if (rateMatch) current.rate = rateMatch[1];
      }
    }
  }
  return outputs;
}

/**
 * Match stubborn Linux DRM connector names (e.g. `card1-HDMI-A-2`) against active XRandR outputs (e.g. `HDMI-2`).
 */
export function matchDrmConnectorsToXrandr(connectorsOn = [], activeOutputs = []) {
  if (!Array.isArray(activeOutputs) || activeOutputs.length === 0) return [];
  const norm = (s) => String(s || '').trim().toLowerCase();
  const stripCard = (s) => norm(s).replace(/^card\d+-/, '');
  const stripDrmPortClass = (s) => stripCard(s).replace(/^hdmi-[a-z]-/, 'hdmi-').replace(/^dp-[a-z]-/, 'dp-');

  const wanted = new Set();
  for (const c of (Array.isArray(connectorsOn) ? connectorsOn : [])) {
    const a = stripCard(c);
    const b = stripDrmPortClass(c);
    if (a) wanted.add(a);
    if (b) wanted.add(b);
  }
  if (wanted.size === 0) return [];

  const matched = activeOutputs.filter((o) => {
    const n = norm(o.name);
    const nStripped = stripDrmPortClass(n);
    return wanted.has(n) || wanted.has(nStripped);
  });
  return matched.length > 0 ? matched : activeOutputs;
}

/**
 * Build atomic `xrandr` CLI arguments to restore previously disabled outputs cleanly.
 */
export function buildXrandrRestoreArgs(savedOutputs = []) {
  const args = [];
  for (const o of (Array.isArray(savedOutputs) ? savedOutputs : [])) {
    if (!o?.name) continue;
    args.push('--output', o.name);
    if (o.mode) {
      args.push('--mode', o.mode);
      if (o.rate) args.push('--rate', o.rate);
    } else {
      args.push('--auto');
    }
    if (o.pos) args.push('--pos', o.pos);
    if (o.rotate) args.push('--rotate', o.rotate);
    if (o.primary) args.push('--primary');
  }
  return args;
}

/**
 * Enforces real hardware DPMS monitor power-off after idle timeout on Linux X11/Wayland,
 * bypassing GNOME's black-curtain-only blanking while preserving instant mouse/keyboard wake.
 */
export class LinuxAutoScreenOffEnforcer {
  constructor({
    platform = process.platform,
    checkIntervalMs = 15000,
    waylandWakePollMs = 750,
    forceCooldownMs = 45000,
    bounceDelayMs = 350,
    xrandrVerifyDelayMs = undefined,
    screenSaverGraceMs = 15000,
    maxIdleForceAttempts = 2,
    envProvider = () => resolveLinuxGuiEnv(process.env),
    execImpl = defaultExecFileAsync,
    hardwareStateProvider = (
      execImpl === defaultExecFileAsync
        ? () => readLinuxDisplayHardwareState()
        : () => ({ known: false, hardwareOn: false, connectorsOn: [], backlightsOn: [] })
    )
  } = {}) {
    this.platform = platform;
    this.checkIntervalMs = checkIntervalMs;
    this.waylandWakePollMs = waylandWakePollMs;
    this.forceCooldownMs = forceCooldownMs;
    this.bounceDelayMs = bounceDelayMs;
    this.xrandrVerifyDelayMs = xrandrVerifyDelayMs !== undefined
      ? Math.max(0, Number(xrandrVerifyDelayMs) || 0)
      : (execImpl === defaultExecFileAsync ? 450 : 0);
    this.screenSaverGraceMs = screenSaverGraceMs;
    this.maxIdleForceAttempts = Math.max(1, Number(maxIdleForceAttempts) || 2);
    this.envProvider = envProvider;
    this.execImpl = execImpl;
    this.hardwareStateProvider = hardwareStateProvider;

    this.timeoutSeconds = 0;
    this.enabled = false;
    this.stopped = false;
    this._timer = null;
    this._wakeTimer = null;
    this._wakePolling = false;
    this._checking = false;
    this.lastIdleMs = null;
    this.lastForcedOffAt = 0;
    this.idleForceAttempts = 0;
    this.forcedOffViaWayland = false;
    this.forcedOffMutterOnX11 = false;
    this.forcedOffViaXrandr = false;
    this._xrandrSavedOutputs = [];
    this.dimmedBacklightByEnforcer = false;
    this.lastAction = 'idle';
    this.lastError = null;
  }

  _sleep(ms) {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      if (typeof t.unref === 'function') t.unref();
    });
  }

  _clearTimers() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._clearWakeTimer();
  }

  _clearWakeTimer() {
    if (this._wakeTimer) {
      clearInterval(this._wakeTimer);
      this._wakeTimer = null;
    }
    this._wakePolling = false;
  }

  async _setWaylandPowerSave(mode, env) {
    try {
      return await this.execImpl(
        'busctl',
        [
          '--user',
          'call',
          MUTTER_DISPLAY_DEST,
          MUTTER_DISPLAY_PATH,
          DBUS_PROPS_IFACE,
          'Set',
          'ssv',
          MUTTER_DISPLAY_DEST,
          'PowerSaveMode',
          'i',
          String(mode)
        ],
        { env, timeout: 3500 }
      );
    } catch (busctlErr) {
      try {
        return await this.execImpl(
          'gdbus',
          [
            'call',
            '--session',
            '--dest',
            MUTTER_DISPLAY_DEST,
            '--object-path',
            MUTTER_DISPLAY_PATH,
            '--method',
            `${DBUS_PROPS_IFACE}.Set`,
            MUTTER_DISPLAY_DEST,
            'PowerSaveMode',
            `<int32 ${mode}>`
          ],
          { env, timeout: 3500 }
        );
      } catch {
        throw busctlErr;
      }
    }
  }

  async _getWaylandPowerSave(env) {
    try {
      const prop = await this.execImpl(
        'busctl',
        [
          '--user',
          'get-property',
          MUTTER_DISPLAY_DEST,
          MUTTER_DISPLAY_PATH,
          MUTTER_DISPLAY_DEST,
          'PowerSaveMode'
        ],
        { env, timeout: 2500 }
      );
      const m = /\bi\s+(-?\d+)\b/.exec(String(prop?.stdout || ''));
      if (m) return Number(m[1]);
    } catch {}

    try {
      const prop = await this.execImpl(
        'gdbus',
        [
          'call',
          '--session',
          '--dest',
          MUTTER_DISPLAY_DEST,
          '--object-path',
          MUTTER_DISPLAY_PATH,
          '--method',
          `${DBUS_PROPS_IFACE}.Get`,
          MUTTER_DISPLAY_DEST,
          'PowerSaveMode'
        ],
        { env, timeout: 2500 }
      );
      const m = /int32\s+(-?\d+)/i.exec(String(prop?.stdout || ''));
      if (m) return Number(m[1]);
    } catch {}

    return null;
  }

  async _dimInternalBacklightIfNeeded(env, hw) {
    if (!hw?.known || !Array.isArray(hw.backlightsOn) || hw.backlightsOn.length === 0) {
      return false;
    }
    try {
      if (!this.dimmedBacklightByEnforcer) {
        await this.execImpl('brightnessctl', ['--save'], { env, timeout: 2500 }).catch(() => {});
      }
      await this.execImpl('brightnessctl', ['set', '0'], { env, timeout: 2500 });
      this.dimmedBacklightByEnforcer = true;
      return true;
    } catch {
      return false;
    }
  }

  async _restoreInternalBacklightIfNeeded(env) {
    if (!this.dimmedBacklightByEnforcer) return;
    this.dimmedBacklightByEnforcer = false;
    try {
      await this.execImpl('brightnessctl', ['--restore'], { env, timeout: 2500 });
    } catch {}
  }

  async _cutStubbornX11OutputsIfNeeded(env, hw) {
    if (!hw?.known || !Array.isArray(hw.connectorsOn) || hw.connectorsOn.length === 0) {
      return false;
    }
    try {
      const xr = await this.execImpl('xrandr', ['--query'], { env, timeout: 3000 });
      const activeOutputs = parseXrandrActiveOutputs(xr?.stdout || '');
      const targets = matchDrmConnectorsToXrandr(hw.connectorsOn, activeOutputs);
      if (targets.length === 0) return false;
      const offArgs = [];
      for (const t of targets) {
        offArgs.push('--output', t.name, '--off');
      }
      await this.execImpl('xrandr', offArgs, { env, timeout: 3500 });
      const existingNames = new Set(this._xrandrSavedOutputs.map((o) => o.name));
      for (const t of targets) {
        if (!existingNames.has(t.name)) {
          this._xrandrSavedOutputs.push(t);
          existingNames.add(t.name);
        }
      }
      this.forcedOffViaXrandr = true;
      return true;
    } catch {
      return false;
    }
  }

  async _restoreXrandrOutputsIfNeeded(env) {
    if (!this.forcedOffViaXrandr && this._xrandrSavedOutputs.length === 0) return false;
    const saved = this._xrandrSavedOutputs.slice();
    this.forcedOffViaXrandr = false;
    this._xrandrSavedOutputs = [];
    if (saved.length === 0) return false;
    const restoreArgs = buildXrandrRestoreArgs(saved);
    try {
      if (restoreArgs.length > 0) {
        await this.execImpl('xrandr', restoreArgs, { env, timeout: 4000 });
        return true;
      }
    } catch {
      try {
        const autoArgs = [];
        for (const o of saved) autoArgs.push('--output', o.name, '--auto');
        if (autoArgs.length > 0) {
          await this.execImpl('xrandr', autoArgs, { env, timeout: 4000 });
          return true;
        }
      } catch {}
    }
    return false;
  }

  async wakeDisplayNow(customEnv = null) {
    if (this.platform !== 'linux') return false;
    const env = customEnv || this.envProvider();
    this._clearWakeTimer();
    const restoredXrandr = await this._restoreXrandrOutputsIfNeeded(env);
    if (this.forcedOffViaWayland || this.forcedOffMutterOnX11) {
      await this._setWaylandPowerSave(0, env).catch(() => {});
      this.forcedOffViaWayland = false;
      this.forcedOffMutterOnX11 = false;
    }
    await this._restoreInternalBacklightIfNeeded(env);
    if (restoredXrandr) {
      await this.execImpl('sh', ['-c', 'xset +dpms && xset dpms force on && xset s reset'], { env, timeout: 2500 }).catch(() => {});
    }
    this.lastForcedOffAt = 0;
    this.idleForceAttempts = 0;
    this.lastAction = restoredXrandr ? 'woke_xrandr' : 'active';
    return restoredXrandr;
  }

  _restoreWaylandDisplayBestEffort(env) {
    const needMutter = this.forcedOffViaWayland || this.forcedOffMutterOnX11;
    const needBacklight = this.dimmedBacklightByEnforcer;
    const needXrandr = this.forcedOffViaXrandr || this._xrandrSavedOutputs.length > 0;
    this.forcedOffViaWayland = false;
    this.forcedOffMutterOnX11 = false;
    this._clearWakeTimer();
    try {
      const targetEnv = env || this.envProvider();
      if (needXrandr) {
        Promise.resolve(this._restoreXrandrOutputsIfNeeded(targetEnv)).catch(() => {});
      }
      if (needMutter) {
        Promise.resolve(this._setWaylandPowerSave(0, targetEnv)).catch(() => {});
      }
      if (needBacklight) {
        Promise.resolve(this._restoreInternalBacklightIfNeeded(targetEnv)).catch(() => {});
      }
    } catch {}
  }

  configure({ enabled, timeoutSeconds } = {}) {
    if (this.platform !== 'linux') return;

    const numSec = Number(timeoutSeconds);
    if (!enabled || !(numSec > 0)) {
      this._clearTimers();
      this.enabled = false;
      this.timeoutSeconds = 0;
      this.idleForceAttempts = 0;
      if (this.forcedOffViaWayland || this.forcedOffMutterOnX11 || this.forcedOffViaXrandr || this.dimmedBacklightByEnforcer) {
        this._restoreWaylandDisplayBestEffort();
      }
      return;
    }

    this.stopped = false;
    this.enabled = true;
    this.timeoutSeconds = Math.max(10, Math.min(86400, Math.round(numSec)));
    if (!this._timer) {
      this._timer = setInterval(() => {
        this.checkOnce().catch(() => {});
      }, this.checkIntervalMs);
      if (typeof this._timer.unref === 'function') {
        this._timer.unref();
      }
    }
  }

  async syncTimeoutFromOsIfUnset() {
    if (this.platform !== 'linux') return 0;
    try {
      const env = this.envProvider();
      const res = await this.execImpl(
        'gsettings',
        ['get', 'org.gnome.desktop.session', 'idle-delay'],
        { env, timeout: 3000 }
      );
      const m = /(?:uint32\s+)?(\d+)/.exec(String(res?.stdout || ''));
      const val = m ? Number(m[1]) : 0;
      if (Number.isFinite(val) && val >= 10 && val <= 86400) {
        this.configure({ enabled: true, timeoutSeconds: val });
        return val;
      }
    } catch (err) {
      this.lastError = err?.message || String(err);
    }
    return 0;
  }

  async getUserIdleMs(env) {
    try {
      const res = await this.execImpl(
        'gdbus',
        [
          'call',
          '--session',
          '--dest',
          'org.gnome.Mutter.IdleMonitor',
          '--object-path',
          '/org/gnome/Mutter/IdleMonitor/Core',
          '--method',
          'org.gnome.Mutter.IdleMonitor.GetIdletime'
        ],
        { env, timeout: 3000 }
      );
      const ms = parseMutterIdleTimeMs(res?.stdout);
      if (ms !== null) return ms;
    } catch {}

    try {
      const res = await this.execImpl('xprintidle', [], { env, timeout: 3000 });
      const val = Number(String(res?.stdout || '').trim());
      if (Number.isFinite(val) && val >= 0) return val;
    } catch {}

    return null;
  }

  async isScreenSaverActive(env) {
    try {
      const ss = await this.execImpl(
        'gdbus',
        [
          'call',
          '--session',
          '--dest',
          'org.gnome.ScreenSaver',
          '--object-path',
          '/org/gnome/ScreenSaver',
          '--method',
          'org.gnome.ScreenSaver.GetActive'
        ],
        { env, timeout: 2500 }
      );
      return /true/i.test(String(ss?.stdout || ''));
    } catch {
      return false;
    }
  }

  async isIdleInhibited(env, { screenSaverActive = undefined } = {}) {
    const ssActive = screenSaverActive !== undefined
      ? Boolean(screenSaverActive)
      : await this.isScreenSaverActive(env);
    if (ssActive) {
      return false;
    }

    try {
      const inh = await this.execImpl(
        'gdbus',
        [
          'call',
          '--session',
          '--dest',
          'org.gnome.SessionManager',
          '--object-path',
          '/org/gnome/SessionManager',
          '--method',
          'org.gnome.SessionManager.IsInhibited',
          '8'
        ],
        { env, timeout: 2500 }
      );
      if (/true/i.test(String(inh?.stdout || ''))) {
        return true;
      }
    } catch {}

    return false;
  }

  _startWaylandWakePoll(env) {
    this._clearWakeTimer();
    this._wakeTimer = setInterval(async () => {
      if (this.stopped || (!this.forcedOffViaWayland && !this.forcedOffViaXrandr) || this._wakePolling) return;
      this._wakePolling = true;
      try {
        const newIdleMs = await this.getUserIdleMs(env);
        if (newIdleMs !== null) {
          if (this.lastIdleMs === null || newIdleMs < this.lastIdleMs || newIdleMs < 5000) {
            const wasXrandr = this.forcedOffViaXrandr;
            if (wasXrandr) {
              await this._restoreXrandrOutputsIfNeeded(env);
              await this.execImpl('sh', ['-c', 'xset +dpms && xset dpms force on && xset s reset'], { env, timeout: 2500 }).catch(() => {});
            }
            if (this.forcedOffViaWayland || this.forcedOffMutterOnX11) {
              await this._setWaylandPowerSave(0, env).catch(() => {});
            }
            await this._restoreInternalBacklightIfNeeded(env);
            this.forcedOffViaWayland = false;
            this.forcedOffMutterOnX11 = false;
            this.lastForcedOffAt = 0;
            this.idleForceAttempts = 0;
            this.lastIdleMs = newIdleMs;
            this.lastAction = wasXrandr ? 'woke_xrandr' : 'woke_wayland';
            this._clearWakeTimer();
          } else if (newIdleMs >= this.lastIdleMs && newIdleMs >= 5000) {
            this.lastIdleMs = newIdleMs;
          }
        }
      } catch (err) {
        this.lastError = err?.message || String(err);
      } finally {
        this._wakePolling = false;
      }
    }, this.waylandWakePollMs);
    if (typeof this._wakeTimer.unref === 'function') {
      this._wakeTimer.unref();
    }
  }

  async forceScreenOffNow({ delayMs = 0 } = {}) {
    if (this.platform !== 'linux') return { ok: false, action: 'unsupported' };
    if (delayMs > 0) await this._sleep(delayMs);

    try {
      const env = this.envProvider();
      const isWayland = isWaylandSession(env);
      const desktop = String(env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || '');

      if (isWayland) {
        await this._setWaylandPowerSave(3, env);
        this.forcedOffViaWayland = true;
        this.lastForcedOffAt = Date.now();
        this.lastIdleMs = await this.getUserIdleMs(env);
        this.lastAction = 'dpms_off_wayland';
        this.lastError = null;
        this._startWaylandWakePoll(env);
        const hw = this.hardwareStateProvider();
        await this._dimInternalBacklightIfNeeded(env, hw);
        return { ok: true, action: 'dpms_off_wayland' };
      }

      await this.execImpl('sh', ['-c', 'xset s off && xset +dpms && xset dpms force off'], { env, timeout: 3500 });
      if (GNOME_DESKTOP_RE.test(desktop)) {
        await this._setWaylandPowerSave(3, env).catch(() => {});
        this.forcedOffMutterOnX11 = true;
      }
      if (this.xrandrVerifyDelayMs > 0) await this._sleep(this.xrandrVerifyDelayMs);
      const hw = this.hardwareStateProvider();
      const cutXrandr = await this._cutStubbornX11OutputsIfNeeded(env, hw);
      await this._dimInternalBacklightIfNeeded(env, hw);
      this.lastForcedOffAt = Date.now();
      this.lastIdleMs = await this.getUserIdleMs(env);
      if (cutXrandr) {
        this._startWaylandWakePoll(env);
      }
      this.lastAction = cutXrandr ? 'dpms_off_x11_xrandr' : 'dpms_off_x11';
      this.lastError = null;
      return { ok: true, action: this.lastAction };
    } catch (err) {
      this.lastError = err?.message || String(err);
      return { ok: false, action: 'error', error: this.lastError };
    }
  }

  async checkOnce() {
    if (this.platform !== 'linux' || !this.enabled || this.stopped || this._checking || this.timeoutSeconds <= 0) {
      return { action: 'skipped' };
    }

    this._checking = true;
    try {
      const env = this.envProvider();
      const isWayland = isWaylandSession(env);
      const desktop = String(env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || '');

      const idleMs = await this.getUserIdleMs(env);
      if (idleMs === null) {
        if (!isWayland) {
          const sec = String(Math.max(1, Math.min(86400, Math.round(Number(this.timeoutSeconds) || 300))));
          await this.execImpl(
            'sh',
            ['-c', `xset s off && xset +dpms && xset dpms ${sec} ${sec} ${sec}`],
            { env, timeout: 3000 }
          ).catch(() => {});
        }
        this.lastAction = 'xset_timer_fallback';
        return { action: 'xset_timer_fallback' };
      }

      const targetMs = this.timeoutSeconds * 1000;
      const screenSaverActive = await this.isScreenSaverActive(env);
      const blankedByScreenSaver = screenSaverActive && idleMs >= this.screenSaverGraceMs;

      if (idleMs < targetMs && !blankedByScreenSaver) {
        if (this.forcedOffViaXrandr) {
          await this._restoreXrandrOutputsIfNeeded(env);
          await this.execImpl('sh', ['-c', 'xset +dpms && xset dpms force on && xset s reset'], { env, timeout: 2500 }).catch(() => {});
          this._clearWakeTimer();
        }
        if (this.forcedOffViaWayland || this.forcedOffMutterOnX11) {
          await this._setWaylandPowerSave(0, env).catch(() => {});
          this.forcedOffViaWayland = false;
          this.forcedOffMutterOnX11 = false;
          this._clearWakeTimer();
        }
        await this._restoreInternalBacklightIfNeeded(env);
        this.lastForcedOffAt = 0;
        this.idleForceAttempts = 0;
        this.lastIdleMs = idleMs;
        this.lastAction = 'active';
        if (!isWayland) {
          const xq = await this.execImpl('xset', ['q'], { env, timeout: 2500 }).catch(() => null);
          if (xq && !parseXsetDpmsOutput(xq.stdout).dpmsEnabled) {
            await this.execImpl('xset', ['+dpms'], { env, timeout: 2500 }).catch(() => {});
          }
        }
        return { action: 'active', idleMs };
      }

      if (Date.now() - this.lastForcedOffAt < this.forceCooldownMs) {
        this.lastAction = 'cooldown';
        return { action: 'cooldown', idleMs };
      }

      if (!screenSaverActive && (await this.isIdleInhibited(env, { screenSaverActive: false }))) {
        this.lastAction = 'inhibited';
        return { action: 'inhibited', idleMs };
      }

      if (!isWayland) {
        const xq = await this.execImpl('xset', ['q'], { env, timeout: 2500 }).catch(() => null);
        const hw = this.hardwareStateProvider();
        const x11MonitorOff = Boolean(xq && parseXsetDpmsOutput(xq.stdout).monitorState === 'off');
        if (x11MonitorOff && (!hw?.known || !hw.hardwareOn || this.idleForceAttempts >= 1)) {
          this.lastIdleMs = idleMs;
          this.lastAction = 'already_off';
          return { action: 'already_off', idleMs };
        }
        if (this.idleForceAttempts >= this.maxIdleForceAttempts) {
          this.lastIdleMs = idleMs;
          this.lastAction = 'already_off';
          return { action: 'already_off', idleMs };
        }
        await this.execImpl('sh', ['-c', 'xset s off && xset +dpms && xset dpms force off'], { env, timeout: 3500 });
        if (GNOME_DESKTOP_RE.test(desktop) || screenSaverActive) {
          await this._setWaylandPowerSave(3, env).catch(() => {});
          this.forcedOffMutterOnX11 = true;
        }
        if (this.xrandrVerifyDelayMs > 0) await this._sleep(this.xrandrVerifyDelayMs);
        const hwAfter = this.hardwareStateProvider();
        const cutXrandr = await this._cutStubbornX11OutputsIfNeeded(env, hwAfter);
        if (hwAfter?.known && Array.isArray(hwAfter.backlightsOn) && hwAfter.backlightsOn.length > 0) {
          await this._dimInternalBacklightIfNeeded(env, hwAfter);
        }
        this.lastForcedOffAt = Date.now();
        this.idleForceAttempts += 1;
        this.lastIdleMs = idleMs;
        if (cutXrandr) {
          this._startWaylandWakePoll(env);
        }
        this.lastAction = cutXrandr ? 'dpms_off_x11_xrandr' : 'dpms_off_x11';
        this.lastError = null;
        return { action: this.lastAction, idleMs };
      }

      const mode = await this._getWaylandPowerSave(env);
      const hw = this.hardwareStateProvider();
      if (mode === 3 && (!hw?.known || !hw.hardwareOn || this.idleForceAttempts >= this.maxIdleForceAttempts)) {
        this.lastIdleMs = idleMs;
        this.lastAction = 'already_off';
        return { action: 'already_off', idleMs };
      }

      if (this.idleForceAttempts >= this.maxIdleForceAttempts) {
        this.lastIdleMs = idleMs;
        this.lastAction = 'already_off';
        return { action: 'already_off', idleMs };
      }

      if (mode === 3 && hw?.known && hw.hardwareOn) {
        await this._setWaylandPowerSave(0, env);
        await this._sleep(this.bounceDelayMs);
        await this._setWaylandPowerSave(3, env);
        const hwAfter = this.hardwareStateProvider();
        if (hwAfter?.known && Array.isArray(hwAfter.backlightsOn) && hwAfter.backlightsOn.length > 0) {
          await this._dimInternalBacklightIfNeeded(env, hwAfter);
        }
        this.forcedOffViaWayland = true;
        this.lastForcedOffAt = Date.now();
        this.idleForceAttempts += 1;
        this.lastIdleMs = idleMs;
        this.lastAction = 'dpms_bounce_wayland';
        this.lastError = null;
        this._startWaylandWakePoll(env);
        return { action: 'dpms_bounce_wayland', idleMs };
      }

      await this._setWaylandPowerSave(3, env);
      const hwAfter = this.hardwareStateProvider();
      if (hwAfter?.known && Array.isArray(hwAfter.backlightsOn) && hwAfter.backlightsOn.length > 0) {
        await this._dimInternalBacklightIfNeeded(env, hwAfter);
      }
      this.forcedOffViaWayland = true;
      this.lastForcedOffAt = Date.now();
      this.idleForceAttempts += 1;
      this.lastIdleMs = idleMs;
      this.lastAction = 'dpms_off_wayland';
      this.lastError = null;
      this._startWaylandWakePoll(env);
      return { action: 'dpms_off_wayland', idleMs };
    } catch (err) {
      this.lastError = err?.message || String(err);
      return { action: 'error', error: this.lastError };
    } finally {
      this._checking = false;
    }
  }

  stop() {
    this.stopped = true;
    this.enabled = false;
    this.idleForceAttempts = 0;
    this._clearTimers();
    if (this.forcedOffViaWayland || this.forcedOffMutterOnX11 || this.forcedOffViaXrandr || this.dimmedBacklightByEnforcer) {
      this._restoreWaylandDisplayBestEffort();
    }
  }

  getStatus() {
    return {
      active: Boolean(this.enabled && !this.stopped && this._timer),
      timeoutSeconds: this.timeoutSeconds,
      lastAction: this.lastAction,
      lastIdleMs: this.lastIdleMs,
      lastForcedOffAt: this.lastForcedOffAt,
      lastError: this.lastError,
      hardwareState: this.hardwareStateProvider()
    };
  }
}
