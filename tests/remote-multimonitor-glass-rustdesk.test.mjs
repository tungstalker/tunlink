import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { parseXrandrMonitors, resolveMonitorRect, parseMutterMonitorsState } from '../src/control.mjs';
import {
  sanitizeSwarmMemberSnapshot,
  normalizeKnownPeerRecord,
  hydrateHubSiblingNode
} from '../src/topology-sync.mjs';
import { WaylandRdpBridge } from '../src/wayland-rdp-bridge.mjs';
import http from 'node:http';
import net from 'node:net';
import {
  buildGlassLinuxSystemdUnit,
  findGlassBinary,
  inspectLinuxGlassSockets,
  detectGlass,
  ensureGlassServiceHealed,
  probeGlassHttpEndpoint,
  createGlassRemoteMagicLink
} from '../src/glass-sidecar.mjs';
import {
  launchRustDeskConnect,
  linuxGuiEnv,
  buildLinuxRdpLaunchArgs,
  buildRdpFileContent
} from '../src/integrations.mjs';
import { handleTcpTunnelUpgrade, openLocalTcpOverWsTunnel } from '../src/tcp-tunnel.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('parseXrandrMonitors parses dual monitors and resolveMonitorRect handles primary/all/id', () => {
  const sample = [
    'Monitors: 2',
    ' 0: +*DP-0 1920/527x1080/296+0+0  DP-0',
    ' 1: +HDMI-0 1920/527x1080/296+1920+0  HDMI-0'
  ].join('\n');

  const monitors = parseXrandrMonitors(sample);
  assert.equal(monitors.length, 2);
  assert.deepEqual(monitors[0], {
    id: '0',
    index: 0,
    name: 'DP-0',
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    primary: true
  });
  assert.deepEqual(monitors[1], {
    id: '1',
    index: 1,
    name: 'HDMI-0',
    x: 1920,
    y: 0,
    width: 1920,
    height: 1080,
    primary: false
  });

  assert.deepEqual(resolveMonitorRect(monitors, 'primary'), {
    id: '0', name: 'DP-0', x: 0, y: 0, width: 1920, height: 1080
  });
  assert.equal(resolveMonitorRect(monitors, 'all'), null);
  assert.equal(resolveMonitorRect(monitors, ''), null);
  assert.deepEqual(resolveMonitorRect(monitors, '1'), {
    id: '1', name: 'HDMI-0', x: 1920, y: 0, width: 1920, height: 1080
  });
  assert.deepEqual(resolveMonitorRect(monitors, 'HDMI-0'), {
    id: '1', name: 'HDMI-0', x: 1920, y: 0, width: 1920, height: 1080
  });
});

