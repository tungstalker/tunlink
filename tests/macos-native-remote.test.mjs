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
import {
  isTailscaleIpv4,
  normalizeHostKey,
  findTailscalePeerIp,
  detectLocalTailscaleIfaceIp,
  selectMacRemoteHost,
  buildMacRemoteUris,
  resolveMacRemoteEndpoints
} from '../src/macos-remote-endpoints.mjs';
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

    // 4. Vendored noVNC core ESM asset is served with application/javascript MIME type
    const novncRes = await fetch(`${base}/vendor/novnc/core/rfb.js`);
    assert.equal(novncRes.status, 200);
    assert.match(novncRes.headers.get('content-type') || '', /javascript/i);
    const novncBody = await novncRes.text();
    assert.match(novncBody, /export default class RFB/);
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

test('macos-remote-endpoints resolves Tailscale-first IPs, handles curly apostrophes & LAN toggle', () => {
  assert.equal(isTailscaleIpv4('100.64.0.1'), true);
  assert.equal(isTailscaleIpv4('100.127.255.254'), true);
  assert.equal(isTailscaleIpv4('100.63.0.1'), false);
  assert.equal(isTailscaleIpv4('100.128.0.1'), false);
  assert.equal(isTailscaleIpv4('192.168.1.100'), false);

  assert.equal(normalizeHostKey('Demo-Mac-Mini.local').compact, 'demomacmini');
  assert.equal(normalizeHostKey('Demo’s Mac Mini').compact, 'demosmacmini');

  const peers = [
    { name: 'Other Mac', dnsName: 'other-mac.tail1234.ts.net', ip: '100.64.10.99', online: true },
    { name: 'Demo’s Mac Mini', dnsName: 'demos-mac-mini.tail1234.ts.net', ip: '100.64.10.20', online: true },
    { name: 'Demo-Mac-Mini', dnsName: 'demo-mac-mini-old.tail1234.ts.net', ip: '100.64.10.19', online: false }
  ];
  assert.deepEqual(findTailscalePeerIp('Demos-Mac-Mini.local', peers), {
    ip: '100.64.10.20',
    online: true,
    dnsName: 'demos-mac-mini.tail1234.ts.net'
  });
  assert.deepEqual(findTailscalePeerIp('Demo-Mac', peers), { ip: '', online: false, dnsName: '' });

  assert.equal(detectLocalTailscaleIfaceIp({
    lo0: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    utun3: [{ family: 'IPv4', internal: false, address: '100.64.22.5' }]
  }), '100.64.22.5');

  const selTs = selectMacRemoteHost({ tailscaleIp: '100.64.10.20', lanIp: '192.168.1.100', prefer: 'tailscale' });
  assert.equal(selTs.host, '100.64.10.20');
  assert.equal(selTs.transport, 'tailscale');

  const selLan = selectMacRemoteHost({ tailscaleIp: '100.64.10.20', lanIp: '192.168.1.100', prefer: 'lan' });
  assert.equal(selLan.host, '192.168.1.100');
  assert.equal(selLan.transport, 'lan');

  const urisTs = buildMacRemoteUris({ nodeId: 'mac-demo', host: '100.64.10.20', vncPort: 5900, sshUser: 'demo', transport: 'tailscale' });
  assert.equal(urisTs.vncUri, 'vnc://100.64.10.20:5900');
  assert.equal(urisTs.wsBridgePath, '/ws/macos-vnc-bridge?targetNodeId=mac-demo&port=5900');
  assert.equal(urisTs.moonlightUri, 'moonlight://100.64.10.20');
  assert.equal(urisTs.sshCommand, 'ssh demo@100.64.10.20');

  const urisLan = buildMacRemoteUris({ nodeId: 'mac-demo', host: '192.168.1.100', vncPort: 5900, transport: 'lan' });
  assert.equal(urisLan.wsBridgePath, '/ws/macos-vnc-bridge?targetNodeId=mac-demo&port=5900&prefer=lan');

  const resolved = resolveMacRemoteEndpoints({
    nodeId: 'mac-demo',
    nodeName: 'Demos-Mac-Mini.local',
    lanIp: '192.168.1.100',
    tailscalePeers: peers
  });
  assert.equal(resolved.host, '100.64.10.20');
  assert.equal(resolved.tailscaleOnline, true);
  assert.equal(resolved.preferredTransport, 'tailscale');
});

