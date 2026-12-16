/**
 * Regression test (iss-f2be1496): 9 nút Export/Copy API Key bị trùng HTML ID nên không bấm được.
 * Kiểm chứng:
 *  1) public/index.html không còn ID trùng lặp cho các nút Export/Copy API Key.
 *  2) public/index.html có đủ 4 nút cho mỗi data-ap-export (txt/csv/copy) => 12 nút, ID duy nhất.
 *  3) public/app.js gắn listener cho cả 12 nút qua querySelectorAll('[data-ap-export="..."]').
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(resolve(ROOT, 'public/index.html'), 'utf8');
const appJs = readFileSync(resolve(ROOT, 'public/app.js'), 'utf8');

const KINDS = ['txt', 'csv', 'copy'];
const LEGACY_IDS = ['btn-ap-export-txt', 'btn-ap-export-csv', 'btn-ap-copy-all-keys'];

function parseButtons(src) {
  const tags = src.match(/<button\b[^>]*>/gi) || [];
  return tags.map((tag) => ({
    tag,
    id: (tag.match(/\bid\s*=\s*"([^"]*)"/i) || [])[1] || '',
    exp: (tag.match(/\bdata-ap-export\s*=\s*"([^"]*)"/i) || [])[1] || ''
  }));
}

const buttons = parseButtons(html);
const exportButtons = buttons.filter((b) => KINDS.includes(b.exp));

function countId(id) {
  const re = new RegExp('\\bid="' + id + '"', 'g');
  return (html.match(re) || []).length;
}

test('index.html: 3 ID nút Export/Copy API Key không còn bị trùng lặp', () => {
  for (const id of LEGACY_IDS) {
    assert.equal(countId(id), 1, `ID "${id}" phải xuất hiện đúng 1 lần (thực tế ${countId(id)} lần)`);
  }
});

test('index.html: đủ 4 nút cho mỗi data-ap-export (txt/csv/copy) = 12 nút', () => {
  for (const kind of KINDS) {
    const list = exportButtons.filter((b) => b.exp === kind);
    assert.equal(list.length, 4, `Thiếu nút data-ap-export="${kind}" (mong đợi 4, thực tế ${list.length})`);
  }
  assert.equal(exportButtons.length, 12, 'Tổng số nút data-ap-export phải là 12 (4 bảng x 3 nút)');
});

test('index.html: 12 nút Export/Copy API Key có ID duy nhất, không trùng lặp', () => {
  const ids = exportButtons.map((b) => b.id);
  assert.ok(ids.every((id) => id.length > 0), 'Mọi nút data-ap-export đều phải có id');
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(dup, [], `Phát hiện ID trùng lặp: ${JSON.stringify(dup)}`);
  for (const kind of KINDS) {
    const group = exportButtons.filter((b) => b.exp === kind).map((b) => b.id);
    assert.equal(new Set(group).size, 4, `Nhóm "${kind}" phải có 4 ID khác nhau`);
  }
});

test('index.html: nhóm 1 giữ nguyên ID cũ để tương thích ngược', () => {
  for (const kind of KINDS) {
    const first = exportButtons.find((b) => b.exp === kind);
    assert.ok(first && LEGACY_IDS.includes(first.id), `Nút đầu tiên của "${kind}" phải giữ ID cũ`);
  }
});

test('app.js: gắn listener cho mọi nút qua querySelectorAll([data-ap-export=...])', () => {
  for (const kind of KINDS) {
    assert.ok(
      appJs.includes(`querySelectorAll('[data-ap-export="${kind}"]')`),
      `app.js phải dùng querySelectorAll('[data-ap-export="${kind}"]') để phủ cả 4 bảng`
    );
  }
  for (const id of LEGACY_IDS) {
    const re = new RegExp(`getElementById\\(\\s*['"]${id}['"]\\s*\\)`);
    assert.ok(!re.test(appJs), `app.js không còn dùng getElementById('${id}') cho nút có nhiều bản sao`);
  }
});
