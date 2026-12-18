import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('public/theme.css fixes mobile header icon overlap via 2-row wrap and hides duplicate chrome', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'theme.css'), 'utf8');
  const mobMatch = css.match(/@media\s*\(max-width:\s*919px\)\s*\{([\s\S]*?)@media\s*\(max-width:\s*640px\)/);
  assert.ok(mobMatch, 'Expected @media (max-width: 919px) block before @media (max-width: 640px)');
  const block919 = mobMatch[1];
  assert.match(block919, /\.header-inner\s*\{[^}]*flex-wrap:\s*wrap\s*!important/s);
  assert.match(block919, /\.header-inner\s+\.top-actions\s*\{[^}]*flex-wrap:\s*wrap\s*!important/s);
  assert.doesNotMatch(block919, /\.header-inner\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(block919, /#btn-mobile-menu-toggle\s*\{[^}]*margin-left:\s*auto/s);

  const block640 = css.slice(css.indexOf('@media (max-width: 640px)'));
  assert.match(block640, /#btn-header-theme-toggle/);
  assert.match(block640, /#btn-web-logout/);
  assert.doesNotMatch(block640, /#btn-check-update\s*\{[^}]*display:\s*none/s);
});

test('public/style.css keeps bottom nav labels clamped without clipping header dropdowns', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
  assert.match(css, /\.mob-nav-btn\s*>\s*span:last-child\s*\{[^}]*text-overflow:\s*ellipsis/s);
  assert.doesNotMatch(css, /\.header-inner\s+\.top-actions\s*\{[^}]*overflow-x:\s*auto/s);
});

test('public/quick-help.css hides inline ! dots in dense mobile toolbars', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'quick-help.css'), 'utf8');
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*\.site-header\s+\.ql-help-dot[\s\S]*\.topo-controls\s+\.ql-help-dot[\s\S]*display:\s*none\s*!important/s);
});

test('public/topology-flow.css turns .topo-controls into a single scrollable row on mobile', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'topology-flow.css'), 'utf8');
  assert.match(css, /@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*\.topo-controls\s*\{[^}]*flex-wrap:\s*nowrap;\s*overflow-x:\s*auto/s);
});

test('public/easy-mode.css compacts .easy-quick-tile on narrow phones and spans odd last tile', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'easy-mode.css'), 'utf8');
  assert.match(css, /@media\s*\(max-width:\s*540px\)\s*\{[\s\S]*\.easy-quick-tile\s*\{[\s\S]*\.easy-quick-tile:last-child:nth-child\(odd\)\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
});
