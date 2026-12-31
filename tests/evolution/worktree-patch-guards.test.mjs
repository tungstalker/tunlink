import test from 'node:test';
import assert from 'node:assert/strict';
import { validateNewWorktreeFile, classifyPatchFailureReason, formatZeroAppliedEditsReport, scanRelativeImportSpecifiers } from '../../src/evolution/worktree-patch-guards.mjs';

test('scanRelativeImportSpecifiers extracts relative imports and ignores absolute or package specs', () => {
  const source = `
    import a from './tier-policy.mjs';
    import { b } from '../utils/helpers.js';
    import nodeFs from 'node:fs';
    const dynamic = import('./dynamic-mod.mjs');
    const req = require('./commonjs-mod.cjs');
  `;
  const specs = scanRelativeImportSpecifiers(source);
  assert.deepEqual(specs.sort(), ['./tier-policy.mjs', '../utils/helpers.js', './dynamic-mod.mjs', './commonjs-mod.cjs'].sort());
});

test('validateNewWorktreeFile blocks layer 1 frozen files and path traversals', () => {
  const res1 = validateNewWorktreeFile({ relPath: '../outside.mjs', content: 'export const x = 1;' });
  assert.equal(res1.ok, false);
  assert.equal(res1.code, 'INVALID_PATH');

  const res2 = validateNewWorktreeFile({ relPath: 'src/auth.mjs', content: 'export const x = 1;' });
  assert.equal(res2.ok, false);
  assert.equal(res2.code, 'BLOCKED_LAYER1');
});

test('classifyPatchFailureReason correctly categorizes errors', () => {
  const cat1 = classifyPatchFailureReason({ code: 'BLOCKED_LAYER1', error: 'Blocked by Layer 1 policy' });
  assert.equal(cat1.category, 'LAYER1_OR_GUARD_BLOCKED');

  const cat2 = classifyPatchFailureReason({ code: 'INVALID_PATH', error: 'Đường dẫn file mới không hợp lệ' });
  assert.equal(cat2.category, 'INVALID_EDIT_SCHEMA');

  const cat3 = classifyPatchFailureReason({ error: 'pre-check import FAIL: import file không tồn tại' });
  assert.equal(cat3.category, 'MISSING_IMPORT_MODULE');
});

test('formatZeroAppliedEditsReport handles empty and populated failure arrays', () => {
  const emptyRep = formatZeroAppliedEditsReport([]);
  assert.ok(emptyRep.error.includes('Không áp dụng được'));

  const rep = formatZeroAppliedEditsReport([{ category: 'INVALID_EDIT_SCHEMA', stage: 'edit', path: 'src/foo.mjs', detail: 'bad' }]);
  assert.ok(rep.summaryByCategory.INVALID_EDIT_SCHEMA === 1);
  assert.ok(rep.logs.length > 0);
});