test('WaylandRdpBridge.sendInput offsets coordinates using monitorRect', async () => {
  const calls = [];
  const bridge = new WaylandRdpBridge({
    execFileFn: async (bin, args) => {
      calls.push({ bin, args });
      return { stdout: '', stderr: '' };
    }
  });
  bridge.sessions.set('local', {
    key: 'local',
    width: 3840,
    height: 1080,
    env: { DISPLAY: ':99' },
    xvfb: { killed: false, exitCode: null, signalCode: null },
    rdp: { killed: false, exitCode: null, signalCode: null },
    lastUsedAt: Date.now()
  });

  await bridge.sendInput({ key: 'local' }, {
    cmd: 'click',
    nx: 0.5,
    ny: 0.25,
    button: 'left',
    monitorRect: { x: 1920, y: 0, width: 1920, height: 1080 }
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, 'xdotool');
  assert.deepEqual(calls[0].args, ['mousemove', '2880', '270', 'click', '1']);
});

test('findGlassBinary checks ~/.glass/bin/glass and ~/.local/bin/glass; systemd unit omits service-run', async () => {
  const b1 = await findGlassBinary({
    platform: 'linux',
    homeDir: '/home/tun',
    fsMod: { existsSync: (p) => p === '/home/tun/.glass/bin/glass' },
    execFileFn: async () => { throw new Error('not found'); }
  });
  assert.equal(b1, '/home/tun/.glass/bin/glass');

  const b2 = await findGlassBinary({
    platform: 'linux',
    homeDir: '/home/tun',
    fsMod: { existsSync: (p) => p === '/home/tun/.local/bin/glass' },
    execFileFn: async () => { throw new Error('not found'); }
  });
  assert.equal(b2, '/home/tun/.local/bin/glass');

  const unit = buildGlassLinuxSystemdUnit({ binPath: '/home/tun/.glass/bin/glass', hasNvidiaGpu: true });
  assert.match(unit, /ExecStart=\/home\/tun\/\.glass\/bin\/glass\b/);
  assert.ok(!unit.includes('service-run'));
  assert.match(unit, /Environment=PATH=\/home\/tun\/\.glass\/bin:/);
});

test('detectGlass parses nested status JSON and reports loopbackOnly diagnostics from ss -tlnp', async () => {
  const ssLoopback = [
    'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
    'LISTEN 0      128    127.0.0.1:8080     0.0.0.0:*         users:(("glass",pid=4242,fd=7))'
  ].join('\n');

  const sock = await inspectLinuxGlassSockets({
    execFileFn: async () => ({ stdout: ssLoopback, stderr: '' })
  });
  assert.equal(sock.loopbackOnly, true);
  assert.deepEqual(sock.ports, [8080]);
  assert.deepEqual(sock.bindAddrs, ['127.0.0.1']);

  const det = await detectGlass({
    platform: 'linux',
    homeDir: '/home/tun',
    lanIp: '192.168.1.10',
    tailscaleIp: '100.64.0.5',
    force: true,
    fsMod: { existsSync: (p) => p === '/home/tun/.glass/bin/glass' },
    checkPortFn: async () => false,
    execFileFn: async (bin, args) => {
      if (bin === 'ss') return { stdout: ssLoopback, stderr: '' };
      if (bin === '/home/tun/.glass/bin/glass' && args[0] === 'status') {
        return {
          stdout: JSON.stringify({
            remote_ready: false,
            status: { running: true, http_port: 8080 }
          }),
          stderr: ''
        };
      }
      throw new Error(`unexpected ${bin}`);
    }
  });
  assert.equal(det.installed, true);
  assert.equal(det.online, true);
  assert.equal(det.loopbackOnly, true);
  assert.equal(det.port, 8080);
  assert.match(det.diagnostic, /127\.0\.0\.1/);
});

test('launchRustDeskConnect throws RUSTDESK_NOT_INSTALLED when missing and returns verified pid when alive', async () => {
  await assert.rejects(
    () => launchRustDeskConnect({
      targetId: '1727832340',
      findBinFn: async () => ''
    }),
    (err) => err && err.code === 'RUSTDESK_NOT_INSTALLED'
  );

  const fakeChild = new EventEmitter();
  fakeChild.pid = 45678;
  fakeChild.exitCode = null;
  fakeChild.stderr = new EventEmitter();
  fakeChild.unref = () => {};

  const res = await launchRustDeskConnect({
    targetId: '1727832340',
    password: 'secret',
    findBinFn: async () => '/usr/bin/rustdesk',
    spawnFn: () => fakeChild,
    healthCheckMs: 120
  });
  assert.equal(res.ok, true);
  assert.equal(res.verified, true);
  assert.equal(res.pid, 45678);
});

test('UI/server/GTK wiring includes monitor switcher, zoom/pan, Glass status, and verified RustDesk launch', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'public/style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  const gtkPy = fs.readFileSync(path.join(ROOT, 'desktop/linux/tunlink-desktop-gtk.py'), 'utf8');

  // Monitor switcher & zoom/pan UI
  assert.match(html, /id="remote-monitor"/);
  assert.match(html, /id="btn-remote-zoom-out"/);
  assert.match(html, /id="remote-zoom-label"/);
  assert.match(html, /id="btn-remote-zoom-in"/);
  assert.match(html, /id="btn-remote-zoom-reset"/);
  assert.match(css, /\.remote-zoom-group/);
  assert.match(css, /\.remote-stage\.is-zoomed/);

  // Fallback toast 2-button wiring
  assert.match(appJs, /data-install-rd-node/);
  assert.match(appJs, /data-fallback-web-node/);
  assert.match(appJs, /launchClientSideRustDeskVerified/);
  assert.match(appJs, /\/api\/local\/launch-rustdesk/);

  // Server endpoints
  assert.match(serverMjs, /\bfindRustDeskBinary\b[\s\S]*from '\.\/integrations\.mjs'/);
  assert.match(serverMjs, /pathname === '\/api\/local\/launch-rustdesk'/);
  assert.match(serverMjs, /pathname === '\/api\/mesh\/remote\/monitors'/);
  assert.match(serverMjs, /pathname === '\/api\/remote\/monitors'/);
  assert.match(serverMjs, /pathname === '\/api\/glass\/status'/);
  assert.match(serverMjs, /X-Screen-Monitor-Rect/);

  // GTK async Promise bridge
  assert.match(gtkPy, /__onDesktopLaunchRustDeskResult/);
  assert.match(gtkPy, /launch_native_rustdesk/);

  // Cross-subnet TCP tunnel & client-side Glass/RDP/RustDesk wiring
  assert.match(serverMjs, /pathname === '\/ws\/remote-tcp-tunnel'/);
  assert.match(serverMjs, /pathname === '\/api\/local\/launch-glass'/);
  assert.match(serverMjs, /!clientSideOnly && directHost && await probeTcpPort\(directHost, 21118/);
  assert.match(serverMjs, /target:\s*rdId\s*\|\|\s*directHost/);
  assert.match(appJs, /async function openClientSideGlassVerified\(/);
  assert.match(appJs, /\/api\/local\/launch-glass/);
  assert.match(appJs, /targetNodeId:\s*nodeId/);
  assert.match(appJs, /!node\.isSelf && !node\.viaHub && node\.online && node\.canControl === false/);
});

test('handleTcpTunnelUpgrade + openLocalTcpOverWsTunnel echoes binary TCP frames and rejects unauthorized upgrade', async () => {
  const echoServer = net.createServer((sock) => {
    sock.on('data', (chunk) => sock.write(chunk));
  });
  await new Promise((r) => echoServer.listen(0, '127.0.0.1', r));
  const echoPort = echoServer.address().port;

  const hubServer = http.createServer();
  hubServer.on('upgrade', (req, socket, head) => {
    if (req.headers['x-test-auth'] !== 'ok') {
      socket.write('HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nForbidden');
      socket.destroy();
      return;
    }
    handleTcpTunnelUpgrade(req, socket, head, { host: '127.0.0.1', port: echoPort });
  });
  await new Promise((r) => hubServer.listen(0, '127.0.0.1', r));
  const hubPort = hubServer.address().port;
  const wsUrl = `ws://127.0.0.1:${hubPort}/ws/remote-tcp-tunnel`;

  let tunnel = null;
  try {
    await assert.rejects(
      () => openLocalTcpOverWsTunnel({ wsUrl, headers: { 'x-test-auth': 'bad' }, connectTimeoutMs: 2000 }),
      /403|từ chối|Unexpected/i
    );

    tunnel = await openLocalTcpOverWsTunnel({
      wsUrl,
      headers: { 'x-test-auth': 'ok' },
      connectTimeoutMs: 2000,
      idleTimeoutMs: 5000
    });

    const echoed = await new Promise((resolve, reject) => {
      const c = net.createConnection({ host: tunnel.host, port: tunnel.port });
      const payload = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x41, 0x42, 0x43]);
      let got = Buffer.alloc(0);
      c.once('error', reject);
      c.once('connect', () => c.write(payload));
      c.on('data', (chunk) => {
        got = Buffer.concat([got, chunk]);
        if (got.length >= payload.length) {
          c.end();
          resolve(got);
        }
      });
    });
    assert.deepEqual(echoed, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x41, 0x42, 0x43]));
  } finally {
    try { tunnel?.close(); } catch {}
    echoServer.close();
    hubServer.close();
  }
});

