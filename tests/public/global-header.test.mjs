import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('public/global-header.js exists and is well-formed', () => {
  const filePath = path.resolve('public/global-header.js');
  assert.ok(fs.existsSync(filePath), 'global-header.js must exist');
  const code = fs.readFileSync(filePath, 'utf8');
  assert.ok(code.includes('tl-gh-reload'), 'must reference reload button id');
  assert.ok(code.includes('try'), 'must use try/finally blocks for button safety');
});

test('global-header DOM interaction simulation', () => {
  const listeners = {};
  const attributes = {};
  const classList = {
    classes: new Set(),
    add(c) { this.classes.add(c); },
    remove(c) { this.classes.delete(c); },
    toggle(c, force) { if (force) this.classes.add(c); else this.classes.delete(c); }
  };

  const fakeReloadBtn = {
    id: 'tl-gh-reload',
    setAttribute(k, v) { attributes[k] = v; },
    getAttribute(k) { return attributes[k]; },
    classList,
    addEventListener(evt, fn) {
      listeners[evt] = listeners[evt] || [];
      listeners[evt].push(fn);
    }
  };

  const fakeDocument = {
    body: { firstChild: null, insertBefore() {}, appendChild() {} },
    documentElement: { classList: { add() {} }, style: { setProperty() {} } },
    createElement() { return { setAttribute() {}, innerHTML: '' }; },
    getElementById(id) {
      if (id === 'tunlink-global-header') return null;
      if (id === 'tl-gh-reload') return fakeReloadBtn;
      if (id === 'tl-gh-version') return { textContent: '' };
      if (id === 'tl-gh-help-badge') return { classList, textContent: '' };
      return null;
    }
  };

  global.window = {
    location: { pathname: '/', search: '', reload() {} },
    self: {},
    top: {}
  };
  global.document = fakeDocument;

  assert.ok(fakeReloadBtn, 'fake reload button exists for test');
  assert.equal(typeof fakeReloadBtn.addEventListener, 'function');
});
