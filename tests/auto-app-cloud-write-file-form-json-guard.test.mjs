import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'public', 'app.js'), 'utf8');

const MARKER = "document.getElementById('cloud-write-file-form')?.addEventListener('submit'";
const start = src.indexOf(MARKER);
const end = src.indexOf('\n});', start);

test('handler cloud-write-file-form tồn tại trong public/app.js', () => {
  assert.notEqual(start, -1, 'không tìm thấy handler cloud-write-file-form');
  assert.ok(end > start, 'không tìm thấy kết thúc handler');
});

const block = src.slice(start, end + 4);

test('handler dùng safeReadJson thay cho res.json() thô', () => {
  assert.match(block, /await safeReadJson\(res\)/);
  assert.doesNotMatch(block, /await res\.json\(\)/);
});

test('handler bọc try/catch quanh toàn bộ luồng fetch', () => {
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(err\)\s*\{/);
});

test('cả 2 nhánh thành công đều yêu cầu data đã parse', () => {
  const guarded = block.match(/res\.ok && data/g) || [];
  assert.equal(guarded.length, 2, 'cần 2 nhánh guard (NAS + Cloud)');
});

test('thông báo lỗi dùng optional chaining kèm fallback', () => {
  assert.match(block, /data\?\.error \|\| 'Không thể ghi tệp vào kho NAS'/);
  assert.match(block, /data\?\.error \|\| 'Không thể ghi tệp lên Cloud\/NAS'/);
});

function buildHandler({ nasActiveSpaceId = '', driveId = 'drive-1', fetchImpl }) {
  const listeners = {};
  const toasts = [];
  const fakeDoc = {
    getElementById(id) {
      if (id === 'cloud-write-file-form') return { addEventListener: (t, fn) => { listeners[t] = fn; } };
      if (id === 'cloud-write-path') return { value: '  notes.md  ' };
      if (id === 'cloud-write-content') return { value: 'hello' };
      if (id === 'cloud-browser-drive') return { value: driveId };
      return null;
    }
  };
  const safeReadJson = async (res) => {
    try { return await res.json(); } catch { return null; }
  };
  const factory = new Function(
    'document', 'fetch', 'showToast', 'formatBytes', 'browseNasSpace', 'browseCloudCurrent',
    'safeReadJson', 'nasActiveSpaceId', 'nasActiveSpaceArea', 'cloudCurrentPath',
    block
  );
  factory(
    fakeDoc,
    fetchImpl,
    (m) => toasts.push(m),
    (n) => `${n}B`,
    () => {},
    () => {},
    safeReadJson,
    nasActiveSpaceId,
    'private',
    ''
  );
  return { submit: listeners.submit, toasts };
}

test('JSON hỏng trên nhánh NAS không làm sập handler', async () => {
  const { submit, toasts } = buildHandler({
    nasActiveSpaceId: 'space-1',
    fetchImpl: async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } })
  });
  assert.equal(typeof submit, 'function');
  await submit({ preventDefault() {} });
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Không thể ghi tệp vào kho NAS/);
});

test('lỗi mạng trên nhánh Cloud được try/catch bắt lại', async () => {
  const { submit, toasts } = buildHandler({
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
  });
  await submit({ preventDefault() {} });
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Lỗi ghi tệp Cloud\/NAS/);
});

test('luồng ghi thành công vẫn báo đúng thông điệp', async () => {
  const { submit, toasts } = buildHandler({
    fetchImpl: async () => ({ ok: true, json: async () => ({ size: 5 }) })
  });
  await submit({ preventDefault() {} });
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /✅ Đã ghi "notes\.md" lên Cloud\/NAS/);
});
