import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = readFileSync(join(repoRoot, 'public', 'app.js'), 'utf8');

const START = "document.getElementById('cloud-channel-form')?.addEventListener('submit'";
const END = 'window.testCloudChannel';

function sliceCloudChannelFormHandler(src) {
  const start = src.indexOf(START);
  assert.notEqual(start, -1, 'Không tìm thấy submit handler của cloud-channel-form trong public/app.js');
  const end = src.indexOf(END, start);
  assert.notEqual(end, -1, 'Không tìm thấy mốc kết thúc window.testCloudChannel sau handler cloud-channel-form');
  return src.slice(start, end);
}

test('cloud-channel-form submit handler bọc try/catch quanh fetch', () => {
  const handlerSrc = sliceCloudChannelFormHandler(appSrc);
  assert.ok(handlerSrc.includes('try {'), 'handler phải bắt đầu bằng khối try {');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'handler phải có khối } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'catch phải dùng err?.message để an toàn với lỗi không có message');
});

test('cloud-channel-form submit handler dùng safeReadJson thay cho res.json()', () => {
  const handlerSrc = sliceCloudChannelFormHandler(appSrc);
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'handler phải parse response bằng await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'handler không được dùng await res.json() trần');
});

test('cloud-channel-form submit handler guard res.ok && data và data?.error', () => {
  const handlerSrc = sliceCloudChannelFormHandler(appSrc);
  assert.ok(handlerSrc.includes('res.ok && data'), 'phải kiểm tra đồng thời res.ok và data');
  assert.ok(handlerSrc.includes('data?.error'), 'nhánh lỗi phải dùng optional chaining data?.error');
  assert.ok(!handlerSrc.includes('${data.error}'), 'không được nội suy ${data.error} trực tiếp');
});
