import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyHostProjectPatches, buildUnifiedFileDiff, countDiffStats } from '../../src/orchestrator/host-project-ops.mjs';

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

test('applyHostProjectPatches skips malformed entries and applies a valid patch', async () => {
  const tempDir = fs.mkdtempSync('/tmp/host-project-ops-test-');
  try {
    const config = { projects: [{ id: 'host-project-ops', name: 'host-project-ops', path: tempDir }] };
    const validContent = 'export const answer = 42;\n';
    const result = await applyHostProjectPatches(config, 'host-project-ops', [
      { path: '', content: 'not written' },
      { path: 'missing-content.mjs', content: 42 },
      { path: 'valid.mjs', content: validContent }
    ]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.applied, ['valid.mjs']);
    assert.deepEqual(result.rejected, []);
    assert.equal(fs.readFileSync(`${tempDir}/valid.mjs`, 'utf8'), validContent);
    assert.deepEqual(result.fileChanges, [
      { path: 'valid.mjs', status: 'added', added: 1, removed: 0 }
    ]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
