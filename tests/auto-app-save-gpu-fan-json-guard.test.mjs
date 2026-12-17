import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static source inspection ONLY: no eval / new Function / vm / process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = resolve(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'async function saveGpuFan(';
const END = "document.getElementById('gpu-fan-pct')";

const startIdx = src.indexOf(START);
const markerIdx = startIdx >= 0 ? src.indexOf(END, startIdx) : -1;
// NOTE: `document.getElementById('gpu-fan-pct')` is ALSO read *inside* saveGpuFan
// (slider value lookup), so slicing straight to the first marker truncates the
// handler before the fetch/JSON part. The reliable end of the handler is the
// closing brace of the function body, which still sits before the marker.
const braceIdx = startIdx >= 0 ? src.indexOf('\n}\n', startIdx) : -1;
const sliceEndIdx = braceIdx > startIdx ? braceIdx + 3 : markerIdx;
const slice = sliceEndIdx > startIdx ? src.slice(startIdx, sliceEndIdx) : '';

test('saveGpuFan slice can be located inside public/app.js', () => {
  assert.ok(startIdx >= 0, 'missing "async function saveGpuFan(" in public/app.js');
  assert.ok(markerIdx > startIdx, 'missing end marker document.getElementById(\'gpu-fan-pct\') after saveGpuFan');
  assert.ok(slice.length > 0, 'saveGpuFan slice is empty');
});

test('saveGpuFan parses the response JSON safely', () => {
  assert.ok(slice.includes('safeReadJson(res)'), 'expected safeReadJson(res) inside saveGpuFan');
  assert.ok(
    !/await\s+res\.json\s*\(\s*\)/.test(slice),
    'bare "await res.json()" must not remain in saveGpuFan'
  );
});

test('saveGpuFan guards non-ok and empty/invalid payloads', () => {
  assert.ok(slice.includes('!res.ok || !d'), 'expected "!res.ok || !d" guard');
  assert.ok(slice.includes('d?.error'), 'expected optional chaining "d?.error"');
});

test('saveGpuFan catch guard uses a safe error message', () => {
  assert.ok(slice.includes('err?.message'), 'expected "err?.message" in catch guard');
  assert.ok(slice.includes('err?.message ||'), 'expected fallback message via "err?.message ||"');
});

test('saveGpuFan still refreshes state via loadGpuFan(id)', () => {
  assert.ok(slice.includes('await loadGpuFan(id)'), 'expected "await loadGpuFan(id)" inside saveGpuFan');
});

test('saveGpuFan slice stays bounded before the gpu-fan-pct handler', () => {
  assert.ok(slice.includes('meshOrLocalFetch'), 'saveGpuFan should still use meshOrLocalFetch');
  assert.ok(slice.length < 6000, 'saveGpuFan slice must stay bounded (got ' + slice.length + ' chars)');
  assert.ok(slice.trimEnd().endsWith('}'), 'saveGpuFan slice should end at the function closing brace');
});