test('ensureGlassServiceHealed repairs legacy service-run unit and detectGlass uses http:// for port 8080', async () => {
  const files = new Map([
    ['/home/u/.glass/bin/glass', 'bin'],
    ['/home/u/.config/systemd/user/glass.service', '[Service]\nExecStart=/home/u/.glass/bin/glass service-run\n']
  ]);
  const cmds = [];
  const fakeFs = {
    existsSync: (p) => files.has(p),
    readFileSync: (p) => files.get(p) || '',
    mkdirSync: () => {},
    writeFileSync: (p, content) => files.set(p, content)
  };
  const fakeExec = async (bin, args) => {
    cmds.push([bin, ...args]);
    if (bin === 'systemctl' && args.includes('is-active')) {
      return { stdout: files.get('/home/u/.config/systemd/user/glass.service').includes('service-run') ? 'activating\n' : 'active\n' };
    }
    return { stdout: '', stderr: '' };
  };

  const healed = await ensureGlassServiceHealed({
    platform: 'linux',
    homeDir: '/home/u',
    fsMod: fakeFs,
    execFileFn: fakeExec,
    waitMs: 0
  });
  assert.equal(healed.ok, true);
  assert.equal(healed.healed, true);
  const newUnit = files.get('/home/u/.config/systemd/user/glass.service');
  assert.ok(!newUnit.includes('service-run'));
  assert.match(newUnit, /ExecStart=\/home\/u\/\.glass\/bin\/glass --bind 0\.0\.0\.0 --http-port 8080/);
  assert.ok(cmds.some((c) => c[0] === 'systemctl' && c.includes('daemon-reload')));

  const det = await detectGlass({
    platform: 'linux',
    homeDir: '/home/u',
    lanIp: '192.168.34.161',
    tailscaleIp: '',
    force: true,
    fsMod: { existsSync: (p) => p === '/home/u/.glass/bin/glass' },
    checkPortFn: async (port) => port === 8080,
    execFileFn: async (bin, args) => {
      if (bin === 'ss') return { stdout: 'LISTEN 0 128 0.0.0.0:8080 0.0.0.0:* users:(("glass",pid=1,fd=5))', stderr: '' };
      if (bin === '/home/u/.glass/bin/glass' && args[0] === 'status') {
        return { stdout: JSON.stringify({ running: true, status: { running: true, url: 'http://localhost:8080/' } }), stderr: '' };
      }
      throw new Error(`unexpected ${bin}`);
    }
  });
  assert.equal(det.url, 'http://192.168.34.161:8080/');
});

