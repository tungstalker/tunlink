import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const FULL = readFileSync(APP_PATH, 'utf8');

const START_TOKEN = 'function schedulePeerTelemetryFallback(node)';
const END_TOKEN = 'const revealedHomeCardPins = new Set();';

function sliceFallbackSource() {
  const start = FULL.indexOf(START_TOKEN);
  assert.notEqual(start, -1, 'missing anchor: ' + START_TOKEN);
  const end = FULL.indexOf(END_TOKEN, start);
  assert.notEqual(end, -1, 'missing anchor after fallback: ' + END_TOKEN);
  return FULL.slice(start, end);
}

test('schedulePeerTelemetryFallback source slice is resolvable', () => {
  const src = sliceFallbackSource();
  assert.ok(src.length > 0, 'slice must not be empty');
  assert.ok(src.includes('/api/mesh/telemetry'), 'slice must contain the telemetry endpoint');
});

test('schedulePeerTelemetryFallback does not call raw r.json()', () => {
  const src = sliceFallbackSource();
  assert.equal(src.includes('r.json('), false, 'raw r.json() must be removed from schedulePeerTelemetryFallback');
});

test('schedulePeerTelemetryFallback uses safeReadJson(r) guard', () => {
  const src = sliceFallbackSource();
  assert.equal(src.includes('safeReadJson(r)'), true, 'schedulePeerTelemetryFallback must use safeReadJson(r)');
});
