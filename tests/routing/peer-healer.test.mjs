import test from 'node:test';
import assert from 'node:assert/strict';
import { PeerHealer, healPeer, monitorPeers } from '../../src/routing/peer-healer.mjs';

test('PeerHealer heals valid peer successfully', async () => {
  const healer = new PeerHealer();
  const result = await healer.healPeer('node-alpha-1');
  assert.strictEqual(result.peerId, 'node-alpha-1');
  assert.strictEqual(result.status, 'healed');
  assert.ok(result.attempts >= 1);
});

test('PeerHealer rejects malformed or empty peer IDs', async () => {
  const healer = new PeerHealer();
  await assert.rejects(
    () => healer.healPeer(''),
    /HEALTH_MONITOR_FAIL: Invalid or malformed peer ID/
  );
  await assert.rejects(
    () => healer.healPeer(null),
    /HEALTH_MONITOR_FAIL: Invalid or malformed peer ID/
  );
});

test('PeerHealer handles unresponsive or dead peers gracefully', async () => {
  const healer = new PeerHealer();
  for (const peerId of ['dead-beta-2', 'peer-not-found', 'missing-peer']) {
    const result = await healer.healPeer(peerId);
    assert.strictEqual(result.peerId, peerId);
    assert.strictEqual(result.status, 'not_found');
    assert.strictEqual(result.code, 'ERR_PEER_NOT_FOUND');
    assert.strictEqual(result.attempts, 0);
  }
  assert.strictEqual(healer.circuitBreaker.isOpen, false);
});

test('monitorPeers handles mixed peer states correctly', async () => {
  const results = await monitorPeers(['node-1', 'dead-node-2', '']);
  assert.strictEqual(results.length, 3);
  assert.strictEqual(results[0].status, 'healed');
  assert.strictEqual(results[1].status, 'not_found');
  assert.strictEqual(results[2].status, 'failed');
});

test('PeerHealer successfully recovers from transient heartbeat timeouts across retry attempts', async () => {
  const healer = new PeerHealer({ simulateTransientFailure: true });
  const result = await healer.healPeer('node-transient-1', 3);
  assert.strictEqual(result.peerId, 'node-transient-1');
  assert.strictEqual(result.status, 'healed');
  assert.strictEqual(result.attempts, 3);
});

test('PeerHealer identifies ERR_PEER_NOT_FOUND specifically', async () => {
  const healer = new PeerHealer();
  const result = await healer.healPeer('peer-not-found');
  assert.strictEqual(result.code, 'ERR_PEER_NOT_FOUND');
  assert.strictEqual(result.status, 'not_found');
  assert.match(result.error, /HEALTH_MONITOR_FAIL/);
});

test('PeerHealer circuit breaker opens and resets correctly', async () => {
  const healer = new PeerHealer();
  // Force open
  healer.openCircuitBreaker();
  assert.strictEqual(healer.circuitBreaker.isOpen, true);
  
  // Wait for reset
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.strictEqual(healer.circuitBreaker.isOpen, false);
});

test('PeerHealer rejects requests when circuit breaker is open', async () => {
  const healer = new PeerHealer();
  healer.openCircuitBreaker();
  await assert.rejects(
    () => healer.healPeer('node-1'),
    /HEALTH_MONITOR_FAIL: Circuit breaker is open/
  );
  // Cleanup
  clearTimeout(healer.circuitBreaker.resetTimeout);
});

test('monitorPeers continues gracefully when a peer is not found', async () => {
  const healer = new PeerHealer();
  const results = await healer.monitorPeers(['peer-not-found', 'node-valid']);
  assert.strictEqual(results.length, 2);
  assert.strictEqual(results[0].status, 'not_found');
  assert.match(results[0].error, /HEALTH_MONITOR_FAIL: Peer not found/);
  assert.strictEqual(results[1].status, 'healed');
});

test('monitorPeers handles null or empty input gracefully', async () => {
  const healer = new PeerHealer();
  const nullResult = await healer.monitorPeers(null);
  assert.deepStrictEqual(nullResult, []);

  const undefinedResult = await healer.monitorPeers(undefined);
  assert.deepStrictEqual(undefinedResult, []);

  const emptyResult = await healer.monitorPeers([]);
  assert.deepStrictEqual(emptyResult, []);
});

test('PeerHealer discoverPeer handles valid peer discovery', async () => {
  const healer = new PeerHealer();
  const result = await healer.discoverPeer('node-alpha-1');
  assert.strictEqual(result.peerId, 'node-alpha-1');
  assert.strictEqual(result.discovered, true);
  assert.strictEqual(result.reason, 'ok');
});

test('PeerHealer discoverPeer gracefully handles peer_not_found', async () => {
  const healer = new PeerHealer();
  const result = await healer.discoverPeer('peer-not-found');
  assert.strictEqual(result.peerId, 'peer-not-found');
  assert.strictEqual(result.discovered, false);
  assert.strictEqual(result.reason, 'peer_not_found_in_registry');
});

test('PeerHealer discoverPeer rejects malformed peer IDs', async () => {
  const healer = new PeerHealer();
  await assert.rejects(
    () => healer.discoverPeer(''),
    /HEALTH_MONITOR_FAIL: Invalid or malformed peer ID for discovery/
  );
  await assert.rejects(
    () => healer.discoverPeer(null),
    /HEALTH_MONITOR_FAIL: Invalid or malformed peer ID for discovery/
  );
});

test('PeerHealer discoverPeer handles dead peers gracefully', async () => {
  const healer = new PeerHealer();
  const result = await healer.discoverPeer('dead-beta-2');
  assert.strictEqual(result.peerId, 'dead-beta-2');
  assert.strictEqual(result.discovered, false);
  assert.strictEqual(result.reason, 'peer_not_found_in_registry');
});

test('PeerHealer isolates individual peer failures in monitorPeers without crashing', async () => {
  const healer = new PeerHealer();
  const results = await healer.monitorPeers(['node-alpha-1', 'peer-not-found', 'node-beta-2']);
  assert.strictEqual(results.length, 3);
  assert.strictEqual(results[0].status, 'healed');
  assert.strictEqual(results[1].status, 'not_found');
  assert.strictEqual(results[2].status, 'healed');
});

test('healPeer and monitorPeers standalone exports work correctly', async () => {
  const singleResult = await healPeer('node-standalone-1');
  assert.strictEqual(singleResult.peerId, 'node-standalone-1');
  assert.strictEqual(singleResult.status, 'healed');

  const batchResults = await monitorPeers(['node-stand-1', 'peer-not-found']);
  assert.strictEqual(batchResults.length, 2);
  assert.strictEqual(batchResults[0].status, 'healed');
  assert.strictEqual(batchResults[1].status, 'not_found');
});
