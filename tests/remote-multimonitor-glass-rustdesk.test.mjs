import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import { parseXrandrMonitors, resolveMonitorRect } from '../src/control.mjs';
import { WaylandRdpBridge } from '../src/wayland-rdp-bridge.mjs';
import {
  buildGlassLinuxSystemdUnit,
  findGlassBinary,
  inspectLinuxGlassSockets,
  detectGlass
} from '../src/glass-sidecar.mjs';
import { launchRustDeskConnect } from '../src/integrations.mjs';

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
});
