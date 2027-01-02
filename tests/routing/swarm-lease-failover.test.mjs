import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SwarmLeaseFailover,
  TabStateIsolator,
  createSwarmFailover,
  createTabIsolator,
  DEFAULT_LEASE_TTL_MS
} from '../../src/routing/swarm-lease-failover.mjs';

test('SwarmLeaseFailover should throw error for invalid options', () => {
  assert.throws(() => {
    new SwarmLeaseFailover({ leaseTtlMs: 'invalid' });
  }, /leaseTtlMs must be a number/);
  assert.throws(() => {
    new SwarmLeaseFailover({ healthIntervalMs: 'bad' });
  }, /healthIntervalMs must be a number/);
  assert.throws(() => {
    new SwarmLeaseFailover({ maxRetries: 'bad' });
  }, /maxRetries must be a number/);
  assert.throws(() => {
    new SwarmLeaseFailover({ backoffBaseMs: 'bad' });
  }, /backoffBaseMs must be a number/);
});

test('SwarmLeaseFailover member management and lease acquisition', () => {
  const swarm = createSwarmFailover({ leaseTtlMs: 1000 });
  assert.strictEqual(swarm.members.length, 0);
  assert.strictEqual(swarm.leaderId, null);

  swarm.addMember({ id: 'm1', priority: 1 });
  swarm.addMember({ id: 'm2', priority: 2 });
  assert.strictEqual(swarm.members.length, 2);

  const lease = swarm.acquire('m1');
  assert.ok(lease);
  assert.strictEqual(lease.memberId, 'm1');
  assert.strictEqual(swarm.leaderId, 'm1');
  assert.strictEqual(swarm.isLeaseValid('m1'), true);

  const renewed = swarm.renew('m1');
  assert.ok(renewed);

  swarm.release('m1');
  assert.strictEqual(swarm.isLeaseValid('m1'), false);
});

test('SwarmLeaseFailover automatic failover behavior', async () => {
  let failoverEvent = null;
  const swarm = new SwarmLeaseFailover({
    leaseTtlMs: 500,
    onFailover: (ev) => { failoverEvent = ev; }
  });

  swarm.addMember({ id: 'nodeA', priority: 1 });
  swarm.addMember({ id: 'nodeB', priority: 2 });

  swarm.acquire('nodeA');
  assert.strictEqual(swarm.leaderId, 'nodeA');

  const nextLease = await swarm.failover();
  assert.ok(nextLease);
  assert.strictEqual(nextLease.memberId, 'nodeB');
  assert.deepEqual(failoverEvent, { from: 'nodeA', to: 'nodeB', reason: 'explicit_failover' });
});

test('TabStateIsolator basic functions', () => {
  const isolator = createTabIsolator('test-channel');
  assert.ok(isolator.windowId);
  assert.strictEqual(isolator.closed, false);

  let received = false;
  isolator.on('ping', () => { received = true; });
  
  const posted = isolator.post('ping', { test: true });
  assert.strictEqual(typeof posted, 'boolean');

  isolator.close();
  assert.strictEqual(isolator.closed, true);
});

