import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HostFirstUpdateCoordinator } from '../src/host-first-updater.mjs';

test('worker defers own update while Host is behind, nudges Host first, then proceeds once Host catches up', async () => {
  let hostVersion = '5.25.168';
  let triggerCalls = 0;
  const coord = new HostFirstUpdateCoordinator({
    isSwarmHostFn: () => false,
    getSelfVersionFn: () => '5.25.175',
    getHostTargetFn: async () => ({ nodeId: 'host-1', nodeName: 'Hub', online: true }),
    probeHostHealthFn: async () => ({ ok: true, version: hostVersion, updaterStatus: hostVersion === '5.25.176' ? 'up-to-date' : 'update-available' }),
    triggerHostUpdateFn: async () => {
      triggerCalls += 1;
      return { ok: true, restarting: true, updated: true };
    }
  });

  const first = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.176' });
  assert.equal(first.allowWorkerUpdate, false);
  assert.equal(first.deferredForHost, true);
  assert.equal(first.nudged, true);
  assert.equal(triggerCalls, 1);
  assert.equal(coord.isDeferringForHost(), true);

  hostVersion = '5.25.176';
  const second = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.176' });
  assert.equal(second.allowWorkerUpdate, true);
  assert.equal(second.hostUpdated, true);
  assert.equal(coord.isDeferringForHost(), false);
});

test('stuck deferred Host triggers clear-hung-tasks then escalates to restart-tunlink', async () => {
  let now = 1_000_000;
  const healActions = [];
  const coord = new HostFirstUpdateCoordinator({
    nowFn: () => now,
    config: { nudgeCooldownMs: 10_000, hostGraceMs: 120_000, restartEscalationAttempts: 2 },
    isSwarmHostFn: () => false,
    getHostTargetFn: async () => ({ nodeId: 'host-1', nodeName: 'Hub', online: true }),
    probeHostHealthFn: async () => ({ ok: true, version: '5.25.168', updaterStatus: 'update-available' }),
    triggerHostUpdateFn: async () => ({ ok: true, deferred: true, updated: false }),
    healHostWatchdogFn: async (_id, action) => {
      healActions.push(action);
      return { ok: true };
    }
  });

  const r1 = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.176' });
  assert.equal(r1.clearedHung, true);
  assert.equal(r1.escalatedRestart, false);

  now += 15_000;
  const r2 = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.176' });
  assert.equal(r2.clearedHung, true);
  assert.equal(r2.escalatedRestart, true);
  assert.deepEqual(healActions, ['clear-hung-tasks', 'clear-hung-tasks', 'restart-tunlink']);
});

test('worker falls back after hostGraceMs when Host remains stuck/behind', async () => {
  let now = 1_000_000;
  const coord = new HostFirstUpdateCoordinator({
    nowFn: () => now,
    config: { hostGraceMs: 30_000, nudgeCooldownMs: 60_000 },
    isSwarmHostFn: () => false,
    getHostTargetFn: async () => ({ nodeId: 'host-1', nodeName: 'Hub', online: true }),
    probeHostHealthFn: async () => ({ ok: true, version: '5.25.168', updaterStatus: 'update-available' }),
    triggerHostUpdateFn: async () => ({ ok: true, deferred: true })
  });

  const first = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.176' });
  assert.equal(first.allowWorkerUpdate, false);

  now += 31_000;
  const after = await coord.ensureHostUpdatedFirst({ targetVersion: '5.25.176' });
  assert.equal(after.allowWorkerUpdate, true);
  assert.equal(after.reason, 'host_grace_timeout');
});

test('Host announceHostVersionToSwarm notifies only behind online non-mobile peers', async () => {
  const notified = [];
  const coord = new HostFirstUpdateCoordinator({
    isSwarmHostFn: () => true,
    getSelfVersionFn: () => '5.25.176',
    getOnlinePeersFn: async () => [
      { nodeId: 'w-old', nodeName: 'WorkerOld', online: true, platform: 'linux', version: '5.25.170' },
      { nodeId: 'w-ok', nodeName: 'WorkerOk', online: true, platform: 'linux', version: '5.25.176' },
      { nodeId: 'w-mob', nodeName: 'Phone', online: true, platform: 'android', version: '5.25.100' },
      { nodeId: 'w-off', nodeName: 'Offline', online: false, platform: 'linux', version: '5.25.100' }
    ],
    triggerPeerUpdateFn: async (id, ver) => { notified.push(`${id}:${ver}`); return true; }
  });

  const out = await coord.announceHostVersionToSwarm();
  assert.equal(out.ok, true);
  assert.equal(out.notifiedCount, 1);
  assert.deepEqual(notified, ['w-old:5.25.170']);
});

test('server.mjs wires HostFirstUpdateCoordinator, onAfterHostUpdateReady, and host-first routes', () => {
  const src = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  assert.match(src, /new HostFirstUpdateCoordinator\(/);
  assert.match(src, /onAfterHostUpdateReady:/);
  assert.match(src, /pathname === '\/api\/update\/host-first\/status'/);
  assert.match(src, /pathname === '\/api\/update\/host-first\/sync'/);
  assert.match(src, /broadcast-host-first/);
});
