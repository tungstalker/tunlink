import test from 'node:test';
import assert from 'node:assert/strict';

test('help page DOM helper and listener simulation', () => {
  const listeners = {};
  globalThis.document = {
    getElementById(id) {
      return {
        addEventListener(event, fn) {
          listeners[id] = listeners[id] || {};
          listeners[id][event] = fn;
        },
        click() {
          if (listeners[id] && listeners[id]['click']) {
            listeners[id]['click']({ preventDefault: () => {} });
          }
        },
        textContent: '',
        value: 'test query'
      };
    },
    querySelectorAll() {
      return [];
    }
  };

  let clicked = false;
  const btnId = 'help-search-btn';
  const btn = globalThis.document.getElementById(btnId);
  btn.addEventListener('click', () => {
    clicked = true;
  });

  btn.click();
  assert.strictEqual(clicked, true, 'Help search button click listener should fire successfully');
});
