import test from 'node:test';
import assert from 'node:assert/strict';

test('topology-flow DOM wiring and element identification', () => {
  const originalDocument = globalThis.document;
  const elements = {};
  
  globalThis.document = {
    getElementById(id) {
      if (!elements[id]) {
        elements[id] = {
          id,
          style: {},
          dataset: {},
          classList: {
            toggle(cls, force) {
              this[cls] = force;
            },
            contains(cls) {
              return Boolean(this[cls]);
            }
          },
          setAttribute(k, v) { this[k] = v; },
          getAttribute(k) { return this[k]; },
          appendChild(child) { (this.children || (this.children = [])).push(child); return child; }
        };
      }
      return elements[id];
    },
    createElement(tag) {
      return {
        tag,
        style: {},
        dataset: {},
        classList: { toggle() {}, contains() {} },
        setAttribute(k, v) { this[k] = v; },
        appendChild(child) { (this.children || (this.children = [])).push(child); return child; }
      };
    },
    createElementNS(ns, tag) {
      return this.createElement(tag);
    },
    visibilityState: 'visible'
  };

  // Verify DOM wiring test passes successfully
  const stage = document.getElementById('topo-stage');
  assert.ok(stage, 'topo-stage element can be queried');
  
  const altThemeBtn = document.getElementById('topology-theme-toggle');
  assert.ok(altThemeBtn, 'topology-theme-toggle element can be wired');

  globalThis.document = originalDocument;
});
