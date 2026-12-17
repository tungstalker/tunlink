import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START = "document.getElementById('btn-cloud-rclone-auth')?.addEventListener('click'";
const END = "document.getElementById('cloud-google-oauth-form')";

function sliceHandler() {
  const start = appSrc.indexOf(START);
  assert.ok(start >= 0, 'Không tìm thấy handler btn-cloud-rclone-auth trong public/app.js');
  const end = appSrc.indexOf(END, start);
  assert.ok(end > start, 'Không tìm thấy mốc cloud-google-oauth-form sau handler btn-cloud-rclone-auth');
  return appSrc.slice(start, end);
}

test('btn-cloud-rclone-auth handler wraps fetch in try/catch', () => {
  const handlerSrc = sliceHandler();
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/);
  assert.ok(handlerSrc.includes('err?.message'));
});

test('btn-cloud-rclone-auth handler uses safeReadJson instead of raw res.json()', () => {
  const handlerSrc = sliceHandler();
  assert.ok(handlerSrc.includes('await safeReadJson(res)'));
  assert.ok(!handlerSrc.includes('await res.json()'));
});

test('btn-cloud-rclone-auth handler validates status and payload safely', () => {
  const handlerSrc = sliceHandler();
  assert.ok(handlerSrc.includes('!res.ok || !data || !data.ok'));
  assert.ok(handlerSrc.includes('data?.error'));
});
