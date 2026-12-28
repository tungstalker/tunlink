import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  PowerGuardManager,
  computeWindowsExecutionMask,
  getRequestedLocks
} from '../src/power-guard.mjs';
import {
  LinuxAutoScreenOffEnforcer,
  buildXrandrRestoreArgs,
  isWaylandSession,
  matchDrmConnectorsToXrandr,
  parseMutterIdleTimeMs,
  parseXrandrActiveOutputs,
  parseXsetDpmsOutput,
  readLinuxDisplayHardwareState,
  resolveLinuxGuiEnv
} from '../src/linux-dpms-guard.mjs';
import { PowerManager } from '../src/power-manager.mjs';
import {
  MACHINE_SETTING_ACTIONS,
  buildRemoteMachineSettingCommand,
  parsePowercfgIndices
} from '../src/control.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function makeMockSpawner() {
  const spawned = [];
  const spawnImpl = (bin, args, opts) => {
    const proc = new EventEmitter();
    proc.pid = 40000 + spawned.length;
    proc.killed = false;
    proc.kill = (sig) => {
      proc.killed = true;
      proc.signalKilled = sig;
      proc.emit('exit', 0, sig || 'SIGTERM');
    };
    spawned.push({ bin, args, opts, proc });
    return proc;
  };
  return { spawned, spawnImpl };
}

test('PowerGuardManager persists policy, spawns systemd-inhibit on Linux, restores on startup, and stops cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pg-lin-'));
  const statePath = path.join(tmpDir, 'power-guard.state.json');
  try {
    const { spawned, spawnImpl } = makeMockSpawner();
    const mgr = new PowerGuardManager({ statePath, platform: 'linux', spawnImpl });

    let st = mgr.applyPolicyPatch({ disableAutoSleep: true, lidIgnore: true });
    assert.equal(st.active, true);
    assert.equal(st.backend, 'systemd-inhibit');
    assert.deepEqual(st.locks, ['sleep', 'handle-lid-switch']);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].bin, 'systemd-inhibit');
    assert.ok(spawned[0].args.includes('--what=sleep:handle-lid-switch'));
    assert.ok(spawned[0].args.includes('--mode=block'));

    // Re-applying identical policy must NOT respawn child
    mgr.applyPolicyPatch({ disableAutoSleep: true, lidIgnore: true });
    assert.equal(spawned.length, 1);

    // Persisted on disk and restored by a fresh PowerGuardManager instance
    assert.equal(fs.existsSync(statePath), true);
    mgr.stop();
    assert.equal(spawned[0].proc.killed, true);

    const { spawned: spawned2, spawnImpl: spawnImpl2 } = makeMockSpawner();
    const mgr2 = new PowerGuardManager({ statePath, platform: 'linux', spawnImpl: spawnImpl2 });
    const restored = mgr2.restoreOnStartup();
    assert.equal(restored.active, true);
    assert.equal(spawned2.length, 1);
    assert.deepEqual(restored.locks, ['sleep', 'handle-lid-switch']);
    mgr2.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PowerGuardManager builds Win32 SetThreadExecutionState bitmask & EncodedCommand and macOS caffeinate args', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pg-os-'));
  try {
    const maskAll = computeWindowsExecutionMask({ alwaysOn247: true });
    assert.equal(maskAll, 0x80000043);
    const maskSleepOnly = computeWindowsExecutionMask({ disableAutoSleep: true });
    assert.equal(maskSleepOnly, 0x80000001);
    assert.equal(computeWindowsExecutionMask({}), 0);

    const winSpawner = makeMockSpawner();
    const winMgr = new PowerGuardManager({
      statePath: path.join(tmpDir, 'win.json'),
      platform: 'win32',
      spawnImpl: winSpawner.spawnImpl
    });
    const winSt = winMgr.applyPolicyPatch({ alwaysOn247: true });
    assert.equal(winSt.active, true);
    assert.equal(winSt.backend, 'SetThreadExecutionState');
    assert.equal(winSpawner.spawned[0].bin, 'powershell.exe');
    const b64Idx = winSpawner.spawned[0].args.indexOf('-EncodedCommand');
    assert.ok(b64Idx >= 0);
    const decoded = Buffer.from(winSpawner.spawned[0].args[b64Idx + 1], 'base64').toString('utf16le');
    assert.match(decoded, /SetThreadExecutionState/);
    assert.match(decoded, /0x80000043/);
    winMgr.stop();

    const macSpawner = makeMockSpawner();
    const macMgr = new PowerGuardManager({
      statePath: path.join(tmpDir, 'mac.json'),
      platform: 'darwin',
      spawnImpl: macSpawner.spawnImpl
    });
    const macSt = macMgr.applyPolicyPatch({ disableAutoSleep: true, disableAutoScreenOff: true });
    assert.equal(macSt.active, true);
    assert.equal(macSt.backend, 'caffeinate');
    assert.equal(macSpawner.spawned[0].bin, 'caffeinate');
    assert.deepEqual(macSpawner.spawned[0].args, ['-i', '-s', '-m', '-d']);
    assert.deepEqual(getRequestedLocks(macSt.policy), ['idle', 'sleep']);
    macMgr.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parsePowercfgIndices parses both English and localized non-English powercfg outputs', () => {
  const enRaw = `
    Power Setting GUID: 29f6c1db-86da-48c5-9fdb-f2b67b1f44da
      Current AC Power Setting Index: 0x00000000
      Current DC Power Setting Index: 0x00000384
  `;
  assert.deepEqual(parsePowercfgIndices(enRaw), { ac: 0, dc: 900 });

  const localizedRaw = `
    GUID thiết lập nguồn: 29f6c1db-86da-48c5-9fdb-f2b67b1f44da
      Chỉ số nguồn AC hiện tại: 0x00000000
      Chỉ số nguồn DC hiện tại: 0x00000708
  `;
  assert.deepEqual(parsePowercfgIndices(localizedRaw), { ac: 0, dc: 1800 });
});

