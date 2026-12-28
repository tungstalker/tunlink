import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AUTO_GUIDE_START_MARKER,
  AUTO_GUIDE_END_MARKER,
  getGuideLibrary,
  renderLibraryUpdatesMarkdown,
  syncGuideDocWithLibrary,
  queryGuideLibraryForAi
} from '../src/guide-library.mjs';
import { buildGuideContextForAiPrompt } from '../src/swarm.mjs';
import { checkTextForSecrets } from '../src/secret-guard.mjs';

const ROOT_DIR = path.resolve(new URL('..', import.meta.url).pathname);

test('getGuideLibrary exposes >= 25 structured entries for accounts, tokens, OTP, Strata, Harness & feedback', () => {
  const lib = getGuideLibrary('5.18.46');
  assert.equal(lib.ok, true);
  assert.equal(lib.version, '5.18.46');
  assert.ok(lib.count >= 25, `Expected >= 25 entries, got ${lib.count}`);
  assert.ok(lib.hash && lib.hash.length >= 8);

  const keys = new Set(lib.entries.map((e) => e.key));
  for (const requiredKey of [
    'extapi-gateway',
    'aipool-api-keys',
    'aipool-gmail-otp',
    'aipool-sync-devices',
    'local-ai-strata-switch',
    'strata-idle-sleep',
    'chat-skills-rules-harness',
    'chat-project-matrix',
    'feedback-forum'
  ]) {
    assert.ok(keys.has(requiredKey), `Missing expected entry: ${requiredKey}`);
  }

  for (const entry of lib.entries) {
    assert.ok(entry.key && entry.title && entry.selector && entry.summary, `Incomplete entry: ${entry.key}`);
    assert.ok(Array.isArray(entry.steps) && entry.steps.length >= 2, `Expected >= 2 steps for ${entry.key}`);
    assert.ok(Array.isArray(entry.keywords) && entry.keywords.length >= 2, `Expected keywords for ${entry.key}`);
  }
});

test('renderLibraryUpdatesMarkdown produces secret-free Markdown up to latest version', () => {
  const md = renderLibraryUpdatesMarkdown('5.18.46');
  assert.ok(md.includes(AUTO_GUIDE_START_MARKER));
  assert.ok(md.includes(AUTO_GUIDE_END_MARKER));
  assert.ok(md.includes('v5.18.46'));
  assert.ok(md.includes('Cấp mã API Token ra ngoài'));
  assert.ok(md.includes('App Password'));
  const sec = checkTextForSecrets(md);
  assert.equal(sec.ok, true, `renderLibraryUpdatesMarkdown triggered secret guard: ${sec.secretName || ''}`);
});

test('syncGuideDocWithLibrary is idempotent, preserves custom content, and updates cleanly on version bump', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-guide-test-'));
  const guidePath = path.join(tmpDir, 'USER_GUIDE.md');
  try {
    fs.writeFileSync(guidePath, '# Custom Header\n\nNội dung người dùng tự viết.\n', 'utf8');

    const first = syncGuideDocWithLibrary(guidePath, '5.18.46');
    assert.equal(first.ok, true);
    assert.equal(first.updated, true);
    const afterFirst = fs.readFileSync(guidePath, 'utf8');
    assert.ok(afterFirst.includes('# Custom Header'));
    assert.ok(afterFirst.includes('Nội dung người dùng tự viết.'));
    assert.ok(afterFirst.includes('v5.18.46'));

    const second = syncGuideDocWithLibrary(guidePath, '5.18.46');
    assert.equal(second.ok, true);
    assert.equal(second.updated, false);

    const upgraded = syncGuideDocWithLibrary(guidePath, '5.18.47');
    assert.equal(upgraded.ok, true);
    assert.equal(upgraded.updated, true);
    const afterUpgrade = fs.readFileSync(guidePath, 'utf8');
    assert.ok(afterUpgrade.includes('# Custom Header'));
    assert.ok(afterUpgrade.includes('v5.18.47'));
    assert.ok(!afterUpgrade.includes('TUNLINK_AUTO_GUIDE_META:v5.18.46'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AI prompt guide context queries shared Quick-Help Library + USER_GUIDE.md accurately', () => {
  const otpHits = queryGuideLibraryForAi('Hướng dẫn cài Gmail App Password để tự đọc mã OTP và cấp API token /v1', '5.18.46');
  assert.ok(otpHits.includes('App Password') || otpHits.includes('OTP'));
  assert.ok(otpHits.includes('/v1'));

  assert.equal(buildGuideContextForAiPrompt('1 + 1 bằng mấy?'), '');
  const fullCtx = buildGuideContextForAiPrompt('Cách cài App Password Gmail để AI đọc OTP và đổi sang Strata AI');
  assert.ok(fullCtx.includes('USER_GUIDE.md'));
  assert.ok(fullCtx.includes('THƯ VIỆN HƯỚNG DẪN NHANH'));
  assert.ok(fullCtx.includes('Strata'));
});

test('Frontend menus, subpages, server routes, and circular `!` quick-help UI are wired across Cockpit & Chat', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const extApiJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'ext-api.js'), 'utf8');
  const guideJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'guide.js'), 'utf8');
  const quickHelpJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'quick-help.js'), 'utf8');
  const quickHelpCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'quick-help.css'), 'utf8');

  assert.match(serverJs, /\/api\/guide\/library/);
  assert.match(serverJs, /\/api\/guide\/sync-library/);
  assert.match(serverJs, /syncGuideDocWithLibrary/);

  assert.match(indexHtml, /\/quick-help\.css/);
  assert.match(indexHtml, /\/quick-help\.js/);
  assert.match(indexHtml, /data-subview="gateway"/);
  assert.match(indexHtml, /data-subview="accounts"/);
  assert.match(indexHtml, /id="btn-sidebar-quick-help"/);
  assert.match(indexHtml, /data-aipool-subview="accounts"/);

  assert.match(chatHtml, /\/quick-help\.css/);
  assert.match(chatHtml, /\/quick-help\.js/);
  assert.match(chatHtml, /id="btn-chat-quick-help"/);
  assert.match(chatHtml, /subview=gateway/);
  assert.match(chatHtml, /subview=accounts/);

  assert.match(appJs, /effectiveSubview/);
  assert.match(appJs, /TunLinkQuickHelp/);
  assert.match(extApiJs, /setSubview:\s*applyAipoolSubview/);
  assert.match(guideJs, /btn-guide-sync-library/);
  assert.match(guideJs, /jumpToHeadingText/);

  assert.match(quickHelpJs, /ql-help-dot/);
  assert.match(quickHelpJs, /ql-help-popover/);
  assert.match(quickHelpJs, /\/api\/guide\/library/);
  assert.match(quickHelpCss, /\.ql-help-dot\s*\{/);
  assert.match(quickHelpCss, /border-radius:\s*50%/);
});