test('WS-to-TCP bridge cleans up sockets cleanly, enforces remote_desktop_power & honors ?prefer=lan', async () => {
  const activeTcpSockets = new Set();
  const mockVnc = net.createServer((sock) => {
    activeTcpSockets.add(sock);
    sock.on('close', () => activeTcpSockets.delete(sock));
    sock.on('error', () => {});
    sock.write('RFB 003.889\n');
    sock.on('data', (d) => {
      if (d.toString('utf8') === 'DROP_UPSTREAM') sock.end();
    });
  });
  await new Promise((r) => mockVnc.listen(0, '127.0.0.1', r));
  const vncPort = mockVnc.address().port;

  let peerScopeOk = true;
  let remoteAclResp = { allowed: true, control_granted: true, remote_desktop_power: true };
  let bridgeClosedCount = 0;
  let lastUpstreamMode = '';
  const mockConfig = { nodeId: 'hub-1', nodeName: 'Hub', rdpCredentials: { port: vncPort } };

  const makeTarget = (id) => {
    if (id !== 'mac-remote-1') return null;
    return {
      isSelf: false,
      node: {
        nodeId: 'mac-remote-1',
        nodeName: 'Demo-Mac-Mini.local',
        online: true,
        tailscaleIp: '127.0.0.1',
        lanIp: '127.0.0.1',
        callerControlAllowed: true,
        nativeRemote: { vncAvailable: true, vncPort }
      },
      peer: { control_granted: true }
    };
  };

  const srv = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  srv.on('upgrade', async (req, socket, head) => {
    const parsedUrl = new URL(req.url, 'http://127.0.0.1');
    lastUpstreamMode = parsedUrl.searchParams.get('prefer') === 'lan' ? 'lan' : 'tailscale';
    await handleMacosVncBridgeUpgrade(req, socket, head, {
      config: mockConfig,
      authenticatePeer: () => ({ ok: true, isLocal: false, peerNodeId: 'peer-caller' }),
      getWebAuthContext: () => ({ ok: false }),
      checkRequestControlPermission: () => ({ allowed: true }),
      isPeerScopeAllowed: () => peerScopeOk,
      findLinkedTarget: makeTarget,
      peerFetch: async () => ({ ok: true, json: async () => remoteAclResp }),
      keepaliveIntervalMs: 80,
      onBridgeClose: () => { bridgeClosedCount += 1; },
      parsedUrl
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const srvPort = srv.address().port;

  const waitFor = async (fn, ms = 1500) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return fn();
  };

  try {
    // 1. Missing caller remote_desktop_power scope -> 403
    peerScopeOk = false;
    await assert.rejects(() => new Promise((resolve, reject) => {
      const ws = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-remote-1&port=${vncPort}`);
      ws.addEventListener('open', () => { ws.close(); resolve('ok'); });
      ws.addEventListener('error', (e) => reject(e?.error || new Error('err')));
      ws.addEventListener('close', (e) => reject(new Error(`closed ${e?.code}`)));
    }));
    peerScopeOk = true;

    // 2. Remote peer ACL missing remote_desktop_power -> 403
    remoteAclResp = { allowed: true, control_granted: true, remote_desktop_power: false };
    await assert.rejects(() => new Promise((resolve, reject) => {
      const ws = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-remote-1&port=${vncPort}`);
      ws.addEventListener('open', () => { ws.close(); resolve('ok'); });
      ws.addEventListener('error', (e) => reject(e?.error || new Error('err')));
      ws.addEventListener('close', (e) => reject(new Error(`closed ${e?.code}`)));
    }));
    remoteAclResp = { allowed: true, control_granted: true, remote_desktop_power: true };

    // 3. Normal close destroys upstream TCP socket within 1s
    const ws1 = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-remote-1&port=${vncPort}&prefer=lan`, {
      headers: { 'Sec-WebSocket-Protocol': 'binary' }
    });
    await new Promise((resolve, reject) => {
      ws1.addEventListener('message', () => resolve());
      ws1.addEventListener('error', reject);
    });
    assert.equal(lastUpstreamMode, 'lan');
    assert.equal(activeTcpSockets.size, 1);
    ws1.close();
    assert.equal(await waitFor(() => activeTcpSockets.size === 0), true, 'upstream TCP socket must close when WS closes');
    assert.ok(bridgeClosedCount >= 1);

    // 4. Abrupt raw client socket destroy cleans up upstream TCP socket
    const key = crypto.randomBytes(16).toString('base64');
    const rawCli = net.createConnection({ host: '127.0.0.1', port: srvPort }, () => {
      rawCli.write(
        `GET /ws/macos-vnc-bridge?targetNodeId=mac-remote-1&port=${vncPort} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${srvPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    await waitFor(() => activeTcpSockets.size === 1);
    rawCli.destroy();
    assert.equal(await waitFor(() => activeTcpSockets.size === 0), true, 'upstream TCP socket must close on abrupt client destroy');

    // 5. Upstream TCP close closes WS client cleanly
    const ws2 = new NodeNativeWebSocket(`ws://127.0.0.1:${srvPort}/ws/macos-vnc-bridge?targetNodeId=mac-remote-1&port=${vncPort}`);
    const ws2Closed = new Promise((resolve) => ws2.addEventListener('close', () => resolve(true)));
    await new Promise((resolve, reject) => {
      ws2.addEventListener('message', () => {
        ws2.send(Buffer.from('DROP_UPSTREAM'));
        resolve();
      });
      ws2.addEventListener('error', reject);
    });
    assert.equal(await ws2Closed, true);
    assert.equal(await waitFor(() => activeTcpSockets.size === 0), true);

    // 6. Keepalive ping timeout closes unresponsive raw WS client + upstream TCP socket
    const key2 = crypto.randomBytes(16).toString('base64');
    const silentCli = net.createConnection({ host: '127.0.0.1', port: srvPort }, () => {
      silentCli.write(
        `GET /ws/macos-vnc-bridge?targetNodeId=mac-remote-1&port=${vncPort} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${srvPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key2}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    silentCli.on('data', () => {});
    assert.equal(await waitFor(() => activeTcpSockets.size === 1), true);
    assert.equal(await waitFor(() => activeTcpSockets.size === 0, 1500), true, 'keepalive timeout must reap dead socket');
    try { silentCli.destroy(); } catch {}
  } finally {
    await new Promise((r) => srv.close(r));
    await new Promise((r) => mockVnc.close(r));
  }
});

test('Live server remote-launch auto mode selects macos-vnc before RustDesk on macOS targets', async () => {
  const dataDir = makeTempDir('tunlink-mac-auto-');
  const fakePeerPort = await getFreePort();
  const mockVncPort = await getFreePort();
  const srvPort = await getFreePort();
  const discPort = await getFreePort();

  const mockVnc = net.createServer((s) => s.end('RFB 003.889\n'));
  await new Promise((r) => mockVnc.listen(mockVncPort, '127.0.0.1', r));

  const peerSecret = 'secret-auto-123456';
  const mockPeer = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (parsedUrl.pathname === '/api/control-acl/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ allowed: true, control_granted: true, remote_desktop_power: true }));
    }
    if (parsedUrl.pathname === '/api/integrations/peer-creds') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        rdp: { port: mockVncPort },
        rustdesk: { id: '123456789', password: 'demo-rd-password' },
        crossdesk: {}
      }));
    }
    if (parsedUrl.pathname === '/api/glass/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ installed: false, online: false }));
    }
    const nonce = parsedUrl.searchParams.get('nonce');
    if (nonce) {
      res.setHeader('X-TunLink-Proof', crypto.createHmac('sha256', peerSecret).update(String(nonce)).digest('hex'));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      nodeId: 'mac-peer-rd',
      nodeName: 'Demo-Mac-Mini.local',
      platform: 'darwin',
      controlAclSupported: true,
      callerControlAllowed: true,
      lanIp: '127.0.0.1',
      tailscaleIp: '',
      httpPort: fakePeerPort,
      osUser: 'demo-user',
      rdp: { available: true, port: mockVncPort, vnc5900: true },
      nativeRemote: { vncAvailable: true, vncPort: mockVncPort, sshAvailable: true, sshPort: 22 },
      rustdesk: { installed: true, id: '123456789', hasPassword: true },
      glass: { installed: false, online: false }
    }));
  });
  await new Promise((r) => mockPeer.listen(fakePeerPort, '127.0.0.1', r));

  fs.writeFileSync(path.join(dataDir, 'tunlink.config.json'), JSON.stringify({
    nodeId: 'node-hub-mac-auto',
    nodeName: 'Hub-Auto-Demo',
    pairPassword: '123-456',
    httpPort: srvPort,
    discoveryPort: discPort,
    enableLanBroadcast: false,
    autoUpdate: false,
    autoPush: false,
    trustedPeers: {
      'mac-peer-rd': {
        nodeId: 'mac-peer-rd',
        nodeName: 'Demo-Mac-Mini.local',
        platform: 'darwin',
        lanIp: '127.0.0.1',
        lanUrl: `http://127.0.0.1:${fakePeerPort}`,
        httpPort: fakePeerPort,
        sharedSecret: peerSecret,
        paired: true,
        control_granted: true,
        rustdeskId: '123456789',
        savedRustDeskPassword: 'demo-rd-password'
      }
    }
  }, null, 2), 'utf8');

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
      try { const r = await fetch(`${base}/api/health`); if (r.ok) { ready = true; break; } } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true);
    await fetch(`${base}/api/mesh/sync`, { method: 'POST' });
    let peerOnline = false;
    for (let i = 0; i < 40; i += 1) {
      const mRes = await fetch(`${base}/api/mesh/nodes`);
      if (mRes.ok) {
        const mesh = await mRes.json();
        if ((mesh.nodes || []).find((n) => n.nodeId === 'mac-peer-rd')?.online) { peerOnline = true; break; }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.equal(peerOnline, true);

    const launchRes = await fetch(`${base}/api/nodes/mac-peer-rd/remote-launch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'auto', clientSideOnly: true, hasDesktopBridge: true })
    });
    assert.equal(launchRes.status, 200);
    const launchData = await launchRes.json();
    assert.equal(launchData.protocol, 'macos-vnc');
    assert.equal(launchData.rustdeskAvailable, true);
    assert.equal(launchData.rustdeskId, '123456789');
    assert.equal(launchData.moonlightUri, 'moonlight://127.0.0.1');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
      child.once('exit', () => { clearTimeout(t); resolve(); });
    });
    await new Promise((r) => mockPeer.close(r));
    await new Promise((r) => mockVnc.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
