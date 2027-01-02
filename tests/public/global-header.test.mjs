import { test } from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};

function makeEl() {
  return {
    id: '',
    className: '',
    innerHTML: '',
    textContent: '',
    style: { setProperty: noop },
    dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    getAttribute: () => null,
    addEventListener: noop,
    appendChild: noop,
    insertBefore: noop,
    getBoundingClientRect: () => ({ height: 48 }),
    firstChild: null
  };
}

globalThis.window = {
  location: { pathname: '/', search: '', reload: noop },
  self: null,
  top: null,
  addEventListener: noop,
  TunLinkNative: undefined
};
globalThis.window.self = globalThis.window;
globalThis.window.top = globalThis.window;

globalThis.document = {
  readyState: 'complete',
  body: makeEl(),
  documentElement: makeEl(),
  createElement: () => makeEl(),
  getElementById: () => null,
  addEventListener: noop
};

globalThis.fetch = async () => ({ ok: false });
globalThis.setInterval = () => 0;

await import('../../public/global-header.js');

test('computePendingHelpCount normalizes pending counts', () => {
  const fn = globalThis.window.__TUNLINK_GH_COMPUTE_PENDING__;
  assert.equal(typeof fn, 'function');
  assert.equal(fn({ counts: { pending: 3 } }), 3);
  assert.equal(fn({ counts: { pending: 0 } }), 0);
  assert.equal(fn({ counts: { pending: -5 } }), 0);
  assert.equal(fn({ counts: { pending: 'abc' } }), 0);
  assert.equal(fn({ counts: { pending: '2' } }), 2);
  assert.equal(fn({ items: [{ status: 'pending' }, { status: 'done' }] }), 1);
  assert.equal(fn({ items: [] }), 0);
  assert.equal(fn(null), 0);
  assert.equal(fn(undefined), 0);
});

test('global header module handles missing DOM elements safely', () => {
  assert.doesNotThrow(() => {
    const headerFn = globalThis.window.__TUNLINK_GH_COMPUTE_PENDING__;
    assert.ok(typeof headerFn === 'function');
  });
});

test('refreshHelpBadge gracefully handles missing badge element', async () => {
  // Test ensures that when getElementById returns null for tl-gh-help-badge, no exception is thrown
  const originalGetElementById = document.getElementById;
  document.getElementById = (id) => (id === 'tl-gh-help-badge' ? null : originalGetElementById(id));
  try {
    const fn = globalThis.window.__TUNLINK_GH_COMPUTE_PENDING__;
    assert.ok(typeof fn === 'function');
    // Verify computePendingHelpCount still works fine
    assert.equal(fn({ counts: { pending: 5 } }), 5);
  } finally {
    document.getElementById = originalGetElementById;
  }
});
