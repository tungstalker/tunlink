import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = resolve(HERE, '..', 'public', 'app.js');
const SRC = readFileSync(APP_JS, 'utf8');

const START = "document.getElementById('btn-save-ally-defaults')?.addEventListener";
const END = 'function getSwarmsList()';

function handlerSlice() {
  const start = SRC.indexOf(START);
  assert.notEqual(start, -1, 'missing btn-save-ally-defaults click handler');
  const end = SRC.indexOf(END, start);
  assert.notEqual(end, -1, 'missing getSwarmsList() boundary');
  const code = SRC.slice(start, end);
  assert.ok(code.length > 40, 'handler slice too short');
  return code;
}

test('save-ally-defaults: uses safeReadJson(res) instead of bare await res.json()', () => {
  const code = handlerSlice();
  assert.ok(code.includes('safeReadJson(res)'), 'safeReadJson(res) not used');
  assert.ok(!code.includes('await res.json()'), 'bare await res.json() still present');
});

test('save-ally-defaults: guard is !res.ok || !data || data.ok === false', () => {
  const code = handlerSlice();
  assert.ok(
    code.includes('!res.ok || !data || data.ok === false'),
    'null-data guard missing'
  );
});

test('save-ally-defaults: toast uses data?.error and HTTP ${res.status}', () => {
  const code = handlerSlice();
  assert.ok(code.includes('data?.error'), 'data?.error optional chaining missing');
  assert.ok(code.includes('HTTP ${res.status}'), 'HTTP status fallback missing');
});

test('save-ally-defaults: catch guard uses err?.message', () => {
  const code = handlerSlice();
  const catchAt = code.lastIndexOf('} catch (err) {');
  assert.notEqual(catchAt, -1, 'missing catch (err) guard');
  const tail = code.slice(catchAt);
  assert.ok(tail.includes('err?.message'), 'err?.message optional chaining missing');
  assert.ok(!tail.includes('err.message'), 'bare err.message still used in catch guard');
});

test('save-ally-defaults: still awaits loadAllianceDefaultSettings() after save', () => {
  const code = handlerSlice();
  assert.match(code, /await\s+(?:window\.)?loadAllianceDefaultSettings\(\)/);
});
