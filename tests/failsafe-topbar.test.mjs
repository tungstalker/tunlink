import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('public/failsafe-bar.js exposes standalone Home & Update controls, crash watchdog, and native bar awareness', () => {
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public/failsafe-bar.js'), 'utf8');
  assert.match(js, /tunlink-failsafe-topbar/);
  assert.match(js, /tl-fs-home-btn/);
  assert.match(js, /tl-fs-update-btn/);
  assert.match(js, /\/api\/update\/check/);
  assert.match(js, /hasNativeTopBar/);
  assert.match(js, /--tl-topbar-h/);
  assert.match(js, /checkAppShellBoot/);
  assert.match(js, /window\.TunLinkFailsafeBar\s*=/);
});

test('Website index.html & chat.html pin #tunlink-failsafe-topbar outside hidden shells before app.js/chat.js', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
  const easyCss = fs.readFileSync(path.join(ROOT_DIR, 'public/easy-mode.css'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT_DIR, 'public/style.css'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.css'), 'utf8');

  // index.html placement before #web-login-gate and #web-shell
  const navIdx = indexHtml.indexOf('id="tunlink-failsafe-topbar"');
  const gateIdx = indexHtml.indexOf('id="web-login-gate"');
  const shellIdx = indexHtml.indexOf('id="web-shell"');
  const fsScriptIdx = indexHtml.indexOf('src="/failsafe-bar.js"');
  const appScriptIdx = indexHtml.indexOf('src="/app.js"');
  assert.ok(navIdx > 0 && navIdx < gateIdx && gateIdx < shellIdx, 'failsafe bar must sit before #web-login-gate and #web-shell');
  assert.ok(fsScriptIdx > navIdx && fsScriptIdx < appScriptIdx, 'failsafe-bar.js must load before app.js');
  assert.match(indexHtml, /id="tl-fs-home-btn"/);
  assert.match(indexHtml, /id="tl-fs-update-btn"/);
  assert.doesNotMatch(indexHtml, /id="btn-check-update"[^>]*mob-hide-header/);

  // chat.html placement before #login-view and #chat-view
  const cNavIdx = chatHtml.indexOf('id="tunlink-failsafe-topbar"');
  const cLoginIdx = chatHtml.indexOf('id="login-view"');
  const cViewIdx = chatHtml.indexOf('id="chat-view"');
  const cFsIdx = chatHtml.indexOf('src="/failsafe-bar.js"');
  const cJsIdx = chatHtml.indexOf('src="/chat.js"');
  assert.ok(cNavIdx > 0 && cNavIdx < cLoginIdx && cLoginIdx < cViewIdx, 'failsafe bar must sit before #login-view and #chat-view');
  assert.ok(cFsIdx > cNavIdx && cFsIdx < cJsIdx, 'failsafe-bar.js must load before chat.js');
  assert.match(chatHtml, /id="tl-fs-home-btn"/);
  assert.match(chatHtml, /id="tl-fs-update-btn"/);

  // Never hidden in Easy Mode or overlapped by sticky/fixed elements
  assert.doesNotMatch(easyCss, /html\[data-ui-mode="easy"\]\s*#btn-check-update/);
  assert.match(styleCss, /padding-top:\s*var\(--tl-topbar-h,\s*0px\)/);
  assert.match(styleCss, /\.site-header\s*\{[^}]*top:\s*var\(--tl-topbar-h,\s*0px\)/s);
  assert.match(chatCss, /height:\s*calc\(100dvh\s*-\s*var\(--tl-topbar-h,\s*0px\)\)/);
});

test('Server wires /failsafe-bar.js in static cache-busting, mobileShortcuts, and /download page', () => {
  const serverMjs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  assert.match(serverMjs, /failsafe-bar\\\.js/);
  assert.match(serverMjs, /\['\/failsafe-bar\.js',\s*'failsafe-bar\.js'\]/);
  const dlStart = serverMjs.indexOf('const dlHtml = `<!DOCTYPE html>');
  const dlEnd = serverMjs.indexOf('</html>`;', dlStart);
  const dlHtml = serverMjs.slice(dlStart, dlEnd);
  assert.match(dlHtml, /id="tunlink-failsafe-topbar"/);
  assert.match(dlHtml, /id="tl-fs-home-btn"/);
  assert.match(dlHtml, /id="tl-fs-update-btn"/);
  assert.match(dlHtml, /src="\/failsafe-bar\.js"/);
});

test('Desktop apps (Linux GTK, Desktop Launcher UI, Tauri, macOS Swift) keep Home & Update pinned on top', () => {
  const gtkPy = fs.readFileSync(path.join(ROOT_DIR, 'desktop/linux/tunlink-desktop-gtk.py'), 'utf8');
  const uiHtml = fs.readFileSync(path.join(ROOT_DIR, 'desktop/ui/index.html'), 'utf8');
  const mainRs = fs.readFileSync(path.join(ROOT_DIR, 'desktop/src-tauri/src/main.rs'), 'utf8');
  const appSwift = fs.readFileSync(path.join(ROOT_DIR, 'desktop/macos/TunLinkApp.swift'), 'utf8');

  assert.match(gtkPy, /hasNativeTopBar:\s*true/);
  assert.match(gtkPy, /tl-native-topbar/);
  assert.match(gtkPy, /Quay về trang chủ/);
  assert.match(gtkPy, /Cập nhật/);

  assert.match(uiHtml, /id="tunlink-failsafe-topbar"/);
  assert.match(uiHtml, /id="tl-fs-home-btn"/);
  assert.match(uiHtml, /id="tl-fs-update-btn"/);

  assert.match(mainRs, /ensureDesktopFailsafeBar/);
  assert.match(mainRs, /tl-fs-home-btn/);
  assert.match(mainRs, /tl-fs-update-btn/);

  assert.match(appSwift, /ensureDesktopFailsafeBar/);
  assert.match(appSwift, /tl-fs-home-btn/);
  assert.match(appSwift, /tl-fs-update-btn/);
});
