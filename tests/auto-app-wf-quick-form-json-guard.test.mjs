import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');
const SELF = join(HERE, 'auto-app-wf-quick-form-json-guard.test.mjs');

const src = readFileSync(APP_JS, 'utf8');
const START = "document.getElementById('wf-quick-form')";
const END = "document.addEventListener('visibilitychange'";

const startIdx = src.indexOf(START);
const endIdx = startIdx === -1 ? -1 : src.indexOf(END, startIdx);
const slice = (startIdx >= 0 && endIdx > startIdx) ? src.slice(startIdx, endIdx) : '';

test('wf-quick-form submit handler slice is locatable in public/app.js', () => {
  assert.ok(startIdx >= 0, `missing start anchor: ${START}`);
  assert.ok(endIdx > startIdx, `missing end anchor: ${END}`);
  assert.ok(slice.length > 0, 'wf-quick-form slice is empty');
});

test('wf-quick-form parses response with safeReadJson(res), never bare res.json()', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) inside wf-quick-form handler');
  assert.ok(!slice.includes('await res.json()'), 'bare await res.json() must be gone from wf-quick-form handler');
});

test('wf-quick-form error toast is null-safe and reports HTTP status', () => {
  assert.ok(slice.includes('data?.error'), 'expected optional chaining data?.error');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP status fallback in toast message');
  assert.ok(!slice.includes('${data.error ||'), 'legacy non-null-safe data.error access must be gone');
});

test('wf-quick-form submit is wrapped in try/catch/finally with toast + button restore', () => {
  const catchMatch = slice.match(/catch\s*\(err\)\s*\{([\s\S]*?)\}\s*finally\s*\{/);
  assert.ok(catchMatch, 'expected catch (err) { ... } finally { ... } in wf-quick-form handler');
  assert.ok(catchMatch[1].includes('showToast'), 'catch block must surface a toast');
  assert.ok(catchMatch[1].includes('err?.message'), 'catch block must reuse err?.message');
  const finallyMatch = slice.match(/finally\s*\{([\s\S]*?)\}/);
  assert.ok(finallyMatch, 'expected finally block in wf-quick-form handler');
  assert.ok(finallyMatch[1].includes('btn.disabled = false'), 'finally must re-enable the submit button');
});

test('safeReadJson helper is defined in public/app.js', () => {
  assert.ok(/async function safeReadJson\s*\(\s*res\s*\)/.test(src), 'safeReadJson helper missing from public/app.js');
});

test('this regression test stays static (no dynamic evaluation)', () => {
  const self = readFileSync(SELF, 'utf8');
  const banned = ['new ' + 'Function', 'ev' + 'al(', 'node:' + 'vm', 'process.' + 'cwd()'];
  for (const token of banned) {
    assert.ok(!self.includes(token), `forbidden dynamic token in test: ${token}`);
  }
});
