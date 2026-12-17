import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_JS = join(HERE, '..', 'public', 'app.js');

const START_TOKEN = "document.getElementById('evolve-settings-form')?.addEventListener";
const END_TOKEN = 'window.runSelfEvolveFix = async function';

async function readHandlerSlice() {
  const src = await readFile(APP_JS, 'utf8');
  const start = src.indexOf(START_TOKEN);
  assert.ok(start >= 0, 'evolve-settings-form submit handler not found in public/app.js');
  const end = src.indexOf(END_TOKEN, start);
  assert.ok(end > start, 'runSelfEvolveFix anchor not found after evolve-settings-form handler');
  const slice = src.slice(start, end);
  assert.ok(slice.length > 40, 'evolve-settings-form handler slice is too short');
  return slice;
}

test('evolve-settings-form submit uses safeReadJson instead of bare res.json()', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) in evolve-settings-form handler');
  assert.ok(!slice.includes('await res.json()'), 'bare await res.json() must be removed from evolve-settings-form handler');
});

test('evolve-settings-form submit is wrapped in try/catch guard', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('try {'), 'expected try { in evolve-settings-form handler');
  assert.ok(slice.includes('catch (err)'), 'expected catch (err) in evolve-settings-form handler');
  assert.ok(slice.includes('err?.message'), 'expected err?.message in evolve-settings-form handler');
});

test('evolve-settings-form submit checks res.ok && data and reports HTTP status', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('res.ok && data'), 'expected res.ok && data in evolve-settings-form handler');
  assert.ok(slice.includes('data?.error'), 'expected data?.error in evolve-settings-form handler');
  assert.ok(slice.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in evolve-settings-form handler');
  assert.ok(slice.includes('showToast'), 'expected showToast feedback in evolve-settings-form handler');
});

test('evolve-settings-form submit still posts to /api/evolve/settings', async () => {
  const slice = await readHandlerSlice();
  assert.ok(slice.includes('/api/evolve/settings'), 'expected /api/evolve/settings endpoint');
  assert.ok(slice.includes('e.preventDefault()'), 'expected e.preventDefault()');
});
