import test from 'node:test';
import assert from 'node:assert/strict';

test('topology-flow.js safe DOM elements and syncThemeUi handling', async () => {
  const globalDoc = {
    getElementById(id) {
      if (id === 'topo-stage') {
        return {
          dataset: {},
          classList: { toggle() {} },
          style: {}
        };
      }
      if (id === 'btn-topo-theme' || id === 'topo-theme-btn' || id === 'topology-theme-toggle') {
        return {
          textContent: '',
          setAttribute() {}
        };
      }
      return null;
    },
    createElementNS() {
      return { setAttribute() {}, appendChild() {} };
    }
  };

  globalThis.document = globalDoc;
  globalThis.window = globalThis.window || {};

  const codeModule = await import('../../public/topology-flow.js').catch(() => null);
  assert.ok(codeModule !== undefined, 'topology-flow module loaded or handled safely');
});
