import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeCrossDeskWebUrl,
  parseCrossDeskConfigIni,
  parseCrossDeskBinaryCache,
  selectCrossDeskReleaseAsset,
  detectCrossDesk
} from '../src/integrations.mjs';
import { detectMachineSoftwareStatus } from '../src/machine-setup.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('selectCrossDeskReleaseAsset matches official kunkundi/crossdesk release assets per OS/arch', () => {
  const sampleAssets = [
    { name: 'crossdesk-android-arm64-v1.7.8-1-20261201.apk', browser_download_url: 'https://example.com/android.apk' },
    { name: 'crossdesk-ios-arm64-unsigned-v1.7.8-1-20261201.zip', browser_download_url: 'https://example.com/ios.zip' },
    { name: 'crossdesk-linux-amd64-v1.7.8-1-20261201.deb', browser_download_url: 'https://example.com/linux-amd64.deb' },
    { name: 'crossdesk-linux-arm64-v1.7.8-1-20261201.deb', browser_download_url: 'https://example.com/linux-arm64.deb' },
    { name: 'crossdesk-macos-arm64-v1.7.8-1-20261201.pkg', browser_download_url: 'https://example.com/mac-arm64.pkg' },
    { name: 'crossdesk-macos-x64-v1.7.8-1-20261201.pkg', browser_download_url: 'https://example.com/mac-x64.pkg' },
    { name: 'crossdesk-virtual-desktop-xfce-linux-amd64-v1.7.8-1-20261201.deb', browser_download_url: 'https://example.com/xfce-amd64.deb' },
    { name: 'crossdesk-win-x64-portable-v1.7.8-1-20261201.zip', browser_download_url: 'https://example.com/win-portable.zip' },
    { name: 'crossdesk-win-x64-v1.7.8-1-20261201.exe', browser_download_url: 'https://example.com/win.exe' }
  ];

  assert.equal(selectCrossDeskReleaseAsset(sampleAssets, 'win32', 'x64')?.name, 'crossdesk-win-x64-v1.7.8-1-20261201.exe');
  assert.equal(selectCrossDeskReleaseAsset(sampleAssets, 'linux', 'x64')?.name, 'crossdesk-linux-amd64-v1.7.8-1-20261201.deb');
  assert.equal(selectCrossDeskReleaseAsset(sampleAssets, 'linux', 'arm64')?.name, 'crossdesk-linux-arm64-v1.7.8-1-20261201.deb');
  assert.equal(selectCrossDeskReleaseAsset(sampleAssets, 'darwin', 'arm64')?.name, 'crossdesk-macos-arm64-v1.7.8-1-20261201.pkg');
  assert.equal(selectCrossDeskReleaseAsset(sampleAssets, 'darwin', 'x64')?.name, 'crossdesk-macos-x64-v1.7.8-1-20261201.pkg');
  assert.equal(selectCrossDeskReleaseAsset(sampleAssets, 'android', 'arm64')?.name, 'crossdesk-android-arm64-v1.7.8-1-20261201.apk');

  const xfceOnly = [{ name: 'crossdesk-virtual-desktop-xfce-linux-amd64-v1.7.8-1-20261201.deb', browser_download_url: 'x' }];
  assert.equal(selectCrossDeskReleaseAsset(xfceOnly, 'linux', 'x64'), null);
});

test('parseCrossDeskConfigIni extracts direct IP, self-hosted host, and ports cleanly', () => {
  const sampleIni = [
    '[crossdesk]',
    'enable_ip_direct = true',
    'ip_direct_only = false',
    'enable_self_hosted = true',
    'signal_server_host = relay.example.com',
    'signal_server_port = 9199',
    'direct_port = 52999'
  ].join('\n');

  const parsed = parseCrossDeskConfigIni(sampleIni);
  assert.equal(parsed.ipDirectEnabled, true);
  assert.equal(parsed.ipDirectOnly, false);
  assert.equal(parsed.selfHosted, true);
  assert.equal(parsed.serverHost, 'relay.example.com');
  assert.equal(parsed.serverPort, 9199);
  assert.equal(parsed.directPort, 52999);

  const empty = parseCrossDeskConfigIni('');
  assert.equal(empty.ipDirectEnabled, true);
  assert.equal(empty.serverPort, 9099);
  assert.equal(empty.directPort, 52888);
});

test('parseCrossDeskBinaryCache extracts 9-digit device ID without leaking password', () => {
  const buf = Buffer.alloc(128, 0);
  buf.writeUInt32LE(0x33444358, 0);
  buf.writeUInt32LE(3, 4);
  buf.write('987654321@Ab12Cd', 8, 'utf8');

  const parsed = parseCrossDeskBinaryCache(buf);
  assert.equal(parsed.id, '987654321');
  assert.equal(parsed.password, undefined);

  const badBuf = Buffer.alloc(64, 0);
  badBuf.writeUInt32LE(0x12345678, 0);
  assert.equal(parseCrossDeskBinaryCache(badBuf).id, '');
  assert.equal(parseCrossDeskBinaryCache(Buffer.alloc(10)).id, '');
});

test('normalizeCrossDeskWebUrl allows https/http and rejects unsafe schemes', () => {
  assert.equal(normalizeCrossDeskWebUrl(''), 'https://web.crossdesk.cn/');
  assert.equal(normalizeCrossDeskWebUrl('https://crossdesk.example.com/web'), 'https://crossdesk.example.com/web');
  assert.equal(normalizeCrossDeskWebUrl('javascript:alert(1)'), 'https://web.crossdesk.cn/');
});

test('detectCrossDesk executes safely and returns required metadata shape', async () => {
  const status = await detectCrossDesk({
    crossdesk: { id: '123456789', password: 'secret', directPort: 52888, webUrl: 'https://web.crossdesk.cn/' }
  }, true);
  assert.equal(typeof status.installed, 'boolean');
  assert.equal(status.id, '123456789');
  assert.equal(status.hasPassword, true);
  assert.equal(status.directPort, 52888);
  assert.equal(status.webUrl, 'https://web.crossdesk.cn/');
  assert.equal(status.repoUrl, 'https://github.com/kunkundi/crossdesk');
  assert.match(status.downloadUrl, /github\.com\/kunkundi\/crossdesk\/releases/);
});

test('CrossDesk UI elements and modal handlers exist in index.html and app.js', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(html, /id="crossdesk-modal"/);
  assert.match(html, /id="crossdesk-form"/);
  assert.match(html, /id="btn-open-crossdesk"/);
  assert.match(html, /id="btn-cd-launch-web"/);
  assert.match(html, /id="btn-cd-install"/);

  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /window\.openCrossDeskModal\s*=/);
  assert.match(appJs, /\/api\/mesh\/remote\/crossdesk/);
  assert.match(appJs, /\/api\/integrations\/crossdesk/);
});

test('detectMachineSoftwareStatus reads CrossDesk metadata without spawning GUI binary with --version', async () => {
  const setupSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'machine-setup.mjs'), 'utf8');
  assert.doesNotMatch(setupSrc, /execVersionCmd\(\s*crossdeskBin/);
  assert.doesNotMatch(setupSrc, /execVersionCmd\(\s*nodInfo\.detail/);

  const sw = await detectMachineSoftwareStatus();
  assert.equal(sw.ok, true);
  const cd = (sw.items || []).find((i) => i.id === 'crossdesk');
  assert.ok(cd, 'CrossDesk item should be present in software status');
  if (process.platform === 'linux' && cd.installed) {
    assert.ok(cd.version && /^\d+\.\d+/.test(cd.version), `Expected dpkg version for installed CrossDesk, got "${cd.version}"`);
  }
});
