import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildUnifiedFileDiff,
  getHostProjectFileDiff
} from '../src/swarm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('buildUnifiedFileDiff computes accurate added/removed counts and hunks for modified and added files', () => {
  const mod = buildUnifiedFileDiff(
    'src/demo.mjs',
    'const a = 1;\nconst b = 2;\nconst c = 3;\n',
    'const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;\n'
  );
  assert.equal(mod.status, 'modified');
  assert.equal(mod.added, 2);
  assert.equal(mod.removed, 1);
  assert.match(mod.diffText, /^--- a\/src\/demo\.mjs/m);
  assert.match(mod.diffText, /^\+\+\+ b\/src\/demo\.mjs/m);
  assert.match(mod.diffText, /^@@ -\d+,\d+ \+\d+,\d+ @@/m);
  assert.match(mod.diffText, /^\+const b = 20;/m);
  assert.match(mod.diffText, /^-const b = 2;/m);

  const added = buildUnifiedFileDiff('src/new.mjs', null, 'export const hi = 1;\nexport const yo = 2;\n');
  assert.equal(added.status, 'added');
  assert.equal(added.added, 2);
  assert.equal(added.removed, 0);
  assert.match(added.diffText, /^\+export const hi = 1;/m);
});

test('getHostProjectFileDiff reads modified working tree, untracked added files, committed HEAD files, and blocks path traversal', async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-diff-test-'));
  try {
    execFileSync('git', ['init'], { cwd: tmpRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@tunlink.local'], { cwd: tmpRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'TunLink Test'], { cwd: tmpRepo, stdio: 'ignore' });

    const trackedPath = path.join(tmpRepo, 'app.js');
    fs.writeFileSync(trackedPath, 'const v = 1;\nconsole.log(v);\n', 'utf8');
    execFileSync('git', ['add', 'app.js'], { cwd: tmpRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo, stdio: 'ignore' });

    // 1. Committed HEAD fallback when clean
    const cfg = { projects: [{ id: 'p-test', name: 'DemoRepo', path: tmpRepo }] };
    const cleanHead = await getHostProjectFileDiff(cfg, 'p-test', 'app.js');
    assert.equal(cleanHead.ok, true);
    assert.equal(cleanHead.source, 'git-head');
    assert.equal(cleanHead.added, 2);
    assert.match(cleanHead.diffText, /\+const v = 1;/);

    // 2. Modified working tree file
    fs.writeFileSync(trackedPath, 'const v = 2;\nconsole.log(v);\n', 'utf8');
    const wt = await getHostProjectFileDiff(cfg, 'p-test', 'app.js');
    assert.equal(wt.ok, true);
    assert.equal(wt.source, 'git-working');
    assert.equal(wt.status, 'modified');
    assert.equal(wt.added, 1);
    assert.equal(wt.removed, 1);

    // 3. Untracked added file
    fs.writeFileSync(path.join(tmpRepo, 'extra.mjs'), 'export default 42;\n', 'utf8');
    const untracked = await getHostProjectFileDiff(cfg, 'p-test', 'extra.mjs');
    assert.equal(untracked.ok, true);
    assert.equal(untracked.source, 'untracked');
    assert.equal(untracked.status, 'added');
    assert.equal(untracked.added, 1);

    // 4. Rejects path traversal cleanly
    await assert.rejects(() => getHostProjectFileDiff(cfg, 'p-test', '../etc/passwd'));
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('Chat HTML, CSS, Easy Mode CSS, JS, and server wire response separation & right-side Code Review panel', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  const easyCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'easy-mode.css'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

  assert.match(chatHtml, /id="code-review-panel"/);
  assert.match(chatHtml, /id="btn-crp-mode-diff"/);
  assert.match(chatHtml, /id="btn-crp-mode-full"/);
  assert.match(chatHtml, /id="crp-file-tabs"/);

  assert.match(chatCss, /\.msg-footer-actions/);
  assert.match(chatCss, /\.msg-detail-toggle-btn/);
  assert.match(chatCss, /\.msg-files-toggle-btn/);
  assert.match(chatCss, /\.msg-files-tray/);
  assert.match(chatCss, /\.code-review-panel/);
  assert.match(chatCss, /\.diff-line\.diff-add/);
  assert.match(chatCss, /\.diff-line\.diff-del/);
  assert.match(easyCss, /#chat-view\.review-open/);

  assert.match(chatJs, /function parseAssistantResponse\(/);
  assert.match(chatJs, /function renderSafeMarkdown\(/);
  assert.match(chatJs, /function openCodeReviewPanel\(/);
  assert.match(chatJs, /\/api\/chat\/review-file/);

  assert.match(serverMjs, /\/api\/chat\/review-file/);
  assert.match(serverMjs, /\/api\/swarm\/file-diff/);
});
