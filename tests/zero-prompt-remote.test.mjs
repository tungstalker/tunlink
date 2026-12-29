import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  encryptRemoteCredentials,
  decryptRemoteCredentials,
  RemoteCredentialVault
} from '../src/remote-vault.mjs';
import {
  CROSSDESK_FALLBACK_DIRECT_PORT,
  buildLinuxRdpLaunchArgs,
  inspectCrossDeskCredentialsLocal,
  ensureUbuntuGnomeRdp,
  provisionRemoteCredentials
} from '../src/remote-credentials.mjs';
import { launchRdpWithCredentials } from '../src/integrations.mjs';
import { WaylandRdpBridge } from '../src/wayland-rdp-bridge.mjs';
import {
  buildGlassLinuxSystemdUnit,
  buildGlassInstallPlan,
  buildGlassUrl,
  detectGlass
} from '../src/glass-sidecar.mjs';
import { PowerGuardManager } from '../src/power-guard.mjs';
import {
  MACOS_TCC_LINKS,
  getMacOsTccStatus,
  openMacOsTccSettings
} from '../src/control.mjs';
import {
  SUDOERS_DROPIN_PATH,
  buildLinuxSudoersBootstrapCommand,
  detectAdminPrivileged,
  redactAuditText,
  appendAdminAuditLog,
  readAdminAuditLog
} from '../src/admin-privilege.mjs';
import { applyLocalRustDeskPassword } from '../src/integrations.mjs';
import { ensureUbuntuRemotePrerequisites } from '../src/machine-setup.mjs';
import {
  grantPeerControl,
  setPeerFullAdmin,
  isPeerFullAdminAllowed,
  revokePeerControl
} from '../src/control-acl.mjs';
import { EventEmitter } from 'node:events';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('encryptRemoteCredentials / decryptRemoteCredentials AES-256-GCM round-trip and tamper rejection', () => {
  const secret = crypto.randomBytes(32).toString('hex');
  const wrongSecret = crypto.randomBytes(32).toString('hex');
  const sample = {
    rdp: { host: '100.64.0.10', port: 3389, username: 'alice', password: 'RdpPassword#123' },
    rustdesk: { installed: true, id: '123456789', password: 'RdPassword!456', directHost: '100.64.0.10' },
    crossdesk: { installed: true, id: '987654321', password: 'Ab12Cd', direct_endpoint: '100.64.0.10:52088', directPort: 52888 }
  };

  const enc = encryptRemoteCredentials(sample, secret);
  assert.match(enc, /^enc:v1:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/);
  assert.ok(!enc.includes('RdpPassword#123'));
  assert.ok(!enc.includes('RdPassword!456'));
  assert.ok(!enc.includes('Ab12Cd'));

  const dec = decryptRemoteCredentials(enc, secret);
  assert.equal(dec.rdp.username, 'alice');
  assert.equal(dec.rdp.password, 'RdpPassword#123');
  assert.equal(dec.rustdesk.id, '123456789');
  assert.equal(dec.rustdesk.password, 'RdPassword!456');
  assert.equal(dec.crossdesk.id, '987654321');
  assert.equal(dec.crossdesk.direct_endpoint, '100.64.0.10:52088');

  assert.equal(decryptRemoteCredentials(enc, wrongSecret), null);
  const tampered = enc.slice(0, -2) + (enc.endsWith('aa') ? 'bb' : 'aa');
  assert.equal(decryptRemoteCredentials(tampered, secret), null);
});

