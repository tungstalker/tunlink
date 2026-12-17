import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(root, 'public', 'chat.js'), 'utf8');

function handlerBlock(marker) {
  const i = src.indexOf(marker);
  assert.ok(i >= 0, `Không tìm thấy marker: ${marker}`);
  const end = src.indexOf('\n  });', i);
  assert.ok(end > i, `Không tìm thấy kết thúc handler cho: ${marker}`);
  return src.slice(i, end + 6);
}

function fnBlock(name) {
  const i = src.indexOf(`async function ${name}(`);
  assert.ok(i >= 0, `Không tìm thấy hàm: ${name}`);
  const end = src.indexOf('\n}\n', i);
  assert.ok(end > i, `Không tìm thấy kết thúc hàm: ${name}`);
  return src.slice(i, end + 3);
}

test('sr-skill-form: fetch+parse nằm trong try/catch và dùng safeReadJson', () => {
  const block = handlerBlock("document.getElementById('sr-skill-form')?.addEventListener('submit'");
  assert.match(block, /try\s*\{/);
  assert.match(block, /catch\s*\(err\)/);
  assert.match(block, /await safeReadJson\(res\)/);
  assert.doesNotMatch(block, /await res\.json\(\)/);
  assert.match(block, /!out \|\| !out\.ok/);
  assert.match(block, /out\?\.error/);
});

test('sr-skill-form: số ngoặc try/catch cân bằng trong handler', () => {
  const block = handlerBlock("document.getElementById('sr-skill-form')?.addEventListener('submit'");
  const opens = (block.match(/\{/g) || []).length;
  const closes = (block.match(/\}/g) || []).length;
  assert.equal(opens, closes, `Lệch ngoặc nhọn: {=${opens} }=${closes}`);
});

test('fetchSkillsRulesState: không còn res.json() trần', () => {
  const block = fnBlock('fetchSkillsRulesState');
  assert.doesNotMatch(block, /await res\.json\(\)/);
  assert.match(block, /await safeReadJson\(res\)/);
});
