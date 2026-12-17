import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no cwd.
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = 'window.deleteSelfEvolveIssue = async function';
const END = 'let lastMemoryRefreshAt = 0;';

function extractHandler(source) {
  const start = source.indexOf(START);
  if (start < 0) return '';
  const end = source.indexOf(END, start);
  if (end > start) return source.slice(start, end);
  // Fallback: brace matching from the first '{' of the handler.
  const braceStart = source.indexOf('{', start);
  if (braceStart < 0) return '';
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return source.slice(start);
}

test('deleteSelfEvolveIssue guards JSON parsing with safeReadJson + try/catch', () => {
  const handlerSrc = extractHandler(src);
  assert.ok(handlerSrc.length > 0, 'Khong tim thay window.deleteSelfEvolveIssue trong public/app.js');
  assert.ok(handlerSrc.includes('try {'), 'Handler phai duoc boc trong try {');
  assert.ok(handlerSrc.includes('await safeReadJson(res)'), 'Phai dung await safeReadJson(res)');
  assert.ok(!handlerSrc.includes('await res.json()'), 'Khong duoc dung await res.json()');
  assert.ok(handlerSrc.includes('res.ok && data'), 'Phai kiem tra res.ok && data');
  assert.ok(handlerSrc.includes('data?.error'), 'Phai hien thi data?.error khi that bai');
  assert.ok(handlerSrc.includes('} catch (err) {'), 'Phai co } catch (err) {');
  assert.ok(handlerSrc.includes('err?.message'), 'Phai dung err?.message trong catch');
});

test('deleteSelfEvolveIssue still targets the DELETE evolve issue endpoint', () => {
  const handlerSrc = extractHandler(src);
  assert.ok(handlerSrc.includes('/api/evolve/issues/'), 'Phan giu endpoint xoa su co');
  assert.ok(handlerSrc.includes("method: 'DELETE'"), 'Phan giu phuong thuc DELETE');
  assert.ok(handlerSrc.includes('encodeURIComponent(issueId)'), 'Phan giu encode issueId');
});