test('linuxGuiEnv populates DBUS_SESSION_BUS_ADDRESS and XDG_SESSION_TYPE', () => {
  const prevDbus = process.env.DBUS_SESSION_BUS_ADDRESS;
  const prevType = process.env.XDG_SESSION_TYPE;
  try {
    delete process.env.DBUS_SESSION_BUS_ADDRESS;
    delete process.env.XDG_SESSION_TYPE;
    const env = linuxGuiEnv();
    assert.ok(env.DISPLAY);
    assert.ok(env.XDG_SESSION_TYPE === 'wayland' || env.XDG_SESSION_TYPE === 'x11');
    if (fs.existsSync(`${env.XDG_RUNTIME_DIR}/bus`)) {
      assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${env.XDG_RUNTIME_DIR}/bus`);
    }
  } finally {
    if (prevDbus !== undefined) process.env.DBUS_SESSION_BUS_ADDRESS = prevDbus;
    if (prevType !== undefined) process.env.XDG_SESSION_TYPE = prevType;
  }
});

test('probeGlassHttpEndpoint validates real Glass HTML and rejects nginx 404', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/glass') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><meta name="glass-config" content="{}"></head><body>Glass</body></html>');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/html', Server: 'nginx/1.31.6' });
    res.end('<html><body>404 Not Found nginx</body></html>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const okRes = await probeGlassHttpEndpoint(`http://127.0.0.1:${port}/glass`, { timeoutMs: 1500 });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 200);

    const badRes = await probeGlassHttpEndpoint(`http://127.0.0.1:${port}/nginx`, { timeoutMs: 1500 });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 404);
    assert.equal(badRes.server, 'nginx/1.31.6');
  } finally {
    srv.close();
  }
});

