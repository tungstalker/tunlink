import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

// Regex mới phải chấp nhận cả khai báo `const webCtx = ...` lẫn gán lại `webCtx = ...`
// sau khi iss-c5627665 hoisted biến webCtx lên đầu handleRequestInner.
const NEW_WEBCTX_RE = /(?:const\s+)?webCtx\s*=\s*isLocalCompanionRoute/;

test('REG(iss-cfec34ab): assert webCtx không còn ghim cứng từ khoá const', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const testSrc = fs.readFileSync(path.join(ROOT_DIR, 'tests', 'studio-products-mcp.test.mjs'), 'utf8');

  // 1. server.mjs khai báo hoisted `let webCtx` và gán lại trong nhánh auth
  assert.match(serverJs, /let webCtx\s*=\s*\{/);
  assert.ok(
    NEW_WEBCTX_RE.test(serverJs),
    'server.mjs phải có gán webCtx = isLocalCompanionRoute'
  );

  // 2. Regex mới bắt được nhiều dạng viết, nhưng không bắt nhầm biến khác
  assert.ok(NEW_WEBCTX_RE.test('const webCtx = isLocalCompanionRoute'));
  assert.ok(NEW_WEBCTX_RE.test('webCtx = isLocalCompanionRoute'));
  assert.ok(NEW_WEBCTX_RE.test('webCtx=isLocalCompanionRoute'));
  assert.ok(!NEW_WEBCTX_RE.test('const otherCtx = isLocalCompanionRoute'));

  // 3. Test studio-products-mcp đã bỏ assert cũ và dùng regex chấp nhận dạng hoisted
  assert.ok(
    !/assert\.match\(serverJs, \/const webCtx = isLocalCompanionRoute\/\)/.test(testSrc),
    'assert cũ /const webCtx = isLocalCompanionRoute/ sẽ fail khi webCtx được hoisted'
  );
  assert.ok(
    testSrc.includes('webCtx\\s*=\\s*isLocalCompanionRoute'),
    'tests/studio-products-mcp.test.mjs phải dùng regex chấp nhận cả dạng hoisted'
  );
});
