import { strict as assert } from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { ProfileSessionStore } from '../src/profile-session-store.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const helperSrc = fs.readFileSync(path.join(ROOT, 'public/mobile-media-helper.js'), 'utf8');
const sandbox = {
  globalThis: null,
  window: null,
  Blob,
  Buffer,
  URL,
  URLSearchParams,
  console,
  setTimeout,
  clearTimeout
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.runInNewContext(helperSrc, sandbox, { filename: 'public/mobile-media-helper.js' });
const media = sandbox.TunLinkMobileMedia;

const readPub = (rel) => fs.readFileSync(path.join(ROOT, 'public', rel), 'utf8');

test('TunLinkMobileMedia: isAcceptedMediaFile accepts images, videos, and extensionless Android picks', () => {
  assert.equal(media.isAcceptedMediaFile(null), false);
  assert.equal(media.isAcceptedMediaFile({ type: 'image/png', name: 'a.png', size: 120 }), true);
  assert.equal(media.isAcceptedMediaFile({ type: 'video/mp4', name: 'clip.mp4', size: 5000 }), true);
  assert.equal(media.isAcceptedMediaFile({ type: '', name: 'IMG_001.HEIC', size: 2048 }), true);
  // Extensionless content:// Photo Picker URI on Android
  assert.equal(media.isAcceptedMediaFile({ type: '', name: '1000045212', size: 42000 }), true);
  assert.equal(media.isAcceptedMediaFile({ type: 'application/octet-stream', name: 'photo', size: 42000 }), true);
  assert.equal(media.isAcceptedMediaFile({ type: 'application/octet-stream', name: 'empty', size: 0 }), false);
  assert.equal(media.isAcceptedMediaFile({ type: 'text/plain', name: 'notes.txt', size: 120 }), false);
});

test('TunLinkMobileMedia: isVideoMediaFile detects MIME and extension', () => {
  assert.equal(media.isVideoMediaFile({ type: 'video/webm', name: 'a' }), true);
  assert.equal(media.isVideoMediaFile({ type: '', name: 'movie.mov' }), true);
  assert.equal(media.isVideoMediaFile({ type: 'image/jpeg', name: 'photo.jpg' }), false);
  assert.equal(media.isVideoMediaFile(null), false);
});

test('TunLinkMobileMedia: shouldTranscodeImage triggers on HEIC, >3.5MB, BMP, and empty MIME', () => {
  assert.equal(media.shouldTranscodeImage({ type: 'image/heic', name: 'a.heic', size: 1024 }), true);
  assert.equal(media.shouldTranscodeImage({ type: '', name: 'a.heif', size: 1024 }), true);
  assert.equal(media.shouldTranscodeImage({ type: 'image/bmp', name: 'a.bmp', size: 1024 }), true);
  assert.equal(media.shouldTranscodeImage({ type: 'image/jpeg', name: 'big.jpg', size: 4 * 1024 * 1024 }), true);
  assert.equal(media.shouldTranscodeImage({ type: '', name: '1000045212', size: 2048 }), true);
  assert.equal(media.shouldTranscodeImage({ type: 'image/jpeg', name: 'ok.jpg', size: 256 * 1024 }), false);
  assert.equal(media.shouldTranscodeImage({ type: 'image/png', name: 'ok.png', size: 1024 }), false);
  assert.equal(media.shouldTranscodeImage({ type: 'video/mp4', name: 'big.mp4', size: 20 * 1024 * 1024 }), false);
});

test('TunLinkMobileMedia: computeScaledDimensions preserves aspect ratio and clamps to maxSide', () => {
  assert.deepEqual({ ...media.computeScaledDimensions(4000, 2000, 2048) }, { width: 2048, height: 1024 });
  assert.deepEqual({ ...media.computeScaledDimensions(1000, 3000, 1500) }, { width: 500, height: 1500 });
  assert.deepEqual({ ...media.computeScaledDimensions(800, 600, 2048) }, { width: 800, height: 600 });
  assert.deepEqual({ ...media.computeScaledDimensions(0, -10, 2048) }, { width: 1, height: 1 });
});

test('TunLinkMobileMedia: normalizeImageForMobileUpload falls back safely without DOM', async () => {
  const file = new Blob(['fake-heic'], { type: 'image/heic' });
  file.name = 'IMG_2026.HEIC';
  const out = await media.normalizeImageForMobileUpload(file);
  assert.equal(out.blob, file);
  assert.equal(out.name, 'IMG_2026.HEIC');
  assert.equal(out.mimeType, 'image/heic');
});

test('TunLinkMobileMedia: readBlobAsDataUrl encodes blob as base64 data URL', async () => {
  const blob = new Blob(['hello'], { type: 'image/png' });
  const dataUrl = await media.readBlobAsDataUrl(blob);
  assert.match(dataUrl, /^data:image\/png;base64,/);
  assert.ok(dataUrl.endsWith(Buffer.from('hello').toString('base64')));
});

test('TunLinkMobileMedia: uploadMediaAttachment uses JSON base64 for small images', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, attachment: { id: 'att-1', name: 'pic.jpg', kind: 'image' } })
    };
  };
  const blob = new Blob(['abc'], { type: 'image/jpeg' });
  blob.name = 'pic.jpg';
  const out = await media.uploadMediaAttachment(blob, {
    fetchImpl: fakeFetch,
    extraHeaders: { 'X-TunLink-Client-Id': 'mob-test' }
  });
  assert.equal(out.ok, true);
  assert.equal(out.status, 200);
  assert.equal(out.attachment.id, 'att-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/chat/attachments/upload');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.equal(calls[0].init.headers['X-TunLink-Client-Id'], 'mob-test');
  const parsed = JSON.parse(calls[0].init.body);
  assert.equal(parsed.name, 'pic.jpg');
  assert.equal(parsed.mimeType, 'image/jpeg');
  assert.match(parsed.dataBase64, /^data:image\/jpeg;base64,/);
});

