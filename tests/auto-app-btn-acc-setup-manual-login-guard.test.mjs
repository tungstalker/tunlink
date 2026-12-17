import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const src = readFileSync(APP_PATH, 'utf8');

const START = "document.getElementById('btn-acc-setup-manual-login')?.addEventListener('click',";
const END = "document.getElementById('btn-acc-setup-autopilot')?.addEventListener('click',";

test('btn-acc-setup-manual-login handler is guarded with try/catch + safeReadJson', () => {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'manual-login handler start marker not found in public/app.js');

  const end = src.indexOf(END, start + START.length);
  assert.ok(end > start, 'autopilot handler end marker not found after manual-login handler');

  const slice = src.slice(start, end);

  assert.equal(slice.includes('res.json('), false, 'handler must not call res.json() directly');
  assert.ok(slice.includes('safeReadJson(res)'), 'handler must parse response via safeReadJson(res)');
  assert.ok(slice.includes('data?.error'), 'handler must read error via optional chaining data?.error');
  assert.ok(slice.includes('HTTP ${res.status}'), 'handler must surface HTTP status in failure toast');
  assert.ok(slice.includes('try {'), 'handler must wrap the fetch call in try');
  assert.ok(slice.includes('catch (err)'), 'handler must catch errors');
  assert.ok(slice.includes('err?.message'), 'handler must surface err?.message');
});

test('btn-acc-setup-manual-login handler still calls slotApiFetch and fetchMesh', () => {
  const start = src.indexOf(START);
  const end = src.indexOf(END, start + START.length);
  const slice = src.slice(start, end);

  assert.ok(slice.includes('slotApiFetch('), 'handler must still use slotApiFetch');
  assert.ok(slice.includes('fetchMesh()'), 'handler must still refresh mesh after login');
});
