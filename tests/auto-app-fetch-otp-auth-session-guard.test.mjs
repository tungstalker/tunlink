import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(here, '..', 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START = 'window.fetchOtpForAuthSession = async function';
const END = 'window.cancelAuthAssistSession = async function';

function fetchOtpSlice() {
  const i = appSrc.indexOf(START);
  assert.ok(i >= 0, 'anchor START missing in public/app.js');
  const j = appSrc.indexOf(END, i + START.length);
  assert.ok(j > i, 'anchor END missing in public/app.js');
  return appSrc.slice(i, j);
}

test('fetchOtpForAuthSession wraps slotApiFetch in try/catch', () => {
  const src = fetchOtpSlice();
  assert.ok(src.includes('try {'), 'expected try { guard');
  assert.ok(src.includes('catch (err)'), 'expected catch (err) handler');
  assert.ok(src.includes('err?.message'), 'expected err?.message fallback');
});

test('fetchOtpForAuthSession uses safeReadJson instead of res.json()', () => {
  const src = fetchOtpSlice();
  assert.ok(!src.includes('res.json('), 'must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'must use safeReadJson(res)');
});

test('fetchOtpForAuthSession uses optional chaining and reports HTTP status', () => {
  const src = fetchOtpSlice();
  assert.ok(src.includes('out?.ok'), 'expected out?.ok');
  assert.ok(src.includes('out?.error'), 'expected out?.error');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status in error toast');
});

test('fetchOtpForAuthSession keeps endpoint and session polling', () => {
  const src = fetchOtpSlice();
  assert.ok(src.includes('/api/auth-assist/fetch-otp'), 'expected fetch-otp endpoint');
  assert.ok(src.includes('pollAuthAssistSessions()'), 'expected pollAuthAssistSessions() call');
});
