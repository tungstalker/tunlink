import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scanRelativeImportSpecifiers,
  precheckTestRelativeImports,
  validateNewWorktreeFile,
  classifyPatchFailureReason,
  formatZeroAppliedEditsReport
} from '../../src/evolution/worktree-patch-guards.mjs';

test('scanRelativeImportSpecifiers extracts relative imports and ignores comments and strings', () => {
  const source = `
    import foo from './foo.mjs';
    import('./bar.mjs');
    const x = require('../baz.mjs');
    // import('./commented.mjs');
    const s = 'import \'./string.mjs\'';
  `;
  const specs = scanRelativeImportSpecifiers(source);
  assert.deepStrictEqual(specs.sort(), ['./bar.mjs', './foo.mjs', '../baz.mjs'].sort());
});

test('scanRelativeImportSpecifiers handles empty or non-string input', () => {
  assert.deepStrictEqual(scanRelativeImportSpecifiers(''), []);
  assert.deepStrictEqual(scanRelativeImportSpecifiers(null), []);
});

test('precheckTestRelativeImports returns error when test file does not exist', () => {
  const res = precheckTestRelativeImports({
    worktreeDir: process.cwd(),
    testRelPath: 'tests/non-existent-test-file-abc123xyz.test.mjs'
  });
  assert.strictEqual(res.ok, false);
  assert.ok(res.error.includes('không tìm thấy file'));
});

test('validateNewWorktreeFile rejects invalid paths and traversal attempts', () => {
  const res1 = validateNewWorktreeFile({
    worktreeDir: process.cwd(),
    relPath: '../outside.mjs',
    content: 'export const a = 1;'
  });
  assert.strictEqual(res1.ok, false);
  assert.strictEqual(res1.code, 'INVALID_PATH');
});

test('validateNewWorktreeFile blocks layer 1 paths', () => {
  const res = validateNewWorktreeFile({
    worktreeDir: process.cwd(),
    relPath: 'src/config.mjs',
    content: 'export const a = 1;'
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.code, 'BLOCKED_LAYER1');
});

test('classifyPatchFailureReason correctly classifies layer 1 and guard blocks', () => {
  const item = classifyPatchFailureReason({
    stage: 'newFile',
    path: 'src/secret-guard.mjs',
    code: 'BLOCKED_LAYER1',
    error: 'File được bảo vệ (Layer 1)'
  });
  assert.strictEqual(item.category, 'LAYER1_OR_GUARD_BLOCKED');
  assert.strictEqual(item.stage, 'newFile');
});

test('classifyPatchFailureReason handles anchor mismatches', () => {
  const item = classifyPatchFailureReason({
    stage: 'edit',
    path: 'src/routing/index.mjs',
    error: 'không tìm thấy đoạn mã gốc anchor'
  });
  assert.strictEqual(item.category, 'ANCHOR_MISMATCH');
});

test('formatZeroAppliedEditsReport generates summary and logs correctly', () => {
  const report = formatZeroAppliedEditsReport([
    { stage: 'edit', path: 'src/routing/index.mjs', category: 'ANCHOR_MISMATCH', detail: 'anchor mismatch' },
    { stage: 'newFile', path: 'src/secret-guard.mjs', category: 'LAYER1_OR_GUARD_BLOCKED', detail: 'layer 1 blocked' }
  ]);
  assert.ok(report.error.includes('Không áp dụng được đoạn edit nào'));
  assert.strictEqual(report.summaryByCategory['ANCHOR_MISMATCH'], 1);
  assert.strictEqual(report.summaryByCategory['LAYER1_OR_GUARD_BLOCKED'], 1);
  assert.strictEqual(report.logs.length, 2);
});

test('formatZeroAppliedEditsReport handles empty failures array', () => {
  const report = formatZeroAppliedEditsReport([]);
  assert.ok(report.error.includes('Không áp dụng được đoạn edit nào'));
  assert.deepStrictEqual(report.summaryByCategory, {});
});
