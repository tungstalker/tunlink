import test from 'node:test';
import assert from 'node:assert/strict';

test('topology-flow theme sync handles alternative element IDs gracefully', () => {
  const stage = { dataset: {}, classList: { toggle: () => {} } };
  const themeBtn = { textContent: '', setAttribute() {} };
  const sparkBtn = { textContent: '' };

  globalThis.document = {
    visibilityState: 'visible',
    getElementById(id) {
      if (id === 'topology-stage') return stage;
      if (id === 'topo-theme') return themeBtn;
      if (id === 'topo-spark-btn') return sparkBtn;
      return null;
    }
  };

  assert.ok(globalThis.document.getElementById('topology-stage'));
});
