import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const FULL = readFileSync(APP_PATH, 'utf8');

const START = "document.getElementById('web-login-form')?.addEventListener('submit',";
const END = "document.getElementById('btn-web-logout')?.addEventListener('click',";

function handlerSrc() {
  const a = FULL.indexOf(START);
  assert.ok(a >= 0, 'web-login-form submit handler not found in public/app.js');
  const b = FULL.indexOf(END, a + START.length);
  assert.ok(b > a, 'btn-web-logout click handler not found after web-login-form submit handler');
  return FULL.slice(a, b);
}

test('web-login-form submit handler has no raw .json( call', () => {
  const src = handlerSrc();
  assert.equal(src.includes('.json('), false, 'raw .json( must be replaced by safeReadJson()');
});

test('web-login-form submit handler guards invite-create with safeReadJson(invRes)', () => {
  const src = handlerSrc();
  const hits = (src.match(/safeReadJson\(invRes\)/g) || []).length;
  assert.ok(hits >= 2, 'expected >= 2 safeReadJson(invRes) calls, found ' + hits);
});

test('web-login-form submit handler guards err.message with optional chaining', () => {
  const src = handlerSrc();
  const hits = (src.match(/err\?\.message/g) || []).length;
  assert.ok(hits >= 2, 'expected >= 2 err?.message guards, found ' + hits);
});
