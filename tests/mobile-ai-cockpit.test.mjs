import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('public/mobile-manifest.json defines standalone TunLink AI PWA', () => {
  const raw = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mobile-manifest.json'), 'utf8');
  const manifest = JSON.parse(raw);
  assert.equal(manifest.start_url, '/mobile');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.short_name, 'TunLink AI');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
});

test('public/mobile-ai.html provides Antigravity-style AI Chat, Hub control, drawer, and sheets', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mobile-ai.html'), 'utf8');
  assert.match(html, /href="\/mobile-manifest\.json"/);
  assert.match(html, /id="ma-login-view"/);
  assert.match(html, /id="ma-app"/);
  assert.match(html, /id="view-chat"/);
  assert.match(html, /id="view-hub"/);
  assert.match(html, /id="ma-chat-stream"/);
  assert.match(html, /id="ma-hub-nodes"/);
  assert.match(html, /id="ma-hub-jobs"/);
  assert.match(html, /id="ma-daily-tasks"/);
  assert.match(html, /id="ma-drawer"/);
  assert.match(html, /id="ma-model-sheet"/);
  assert.match(html, /id="ma-project-sheet"/);
  assert.match(html, /id="ma-pwa-nav"/);
  assert.match(html, /id="ma-file-input"/);
  assert.match(html, /id="btn-mic"/);
  assert.match(html, /id="btn-send"/);
});

test('public/mobile-ai.css uses 100dvh, safe-area insets, and hides PWA nav in native mode', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mobile-ai.css'), 'utf8');
  assert.match(css, /100dvh/);
  assert.match(css, /safe-area-inset-top/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /\.ma-app\.is-native\s+\.ma-pwa-nav\s*\{[^}]*display:\s*none/s);
});

test('public/mobile-ai.js wires Hub APIs, XSS-safe markdown, voice, attachments, and native hooks', () => {
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mobile-ai.js'), 'utf8');
  assert.match(js, /\/api\/chat\/session/);
  assert.match(js, /\/api\/chat\/login/);
  assert.match(js, /\/api\/chat\/state/);
  assert.match(js, /\/api\/chat\/send/);
  assert.match(js, /\/api\/chat\/stop/);
  assert.match(js, /\/api\/chat\/resume/);
  assert.match(js, /\/api\/chat\/lead/);
  assert.match(js, /\/api\/chat\/attachments\/upload/);
  assert.match(js, /\/api\/chat\/voice\/transcribe/);
  assert.match(js, /\/api\/chat\/conversations\/create/);
  assert.match(js, /\/api\/chat\/daily-tasks\/toggle/);
  assert.match(js, /\/api\/chat\/daily-tasks\/run/);
  assert.match(js, /function esc\(/);
  assert.match(js, /function renderMarkdown\(/);
  assert.match(js, /window\.__tunlinkSetMobileTab/);
  assert.match(js, /window\.__tunlinkHandleBack/);
  assert.match(js, /window\.__tunlinkReloadState/);
  assert.match(js, /window\.TunLinkNative/);
});

test('src/server.mjs serves /mobile routes and authorizes paired devices on /api/chat/session', () => {
  const srv = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  assert.match(srv, /\['\/mobile',\s*'mobile-ai\.html'\]/);
  assert.match(srv, /\['\/mobile-ai\.css',\s*'mobile-ai\.css'\]/);
  assert.match(srv, /\['\/mobile-ai\.js',\s*'mobile-ai\.js'\]/);
  assert.match(srv, /\['\/mobile-manifest\.json',\s*'mobile-manifest\.json'\]/);
  assert.match(srv, /const peerAuthed = isSwarmPeerAuthorized\(req\);/);
  assert.match(srv, /authenticated:\s*isMobileOrLocalAuthorized\(req\)\s*\|\|\s*peerAuthed/);
  assert.match(srv, new RegExp(`let APP_VERSION = '${pkg.version.replace(/\./g, '\\.')}'`));
});

test('Rust core implements loopback-only token-authenticated Hub proxy and JNI getters', () => {
  const stateRs = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'rust', 'src', 'state.rs'), 'utf8');
  const netRs = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'rust', 'src', 'network.rs'), 'utf8');
  const libRs = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'rust', 'src', 'lib.rs'), 'utf8');

  assert.match(stateRs, /pub proxy_port:/);
  assert.match(stateRs, /pub proxy_token:/);
  assert.match(stateRs, /pub fn get_active_hub\(/);
  assert.match(stateRs, /pub fn set_active_hub\(/);

  assert.match(netRs, /TcpListener::bind\("127\.0\.0\.1:0"\)/);
  assert.match(netRs, /"\/__tunlink_auth"/);
  assert.match(netRs, /tl_local_proxy/);
  assert.match(netRs, /verify_secret\(/);
  assert.match(netRs, /HttpOnly; SameSite=Strict/);
  assert.match(netRs, /pub async fn run_local_hub_proxy\(/);

  assert.match(libRs, /Java_com_tunlink_agent_RustBridge_nativeGetHubProxyInfo/);
  assert.match(libRs, /Java_com_tunlink_agent_RustBridge_nativeSetActiveHub/);
});

test('Android app wires 3-tab shell, WebView loopback auth, TunLinkNative bridge, and RECORD_AUDIO', () => {
  const manifest = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  const rustBridge = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'tunlink', 'agent', 'RustBridge.kt'), 'utf8');
  const mainAct = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'tunlink', 'agent', 'MainActivity.kt'), 'utf8');
  const strings = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8');

  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  assert.match(strings, /<string name="app_name">TunLink AI<\/string>/);
  assert.match(rustBridge, /external fun nativeGetHubProxyInfo\(\): String/);
  assert.match(rustBridge, /external fun nativeSetActiveHub\(hubId: String\): String/);
  assert.match(mainAct, /addJavascriptInterface\(NativeJsBridge\(\), "TunLinkNative"\)/);
  assert.match(mainAct, /__tunlink_auth\?token=/);
  assert.match(mainAct, /onShowFileChooser/);
  assert.match(mainAct, /onPermissionRequest/);
  assert.match(mainAct, /__tunlinkSetMobileTab/);
  assert.match(mainAct, /__tunlinkHandleBack/);
  assert.match(mainAct, /✨ Local AI/);
  assert.match(mainAct, /🖥️ Hub/);
  assert.match(mainAct, /⚙️ Cài đặt/);
  assert.match(mainAct, /showHubPinJoinDialog/);
  assert.match(rustBridge, /external fun nativeJoinByPin\(hubUrl: String, pin: String\): String/);
});

