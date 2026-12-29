import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_BUSY_GRACE_MS,
  shouldSyncMacDesktopBundle,
  evaluateBusyUpdateDeferral,
  isAndroidMobilePeer,
  pickPeerWatchdogHealAction
} from '../src/update-busy-guard.mjs';
import { AutoUpdater } from '../src/updater.mjs';
import { DesktopOutboundTunnelClient } from '../src/agent-tunnel.mjs';
import { MeshWatchdog } from '../src/watchdog.mjs';

test('shouldSyncMacDesktopBundle skips non-desktop diffs and syncs desktop/missing/forced updates', () => {
  assert.deepEqual(
    shouldSyncMacDesktopBundle({ changedFiles: ['src/server.mjs', 'public/app.js'], appExists: true }),
    { shouldSync: false, reason: 'NO_DESKTOP_CHANGES' }
  );
  assert.deepEqual(
    shouldSyncMacDesktopBundle({ changedFiles: [], appExists: true }),
    { shouldSync: false, reason: 'NO_DESKTOP_DIFF' }
  );
  assert.deepEqual(
    shouldSyncMacDesktopBundle({ changedFiles: ['desktop/build-macos.sh'], appExists: true }),
    { shouldSync: true, reason: 'DESKTOP_FILES_CHANGED' }
  );
  assert.deepEqual(
    shouldSyncMacDesktopBundle({ changedFiles: ['src/server.mjs'], appExists: false }),
    { shouldSync: true, reason: 'APP_MISSING' }
  );
  assert.deepEqual(
    shouldSyncMacDesktopBundle({ changedFiles: ['src/server.mjs'], appExists: true, forceSync: true }),
    { shouldSync: true, reason: 'FORCE_SYNC' }
  );
});

test('evaluateBusyUpdateDeferral handles idle, grace deferral, stuck loop, and grace timeout', () => {
  assert.equal(DEFAULT_BUSY_GRACE_MS, 180_000);
  assert.deepEqual(evaluateBusyUpdateDeferral({ isBusy: false }), {
    action: 'apply_now',
    waitedMs: 0,
    reason: 'IDLE'
  });

  const now = 200_000;
  const defer = evaluateBusyUpdateDeferral({
    isBusy: true,
    pendingSinceMs: now - 5_000,
    nowMs: now,
    graceMs: 180_000
  });
  assert.equal(defer.action, 'defer');
  assert.equal(defer.reason, 'WAITING_FOR_ACTIVE_TASK');

  const stuck = evaluateBusyUpdateDeferral({
    isBusy: true,
    pendingSinceMs: now - 1_000,
    nowMs: now,
    taskStuckOrLooping: true
  });
  assert.equal(stuck.action, 'checkpoint_and_apply');
  assert.equal(stuck.reason, 'TASK_LOOP_OR_STUCK');

  const expired = evaluateBusyUpdateDeferral({
    isBusy: true,
    pendingSinceMs: now - 60_000,
    nowMs: now,
    graceMs: 30_000
  });
  assert.equal(expired.action, 'checkpoint_and_apply');
  assert.equal(expired.reason, 'BUSY_GRACE_EXCEEDED');
});

test('AutoUpdater defers while busy within grace and checkpoints after grace or loop detection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-upd-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let checkpointed = 0;
  const upd = new AutoUpdater({
    getConfig: () => ({ autoUpdate: true }),
    isBusy: () => true,
    busyGraceMs: 50,
    onCheckpointTasksBeforeUpdate: async () => { checkpointed += 1; },
    onBeforeRestart: async () => {},
    repoDir: dir,
    dataDir: dir,
    findGit: async () => null,
    zipDownloadUrl: ''
  });

  const first = await upd.applyUpdateNow({ skipRestart: true });
  assert.equal(first.deferred, true);
  assert.equal(checkpointed, 0);
  assert.ok(upd._pendingApplySince > 0);

  await new Promise((r) => setTimeout(r, 70));
  await upd.applyUpdateNow({ skipRestart: true });
  assert.equal(checkpointed, 1);
});

test('DesktopOutboundTunnelClient defaults use fast heartbeat and timeout for quick Mac reconnect', () => {
  const client = new DesktopOutboundTunnelClient({
    getConfig: () => ({}),
    getLocalProfile: async () => ({}),
    isPeerAllowed: () => false
  });
  assert.ok(client.pingIntervalMs <= 10_000, `Expected <= 10000ms, got ${client.pingIntervalMs}`);
  assert.ok(client.pongTimeoutMs <= 25_000, `Expected <= 25000ms, got ${client.pongTimeoutMs}`);
});

