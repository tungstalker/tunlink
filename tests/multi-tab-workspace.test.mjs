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
  assert.match(css, /\.tl-ws-split-mode/);
  assert.match(css, /html\.tl-embed-mode/);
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
