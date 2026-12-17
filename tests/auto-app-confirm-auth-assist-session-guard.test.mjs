import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(here, '..', 'public', 'app.js');
const full = readFileSync(appPath, 'utf8');

const START = 'window.confirmAuthAssistSession = async function';
const END = 'window.fetchOtpForAuthSession = async function';

function sliceFn() {
  const i = full.indexOf(START);
  const j = full.indexOf(END);
  assert.ok(i >= 0, 'start marker not found in public/app.js');
  assert.ok(j > i, 'end marker not found after start marker');
  return full.slice(i, j);
}

test('confirmAuthAssistSession parses body via safeReadJson(res), not res.json()', () => {
  const src = sliceFn();
  assert.ok(!src.includes('res.json('), 'must not call res.json() directly');
  assert.ok(src.includes('safeReadJson(res)'), 'must parse body via safeReadJson(res)');
});

test('confirmAuthAssistSession guards optional response fields and reports status', () => {
  const src = sliceFn();
  assert.ok(src.includes('out?.ok'), 'must check out?.ok');
  assert.ok(src.includes('out?.error'), 'must surface out?.error');
  assert.ok(src.includes('HTTP ${res.status}'), 'must include HTTP status fallback');
});

test('confirmAuthAssistSession wraps the request in try/catch', () => {
  const src = sliceFn();
  assert.ok(src.includes('try {'), 'must wrap request in try block');
  assert.ok(src.includes('catch (err)'), 'must catch err');
  assert.ok(src.includes('err?.message'), 'must use err?.message in failure toast');
});

test('confirmAuthAssistSession keeps endpoint, payload and refresh behavior', () => {
  const src = sliceFn();
  assert.ok(src.includes('/api/auth-assist/confirm'), 'must keep confirm endpoint');
  assert.ok(src.includes('slotApiFetch('), 'must keep slotApiFetch routing');
  assert.ok(src.includes('sessionId'), 'must keep sessionId payload');
  assert.ok(src.includes('approved'), 'must keep approved flag');
  assert.ok(src.includes('pollAuthAssistSessions()'), 'must refresh sessions on success');
});
