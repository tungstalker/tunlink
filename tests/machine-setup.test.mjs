import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizePlatform,
  getPlatformDisplayLabel,
  getEssentialSoftwareCatalog,
  buildGdmAutologinConfig,
  detectMachineSoftwareStatus,
  getAutoLoginStatus,
  getSwarmReadinessReport
} from '../src/machine-setup.mjs';
import {
  MACHINE_SETTING_ACTIONS,
  getMachineSettingsStatus,
  executeMachineSettingAction,
  buildRemoteMachineSettingCommand
} from '../src/control.mjs';
import { AutoUpdater } from '../src/updater.mjs';
import { isAllowedGatewayApiPath, isAllowedPortalSlotApiPath } from '../src/slots.mjs';
import { isVirtualLanInterface } from '../src/system.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('normalizePlatform & getPlatformDisplayLabel map all OS variants', () => {
  assert.equal(normalizePlatform('win32'), 'win32');
  assert.equal(normalizePlatform('Windows'), 'win32');
  assert.equal(normalizePlatform('linux'), 'linux');
  assert.equal(normalizePlatform('ubuntu'), 'linux');
  assert.equal(normalizePlatform('darwin'), 'darwin');
  assert.equal(normalizePlatform('macos'), 'darwin');
  assert.equal(normalizePlatform('android'), 'android');

  assert.equal(getPlatformDisplayLabel('win32'), 'Windows');
  assert.equal(getPlatformDisplayLabel('linux'), 'Ubuntu / Linux');
  assert.equal(getPlatformDisplayLabel('darwin'), 'macOS');
  assert.equal(getPlatformDisplayLabel('android'), 'Android');
});

test('getEssentialSoftwareCatalog returns distinct OS-tailored software sets', () => {
  const win = getEssentialSoftwareCatalog('win32');
  const lin = getEssentialSoftwareCatalog('linux');
  const mac = getEssentialSoftwareCatalog('darwin');
  const andr = getEssentialSoftwareCatalog('android');

  assert.ok(win.some((i) => i.id === 'python-pillow'), 'Windows catalog includes Python + Pillow');
  assert.ok(win.some((i) => i.id === 'rustdesk'), 'Windows catalog includes RustDesk');
  assert.ok(win.some((i) => i.id === 'crossdesk'), 'Windows catalog includes CrossDesk');
  assert.ok(win.some((i) => i.id === 'cli-claude'), 'Windows catalog includes Claude Code CLI');
  assert.ok(win.some((i) => i.id === 'cli-opencode'), 'Windows catalog includes OpenCode CLI');
  assert.ok(win.some((i) => i.id === 'cli-openclaw'), 'Windows catalog includes OpenClaw Agent');
  assert.ok(win.some((i) => i.id === 'cli-hermes'), 'Windows catalog includes Hermes Agent');
  assert.ok(win.some((i) => i.id === 'tailscale'), 'Windows catalog includes Tailscale');
  assert.ok(win.some((i) => i.id === 'tunlink-autostart'), 'Windows catalog includes TunLink Auto-Start');

  assert.ok(lin.some((i) => i.id === 'remote-tools'), 'Linux catalog includes scrot/xdotool/xclip remote-tools');
  assert.ok(!lin.some((i) => i.id === 'python-pillow'), 'Linux catalog does not show Windows python-pillow item');
  assert.ok(lin.some((i) => i.id === 'rustdesk'), 'Linux catalog includes RustDesk .deb');
  assert.ok(lin.some((i) => i.id === 'crossdesk'), 'Linux catalog includes CrossDesk .deb');

  assert.ok(mac.some((i) => i.id === 'tunlink-autostart'), 'macOS catalog includes LaunchAgent auto-start');
  assert.ok(mac.some((i) => i.id === 'crossdesk'), 'macOS catalog includes CrossDesk .pkg');
  assert.ok(mac.every((i) => !i.id.startsWith('android-')));

  assert.ok(andr.some((i) => i.id === 'android-tailscale'));
  assert.ok(andr.some((i) => i.id === 'android-rustdesk'));
  assert.ok(andr.some((i) => i.id === 'android-crossdesk'));
});

