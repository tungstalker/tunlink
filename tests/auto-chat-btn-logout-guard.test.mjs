import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CHAT_JS_URL = new URL('../public/chat.js', import.meta.url);
const START = "document.getElementById('btn-logout')?.addEventListener('click', async () => {";
const END = "document.getElementById('btn-toggle-cfg')?.addEventListener('click',";

function readChatJs() {
  return readFileSync(CHAT_JS_URL, 'utf8');
}

function extractLogoutHandler() {
  const src = readChatJs();
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'btn-logout click handler not found in public/chat.js');
  let end = src.indexOf(END, start + START.length);
  if (end < 0) end = src.length;
  const slice = src.slice(start, end);
  assert.ok(slice.length > 0, 'btn-logout handler slice is empty');
  return slice;
}

test('logout handler wraps fetch in try/catch', () => {
  const handler = extractLogoutHandler();
  assert.ok(handler.includes('try {'), 'expected try { in logout handler');
  assert.ok(handler.includes('catch (err)'), 'expected catch (err) in logout handler');
});

test('logout handler validates response with safeReadJson and res.ok', () => {
  const handler = extractLogoutHandler();
  assert.ok(handler.includes('safeReadJson(res)'), 'expected safeReadJson(res) in logout handler');
  assert.ok(handler.includes('res.ok'), 'expected res.ok check in logout handler');
});

test('logout handler reports error details to the user', () => {
  const handler = extractLogoutHandler();
  assert.ok(handler.includes('out?.error'), 'expected out?.error in logout handler');
  assert.ok(handler.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} in logout handler');
  assert.ok(handler.includes('err?.message'), 'expected err?.message in logout handler');
});

test('logout handler no longer reloads unconditionally', () => {
  const handler = extractLogoutHandler();
  const unguarded = "await fetch('/api/auth/logout', { method: 'POST' });\n  window.location.reload();";
  assert.ok(!handler.includes(unguarded), 'logout handler still reloads without checking the response');
});