test('TunLinkMobileMedia: uploadMediaAttachment uses binary ArrayBuffer fallback for videos and large blobs', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, attachment: { id: 'vid-1', kind: 'video' } })
    };
  };
  const blob = new Blob(['0123456789'], { type: 'video/mp4' });
  blob.name = 'clip.mp4';
  const out = await media.uploadMediaAttachment(blob, { fetchImpl: fakeFetch });
  assert.equal(out.ok, true);
  assert.equal(out.attachment.id, 'vid-1');
  assert.match(calls[0].url, /\/api\/chat\/attachments\/upload\?name=clip\.mp4&mimeType=video%2Fmp4/);
  assert.equal(calls[0].init.headers['X-Attachment-Mime'], 'video/mp4');
  assert.ok(calls[0].init.body instanceof ArrayBuffer);
});

test('TunLinkMobileMedia: uploadMediaAttachment surfaces server errors cleanly', async () => {
  const fakeFetch = async () => ({
    ok: false,
    status: 413,
    json: async () => ({ ok: false, error: 'Tệp quá lớn' })
  });
  const blob = new Blob(['abc'], { type: 'image/png' });
  blob.name = 'big.png';
  const out = await media.uploadMediaAttachment(blob, { fetchImpl: fakeFetch });
  assert.equal(out.ok, false);
  assert.equal(out.status, 413);
  assert.equal(out.attachment, null);
  assert.equal(out.error, 'Tệp quá lớn');
});

test('Structural: /mobile-ai avoids double header, tracks visualViewport, exposes Profile in Settings, and fixes file input', () => {
  const html = readPub('mobile-ai.html');
  const css = readPub('mobile-ai.css');
  const js = readPub('mobile-ai.js');
  const gh = readPub('global-header.js');

  assert.doesNotMatch(html, /global-header\.js/);
  assert.doesNotMatch(html, /global-header\.css/);
  assert.match(gh, /\/mobile-ai/);
  assert.match(gh, /TunLinkNative/);

  assert.match(html, /<script src="\/mobile-media-helper\.js"><\/script>/);
  assert.match(html, /id="ma-file-input"[^>]*class="tl-sr-file-input"/);
  assert.match(html, /<label[^>]*id="btn-attach"[^>]*for="ma-file-input"/);
  assert.doesNotMatch(html, /<label[^>]*>(?:(?!<\/label>)[\s\S])*?<button/i);
  assert.match(html, /id="ma-settings-sheet"/);
  assert.match(html, /id="ma-profile-list"/);

  assert.match(css, /--ma-vh/);
  assert.match(css, /position:\s*fixed;\s*inset:\s*0;/);
  assert.match(css, /body\.ma-kb-open/);
  assert.match(css, /\.tl-sr-file-input/);

  assert.match(js, /initMobileViewportSync/);
  assert.match(js, /visualViewport/);
  assert.match(js, /ma-kb-open/);
  assert.match(js, /\/api\/memory\/profiles/);
  assert.match(js, /uploadMediaAttachment/);
});

