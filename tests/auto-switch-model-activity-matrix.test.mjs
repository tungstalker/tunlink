import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SERVER_PATH = path.join(REPO, 'src', 'server.mjs');
const src = readFileSync(SERVER_PATH, 'utf8');

test('src/server.mjs hợp lệ về cú pháp', () => {
  execFileSync(process.execPath, ['--check', SERVER_PATH], { stdio: 'pipe' });
  assert.ok(true);
});

test('activityMatrix được khai báo là alias trỏ đúng instance ActivityMatrix duy nhất', () => {
  const instances = src.match(/new\s+ActivityMatrix\s*\(/g) || [];
  assert.ok(instances.length >= 1, 'src/server.mjs phải khởi tạo ActivityMatrix');
  assert.match(
    src,
    /const\s+matrix\s*=\s*new\s+ActivityMatrix\s*\(\s*\)\s*;/,
    'thiếu khởi tạo `const matrix = new ActivityMatrix();`'
  );
  assert.match(
    src,
    /(?:const|let|var)\s+activityMatrix\s*=\s*matrix\s*;/,
    'binding `activityMatrix` phải được khai báo là alias của `matrix`; thiếu nó -> ReferenceError -> HTTP 500 khi switch model'
  );
});

test('helper clearRecentActivityForNode không bao giờ ném lỗi (matrix lỗi / undefined / thiếu method)', () => {
  const m = src.match(/function\s+clearRecentActivityForNode\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m, 'thiếu helper clearRecentActivityForNode trong src/server.mjs');
  const build = new Function('matrix', `return (${m[0]});`);
  assert.doesNotThrow(() => build({ clearNodeRecentActivity: () => { throw new Error('boom'); } })('node-1'));
  assert.doesNotThrow(() => build(undefined)('node-1'));
  assert.doesNotThrow(() => build({})('   '));
  assert.doesNotThrow(() => build({ clearNodeRecentActivity: () => {} })(''));
});

test('switchNodeModelShared dùng helper an toàn thay vì gọi binding có thể thiếu', () => {
  const m = src.match(/const\s+switchNodeModelShared\s*=\s*async[\s\S]*?\n\};/);
  assert.ok(m, 'không tìm thấy switchNodeModelShared trong src/server.mjs');
  assert.match(m[0], /clearRecentActivityForNode\(/);
});

test('route POST /api/peer-ai/switch-model vẫn được đăng ký', () => {
  const modelsRouteSrc = readFileSync(path.join(REPO, 'src', 'routes', 'peer-ai-models-routes.mjs'), 'utf8');
  assert.match(modelsRouteSrc, /\/api\/peer-ai\/switch-model/);
});
