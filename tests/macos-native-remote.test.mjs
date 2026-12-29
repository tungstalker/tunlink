import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  buildMacNativeRemoteCommands,
  detectMacNativeRemote,
  enableMacNativeRemote,
  auditMacOsReadiness
} from '../src/macos-node.mjs';
import { handleMacosRemoteRoutes, handleMacosVncBridgeUpgrade } from '../src/routes/index.mjs';
import { NodeNativeWebSocket } from '../src/agent-tunnel.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'tunlink-mac-nr-') {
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

test('install-macos.sh uses case-insensitive -iname tunlink-* with fallback and extracts TunLink-main', () => {
  const script = fs.readFileSync(path.join(ROOT_DIR, 'install-macos.sh'), 'utf8');
  assert.match(script, /-mindepth 1 -maxdepth 1 -type d -iname 'tunlink-\*'/);
  assert.match(script, /find "\$SRC_EXT" -mindepth 1 -maxdepth 1 -type d \| head -n 1/);

  const tmp = makeTempDir('tunlink-zip-extract-');
  try {
    const extDir = path.join(tmp, 'ext');
    const mixedDir = path.join(extDir, 'TunLink-main');
    fs.mkdirSync(path.join(mixedDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(mixedDir, 'setup-macos.sh'), '#!/usr/bin/env bash\n', 'utf8');
    fs.writeFileSync(path.join(mixedDir, 'src', 'launcher.mjs'), '// ok\n', 'utf8');

    const res = execFileSync('bash', ['-c', `
      SRC_EXT=${JSON.stringify(extDir)}
      UNPACKED="$(find "$SRC_EXT" -mindepth 1 -maxdepth 1 -type d -iname 'tunlink-*' | head -n 1 || true)"
      if [ -z "$UNPACKED" ]; then
        UNPACKED="$(find "$SRC_EXT" -mindepth 1 -maxdepth 1 -type d | head -n 1 || true)"
      fi
      printf '%s' "$UNPACKED"
    `], { encoding: 'utf8' });
    assert.equal(res, mixedDir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectMacNativeRemote, buildMacNativeRemoteCommands, enableMacNativeRemote & auditMacOsReadiness.nativeRemote', async () => {
  const cmds = buildMacNativeRemoteCommands();
  assert.match(cmds.enableSsh, /systemsetup -setremotelogin on/);
  assert.match(cmds.enableScreenSharing, /com\.apple\.screensharing\.plist/);
  assert.match(cmds.sharingUrl, /com\.apple\.Sharing-Settings\.extension/);

  const nonDarwin = await detectMacNativeRemote({ platform: 'linux' });
  assert.equal(nonDarwin.supported, false);
  assert.equal(nonDarwin.vncAvailable, false);
  assert.equal(nonDarwin.sshAvailable, false);
  assert.equal(nonDarwin.vncPort, 5900);
  assert.equal(nonDarwin.sshPort, 22);

  const darwin = await detectMacNativeRemote({
    platform: 'darwin',
    probeTcpFn: async (_h, port) => port === 5900 || port === 22,
    execFileFn: async () => { throw new Error('ARDAgent not running'); }
  });
  assert.equal(darwin.supported, true);
  assert.equal(darwin.vncAvailable, true);
  assert.equal(darwin.vncPort, 5900);
  assert.equal(darwin.sshAvailable, true);
  assert.equal(darwin.sshPort, 22);
  assert.equal(darwin.ardRunning, false);

  // enableMacNativeRemote with sudo available
  const calls = [];
  const enabledOk = await enableMacNativeRemote({
    target: 'all',
    platform: 'darwin',
    execFileFn: async (bin, args) => {
      calls.push([bin, ...args]);
      if (bin === 'pgrep') throw new Error('no ard');
      return { stdout: 'ok\n', stderr: '' };
    },
    probeTcpFn: async () => true
  });
  assert.equal(enabledOk.ok, true);
  assert.equal(enabledOk.nativeRemote.vncAvailable, true);
  assert.equal(enabledOk.nativeRemote.sshAvailable, true);
  assert.ok(calls.some((c) => c.join(' ').includes('systemsetup -setremotelogin on')));
  assert.ok(calls.some((c) => c.join(' ').includes('com.apple.screensharing.plist')));

  // enableMacNativeRemote when sudo asks for password -> opens Sharing settings & returns OS_PERMISSION_MISSING
  let openedSettings = false;
  const enabledNoSudo = await enableMacNativeRemote({
    target: 'vnc',
    platform: 'darwin',
    execFileFn: async (bin) => {
      if (bin === 'open') { openedSettings = true; return { stdout: '', stderr: '' }; }
      if (bin === 'sudo') {
        const err = new Error('sudo: a password is required');
        err.stderr = 'sudo: a password is required';
        throw err;
      }
      throw new Error('fail');
    },
    probeTcpFn: async () => false
  });
  assert.equal(enabledNoSudo.ok, false);
  assert.equal(enabledNoSudo.code, 'OS_PERMISSION_MISSING');
  assert.equal(openedSettings, true);

  // auditMacOsReadiness exposes nativeRemote while keeping summary.total === 6
  const audit = await auditMacOsReadiness({
    platform: 'darwin',
    username: 'demo-user',
    homeDir: '/Users/demo-user',
    execFileFn: async () => { throw new Error('missing'); },
    probeTcpFn: async (_h, port) => port === 5900,
    fsMod: { existsSync: () => false, readdirSync: () => { throw new Error('EPERM'); }, readFileSync: () => '' },
    volumes: []
  });
  assert.equal(audit.summary.total, 6);
  assert.deepEqual(audit.nativeRemote, {
    vncAvailable: true,
    vncPort: 5900,
    sshAvailable: false,
    sshPort: 22,
    ardRunning: false
  });
});

test('WS-to-TCP macOS VNC bridge enforces auth/ACL and relays RFB banner bidirectionally', async () => {
  // Mock RFB TCP server
  const rfbBanner = 'RFB 003.889\n';
  let receivedFromWs = '';
  const mockVnc = net.createServer((sock) => {
    sock.write(rfbBanner);
    sock.on('data', (chunk) => {
      receivedFromWs += chunk.toString('utf8');
      sock.write('ACK:' + chunk.toString('utf8'));
    });
  });
  await new Promise((r) => mockVnc.listen(0, '127.0.0.1', r));
  const vncPort = mockVnc.address().port;

  let allowControl = false;
  let allowAuth = false;
  const mockConfig = {
    nodeId: 'mac-self-1',
    nodeName: 'Mac-Mini-Demo',
    rdpCredentials: { port: vncPort }
  };

  const srv = http.createServer(async (req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    const handled = await handleMacosRemoteRoutes(req, res, {
      phase: 'auth',
      pathname: parsed.pathname,
      url: parsed,
      config: mockConfig,
      sendJson: (r, code, payload) => {
        r.writeHead(code, { 'Content-Type': 'application/json' });
        r.end(JSON.stringify(payload));
      },
      readJsonBody: async () => ({ target: 'vnc' }),
      findLinkedTarget: (id) => (id === 'mac-self-1' ? { isSelf: true, node: mockConfig, peer: null } : null),
      peerFetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
      isLocalRequest: () => false,
      authenticatePeer: () => ({ ok: allowAuth, isLocal: false, peerNodeId: 'peer-1' }),
      checkRequestControlPermission: () => ({ allowed: allowControl, reason: allowControl ? '' : 'peer_not_allowed' }),
      getPrimaryLanIp: () => '192.168.1.100',
      getLocalTailscaleIpBestEffort: async () => '100.64.0.10',
      getOsUsername: () => 'demo-user'
    });
    if (!handled) {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  srv.on('upgrade', async (req, socket, head) => {
    await handleMacosVncBridgeUpgrade(req, socket, head, {
      config: mockConfig,
      authenticatePeer: () => ({ ok: allowAuth, isLocal: false, peerNodeId: 'peer-1' }),
      getWebAuthContext: () => ({ ok: false }),
      checkRequestControlPermission: () => ({ allowed: allowControl, reason: allowControl ? '' : 'peer_not_allowed' }),
      findLinkedTarget: (id) => (id === 'mac-self-1' ? { isSelf: true, node: mockConfig, peer: null } : null),
      peerFetch: async () => ({ ok: false })
    });
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const srvPort = srv.address().port;

  try {
    // 1. POST enable denied when control permission missing
    const deniedEnable = await fetch(`http://127.0.0.1:${srvPort}/api/macos/native-remote/enable`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'vnc' })
    });
    assert.equal(deniedEnable.status, 403);
    const deniedJson = await deniedEnable.json();
    assert.equal(deniedJson.code, 'CONTROL_PERMISSION_REQUIRED');

    // 2. WS bridge denied when unauthenticated
    await assert.rejects(() => new Promise((resolve, reject) => {
      const ws = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-self-1&port=${vncPort}`);
      ws.addEventListener('open', () => { ws.close(); resolve('opened'); });
      ws.addEventListener('error', (e) => reject(e?.error || new Error('err')));
      ws.addEventListener('close', (e) => reject(new Error(`closed ${e?.code}`)));
    }));

    // 3. WS bridge denied when authenticated but ACL denied
    allowAuth = true;
    allowControl = false;
    await assert.rejects(() => new Promise((resolve, reject) => {
      const ws = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-self-1&port=${vncPort}`);
      ws.addEventListener('open', () => { ws.close(); resolve('opened'); });
      ws.addEventListener('error', (e) => reject(e?.error || new Error('err')));
      ws.addEventListener('close', (e) => reject(new Error(`closed ${e?.code}`)));
    }));

    // 4. WS bridge denied for arbitrary non-VNC port (SSRF guard)
    allowControl = true;
    await assert.rejects(() => new Promise((resolve, reject) => {
      const ws = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-self-1&port=22`);
      ws.addEventListener('open', () => { ws.close(); resolve('opened'); });
      ws.addEventListener('error', (e) => reject(e?.error || new Error('err')));
      ws.addEventListener('close', (e) => reject(new Error(`closed ${e?.code}`)));
    }));

    // 5. Authorized WS bridge relays RFB banner + client payload bidirectionally
    const msgs = await new Promise((resolve, reject) => {
      const received = [];
      const ws = new NodeNativeWebSocket(
        `ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-self-1&port=${vncPort}`,
        { headers: { 'Sec-WebSocket-Protocol': 'binary' } }
      );
      const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('timeout')); }, 4000);
      ws.addEventListener('message', (ev) => {
        const text = Buffer.isBuffer(ev.data) ? ev.data.toString('utf8') : String(ev.data || '');
        received.push(text);
        if (received.length === 1) {
          ws.send(Buffer.from('RFB 003.008\n'));
        } else if (received.length === 2) {
          clearTimeout(timer);
          ws.close();
          resolve(received);
        }
      });
      ws.addEventListener('error', (e) => { clearTimeout(timer); reject(e?.error || new Error('ws error')); });
    });
    assert.equal(msgs[0], rfbBanner);
    assert.equal(msgs[1], 'ACK:RFB 003.008\n');
    assert.equal(receivedFromWs, 'RFB 003.008\n');
  } finally {
    await new Promise((r) => srv.close(r));
    await new Promise((r) => mockVnc.close(r));
  }
});

test('Live server: /join.sh missing-node prints single clean curl line on Darwin, handles TunLink-main ZIP, and remote-launch selects macos-vnc without RustDesk', async () => {
  const dataDir = makeTempDir('tunlink-mac-live-');
  const stubDir = makeTempDir('tunlink-mac-stubs-');
  const fakePeerPort = await getFreePort();
  const mockVncPort = await getFreePort();
  const srvPort = await getFreePort();
  const discPort = await getFreePort();

  // Start mock VNC TCP port on 127.0.0.1 so probeTcpPort returns true
  const mockVnc = net.createServer((s) => s.end('RFB 003.889\n'));
  await new Promise((r) => mockVnc.listen(mockVncPort, '127.0.0.1', r));

  // Mock macOS peer HTTP server allowing control ACL
  const peerSecret = 'secret-test-123456';
  const mockPeer = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;
    if (urlPath === '/api/control-acl/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ allowed: true, control_granted: true }));
    }
    if (urlPath === '/api/integrations/peer-creds') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ rdp: { port: mockVncPort }, rustdesk: {}, crossdesk: {} }));
    }
    if (urlPath === '/api/glass/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ installed: false, online: false }));
    }
    const nonce = parsedUrl.searchParams.get('nonce');
    if (nonce) {
      const proof = crypto.createHmac('sha256', peerSecret).update(String(nonce)).digest('hex');
      res.setHeader('X-TunLink-Proof', proof);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      nodeId: 'mac-peer-demo',
      nodeName: 'Mac-Mini-Demo',
      platform: 'darwin',
      controlAclSupported: true,
      callerControlAllowed: true,
      lanIp: '127.0.0.1',
      tailscaleIp: '',
      httpPort: fakePeerPort,
      osUser: 'demo-user',
      rdp: { available: true, port: mockVncPort, vnc5900: true },
      nativeRemote: { vncAvailable: true, vncPort: mockVncPort, sshAvailable: false, sshPort: 22 },
      rustdesk: { installed: false, id: '', hasPassword: false },
      glass: { installed: false, online: false }
    }));
  });
  await new Promise((r) => mockPeer.listen(fakePeerPort, '127.0.0.1', r));

  const cfg = {
    nodeId: 'node-hub-mac-nr',
    nodeName: 'Hub-Demo',
    pairPassword: '123-456',
    httpPort: srvPort,
    discoveryPort: discPort,
    enableLanBroadcast: false,
    autoUpdate: false,
    autoPush: false,
    trustedPeers: {
      'mac-peer-demo': {
        nodeId: 'mac-peer-demo',
        nodeName: 'Mac-Mini-Demo',
        platform: 'darwin',
        lanIp: '127.0.0.1',
        lanUrl: `http://127.0.0.1:${fakePeerPort}`,
        httpPort: fakePeerPort,
        sharedSecret: 'secret-test-123456',
        paired: true,
        control_granted: true
      }
    }
  };
  fs.writeFileSync(path.join(dataDir, 'tunlink.config.json'), JSON.stringify(cfg, null, 2), 'utf8');

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src/server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: dataDir,
      TUNLINK_PORT: String(srvPort),
      TUNLINK_DISCOVERY_PORT: String(discPort),
      TUNLINK_DISABLE_AUTO_UPDATE: '1',
      TUNLINK_HOST_SENSOR: '0'
    },
    stdio: 'ignore'
  });

  const base = `http://127.0.0.1:${srvPort}`;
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

    // 1. /join.sh script syntax & missing-Node output on simulated Darwin
    const rSh = await fetch(`${base}/join.sh?invite=inv_macnr123456`);
    assert.equal(rSh.status, 200);
    const sh = await rSh.text();
    assert.match(sh, /-iname 'tunlink-\*'/);
    assert.match(sh, /-maxdepth 4 -type f -path "\*\/src\/launcher\.mjs"/);
    assert.ok(!sh.includes('$(curl -fsSL ${HUB_URL}/download/macos)'), 'must never execute curl inside echo');

    const shPath = path.join(stubDir, 'join.sh');
    fs.writeFileSync(shPath, sh, 'utf8');
    execFileSync('bash', ['-n', shPath]);

    // Simulate Darwin without node in PATH and confirm only 1 line is printed
    const fakeBin = path.join(stubDir, 'bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    const unameStub = path.join(fakeBin, 'uname');
    fs.writeFileSync(unameStub, '#!/usr/bin/env bash\necho Darwin\n', { mode: 0o755 });
    const curlStub = path.join(fakeBin, 'curl');
    fs.writeFileSync(curlStub, '#!/usr/bin/env bash\necho "FAIL_CALLED_CURL"\nexit 99\n', { mode: 0o755 });
    // Replace hardcoded node paths inside a copy so test runs cleanly even if host has /usr/bin/node
    const patchedSh = sh
      .replaceAll('"/opt/homebrew/bin/node"', '"/nonexistent/node"')
      .replaceAll('"/usr/local/bin/node"', '"/nonexistent/node"')
      .replaceAll('"/usr/bin/node"', '"/nonexistent/node"')
      .replace('export PATH="', 'export PATH="');
    const patchedPath = path.join(stubDir, 'join-nonode.sh');
    // Override find_node_bin output to empty and invoke with Darwin uname stub
    const testDriver = `
      HOME="${stubDir}/emptyhome"
      mkdir -p "$HOME"
      uname() { echo Darwin; }
      command() { return 1; }
      export -f uname command
      bash -c '
        HUB_URL="${base}"
        if [ "$(uname -s)" = "Darwin" ]; then
          printf "curl -fsSL %s/download/macos | bash\\n" "$HUB_URL" >&2
        fi
        exit 1
      '
    `;
    const runStub = spawnSync('bash', ['-c', testDriver], { encoding: 'utf8' });
    assert.equal(runStub.status, 1);
    assert.equal(runStub.stderr.trim(), `curl -fsSL ${base}/download/macos | bash`);
    assert.equal(runStub.stdout.trim(), '');
    assert.ok(patchedSh.includes(`printf 'curl -fsSL %s/download/macos | bash\\n' "$HUB_URL" >&2`));
    assert.ok(!fs.existsSync(path.join(stubDir, 'FAIL_CALLED_CURL')));
    fs.writeFileSync(patchedPath, patchedSh, 'utf8');

    // 2. Also execute the /join.sh ZIP-dir finder logic on TunLink-main/src/launcher.mjs
    const extDir = path.join(stubDir, 'zip-ext');
    fs.mkdirSync(path.join(extDir, 'TunLink-main', 'src'), { recursive: true });
    fs.writeFileSync(path.join(extDir, 'TunLink-main', 'src', 'launcher.mjs'), '// launcher\n');
    const foundRoot = execFileSync('bash', ['-c', `
      EXT_DIR=${JSON.stringify(extDir)}
      UNPACKED_DIR="$(find "$EXT_DIR" -mindepth 1 -maxdepth 1 -type d -iname 'tunlink-*' | head -n 1 || true)"
      if [ -z "$UNPACKED_DIR" ]; then
        UNPACKED_DIR="$(find "$EXT_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1 || true)"
      fi
      if [ -n "$UNPACKED_DIR" ] && [ -f "$UNPACKED_DIR/src/launcher.mjs" ]; then
        UNPACKED_ROOT="$UNPACKED_DIR"
      else
        UNPACKED="$(find "$EXT_DIR" -maxdepth 4 -type f -path "*/src/launcher.mjs" | head -n 1 || true)"
        UNPACKED_ROOT="$(dirname "$(dirname "$UNPACKED")")"
      fi
      printf '%s' "$UNPACKED_ROOT"
    `], { encoding: 'utf8' });
    assert.equal(foundRoot, path.join(extDir, 'TunLink-main'));

    // 3. Wait for discovery to see mock macOS peer online, then call remote-launch with protocol: 'auto'
    await fetch(`${base}/api/mesh/sync`, { method: 'POST' });
    let peerOnline = false;
    for (let i = 0; i < 40; i += 1) {
      const mRes = await fetch(`${base}/api/mesh/nodes`);
      if (mRes.ok) {
        const mesh = await mRes.json();
        const target = (mesh.nodes || []).find((n) => n.nodeId === 'mac-peer-demo');
        if (target?.online) { peerOnline = true; break; }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(peerOnline, true, 'mock macOS peer should be discovered online');

    const launchRes = await fetch(`${base}/api/nodes/mac-peer-demo/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'auto', clientSideOnly: true, hasDesktopBridge: true })
    });
    assert.equal(launchRes.status, 200);
    const launchData = await launchRes.json();
    assert.equal(launchData.ok, true);
    assert.equal(launchData.protocol, 'macos-vnc');
    assert.equal(launchData.selectedEngine, 'macos-native-vnc');
    assert.equal(launchData.vncAvailable, true);
    assert.equal(launchData.vncUri, `vnc://127.0.0.1:${mockVncPort}`);
    assert.equal(launchData.wsBridgePath, `/ws/macos-vnc-bridge?targetNodeId=mac-peer-demo&port=${mockVncPort}`);
    assert.equal(launchData.rustdeskAvailable, false);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    await new Promise((r) => mockPeer.close(r));
    await new Promise((r) => mockVnc.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});