test('Structural: /chat collapses desktop chrome on mobile, disables touch hover tooltips, moves Profile to Settings, and fixes file input', () => {
  const html = readPub('chat.html');
  const css = readPub('chat.css');
  const js = readPub('chat.js');
  const tabs = readPub('workspace-tabs-bar.js');

  assert.match(tabs, /@media \(max-width: 768px\)[\s\S]*#tl-ws-tabbar\.tl-ws-tabbar[\s\S]*display:\s*none\s*!important/);
  assert.match(tabs, /IS_NATIVE_MOBILE/);

  assert.match(html, /<script src="\/mobile-media-helper\.js"><\/script>/);
  assert.match(html, /id="chat-media-input"[^>]*class="tl-sr-file-input"/);
  assert.match(html, /<label[^>]*for="chat-media-input"[^>]*id="btn-attach-media"/);
  assert.match(html, /id="mob-sheet-profile-name"/);
  assert.match(html, /id="mob-sheet-profile-list"/);

  assert.match(css, /@media \(hover: none\), \(pointer: coarse\)[\s\S]*\.icon-tip-btn\[data-tooltip\]/);
  assert.match(css, /@media \(max-width: 768px\)[\s\S]*#chat-global-header[\s\S]*\.right-dock-expand-pill[\s\S]*display:\s*none\s*!important/);
  assert.match(css, /body\.mob-kb-open/);
  assert.match(css, /width:\s*42px;\s*height:\s*42px;/);

  assert.match(js, /renderMobileSheetProfiles/);
  assert.match(js, /mob-kb-open/);
  assert.match(js, /TunLinkMobileMedia/);
  assert.doesNotMatch(js, /getElementById\('btn-attach-media'\)\?\.addEventListener\('click'/);
});

test('ProfileSessionStore: extractClientIdFromRequest falls back to ?clientId= query and getUnlockedSlugs honors it', () => {
  const store = new ProfileSessionStore({ dataDir: '' });
  const headerReq = { headers: { 'x-tunlink-client-id': 'hdr-client-1' }, url: '/api/chat/state?clientId=qry-client-2' };
  assert.equal(store.extractClientIdFromRequest(headerReq), 'hdr-client-1');

  const queryReq = { headers: {}, url: '/api/chat/state?mobile=1&profile=tungstalker&clientId=mob-android-99' };
  assert.equal(store.extractClientIdFromRequest(queryReq), 'mob-android-99');

  store.createSession('tungstalker', { clientId: 'mob-android-99' });
  const unlocked = store.getUnlockedSlugs(queryReq);
  assert.equal(unlocked.has('tungstalker'), true);
});

test('Structural: mobile/peer profile sync auth gate and mobile-ai.js header/query/body wiring', () => {
  const server = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  const mobJs = readPub('mobile-ai.js');
  const chatJs = readPub('chat.js');

  assert.match(server, /mobile-or-peer-profile/);
  assert.match(server, /pathname === '\/api\/memory\/profiles' \|\| pathname === '\/api\/memory\/profiles\/session'/);
  assert.match(server, /pathname === '\/api\/memory\/profiles\/switch'/);

  assert.match(mobJs, /getAuthHeaders\(state\.activeProfileSlug \|\| '', state\.activeSwarmId \|\| 'local'\)/);
  assert.match(mobJs, /p\.isLocked \|\| p\.hasPassword/);
  assert.match(mobJs, /params\.set\('profile', profSlug\)/);
  assert.match(mobJs, /params\.set\('clientId', cid\)/);
  assert.match(mobJs, /profileSlug:\s*state\.activeProfileSlug \|\| 'default'/);
  assert.match(mobJs, /PROFILE_LOCKED/);
  assert.match(chatJs, /p\.isLocked \|\| p\.hasPassword/);
});
