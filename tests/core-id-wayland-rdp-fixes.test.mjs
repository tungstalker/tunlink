import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { WaylandRdpBridge } from '../src/wayland-rdp-bridge.mjs';
import { launchRdpWithCredentials } from '../src/integrations.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('3-ID separation, peer-auth bypass for fan/ComfyUI, and GTK localFetch/ownPin bridge are wired', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('function getHubHostNodeId()'));
  assert.ok(appSrc.includes('function getLocalClientNodeId()'));
  assert.ok(appSrc.includes('function getSelectedTargetNodeId('));
  assert.ok(appSrc.includes('function getNodeContext('));
  assert.ok(appSrc.includes('window.getTunLinkNodeContext = getNodeContext;'));
  assert.ok(appSrc.includes('async function fetchLocalDaemon('));
  assert.ok(appSrc.includes('async function launchClientSideRdpVerified('));
  assert.ok(appSrc.includes('if (!nodeCtx.isSelfNode)'));
  assert.ok(appSrc.includes("localPath: '/api/image-engine/status'"));
  assert.ok(appSrc.includes('const id = getSelectedTargetNodeId(targetNodeId);'));

  const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
  assert.ok(serverSrc.includes("authMethod: 'swarm-peer-node-api'"));
  assert.ok(serverSrc.includes("pathname === '/api/local/launch-rdp'"));
  assert.ok(serverSrc.includes('X-Screen-Raw-Width'));
  assert.ok(serverSrc.includes('X-Screen-Raw-Height'));

  const gtkSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');
  assert.ok(gtkSrc.includes('def _handle_local_api_fetch('));
  assert.ok(gtkSrc.includes('window.__onDesktopLaunchRdpResult'));
  assert.ok(gtkSrc.includes('window.__onDesktopLocalFetchResult'));
  assert.ok(gtkSrc.includes('info["ownPin"]'));
  assert.ok(gtkSrc.includes('RDP_PORT_UNREACHABLE'));
});

test('WaylandRdpBridge supports full physical resolution, avoids xdotool --sync, and ignores wheel errors', async () => {
  const spawns = [];
  const xdotoolCalls = [];
  let xvfbStarted = false;
  const bridge = new WaylandRdpBridge({
    coldStartDelayMs: 0,
    fsMod: {
      existsSync: (p) => xvfbStarted && String(p).startsWith('/tmp/.X11-unix/X'),
      readFileSync: () => Buffer.from('jpegbytes'),
      unlinkSync: () => {}
    },
    spawnFn: (bin, args) => {
      spawns.push({ bin, args });
      if (bin === 'Xvfb') xvfbStarted = true;
      return {
        killed: false,
        exitCode: null,
        signalCode: null,
        stdin: { on: () => {}, write: () => {}, end: () => {} },
        kill: () => {}
      };
    },
    execFileFn: async (bin, args) => {
      if (bin === 'which') return { stdout: `/usr/bin/${args[0]}\n` };
      if (bin === 'python3') return { stdout: '1920x1200->1280x800\n' };
      if (bin === 'xdotool') {
        xdotoolCalls.push(args);
        if (args.includes('--repeat')) throw new Error('simulated wheel error');
      }
      return { stdout: '' };
    }
  });

  const frame = await bridge.captureFrame(
    { key: 'full-res', host: '127.0.0.1', port: 3389, username: 'u', password: 'p', width: 1920, height: 1200 },
    { quality: 65, maxWidth: 1280 }
  );
  const xvfbSpawn = spawns.find((s) => s.bin === 'Xvfb');
  assert.ok(xvfbSpawn.args.includes('1920x1200x24'), 'Xvfb must use full physical resolution');
  assert.equal(frame.rawWidth, 1920);
  assert.equal(frame.rawHeight, 1200);
  assert.equal(frame.width, 1280);
  assert.equal(frame.height, 800);

  const wRes = await bridge.sendInput(
    { key: 'full-res', host: '127.0.0.1', port: 3389, username: 'u', password: 'p' },
    { cmd: 'wheel', nx: 0.5, ny: 0.5, delta: 240 }
  );
  assert.equal(wRes.ok, true);
  assert.equal(wRes.warning, 'wheel-ignored');
  for (const args of xdotoolCalls) {
    assert.ok(!args.includes('--sync'), `xdotool must not use --sync: ${args.join(' ')}`);
  }
  bridge.closeAll();
});

test('launchRdpWithCredentials rejects unreachable port and early FreeRDP exit with stderr', async () => {
  await assert.rejects(
    () => launchRdpWithCredentials({
      host: '192.0.2.1',
      port: 3389,
      username: 'u',
      password: 'secret',
      platform: 'linux',
      probePortFn: async () => false,
      verifyConnectivity: true,
      verifyAliveMs: 200
    }),
    (err) => err.code === 'RDP_PORT_UNREACHABLE'
  );

  await assert.rejects(
    () => launchRdpWithCredentials({
      host: '127.0.0.1',
      port: 3389,
      username: 'u',
      password: 'SuperSecretPassword!',
      platform: 'linux',
      execFileFn: async () => ({ stdout: '/usr/bin/xfreerdp3\n' }),
      probePortFn: async () => true,
      verifyConnectivity: true,
      verifyAliveMs: 500,
      spawnFn: () => {
        const child = new EventEmitter();
        child.pid = 4242;
        child.stdin = { on: () => {}, write: () => {}, end: () => {} };
        child.stderr = new EventEmitter();
        child.unref = () => {};
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from('auth error for SuperSecretPassword!'));
          child.emit('exit', 131, null);
        }, 25);
        return child;
      }
    }),
    (err) => err.code === 'RDP_LAUNCH_FAILED' && !err.stderr.includes('SuperSecretPassword!') && err.stderr.includes('<redacted>')
  );
});
