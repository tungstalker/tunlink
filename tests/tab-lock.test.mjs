import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadTabLock({ storageThrows = false, broadcastThrows = false, store = new Map() } = {}) {
  const events = new Map();
  const ctx = {
    Math,
    Date,
    JSON,
    setInterval: () => 1,
    clearInterval: () => {},
    document: {
      hidden: false,
      addEventListener: (k, fn) => events.set(`doc:${k}`, fn)
    },
    localStorage: storageThrows
      ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } }
      : {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
          removeItem: (k) => store.delete(k)
        },
    BroadcastChannel: broadcastThrows
      ? function () { throw new Error('disabled'); }
      : function () { this.postMessage = () => {}; this.close = () => {}; },
    window: null
  };
  ctx.window = ctx;
  ctx.addEventListener = (k, fn) => events.set(`win:${k}`, fn);
  const src = fs.readFileSync(new URL('../public/tab-lock.js', import.meta.url), 'utf8');
  vm.runInNewContext(src, ctx);
  return { lock: ctx.TunLinkTabLock, events, ctx, store };
}

test('tab-lock acquires leader, prevents split-brain, takes over expired lease, and releases on pagehide', () => {
  const store = new Map();
  const t1 = loadTabLock({ store });
  const t2 = loadTabLock({ store });
  assert.equal(t1.lock.isLeader(), true);
  assert.equal(t2.lock.isLeader(), false);

  // Release t1 -> t2 takes over
  t1.events.get('win:pagehide')();
  assert.equal(t1.lock.isLeader(), false);
  assert.equal(t2.lock.tryAcquire(), true);
  assert.equal(t2.lock.isLeader(), true);

  // Simulate expired lease -> t1 can take over
  const cur = JSON.parse(store.get('tunlink_tab_leader_v1'));
  cur.expiresAt = Date.now() - 100;
  store.set('tunlink_tab_leader_v1', JSON.stringify(cur));
  assert.equal(t1.lock.tryAcquire(), true);
  assert.equal(t1.lock.isLeader(), true);
});

test('tab-lock gracefully falls back to self-leader when localStorage or BroadcastChannel are blocked', () => {
  const t = loadTabLock({ storageThrows: true, broadcastThrows: true });
  assert.equal(t.lock.isLeader(), true);
  assert.equal(t.lock.tryAcquire(), true);
});

test('tab-lock reconciles multi-tab state with deterministic Lamport LWW tie-breaking', () => {
  const t = loadTabLock();
  assert.equal(t.lock.applySharedState('theme', { value: 'dark', clock: 5, tabId: 'tab-a' }), true);
  assert.equal(t.lock.getSharedState('theme'), 'dark');
  // Older clock rejected
  assert.equal(t.lock.applySharedState('theme', { value: 'light', clock: 4, tabId: 'tab-z' }), false);
  assert.equal(t.lock.getSharedState('theme'), 'dark');
  // Equal clock tie-broken deterministically by tabId ('tab-z' > 'tab-a')
  assert.equal(t.lock.applySharedState('theme', { value: 'light', clock: 5, tabId: 'tab-z' }), true);
  assert.equal(t.lock.getSharedState('theme'), 'light');
  assert.equal(t.lock.applySharedState('theme', { value: 'dim', clock: 5, tabId: 'tab-b' }), false);
  assert.equal(t.lock.getSharedState('theme'), 'light');
});

test('tab-lock HLC rejects extreme future clock-skew and breaks ties deterministically', () => {
  const t = loadTabLock();
  const baseNow = Date.now();
  assert.equal(t.lock.applySharedState('mode', { value: 'easy', clock: 1, physMs: baseNow, logical: 0, tabId: 'tab-a' }), true);
  // Extreme future skew (>60s) must be rejected
  assert.equal(t.lock.applySharedState('mode', { value: 'evil', clock: 99, physMs: baseNow + 120000, logical: 0, tabId: 'tab-z' }), false);
  assert.equal(t.lock.getSharedState('mode'), 'easy');
  assert.equal(t.lock.getSkewRejects(), 1);
  // Same physMs, higher logical wins
  assert.equal(t.lock.applySharedState('mode', { value: 'adv', clock: 2, physMs: baseNow, logical: 1, tabId: 'tab-a' }), true);
  assert.equal(t.lock.getSharedState('mode'), 'adv');
  // Same physMs + logical, lexicographical tabId tie-break
  assert.equal(t.lock.applySharedState('mode', { value: 'pro', clock: 2, physMs: baseNow, logical: 1, tabId: 'tab-z' }), true);
  assert.equal(t.lock.getSharedState('mode'), 'pro');
});