test('buildRemoteMachineSettingCommand covers all MACHINE_SETTING_ACTIONS on win32, linux, and darwin', () => {
  assert.ok(MACHINE_SETTING_ACTIONS.has('disable_always_on_mode'));

  for (const act of MACHINE_SETTING_ACTIONS) {
    const arg = act === 'brightness_set' ? 80 : null;
    const winCmd = buildRemoteMachineSettingCommand('win32', act, arg);
    assert.ok(winCmd && winCmd.command, `Missing win32 command for ${act}`);
    assert.ok(winCmd.command.length < 7000, `win32 command too long for ${act}`);
    if (/(sleep|screen_off|shutdown|lid_|always_on|power_plan_balanced)/.test(act) && act !== 'screen_off') {
      const b64 = winCmd.command.split('-EncodedCommand ')[1];
      const ps = Buffer.from(b64, 'base64').toString('utf16le');
      assert.match(ps, /powercfg \/setactive SCHEME_CURRENT/i, `Missing /setactive SCHEME_CURRENT for ${act}`);
    }

    const linCmd = buildRemoteMachineSettingCommand('linux', act, arg);
    assert.ok(linCmd && linCmd.command, `Missing linux command for ${act}`);
    if (!act.startsWith('brightness_')) {
      assert.match(linCmd.command, /DBUS_SESSION_BUS_ADDRESS/, `Missing DBUS_SESSION_BUS_ADDRESS for linux ${act}`);
    }

    const macCmd = buildRemoteMachineSettingCommand('darwin', act, arg);
    assert.ok(macCmd && macCmd.command, `Missing darwin command for ${act}`);
  }

  const winSched = buildRemoteMachineSettingCommand('win32', 'enable_auto_shutdown', 15);
  const winSchedPs = Buffer.from(winSched.command.split('-EncodedCommand ')[1], 'base64').toString('utf16le');
  assert.match(winSchedPs, /shutdown\.exe \/s \/t 900/i);

  const linuxSched = buildRemoteMachineSettingCommand('linux', 'enable_auto_shutdown', 15);
  assert.match(linuxSched.command, /shutdown -h \+15/);
});

test('UI wires disable_always_on_mode, remote modal power buttons, overrideNodeId, and ctrl-target-node refresh', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.match(indexHtml, /id="btn-mset-always-off"/);
  assert.match(indexHtml, /sendMachineSetting\('disable_always_on_mode'\)/);
  assert.match(indexHtml, /id="btn-remote-always-on"/);
  assert.match(indexHtml, /id="btn-remote-lid-ignore"/);
  assert.match(indexHtml, /id="btn-remote-screen-on"/);

  assert.match(appJs, /window\.sendMachineSetting\s*=\s*async function\s*\(action,\s*value\s*=\s*null,\s*overrideNodeId\s*=\s*null\)/);
  assert.match(appJs, /btn-remote-always-on[\s\S]*sendMachineSetting\('always_on_mode',\s*null,\s*remoteState\.nodeId\)/);
  assert.match(appJs, /btn-remote-lid-ignore[\s\S]*sendMachineSetting\('lid_ignore',\s*null,\s*remoteState\.nodeId\)/);
  assert.match(appJs, /getElementById\('ctrl-target-node'\)\?\.addEventListener\('change'[\s\S]*loadMachineSetupPanel\(nextId\)/);
});

