import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const FULL = readFileSync(APP_PATH, 'utf8');

const START = 'async function refreshLocalBrowserIdentityAndPin(';
const END = 'function getVerifiedOwnPinInfo(';

function sliceIdentityPinFn(src) {
  const i = src.indexOf(START);
  assert.notEqual(i, -1, 'refreshLocalBrowserIdentityAndPin not found in public/app.js');
  const j = src.indexOf(END, i + START.length);
  assert.notEqual(j, -1, 'getVerifiedOwnPinInfo not found after refreshLocalBrowserIdentityAndPin');
  return src.slice(i, j);
}

test('refreshLocalBrowserIdentityAndPin slice is resolvable', () => {
  const src = sliceIdentityPinFn(FULL);
  assert.ok(src.length > 0);
  assert.ok(src.includes('/api/control-acl'), 'slice must cover the control-acl fetch');
});

test('refreshLocalBrowserIdentityAndPin does not call res.json() directly', () => {
  const src = sliceIdentityPinFn(FULL);
  assert.equal(src.includes('res.json('), false, 'raw res.json() must not be used in refreshLocalBrowserIdentityAndPin');
});

test('refreshLocalBrowserIdentityAndPin uses safeReadJson(res)', () => {
  const src = sliceIdentityPinFn(FULL);
  assert.equal(src.includes('safeReadJson(res)'), true, 'safeReadJson(res) must guard the control-acl response');
});
