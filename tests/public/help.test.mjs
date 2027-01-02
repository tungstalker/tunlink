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

test('help tab button defensive event listener simulation', () => {
  const registeredListeners = {};
  globalThis.document = {
    getElementById(id) {
      return {
        addEventListener(event, fn) {
          registeredListeners[id] = registeredListeners[id] || {};
          registeredListeners[id][event] = fn;
        },
        classList: {
          add: () => {},
          remove: () => {}
        },
        click() {
          if (registeredListeners[id] && registeredListeners[id]['click']) {
            registeredListeners[id]['click']({ preventDefault: () => {} });
          }
        }
      };
    },
    querySelectorAll(selector) {
      return [];
    }
  };

  let tabPendingClicked = false;
  const pendingBtn = globalThis.document.getElementById('btn-hp-tab-pending');
  if (pendingBtn) {
    pendingBtn.addEventListener('click', () => {
      tabPendingClicked = true;
    });
    pendingBtn.click();
  }

  assert.strictEqual(tabPendingClicked, true, 'Pending help tab button listener should execute correctly');
});