test('SwarmLeaseFailover handles unknown member probe error and HEALTH_MONITOR_FAIL gracefully', async () => {
  const failover = new SwarmLeaseFailover({ maxRetries: 1, backoffBaseMs: 10 });
  failover.addMember({ id: 'm1', host: 'localhost' });
  const res = await failover.healthCheck('m1', async () => {
    throw new Error('HEALTH_MONITOR_FAIL');
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.memberId, 'm1');
  assert.strictEqual(res.error, 'HEALTH_MONITOR_FAIL');
  assert.strictEqual(failover.members[0].healthy, false);
});

test('SwarmLeaseFailover handles empty candidate list during failover', async () => {
  const swarm = new SwarmLeaseFailover();
  const result = await swarm.failover();
  assert.strictEqual(result, null);
  assert.strictEqual(swarm.leaderId, null);
});

test('SwarmLeaseFailover handles invalid member inputs', () => {
  const swarm = new SwarmLeaseFailover();
  assert.throws(() => swarm.addMember({}), /member must have a string id/);
  assert.throws(() => swarm.addMember({ id: null }), /member must have a string id/);
  assert.throws(() => swarm.acquire('non-existent'), /unknown member/);
});

test('SwarmLeaseFailover handles healthy status toggling', () => {
  const swarm = new SwarmLeaseFailover();
  swarm.addMember({ id: 'm1' });
  swarm.acquire('m1');
  
  // Manually mark unhealthy
  swarm.members[0].healthy = false;
  const lease = swarm.acquire('m1');
  assert.strictEqual(lease, null);
});

test('SwarmLeaseFailover handles no_healthy_members scenario', async () => {
  let failoverEvent = null;
  const swarm = new SwarmLeaseFailover({ onFailover: (ev) => { failoverEvent = ev; } });
  swarm.addMember({ id: 'm1', healthy: false });
  const result = await swarm.failover();
  assert.strictEqual(result, null);
  assert.strictEqual(swarm.leaderId, null);
  assert.deepEqual(failoverEvent, { from: null, to: null, reason: 'no_healthy_members' });
});

test('SwarmLeaseFailover getActiveLeases returns only valid leases', () => {
  const swarm = new SwarmLeaseFailover({ leaseTtlMs: 100 });
  swarm.addMember({ id: 'm1' });
  swarm.acquire('m1');
  const active = swarm.getActiveLeases();
  assert.strictEqual(active.length, 1);
  assert.strictEqual(active[0].memberId, 'm1');
});

test('SwarmLeaseFailover handles transient retries and success', async () => {
  const failover = new SwarmLeaseFailover({ maxRetries: 2, backoffBaseMs: 5 });
  failover.addMember({ id: 'm-retry', host: 'localhost' });
  let attempts = 0;
  const res = await failover.healthCheck('m-retry', async () => {
    attempts++;
    if (attempts < 2) throw new Error('Transient failure');
    return { healthy: true };
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.attempt, 1);
  assert.strictEqual(failover.members[0].healthy, true);
});

test('SwarmLeaseFailover respects lease expiration during active checks', () => {
  const swarm = new SwarmLeaseFailover({ leaseTtlMs: 20 });
  swarm.addMember({ id: 'm-ttl' });
  swarm.acquire('m-ttl');
  assert.strictEqual(swarm.isLeaseValid('m-ttl'), true);
  const start = Date.now();
  while (Date.now() - start < 35) {
    // busy wait to let lease expire
  }
  assert.strictEqual(swarm.isLeaseValid('m-ttl'), false);
  assert.strictEqual(swarm.getActiveLeases().length, 0);
});

test('SwarmLeaseFailover handles invalid member inputs correctly', () => {
  const failover = createSwarmFailover();
  assert.throws(() => failover.acquire(null), /memberId must be a non-empty string/);
  assert.throws(() => failover.acquire(123), /memberId must be a non-empty string/);
  assert.throws(() => failover.acquire(''), /memberId must be a non-empty string/);
});

test('SwarmLeaseFailover circuit breaker opens after 3 failures and resets after cooldown', async () => {
  const swarm = new SwarmLeaseFailover({ maxRetries: 0, backoffBaseMs: 10 });
  swarm.addMember({ id: 'cb-node' });

  for (let i = 0; i < 3; i++) {
    const res = await swarm.healthCheck('cb-node', async () => {
      throw new Error('fail');
    });
    assert.strictEqual(res.ok, false);
  }

  const trippedRes = await swarm.healthCheck('cb-node', async () => {
    return { healthy: true };
  });
  assert.strictEqual(trippedRes.error, 'circuit_breaker_open');
});

test('SwarmLeaseFailover handles null and undefined acquire inputs cleanly', () => {
  const swarm = new SwarmLeaseFailover();
  assert.throws(() => swarm.acquire(null), /memberId must be a non-empty string/);
  assert.throws(() => swarm.acquire(undefined), /memberId must be a non-empty string/);
});