test('RemoteCredentialVault persists encrypted payloads in SQLite WAL across restarts without plaintext on disk', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-vault-sqlite-'));
  const secret = crypto.randomBytes(32).toString('hex');
  const dbPath = path.join(tmpDir, 'remote-credentials-vault.sqlite');
  const vault1 = new RemoteCredentialVault({ dataDir: tmpDir, swarmSecret: secret, dbPath });
  try {
    const up = await vault1.upsertCredentials({
      nodeId: 'node-alpha',
      nodeName: 'Alpha-PC',
      platform: 'linux',
      sessionType: 'wayland',
      credentials: {
        rdp: { host: '100.64.1.2', port: 3389, username: 'dev', password: 'UniquePlainRdpSecret999!' },
        rustdesk: { installed: true, id: '444555666', password: 'UniqueRustDeskSecret888!' },
        crossdesk: { installed: true, id: '', password: 'CdSecret77', direct_endpoint: '100.64.1.2:52088' }
      }
    });
    assert.equal(up.ok, true);
    assert.equal(up.backend, 'sqlite');
    vault1.close();

    // Verify plaintext secrets never appear in SQLite database file bytes
    const rawDb = fs.readFileSync(dbPath);
    assert.ok(!rawDb.includes(Buffer.from('UniquePlainRdpSecret999!')));
    assert.ok(!rawDb.includes(Buffer.from('UniqueRustDeskSecret888!')));
    assert.ok(!rawDb.includes(Buffer.from('CdSecret77')));

    // Reopen fresh worker and confirm persistence
    const vault2 = new RemoteCredentialVault({ dataDir: tmpDir, swarmSecret: secret, dbPath });
    try {
      const got = await vault2.getCredentials('node-alpha');
      assert.ok(got);
      assert.equal(got.sessionType, 'wayland');
      assert.equal(got.credentials.rdp.password, 'UniquePlainRdpSecret999!');
      assert.equal(got.credentials.rustdesk.id, '444555666');
      assert.equal(got.credentials.crossdesk.direct_endpoint, '100.64.1.2:52088');

      const meta = await vault2.listMeta();
      assert.equal(meta.length, 1);
      assert.equal(meta[0].nodeId, 'node-alpha');
      assert.equal(meta[0].hasCredentials, true);
      assert.equal(meta[0].credentials, undefined);

      const del = await vault2.deleteCredentials('node-alpha');
      assert.equal(del.deleted, true);
      assert.equal(await vault2.getCredentials('node-alpha'), null);
    } finally {
      vault2.close();
    }
  } finally {
    vault1.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ensureUbuntuGnomeRdp runs winpr-makecert, grdctl user commands, systemd user service, and --system mode when sudo available', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-grd-home-'));
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'systemctl' && args.includes('is-active')) {
      return { stdout: 'active\n', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  };
  try {
    const res = await ensureUbuntuGnomeRdp({
      username: 'ubuntu',
      password: 'TestPassword!1',
      port: 3389,
      platform: 'linux',
      homeDir: tmpHome,
      uid: 1000,
      execFileFn: mockExec,
      checkPortFn: async () => true
    });
    assert.equal(res.ok, true);
    assert.equal(res.appliedToOs, true);
    assert.equal(res.mode, 'both');
    assert.equal(res.tlsCertReady, true);
    assert.equal(res.serviceActive, true);
    assert.equal(res.portListening, true);

    const joined = calls.map((c) => c.join(' '));
    assert.ok(joined.some((c) => c.includes('winpr-makecert -silent -rdp -path')));
    assert.ok(joined.includes('grdctl rdp enable'));
    assert.ok(joined.includes('grdctl rdp disable-view-only'));
    assert.ok(joined.includes('grdctl rdp set-credentials ubuntu TestPassword!1'));
    assert.ok(joined.includes('systemctl --user enable --now gnome-remote-desktop.service'));
    assert.ok(joined.includes('systemctl --user is-active gnome-remote-desktop.service'));
    assert.ok(joined.includes('sudo -n grdctl --system rdp enable'));
    assert.ok(joined.includes('sudo -n grdctl --system rdp disable-view-only'));
    assert.ok(joined.includes('sudo -n grdctl --system rdp set-credentials ubuntu TestPassword!1'));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('provisionRemoteCredentials honors allow_remote_sync=false and sets CrossDesk direct_endpoint :52088 fallback', async () => {
  const disabledCfg = { nodeId: 'n1', allow_remote_sync: false };
  const skipped = await provisionRemoteCredentials({ config: disabledCfg });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'allow_remote_sync_disabled');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-prov-'));
  const secret = crypto.randomBytes(32).toString('hex');
  const vault = new RemoteCredentialVault({ dataDir: tmpDir, swarmSecret: secret });
  try {
    let savedCount = 0;
    const appliedRdPasswords = [];
    const cfg = {
      nodeId: 'node-prov',
      nodeName: 'Prov-Linux',
      allow_remote_sync: true,
      rdpCredentials: { username: 'dev', password: '', port: 3389 },
      rustdesk: { id: '', password: '' },
      crossdesk: { id: '', password: '', directPort: 52888, direct_endpoint: '' }
    };
    const res = await provisionRemoteCredentials({
      config: cfg,
      saveConfig: () => { savedCount += 1; },
      dataDir: tmpDir,
      lanIp: '192.168.1.50',
      tailscaleIp: '100.64.0.42',
      localVault: vault,
      deps: {
        platform: 'linux',
        detectRustDesk: async () => ({ installed: true, id: '' }),
        inspectRustDeskToml: () => ({ id: '777888999', hasPermanentPassword: false }),
        applyLocalRustDeskPassword: async (pw) => { appliedRdPasswords.push(pw); return { ok: true, appliedToRustDesk: true }; },
        detectCrossDesk: async () => ({ installed: true, id: '', directPort: 52888, binPath: '' }),
        inspectCrossDeskCredentialsLocal: () => ({ id: '', password: '' }),
        ensureUbuntuGnomeRdp: async () => ({ ok: true, appliedToOs: true, mode: 'user', tlsCertReady: true }),
        ensureLocalRdpReady: async () => ({ ok: true, changed: false, rdpFileReady: true, rdpFileName: 'tunlink-prov.rdp' })
      }
    });

    assert.equal(res.ok, true);
    assert.equal(res.syncedToVault, true);
    assert.equal(res.rustdesk.id, '777888999');
    assert.equal(res.rustdesk.hasPassword, true);
    assert.equal(appliedRdPasswords.length, 1);
    assert.equal(res.crossdesk.id, '');
    assert.equal(res.crossdesk.direct_endpoint, `100.64.0.42:${CROSSDESK_FALLBACK_DIRECT_PORT}`);
    assert.ok(savedCount >= 1);
    // Response must never leak plaintext password
    assert.equal(res.rdp.password, undefined);
    assert.equal(res.rustdesk.password, undefined);
    assert.equal(res.crossdesk.password, undefined);

    const vaulted = await vault.getCredentials('node-prov');
    assert.equal(vaulted.credentials.rustdesk.id, '777888999');
    assert.equal(vaulted.credentials.crossdesk.direct_endpoint, '100.64.0.42:52088');
  } finally {
    vault.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('inspectCrossDeskCredentialsLocal reads 9-digit ID and password from config files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-cd-cfg-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'config.ini'),
      ['[crossdesk]', 'user_id = 123456789', 'access_password = Zy98Xw'].join('\n'),
      'utf8'
    );
    const info = inspectCrossDeskCredentialsLocal('', { dataDirs: [tmpDir] });
    assert.equal(info.id, '123456789');
    assert.equal(info.password, 'Zy98Xw');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Linux RDP launch args use /from-stdin (never /p:), integrations.mjs, GTK wrapper, and frontend contracts', () => {
  const args = buildLinuxRdpLaunchArgs({
    host: '100.64.0.5',
    port: 3389,
    username: 'bob',
    password: 'pw!',
    targetName: 'tungstalker-ubuntu24',
    useStdin: true
  });
  assert.deepEqual(args, [
    '/v:100.64.0.5:3389',
    '/u:bob',
    '/d:',
    '/from-stdin',
    '/cert:ignore',
    '/dynamic-resolution',
    '+clipboard',
    '/gfx',
    '/t:TunLink — tungstalker-ubuntu24'
  ]);
  assert.ok(!args.some((a) => a.startsWith('/p:')));

  const integrationsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'integrations.mjs'), 'utf8');
  assert.match(integrationsSrc, /\['xfreerdp3', 'xfreerdp'\]/);
  assert.match(integrationsSrc, /\/from-stdin/);
  assert.match(integrationsSrc, /\/gfx/);
  assert.match(integrationsSrc, /FREERDP_NOT_INSTALLED/);
  assert.match(integrationsSrc, /cmdkey\.exe/);
  assert.match(integrationsSrc, /mstsc\.exe/);

  const gtkPy = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
  assert.match(gtkPy, /shutil\.which\("xfreerdp3"\) or shutil\.which\("xfreerdp"\)/);
  assert.match(gtkPy, /\/from-stdin/);
  assert.match(gtkPy, /\/gfx/);

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(indexHtml, /id="btn-remote-now"/);
  assert.match(indexHtml, /⚡ Remote ngay/);
  assert.match(indexHtml, /id="btn-remote-menu-toggle"/);
  assert.match(indexHtml, /id="remote-engine-dropdown"/);
  assert.match(indexHtml, /id="btn-open-glass"/);
  assert.match(indexHtml, /id="btn-open-rdp-settings"/);
  assert.match(indexHtml, /id="btn-open-crossdesk-settings"/);
  assert.match(indexHtml, /id="btn-remote-modal-now"/);
  assert.match(indexHtml, /id="btn-remote-modal-menu-toggle"/);
  assert.match(indexHtml, /id="btn-remote-rdp-settings"/);
  assert.match(indexHtml, /id="btn-remote-crossdesk-settings"/);
  assert.match(indexHtml, /id="rdp-allow-remmina"/);
  assert.match(indexHtml, /id="mset-macos-tcc-box"/);

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /\/api\/nodes\/\$\{encodeURIComponent\(nodeId\)\}\/remote-launch/);
  assert.match(appJs, /window\.quickRemoteNow\s*=/);
  assert.match(appJs, /protocol:\s*'auto'/);
  assert.match(appJs, /function isWaylandTargetNode\(/);
  assert.match(appJs, /function canSpawnNativeRdpOnViewer\(/);
  assert.match(appJs, /WAYLAND_NOT_SUPPORTED/);
  assert.match(appJs, /fromWaylandFallback:\s*true/);
  assert.match(appJs, /btn-open-rdp-settings/);
  assert.match(appJs, /btn-open-crossdesk-settings/);
  assert.match(appJs, /mset-macos-tcc-box/);
  assert.match(appJs, /Đích chạy Wayland → tự mở RDP 60fps trực tiếp/);
});

test('Glass sidecar builds systemd unit (NVENC), cross-OS install plans, and resolves browser URLs', async () => {
  const unitNv = buildGlassLinuxSystemdUnit({ binPath: '/home/u/.glass/glass', hasNvidiaGpu: true });
  assert.match(unitNv, /Environment=GLASS_ENCODER=nvenc/);
  assert.match(unitNv, /ExecStart=\/home\/u\/\.glass\/glass\b/);
  assert.ok(!unitNv.includes('service-run'));

  const unitSw = buildGlassLinuxSystemdUnit({ binPath: '/usr/local/bin/glass', hasNvidiaGpu: false });
  assert.ok(!unitSw.includes('GLASS_ENCODER=nvenc'));

  const pLinux = buildGlassInstallPlan({ platform: 'linux', hasNvidiaGpu: true });
  assert.equal(pLinux.encoder, 'nvenc');
  assert.match(pLinux.command, /glassdesk\.dev/);

  const pMac = buildGlassInstallPlan({ platform: 'darwin' });
  assert.equal(pMac.encoder, 'videotoolbox');
  assert.match(pMac.command, /glassdesk\.dev/);

  const pWin = buildGlassInstallPlan({ platform: 'win32' });
  assert.match(pWin.command, /glassdesk\.dev\/install\.ps1/);

  assert.equal(buildGlassUrl({ host: '100.64.0.9', port: 443, hasHttps443: true }), 'https://100.64.0.9/');
  assert.equal(buildGlassUrl({ host: '192.168.1.50', port: 8080, hasHttps443: false }), 'https://192.168.1.50:8080/');

  const det = await detectGlass({
    lanIp: '192.168.1.50',
    tailscaleIp: '100.64.0.9',
    hasNvidiaGpu: true,
    force: true,
    platform: 'linux',
    homeDir: '/home/u',
    fsMod: { existsSync: (p) => p === '/home/u/.glass/glass' },
    execFileFn: async () => ({ stdout: JSON.stringify({ running: true, port: 8080 }) }),
    checkPortFn: async (port) => port === 8080
  });
  assert.equal(det.installed, true);
  assert.equal(det.online, true);
  assert.equal(det.encoder, 'nvenc');
  assert.equal(det.url, 'https://100.64.0.9:8080/');
});

test('macOS PowerGuard uses caffeinate -dims and TCC helpers check permissions and open System Settings URLs', async () => {
  const spawns = [];
  const tmpState = path.join(os.tmpdir(), `tunlink-pg-darwin-${Date.now()}.json`);
  const pg = new PowerGuardManager({
    statePath: tmpState,
    platform: 'darwin',
    enableDpmsEnforcer: false,
    spawnImpl: (bin, args) => {
      spawns.push({ bin, args });
      const proc = new EventEmitter();
      proc.killed = false;
      proc.exitCode = null;
      proc.pid = 4242;
      proc.kill = () => { proc.killed = true; proc.exitCode = 0; };
      return proc;
    }
  });
  try {
    pg.applyPolicyPatch({ alwaysOn247: true, disableAutoSleep: true, disableAutoScreenOff: true, lidIgnore: true });
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].bin, 'caffeinate');
    assert.deepEqual(spawns[0].args, ['-dims']);
  } finally {
    pg.stop();
    try { fs.unlinkSync(tmpState); } catch {}
  }

  const tcc = await getMacOsTccStatus({
    platform: 'darwin',
    execFileFn: async (_cmd, args) => {
      if (args.join(' ').includes('CGPreflightScreenCaptureAccess')) return { stdout: 'true\n' };
      return { stdout: 'false\n' };
    }
  });
  assert.equal(tcc.supported, true);
  assert.equal(tcc.screenRecording.granted, true);
  assert.equal(tcc.accessibility.granted, false);
  assert.equal(tcc.screenRecording.deepLink, MACOS_TCC_LINKS.screen_recording);
  assert.equal(tcc.accessibility.deepLink, MACOS_TCC_LINKS.accessibility);

  const opened = [];
  await openMacOsTccSettings('screen_recording', {
    platform: 'darwin',
    execFileFn: async (cmd, args) => { opened.push([cmd, ...args]); }
  });
  assert.deepEqual(opened, [['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']]);
});

