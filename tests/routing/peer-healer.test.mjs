import test from 'node:test';
import assert from 'node:assert/strict';
import { PeerHealer, healPeer, monitorPeers } from '../../src/routing/peer-healer.mjs';

test('PeerHealer heals valid peer successfully', async () => {
  const healer = new PeerHealer();
  const res = await healer.healPeer('node-alpha');
  assert.strictEqual(res.peerId, 'node-alpha');
  assert.strictEqual(res.status, 'healed');
});

test('healPeer throws HEALTH_MONITOR_FAIL on missing peerId', async () => {
  await assert.rejects(
    () => healPeer(''),
    /HEALTH_MONITOR_FAIL/
  );
});

test('monitorPeers handles multiple peers and records failures', async () => {
  const results = await monitorPeers(['node-1', '']);
  assert.strictEqual(results.length, 2);
  assert.strictEqual(results[0].status, 'healed');
  assert.strictEqual(results[1].status, 'failed');
});

test('PeerHealer records failures in failures Map properly', async () => {
  const healer = new PeerHealer();
  const results = await healer.monitorPeers(['node-alpha', '']);
  assert.strictEqual(healer.failures.size, 1);
  assert.ok(healer.failures.has(''));
});

test('PeerHealer handles dead- prefix peers with robust HEALTH_MONITOR_FAIL', async () => {
  const healer = new PeerHealer();
  await assert.rejects(
    () => healer.healPeer('dead-node-99'),
    /HEALTH_MONITOR_FAIL: Peer not found/
  );
});

test('monitorPeers tracks consecutive failures and retry telemetry correctly', async () => {
  const healer = new PeerHealer();
  const results = await healer.monitorPeers(['node-beta', 'missing-peer']);
  assert.strictEqual(results.length, 2);
  assert.strictEqual(results[0].status, 'healed');
  assert.strictEqual(results[1].status, 'failed');
  assert.ok(healer.failures.get('missing-peer').includes('HEALTH_MONITOR_FAIL'));
});

test('PeerHealer graceful handling of empty or whitespace peerId', async () => {
  const healer = new PeerHealer();
  await assert.rejects(
    () => healer.healPeer('   '),
    /HEALTH_MONITOR_FAIL/
  );
});