test('parseXsetDpmsOutput and parseMutterIdleTimeMs parse DPMS and idle outputs accurately', () => {
  const xsetOnZero = `
DPMS (Display Power Management Signaling):
  Standby: 0    Suspend: 0    Off: 0
  DPMS is Enabled
  Monitor is On
  `;
  assert.deepEqual(parseXsetDpmsOutput(xsetOnZero), {
    dpmsEnabled: true,
    monitorState: 'on',
    standby: 0,
    suspend: 0,
    off: 0
  });

  const xsetOff900 = `
DPMS (Display Power Management Signaling):
  Standby: 900    Suspend: 900    Off: 900
  DPMS is Disabled
  Monitor is Off
  `;
  assert.deepEqual(parseXsetDpmsOutput(xsetOff900), {
    dpmsEnabled: false,
    monitorState: 'off',
    standby: 900,
    suspend: 900,
    off: 900
  });

  const xsetStandby = `
  DPMS is Enabled
  Monitor is in Standby
  `;
  assert.equal(parseXsetDpmsOutput(xsetStandby).monitorState, 'off');

  assert.equal(parseMutterIdleTimeMs('(uint64 912345,)'), 912345);
  assert.equal(parseMutterIdleTimeMs('0'), 0);
  assert.equal(parseMutterIdleTimeMs('invalid'), null);
});

test('LinuxAutoScreenOffEnforcer X11 lifecycle forces DPMS Off after idle, respects media inhibitors, and resets on activity', async () => {
  const state = {
    idleMs: 120_000,
    dpmsEnabled: false,
    monitorState: 'On',
    screenSaverActive: false,
    inhibited: false
  };
  const calls = [];

  const execImpl = async (bin, args) => {
    const cmd = `${bin} ${args.join(' ')}`;
    calls.push(cmd);
    if (bin === 'gdbus' && args.includes('org.gnome.Mutter.IdleMonitor.GetIdletime')) {
      return { stdout: `(uint64 ${state.idleMs},)` };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.ScreenSaver.GetActive')) {
      return { stdout: `(${state.screenSaverActive},)` };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.SessionManager.IsInhibited')) {
      return { stdout: `(${state.inhibited},)` };
    }
    if (bin === 'xset' && args[0] === 'q') {
      return {
        stdout: [
          'DPMS (Display Power Management Signaling):',
          '  Standby: 0    Suspend: 0    Off: 0',
          `  DPMS is ${state.dpmsEnabled ? 'Enabled' : 'Disabled'}`,
          `  Monitor is ${state.monitorState}`
        ].join('\n')
      };
    }
    if (bin === 'xset' && args[0] === '+dpms') {
      state.dpmsEnabled = true;
      return { stdout: '' };
    }
    if (bin === 'sh' && cmd.includes('xset dpms force off')) {
      state.dpmsEnabled = true;
      state.monitorState = 'Off';
      return { stdout: '' };
    }
    return { stdout: '' };
  };

  const enforcer = new LinuxAutoScreenOffEnforcer({
    platform: 'linux',
    checkIntervalMs: 60_000,
    forceCooldownMs: 45_000,
    envProvider: () => ({ XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }),
    execImpl
  });
  enforcer.configure({ enabled: true, timeoutSeconds: 900 });

  // 1. Active user (< 900s): does NOT force off, re-arms xset +dpms if disabled
  let res = await enforcer.checkOnce();
  assert.equal(res.action, 'active');
  assert.ok(calls.includes('xset +dpms'));
  assert.equal(state.monitorState, 'On');

  // 2. Idle >= 900s with active inhibitor and ScreenSaver NOT active (watching video) -> skips DPMS off
  state.idleMs = 910_000;
  state.inhibited = true;
  state.screenSaverActive = false;
  res = await enforcer.checkOnce();
  assert.equal(res.action, 'inhibited');
  assert.equal(state.monitorState, 'On');

  // 3. Idle >= 900s with ScreenSaver active (GNOME already blanked screen black) -> forces DPMS off
  state.screenSaverActive = true;
  res = await enforcer.checkOnce();
  assert.equal(res.action, 'dpms_off_x11');
  assert.equal(state.monitorState, 'Off');
  assert.ok(calls.some((c) => c.includes('xset +dpms && xset dpms force off')));

  // 4. Cooldown prevents redundant calls, and Monitor is Off avoids re-triggering after cooldown
  res = await enforcer.checkOnce();
  assert.equal(res.action, 'cooldown');
  enforcer.lastForcedOffAt = 0;
  res = await enforcer.checkOnce();
  assert.equal(res.action, 'already_off');

  // 5. User moves mouse / presses key (idleMs drops) -> resets cooldown so next idle cycle works
  state.idleMs = 200;
  state.monitorState = 'On';
  state.inhibited = false;
  state.screenSaverActive = false;
  res = await enforcer.checkOnce();
  assert.equal(res.action, 'active');
  assert.equal(enforcer.lastForcedOffAt, 0);

  state.idleMs = 905_000;
  res = await enforcer.checkOnce();
  assert.equal(res.action, 'dpms_off_x11');
  assert.equal(state.monitorState, 'Off');

  enforcer.stop();
});

