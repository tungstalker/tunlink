import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no dynamic code execution, no process.cwd().
const here = dirname(fileURLToPath(import.meta.url));
const appPath = join(here, '..', 'public', 'app.js');
const src = readFileSync(appPath, 'utf8');

const START = "document.getElementById('nas-drive-form')?.addEventListener('submit'";
const END = "document.getElementById('btn-nas-autoprovision')";

test('nas-drive-form submit handler is located in public/app.js', () => {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'Khong tim thay handler submit cua nas-drive-form trong public/app.js');
  const end = src.indexOf(END, start);
  assert.ok(end > start, 'Khong tim thay moc ket thuc (btn-nas-autoprovision) sau handler nas-drive-form');
});

test('nas-drive-form submit handler uses safeReadJson + try/catch (no raw res.json)', () => {
  const start = src.indexOf(START);
  const end = src.indexOf(END, start);
  const handlerSrc = src.slice(start, end);

  assert.match(handlerSrc, /try\s*\{/, 'Handler phai co khoi try {');
  assert.ok(
    handlerSrc.includes('await safeReadJson(res)'),
    'Handler phai doc response bang await safeReadJson(res)'
  );
  assert.ok(
    !handlerSrc.includes('await res.json()'),
    'Handler khong duoc dung await res.json() tho'
  );
  assert.ok(
    handlerSrc.includes('res.ok && data'),
    'Handler phai kiem tra res.ok && data truoc khi dung data'
  );
  assert.ok(
    handlerSrc.includes('data?.error'),
    'Handler phai dung data?.error (optional chaining) khi bao loi'
  );
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/, 'Handler phai co } catch (err) {');
  assert.ok(
    handlerSrc.includes('err?.message'),
    'Khoi catch phai dung err?.message'
  );
});
