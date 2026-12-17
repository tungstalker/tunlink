import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = resolve(HERE, '..', 'public', 'app.js');
const SOURCE = readFileSync(APP_JS, 'utf8');

const START = 'window.rotateNasHostPassword = async function';
const END = 'window.deleteNasHostShare = async function';

function handlerSource() {
  const start = SOURCE.indexOf(START);
  assert.ok(start >= 0, 'handler start marker not found');
  const end = SOURCE.indexOf(END, start + START.length);
  assert.ok(end > start, 'handler end marker not found');
  return SOURCE.slice(start, end);
}

test('rotateNasHostPassword handler exists and is scoped to one endpoint', () => {
  const body = handlerSource();
  assert.ok(body.includes('/rotate-password'));
  assert.equal(body.split('/rotate-password').length - 1, 1);
});

test('rotateNasHostPassword wraps fetch in try/catch guard', () => {
  const body = handlerSource();
  const tryIdx = body.indexOf('try {');
  const fetchIdx = body.indexOf('/rotate-password');
  const catchIdx = body.indexOf('catch (err)');
  assert.ok(tryIdx >= 0, 'missing try {');
  assert.ok(catchIdx >= 0, 'missing catch (err)');
  assert.ok(tryIdx < fetchIdx, 'try must open before fetch');
  assert.ok(fetchIdx < catchIdx, 'catch must follow fetch');
});

test('rotateNasHostPassword uses safeReadJson instead of bare res.json()', () => {
  const body = handlerSource();
  assert.ok(body.includes('safeReadJson(res)'));
  assert.equal(body.includes('await res.json()'), false);
});

test('rotateNasHostPassword uses optional chaining and HTTP status fallback', () => {
  const body = handlerSource();
  assert.ok(body.includes('res.ok && data?.ok'));
  assert.ok(body.includes('data?.error'));
  assert.ok(body.includes('HTTP ${res.status}'));
  assert.ok(body.includes('err?.message'));
  assert.ok(body.includes('showToast'));
});
