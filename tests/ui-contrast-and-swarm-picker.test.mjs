import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('products.css enforces dark color-scheme and high-contrast select/option styling', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public/products.css'), 'utf8');
  assert.match(css, /color-scheme:\s*dark/i);
  assert.match(css, /\.studio-select,\s*[\r\n]*select\s*\{[\s\S]*?appearance:\s*none/i);
  assert.match(css, /background-color:\s*#0b1220/i);
  assert.match(css, /color:\s*#f8fafc/i);
  assert.match(css, /select\s+option[\s\S]*?background-color:\s*#0f1623/i);
});

test('style.css, theme.css, and chat.css guard dark and light select contrast', () => {
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/style.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/theme.css'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.css'), 'utf8');
  assert.match(styleCss, /select\s+option[\s\S]*?background-color:\s*#0f172a/i);
  assert.match(themeCss, /html\[data-theme="light"\]\s+select[\s\S]*?background-color:\s*#ffffff/i);
  assert.match(chatCss, /\.machine-row\s+select\s+option[\s\S]*?background-color:\s*#0f172a/i);
});

test('AI Swarm tab renders compact machine picker grid, defaults to local host, and switches engine tabs', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');

  assert.match(appJs, /window\.selectAiStationNode\s*=/);
  assert.match(appJs, /window\.selectAiStationEngineTab\s*=/);
  assert.match(appJs, /ai-node-picker-grid/);
  assert.match(appJs, /ai-node-pill-card/);
  assert.match(appJs, /ai-engine-tabs/);
  assert.match(appJs, /desktopRoster\.find\(\(x\)\s*=>\s*isTrulySelf\(x\)\)/);

  // Secondary heavy cards should start collapsed by default for cleaner UI
  assert.doesNotMatch(indexHtml, /id="project-harness-card"\s+open/);
  assert.doesNotMatch(indexHtml, /id="obsidian-vault-card"\s+open/);
  assert.doesNotMatch(indexHtml, /id="ap-account-form-details"[^>]*\bopen\b/);
});

test('compact multi-page section pill navigator and cooperative swarm badge are wired', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/style.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(ROOT_DIR, 'public/theme.css'), 'utf8');
  assert.match(appJs, /function initCompactTabSectionPills\(\)/);
  assert.match(appJs, /Chia tải đa máy: BẬT/);
  assert.match(appJs, /tl-sec-hidden/);
  assert.match(styleCss, /\.tl-sec-nav-bar/);
  assert.match(themeCss, /html\[data-theme="light"\]\s+\.tl-sec-nav-bar/);
});

test('Wave 2: Game Studio offers Sculta 3D mode, VRAM pressure badges & secondary CSS select guards', () => {
  const productsHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/products.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');
  const allyCss = fs.readFileSync(path.join(ROOT_DIR, 'public/alliance.css'), 'utf8');
  const hubCss = fs.readFileSync(path.join(ROOT_DIR, 'public/hub.css'), 'utf8');
  const wldCss = fs.readFileSync(path.join(ROOT_DIR, 'public/worklog-daily.css'), 'utf8');
  assert.match(productsHtml, /<option value="sculta">/);
  assert.match(productsHtml, /id="btn-game-check-sculta"/);
  assert.match(appJs, /vramPressurePct/);
  assert.match(appJs, /vramAlert/);
  assert.match(allyCss, /\.mkt-form-grid select option/);
  assert.match(hubCss, /\.field select option/);
  assert.match(wldCss, /\.wld-toolbar select option/);
});
