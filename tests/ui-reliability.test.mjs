import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAllowedPortalSlotApiPath, isAllowedGatewayApiPath } from '../src/slots.mjs';
import { buildGuideContextForAiPrompt } from '../src/swarm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('AI Chat reliably navigates /download, defines Desktop feedback hook, and handles Escape & HTTP clipboard', () => {
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');

  assert.match(chatHtml, /href="\/download"[^>]*id="btn-menu-download-sw"/);
  assert.match(chatHtml, /id="btn-close-matrix"/);

  assert.match(chatJs, /a\[href="\/download"\]/);
  assert.match(chatJs, /window\.__onDesktopUpdateResult/);
  assert.match(chatJs, /window\.tunlinkCopyText/);
  assert.match(chatJs, /local-autoconfig-modal/);
  assert.match(chatJs, /btn-close-matrix/);

  assert.match(chatCss, /\.hdr-right\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(chatCss, /max-width:\s*92vw/);
  assert.match(chatCss, /overflow-y:\s*auto\s*!important/);
});

test('Dashboard overlays, z-index, hover contrast, LAN copy, and clean HTML hygiene are enforced', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'theme.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.doesNotMatch(indexHtml, /ksna\.site/i, 'index.html must not contain hardcoded personal domain');
  assert.doesNotMatch(indexHtml, /\bksna\b/i, 'index.html must not contain personal project/domain names');
  assert.doesNotMatch(indexHtml, /v5\.17\.13/i, 'index.html must not contain stale version label');
  assert.match(indexHtml, /type="button"\s+id="btn-check-update"/);
  assert.match(indexHtml, /type="button"\s+id="btn-web-logout"/);

  assert.match(styleCss, /\.modal-backdrop\s*\{[^}]*position:\s*fixed/s);
  assert.match(styleCss, /\.modal-dialog\s*\{[^}]*background:\s*var\(--panel\)/s);
  const remoteZ = styleCss.match(/\.remote-modal\s*\{[^}]*z-index:\s*(\d+)/s);
  assert.ok(remoteZ && Number(remoteZ[1]) > 2400, '.remote-modal z-index must exceed .topo-card.is-expanded (2400)');

  assert.match(themeCss, /a:not\(\.btn\):not\(\.tab-btn\):not\(\.menu-item\):not\(\.mob-nav-btn\):hover/);

  assert.match(appJs, /window\.tunlinkCopyText\s*=/);
  assert.match(appJs, /document\.querySelectorAll\('\.mob-nav-btn\[data-mob-view\]'\)/);
  assert.match(appJs, /dlMenuLink\.getAttribute\('target'\)\s*!==\s*'_blank'/);
  assert.match(appJs, /risk-warning-modal/);
});

test('Portal slot API whitelist includes /api/update/versions, /api/update/rollback, and /api/pair/regenerate', () => {
  assert.equal(isAllowedPortalSlotApiPath('/api/update/versions'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/update/rollback'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/pair/regenerate'), true);
});

test('Guide TOC shows full titles without ellipsis, TOC & right module dock collapse cleanly, and Chat AI uses guide context', () => {
  const guideCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'guide.css'), 'utf8');
  const guideJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'guide.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  const tocRule = guideCss.match(/\.guide-toc-link\s*\{[^}]*\}/s)?.[0] || '';
  assert.match(tocRule, /white-space:\s*normal/);
  assert.doesNotMatch(tocRule, /text-overflow:\s*ellipsis/);
  assert.doesNotMatch(tocRule, /white-space:\s*nowrap/);
  assert.match(guideCss, /\.guide-layout\.toc-collapsed/);

  assert.match(guideJs, /btn-guide-toggle-toc/);
  assert.match(guideJs, /btn-guide-toc-collapse/);
  assert.match(guideJs, /btn-guide-ask-ai-config/);
  assert.match(guideJs, /tunlink_guide_toc_collapsed/);

  assert.doesNotMatch(indexHtml, /id="btn-header-toggle-side"/);
  assert.match(indexHtml, /id="btn-side-dock-expand"/);
  assert.match(indexHtml, /id="btn-side-dock-collapse"/);
  assert.match(styleCss, /\.main-grid\.side-collapsed/);
  assert.match(appJs, /tunlink_side_dock_collapsed/);
  assert.match(appJs, /window\.setSideDockCollapsed\s*=/);

  assert.equal(buildGuideContextForAiPrompt('1 + 1 bằng mấy?'), '');
  const ctx = buildGuideContextForAiPrompt('Giúp tôi cấu hình Cherry Studio và nút tùy chỉnh TunLink');
  assert.ok(ctx.includes('USER_GUIDE.md'));
  assert.ok(ctx.includes('Cherry Studio'));
  assert.ok(ctx.length <= 3800);
});

