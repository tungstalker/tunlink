import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('chat.css constrains shell to 100dvh flex column with scrollable stream and unclipped composer', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');

  assert.match(css, /body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*height:\s*100dvh;[^}]*max-height:\s*100dvh;[^}]*overflow:\s*hidden;/s);
  assert.match(css, /\.chat-shell\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/s);
  assert.match(css, /\.stream-wrap\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/s);
  assert.match(css, /\.chat-stream\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s);
  assert.match(css, /\.composer-wrap\s*\{[^}]*padding:\s*6px 12px max\(10px,\s*env\(safe-area-inset-bottom\)\);[^}]*flex:\s*0 0 auto;[^}]*min-width:\s*0;[^}]*overflow:\s*visible;/s);
  assert.match(css, /\.composer-card textarea\s*\{[^}]*min-height:\s*44px;[^}]*max-height:\s*140px;[^}]*overflow-y:\s*auto;[^}]*resize:\s*none;/s);
  assert.match(css, /\.composer-toolbar\s*\{[^}]*flex-wrap:\s*wrap;[^}]*width:\s*100%;[^}]*min-width:\s*0;/s);
  assert.match(css, /\.proj-ally-bar\s*\{[^}]*flex-wrap:\s*wrap;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s);
  assert.match(css, /\.proj-ally-scope\s*\{[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/s);
  assert.match(css, /\.proj-ally-shield\s*\{[^}]*max-width:\s*100%;[^}]*white-space:\s*normal;/s);

  const themeCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'theme.css'), 'utf8');
  assert.match(themeCss, /\.hdr-right\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto;/s);
});

test('chat.js clamps textarea height to 44-140px and accounts for body paddingTop on mobile viewport resize', () => {
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  assert.match(js, /const maxH = window\.innerWidth <= 768 \? 112 : 140;/);
  assert.match(js, /Math\.min\(maxH,\s*Math\.max\(44,\s*inp\.scrollHeight\)\)/);
  assert.match(js, /getComputedStyle\(document\.body\)\.paddingTop/);
});

test('workspace-tabs-bar.js sizes .chat-shell with 100dvh minus topbar and tabbar', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'public', 'workspace-tabs-bar.js'), 'utf8');
  assert.match(src, /body\.tl-has-ws-tabs \.chat-shell/);
  assert.match(src, /calc\(100dvh - var\(--tl-topbar-h, 0px\) - \$\{TABBAR_HEIGHT_PX\}px\) !important;/);
  assert.doesNotMatch(src, /height:\s*100vh\s*!important;/);
});
