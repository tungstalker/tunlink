import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.join(here, '..', 'public', 'app.js');
const full = readFileSync(appPath, 'utf8');

const START = "document.getElementById('btn-check-update').addEventListener('click',";
const END = 'async function setAutoUpdateEnabled(';

function handlerSource() {
  const start = full.indexOf(START);
  assert.notEqual(start, -1, 'missing btn-check-update click handler start marker in public/app.js');
  const end = full.indexOf(END, start);
  assert.notEqual(end, -1, 'missing setAutoUpdateEnabled end marker after btn-check-update handler');
  return full.slice(start, end);
}

test('btn-check-update parses update response with safeReadJson', () => {
  const src = handlerSource();
  assert.equal(src.includes('res.json('), false, 'raw res.json() must be replaced by safeReadJson(res)');
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) call');
});

test('btn-check-update guards non-ok or null payload', () => {
  const src = handlerSource();
  assert.ok(src.includes('!res.ok || !data'), 'expected !res.ok || !data guard');
  assert.ok(src.includes('data?.error'), 'expected optional chaining on data?.error');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status fallback message');
});

test('btn-check-update catch block uses optional chaining on err', () => {
  const src = handlerSource();
  assert.ok(src.includes('err?.message'), 'expected err?.message optional chaining in catch block');
});
