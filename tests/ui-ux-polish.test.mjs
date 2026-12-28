import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('1. Workspace tab titles & icons resolve every route/sub-view accurately and drop redundant N tab pill', () => {
  const js = read('public/workspace-tabs-bar.js');
  // Must map /memory, /products/video, /studio/video, /aipool, /api-pool, /audit, /chat before generic /products
  assert.ok(js.includes("['/memory', '🧠', 'Bộ nhớ AI']"));
  assert.ok(js.includes("['/products/video', '🎬', 'Video Studio']"));
  assert.ok(js.includes("['/studio/video', '🎬', 'Video Studio']"));
  assert.ok(js.includes("['/api-pool', '🔑', 'Kho API']"));
  assert.ok(js.includes("['/audit', '🩺', 'Kiểm chứng AI']"));
  assert.ok(js.includes("['/chat', '💬', 'Chat AI']"));
  assert.ok(js.indexOf("['/products/video'") < js.indexOf("['/products'"), '/products/video must match before /products');
  assert.ok(js.includes('syncCurrentRoute'));
  // Redundant right-side presence pill removed from tab bar HTML
  assert.ok(!js.includes('id="tl-ws-presence"'));
});

test('2. Live Topology frees drag bounds, increases spacing, overflow visible & hover/click focus highlight', () => {
  const js = read('public/topology-flow.js');
  const css = read('public/topology-flow.css');
  // No tight WORLD_W + 140 / WORLD_H + 140 clamp
  assert.ok(!js.includes('WORLD_W + 140'));
  assert.ok(!js.includes('WORLD_H + 140'));
  assert.ok(js.includes('Math.max(-4000, Math.min(8000'));
  assert.ok(js.includes('applyTopologyFocusHighlight'));
  assert.ok(js.includes('topo-edge-group'));
  assert.ok(js.includes('const WORLD_W = 2240'));
  assert.ok(css.includes('overflow: visible !important'));
  assert.ok(css.includes('.topo-node.is-dimmed'));
  assert.ok(css.includes('.topo-edge-group.is-focused'));
});

test('3. Global shell: Home-only KPI cards, single Easy|Advanced in Studio, no duplicate /aipool subnav on desktop & portaled header dropdowns', () => {
  const appJs = read('public/app.js');
  const styleCss = read('public/style.css');
  const productsHtml = read('public/products.html');
  const productsJs = read('public/products.js');
  const chatHtml = read('public/chat.html');

  assert.ok(appJs.includes("statsSection.classList.toggle('hidden', tabId !== 'tab-control')"));
  assert.ok(appJs.includes('function portalPositionHeaderMenu'));
  assert.ok(appJs.includes("menuEl.style.zIndex = '2147483600'"));
  assert.ok(appJs.includes('document.body.appendChild(menuEl)'));
  assert.ok(styleCss.includes('.swarm-switcher-menu.is-portaled'));
  assert.ok(!productsHtml.includes('id="studio-mode-toggle"'), 'Duplicate Studio Easy/Advance toggle removed');
  assert.ok(productsJs.includes("localStorage.getItem('tunlink_ui_mode_v1')"));
  assert.ok(styleCss.includes('#tab-aipool .extapi-subnav'));
  // Chat removes duplicate Easy/Advanced switcher & left-menu theme/mode items
  assert.ok(!chatHtml.includes('id="chat-ui-mode-switcher"'));
  assert.ok(!chatHtml.includes('id="btn-chat-ui-mode"'));
  assert.ok(!chatHtml.includes('id="btn-menu-theme-toggle"'));
});

test('4. Home node cards move CPU/RAM/VGA to top & cap badges with +N khác; Memory & Audit declutter', () => {
  const appJs = read('public/app.js');
  const styleCss = read('public/style.css');
  // CPU/RAM/VGA specs row rendered before badges
  assert.ok(appJs.includes('node-specs-row'));
  assert.ok(appJs.indexOf('${specsTopLine}') < appJs.indexOf('${badgesBlock}'));
  assert.ok(appJs.includes('MAX_VISIBLE_BADGES = 4'));
  assert.ok(appJs.includes('node-badge-more-btn'));
  // Memory redundant capability chips removed from mcp-prof-summary
  assert.ok(!appJs.includes('data-brain-tab="harness"'));
  // .checkbox-inline no-wrap prevents .agents/ clipping
  assert.ok(styleCss.includes('white-space: nowrap;'));
  // Audit 1-row 50|25|25 filter bar
  assert.ok(styleCss.includes('grid-template-columns: 2fr 1fr 1fr'));
});

test('5. Studio 2K container width & collapsible tool summary bar', () => {
  const productsCss = read('public/products.css');
  const productsJs = read('public/products.js');
  assert.ok(productsCss.includes('max-width: min(2160px, 100%)'));
  assert.ok(productsJs.includes('Công cụ sẵn sàng:'));
  assert.ok(productsJs.includes('Xem chi tiết ▾'));
  assert.ok(productsJs.includes('studio-tools-detail'));
});

test('6. Chat AI consolidates toolbar & utility bars into session config popover and collapses left menu by default', () => {
  const chatHtml = read('public/chat.html');
  const chatCss = read('public/chat.css');
  const chatJs = read('public/chat.js');
  assert.ok(chatHtml.includes('id="chat-view" class="chat-shell left-collapsed hidden"'));
  assert.ok(chatJs.includes("savedLeft !== '0'"));
  // Inner .hdr-right keeps only primary 3 controls (+ mobile more button)
  const hdrStart = chatHtml.indexOf('<div class="hdr-right">');
  const hdrEnd = chatHtml.indexOf('</div>', hdrStart);
  const hdrRight = chatHtml.slice(hdrStart, hdrEnd);
  assert.ok(hdrRight.includes('id="hdr-quick-model"'));
  assert.ok(hdrRight.includes('id="btn-hdr-new-conv"'));
  assert.ok(hdrRight.includes('id="btn-open-skills-rules"'));
  assert.ok(!hdrRight.includes('id="dt-header-badge"'));
  assert.ok(!hdrRight.includes('id="ctx-badge"'));
  assert.ok(!hdrRight.includes('id="btn-toggle-right-dock"'));
  assert.ok(!hdrRight.includes('id="hdr-chat-profile"'));
  assert.ok(!hdrRight.includes('id="hdr-chat-swarm"'));
  // Popover hosts Profile MCP, Swarm, status badges & all 4 utility bars
  const popIdx = chatHtml.indexOf('id="composer-session-popover"');
  assert.ok(chatHtml.indexOf('id="hdr-chat-profile"') > popIdx);
  assert.ok(chatHtml.indexOf('id="hdr-chat-swarm"') > popIdx);
  assert.ok(chatHtml.includes('Mặc định (Swarm)'));
  assert.ok(chatHtml.indexOf('id="project-context-bar"') > popIdx);
  assert.ok(chatHtml.indexOf('id="project-alliance-bar"') > popIdx);
  assert.ok(chatHtml.indexOf('id="chat-nas-folder-bar"') > popIdx);
  assert.ok(chatHtml.indexOf('id="chat-evolve-strip"') > popIdx);
  assert.ok(chatCss.includes('.composer-pop-profile-row'));
  assert.ok(chatJs.includes('syncChatSessionConfigSummary'));
});
