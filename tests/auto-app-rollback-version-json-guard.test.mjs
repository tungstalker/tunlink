import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = import.meta.url;
const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js'),
  'utf8'
);

const start = src.indexOf('window.rollbackToGitHubVersion = async function');
const end = src.indexOf("document.getElementById('btn-load-gh-versions')", start);
const fnSrc = src.slice(start, end);

test('rollbackToGitHubVersion exists and can be sliced', () => {
  assert.ok(start >= 0, 'khong tim thay window.rollbackToGitHubVersion trong public/app.js');
  assert.ok(end > start, 'khong tim thay moc ket thuc (btn-load-gh-versions) sau ham rollback');
  assert.ok(fnSrc.length > 200, 'doan cat qua ngan, sai moc cat');
});

test('rollbackToGitHubVersion dung safeReadJson thay cho res.json()', () => {
  assert.match(fnSrc, /await safeReadJson\(res\)/, 'thieu await safeReadJson(res)');
  assert.doesNotMatch(fnSrc, /await res\.json\(\)/, 'van con await res.json() -> crash khi non-JSON');
});

test('rollbackToGitHubVersion co guard !data va fallback message', () => {
  assert.match(fnSrc, /!res\.ok \|\| !data \|\| !data\.ok/, 'thieu guard !data trong dieu kien bao loi');
  assert.match(fnSrc, /data\?\.error/, 'thieu optional chaining cho data?.error');
  assert.match(fnSrc, /data\.message \|\| 'Đã chuyển phiên bản!'/, 'thieu fallback cho data.message');
  assert.match(fnSrc, /err\?\.message \|\| 'Không chuyển được phiên bản'/, 'thieu fallback cho err?.message');
});

test('rollbackToGitHubVersion giu nguyen luong restart/refresh', () => {
  assert.match(fnSrc, /safeReloadAfterUpdate\(/);
  assert.match(fnSrc, /reason: 'rollback-or-update'/);
  assert.match(fnSrc, /minDelayMs: 6500/);
  assert.match(fnSrc, /expectedBootChange: true/);
  assert.match(fnSrc, /loadGitHubVersions\(false\)/);
});