test('buildGdmAutologinConfig cleanly enables and disables GDM3 automatic login', () => {
  const sample = `[daemon]\n#AutomaticLoginEnable=true\n#AutomaticLogin=user1\nWaylandEnable=false\n\n[security]\n`;
  const enabled = buildGdmAutologinConfig(sample, { enabled: true, username: 'ubuntu' });
  assert.match(enabled, /^AutomaticLoginEnable=true$/m);
  assert.match(enabled, /^AutomaticLogin=ubuntu$/m);
  assert.match(enabled, /^WaylandEnable=false$/m);
  assert.match(enabled, /^\[security\]$/m);

  const disabled = buildGdmAutologinConfig(enabled, { enabled: false, username: '' });
  assert.match(disabled, /^AutomaticLoginEnable=false$/m);
  assert.doesNotMatch(disabled, /^AutomaticLogin=ubuntu$/m);

  const fromEmpty = buildGdmAutologinConfig('', { enabled: true, username: 'alice' });
  assert.match(fromEmpty, /^\[daemon\]$/m);
  assert.match(fromEmpty, /^AutomaticLoginEnable=true$/m);
  assert.match(fromEmpty, /^AutomaticLogin=alice$/m);
});

test('slots gateway & portal whitelists allow /api/machine/* and /api/mesh/machine/*', () => {
  assert.equal(isAllowedGatewayApiPath('/api/machine/software'), true);
  assert.equal(isAllowedGatewayApiPath('/api/machine/software/install'), true);
  assert.equal(isAllowedGatewayApiPath('/api/machine/autologin'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/machine/software'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/machine/software/install'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/machine/autologin'), true);
});

test('detectMachineSoftwareStatus & getAutoLoginStatus execute safely on current host', async () => {
  const sw = await detectMachineSoftwareStatus();
  assert.equal(sw.ok, true);
  assert.ok(Array.isArray(sw.items) && sw.items.length >= 2);
  assert.equal(sw.platform, normalizePlatform(process.platform));

  const al = await getAutoLoginStatus();
  assert.equal(al.ok, true);
  assert.equal(typeof al.enabled, 'boolean');
  assert.equal(al.password, undefined, 'AutoLogin status must NEVER expose a password field');
});

test('Install-TunLink.bat supports standalone fresh-PC bootstrap and Uninstall-TunLink.bat exists', () => {
  const installPath = path.join(ROOT_DIR, 'Install-TunLink.bat');
  const uninstallPath = path.join(ROOT_DIR, 'Uninstall-TunLink.bat');
  assert.equal(fs.existsSync(installPath), true);
  assert.equal(fs.existsSync(uninstallPath), true);

  const installBat = fs.readFileSync(installPath, 'utf8');
  assert.match(installBat, /%BASE_DIR%\\TunLink/);
  assert.doesNotMatch(installBat, /C:\\TunLink/);
  assert.match(installBat, /https:\/\/github\.com\/tungstalker\/tunlink\.git/);
  assert.match(installBat, /archive\/refs\/heads\/main\.zip/);
});

test('isVirtualLanInterface filters out Windows Hotspot 192.168.137.x & Wi-Fi Direct adapters', () => {
  assert.equal(isVirtualLanInterface('Local Area Connection* 10', '192.168.137.1'), true);
  assert.equal(isVirtualLanInterface('Microsoft Wi-Fi Direct Virtual Adapter', '192.168.137.42'), true);
  assert.equal(isVirtualLanInterface('vEthernet (WSL)', '172.22.32.1'), true);
  assert.equal(isVirtualLanInterface('Tailscale', '100.111.176.66'), true);
  assert.equal(isVirtualLanInterface('Wi-Fi', '192.168.34.161'), false);
  assert.equal(isVirtualLanInterface('Ethernet', '192.168.1.50'), false);
});

test('getSwarmReadinessReport uses valid catalog install IDs and never stale python3/pillow/x11_remote', async () => {
  const report = await getSwarmReadinessReport();
  assert.equal(report.ok, true);
  assert.ok(Array.isArray(report.items));
  const validIds = new Set(getEssentialSoftwareCatalog(process.platform).map((i) => i.id));
  for (const item of report.items) {
    if (item.recommendedInstallId) {
      assert.ok(validIds.has(item.recommendedInstallId), `Invalid recommendedInstallId: ${item.recommendedInstallId}`);
    }
  }
});

test('machine display/power/lid settings status, slot whitelists, and action validation work', async () => {
  assert.equal(isAllowedGatewayApiPath('/api/machine/settings'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mesh/machine/settings'), true);

  for (const act of [
    'screen_off',
    'screen_on',
    'brightness_up',
    'brightness_down',
    'brightness_max',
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
    'always_on_mode'
  ]) {
    assert.ok(MACHINE_SETTING_ACTIONS.has(act), `Missing action ${act}`);
  }

  const status = await getMachineSettingsStatus();
  assert.equal(status.ok, true);
  assert.ok(status.autoSleep && typeof status.autoSleep.disabled === 'boolean');
  assert.ok(status.autoShutdown && typeof status.autoShutdown.disabled === 'boolean');
  assert.ok(status.lidAction && typeof status.lidAction.ignoreOnLidClose === 'boolean');

  await assert.rejects(() => executeMachineSettingAction('invalid_unknown_setting'), /không hỗ trợ/i);
});

test('app.js defines installSingleMachineSoftware and sendMachineSetting handlers', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /window\.installSingleMachineSoftware\s*=/);
  assert.match(appJs, /window\.sendMachineSetting\s*=/);
  assert.match(appJs, /function\s+setMsetPairActive\s*\(/);
  assert.match(appJs, /function\s+applyOptimisticMachineSettingUi\s*\(/);
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
  assert.match(styleCss, /\.mset-opt-btn\.is-active\s*\{/);
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(indexHtml, /id="machine-settings-box"/);
  assert.match(indexHtml, /sendMachineSetting\('screen_off'\)/);
  assert.match(indexHtml, /sendMachineSetting\('brightness_up'\)/);
  assert.match(indexHtml, /sendMachineSetting\('disable_auto_sleep'\)/);
  assert.match(indexHtml, /sendMachineSetting\('disable_auto_shutdown'\)/);
  assert.match(indexHtml, /sendMachineSetting\('lid_ignore'\)/);
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverMjs, /\/api\/mesh\/machine\/settings/);
  assert.match(serverMjs, /\/api\/machine\/settings/);
});

test('buildRemoteMachineSettingCommand builds valid fallback commands for older peers', () => {
  const winOn = buildRemoteMachineSettingCommand('win32', 'screen_on');
  assert.ok(winOn && winOn.command.includes('EncodedCommand'));
  const linOn = buildRemoteMachineSettingCommand('linux', 'screen_on');
  assert.ok(linOn && linOn.command.includes('xset dpms force on'));
  const winAlways = buildRemoteMachineSettingCommand('win32', 'always_on_mode');
  assert.ok(winAlways && winAlways.command.includes('EncodedCommand'));
  for (const act of MACHINE_SETTING_ACTIONS) {
    const cmdObj = buildRemoteMachineSettingCommand('win32', act, 80);
    assert.ok(cmdObj && cmdObj.command, `Missing win32 command for ${act}`);
    assert.ok(cmdObj.command.length < 7000, `Command too long for cmd.exe (${cmdObj.command.length} chars) on ${act}`);
  }
  assert.equal(buildRemoteMachineSettingCommand('win32', 'unknown'), null);
});

test('AutoUpdater skips auto-overwrite on Publisher source machine with TunLink-GitHub mirror', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pub-guard-'));
  try {
    const repoDir = path.join(tmpRoot, 'TunLink');
    const pubDir = path.join(tmpRoot, 'TunLink-GitHub');
    fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(pubDir, '.git'), { recursive: true });

    const updater = new AutoUpdater({
      getConfig: () => ({ autoPush: true, autoUpdate: true }),
      isBusy: () => false,
      repoDir
    });
    assert.equal(updater._isPublisherSourceMachine(), true);
    assert.equal(await updater._isPullOnlyRuntime('git'), false);
    const applyRes = await updater.applyUpdateNow({ forceApply: false });
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.skippedPublisher, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