test('detectGlass ignores port 8080 occupied by nginx and ensureGlassServiceHealed selects fallback port 8088', async () => {
  const ssNginx = [
    'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
    'LISTEN 0      511    0.0.0.0:8080       0.0.0.0:*         users:(("nginx",pid=111,fd=6))'
  ].join('\n');

  const det = await detectGlass({
    platform: 'linux',
    homeDir: '/home/u',
    lanIp: '192.168.34.191',
    force: true,
    fsMod: { existsSync: (p) => p === '/home/u/.glass/bin/glass' },
    checkPortFn: async (p) => p === 8080,
    execFileFn: async (bin, args) => {
      if (bin === 'ss') return { stdout: ssNginx, stderr: '' };
      if (bin === '/home/u/.glass/bin/glass' && args[0] === 'status') {
        return { stdout: JSON.stringify({ running: false, status: { running: false } }), stderr: '' };
      }
      throw new Error(`unexpected ${bin}`);
    }
  });
  assert.equal(det.installed, true);
  assert.equal(det.online, false);
  assert.match(det.diagnostic, /8080/);

  const files = new Map([
    ['/home/u/.glass/bin/glass', 'bin'],
    ['/home/u/.config/systemd/user/glass.service', '[Service]\nExecStart=/home/u/.glass/bin/glass --bind 0.0.0.0 --http-port 8080\n']
  ]);
  const healed = await ensureGlassServiceHealed({
    platform: 'linux',
    homeDir: '/home/u',
    fsMod: {
      existsSync: (p) => files.has(p),
      readFileSync: (p) => files.get(p) || '',
      mkdirSync: () => {},
      writeFileSync: (p, c) => files.set(p, c)
    },
    execFileFn: async (bin, args) => {
      if (bin === 'ss') return { stdout: ssNginx, stderr: '' };
      if (bin === 'systemctl' && args.includes('is-active')) {
        return { stdout: files.get('/home/u/.config/systemd/user/glass.service').includes('--http-port 8088') ? 'active\n' : 'failed\n' };
      }
      return { stdout: '', stderr: '' };
    },
    waitMs: 0
  });
  assert.equal(healed.ok, true);
  assert.equal(healed.healed, true);
  assert.equal(healed.httpPort, 8088);
  assert.match(files.get('/home/u/.config/systemd/user/glass.service'), /--http-port 8088/);
});

test('server.mjs and public/app.js wire GLASS_INVALID_RESPONSE and legacy desktop bridge guards', () => {
  const serverMjs = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  assert.match(serverMjs, /\bprobeGlassHttpEndpoint\b[\s\S]*from '\.\/glass-sidecar\.mjs'/);
  assert.match(serverMjs, /GLASS_INVALID_RESPONSE/);
  assert.match(appJs, /LEGACY_BRIDGE[\s\S]*RustDesk/);
  assert.match(appJs, /localDaemonError/);
  assert.match(appJs, /Trình duyệt đã chặn cửa sổ popup Glass Web/);
});

test('createGlassRemoteMagicLink parses JSON output and handles missing binary', async () => {
  const missing = await createGlassRemoteMagicLink({
    platform: 'linux',
    homeDir: '/home/u',
    fsMod: { existsSync: () => false },
    execFileFn: async () => { throw new Error('missing'); }
  });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Chưa cài Glass/);

  const seenArgs = [];
  const okRes = await createGlassRemoteMagicLink({
    duration: '12h',
    platform: 'linux',
    homeDir: '/home/u',
    fsMod: { existsSync: (p) => p === '/home/u/.glass/bin/glass' },
    execFileFn: async (bin, args) => {
      seenArgs.push([bin, ...args]);
      return {
        stdout: JSON.stringify({
          url: 'https://glassdesk.dev/app/#r=abc123&l=xyz789',
          link_expires: '2026-12-30T10:00:00Z',
          grant_secs: 43200,
          summary: '24h remote link'
        })
      };
    }
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.remoteWebRtc, true);
  assert.equal(okRes.url, 'https://glassdesk.dev/app/#r=abc123&l=xyz789');
  assert.deepEqual(seenArgs[0], ['/home/u/.glass/bin/glass', 'link', '--for', '12h', '--json']);
});

