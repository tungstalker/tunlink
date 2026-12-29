import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve('.');

test('Desktop GTK topbar hides duplicate web bar, hides header update btn, adds Back btn, and clears tabs on Home', () => {
  const py = fs.readFileSync(path.join(ROOT_DIR, 'desktop/linux/tunlink-desktop-gtk.py'), 'utf8');
  const uiHtml = fs.readFileSync(path.join(ROOT_DIR, 'desktop/ui/index.html'), 'utf8');

  assert.match(py, /APP_VERSION\s*=\s*"\d+\.\d+\.\d+"/);
  const earlyFlagIdx = py.indexOf('window.__TUNLINK_DESKTOP_NATIVE_TOPBAR__ = true;');
  const earlyReturnIdx = py.indexOf("if (window.location.hostname === 'tunlink.localhost'");
  assert.ok(earlyFlagIdx > 0 && earlyFlagIdx < earlyReturnIdx, 'native topbar flag must be set before early return');
  assert.match(py, /#tunlink-failsafe-topbar/);
  assert.match(py, /#btn-check-update/);
  assert.match(py, /btn_back\s*=\s*Gtk\.Button\(label="← Quay lại"\)/);
  assert.match(py, /def navigate_home\(\):/);
  assert.match(py, /go_home=1/);

  assert.match(uiHtml, /__TUNLINK_DESKTOP_NATIVE_TOPBAR__/);
});

test('Failsafe bar & Workspace tabs support Back button and reliable Home across overlay tabs', () => {
  const fsJs = fs.readFileSync(path.join(ROOT_DIR, 'public/failsafe-bar.js'), 'utf8');
  const wsJs = fs.readFileSync(path.join(ROOT_DIR, 'public/workspace-tabs-bar.js'), 'utf8');

  assert.match(fsJs, /id="tl-fs-back-btn"/);
  assert.match(fsJs, /__TUNLINK_DESKTOP_NATIVE_TOPBAR__/);
  assert.match(fsJs, /ws\.goHome/);
  assert.match(fsJs, /\/\?go_home=1/);

  assert.match(wsJs, /function goHome\(\)/);
  assert.match(wsJs, /goHomeFlag/);
  assert.match(wsJs, /goHome,/);
});

test('Header removes Hide Module button, hides Update in desktop app, and provides right sidebar expand button', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public/style.css'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public/app.js'), 'utf8');

  assert.doesNotMatch(html, /id="btn-header-toggle-side"/);
  assert.match(html, /id="btn-side-dock-expand"[^>]*>[\s\S]*?class="dock-expand-label"/);
  assert.match(chatHtml, /id="btn-chat-right-dock-expand"[^>]*>[\s\S]*?class="dock-expand-label"/);
  assert.match(css, /html\.tl-desktop-app\s+#btn-check-update/);
  assert.match(css, /\.side-dock-expand-btn\s*\{[\s\S]*?flex-direction:\s*column[\s\S]*?width:\s*28px/);
  assert.match(css, /\.side-dock-expand-btn\s+\.dock-expand-label\s*\{[\s\S]*?writing-mode:\s*vertical-rl/);
  assert.match(chatCss, /\.right-dock-expand-pill\s*\{[\s\S]*?flex-direction:\s*column[\s\S]*?width:\s*28px/);
  assert.match(chatCss, /\.right-dock-expand-pill\s+\.dock-expand-label\s*\{[\s\S]*?writing-mode:\s*vertical-rl/);
  assert.match(appJs, /btn-side-dock-expand/);
  assert.match(appJs, /classList\.add\('tl-desktop-app'\)/);
});

test('Studio provides in-app file preview modal with Back button and removes duplicate popstate helpers', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public/products.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public/products.js'), 'utf8');

  assert.match(html, /id="studio-file-preview-modal"/);
  assert.match(html, /id="btn-close-file-preview"[^>]*>← Quay lại</);
  assert.match(js, /function openStudioFilePreview\(/);
  assert.match(js, /function closeStudioFilePreview\(/);
  assert.equal((js.match(/function getStudioMode\(\)/g) || []).length, 1);
  assert.equal((js.match(/function renderDesignDeliverables\(/g) || []).length, 1);
  assert.equal((js.match(/async function refreshHostedWebSites\(/g) || []).length, 1);
});
