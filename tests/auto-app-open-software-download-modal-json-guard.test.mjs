import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP_JS_PATH = fileURLToPath(new URL('../public/app.js', import.meta.url));
const appSrc = readFileSync(APP_JS_PATH, 'utf8');

const START_TOKEN = 'function openSoftwareDownloadModal()';
const END_TOKEN = 'function closeSoftwareDownloadModal()';

function sliceSoftwareDownloadModal(src) {
  const start = src.indexOf(START_TOKEN);
  assert.notEqual(start, -1, 'missing openSoftwareDownloadModal() in public/app.js');
  const end = src.indexOf(END_TOKEN, start);
  assert.notEqual(end, -1, 'missing closeSoftwareDownloadModal() in public/app.js');
  return src.slice(start, end);
}

test('openSoftwareDownloadModal guards JSON parsing with safeReadJson(r)', () => {
  const src = sliceSoftwareDownloadModal(appSrc);
  assert.ok(src.includes('safeReadJson(r)'), 'expected safeReadJson(r) inside openSoftwareDownloadModal');
});

test('openSoftwareDownloadModal no longer calls raw r.json(', () => {
  const src = sliceSoftwareDownloadModal(appSrc);
  assert.ok(!src.includes('r.json('), 'raw r.json( must not appear inside openSoftwareDownloadModal');
});

test('installers fetch keeps no-store cache and ok guard', () => {
  const src = sliceSoftwareDownloadModal(appSrc);
  assert.ok(
    src.includes("fetch('/api/download/installers', { cache: 'no-store' })"),
    'installers fetch call signature changed'
  );
  assert.ok(
    src.includes('.then((r) => (r.ok ? safeReadJson(r) : null))'),
    'expected ok-guarded safeReadJson(r) chain'
  );
});
