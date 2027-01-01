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
