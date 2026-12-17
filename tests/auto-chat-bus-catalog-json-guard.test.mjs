import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAT_JS_PATH = resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS_PATH, 'utf8');
const lines = src.split(/\r?\n/);

// `await res.json()` KHÔNG kèm `.catch(...)` => lời gọi trần, dễ throw khi server trả HTML/rỗng.
const BARE_JSON_SRC = 'await\\s+res\\.json\\(\\)(?!\\s*\\.\\s*catch)';

function findAllBareJsonCalls(source) {
  const re = new RegExp(BARE_JSON_SRC, 'g');
  const hits = [];
  let m = re.exec(source);
  while (m !== null) {
    hits.push(m.index);
    m = re.exec(source);
  }
  return hits;
}

function lineIndexOf(source, index) {
  return source.slice(0, index).split('\n').length - 1;
}

function blockFromAnchor(anchor, windowLines = 45) {
  const idx = src.indexOf(anchor);
  assert.notEqual(idx, -1, `Không tìm thấy anchor trong public/chat.js: ${anchor}`);
  const startLine = lineIndexOf(src, idx);
  return lines.slice(startLine, startLine + windowLines).join('\n');
}

function extractSafeReadJson() {
  const defRe = /function\s+safeReadJson\s*\(/;
  const m = defRe.exec(src);
  assert.ok(m, 'public/chat.js phải định nghĩa hàm safeReadJson()');
  const braceStart = src.indexOf('{', m.index + m[0].length);
  assert.notEqual(braceStart, -1, 'Không tìm thấy dấu { mở của safeReadJson()');
  let depth = 0;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { start: m.index, end: i + 1, body: src.slice(m.index, i + 1) };
    }
  }
  throw new Error('Không tìm thấy dấu } đóng của safeReadJson()');
}

test('dock-bus-form: dùng safeReadJson(res) + guard !data thay cho await res.json() trần', () => {
  const block = blockFromAnchor("document.getElementById('dock-bus-form')?.addEventListener('submit', async (e) => {");
  assert.match(block, /const data = await safeReadJson\(res\);/, 'dock-bus-form phải gọi await safeReadJson(res)');
  assert.equal(findAllBareJsonCalls(block).length, 0, 'dock-bus-form không được còn await res.json() trần');
  assert.match(block, /if \(!res\.ok \|\| !data\) return showToast\(/, 'dock-bus-form phải guard !data');
  assert.match(block, /data\?\.error \|\| 'Không gửi được AI Bus'/, 'phải dùng optional chaining data?.error');
  assert.match(block, /msgInput\.value = '';/, 'giữ nguyên logic xoá ô nhập sau khi gửi');
  assert.match(block, /data\.tickResult\?\.triggered\?\.length \|\| 0/, 'giữ nguyên logic đếm tickResult.triggered');
  assert.match(block, /fetchChatState\(\);/, 'giữ nguyên logic fetchChatState()');
});

test('triggerLiveModelCatalogRefresh: dùng safeReadJson(res) + guard !data', () => {
  const block = blockFromAnchor('async function triggerLiveModelCatalogRefresh()');
  assert.match(block, /const data = await safeReadJson\(res\);/, 'phải gọi await safeReadJson(res)');
  assert.equal(findAllBareJsonCalls(block).length, 0, 'không được còn await res.json() trần');
  assert.match(block, /if \(!res\.ok \|\| !data \|\| data\.ok === false\) \{/, 'phải guard !data alongside data.ok === false');
  assert.match(block, /data\?\.error \|\| 'Không quét được danh mục model'/, 'phải dùng optional chaining data?.error');
  assert.match(block, /data\.catalog && chatState/, 'giữ nguyên logic cập nhật chatState.modelCatalog');
  assert.match(block, /renderModelCatalogModule\(data\.catalog\);/, 'giữ nguyên logic render catalog');
});

test('toàn bộ public/chat.js chỉ còn đúng 1 lần await res.json() trần, nằm trong safeReadJson', () => {
  const helper = extractSafeReadJson();
  assert.match(helper.body, /res\.json\(\)/, 'safeReadJson phải là nơi bọc res.json()');
  const hits = findAllBareJsonCalls(src);
  assert.equal(hits.length, 1, `public/chat.js còn ${hits.length} lời gọi await res.json() trần (chỉ được phép đúng 1, bên trong safeReadJson)`);
  const only = hits[0];
  assert.ok(only >= helper.start && only < helper.end, 'lời gọi await res.json() duy nhất phải nằm bên trong thân safeReadJson');
});
