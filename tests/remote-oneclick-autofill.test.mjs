import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  normalizeRustDeskId,
  generateCrossDeskPassword,
  ensureLocalRdpReady,
  syncPeerRdpFiles,
  getRdpFilesDir
} from '../src/integrations.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('normalizeRustDeskId removes spaces and generateCrossDeskPassword returns strictly 6 alphanumeric chars', () => {
  assert.equal(normalizeRustDeskId('123 456 789'), '123456789');
  assert.equal(normalizeRustDeskId('  998 112 334  '), '998112334');
  assert.equal(normalizeRustDeskId(''), '');

  for (let i = 0; i < 20; i++) {
    const pw = generateCrossDeskPassword();
    assert.match(pw, /^[A-Za-z0-9]{6}$/);
  }
});

test('ensureLocalRdpReady creates pre-configured CRLF .rdp file without plaintext password', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rdp-ready-'));
  try {
    const cfg = {
      nodeName: 'Office PC 01',
      rdpCredentials: { username: 'demouser', password: 'SuperSecretTestPassword1!', port: 3389 }
    };
    const res = await ensureLocalRdpReady({
      config: cfg,
      dataDir: tmpDir,
      host: '192.168.1.100',
      saveConfig: () => {}
    });
    assert.equal(res.ok, true);
    assert.equal(res.rdpFileReady, true);
    assert.equal(res.username, 'demouser');
    assert.equal(res.port, 3389);
    assert.equal(res.hasPassword, true);
    assert.ok(fs.existsSync(res.rdpFilePath));
    const content = fs.readFileSync(res.rdpFilePath, 'utf8');
    assert.match(content, /^full address:s:192\.168\.1\.100:3389\r\n/);
    assert.match(content, /\r\nusername:s:demouser\r\n/);
    assert.match(content, /\r\nredirectclipboard:i:1\r\n/);
    assert.ok(!content.includes('SuperSecretTestPassword1!'), 'Must never write plaintext password into .rdp file');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('syncPeerRdpFiles writes .rdp files for desktop peers and skips android/no-IP peers', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rdp-peers-'));
  try {
    const res = syncPeerRdpFiles({
      dataDir: tmpDir,
      peers: [
        { nodeId: 'p1', nodeName: 'Lab-Linux', platform: 'linux', lanIp: '192.168.1.101', osUser: 'dev' },
        { nodeId: 'p2', nodeName: 'Win-Box', platform: 'win32', tailscaleIp: '100.64.0.15', savedRdp: { username: 'admin', port: 3390 } },
        { nodeId: 'p3', nodeName: 'Phone', platform: 'android', lanIp: '192.168.1.102' },
        { nodeId: 'p4', nodeName: 'NoIp', platform: 'linux' }
      ]
    });
    assert.equal(res.ok, true);
    assert.equal(res.count, 2);
    const files = fs.readdirSync(getRdpFilesDir(tmpDir)).sort();
    assert.deepEqual(files, ['tunlink-lab-linux.rdp', 'tunlink-win-box.rdp']);
    const winTxt = fs.readFileSync(path.join(getRdpFilesDir(tmpDir), 'tunlink-win-box.rdp'), 'utf8');
    assert.match(winTxt, /full address:s:100\.64\.0\.15:3390\r\n/);
    assert.match(winTxt, /username:s:admin\r\n/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('UI, Desktop bridge, and installers include 1-click auto-fill, target popup, and RDP readiness contracts', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const popupJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'access-request-popup.js'), 'utf8');
  const gtkPy = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
  const ubuntuSh = fs.readFileSync(path.join(ROOT_DIR, 'setup-ubuntu.sh'), 'utf8');
  const winBat = fs.readFileSync(path.join(ROOT_DIR, 'Install-TunLink.bat'), 'utf8');

  assert.match(appJs, /onclick="(?:closeAllRemoteDropdowns\(\);\s*)?quickConnectRdp\('/);
  assert.match(appJs, /onclick="(?:closeAllRemoteDropdowns\(\);\s*)?quickConnectCrossDesk\('/);
  assert.match(appJs, /'remote\.rustdesk':/);
  assert.match(appJs, /'remote\.crossdesk':/);
  assert.match(appJs, /'remote\.rdp':/);
  assert.match(appJs, /sendKeypadLiveAccessRequest\(\)/);
  assert.match(appJs, /window\.__TUNLINK_DESKTOP__\?\.launchRustDesk/);
  assert.match(appJs, /window\.__TUNLINK_DESKTOP__\?\.launchCrossDesk/);

  assert.match(indexHtml, /id="keypad-live-request-box"/);
  assert.match(indexHtml, /id="btn-keypad-resend-req"/);
  assert.match(chatHtml, /<script src="\/access-request-popup\.js"><\/script>/);
  assert.match(popupJs, /\/access-requests/);
  assert.match(popupJs, /\/respond/);

  assert.match(gtkPy, /def launch_native_rustdesk\(/);
  assert.match(gtkPy, /def launch_native_crossdesk\(/);
  assert.match(gtkPy, /launchRustDesk\(targetId, password\)/);
  assert.match(gtkPy, /launchCrossDesk\(targetId, password, directAddress\)/);
  assert.match(gtkPy, /launchRdp\(host, port, username, password(?:, targetName)?\)/);

  assert.match(ubuntuSh, /freerdp2-x11/);
  assert.match(ubuntuSh, /grdctl rdp enable/);
  assert.match(winBat, /fDenyTSConnections/);
  assert.match(winBat, /group="remote desktop"/);
});

test('Live HTTP smoke: /api/integrations/rdp-ready provisions .rdp file and /api/mesh/remote/rdp-file serves CRLF .rdp', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-rdp-http-'));
  const port = 51500 + Math.floor(Math.random() * 5000);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-rdp-http',
      nodeName: 'RDP-Smoke',
      defaultNodeName: 'RDP-Smoke',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: {},
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
      rdpCredentials: { username: 'smokeuser', password: '', port: 3389 },
      trustedPeers: {},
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

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) {
          ready = true;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(ready, true, 'Test server should start cleanly');

    const readyRes = await fetch(`http://127.0.0.1:${port}/api/integrations/rdp-ready`);
    assert.equal(readyRes.status, 200);
    const readyData = await readyRes.json();
    assert.equal(readyData.ok, true);
    assert.equal(readyData.rdpFileReady, true);
    assert.ok(fs.existsSync(readyData.rdpFilePath), 'Pre-built .rdp file must exist on disk');

    const dlRes = await fetch(`http://127.0.0.1:${port}/api/mesh/remote/rdp-file?nodeId=node-rdp-http`);
    assert.equal(dlRes.status, 200);
    const dlText = await dlRes.text();
    assert.match(dlText, /^full address:s:.+:3389\r\n/);
    assert.match(dlText, /\r\nusername:s:smokeuser\r\n/);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    try { child.kill('SIGKILL'); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
