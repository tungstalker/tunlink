import test from 'node:test';
import assert from 'node:assert/strict';

test('profile-settings-ui safely loads and exposes api without crashing in headless node', async () => {
  const mockElements = new Map();
  const mockDoc = {
    readyState: 'complete',
    getElementById(id) {
      return mockElements.get(id) || null;
    },
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        children: [],
        appendChild(child) { this.children.push(child); return child; },
        addEventListener() {},
        remove() {}
      };
      return el;
    },
    head: { appendChild() {} },
    body: { appendChild() {} },
    addEventListener() {}
  };

  globalThis.document = mockDoc;
  globalThis.window = {
    addEventListener() {},
    innerWidth: 1024,
    innerHeight: 768
  };

  // Import module under test
  await import('../../public/profile-settings-ui.js');
  
  const api = globalThis.TunLinkProfileSettingsUI;
  assert.ok(api, 'TunLinkProfileSettingsUI API object should be defined');
  assert.strictEqual(typeof api.refresh, 'function');
  assert.strictEqual(typeof api.getState, 'function');
  assert.strictEqual(typeof api.bind, 'function');

  const state = api.getState();
  assert.strictEqual(state, null);
});
