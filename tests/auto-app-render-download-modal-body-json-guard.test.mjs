import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_JS = fileURLToPath(new URL('../public/app.js', import.meta.url));
const SOURCE = readFileSync(APP_JS, 'utf8');

const START = 'function renderDownloadModalBody(';
const END = 'function openDownloadTunLinkModal(';

function sliceDownloadModalBody(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'missing renderDownloadModalBody in public/app.js');
  const end = src.indexOf(END, start + START.length);
  assert.notEqual(end, -1, 'missing openDownloadTunLinkModal in public/app.js');
  return src.slice(start, end);
}

test('renderDownloadModalBody guards /api/mobile/version with safeReadJson', () => {
  const src = sliceDownloadModalBody(SOURCE);
  assert.ok(src.includes("fetch('/api/mobile/version')"), 'expected /api/mobile/version fetch call');
  assert.ok(src.includes('r.ok ? safeReadJson(r) : null'), 'expected r.ok ? safeReadJson(r) : null guard');
});

test('renderDownloadModalBody never calls raw r.json(', () => {
  const src = sliceDownloadModalBody(SOURCE);
  assert.equal(!src.includes('r.json('), true, 'raw r.json( must not appear inside renderDownloadModalBody');
});