test('isAndroidMobilePeer & pickPeerWatchdogHealAction distinguish macOS agent-ws desktops from Android', () => {
  assert.equal(isAndroidMobilePeer({ platform: 'darwin', routeType: 'agent-ws', deviceType: 'desktop' }), false);
  assert.equal(isAndroidMobilePeer({ platform: 'linux', routeType: 'agent-ws', deviceType: 'desktop' }), false);
  assert.equal(isAndroidMobilePeer({ platform: 'android', deviceType: 'mobile' }), true);

  assert.equal(pickPeerWatchdogHealAction({ hungTask: true, bootMismatch: true }), 'clear-hung-tasks');
  assert.equal(pickPeerWatchdogHealAction({ bootMismatch: true, macEngineExpected: true, macEngineOk: false }), 'restart-tunlink');
  assert.equal(pickPeerWatchdogHealAction({ macEngineExpected: true, macEngineOk: false, tunnelOk: false }), 'restart-mac-engine');
  assert.equal(pickPeerWatchdogHealAction({ tunnelOk: false, outboundTunnelOk: false }), 'restart-tunnel');
  assert.equal(pickPeerWatchdogHealAction({ outboundTunnelOk: false, ollamaOk: false }), 'reconnect-tunnel');
  assert.equal(pickPeerWatchdogHealAction({ ollamaExpected: true, ollamaOk: false }), 'restart-ollama');
  assert.equal(pickPeerWatchdogHealAction({ watchedApps: [{ name: 'Demo', frozen: true }] }), 'restart-apps');
  assert.equal(pickPeerWatchdogHealAction({ issues: ['lag'] }), 'auto-heal');
  assert.equal(pickPeerWatchdogHealAction({ issues: [], watchedApps: [] }), null);
});

test('MeshWatchdog.runCycle probes macOS agent-ws desktop via /api/watchdog/ping and heals mac engine', async () => {
  const calls = [];
  const resolvedMac = {
    isSelf: false,
    baseUrl: 'agent-ws://demo-mac-m6',
    node: { nodeId: 'demo-mac-m6', nodeName: 'demo-mac-m6', platform: 'darwin', deviceType: 'desktop', routeType: 'agent-ws', online: true },
    peer: { nodeId: 'demo-mac-m6', sharedSecret: 'demo-secret' }
  };

  const wd = new MeshWatchdog({
    getConfig: () => ({
      nodeId: 'node-host',
      nodeName: 'demo-host',
      trustedPeers: { 'demo-mac-m6': { nodeId: 'demo-mac-m6', nodeName: 'demo-mac-m6', sharedSecret: 'demo-secret' } }
    }),
    getLinkedNodes: () => [resolvedMac.node],
    peerAuthHeaders: () => ({ Authorization: 'Bearer demo-secret' }),
    resolveTarget: () => resolvedMac,
    peerFetch: async (_res, apiPath, opts = {}) => {
      calls.push({ apiPath, body: opts.body ? JSON.parse(opts.body) : null });
      if (apiPath === '/api/watchdog/ping') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: false,
            platform: 'darwin',
            macEngineExpected: true,
            macEngineOk: false,
            issues: ['macOS Local AI engine ngừng chạy']
          })
        };
      }
      if (apiPath === '/api/watchdog/heal') {
        return { ok: true, status: 200, json: async () => ({ ok: true, message: 'restarted splash' }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
    getBusyState: () => ({ busy: false }),
    clearHungBusyState: () => {},
    getTunnelStatus: () => ({ status: 'idle' }),
    restartTunnel: async () => ({ ok: true }),
    restartTunLink: () => {},
    onIncident: () => {}
  });
  wd.settings.autoHealPeers = true;
  wd.settings.autoHealSelf = false;

  await wd.runCycle({ trigger: 'manual' });

  assert.equal(calls.some((c) => c.apiPath === '/api/control/exec'), false, 'macOS desktop must NOT be probed via Android /api/control/exec');
  assert.ok(calls.some((c) => c.apiPath === '/api/watchdog/ping'));
  const healCall = calls.find((c) => c.apiPath === '/api/watchdog/heal');
  assert.ok(healCall);
  assert.equal(healCall.body.action, 'restart-mac-engine');
  assert.equal(wd.peerStatus['demo-mac-m6'].status, 'healed');
});

test('MeshWatchdog.checkLocalHealth checks and restarts degraded macOS engine', async () => {
  let restarted = 0;
  const wd = new MeshWatchdog({
    getConfig: () => ({ nodeId: 'demo-mac-m6', nodeName: 'demo-mac-m6', preferredLocalEngine: 'splash' }),
    getLinkedNodes: () => [],
    peerAuthHeaders: () => ({}),
    getBusyState: () => ({ busy: false }),
    clearHungBusyState: () => {},
    getTunnelStatus: () => ({ status: 'idle' }),
    restartTunnel: async () => ({ ok: true }),
    restartTunLink: () => {},
    checkMacEngine: async () => ({ expected: true, ok: false, engine: 'splash', detail: 'stopped' }),
    restartMacEngine: async () => { restarted += 1; return { ok: true, message: 'restarted' }; },
    onIncident: () => {}
  });
  wd.settings.autoHealSelf = true;

  const health = await wd.checkLocalHealth({ allowAutoHeal: true });
  assert.equal(health.macEngineExpected, true);
  assert.equal(health.macEngineOk, false);
  assert.equal(restarted, 1);
});

test('server.mjs wires autoResumeInterruptedJobs, checkpoint-before-update & notify-before-restart', () => {
  const serverSrc = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'server.mjs'), 'utf8');
  assert.ok(serverSrc.includes('autoResumeInterruptedJobs'));
  assert.ok(serverSrc.includes('onCheckpointTasksBeforeUpdate'));
  assert.ok(serverSrc.includes('onNotifyPeersBeforeRestart'));
  assert.ok(serverSrc.includes('checkMacEngine'));
  assert.ok(serverSrc.includes('restartMacEngine'));
});
