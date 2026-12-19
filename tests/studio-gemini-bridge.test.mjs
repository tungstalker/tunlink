import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiWebBridge, detectGeminiPageState, GEMINI_WEB_URL } from '../src/studio-gemini-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('detectGeminiPageState flags LOGIN_REQUIRED and CHALLENGE_DETECTED without bypassing', () => {
  const loginRes = detectGeminiPageState({
    url: 'https://accounts.google.com/v3/signin',
    title: 'Sign in - Google Accounts',
    text: 'Sign in to continue to Gemini'
  });
  assert.equal(loginRes.ok, false);
  assert.equal(loginRes.status, 'LOGIN_REQUIRED');

  const captchaRes = detectGeminiPageState({
    url: GEMINI_WEB_URL,
    title: 'Gemini',
    text: 'Please verify you are human with reCAPTCHA',
    hasCaptcha: true,
    captchaReason: 'Phát hiện Google reCAPTCHA'
  });
  assert.equal(captchaRes.ok, false);
  assert.equal(captchaRes.status, 'CHALLENGE_DETECTED');

  const readyRes = detectGeminiPageState({
    url: GEMINI_WEB_URL,
    title: 'Google Gemini',
    text: 'Ask Gemini anything'
  });
  assert.equal(readyRes.ok, true);
  assert.equal(readyRes.status, 'READY');
});

test('GeminiWebBridge submits prompt, stabilizes reply, caches repeated calls & halts on login/challenge', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-gemini-bridge-'));
  try {
    let openCount = 0;
    let pollStep = 0;
    let nowMs = 1_000_000;
    let mockPage = {
      ok: true,
      backend: 'cdp-chromium',
      url: GEMINI_WEB_URL,
      title: 'Google Gemini',
      text: 'Ask Gemini',
      hasCaptcha: false
    };

    const bridge = new GeminiWebBridge({
      dataDir: tmpDir,
      nowFn: () => nowMs,
      sleepFn: async (ms) => { nowMs += ms; },
      browserAgent: {
        getStatus: () => ({ active: true, backend: 'cdp-chromium', url: mockPage.url }),
        open: async () => {
          openCount += 1;
          return mockPage;
        }
      },
      evaluateFn: async (expr) => {
        if (expr.includes('.length') && !expr.includes('bodyText')) return 0;
        if (expr.includes('promptText')) return { ok: true, via: 'button' };
        pollStep += 1;
        return {
          count: 1,
          text: pollStep === 1 ? 'Đang tạo...' : 'Kịch bản FFmpeg đã sẵn sàng!',
          title: 'Google Gemini',
          url: GEMINI_WEB_URL,
          bodyText: 'Ask Gemini'
        };
      }
    });

    const first = await bridge.askGeminiWebChat({ prompt: 'Gợi ý FFmpeg ghép video' });
    assert.equal(first.ok, true);
    assert.equal(first.cached, false);
    assert.equal(first.reply, 'Kịch bản FFmpeg đã sẵn sàng!');
    assert.equal(openCount, 1);

    // Second identical call hits cache without opening browser
    const second = await bridge.askGeminiWebChat({ prompt: 'Gợi ý FFmpeg ghép video' });
    assert.equal(second.ok, true);
    assert.equal(second.cached, true);
    assert.equal(openCount, 1);

    // Login gate halts immediately
    mockPage = {
      ok: true,
      backend: 'cdp-chromium',
      url: 'https://accounts.google.com/signin',
      title: 'Sign in',
      text: 'Sign in to Google',
      hasCaptcha: false
    };
    const needLogin = await bridge.askGeminiWebChat({ prompt: 'New question', skipCache: true });
    assert.equal(needLogin.ok, false);
    assert.equal(needLogin.status, 'LOGIN_REQUIRED');

    // CAPTCHA gate refuses bypass
    mockPage = {
      ok: true,
      backend: 'cdp-chromium',
      url: GEMINI_WEB_URL,
      title: 'Just a moment...',
      text: 'Cloudflare Turnstile check',
      hasCaptcha: true,
      captchaReason: 'Phát hiện Cloudflare Turnstile / Challenge'
    };
    const blocked = await bridge.askGeminiWebChat({ prompt: 'Another question', skipCache: true });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 'CHALLENGE_DETECTED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Server and Products UI wire Gemini Web Bridge endpoints and selector', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');

  assert.match(serverJs, /\/api\/studio\/gemini-web\/status/);
  assert.match(serverJs, /\/api\/studio\/gemini-web\/open-login/);
  assert.match(serverJs, /\/api\/studio\/gemini-web\/ask/);
  assert.match(prodHtml, /id="btn-studio-gemini-login"/);
  assert.match(prodJs, /__gemini_web__/);
  assert.match(prodJs, /\/api\/studio\/(?:gemini-web|web-ai)\/open-login/);
});
