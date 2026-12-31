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
  auditProject
} from '../../src/evolution/project-audit-scanner.mjs';

test('project-audit-scanner: computeIssueFingerprint generates stable hashes', () => {
  const issue1 = { category: 'UI_STATIC', file: 'public/index.html', symbol: 'btn1', message: 'Missing ID: btn1' };
  const issue2 = { category: 'ui_static ', file: 'public/index.html', symbol: 'btn1', message: 'Missing ID: btn1' };
  const fp1 = computeIssueFingerprint(issue1);
  const fp2 = computeIssueFingerprint(issue2);
  assert.equal(typeof fp1, 'string');
  assert.equal(fp1.length, 16);
  assert.equal(fp1, fp2);
});

test('project-audit-scanner: pickTopReliableIssue sorts and picks top priority', () => {
  assert.equal(pickTopReliableIssue([]), null);
  assert.equal(pickTopReliableIssue(null), null);
  const issues = [
    { priority: 'P2', file: 'b.js', line: 1 },
    { priority: 'P0', file: 'a.js', line: 5 },
    { priority: 'P1', file: 'a.js', line: 2 }
  ];
  const top = pickTopReliableIssue(issues);
  assert.equal(top.priority, 'P0');
  assert.equal(top.file, 'a.js');
});

test('project-audit-scanner: scanStaticUiIssues and scanWindowsShellBugs on temp project', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'public'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'public', 'index.html'), '<button id="my-btn"></button>');
    fs.writeFileSync(path.join(tmpDir, 'script.bat'), 'echo hello 2> /dev/null');

    const uiIssues = scanStaticUiIssues(tmpDir);
    assert.ok(Array.isArray(uiIssues));
    const foundBtnIssue = uiIssues.some((i) => i.symbol === 'my-btn');
    assert.equal(foundBtnIssue, true);

    const winIssues = scanWindowsShellBugs(tmpDir);
    assert.ok(Array.isArray(winIssues));
    assert.equal(winIssues.length, 1);
    assert.equal(winIssues[0].category, 'windows_shell_syntax');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('project-audit-scanner: auditProject runs successfully on dummy project', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-audit-proj-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'dummy', version: '1.0.0' }));
    fs.writeFileSync(path.join(tmpDir, 'index.js'), 'console.log("hello");\n');
    const result = auditProject(tmpDir, { runTests: false });
    assert.ok(result);
    assert.equal(typeof result.ok, 'boolean');
    assert.ok(result.summary);
    assert.ok(Array.isArray(result.issues));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
