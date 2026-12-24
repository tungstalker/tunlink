import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AutoUpdater } from '../src/updater.mjs';

test('Host mandatory auto-update triggers even when config.autoUpdate is false', async () => {
  const cfg = { autoUpdate: false, autoPush: false };
  const calls = [];
  const updater = new AutoUpdater({
    getConfig: () => cfg,
    isBusy: () => false,
    getAppVersion: () => '5.25.30',
    isSwarmHost: () => true
  });

  // Override internal methods to avoid real git/network
  updater.checkForUpdates = async () => ({
    available: true,
    isGitRepo: true,
    detached: false,
    behindCount: 2,
    latestMessage: 'v5.25.37'
  });
  updater.applyUpdateNow = async (opts) => {
    calls.push(opts);
    return { ok: true, applied: true };
  };

  assert.equal(updater._isHostMandatoryAutoUpdate(), true);
  const res = await updater.checkAndMaybeUpdate({ trigger: 'host-scheduled' });
  assert.equal(res.ok, true);
  assert.equal(res.updated, true);
  assert.equal(calls.length, 1);

  // Respects TUNLINK_DISABLE_AUTOUPDATE=1
  const prev = process.env.TUNLINK_DISABLE_AUTOUPDATE;
  process.env.TUNLINK_DISABLE_AUTOUPDATE = '1';
  try {
    assert.equal(updater._isHostMandatoryAutoUpdate(), false);
  } finally {
    if (prev === undefined) delete process.env.TUNLINK_DISABLE_AUTOUPDATE;
    else process.env.TUNLINK_DISABLE_AUTOUPDATE = prev;
  }
});

test('notifyHostWorkVersion bypasses autoUpdate=false, defers when busy, and runs on onTaskFinished', async () => {
  const cfg = { autoUpdate: false, autoPush: false };
  let busy = true;
  const triggers = [];
  const updater = new AutoUpdater({
    getConfig: () => cfg,
    isBusy: () => busy,
    getAppVersion: () => '5.25.30',
    isSwarmHost: () => false
  });
  updater.checkAndMaybeUpdate = async (opts) => {
    triggers.push(opts);
    return { ok: true, updated: true };
  };

  // Generic peer version still respects autoUpdate=false
  const genericOut = updater.notifyPeerVersion('5.25.37', { peerName: 'Worker-B', fromHost: false });
  assert.equal(genericOut.triggered, false);
  assert.equal(genericOut.reason, 'auto_update_disabled');

  // Host work interaction bypasses autoUpdate=false, queues while busy
  const busyOut = updater.notifyHostWorkVersion('5.25.37', { peerName: 'Swarm-Host' });
  assert.equal(busyOut.triggered, false);
  assert.equal(busyOut.deferred, true);
  assert.equal(busyOut.reason, 'busy');
  assert.equal(triggers.length, 0);

  // Once job finishes, deferred Host sync triggers immediately
  busy = false;
  updater.onTaskFinished();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].trigger, 'host-work-sync');
  assert.equal(triggers[0].allowWhenAutoUpdateDisabled, true);
});

test('server.mjs wires bidirectional version headers, Host sync nudge, and Swarm job hook', () => {
  const serverMjs = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.ok(serverMjs.includes("'X-TunLink-Version': APP_VERSION"));
  assert.ok(serverMjs.includes("'X-TunLink-Swarm-Host': '1'"));
  assert.ok(serverMjs.includes('function isThisMachineSwarmHost()'));
  assert.ok(serverMjs.includes('function triggerHostPeerAutoUpdate('));
  assert.ok(serverMjs.includes('function syncSwarmVersionOnHostInteraction('));
  assert.ok(serverMjs.includes('isSwarmHost: () => isThisMachineSwarmHost()'));
  assert.ok(serverMjs.includes('updater?.onTaskFinished?.()'));
  assert.ok(serverMjs.includes("trigger === 'host-sync'"));
  assert.ok(serverMjs.includes('allowWhenAutoUpdateDisabled: fromHost'));
});
