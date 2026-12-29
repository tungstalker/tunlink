import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WaylandRdpBridge } from '../src/wayland-rdp-bridge.mjs';
import { DailyTaskManager } from '../src/daily-tasks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('WaylandRdpBridge passes /smart-sizing and -decorations and reuses live session in sendInput', async () => {
  const spawns = [];
  const xdotoolCalls = [];
  let xvfbStarted = false;
  const bridge = new WaylandRdpBridge({
    coldStartDelayMs: 0,
    fsMod: {
      existsSync: (p) => xvfbStarted && String(p).startsWith('/tmp/.X11-unix/X'),
      readFileSync: () => Buffer.from('jpegdata'),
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
      if (bin === 'xdotool') xdotoolCalls.push(args);
      return { stdout: '' };
    }
  });

  const sess = await bridge.ensureSession({
    key: 'test-wl',
    host: '127.0.0.1',
    port: 3389,
    username: 'u',
    password: 'p',
    width: 1280,
    height: 800
  });
  const rdpSpawn = spawns.find((s) => s.bin.includes('xfreerdp'));
  assert.ok(rdpSpawn, 'expected xfreerdp spawn');
  assert.ok(rdpSpawn.args.includes('/smart-sizing:1280x800'), 'must include /smart-sizing:1280x800');
  assert.ok(rdpSpawn.args.includes('-decorations'), 'must include -decorations');

  const countBefore = spawns.length;
  // Calling sendInput with different dimensions must reuse live session instead of restarting
  await bridge.sendInput(
    { key: 'test-wl', host: '127.0.0.1', port: 3389, username: 'u', password: 'p', width: 1920, height: 1080 },
    { cmd: 'click', nx: 0.5, ny: 0.5, button: 'left' }
  );
  assert.equal(spawns.length, countBefore, 'sendInput must reuse active WaylandRdpBridge session');
  assert.equal(sess.width, 1280);
  assert.ok(xdotoolCalls.length >= 1);
  bridge.closeAll();
});

test('DailyTaskManager._describeTaskReadiness never returns negative countdown minutes', () => {
  const now = new Date('2026-12-29T07:00:00Z');
  const mgr = new DailyTaskManager({ dataDir: '/tmp', swarm: null, nowFn: () => now });
  const pastCooldownTask = {
    id: 't1',
    enabled: true,
    lastStatus: 'done',
    startTime: '00:00',
    endTime: '23:59',
    cooldownMin: 60,
    maxRunsPerDay: 0,
    runsToday: 0,
    conditions: ['scheduled_daily'],
    lastRunAt: new Date(now.getTime() - 200 * 60000).toISOString()
  };
  const desc = mgr._describeTaskReadiness(pastCooldownTask, now);
  assert.ok(!/-\d+\s*phút/i.test(desc), `unexpected negative countdown: ${desc}`);

  // Force _isOnCooldown true with negative remaining to test defensive clamp directly
  const orig = mgr._isOnCooldown;
  mgr._isOnCooldown = () => true;
  try {
    assert.equal(mgr._describeTaskReadiness(pastCooldownTask, now), 'Sẵn sàng chạy');
  } finally {
    mgr._isOnCooldown = orig;
  }
});

test('Remote fallback chain, portal dropdown, coordinate mapping, and laptop UI fixes are present', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
  assert.match(serverSrc, /function|const resolveFriendlyNodeName/);
  assert.ok(serverSrc.includes('// Fallback chain: Glass -> RustDesk -> FreeRDP/RDP -> Remote Web'));
  assert.ok(serverSrc.includes('swarm-peer-remote-launch'));
  assert.ok(serverSrc.includes('swarm-peer-readiness'));

  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('function showRemoteFallbackToast('));
  assert.ok(appSrc.includes('function positionPortalDropdown('));
  assert.ok(appSrc.includes('dataset.savedTitle'));
  assert.ok(appSrc.includes('function computeContainedImageCoords('));
  assert.ok(appSrc.includes("document.getElementById('remote-android-controls')"));
  assert.ok(appSrc.includes('window.innerWidth <= 1440'));
  assert.ok(appSrc.includes('viewerNodeIdForSelect'));
  assert.ok(appSrc.includes('function formatQuickChatMessageHtml('));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="remote-android-controls"'));

  const styleCss = fs.readFileSync(path.join(ROOT, 'public', 'style.css'), 'utf8');
  assert.ok(styleCss.includes('.remote-engine-dropdown.is-portal-open'));
  assert.ok(styleCss.includes('left: 50%;'));
  assert.match(styleCss, /\.mcp-mem-card-head\s*\{[^}]*flex-wrap:\s*nowrap/s);

  const chatCss = fs.readFileSync(path.join(ROOT, 'public', 'chat.css'), 'utf8');
  assert.match(chatCss, /\.proj-add-mini\s*\{[^}]*white-space:\s*nowrap[^}]*flex-shrink:\s*0/s);
  assert.ok(chatCss.includes('.chat-unified-status-bar'));

  const chatHtml = fs.readFileSync(path.join(ROOT, 'public', 'chat.html'), 'utf8');
  assert.ok(chatHtml.includes('id="chat-unified-status-bar"'));
  assert.ok(chatHtml.includes('id="chat-resumable-banner"'));
});
