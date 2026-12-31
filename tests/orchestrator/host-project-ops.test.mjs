import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUnifiedFileDiff, countDiffStats } from '../../src/orchestrator/host-project-ops.mjs';

test('countDiffStats correctly parses added and removed lines from diff text', () => {
  const diff = `--- a/file.mjs
+++ b/file.mjs
@@ -1,3 +1,3 @@
 line1
-removedLine
+addedLine
 line3`;
  const stats = countDiffStats(diff);
  assert.equal(stats.added, 1);
  assert.equal(stats.removed, 1);
});

test('buildUnifiedFileDiff detects unchanged files correctly', () => {
  const diffObj = buildUnifiedFileDiff('src/test.mjs', 'const x = 1;', 'const x = 1;');
  assert.equal(diffObj.status, 'unchanged');
  assert.equal(diffObj.added, 0);
  assert.equal(diffObj.removed, 0);
  assert.equal(diffObj.diffText, '');
});

test('buildUnifiedFileDiff detects new added files correctly', () => {
  const diffObj = buildUnifiedFileDiff('src/new.mjs', null, 'export const a = 2;');
  assert.equal(diffObj.status, 'added');
  assert.ok(diffObj.added > 0);
  assert.ok(diffObj.diffText.includes('+++ b/src/new.mjs'));
});
