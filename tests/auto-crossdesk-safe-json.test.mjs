import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appPath = path.resolve(__dirname, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

// Tách thân handler bằng cách đếm cặp ngoặc nhọn từ `=> {` đầu tiên sau marker.
function extractBlock(marker) {
  const start = src.indexOf(marker);
  if (start < 0) return null;
  const arrow = src.indexOf('=>', start);
  const open = src.indexOf('{', arrow);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

test('safeReadJson còn tồn tại và trả null khi body không phải JSON object', async () => {
  const m = src.match(/async function safeReadJson\(res\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m, 'Thiếu hàm safeReadJson trong public/app.js');
  const safeReadJson = new Function(m[0] + '\nreturn safeReadJson;')();
  // Proxy/nginx trả 502 HTML -> res.json() throw -> phải trả null, không crash
  assert.equal(await safeReadJson({ json: async () => { throw new SyntaxError('Unexpected token <'); } }), null);
  assert.equal(await safeReadJson({ json: async () => 'ok' }), null);
  assert.deepEqual(await safeReadJson({ json: async () => ({ ok: true }) }), { ok: true });
});

test('handler crossdesk-form dùng try/catch + safeReadJson (không còn res.json() trần)', () => {
  const block = extractBlock("document.getElementById('crossdesk-form')");
  assert.ok(block, 'Không tìm thấy handler crossdesk-form');
  assert.ok(!/await\s+res\.json\(\)/.test(block), 'crossdesk-form vẫn gọi res.json() trần -> crash khi body không phải JSON');
  assert.match(block, /safeReadJson\(res\)/);
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(/);
  assert.match(block, /data\?\.error/);
});

test('handler btn-cd-rescan dùng try/catch + safeReadJson (không còn res.json() trần)', () => {
  const block = extractBlock("document.getElementById('btn-cd-rescan')");
  assert.ok(block, 'Không tìm thấy handler btn-cd-rescan');
  assert.ok(!/await\s+res\.json\(\)/.test(block), 'btn-cd-rescan vẫn gọi res.json() trần -> crash khi body không phải JSON');
  assert.match(block, /safeReadJson\(res\)/);
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(/);
  assert.match(block, /data\?\.crossdesk\?\.id/);
});