test('LinuxAutoScreenOffEnforcer Wayland lifecycle uses PowerSaveMode 3 (OFF) and wakes immediately with 0 (ON)', async () => {
  const state = {
    idleMs: 915_000,
    powerSaveMode: 0
  };
  const modeChanges = [];

  const execImpl = async (bin, args) => {
    if (bin === 'gdbus' && args.includes('org.gnome.Mutter.IdleMonitor.GetIdletime')) {
      return { stdout: `(uint64 ${state.idleMs},)` };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.ScreenSaver.GetActive')) {
      return { stdout: '(false,)' };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.SessionManager.IsInhibited')) {
      return { stdout: '(false,)' };
    }
    if (bin === 'busctl' && args.includes('get-property')) {
      return { stdout: `i ${state.powerSaveMode}` };
    }
    if (bin === 'busctl' && args.includes('Set') && args.includes('PowerSaveMode')) {
      const nextMode = Number(args[args.length - 1]);
      state.powerSaveMode = nextMode;
      modeChanges.push(nextMode);
      return { stdout: '' };
    }
    return { stdout: '' };
  };

  const enforcer = new LinuxAutoScreenOffEnforcer({
    platform: 'linux',
    checkIntervalMs: 60_000,
    waylandWakePollMs: 60_000,
    envProvider: () => ({ XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' }),
    execImpl
  });
  enforcer.configure({ enabled: true, timeoutSeconds: 900 });

  const offRes = await enforcer.checkOnce();
  assert.equal(offRes.action, 'dpms_off_wayland');
  assert.equal(state.powerSaveMode, 3);
  assert.deepEqual(modeChanges, [3]);

  // Simulate mouse move / keyboard press
  state.idleMs = 150;
  const wakeRes = await enforcer.checkOnce();
  assert.equal(wakeRes.action, 'active');
  assert.equal(state.powerSaveMode, 0);
  assert.deepEqual(modeChanges, [3, 0]);

  enforcer.stop();
});

test('PowerGuardManager configures dpmsEnforcer for autoScreenOffSeconds and disables it under alwaysOn247/disableAutoScreenOff', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pg-dpms-'));
  const statePath = path.join(tmpDir, 'power-guard.state.json');
  try {
    const dpmsCalls = [];
    const fakeDpmsEnforcer = {
      configure(opts) {
        dpmsCalls.push(opts);
        this.last = opts;
      },
      stop() {
        this.stopped = true;
      },
      getStatus() {
        return { active: Boolean(this.last?.enabled), timeoutSeconds: this.last?.timeoutSeconds || 0 };
      }
    };

    const { spawnImpl } = makeMockSpawner();
    const mgr = new PowerGuardManager({
      statePath,
      platform: 'linux',
      spawnImpl,
      dpmsEnforcer: fakeDpmsEnforcer
    });

    let st = mgr.applyPolicyPatch({ disableAutoScreenOff: false, alwaysOn247: false, autoScreenOffSeconds: 900 });
    assert.deepEqual(dpmsCalls.at(-1), { enabled: true, timeoutSeconds: 900 });
    assert.equal(st.dpmsEnforcer.active, true);
    assert.equal(st.dpmsEnforcer.timeoutSeconds, 900);

    st = mgr.applyPolicyPatch({ disableAutoScreenOff: true, autoScreenOffSeconds: 0 });
    assert.deepEqual(dpmsCalls.at(-1), { enabled: false, timeoutSeconds: 0 });
    assert.equal(st.dpmsEnforcer.active, false);

    st = mgr.applyPolicyPatch({ disableAutoScreenOff: false, autoScreenOffSeconds: 900, alwaysOn247: true });
    assert.deepEqual(dpmsCalls.at(-1), { enabled: false, timeoutSeconds: 0 });
    assert.equal(st.dpmsEnforcer.active, false);

    mgr.stop();
    assert.equal(fakeDpmsEnforcer.stopped, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildRemoteMachineSettingCommand linux display commands set real DPMS timeouts and PowerSaveMode 3/0', () => {
  const autoOff = buildRemoteMachineSettingCommand('linux', 'enable_auto_screen_off');
  assert.match(autoOff.command, /idle-delay 900/);
  assert.match(autoOff.command, /xset s off && xset \+dpms && xset dpms 900 900 900/);

  const screenOff = buildRemoteMachineSettingCommand('linux', 'screen_off');
  assert.match(screenOff.command, /xset \+dpms && xset dpms force off/);
  assert.match(screenOff.command, /PowerSaveMode i 3/);
  assert.doesNotMatch(screenOff.command, /PowerSaveMode i 1\b/);

  const screenOn = buildRemoteMachineSettingCommand('linux', 'screen_on');
  assert.match(screenOn.command, /xset dpms force on/);
  assert.match(screenOn.command, /PowerSaveMode i 0/);
  assert.match(screenOff.command, /WAYLAND_DISPLAY=/);
  assert.match(screenOff.command, /sleep 0\.4/);
  assert.match(screenOn.command, /brightnessctl --restore/);
});

test('isWaylandSession and resolveLinuxGuiEnv detect Wayland even when DISPLAY=:0 coexists with unset XDG_SESSION_TYPE', () => {
  assert.equal(isWaylandSession({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }), true);
  assert.equal(isWaylandSession({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' }), true);
  assert.equal(isWaylandSession({ XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }), false);
  assert.equal(isWaylandSession({ DISPLAY: ':0' }), false);

  const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rt-'));
  try {
    fs.writeFileSync(path.join(tmpRuntime, 'wayland-0'), '');
    fs.writeFileSync(path.join(tmpRuntime, 'bus'), '');
    const env = resolveLinuxGuiEnv({
      XDG_RUNTIME_DIR: tmpRuntime,
      DISPLAY: ':0',
      XDG_SESSION_TYPE: ''
    });
    assert.equal(env.WAYLAND_DISPLAY, 'wayland-0');
    assert.equal(env.XDG_SESSION_TYPE, 'wayland');
  } finally {
    fs.rmSync(tmpRuntime, { recursive: true, force: true });
  }
});

test('readLinuxDisplayHardwareState reads DRM connectors and active internal backlight accurately', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-drm-'));
  const drmRoot = path.join(tmpDir, 'drm');
  const backlightRoot = path.join(tmpDir, 'backlight');
  try {
    // External HDMI connected/enabled/On + internal eDP-1 disabled (lid closed) + backlight bl_power=0
    const hdmi = path.join(drmRoot, 'card2-HDMI-A-1');
    const edp = path.join(drmRoot, 'card1-eDP-1');
    const bl = path.join(backlightRoot, 'intel_backlight');
    fs.mkdirSync(hdmi, { recursive: true });
    fs.mkdirSync(edp, { recursive: true });
    fs.mkdirSync(bl, { recursive: true });

    fs.writeFileSync(path.join(hdmi, 'status'), 'connected\n');
    fs.writeFileSync(path.join(hdmi, 'enabled'), 'enabled\n');
    fs.writeFileSync(path.join(hdmi, 'dpms'), 'On\n');
    fs.writeFileSync(path.join(edp, 'status'), 'connected\n');
    fs.writeFileSync(path.join(edp, 'enabled'), 'disabled\n');
    fs.writeFileSync(path.join(edp, 'dpms'), 'Off\n');
    fs.writeFileSync(path.join(bl, 'bl_power'), '0\n');
    fs.writeFileSync(path.join(bl, 'actual_brightness'), '400\n');

    let st = readLinuxDisplayHardwareState({ drmRoot, backlightRoot });
    assert.equal(st.known, true);
    assert.equal(st.hardwareOn, true);
    assert.deepEqual(st.connectorsOn, ['card2-HDMI-A-1']);
    assert.deepEqual(st.backlightsOn, []); // eDP-1 is disabled

    // External HDMI Off -> hardware fully off
    fs.writeFileSync(path.join(hdmi, 'dpms'), 'Off\n');
    st = readLinuxDisplayHardwareState({ drmRoot, backlightRoot });
    assert.equal(st.known, true);
    assert.equal(st.hardwareOn, false);

    // Enable internal eDP-1 with bl_power=0 & actual_brightness=400 -> backlight detected as ON
    fs.writeFileSync(path.join(edp, 'enabled'), 'enabled\n');
    st = readLinuxDisplayHardwareState({ drmRoot, backlightRoot });
    assert.equal(st.known, true);
    assert.equal(st.hardwareOn, true);
    assert.deepEqual(st.backlightsOn, ['intel_backlight']);

    // Turn backlight bl_power=4 (off) -> hardware off
    fs.writeFileSync(path.join(bl, 'bl_power'), '4\n');
    st = readLinuxDisplayHardwareState({ drmRoot, backlightRoot });
    assert.equal(st.hardwareOn, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LinuxAutoScreenOffEnforcer bounces Wayland PowerSaveMode 0->3 when DRM stays On and dims/restores stuck internal backlight', async () => {
  const state = {
    idleMs: 920_000,
    powerSaveMode: 3,
    screenSaverActive: false,
    hw: { known: true, hardwareOn: true, connectorsOn: ['card1-eDP-1'], backlightsOn: ['intel_backlight'] }
  };
  const calls = [];
  const modeChanges = [];

  const execImpl = async (bin, args) => {
    calls.push(`${bin} ${args.join(' ')}`);
    if (bin === 'gdbus' && args.includes('org.gnome.Mutter.IdleMonitor.GetIdletime')) {
      return { stdout: `(uint64 ${state.idleMs},)` };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.ScreenSaver.GetActive')) {
      return { stdout: `(${state.screenSaverActive},)` };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.SessionManager.IsInhibited')) {
      return { stdout: '(false,)' };
    }
    if (bin === 'busctl' && args.includes('get-property')) {
      return { stdout: `i ${state.powerSaveMode}` };
    }
    if (bin === 'busctl' && args.includes('Set') && args.includes('PowerSaveMode')) {
      const m = Number(args[args.length - 1]);
      state.powerSaveMode = m;
      modeChanges.push(m);
      return { stdout: '' };
    }
    return { stdout: '' };
  };

  const enforcer = new LinuxAutoScreenOffEnforcer({
    platform: 'linux',
    checkIntervalMs: 60_000,
    waylandWakePollMs: 60_000,
    bounceDelayMs: 0,
    envProvider: () => ({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }), // unset XDG_SESSION_TYPE
    execImpl,
    hardwareStateProvider: () => state.hw
  });
  enforcer.configure({ enabled: true, timeoutSeconds: 900 });

  const bounceRes = await enforcer.checkOnce();
  assert.equal(bounceRes.action, 'dpms_bounce_wayland');
  assert.deepEqual(modeChanges, [0, 3]);
  assert.ok(calls.includes('brightnessctl --save'));
  assert.ok(calls.includes('brightnessctl set 0'));
  assert.equal(enforcer.dimmedBacklightByEnforcer, true);

  // User wakes screen -> restores PowerSaveMode 0 and brightnessctl --restore
  state.idleMs = 100;
  const wakeRes = await enforcer.checkOnce();
  assert.equal(wakeRes.action, 'active');
  assert.equal(modeChanges.at(-1), 0);
  assert.ok(calls.includes('brightnessctl --restore'));
  assert.equal(enforcer.dimmedBacklightByEnforcer, false);

  enforcer.stop();
});

test('LinuxAutoScreenOffEnforcer enforces hardware off when ScreenSaver is active after grace period, falls back to gdbus, and supports forceScreenOffNow', async () => {
  const state = {
    idleMs: 25_000, // well below 900s timeout
    screenSaverActive: true,
    powerSaveMode: 0
  };
  const gdbusSets = [];

  const execImpl = async (bin, args) => {
    if (bin === 'busctl') {
      throw new Error('busctl not found');
    }
    if (bin === 'gdbus' && args.includes('org.gnome.Mutter.IdleMonitor.GetIdletime')) {
      return { stdout: `(uint64 ${state.idleMs},)` };
    }
    if (bin === 'gdbus' && args.includes('org.gnome.ScreenSaver.GetActive')) {
      return { stdout: `(${state.screenSaverActive},)` };
    }
    if (bin === 'gdbus' && args.includes('org.freedesktop.DBus.Properties.Get')) {
      return { stdout: `(<int32 ${state.powerSaveMode}>,)` };
    }
    if (bin === 'gdbus' && args.includes('org.freedesktop.DBus.Properties.Set')) {
      const m = /int32\s+(\d+)/.exec(args[args.length - 1]);
      if (m) {
        state.powerSaveMode = Number(m[1]);
        gdbusSets.push(state.powerSaveMode);
      }
      return { stdout: '()' };
    }
    return { stdout: '' };
  };

  const enforcer = new LinuxAutoScreenOffEnforcer({
    platform: 'linux',
    checkIntervalMs: 60_000,
    waylandWakePollMs: 60_000,
    screenSaverGraceMs: 15_000,
    envProvider: () => ({ XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }),
    execImpl
  });
  enforcer.configure({ enabled: true, timeoutSeconds: 900 });

  // ScreenSaver blank curtain active & idle >= 15s -> forces hardware DPMS off via gdbus fallback
  const res = await enforcer.checkOnce();
  assert.equal(res.action, 'dpms_off_wayland');
  assert.deepEqual(gdbusSets, [3]);

  // forceScreenOffNow sets PowerSaveMode=3 and arms wake poll
  state.powerSaveMode = 0;
  const manual = await enforcer.forceScreenOffNow();
  assert.equal(manual.ok, true);
  assert.equal(manual.action, 'dpms_off_wayland');
  assert.equal(state.powerSaveMode, 3);
  assert.ok(enforcer._wakeTimer !== null);

  enforcer.stop();
});

test('PowerGuardManager preserves syncOsIdleTimeout across unrelated applyPolicyPatch calls', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pg-sync-'));
  const statePath = path.join(tmpDir, 'power-guard.state.json');
  try {
    const fakeDpmsEnforcer = {
      configure(opts) {
        this.last = opts;
      },
      stop() {},
      getStatus() {
        return { active: Boolean(this.last?.enabled), timeoutSeconds: this.last?.timeoutSeconds || 0 };
      }
    };
    const { spawnImpl } = makeMockSpawner();
    const mgr = new PowerGuardManager({
      statePath,
      platform: 'linux',
      spawnImpl,
      dpmsEnforcer: fakeDpmsEnforcer
    });

    mgr.syncOsIdleTimeout(300);
    assert.deepEqual(fakeDpmsEnforcer.last, { enabled: true, timeoutSeconds: 300 });

    // Unrelated policy patch while autoScreenOffSeconds is still null must NOT disable dpmsEnforcer
    const st = mgr.applyPolicyPatch({ disableAutoSleep: true, lidIgnore: true });
    assert.deepEqual(fakeDpmsEnforcer.last, { enabled: true, timeoutSeconds: 300 });
    assert.equal(st.dpmsEnforcer.active, true);
    assert.equal(st.dpmsEnforcer.timeoutSeconds, 300);

    // Explicit disableAutoScreenOff must disable dpmsEnforcer
    mgr.applyPolicyPatch({ disableAutoScreenOff: true });
    assert.deepEqual(fakeDpmsEnforcer.last, { enabled: false, timeoutSeconds: 0 });

    mgr.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PowerManager sets Mutter PowerSaveMode=3 on Wayland, xset s off on X11, and SendMessageTimeout on Windows', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pm-'));
  try {
    // Wayland
    const wlCalls = [];
    const pmWl = new PowerManager({
      statePath: path.join(tmpDir, 'wl.json'),
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', WAYLAND_DISPLAY: 'wayland-0' },
      spawnImpl: makeMockSpawner().spawnImpl,
      execImpl: async (bin, args) => { wlCalls.push(`${bin} ${args.join(' ')}`); return { stdout: '' }; },
      whichImpl: (b) => ['systemd-inhibit', 'gsettings', 'gdbus', 'busctl'].includes(b),
      autoRegisterExitHooks: false
    });
    const wlRes = await pmWl.turnScreenOffNow();
    assert.equal(wlRes.ok, true);
    assert.equal(wlRes.method, 'mutter-powersave-off');
    assert.ok(wlCalls.some((c) => c.includes('org.gnome.ScreenSaver.SetActive')));
    assert.ok(wlCalls.some((c) => c.includes('PowerSaveMode i 3')));
    pmWl.stop();

    // X11
    const x11Calls = [];
    const pmX11 = new PowerManager({
      statePath: path.join(tmpDir, 'x11.json'),
      platform: 'linux',
      env: { XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'XFCE', DISPLAY: ':0' },
      spawnImpl: makeMockSpawner().spawnImpl,
      execImpl: async (bin, args) => { x11Calls.push(`${bin} ${args.join(' ')}`); return { stdout: '' }; },
      whichImpl: (b) => ['systemd-inhibit', 'xset'].includes(b),
      autoRegisterExitHooks: false
    });
    await pmX11.applyScreenOffTimeout(240);
    assert.ok(x11Calls.includes('xset s off'));
    assert.ok(x11Calls.includes('xset +dpms'));
    assert.ok(x11Calls.includes('xset dpms 240 240 240'));
    pmX11.stop();

    // Windows
    const winCalls = [];
    const pmWin = new PowerManager({
      statePath: path.join(tmpDir, 'win.json'),
      platform: 'win32',
      env: {},
      spawnImpl: makeMockSpawner().spawnImpl,
      execImpl: async (bin, args) => { winCalls.push({ bin, args }); return { stdout: '' }; },
      autoRegisterExitHooks: false
    });
    const winOff = await pmWin.turnScreenOffNow();
    assert.equal(winOff.ok, true);
    assert.equal(winOff.method, 'win32-SendMessageTimeout-SC_MONITORPOWER');
    const b64 = winCalls[0].args[winCalls[0].args.indexOf('-EncodedCommand') + 1];
    const decoded = Buffer.from(b64, 'base64').toString('utf16le');
    assert.match(decoded, /SendMessageTimeout/);
    assert.match(decoded, /0xF170/);
    pmWin.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LinuxAutoScreenOffEnforcer stops re-forcing DPMS on X11 when xset says Monitor is Off despite stale DRM hardwareOn=true', async () => {
  const state = {
    idleMs: 920_000,
    monitorState: 'On',
    screenSaverActive: true
  };
  let forceOffCalls = 0;
  let powerSaveCalls = 0;

  const execImpl = async (bin, args) => {
    const joined = args.join(' ');
    if (bin === 'gdbus' && joined.includes('GetIdletime')) {
      return { stdout: `(uint64 ${state.idleMs},)` };
    }
    if (bin === 'gdbus' && joined.includes('ScreenSaver.GetActive')) {
      return { stdout: `(${state.screenSaverActive},)` };
    }
    if (bin === 'gdbus' && joined.includes('IsInhibited')) {
      return { stdout: '(false,)' };
    }
    if (bin === 'xset' && joined === 'q') {
      return { stdout: `DPMS is Enabled\n  Monitor is ${state.monitorState}` };
    }
    if (bin === 'sh' && joined.includes('xset dpms force off')) {
      forceOffCalls += 1;
      state.monitorState = 'Off';
      return { stdout: '' };
    }
    if (joined.includes('PowerSaveMode')) {
      powerSaveCalls += 1;
      return { stdout: '' };
    }
    return { stdout: '' };
  };

  const enforcer = new LinuxAutoScreenOffEnforcer({
    platform: 'linux',
    checkIntervalMs: 60_000,
    forceCooldownMs: 0,
    envProvider: () => ({ XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', DISPLAY: ':0' }),
    execImpl,
    hardwareStateProvider: () => ({ known: true, hardwareOn: true, connectorsOn: ['card1-HDMI-A-2'], backlightsOn: [] })
  });
  enforcer.configure({ enabled: true, timeoutSeconds: 900 });

  // First tick forces off once
  const r1 = await enforcer.checkOnce();
  assert.equal(r1.action, 'dpms_off_x11');
  assert.equal(forceOffCalls, 1);
  assert.equal(powerSaveCalls, 1);

  // Subsequent ticks must NOT keep re-firing xset/PowerSaveMode even with cooldown=0
  enforcer.lastForcedOffAt = 0;
  const r2 = await enforcer.checkOnce();
  assert.equal(r2.action, 'already_off');
  assert.equal(forceOffCalls, 1);
  assert.equal(powerSaveCalls, 1);

  // User wakes up -> counter resets for next idle cycle
  state.idleMs = 100;
  state.monitorState = 'On';
  state.screenSaverActive = false;
  const rw = await enforcer.checkOnce();
  assert.equal(rw.action, 'active');

  state.idleMs = 920_000;
  state.screenSaverActive = true;
  const r3 = await enforcer.checkOnce();
  assert.equal(r3.action, 'dpms_off_x11');
  assert.equal(forceOffCalls, 2);

  enforcer.stop();
});

test('LinuxAutoScreenOffEnforcer cuts stubborn hybrid-GPU HDMI output via xrandr when DRM stays dpms=On and restores exact layout on wake', async () => {
  const sampleXrandr = [
    'Screen 0: minimum 320 x 200, current 4480 x 1440, maximum 16384 x 16384',
    'DP-1 disconnected (normal left inverted right x axis y axis)',
    'HDMI-2 connected 1920x1080+0+212 (normal left inverted right x axis y axis) 597mm x 336mm',
    '   1920x1080     60.00 + 144.00*  120.00',
    'DP-2-0 connected primary 2560x1440+1920+0 (normal left inverted right x axis y axis) 600mm x 340mm',
    '   2560x1440     60.00 + 180.00*'
  ].join('\n');

  const parsed = parseXrandrActiveOutputs(sampleXrandr);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { name: 'HDMI-2', primary: false, mode: '1920x1080', pos: '0x212', rotate: 'normal', rate: '144.00' });
  const matched = matchDrmConnectorsToXrandr(['card1-HDMI-A-2'], parsed);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].name, 'HDMI-2');
  assert.deepEqual(buildXrandrRestoreArgs(matched), ['--output', 'HDMI-2', '--mode', '1920x1080', '--rate', '144.00', '--pos', '0x212', '--rotate', 'normal']);

  const state = { idleMs: 920_000, monitorState: 'Off', screenSaverActive: true, hdmiOn: true };
  const xrandrCalls = [];

  const execImpl = async (bin, args) => {
    const joined = args.join(' ');
    if (bin === 'gdbus' && joined.includes('GetIdletime')) return { stdout: `(uint64 ${state.idleMs},)` };
    if (bin === 'gdbus' && joined.includes('ScreenSaver.GetActive')) return { stdout: `(${state.screenSaverActive},)` };
    if (bin === 'gdbus' && joined.includes('IsInhibited')) return { stdout: '(false,)' };
    if (bin === 'xset' && joined === 'q') return { stdout: `DPMS is Enabled\n  Monitor is ${state.monitorState}` };
    if (bin === 'xrandr' && joined === '--query') return { stdout: sampleXrandr };
    if (bin === 'xrandr') {
      xrandrCalls.push(args);
      if (args.includes('--off')) state.hdmiOn = false;
      if (args.includes('--mode')) state.hdmiOn = true;
      return { stdout: '' };
    }
    return { stdout: '' };
  };

  const enforcer = new LinuxAutoScreenOffEnforcer({
    platform: 'linux',
    checkIntervalMs: 60_000,
    waylandWakePollMs: 60_000,
    forceCooldownMs: 0,
    envProvider: () => ({ XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', DISPLAY: ':0' }),
    execImpl,
    hardwareStateProvider: () => ({
      known: true,
      hardwareOn: state.hdmiOn,
      connectorsOn: state.hdmiOn ? ['card1-HDMI-A-2'] : [],
      backlightsOn: []
    })
  });
  enforcer.configure({ enabled: true, timeoutSeconds: 900 });

  const r1 = await enforcer.checkOnce();
  assert.equal(r1.action, 'dpms_off_x11_xrandr');
  assert.equal(state.hdmiOn, false);
  assert.deepEqual(xrandrCalls[0], ['--output', 'HDMI-2', '--off']);

  enforcer.lastForcedOffAt = 0;
  const r2 = await enforcer.checkOnce();
  assert.equal(r2.action, 'already_off');
  assert.equal(xrandrCalls.length, 1);

  state.idleMs = 100;
  state.screenSaverActive = false;
  const rw = await enforcer.checkOnce();
  assert.equal(rw.action, 'active');
  assert.equal(state.hdmiOn, true);
  assert.deepEqual(xrandrCalls[1], ['--output', 'HDMI-2', '--mode', '1920x1080', '--rate', '144.00', '--pos', '0x212', '--rotate', 'normal']);

  enforcer.stop();
});