test('buildLinuxRdpLaunchArgs and buildRdpFileContent support multiMonitor, spanMonitors, fullscreen, and monitors', () => {
  const singleArgs = buildLinuxRdpLaunchArgs({ host: '192.168.1.5', username: 'tun', password: 'pw', targetName: 'PC' });
  assert.ok(singleArgs.includes('/dynamic-resolution'));
  assert.ok(!singleArgs.includes('/multimon'));
  assert.ok(!singleArgs.includes('+span'));

  const multiArgs = buildLinuxRdpLaunchArgs({
    host: '192.168.1.5',
    username: 'tun',
    password: 'pw',
    targetName: 'PC',
    multiMonitor: true,
    fitWidth: 1800,
    fitHeight: 1050,
    monitors: '0,1'
  });
  assert.ok(multiArgs.includes('+decorations'));
  assert.ok(multiArgs.includes('+workarea'));
  assert.ok(multiArgs.includes('/smart-sizing:1800x1050'));
  assert.ok(!multiArgs.includes('+f'));
  assert.ok(!multiArgs.includes('/f'));
  assert.ok(!multiArgs.includes('+span'));
  assert.ok(!multiArgs.includes('/dynamic-resolution'));

  const spanArgs = buildLinuxRdpLaunchArgs({
    host: '192.168.1.5',
    username: 'tun',
    password: 'pw',
    targetName: 'PC',
    spanMonitors: true,
    fitWidth: 1800,
    fitHeight: 1050
  });
  assert.ok(spanArgs.includes('+decorations'));
  assert.ok(spanArgs.includes('+workarea'));
  assert.ok(spanArgs.includes('/smart-sizing:1800x1050'));
  assert.ok(!spanArgs.includes('+f'));
  assert.ok(!spanArgs.includes('/f'));
  assert.ok(!spanArgs.includes('+span'));
  assert.ok(!spanArgs.includes('/dynamic-resolution'));

  const fitArgs = buildLinuxRdpLaunchArgs({
    host: '192.168.1.5',
    username: 'tun',
    password: 'pw',
    targetName: 'PC',
    smartSizing: true,
    fitWidth: 1800,
    fitHeight: 1050
  });
  assert.ok(fitArgs.includes('+decorations'));
  assert.ok(fitArgs.includes('+workarea'));
  assert.ok(fitArgs.includes('/smart-sizing:1800x1050'));
  assert.ok(!fitArgs.includes('+f'));
  assert.ok(!fitArgs.includes('/f'));
  assert.ok(!fitArgs.includes('+span'));
  assert.ok(!fitArgs.includes('/dynamic-resolution'));

  const fullArgs = buildLinuxRdpLaunchArgs({
    host: '192.168.1.5',
    username: 'tun',
    password: 'pw',
    targetName: 'PC',
    fullscreen: true,
    monitors: '1'
  });
  assert.ok(fullArgs.includes('+f'));
  assert.ok(fullArgs.includes('/monitors:1'));

  const rdpMulti = buildRdpFileContent({ host: '192.168.1.5', username: 'tun', multiMonitor: true });
  assert.match(rdpMulti, /use multimon:i:1/);
  const rdpSpan = buildRdpFileContent({ host: '192.168.1.5', username: 'tun', spanMonitors: true });
  assert.match(rdpSpan, /span monitors:i:1/);
});

test('v5.25.257 wires /api/glass/magic-link, GLASS_NEEDS_WEBRTC_OR_VPN, remoteWebRtcUrl, rdp-display-mode, and btn-open-rdp-multimon', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  assert.match(serverMjs, /pathname === '\/api\/glass\/magic-link'/);
  assert.match(serverMjs, /GLASS_NEEDS_WEBRTC_OR_VPN/);
  assert.match(serverMjs, /remoteWebRtcUrl/);
  assert.match(html, /id="rdp-display-mode"/);
  assert.match(html, /value="fit"/);
  assert.match(html, /id="btn-open-rdp-multimon"/);
  assert.match(html, /id="btn-open-rdp-span"/);
  assert.match(html, /id="btn-remote-rdp-multimon"/);
  assert.match(html, /id="btn-remote-rdp-span"/);
  assert.match(appJs, /remoteWebRtcUrl/);
  assert.match(appJs, /btn-open-rdp-multimon/);
  assert.match(appJs, /btn-open-rdp-span/);
  assert.match(appJs, /btn-remote-rdp-multimon/);
  assert.match(appJs, /btn-remote-rdp-span/);
  assert.match(appJs, /rdp-display-mode/);

  // v5.25.262 embedded RDP viewer + floating control bar + monitorsList forwarding
  const integrationsMjs = fs.readFileSync(path.join(ROOT, 'src/integrations.mjs'), 'utf8');
  const gtkPy = fs.readFileSync(path.join(ROOT, 'desktop/linux/tunlink-desktop-gtk.py'), 'utf8');
  const viewerPy = fs.readFileSync(path.join(ROOT, 'desktop/linux/tunlink-rdp-viewer.py'), 'utf8');
  assert.match(integrationsMjs, /tunlink-rdp-viewer\.py/);
  assert.match(gtkPy, /tunlink-rdp-viewer\.py/);
  assert.match(serverMjs, /monitorsList/);
  assert.match(appJs, /monitorsList/);
  assert.match(viewerPy, /compute_viewport_transform/);
  assert.match(viewerPy, /Tắt RDP/);
  assert.match(viewerPy, /Thoát Full/);
});

