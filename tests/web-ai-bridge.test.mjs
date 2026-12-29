import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WEB_AI_PROVIDERS,
  normalizeWebAiProvider,
  detectWebAiPageState,
  UnifiedWebAiBridge
} from '../src/web-ai-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('normalizeWebAiProvider & detectWebAiPageState handle Gemini Web and ChatGPT Web safely', () => {
  assert.equal(normalizeWebAiProvider('chatgpt'), 'chatgpt-web');
  assert.equal(normalizeWebAiProvider('openai'), 'chatgpt-web');
  assert.equal(normalizeWebAiProvider('gemini'), 'gemini-web');

  assert.equal(detectWebAiPageState('gemini-web', {
    url: 'https://accounts.google.com/signin',
    title: 'Sign in',
    text: 'Sign in to Google'
  }).status, 'LOGIN_REQUIRED');

  assert.equal(detectWebAiPageState('chatgpt-web', {
    url: 'https://auth.openai.com/login',
    title: 'Log in',
    text: 'Log in to ChatGPT'
  }).status, 'LOGIN_REQUIRED');

  assert.equal(detectWebAiPageState('chatgpt-web', {
    url: 'https://chatgpt.com',
    title: 'Just a moment...',
    text: 'Cloudflare Turnstile',
    hasCaptcha: true,
    captchaReason: 'Turnstile'
  }).status, 'CHALLENGE_DETECTED');

  assert.equal(detectWebAiPageState('chatgpt-web', {
    url: 'https://chatgpt.com',
    title: 'ChatGPT',
    text: 'Message ChatGPT'
  }).status, 'READY');
});

test('UnifiedWebAiBridge asks both Gemini & ChatGPT, caches per provider & refuses bypass on gates', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-web-ai-'));
  try {
    let nowMs = 5_000_000;
    const opens = [];
    const pages = {
      'gemini-web': { ok: true, backend: 'cdp-chromium', url: WEB_AI_PROVIDERS['gemini-web'].url, title: 'Gemini', text: 'Ask Gemini', hasCaptcha: false },
      'chatgpt-web': { ok: true, backend: 'cdp-chromium', url: WEB_AI_PROVIDERS['chatgpt-web'].url, title: 'ChatGPT', text: 'Message ChatGPT', hasCaptcha: false }
    };
    const polls = { 'gemini-web': 0, 'chatgpt-web': 0 };

    const bridge = new UnifiedWebAiBridge({
      dataDir: tmpDir,
      nowFn: () => nowMs,
      sleepFn: async (ms) => { nowMs += ms; },
      browserAgentFactory: (providerId) => ({
        getStatus: () => ({ active: true, url: pages[providerId].url }),
        open: async () => {
          opens.push(providerId);
          return pages[providerId];
        }
      }),
      evaluateFn: async (expr, providerId) => {
        if (expr.includes('.length') && !expr.includes('bodyText')) return 0;
        if (expr.includes('promptText')) return { ok: true, via: 'button' };
        polls[providerId] += 1;
        return {
          count: 1,
          text: `${providerId}: answer ready`,
          title: providerId,
          url: pages[providerId].url,
          bodyText: providerId === 'chatgpt-web' ? 'Message ChatGPT' : 'Ask Gemini'
        };
      }
    });

    const g1 = await bridge.ask({ provider: 'gemini-web', prompt: 'Design workflow' });
    assert.equal(g1.ok, true);
    assert.equal(g1.provider, 'gemini-web');
    assert.equal(g1.cached, false);

    const c1 = await bridge.ask({ provider: 'chatgpt-web', prompt: 'Design workflow' });
    assert.equal(c1.ok, true);
    assert.equal(c1.provider, 'chatgpt-web');
    assert.equal(c1.cached, false);
    assert.deepEqual(opens, ['gemini-web', 'chatgpt-web']);

    // Cache hit per provider
    const c2 = await bridge.ask({ provider: 'chatgpt-web', prompt: 'Design workflow' });
    assert.equal(c2.cached, true);
    assert.equal(opens.length, 2);

    // Block on login gate
    pages['chatgpt-web'] = { ok: true, backend: 'cdp-chromium', url: 'https://auth.openai.com', title: 'Log in', text: 'Log in', hasCaptcha: false };
    const blocked = await bridge.ask({ provider: 'chatgpt-web', prompt: 'Another prompt', skipCache: true });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 'LOGIN_REQUIRED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('server.mjs wires /api/studio/web-ai/* routes alongside backward-compatible gemini-web routes', () => {
  const workflowsRouteJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'studio-workflows-routes.mjs'), 'utf8');
  assert.match(workflowsRouteJs, /\/api\/studio\/web-ai\/status/);
  assert.match(workflowsRouteJs, /\/api\/studio\/web-ai\/open-login/);
  assert.match(workflowsRouteJs, /\/api\/studio\/web-ai\/ask/);
  assert.match(workflowsRouteJs, /\/api\/studio\/gemini-web\/ask/);
});
