import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scanRelativeImportSpecifiers,
  precheckTestRelativeImports,
  validateNewWorktreeFile,
  classifyPatchFailureReason,
  formatZeroAppliedEditsReport
} from '../../src/evolution/worktree-patch-guards.mjs';

test('scanRelativeImportSpecifiers extracts relative imports and ignores comments', () => {
  const source = `
    import foo from './foo.mjs';
    // import bar from './commented.mjs';
    /* import baz from './block-comment.mjs'; */
    const dynamic = import('./dynamic-mod.mjs');
    const req = require('./common.mjs');
  `;
  const specs = scanRelativeImportSpecifiers(source);
  assert.deepEqual(specs.sort(), ['./common.mjs', './dynamic-mod.mjs', './foo.mjs'].sort());
});

test('validateNewWorktreeFile rejects path traversal and invalid paths', () => {
  const resTraversal = validateNewWorktreeFile({ relPath: '../outside.mjs', content: 'export default 1;' });
  assert.equal(resTraversal.ok, false);
  assert.equal(resTraversal.code, 'INVALID_PATH');
});

test('classifyPatchFailureReason categorizes known failure codes and details correctly', () => {
  const res1 = classifyPatchFailureReason({ code: 'BLOCKED_LAYER1', error: 'Protected file' });
  assert.equal(res1.category, 'LAYER1_OR_GUARD_BLOCKED');

  const res2 = classifyPatchFailureReason({ error: 'Pre-check import FAIL: file not found' });
  assert.equal(res2.category, 'MISSING_IMPORT_MODULE');
});

test('formatZeroAppliedEditsReport handles empty or populated failures list gracefully', () => {
  const emptyReport = formatZeroAppliedEditsReport([]);
  assert.ok(emptyReport.error);
  assert.equal(emptyReport.logs.length, 1);

  const populated = formatZeroAppliedEditsReport([{ stage: 'edit', path: 'src/foo.mjs', code: 'INVALID_PATH', detail: 'invalid' }]);
  assert.ok(populated.summaryByCategory.INVALID_EDIT_SCHEMA);
});
