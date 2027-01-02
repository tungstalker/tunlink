import test from 'node:test';
import assert from 'node:assert/strict';

const elements = {};

function makeElement(id) {
  return {
    id,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    style: {},
    textContent: '',
    title: '',
    disabled: false,
    value: '',
    appendChild() {},
    addEventListener() {},
    remove() {},
    getBoundingClientRect() { return { bottom: 10, right: 10 }; },
    contains() { return false; },
    closest() { return null; },
    setAttribute() {},
    removeAttribute() {}
  };
}

function resetElements() {
  for (const key of Object.keys(elements)) delete elements[key];
  elements['stat-aihub-card'] = makeElement('stat-aihub-card');
  elements['stat-aihub'] = makeElement('stat-aihub');
  elements['stat-aihub-warn'] = makeElement('stat-aihub-warn');
}

resetElements();

globalThis.document = {
  readyState: 'complete',
  head: { appendChild() {} },
  body: { appendChild() {} },
  createElement(tag) { return makeElement(tag); },
  getElementById(id) { return elements[id] || null; },
  addEventListener() {}
};

globalThis.window = {
  __tlBrainPickerLoaded: false,
  innerWidth: 800,
  innerHeight: 600,
  TunLinkProfileSession: {
    getActiveProfile() { return 'default'; },
    getAuthHeaders() { return {}; }
  },
  addEventListener() {}
};

globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({
    ok: true,
    config: { mode: 'auto' },
    resolved: {
      summary_label: 'Brain',
      display_name: 'Node A',
      engine: 'ollama',
      model: 'model-a'
    },
    candidates: []
  })
});

const { default: moduleExports } = await import('../../public/orchestrator-brain-picker.js');
const picker = globalThis.window.TunLinkBrainPicker;

test('orchestrator brain picker initializes and binds the card', () => {
  assert.ok(picker);
  assert.equal(typeof picker.refresh, 'function');
  assert.equal(elements['stat-aihub-card'].dataset.tlBrainBound, '1');
});

test('renderLabel degrades gracefully when DOM elements are missing', () => {
  const originalGetElementById = globalThis.document.getElementById;
  globalThis.document.getElementById = () => null;
  assert.doesNotThrow(() => {
    picker._renderLabel({
      resolved: {
        summary_label: 'Brain',
        display_name: 'Node A',
        engine: 'ollama',
        model: 'model-a'
      }
    });
  });
  globalThis.document.getElementById = originalGetElementById;
});

test('setTextSafe handles a null node without throwing', () => {
  assert.doesNotThrow(() => picker._setTextSafe(null, 'ignored'));
});

test('updateFromMesh updates picker state and rendered label', () => {
  picker.updateFromMesh({
    orchestratorBrain: {
      ok: true,
      resolved: {
        summary_label: 'Mesh Brain',
        display_name: 'Mesh Node',
        engine: 'vllm',
        model: 'mesh-model'
      }
    }
  });
  const state = picker._getState();
  assert.ok(state);
  assert.equal(state.resolved.summary_label, 'Mesh Brain');
  assert.equal(elements['stat-aihub'].textContent, 'Mesh Brain ▾');
});

test('refresh fetches and stores orchestrator state', async () => {
  const result = await picker.refresh();
  assert.ok(result);
  assert.equal(result.ok, true);
  assert.equal(picker._getState().resolved.model, 'model-a');
});