test('Live Topology supports StarCraft & Warhammer 40K battle themes, resize handle, wider LLM/CLI spacing, and clean lines without duplicate labels', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const topoJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'topology-flow.js'), 'utf8');
  const topoCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'topology-flow.css'), 'utf8');

  assert.match(indexHtml, /id="topo-theme-switcher"/);
  assert.match(indexHtml, /data-topo-theme-pick="starcraft"/);
  assert.match(indexHtml, /data-topo-theme-pick="warhammer"/);
  assert.match(indexHtml, /id="topo-resize-handle"/);
  assert.match(indexHtml, /id="topo-svg"[^>]*width="1680"/);

  assert.match(topoJs, /TOPO_THEMES\s*=\s*\['electric',\s*'starcraft',\s*'warhammer'\]/);
  assert.match(topoJs, /STORAGE_HEIGHT_KEY/);
  assert.match(topoJs, /bindResizeHandle/);
  assert.match(topoJs, /Terran vs Zerg/);
  assert.match(topoJs, /Space Marine vs Ork/);
  assert.match(topoJs, /buildBattleUnitSvg/);
  assert.match(topoJs, /zergling/);
  assert.match(topoJs, /ork-rusher/);
  assert.match(topoJs, /midBlast/);
  // Wider satellite spacing: Machine at x=860 (~200px wide -> 1060), LLM/CLI at x=1340 (>= 280px gap)
  assert.match(topoJs, /const mx = 860;/);
  assert.match(topoJs, /defaultX:\s*1340/);
  assert.match(topoJs, /id:\s*`edge-cli-\$\{n\.nodeId\}`[\s\S]*?label:\s*''/);
  // One LLM edge per engine service (edge-llm-<nodeId>-<serviceId>) so multi-engine nodes don't collide.
  assert.match(topoJs, /id:\s*`edge-llm-\$\{n\.nodeId\}[^`]*`[\s\S]*?label:\s*''/);

  assert.match(topoCss, /\.topo-theme-switcher/);
  assert.match(topoCss, /\.topo-resize-handle/);
  assert.match(topoCss, /\.topo-muzzle-flash/);
  assert.match(topoCss, /\.topo-shockwave/);
  assert.match(topoCss, /\[data-topo-theme="starcraft"\]/);
  assert.match(topoCss, /\[data-topo-theme="warhammer"\]/);
  assert.match(topoCss, /\.topo-proj-terran/);
  assert.match(topoCss, /\.topo-proj-ork/);

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /tunlink_reloaded_ver/);
});

test('Mobile Web UI provides top-right menu drawer, downloads, touch remote, cross-device sync, and mobile APK slot proxy', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'style.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'theme.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');

  assert.match(indexHtml, /id="btn-mobile-menu-toggle"/);
  assert.match(indexHtml, /id="mobile-all-menu-drawer"/);
  assert.match(indexHtml, /id="mobile-quick-strip"/);
  assert.match(indexHtml, /id="btn-drawer-download-sw"/);
  assert.match(indexHtml, /id="btn-drawer-mobile-app"/);
  assert.match(indexHtml, /id="btn-drawer-join-swarm"/);
  assert.match(indexHtml, /id="btn-drawer-sync-now"/);
  assert.match(indexHtml, /id="mob-drawer-search"/);
  assert.match(indexHtml, /id="mob-drawer-machines-list"/);
  assert.match(indexHtml, /id="mob-drawer-nav-grid"/);
  assert.match(indexHtml, /id="btn-remote-touch-mode"/);

  assert.match(styleCss, /\.mob-menu-trigger/);
  assert.match(styleCss, /\.mobile-all-menu-drawer/);
  assert.match(styleCss, /\.mobile-quick-strip/);
  assert.match(styleCss, /touch-action:\s*none/);
  assert.match(themeCss, /html\[data-theme="light"\]\s*\.mobile-all-menu-drawer/);

  assert.match(appJs, /openMobileMenuDrawer/);
  assert.match(appJs, /syncMobileDrawerNav/);
  assert.match(appJs, /syncMobileDrawerMachines/);
  assert.match(appJs, /tunlink-sync-v1/);
  assert.match(appJs, /visibilitychange/);
  assert.match(appJs, /syncAllNow/);
  assert.match(appJs, /touchstart/);
  assert.match(appJs, /touchmove/);
  assert.match(appJs, /touchend/);
  assert.match(appJs, /btn-remote-touch-mode/);

  assert.equal(isAllowedPortalSlotApiPath('/api/mobile/version'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mobile/apk'), true);
  assert.equal(isAllowedGatewayApiPath('/api/mobile/version'), true);
  assert.equal(isAllowedGatewayApiPath('/api/mobile/apk'), true);
});

test('Easy Mode vs Advanced Mode provides instant toggle, simplified dashboard, and full Advanced fallback', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const easyCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'easy-mode.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

  assert.match(easyCss, /html\[data-ui-mode="easy"\]/);
  assert.match(easyCss, /\.ui-mode-switcher/);
  assert.match(easyCss, /\.easy-devices-grid/);
  assert.match(easyCss, /#chat-menu-aside/);
  assert.match(easyCss, /#latest-updates-strip/);
  assert.match(easyCss, /#project-alliance-bar/);
  assert.match(easyCss, /#chat-right-dock/);
  assert.match(easyCss, /#right-dock-resizer/);

  assert.match(indexHtml, /tunlink_ui_mode_v1/);
  assert.match(indexHtml, /href="\/easy-mode\.css"/);
  assert.match(indexHtml, /id="ui-mode-switcher"/);
  assert.match(indexHtml, /id="easy-home-panel"/);
  assert.match(indexHtml, /id="card-ui-mode-settings"/);
  assert.match(indexHtml, /id="btn-drawer-ui-mode"/);
  assert.match(indexHtml, /data-easy="1"/);

  assert.match(chatHtml, /id="btn-chat-ui-mode"/);
  assert.match(chatHtml, /id="chat-ui-mode-switcher"/);
  assert.match(chatHtml, /id="btn-easy-chat-menu"/);
  assert.match(chatHtml, /id="btn-chat-mode-easy"/);
  assert.match(chatHtml, /id="btn-chat-mode-advanced"/);
  assert.match(chatHtml, /href="\/easy-mode\.css"/);

  assert.match(appJs, /window\.setUiMode\s*=/);
  assert.match(appJs, /function renderEasyHomeDevices/);
  assert.match(appJs, /tunlink_ui_mode_v1/);
  assert.match(appJs, /easyWakeAndUnlockAndroid/);

  assert.match(serverMjs, /\/easy-mode\.css/);
});
