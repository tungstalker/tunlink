import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = readFileSync(join(root, 'public', 'guide.js'), 'utf8');

// Bỏ comment (block + line) để không bắt nhầm ví dụ trong chú thích
const code = raw
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:\\])\/\/.*$/gm, '$1');

test('guide.js: không còn res.json() thiếu .catch()', () => {
  const bad = [];
  const re = /\.json\(\)(\s*\.catch\b)?/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    if (!m[1]) {
      const line = code.slice(0, m.index).split('\n').length;
      bad.push('dòng ' + line + ': .json() không có .catch()');
    }
  }
  assert.deepEqual(bad, [], 'Cần bọc .catch(() => null) tại:\n' + bad.join('\n'));
});

test('guide.js: đủ 4 lời gọi fetch được bọc .json().catch(() => null)', () => {
  const guarded = code.match(/\.json\(\)\s*\.catch\(\s*\(\s*\)\s*=>\s*null\s*\)/g) || [];
  assert.ok(guarded.length >= 4, 'Kỳ vọng >= 4 chỗ, thực tế ' + guarded.length);
});

test('guide.js: giữ nguyên kiểm tra !res.ok || !data?.ok ở cả 4 chỗ', () => {
  const n = (code.match(/!res\.ok\s*\|\|\s*!data\?\.ok/g) || []).length;
  assert.equal(n, 4, 'Số chỗ kiểm tra = ' + n);
});

test('guide.js: cú pháp vẫn hợp lệ sau khi sửa', () => {
  assert.doesNotThrow(() => new Script(raw, { filename: 'public/guide.js' }));
});

test('mô phỏng proxy/Cloudflare trả HTML 502: không ném SyntaxError', async () => {
  const res = {
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON at position 0');
    }
  };
  const data = await res.json().catch(() => null);
  let message = '';
  try {
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || (res.ok ? 'Phản hồi không phải JSON (proxy/CDN trả HTML lỗi).' : 'HTTP ' + res.status));
    }
  } catch (err) {
    message = err.message;
  }
  assert.equal(message, 'HTTP 502');
});
