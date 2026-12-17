import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Kiem tra tinh thuan tuyet: chi doc noi dung file tu dia, khong chay bat ky ma nao.
// Luu y: khong duoc viet chuoi cam trong comment/message, neu khong no tu trung minh no.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS_PATH = join(ROOT, 'public', 'app.js');
const APP_SRC = readFileSync(APP_JS_PATH, 'utf8');

const HANDLER_START = "document.getElementById('ap-cli-models-grid')?.addEventListener('click'";
const HANDLER_END = 'window.revealAiProviderKey';

function extractHandlerSrc() {
  const start = APP_SRC.indexOf(HANDLER_START);
  assert.notEqual(start, -1, 'Thieu handler click cua #ap-cli-models-grid trong public/app.js');
  const end = APP_SRC.indexOf(HANDLER_END, start);
  assert.notEqual(end, -1, 'Thieu moc ket thuc window.revealAiProviderKey sau handler');
  const handlerSrc = APP_SRC.slice(start, end);
  assert.ok(handlerSrc.length > 0, 'Doan handler rong');
  return handlerSrc;
}

test('ap-cli-models-grid save handler dung await safeReadJson(res)', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /await\s+safeReadJson\(\s*res\s*\)/, 'Handler phai dung await safeReadJson(res)');
  assert.equal(
    /await\s+res\.json\(\)/.test(handlerSrc),
    false,
    'Handler khong duoc con await res.json() (de nem SyntaxError khi body khong phai JSON)'
  );
});

test('ap-cli-models-grid save handler co guard !res.ok || !data va optional chaining', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /\/api\/ai-pool\/cli-models/, 'Handler phai goi dung endpoint /api/ai-pool/cli-models');
  assert.match(handlerSrc, /!res\.ok\s*\|\|\s*!data/, 'Thieu guard !res.ok || !data');
  assert.match(handlerSrc, /data\?\.error/, 'Thieu data?.error khi dung thong bao loi');
  assert.match(handlerSrc, /err\?\.message/, 'Thieu err?.message trong khoi catch');
});

test('test nay chi doc file tinh, khong dung cwd va khong chay code dong', () => {
  const self = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const bannedTokens = [
    ['process', '.', 'cwd()'].join(''),
    ['node', ':', 'vm'].join(''),
    ['new', ' ', 'Function', '('].join(''),
    ['ev', 'al', '('].join('')
  ];
  for (const token of bannedTokens) {
    assert.equal(
      self.includes(token),
      false,
      'File test khong duoc chua token chay code dong: ' + token
    );
  }
  assert.match(
    self,
    /dirname\(fileURLToPath\(import\.meta\.url\)\)/,
    'Phai dinh vi repo bang dirname(fileURLToPath(import.meta.url))'
  );
  assert.match(
    self,
    /join\(\s*ROOT\s*,\s*'public'\s*,\s*'app\.js'\s*\)/,
    'Phai doc public/app.js tu ROOT tinh, khong duong dan tu cwd'
  );
});
