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

test('ensureUbuntuGnomeRdp runs winpr-makecert, grdctl user commands, and --system mode when sudo available', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-grd-home-'));
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push([cmd, ...args]);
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
      execFileFn: mockExec
    });
    assert.equal(res.ok, true);
    assert.equal(res.appliedToOs, true);
    assert.equal(res.mode, 'both');
    assert.equal(res.tlsCertReady, true);

    const joined = calls.map((c) => c.join(' '));
    assert.ok(joined.some((c) => c.includes('winpr-makecert -silent -rdp -path')));
    assert.ok(joined.includes('grdctl rdp enable'));
    assert.ok(joined.includes('grdctl rdp disable-view-only'));
    assert.ok(joined.includes('grdctl rdp set-credentials ubuntu TestPassword!1'));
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

test('Linux RDP launch args, integrations.mjs, GTK wrapper, and frontend contracts', () => {
  const args = buildLinuxRdpLaunchArgs({ host: '100.64.0.5', port: 3389, username: 'bob', password: 'pw!' });
  assert.deepEqual(args, [
    '/v:100.64.0.5:3389',
    '/u:bob',
    '/p:pw!',
    '/cert:ignore',
    '/dynamic-resolution',
    '+clipboard',
    '/gfx:avc444'
  ]);

  const integrationsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'integrations.mjs'), 'utf8');
  assert.match(integrationsSrc, /\['xfreerdp3', 'xfreerdp'\]/);
  assert.match(integrationsSrc, /\/gfx:avc444/);
  assert.match(integrationsSrc, /cmdkey\.exe/);
  assert.match(integrationsSrc, /mstsc\.exe/);

  const gtkPy = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
  assert.match(gtkPy, /shutil\.which\("xfreerdp3"\) or shutil\.which\("xfreerdp"\)/);
  assert.match(gtkPy, /\/gfx:avc444/);

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(indexHtml, /id="btn-open-rdp-settings"/);
  assert.match(indexHtml, /id="btn-open-crossdesk-settings"/);
  assert.match(indexHtml, /id="btn-remote-rdp-settings"/);
  assert.match(indexHtml, /id="btn-remote-crossdesk-settings"/);

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /\/api\/nodes\/\$\{encodeURIComponent\(nodeId\)\}\/remote-launch/);
  assert.match(appJs, /function isWaylandTargetNode\(/);
  assert.match(appJs, /WAYLAND_NOT_SUPPORTED/);
  assert.match(appJs, /fromWaylandFallback:\s*true/);
  assert.match(appJs, /btn-open-rdp-settings/);
  assert.match(appJs, /btn-open-crossdesk-settings/);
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
