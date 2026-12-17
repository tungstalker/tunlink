import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_PATH = join(HERE, '..', 'public', 'app.js');
const SOURCE = readFileSync(APP_PATH, 'utf8');

const FN_START = 'async function uploadFilesToNasChunked()';
const FN_END = "document.getElementById('btn-nas-refresh-drops')?.addEventListener";

function sliceUploadFilesToNasChunked(src) {
  const start = src.indexOf(FN_START);
  assert.notEqual(start, -1, 'khong tim thay ham uploadFilesToNasChunked trong public/app.js');
  const end = src.indexOf(FN_END, start);
  assert.notEqual(end, -1, 'khong tim thay dau danh dau ket thuc cua uploadFilesToNasChunked');
  const body = src.slice(start, end);
  assert.ok(body.length > 500, 'phan than ham uploadFilesToNasChunked bi cat qua ngan');
  return body;
}

const BODY = sliceUploadFilesToNasChunked(SOURCE);

test('uploadFilesToNasChunked doc JSON initRes qua safeReadJson', () => {
  assert.ok(BODY.includes('safeReadJson(initRes)'), 'thieu safeReadJson(initRes)');
  assert.equal(/\binitRes\.json\s*\(/.test(BODY), false, 'van con goi truc tiep initRes.json()');
});

test('uploadFilesToNasChunked doc JSON compRes qua safeReadJson', () => {
  assert.ok(BODY.includes('safeReadJson(compRes)'), 'thieu safeReadJson(compRes)');
  assert.equal(/\bcompRes\.json\s*\(/.test(BODY), false, 'van con goi truc tiep compRes.json()');
});

test('uploadFilesToNasChunked siet guard !ok || !data', () => {
  assert.ok(BODY.includes('!initRes.ok || !initData'), 'thieu guard !initRes.ok || !initData');
  assert.ok(BODY.includes('!compRes.ok || !compData'), 'thieu guard !compRes.ok || !compData');
});

test('uploadFilesToNasChunked catch guard dung err?.message', () => {
  assert.ok(BODY.includes('err?.message'), 'thieu catch guard err?.message');
});
