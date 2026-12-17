import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = resolve(repoRoot, 'public', 'app.js');
const fullSrc = readFileSync(appPath, 'utf8');

const START = 'async function generateMobileQrInvite()';
const END = 'function openMobileAppModal()';

function sliceGenerateMobileQrInvite() {
  const start = fullSrc.indexOf(START);
  assert.ok(start >= 0, 'generateMobileQrInvite() declaration not found in public/app.js');
  const end = fullSrc.indexOf(END, start + START.length);
  assert.ok(end > start, 'openMobileAppModal() marker not found after generateMobileQrInvite()');
  return fullSrc.slice(start, end);
}

test('generateMobileQrInvite does not call res.json() directly', () => {
  const src = sliceGenerateMobileQrInvite();
  assert.equal(src.includes('res.json('), false, 'raw res.json() call must be removed');
});

test('generateMobileQrInvite parses the response via safeReadJson(res)', () => {
  const src = sliceGenerateMobileQrInvite();
  assert.ok(src.includes('safeReadJson(res)'), 'expected safeReadJson(res) usage');
});

test('generateMobileQrInvite guards on !res.ok || !data', () => {
  const src = sliceGenerateMobileQrInvite();
  assert.ok(src.includes('!res.ok || !data'), 'expected combined !res.ok || !data guard');
});

test('generateMobileQrInvite reads error with optional chaining and HTTP status', () => {
  const src = sliceGenerateMobileQrInvite();
  assert.ok(src.includes('data?.error'), 'expected optional chaining on data.error');
  assert.ok(src.includes('HTTP ${res.status}'), 'expected HTTP status in fallback message');
});

test('generateMobileQrInvite catch block uses err?.message with fallback', () => {
  const src = sliceGenerateMobileQrInvite();
  assert.ok(src.includes('err?.message'), 'expected optional chaining on err.message');
});
