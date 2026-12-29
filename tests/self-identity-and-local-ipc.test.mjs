import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  getPersistentNodeIdPath,
  readPersistentNodeId,
  writePersistentNodeId,
  deriveNodeIdFromHardwareUuid,
  generateMachineNodeId
} from '../src/machine-identity.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'tunlink-selfid-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function hashWebPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt:${salt}:${key}`;
}

test('Scenario 3: Fresh installs on macOS, Windows, and Linux derive deterministic hardware nodeId and persist to ~/.tunlink/node-id', () => {
  const homeMac = makeTempDir('tl-home-mac-');
  const homeWin = makeTempDir('tl-home-win-');
  const homeLin = makeTempDir('tl-home-lin-');
  try {
    // macOS via IOPlatformUUID
    const macExec = () => '  |   "IOPlatformUUID" = "11111111-2222-3333-4444-555555555555"\n';
    const macId1 = generateMachineNodeId({ platform: 'darwin', execFileSyncFn: macExec, homeDir: homeMac, persist: true });
    const macId2 = generateMachineNodeId({ platform: 'darwin', execFileSyncFn: macExec, homeDir: homeMac, persist: true });
    assert.match(macId1, /^node-mac-[0-9a-f]{10}$/);
    assert.equal(macId1, macId2);
    assert.equal(readPersistentNodeId({ homeDir: homeMac }), macId1);
    assert.equal(fs.existsSync(getPersistentNodeIdPath({ homeDir: homeMac })), true);

    // Windows via MachineGuid
    const winExec = () => 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\n    MachineGuid    REG_SZ    aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n';
    const winId1 = generateMachineNodeId({ platform: 'win32', execFileSyncFn: winExec, homeDir: homeWin, persist: true });
    const winId2 = generateMachineNodeId({ platform: 'win32', execFileSyncFn: () => { throw new Error('offline'); }, homeDir: homeWin, persist: true });
    assert.match(winId1, /^node-win-[0-9a-f]{10}$/);
    assert.equal(winId1, winId2, 'persisted ~/.tunlink/node-id keeps identity stable across restarts');
    assert.equal(deriveNodeIdFromHardwareUuid('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'win32'), winId1);

    // Linux via /etc/machine-id
    const fakeLinuxFs = {
      ...fs,
      readFileSync: (p, enc) => {
        if (p === '/etc/machine-id') return '0123456789abcdef0123456789abcdef\n';
        return fs.readFileSync(p, enc);
      }
    };
    const linId = generateMachineNodeId({ platform: 'linux', fsMod: fakeLinuxFs, homeDir: homeLin, persist: true });
    assert.match(linId, /^node-lin-[0-9a-f]{10}$/);
    assert.equal(readPersistentNodeId({ homeDir: homeLin }), linId);

    // writePersistentNodeId rejects invalid characters
    assert.equal(writePersistentNodeId('../evil', { homeDir: homeLin }).ok, false);
    assert.notEqual(macId1, winId1);
    assert.notEqual(winId1, linId);
    assert.notEqual(macId1, linId);
  } finally {
    fs.rmSync(homeMac, { recursive: true, force: true });
    fs.rmSync(homeWin, { recursive: true, force: true });
    fs.rmSync(homeLin, { recursive: true, force: true });
  }
});

test('Scenario 1 & 2: Local IPC token unlocks own PIN & ACL without Hub login, while remote proxy stays locked', async () => {
  const dataDir = makeTempDir('tunlink-ipc-srv-');
  const port = await getFreePort();
  const discPort = await getFreePort();
  const cfg = {
    nodeId: 'node-mac-aabbccddee',
    nodeName: 'Mac-Mini-Demo',
    pairPassword: '777-888',
    controlPin: '777-888',
    controlAclInitialized: true,
    controlAllowedPeers: {},
    webPasswordHash: hashWebPassword('StrongHubPass!2026'),
    webAuthEnabled: true,
    httpPort: port,
    discoveryPort: discPort,
    enableLanBroadcast: false,
    autoUpdate: false,
    autoPush: false,
    trustedPeers: {
      'node-lin-1122334455': {
        nodeId: 'node-lin-1122334455',
        nodeName: 'Ubuntu-Demo',
        platform: 'linux',
        sharedSecret: 'peer-secret-123456'
      }
    }
  };
  fs.writeFileSync(path.join(dataDir, 'tunlink.config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src/server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: dataDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      TUNLINK_DISABLE_AUTO_UPDATE: '1',
      TUNLINK_HOST_SENSOR: '0'
    },
    stdio: 'ignore'
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      try {
        const r = await fetch(`${base}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'isolated server should start');

    // .local-bridge.json exists with token and /api/health NEVER leaks localAuthToken
    const bridgeMetaPath = path.join(dataDir, '.local-bridge.json');
    const tokenPath = path.join(dataDir, '.host-local-token');
    assert.equal(fs.existsSync(bridgeMetaPath), true);
    assert.equal(fs.existsSync(tokenPath), true);
    const localToken = fs.readFileSync(tokenPath, 'utf8').trim();
    const bridgeMeta = JSON.parse(fs.readFileSync(bridgeMetaPath, 'utf8'));
    assert.equal(bridgeMeta.nodeId, 'node-mac-aabbccddee');
    assert.equal(bridgeMeta.localAuthToken, localToken);
    const healthJson = await (await fetch(`${base}/api/health`)).json();
    assert.equal(healthJson.localAuthToken, undefined);

    // Scenario 1: Local Desktop IPC call (even with untrusted https://hub.example.com Origin header!) succeeds via X-TunLink-Local-Token
    const aclRes = await fetch(`${base}/api/control-acl`, {
      headers: {
        'X-TunLink-Local-Token': localToken,
        Origin: 'https://hub.example.com'
      }
    });
    assert.equal(aclRes.status, 200);
    const aclData = await aclRes.json();
    assert.equal(aclData.ok, true);
    assert.equal(aclData.nodeId, 'node-mac-aabbccddee');
    assert.equal(aclData.pinVisible, true);
    assert.equal(aclData.controlPin, '777-888');
    assert.ok(Array.isArray(aclData.permissions));

    const snapRes = await fetch(`${base}/api/node/settings-snapshot`, {
      headers: {
        'X-TunLink-Local-Token': localToken,
        Origin: 'https://hub.example.com'
      }
    });
    assert.equal(snapRes.status, 200);
    const snapData = await snapRes.json();
    assert.equal(snapData.ok, true);
    assert.equal(snapData.pinVisible, true);
    assert.equal(snapData.controlPin, '777-888');
    assert.ok(Array.isArray(snapData.controlPermissions));

    // Scenario 2: Remote Hub proxy request MUST NEVER expose PIN even if spoofed with X-TunLink-Local-Token
    const proxiedRes = await fetch(`${base}/api/control-acl`, {
      headers: {
        'X-TunLink-Local-Token': localToken,
        'X-TunLink-Portal-Proxy': '1'
      }
    });
    const proxiedData = await proxiedRes.json().catch(() => ({}));
    if (proxiedRes.status === 200) {
      assert.equal(proxiedData.pinVisible, false);
      assert.equal(proxiedData.controlPin, '');
    } else {
      assert.ok([401, 403].includes(proxiedRes.status));
    }

    const proxiedPinPost = await fetch(`${base}/api/control-acl/pin`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TunLink-Local-Token': localToken,
        'X-TunLink-Portal-Proxy': '1'
      },
      body: JSON.stringify({ customPin: '999999' })
    });
    assert.ok([401, 403].includes(proxiedPinPost.status), 'remote proxy must never rotate PIN');

    // Also untrusted Origin WITHOUT valid token must be rejected 403
    const badOriginRes = await fetch(`${base}/api/control-acl`, {
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(badOriginRes.status, 403);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Native Desktop Shells (Swift macOS, Rust cross-platform, GTK Linux) and Web UI enforce IPC localFetch & unified isSelfNode', () => {
  const swift = fs.readFileSync(path.join(ROOT_DIR, 'desktop/macos/TunLinkApp.swift'), 'utf8');
  const rust = fs.readFileSync(path.join(ROOT_DIR, 'desktop/src-tauri/src/main.rs'), 'utf8');
  const gtk = fs.readFileSync(path.join(ROOT_DIR, 'desktop/linux/tunlink-desktop-gtk.py'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');

  for (const [label, src] of [['Swift', swift], ['Rust', rust], ['GTK', gtk]]) {
    assert.match(src, /localFetch\s*\(/, `${label} must expose localFetch`);
    assert.match(src, /local_api_fetch/, `${label} must handle local_api_fetch IPC`);
    assert.match(src, /X-TunLink-Local-Token/, `${label} must attach X-TunLink-Local-Token`);
    assert.match(src, /localNodeId/, `${label} must inject localNodeId`);
    assert.match(src, /localApiBase/, `${label} must inject localApiBase`);
    assert.match(src, /ownPin/, `${label} must inject ownPin when available`);
    assert.match(src, /node-id/, `${label} must support ~/.tunlink/node-id fallback`);
  }

  // Unified isSelfNode in app.js; no viewerHintNodeId IP/OS guessing inside getLocalClientNodeId
  assert.match(appJs, /function isSelfNode\(nodeId\)/);
  assert.match(appJs, /window\.isSelfNode = isSelfNode;/);
  const lcStart = appJs.indexOf('function getLocalClientNodeId()');
  const lcEnd = appJs.indexOf('function isSelfNode(', lcStart);
  const lcSlice = appJs.slice(lcStart, lcEnd);
  assert.ok(!lcSlice.includes('viewerHintNodeId'), 'getLocalClientNodeId must never guess self from viewerHintNodeId');
  assert.ok(!lcSlice.includes('peer-ip'), 'getLocalClientNodeId must never guess self from peer-ip');

  // No raw direct fetch(`${localBase}/...`) calls bypassing fetchLocalDaemon
  const rawLocalFetches = appJs.match(/fetch\(`\$\{localBase\}[^`]*`/g) || [];
  assert.equal(rawLocalFetches.length, 0, `unexpected raw localBase fetches: ${rawLocalFetches.join(', ')}`);
  const rawJoinAuto = appJs.match(/fetch\(`\$\{targetAgent\.localBaseUrl\}/g) || [];
  assert.equal(rawJoinAuto.length, 0, 'join-auto must route via fetchLocalDaemon');
});
