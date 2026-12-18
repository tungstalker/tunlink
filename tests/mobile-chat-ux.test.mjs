import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('public/chat.html provides mobile overflow tools sheet and collapsible composer extras', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  assert.match(html, /id="btn-mob-header-more"/);
  assert.match(html, /id="mob-chat-tools-sheet"/);
  assert.match(html, /id="mob-sheet-model-select"/);
  assert.match(html, /id="composer-extras-wrap"/);
  assert.match(html, /id="btn-mob-composer-extras"/);
  assert.match(html, /id="mob-sheet-mode-switcher"/);
});

test('public/chat.css enforces single-row mobile header, collapsible extras, and zero-overflow toolbar', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  assert.match(css, /@media\s*\(max-width:\s*768px\)/);
  assert.match(css, /\.chat-header\s*\{[^}]*flex-direction:\s*row;\s*flex-wrap:\s*nowrap/s);
  assert.match(css, /\.composer-extras-wrap\.mob-open\s*\{[^}]*display:\s*flex/s);
  assert.match(css, /\.composer-toolbar\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(css, /\.ctx-lbl-prefix\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(css, /height:\s*calc\(100dvh\s*-\s*var\(--tl-topbar-h,\s*0px\)\)/);
});

test('public/theme.css does not override .chat-header into column layout on mobile', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'theme.css'), 'utf8');
  assert.doesNotMatch(css, /@media\s*\(max-width:\s*600px\)\s*\{[^}]*\.chat-header\s*\{[^}]*flex-direction:\s*column/s);
});

test('public/chat.js wires initMobileChatUx, visualViewport, bottom sheet, extras toggle, and ctx-lbl-prefix', () => {
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  assert.match(js, /function initMobileChatUx\(/);
  assert.match(js, /window\.visualViewport/);
  assert.match(js, /btn-mob-header-more/);
  assert.match(js, /btn-mob-composer-extras/);
  assert.match(js, /ctx-lbl-prefix/);
});

test('public/failsafe-bar.js compacts height on <= 600px while preserving Home and Update buttons', () => {
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'failsafe-bar.js'), 'utf8');
  assert.match(js, /MOBILE_BAR_HEIGHT_PX\s*=\s*32/);
  assert.match(js, /tl-fs-home-btn/);
  assert.match(js, /tl-fs-update-btn/);
});
