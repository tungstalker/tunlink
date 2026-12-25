import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('workspace-tabs-bar.js exposes multi-tab and split-screen APIs and embed mode handling', () => {
  const src = fs.readFileSync(new URL('../public/workspace-tabs-bar.js', import.meta.url), 'utf8');
  assert.match(src, /window\.TunLinkWorkspaceTabs/);
  assert.match(src, /openTab/);
  assert.match(src, /toggleSplit/);
  assert.match(src, /tl-embed-mode/);
  assert.match(src, /sessionStorage/);
  assert.match(src, /tunlink_workspace_tabs_v1/);
});

test('index.html, chat.html, and style.css wire workspace tabs bar and embed CSS', () => {
  const idx = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(idx, /<script src="\/workspace-tabs-bar\.js"><\/script>/);
  const chat = fs.readFileSync(new URL('../public/chat.html', import.meta.url), 'utf8');
  assert.match(chat, /tl-embed-mode/);
  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.tl-ws-tabbar/);
  assert.match(css, /html\.tl-embed-mode/);
  assert.doesNotMatch(css, /\.tl-ws-iframe\s*\{[^}]*height:\s*82vh/);
});

test('command-palette.js exposes Ctrl+K palette and index.html loads it', () => {
  const cp = fs.readFileSync(new URL('../public/command-palette.js', import.meta.url), 'utf8');
  assert.match(cp, /window\.TunLinkCommandPalette/);
  assert.match(cp, /tl-cmd-palette/);
  const idx = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(idx, /<script src="\/command-palette\.js"><\/script>/);
});

test('workspace-tabs-bar.js exposes 1-click resetTabs helper', () => {
  const src = fs.readFileSync(new URL('../public/workspace-tabs-bar.js', import.meta.url), 'utf8');
  assert.match(src, /function resetTabs\(\)/);
  assert.match(src, /tl-ws-btn-reset/);
});

test('failsafe-bar skips rendering in embed=1 mode and workspace-tabs-bar loads on all standalone pages', () => {
  const fsBar = fs.readFileSync(new URL('../public/failsafe-bar.js', import.meta.url), 'utf8');
  assert.match(fsBar, /get\('embed'\)\s*===\s*'1'/);
  assert.match(fsBar, /tl-embed-mode/);

  const wsBar = fs.readFileSync(new URL('../public/workspace-tabs-bar.js', import.meta.url), 'utf8');
  assert.match(wsBar, /tl-ws-tabs-style/);
  assert.match(wsBar, /#tunlink-failsafe-topbar/);
  assert.match(wsBar, /\.site-header/);
  assert.match(wsBar, /tl-ws-split-left/);
  assert.match(wsBar, /tl-ws-split-right/);
  assert.match(wsBar, /data-ws-reload/);

  for (const page of ['index.html', 'chat.html', 'hub.html', 'products.html', 'help.html']) {
    const html = fs.readFileSync(new URL(`../public/${page}`, import.meta.url), 'utf8');
    assert.match(html, /\/workspace-tabs-bar\.js/, `${page} must load workspace-tabs-bar.js`);
  }
});

test('readSystemIncident auto-dismisses stale update_rollback incident superseded by newer version', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  const { recordSystemIncident, readSystemIncident } = await import('../src/update-mirror.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-inc-'));
  try {
    recordSystemIncident(tmp, {
      type: 'update_rollback',
      title: 'Rollback 5.24.3',
      failedVersion: '5.24.3',
      reason: 'crash'
    });
    // Same or older version keeps incident visible
    const same = readSystemIncident(tmp, { currentVersion: '5.24.3' });
    assert.equal(same.dismissed, false);

    // Newer version auto-dismisses stale incident and persists it
    const newer = readSystemIncident(tmp, { currentVersion: '5.25.70' });
    assert.equal(newer.dismissed, true);
    assert.equal(newer.autoDismissedReason, 'superseded-by-5.25.70');

    const reread = readSystemIncident(tmp);
    assert.equal(reread.dismissed, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v5.25.72: + opens Home tab directly, iframe auto-detects embed mode, and keeps sidebar navigable', () => {
  const fsBar = fs.readFileSync(new URL('../public/failsafe-bar.js', import.meta.url), 'utf8');
  assert.match(fsBar, /window\.self\s*!==\s*window\.top/);
  assert.match(fsBar, /tl-embed-hide-fs/);
  assert.match(fsBar, /activateTab\?\.\('main'\)/);

  const wsBar = fs.readFileSync(new URL('../public/workspace-tabs-bar.js', import.meta.url), 'utf8');
  assert.match(wsBar, /window\.self\s*!==\s*window\.top/);
  assert.match(wsBar, /openTab\('\/',\s*'Trang chủ',\s*'🏠'\)/);
  assert.match(wsBar, /syncTabFromIframe/);
  assert.doesNotMatch(wsBar, /html\.tl-embed-mode #left-sidebar/);

  const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /html\.tl-embed-mode #left-sidebar/);
});
