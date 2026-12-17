import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ISS-162f3347: 5 hàm window.* Skills/Rules trong public/chat.js phải dùng
// safeReadJson(res) (không throw khi body không phải JSON) và guard `!out`
// + `out?.error` để không crash khi server trả HTML/empty body.
// Test này CHỈ static-analyze source, không eval/new Function, không cần DOM.

const HERE = dirname(fileURLToPath(import.meta.url));
const CHAT_JS = resolve(HERE, '..', 'public', 'chat.js');
const src = readFileSync(CHAT_JS, 'utf8');

function extractFnBody(source, header) {
  const start = source.indexOf(header);
  assert.notEqual(start, -1, `Thiếu hàm ${header} trong public/chat.js`);
  const braceStart = source.indexOf('{', start);
  assert.notEqual(braceStart, -1, `Thiếu dấu { mở của ${header}`);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Không tìm thấy dấu } đóng của ${header}`);
}

const TARGETS = [
  { header: 'window.toggleLocalSkill = async function', label: 'toggleLocalSkill', msg: 'Lỗi bật/tắt Skill' },
  { header: 'window.deleteLocalSkill = async function', label: 'deleteLocalSkill', msg: 'Không xóa được Skill' },
  { header: 'window.toggleLocalRule = async function', label: 'toggleLocalRule', msg: 'Lỗi bật/tắt Rule' },
  { header: 'window.deleteLocalRule = async function', label: 'deleteLocalRule', msg: 'Không xóa được Rule' },
  { header: 'window.installBuiltinSkillOrRule = async function', label: 'installBuiltinSkillOrRule', msg: 'Không cài được mẫu' }
];

test('public/chat.js có định nghĩa safeReadJson để tái sử dụng', () => {
  assert.match(
    src,
    /(?:async\s+)?function\s+safeReadJson|safeReadJson\s*=\s*(?:async\s*)?(?:function|\()/,
    'Thiếu định nghĩa safeReadJson trong public/chat.js'
  );
});

for (const t of TARGETS) {
  test(`${t.label}: dùng await safeReadJson(res) thay cho await res.json()`, () => {
    const body = extractFnBody(src, t.header);
    assert.ok(body.includes(t.msg), `${t.label}: mất thông báo lỗi gốc "${t.msg}"`);
    assert.ok(
      body.includes('await safeReadJson(res)'),
      `${t.label}: chưa dùng await safeReadJson(res)`
    );
    assert.ok(
      !/await\s+res\.json\s*\(/.test(body),
      `${t.label}: vẫn còn await res.json() (dễ throw khi body không phải JSON)`
    );
  });

  test(`${t.label}: guard !out và out?.error an toàn`, () => {
    const body = extractFnBody(src, t.header);
    assert.ok(
      body.includes('if (!res.ok || !out || !out.ok)'),
      `${t.label}: thiếu guard !out trong điều kiện kiểm tra kết quả`
    );
    assert.ok(
      body.includes('out?.error'),
      `${t.label}: chưa dùng out?.error khi đọc thông báo lỗi`
    );
    assert.ok(
      !/\$\{\s*out\.error\b/.test(body),
      `${t.label}: vẫn truy cập out.error không an toàn trong template string`
    );
  });
}

test('cụm 5 hàm window.* Skills/Rules không còn res.json() trần', () => {
  const bodies = TARGETS.map((t) => extractFnBody(src, t.header)).join('\n');
  const bad = bodies.match(/await\s+res\.json\s*\(\s*\)/g) || [];
  assert.equal(bad.length, 0, `Còn ${bad.length} lần await res.json() trong cụm Skills/Rules`);
});