test('parseMutterMonitorsState and topology-sync preserve monitor count, names, and hot-plug updates', () => {
  const singleRaw = JSON.stringify({
    serial: 1,
    monitors: [{ id: '0', connector: 'eDP-1', displayName: 'Built-in display', isBuiltin: true, x: 0, y: 0, width: 1920, height: 1200, scale: 1, primary: true }]
  });
  const single = parseMutterMonitorsState(singleRaw);
  assert.equal(single.length, 1);
  assert.equal(single[0].displayName, 'Built-in display');
  assert.equal(single[0].connector, 'eDP-1');
  assert.equal(single[0].isBuiltin, true);

  const dualRaw = JSON.stringify({
    serial: 2,
    monitors: [
      { id: '0', connector: 'eDP-1', displayName: 'Built-in display', isBuiltin: true, x: 0, y: 0, width: 1920, height: 1200, scale: 1, primary: true },
      { id: '1', connector: 'DP-1', displayName: 'LG ULTRAGEAR', isBuiltin: false, x: 1920, y: 0, width: 2560, height: 1440, scale: 1, primary: false }
    ]
  });
  const dual = parseMutterMonitorsState(dualRaw);
  assert.equal(dual.length, 2);
  assert.equal(dual[1].displayName, 'LG ULTRAGEAR');
  assert.equal(dual[1].connector, 'DP-1');

  const snap = sanitizeSwarmMemberSnapshot({ nodeId: 'n1', nodeName: '3080', online: true, monitors: dual, monitorCount: 2 });
  assert.equal(snap.monitorCount, 2);
  assert.equal(snap.monitors.length, 2);
  assert.equal(snap.monitors[1].displayName, 'LG ULTRAGEAR');

  const kp = normalizeKnownPeerRecord(snap, 'n1');
  assert.equal(kp.monitorCount, 2);
  assert.equal(kp.monitors[0].displayName, 'Built-in display');

  const hydrated = hydrateHubSiblingNode('n1', kp, { activeSwarmId: 'sw', hubNodeId: 'hub', hubOnline: true });
  assert.equal(hydrated.monitorCount, 2);
  assert.equal(hydrated.monitors.length, 2);
  assert.equal(hydrated.monitors[1].connector, 'DP-1');
});

test('v5.25.263 wires /api/remote/monitors/select, /api/local/rdp-switch-monitor, and per-monitor UI helpers', () => {
  const serverMjs = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const viewerPy = fs.readFileSync(path.join(ROOT, 'desktop/linux/tunlink-rdp-viewer.py'), 'utf8');
  assert.match(serverMjs, /pathname === '\/api\/remote\/monitors\/select'/);
  assert.match(serverMjs, /pathname === '\/api\/mesh\/remote\/monitors\/select'/);
  assert.match(serverMjs, /pathname === '\/api\/local\/rdp-switch-monitor'/);
  assert.match(serverMjs, /setPrimaryDesktopMonitor/);
  assert.match(appJs, /function formatNodeMonitorsTag\(/);
  assert.match(appJs, /function renderPerMonitorRdpMenuItems\(/);
  assert.match(viewerPy, /\/api\/local\/rdp-switch-monitor/);
  assert.match(viewerPy, /short_monitor_label/);
});
