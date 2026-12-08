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