test('CI workflow uses persistent cached keystore and Hub supports zero-PC pairing & GitHub APK sync', () => {
  const wf = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'build-android-apk.yml'), 'utf8');
  const srv = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mobile-ai.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'mobile-ai.js'), 'utf8');
  const netRs = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'rust', 'src', 'network.rs'), 'utf8');
  const libRs = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'rust', 'src', 'lib.rs'), 'utf8');

  assert.match(wf, /tunlink-android-ci-keystore-v1/);
  assert.match(wf, /tunlink-ci\.jks/);
  assert.match(wf, /gradle assembleRelease/);
  assert.doesNotMatch(wf, /gradle assembleDebug/);

  assert.match(srv, /function maybeSyncMobileApkFromGitHub\(/);
  assert.match(srv, /\/api\/mobile\/sync-github/);
  assert.match(srv, /\/api\/pair\/mobile-pin-join/);
  assert.match(srv, /\/api\/chat\/mobile-invite/);
  assert.match(srv, /\['\/qr\.js',\s*'qr\.js'\]/);
  assert.match(srv, /syncApkFromGitHub/);

  assert.match(html, /src="\/qr\.js"/);
  assert.match(html, /id="ma-pair-sheet"/);
  assert.match(html, /id="ma-pair-deeplink"/);
  assert.match(js, /\/api\/chat\/mobile-invite/);
  assert.match(js, /loadPairInvite/);

  assert.match(netRs, /pub async fn join_by_pin\(/);
  assert.match(netRs, /\/api\/pair\/mobile-pin-join/);
  assert.match(libRs, /Java_com_tunlink_agent_RustBridge_nativeJoinByPin/);

  const mainAct = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'android', 'app', 'src', 'main', 'java', 'com', 'tunlink', 'agent', 'MainActivity.kt'), 'utf8');
  assert.match(mainAct, /private fun styledDialogInput\(/);
  assert.match(js, /intent:\/\/join\?/);

  const gradle = fs.readFileSync(path.join(ROOT_DIR, 'mobile', 'android', 'app', 'build.gradle.kts'), 'utf8');
  assert.match(gradle, /rootProject\.file\("tunlink-release\.jks"\)/);
  assert.match(wf, /mobile\/android\/app\/tunlink-release\.jks/);
  assert.match(wf, /TUNLINK_KEYSTORE_PATH=\$TARGET_KS/);
  assert.match(wf, /keytool -printcert -jarfile/);
  assert.match(wf, /Android Debug/);
  assert.match(srv, /url\.searchParams\.get\('mobile'\) === '1'/);
  assert.match(js, /\/api\/chat\/state\$\{qs\}/);
  assert.match(js, /\?mobile=1/);

  // PIN-join uses real WebAuthManager method and zero personal domain hints leak
  assert.match(srv, /!webAuth\.needsPasswordSetup\(\)/);
  assert.doesNotMatch(srv, /webAuth\.isPasswordConfigured\(/);
  assert.doesNotMatch(netRs, /ksna\.site/i);
  assert.doesNotMatch(mainAct, /ksna\.site/i);
  assert.doesNotMatch(html, /ksna\.site/i);
  assert.doesNotMatch(js, /ksna\.site/i);

  // Multi-Swarm switcher, add-swarm overlay, and logout exist
  assert.match(mainAct, /private fun showSwarmPickerDialog\(/);
  assert.match(mainAct, /private fun openAddSwarmOverlay\(/);
  assert.match(mainAct, /private fun confirmLogoutActiveSwarm\(/);
  assert.match(mainAct, /➕ Thêm Swarm mới/);
  assert.match(mainAct, /🔀 Chọn Swarm/);
  assert.match(mainAct, /🚪 Đăng xuất/);
});