test('admin-privilege bootstrap command validates via visudo -cf, detects sudo -n, and redacts audit logs', async () => {
  const cmd = buildLinuxSudoersBootstrapCommand('alice');
  assert.match(cmd, /visudo -cf/);
  assert.match(cmd, /install -m 0440/);
  assert.ok(cmd.includes(SUDOERS_DROPIN_PATH));
  assert.throws(() => buildLinuxSudoersBootstrapCommand('alice; rm -rf /'));

  const okAdm = await detectAdminPrivileged({
    platform: 'linux',
    username: 'alice',
    uid: 1000,
    force: true,
    fsMod: { existsSync: () => true },
    execFileFn: async () => ({ stdout: '', stderr: '' })
  });
  assert.equal(okAdm.admin_privileged, true);
  assert.equal(okAdm.method, 'sudoers-nopasswd');

  const noAdm = await detectAdminPrivileged({
    platform: 'linux',
    username: 'alice',
    uid: 1000,
    force: true,
    fsMod: { existsSync: () => false },
    execFileFn: async () => { throw new Error('sudo: a password is required'); }
  });
  assert.equal(noAdm.admin_privileged, false);

  const redacted = redactAuditText('rustdesk --connect 12345 --password MySuperSecret! enc:v1:aa:bb:cc');
  assert.ok(!redacted.includes('MySuperSecret!'));
  assert.ok(!redacted.includes('enc:v1:'));
  assert.match(redacted, /<redacted>/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-'));
  const logPath = path.join(tmpDir, 'admin-audit.log');
  try {
    appendAdminAuditLog({
      action: 'exec-admin',
      callerNodeId: 'n1',
      targetNodeId: 'n2',
      detail: 'cmd password=LeakMe123',
      exitCode: 0,
      ok: true,
      logPath
    });
    const entries = readAdminAuditLog({ limit: 10, logPath });
    assert.equal(entries.length, 1);
    assert.ok(!entries[0].detail.includes('LeakMe123'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyLocalRustDeskPassword configures elevated unattended RustDesk and no xdotool typing remains', async () => {
  const calls = [];
  const res = await applyLocalRustDeskPassword('Str0ngPass!', {
    platform: 'linux',
    uid: 1000,
    findBinFn: async () => '/usr/bin/rustdesk',
    execFileFn: async (bin, args) => {
      calls.push([bin, ...args].join(' '));
      if (args.includes('--get-id')) return { stdout: '104341428\n', stderr: '' };
      return { stdout: '', stderr: '' };
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.elevated, true);
  assert.equal(res.serviceRestarted, true);
  assert.equal(res.id, '104341428');
  assert.ok(calls.includes('sudo -n /usr/bin/rustdesk --option approve-mode password'));
  assert.ok(calls.includes('sudo -n /usr/bin/rustdesk --option verification-method use-permanent-password'));
  assert.ok(calls.includes('sudo -n /usr/bin/rustdesk --option direct-server Y'));
  assert.ok(calls.includes('sudo -n /usr/bin/rustdesk --password Str0ngPass!'));
  assert.ok(calls.includes('sudo -n systemctl restart rustdesk.service'));

  const integrationsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'integrations.mjs'), 'utf8');
  const gtkPy = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
  assert.ok(!integrationsSrc.includes('xdotool key'));
  assert.ok(!gtkPy.includes('xdotool key'));

  const cfg = {
    nodeId: 'host',
    trustedPeers: { p1: { nodeId: 'p1', nodeName: 'Peer1' } },
    controlAllowedPeers: {},
    blockedPeers: []
  };
  grantPeerControl(cfg, { nodeId: 'p1', nodeName: 'Peer1', fullAdmin: true });
  assert.equal(isPeerFullAdminAllowed(cfg, 'p1'), true);
  setPeerFullAdmin(cfg, 'p1', false);
  assert.equal(isPeerFullAdminAllowed(cfg, 'p1'), false);
  revokePeerControl(cfg, 'p1');
  assert.equal(isPeerFullAdminAllowed(cfg, 'p1'), false);
});

test('ensureUbuntuRemotePrerequisites self-heals via sudo -n when privileged and gates cleanly when not', async () => {
  const ready = await ensureUbuntuRemotePrerequisites({
    platform: 'linux',
    commandExistsFn: async () => true,
    detectAdminFn: async () => ({ admin_privileged: false })
  });
  assert.equal(ready.ok, true);
  assert.equal(ready.alreadyReady, true);

  const denied = await ensureUbuntuRemotePrerequisites({
    platform: 'linux',
    commandExistsFn: async (_cmd, args) => args[0] !== 'xfreerdp3' && args[0] !== 'xfreerdp',
    detectAdminFn: async () => ({ admin_privileged: false }),
    runAdminFn: async () => { throw new Error('Should not run apt-get when not privileged'); }
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.needsAdminBootstrap, true);
  assert.ok(denied.missing.includes('freerdp3-x11'));

  const aptCmds = [];
  const audits = [];
  const healed = await ensureUbuntuRemotePrerequisites({
    platform: 'linux',
    reason: 'unit-test',
    commandExistsFn: async (_cmd, args) => !['xfreerdp3', 'xfreerdp', 'Xvfb', 'winpr-makecert', 'winpr-makecert3'].includes(args[0]),
    detectAdminFn: async () => ({ admin_privileged: true }),
    runAdminFn: async (cmd) => { aptCmds.push(cmd); return { ok: true }; },
    auditFn: (e) => { audits.push(e); }
  });
  assert.equal(healed.ok, true);
  assert.equal(healed.autoInstalled, true);
  assert.equal(aptCmds.length, 1);
  assert.match(aptCmds[0], /freerdp3-x11/);
  assert.match(aptCmds[0], /xvfb/);
  assert.match(aptCmds[0], /libwinpr3-tools/);
  assert.equal(audits[0]?.action, 'self-heal-remote-deps');

  const setupUbuntu = fs.readFileSync(path.join(ROOT_DIR, 'setup-ubuntu.sh'), 'utf8');
  const envSetup = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'env-setup.sh'), 'utf8');
  for (const script of [setupUbuntu, envSetup]) {
    assert.match(script, /freerdp3-x11/);
    assert.match(script, /xvfb/);
    assert.match(script, /gnome-remote-desktop/);
    assert.match(script, /libwinpr3-tools/);
    assert.match(script, /scrot/);
    assert.match(script, /xdotool/);
  }
});

test('provisionRemoteCredentials always reconciles grdctl on Linux even when password already exists and persists vault aliases', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-prov-always-'));
  const secret = crypto.randomBytes(32).toString('hex');
  const vault = new RemoteCredentialVault({ dataDir: tmpDir, swarmSecret: secret });
  let ensureCalls = 0;
  try {
    const cfg = {
      nodeId: 'node-reconcile',
      nodeName: 'Reconcile-Ubuntu',
      allow_remote_sync: true,
      remoteProvisionState: { provisionedAt: new Date().toISOString(), lastRotatedAt: null },
      rdpCredentials: { username: 'ubuntu', password: 'ExistingPassword#1', port: 3389 },
      rustdesk: { id: '', password: '' },
      crossdesk: { id: '', password: '', directPort: 52888, direct_endpoint: '' }
    };
    const res = await provisionRemoteCredentials({
      kind: 'rdp',
      config: cfg,
      dataDir: tmpDir,
      lanIp: '192.168.1.55',
      tailscaleIp: '100.64.0.55',
      force: false,
      localVault: vault,
      deps: {
        platform: 'linux',
        ensureUbuntuGnomeRdp: async (opts) => {
          ensureCalls += 1;
          assert.equal(opts.username, 'ubuntu');
          assert.equal(opts.password, 'ExistingPassword#1');
          return { ok: true, appliedToOs: true, mode: 'user', tlsCertReady: true, serviceActive: true, portListening: true };
        },
        ensureLocalRdpReady: async () => ({ ok: true, changed: false, rdpFileReady: true, rdpFileName: 'tunlink.rdp' })
      }
    });
    assert.equal(ensureCalls, 1);
    assert.equal(res.rdp.serviceActive, true);
    assert.equal(res.rdp.portListening, true);
    const vaulted = await vault.getCredentials('node-reconcile');
    assert.equal(vaulted.credentials.rdp.rdp_user, 'ubuntu');
    assert.equal(vaulted.credentials.rdp.swarm_rdp_pass, 'ExistingPassword#1');
    assert.equal(vaulted.credentials.rdp.rdp_port, 3389);
    assert.equal(vaulted.credentials.rdp.lan_ip, '192.168.1.55');
    assert.equal(vaulted.credentials.rdp.tailscale_ip, '100.64.0.55');
  } finally {
    vault.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('launchRdpWithCredentials pipes password via stdin to xfreerdp3 and rejects silent Remmina fallback', async () => {
  const spawnCalls = [];
  const makeChild = () => {
    const child = new EventEmitter();
    child.written = '';
    child.ended = false;
    child.unrefCalled = false;
    child.stdin = {
      on() {},
      write(chunk) { child.written += String(chunk); },
      end() { child.ended = true; }
    };
    child.unref = () => { child.unrefCalled = true; };
    return child;
  };
  let lastChild = null;
  const okRes = await launchRdpWithCredentials({
    host: '192.168.1.100',
    port: 3389,
    username: 'demo',
    password: 'SecretValue!42',
    targetName: 'demo-box',
    platform: 'linux',
    execFileFn: async (cmd, args) => {
      if (cmd === 'which' && args[0] === 'xfreerdp3') return { stdout: '/usr/bin/xfreerdp3\n', stderr: '' };
      throw new Error('not found');
    },
    spawnFn: (bin, args, opts) => {
      lastChild = makeChild();
      spawnCalls.push({ bin, args, opts });
      return lastChild;
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.client, 'xfreerdp3');
  assert.equal(okRes.stdinAuth, true);
  assert.equal(spawnCalls.length, 1);
  assert.ok(spawnCalls[0].args.includes('/from-stdin'));
  assert.ok(spawnCalls[0].args.includes('/d:'));
  assert.ok(!spawnCalls[0].args.some((a) => a.includes('SecretValue!42')));
  assert.equal(lastChild.written, 'SecretValue!42\n');
  assert.equal(lastChild.ended, true);
  assert.equal(lastChild.unrefCalled, true);

  await assert.rejects(
    () => launchRdpWithCredentials({
      host: '192.168.1.100',
      port: 3389,
      username: 'demo',
      password: 'SecretValue!42',
      platform: 'linux',
      allowRemminaFallback: false,
      execFileFn: async (cmd, args) => {
        if (cmd === 'which' && args[0] === 'remmina') return { stdout: '/usr/bin/remmina\n', stderr: '' };
        throw new Error('not found');
      },
      spawnFn: () => { throw new Error('Should not spawn remmina without explicit opt-in'); }
    }),
    (err) => err && err.code === 'FREERDP_NOT_INSTALLED'
  );
});

test('WaylandRdpBridge starts Xvfb + xfreerdp3 stdin session, captures JPEG, forwards xdotool input, and cleans up', async () => {
  const spawns = [];
  const execs = [];
  const mockFs = {
    files: new Map(),
    sockets: new Set(),
    existsSync(p) {
      if (String(p).startsWith('/tmp/.X11-unix/X')) return this.sockets.has(p);
      return this.files.has(p);
    },
    readFileSync(p) { return this.files.get(p) || Buffer.from('jpegdata'); },
    unlinkSync(p) { this.files.delete(p); }
  };
  const makeProc = () => {
    const p = new EventEmitter();
    p.killed = false;
    p.exitCode = null;
    p.signalCode = null;
    p.written = '';
    p.stdin = {
      on() {},
      write(chunk) { p.written += String(chunk); },
      end() {}
    };
    p.kill = () => { p.killed = true; p.exitCode = 0; };
    return p;
  };
  const bridge = new WaylandRdpBridge({
    coldStartDelayMs: 0,
    idleTimeoutMs: 60_000,
    fsMod: mockFs,
    execFileFn: async (cmd, args, opts) => {
      execs.push({ cmd, args, display: opts?.env?.DISPLAY });
      if (cmd === 'which') return { stdout: `/usr/bin/${args[0]}\n`, stderr: '' };
      if (cmd === 'scrot') mockFs.files.set(args[3], Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return { stdout: '', stderr: '' };
    },
    spawnFn: (bin, args, opts) => {
      const proc = makeProc();
      if (bin === 'Xvfb' && args[0]) {
        mockFs.sockets.add(`/tmp/.X11-unix/X${String(args[0]).replace(/^:/, '')}`);
      }
      spawns.push({ bin, args, env: opts?.env, proc });
      return proc;
    }
  });
  try {
    const frame = await bridge.captureFrame(
      { key: 'test-wl', host: '127.0.0.1', port: 3389, username: 'wluser', password: 'WlPass!1', width: 1280, height: 720 },
      { quality: 60, maxWidth: 1280 }
    );
    assert.equal(frame.viaBridge, true);
    assert.equal(frame.width, 1280);
    assert.equal(spawns.length, 2);
    assert.equal(spawns[0].bin, 'Xvfb');
    assert.equal(spawns[1].bin, 'xfreerdp3');
    assert.equal(spawns[1].proc.written, 'WlPass!1\n');
    assert.ok(!spawns[1].args.some((a) => a.includes('WlPass!1')));

    const inp = await bridge.sendInput(
      { key: 'test-wl', host: '127.0.0.1', port: 3389, username: 'wluser', password: 'WlPass!1', width: 1280, height: 720 },
      { cmd: 'click', nx: 0.5, ny: 0.5, button: 'left' }
    );
    assert.equal(inp.ok, true);
    assert.equal(spawns.length, 2); // reused session
    assert.ok(execs.some((e) => e.cmd === 'xdotool' && e.display === ':90'));

    bridge.closeAll();
    assert.equal(spawns[0].proc.killed, true);
    assert.equal(spawns[1].proc.killed, true);
  } finally {
    bridge.closeAll();
  }
});

test('Live HTTP integration: reprovision-remote, remote-vault/sync, remote-launch ACL gate, and revoke rotation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-zpr-http-'));
  const port = 52000 + Math.floor(Math.random() * 5000);
  const discPort = port + 1;
  const swarmSecret = crypto.randomBytes(32).toString('hex');
  const peerSecret = crypto.randomBytes(32).toString('hex');

  // Mock peer server representing a remote node whose control_granted flag we toggle
  let mockControlGranted = false;
  const mockPeerServer = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;
    res.setHeader('Content-Type', 'application/json');
    if (urlPath === '/api/node/profile') {
      const nonce = parsedUrl.searchParams.get('nonce');
      if (nonce) {
        const proof = crypto.createHmac('sha256', peerSecret).update(String(nonce)).digest('hex');
        res.setHeader('X-TunLink-Proof', proof);
      }
      return res.end(JSON.stringify({
        nodeId: 'peer-mock-1',
        nodeName: 'Mock-Wayland',
        platform: 'linux',
        sessionType: 'wayland',
        isWayland: true,
        controlAclSupported: true,
        callerControlAllowed: mockControlGranted,
        lanIp: '127.0.0.1',
        httpPort: mockPeerPort,
        rdp: { available: true, port: 3389, username: 'mockuser', hasPassword: true }
      }));
    }
    if (urlPath === '/api/control-acl/status') {
      return res.end(JSON.stringify({
        ok: true,
        allowed: mockControlGranted,
        control_granted: mockControlGranted,
        targetNodeId: 'peer-mock-1',
        targetNodeName: 'Mock-Wayland'
      }));
    }
    if (urlPath === '/api/integrations/peer-creds') {
      if (!mockControlGranted) {
        res.statusCode = 403;
        return res.end(JSON.stringify({ ok: false, code: 'CONTROL_PERMISSION_REQUIRED' }));
      }
      return res.end(JSON.stringify({
        rdp: { username: 'mockuser', password: 'MockVaultPassword!', port: 3389, rdpFileReady: true },
        rustdesk: { id: '333444555', password: 'MockRdPassword!' },
        crossdesk: { id: '', password: 'MockCd', direct_endpoint: '100.64.9.9:52088', directPort: 52888 }
      }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false }));
  });
  await new Promise((resolve) => mockPeerServer.listen(0, '127.0.0.1', resolve));
  const mockPeerPort = mockPeerServer.address().port;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-zpr-host',
      nodeName: 'ZPR-Host',
      defaultNodeName: 'ZPR-Host',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: { 'peer-mock-1': { nodeId: 'peer-mock-1', nodeName: 'Mock-Wayland', grantedAt: new Date().toISOString() } },
      allow_remote_sync: true,
      swarmSecret,
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
      rdpCredentials: { username: 'hostuser', password: 'InitialHostPassword', port: 3389 },
      rustdesk: { id: '111222333', password: 'InitialRdPassword' },
      crossdesk: { id: '', password: 'InitCd', directPort: 52888, direct_endpoint: '192.168.1.100:52088' },
      trustedPeers: {
        'peer-mock-1': {
          nodeId: 'peer-mock-1',
          nodeName: 'Mock-Wayland',
          platform: 'linux',
          lanIp: '127.0.0.1',
          httpPort: mockPeerPort,
          lanUrl: `http://127.0.0.1:${mockPeerPort}`,
          sharedSecret: peerSecret
        }
      },
      blockedPeers: [],
      manualPeers: [],
      projects: []
    }, null, 2),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: tmpDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server should start cleanly');

    // 1. /api/node/reprovision-remote stores encrypted creds without leaking plaintext password
    const reprovRes = await fetch(`${baseUrl}/api/node/reprovision-remote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'all', force: true })
    });
    assert.equal(reprovRes.status, 200);
    const reprovData = await reprovRes.json();
    assert.equal(reprovData.ok, true);
    assert.equal(reprovData.syncedToVault, true);
    assert.equal(reprovData.rdp.password, undefined);

    // 2. /api/remote-vault/sync rejects tampered payload and accepts valid encrypted payload
    const badSyncRes = await fetch(`${baseUrl}/api/remote-vault/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: 'peer-mock-1', encryptedPayload: 'enc:v1:deadbeef' })
    });
    assert.equal(badSyncRes.status, 400);

    const encForHost = encryptRemoteCredentials({
      rdp: { host: '100.64.9.9', port: 3389, username: 'mockuser', password: 'MockVaultPassword!' },
      rustdesk: { installed: true, id: '333444555', password: 'MockRdPassword!', directHost: '100.64.9.9' },
      crossdesk: { installed: true, id: '', password: 'MockCd', direct_endpoint: '100.64.9.9:52088', directPort: 52888 }
    }, swarmSecret);
    const goodSyncRes = await fetch(`${baseUrl}/api/remote-vault/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeId: 'peer-mock-1',
        nodeName: 'Mock-Wayland',
        platform: 'linux',
        sessionType: 'wayland',
        encryptedPayload: encForHost
      })
    });
    assert.equal(goodSyncRes.status, 200);
    const goodSyncData = await goodSyncRes.json();
    assert.equal(goodSyncData.stored, true);

    // Wait for mock peer to be discovered online via /api/mesh/sync
    await fetch(`${baseUrl}/api/mesh/sync`, { method: 'POST' });
    let peerOnline = false;
    for (let i = 0; i < 20; i++) {
      const nodesRes = await fetch(`${baseUrl}/api/mesh/nodes`);
      const nodesData = await nodesRes.json().catch(() => ({}));
      const peerNode = (nodesData.nodes || []).find((n) => n.nodeId === 'peer-mock-1');
      if (peerNode?.online) {
        assert.equal(peerNode.isWayland, true);
        assert.equal(peerNode.control_granted, false);
        peerOnline = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(peerOnline, true, 'Mock peer should be online before testing live ACL gate');

    // 3. /api/nodes/:targetId/remote-launch MUST deny with 403 when control_granted === false
    mockControlGranted = false;
    const deniedRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'rdp', clientSideOnly: true })
    });
    assert.equal(deniedRes.status, 403);
    const deniedData = await deniedRes.json();
    assert.equal(deniedData.code, 'CONTROL_PERMISSION_REQUIRED');
    assert.equal(deniedData.control_granted, false);

    // 4. Grant two-way control -> remote-launch succeeds with vaulted credentials for RDP & CrossDesk fallback
    mockControlGranted = true;
    const okRdpRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'rdp', clientSideOnly: true })
    });
    assert.equal(okRdpRes.status, 200);
    const okRdpData = await okRdpRes.json();
    assert.equal(okRdpData.ok, true);
    assert.equal(okRdpData.control_granted, true);
    assert.equal(okRdpData.username, 'mockuser');
    assert.equal(okRdpData.password, 'MockVaultPassword!');

    const okCdRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'crossdesk', clientSideOnly: true })
    });
    assert.equal(okCdRes.status, 200);
    const okCdData = await okCdRes.json();
    assert.equal(okCdData.ok, true);
    assert.equal(okCdData.control_granted, true);
    assert.equal(okCdData.direct_endpoint, '100.64.9.9:52088');

    // 4b. protocol: "auto" follows Glass -> RustDesk -> FreeRDP/RDP -> Remote Web (Glass unavailable in mock -> RustDesk)
    const autoDesktopRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'auto', clientSideOnly: true, hasDesktopBridge: true })
    });
    assert.equal(autoDesktopRes.status, 200);
    const autoDesktopData = await autoDesktopRes.json();
    assert.equal(autoDesktopData.ok, true);
    assert.equal(autoDesktopData.protocol, 'rustdesk');
    assert.equal(autoDesktopData.selectedEngine, 'rustdesk');
    assert.ok(Array.isArray(autoDesktopData.attempts));
    assert.equal(autoDesktopData.attempts[0]?.engine, 'glass');
    assert.equal(autoDesktopData.attempts[0]?.ok, false);

    const autoWebRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'auto', clientSideOnly: true, isMobile: true })
    });
    assert.equal(autoWebRes.status, 200);
    const autoWebData = await autoWebRes.json();
    assert.equal(autoWebData.ok, true);
    assert.equal(autoWebData.protocol, 'web');
    assert.equal(autoWebData.selectedEngine, 'remote-web');

    // 4c. remote-engine/install rejects unknown engine IDs
    const badEngRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/remote-engine/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: 'unknown-xyz' })
    });
    assert.equal(badEngRes.status, 400);

    // 4d. /api/health exposes admin_privileged boolean; exec-admin & software/install enforce ACL
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthData = await healthRes.json();
    assert.equal(typeof healthData.admin_privileged, 'boolean');

    mockControlGranted = false;
    const deniedExecRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/exec-admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'echo test' })
    });
    assert.equal(deniedExecRes.status, 403);

    const deniedInstRes = await fetch(`${baseUrl}/api/nodes/peer-mock-1/software/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'glass' })
    });
    assert.equal(deniedInstRes.status, 403);

    // 5. Revoke control triggers local password rotation
    const revokeRes = await fetch(`${baseUrl}/api/control-acl/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: 'peer-mock-1' })
    });
    assert.equal(revokeRes.status, 200);
    const revokeData = await revokeRes.json();
    assert.equal(revokeData.ok, true);
    assert.equal(revokeData.removed, true);
    assert.equal(revokeData.rotated?.ok, true);
    assert.equal(revokeData.rotated?.rotated, true);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    await new Promise((resolve) => mockPeerServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
