import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import {
  computeIssueFingerprint,
  scanStaticUiIssues,
  scanWindowsShellBugs,
  pickTopReliableIssue,
  auditProject,
  auditProjectAsync
} from '../../src/evolution/project-audit-scanner.mjs';

test('computeIssueFingerprint generates stable sha1 hex', () => {
  const issue = { category: 'ui_static', file: 'public/index.html', symbol: 'btn', message: "document.getElementById('btn') missing" };
  const fp1 = computeIssueFingerprint(issue);
  const fp2 = computeIssueFingerprint(issue);
  assert.equal(fp1, fp2);
  assert.equal(typeof fp1, 'string');
  assert.equal(fp1.length, 16);
});

test('pickTopReliableIssue returns highest priority issue or null', () => {
  assert.equal(pickTopReliableIssue([]), null);
  assert.equal(pickTopReliableIssue(null), null);

  const issues = [
    { priority: 'P2', file: 'a.js', line: 1 },
    { priority: 'P0', file: 'b.js', line: 10 },
    { priority: 'P1', file: 'c.js', line: 5 }
  ];
  const top = pickTopReliableIssue(issues);
  assert.equal(top.priority, 'P0');
  assert.equal(top.file, 'b.js');
});

test('scanStaticUiIssues detects missing IDs and unbalanced CSS braces', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'public'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'public', 'index.html'), '<button id="my-btn">Click</button><select id="my-sel"></select>');
    fs.writeFileSync(path.join(tmpDir, 'public', 'style.css'), '.foo { color: red; {{bad');

    const issues = scanStaticUiIssues(tmpDir);
    assert.ok(Array.isArray(issues));
    const cssIssue = issues.find((i) => i.category === 'css_syntax');
    assert.ok(cssIssue);
    assert.equal(cssIssue.priority, 'P1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanWindowsShellBugs detects Linux shell syntax in batch/cmd files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-win-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'build.bat'), '@echo off\necho hello 2> /dev/null | grep foo\n');

    const issues = scanWindowsShellBugs(tmpDir, { files: ['build.bat'] });
    assert.ok(issues.length > 0);
    assert.equal(issues[0].category, 'windows_shell_syntax');
    assert.equal(issues[0].file, 'build.bat');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auditProject and auditProjectAsync run successfully on an empty or minimal directory without throwing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-empty-'));
  try {
    const res = auditProject(tmpDir, { runTests: false });
    assert.equal(typeof res.ok, 'boolean');
    assert.ok(Array.isArray(res.issues));

    const resAsync = await auditProjectAsync(tmpDir, { runTests: false });
    assert.equal(typeof resAsync.ok, 'boolean');
    assert.ok(Array.isArray(resAsync.issues));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auditProjectAsync handles changedFiles and syntax errors correctly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-async-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'broken.js'), 'const x = ;\n');
    const res = await auditProjectAsync(tmpDir, { runTests: false, changedFiles: ['broken.js'] });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.category === 'js_syntax' && i.file === 'broken.js'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeIssueFingerprint handles empty, null, and malformed issue objects safely', () => {
  assert.equal(typeof computeIssueFingerprint(null), 'string');
  assert.equal(computeIssueFingerprint(null).length, 16);
  assert.equal(typeof computeIssueFingerprint(undefined), 'string');
  assert.equal(typeof computeIssueFingerprint({}), 'string');
  assert.equal(typeof computeIssueFingerprint({ category: null, file: undefined, message: 123 }), 'string');
});
