import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { BrowserAgentManager, detectBrowserBackends, detectSecurityChallenge } from './browser-agent.mjs';

export const WEB_AI_PROVIDERS = {
  'gemini-web': {
    id: 'gemini-web',
    label: 'Google Gemini Web',
    url: 'https://gemini.google.com/app',
    profileName: 'gemini-web',
    loginHosts: ['accounts.google.com'],
    signedOutHintRe: /(?:sign in|đăng nhập)\b/i,
    composerReadyHintRe: /(?:ask gemini|nhập câu lệnh|hỏi gemini|enter a prompt)/i,
    composerSelectors: 'rich-textarea [contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea[aria-label*="Gemini"], textarea',
    sendSelectors: 'button[aria-label*="Send"], button[aria-label*="Gửi"], button.send-button',
    responseSelectors: 'model-response, [data-message-author-role="model"], .model-response-text'
  },
  'chatgpt-web': {
    id: 'chatgpt-web',
    label: 'ChatGPT Web',
    url: 'https://chatgpt.com',
    profileName: 'chatgpt-web',
    loginHosts: ['auth.openai.com', 'auth0.openai.com', 'login.openai.com'],
    signedOutHintRe: /(?:log in|sign up|đăng nhập|create your account)\b/i,
    composerReadyHintRe: /(?:message chatgpt|ask anything|hỏi bất cứ điều gì|prompt-textarea)/i,
    composerSelectors: '#prompt-textarea, div[contenteditable="true"][id="prompt-textarea"], textarea[data-id="root"], div[contenteditable="true"][role="textbox"], textarea',
    sendSelectors: 'button[data-testid="send-button"], button[aria-label*="Send prompt"], button[aria-label*="Send"], button[aria-label*="Gửi"]',
    responseSelectors: '[data-message-author-role="assistant"], article[data-testid^="conversation-turn"] .markdown'
  }
};

export function normalizeWebAiProvider(raw = 'gemini-web') {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'chatgpt' || clean === 'chatgpt-web' || clean === 'openai' || clean === 'gpt') return 'chatgpt-web';
  return 'gemini-web';
}

export function detectWebAiPageState(providerId, { url = '', title = '', text = '', hasCaptcha = false, captchaReason = '' } = {}) {
  const spec = WEB_AI_PROVIDERS[normalizeWebAiProvider(providerId)];
  const cleanUrl = String(url || '').toLowerCase();
  const combined = `${title || ''}\n${text || ''}`;

  const challenge = detectSecurityChallenge(combined, cleanUrl);
  if (hasCaptcha || challenge.blocked) {
    return {
      ok: false,
      provider: spec.id,
      status: 'CHALLENGE_DETECTED',
      reason: captchaReason || challenge.reason || 'CAPTCHA / Security Check detected',
      message: `Phát hiện CAPTCHA hoặc màn hình xác minh bảo mật trên ${spec.label}. Vui lòng tự hoàn thành xác minh trong cửa sổ trình duyệt (TunLink không tự vượt CAPTCHA/Turnstile).`
    };
  }

  const isLoginHost = spec.loginHosts.some((h) => cleanUrl.includes(h));
  const looksSignedOut = spec.signedOutHintRe.test(combined) && !spec.composerReadyHintRe.test(combined);
  if (isLoginHost || looksSignedOut) {
    return {
      ok: false,
      provider: spec.id,
      status: 'LOGIN_REQUIRED',
      reason: `${spec.label} sign-in required in persistent Chromium profile`,
      message: `Trình duyệt chưa đăng nhập ${spec.label}. Hãy mở cửa sổ đăng nhập profile "${spec.profileName}" và đăng nhập 1 lần để Local AI sử dụng cầu nối.`
    };
  }

  return { ok: true, provider: spec.id, status: 'READY', reason: '', message: `${spec.label} sẵn sàng.` };
}

export class UnifiedWebAiBridge {
  constructor({
    dataDir = DATA_DIR,
    browserAgentFactory = null,
    evaluateFn = null,
    sleepFn = null,
    nowFn = null,
    cacheTtlMs = 30 * 60 * 1000,
    maxCacheEntries = 150
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this._browserAgentFactory = typeof browserAgentFactory === 'function'
      ? browserAgentFactory
      : () => new BrowserAgentManager({ dataDir: this.dataDir });
    this.agents = new Map();
    this._customEvaluateFn = typeof evaluateFn === 'function' ? evaluateFn : null;
    this._sleepFn = typeof sleepFn === 'function' ? sleepFn : (ms) => new Promise((r) => setTimeout(r, ms));
    this._nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.cacheTtlMs = Math.max(10_000, Number(cacheTtlMs) || 30 * 60 * 1000);
    this.maxCacheEntries = Math.max(10, Number(maxCacheEntries) || 150);
    this.cache = new Map();
    this.statusByProvider = {
      'gemini-web': { status: 'IDLE', lastCheckedAt: null },
      'chatgpt-web': { status: 'IDLE', lastCheckedAt: null }
    };
  }

  _getAgent(providerId) {
    const id = normalizeWebAiProvider(providerId);
    if (!this.agents.has(id)) {
      this.agents.set(id, this._browserAgentFactory(id));
    }
    return this.agents.get(id);
  }

  _cacheKey(providerId, prompt) {
    return `${providerId}:${crypto.createHash('sha256').update(String(prompt || '').trim()).digest('hex').slice(0, 24)}`;
  }

  _getCached(providerId, prompt) {
    const key = this._cacheKey(providerId, prompt);
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (this._nowFn() - hit.at > this.cacheTtlMs) {
      this.cache.delete(key);
      return null;
    }
    return hit;
  }

  _setCached(providerId, prompt, reply, url) {
    const key = this._cacheKey(providerId, prompt);
    this.cache.set(key, { reply, url, at: this._nowFn() });
    if (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
  }

  getStatus(providerFilter = '') {
    const backends = detectBrowserBackends();
    const list = providerFilter ? [normalizeWebAiProvider(providerFilter)] : Object.keys(WEB_AI_PROVIDERS);
    const providers = {};
    for (const id of list) {
      const spec = WEB_AI_PROVIDERS[id];
      const profileDir = path.join(this.dataDir, 'browser-profiles', spec.profileName);
      const agent = this.agents.get(id);
      const agSt = agent && typeof agent.getStatus === 'function' ? agent.getStatus() : { active: false, url: '' };
      providers[id] = {
        id,
        label: spec.label,
        url: spec.url,
        profileName: spec.profileName,
        profileInitialized: fs.existsSync(profileDir),
        active: Boolean(agSt.active),
        currentUrl: agSt.url || '',
        status: this.statusByProvider[id]?.status || 'IDLE',
        lastCheckedAt: this.statusByProvider[id]?.lastCheckedAt || null
      };
    }
    return {
      ok: true,
      preferredBackend: backends.preferredBackend,
      cdpAvailable: Boolean(backends.cdpChromium?.available),
      cacheSize: this.cache.size,
      providers
    };
  }

  async _eval(providerId, expression) {
    if (this._customEvaluateFn) {
      return await this._customEvaluateFn(expression, providerId);
    }
    const agent = this._getAgent(providerId);
    if (typeof agent._cdpCall === 'function') {
      const res = await agent._cdpCall('Runtime.evaluate', { expression, returnByValue: true });
      return res?.result?.value;
    }
    throw new Error(`Phiên CDP Chromium chưa sẵn sàng cho ${WEB_AI_PROVIDERS[providerId].label}.`);
  }

  async openLoginWindow(providerId = 'gemini-web') {
    const id = normalizeWebAiProvider(providerId);
    const spec = WEB_AI_PROVIDERS[id];
    const agent = this._getAgent(id);
    const page = await agent.open({
      url: spec.url,
      headless: false,
      profileName: spec.profileName,
      desktopLaunch: true
    });
    const state = detectWebAiPageState(id, page);
    this.statusByProvider[id] = { status: state.status, lastCheckedAt: new Date(this._nowFn()).toISOString() };
    return {
      ok: state.ok,
      provider: id,
      label: spec.label,
      status: state.status,
      url: page?.url || spec.url,
      message: state.message
    };
  }

  async ask({ provider = 'gemini-web', prompt = '', timeoutMs = 45000, skipCache = false } = {}) {
    const id = normalizeWebAiProvider(provider);
    const spec = WEB_AI_PROVIDERS[id];
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return { ok: false, provider: id, status: 'INVALID_PROMPT', error: `Thiếu prompt gửi tới ${spec.label}.` };
    }

    if (!skipCache) {
      const cached = this._getCached(id, cleanPrompt);
      if (cached) {
        return {
          ok: true,
          provider: id,
          label: spec.label,
          status: 'OK',
          cached: true,
          engine: id,
          url: cached.url,
          reply: cached.reply
        };
      }
    }

    const agent = this._getAgent(id);
    const page = await agent.open({
      url: spec.url,
      headless: false,
      profileName: spec.profileName,
      desktopLaunch: true
    });

    const gate = detectWebAiPageState(id, page);
    this.statusByProvider[id] = { status: gate.status, lastCheckedAt: new Date(this._nowFn()).toISOString() };
    if (!gate.ok) {
      return {
        ok: false,
        provider: id,
        label: spec.label,
        status: gate.status,
        reason: gate.reason,
        url: page?.url || spec.url,
        error: gate.message
      };
    }

    if (!this._customEvaluateFn && page?.backend !== 'cdp-chromium') {
      return {
        ok: false,
        provider: id,
        label: spec.label,
        status: 'CDP_REQUIRED',
        url: page?.url || spec.url,
        error: `Cần Chromium/Chrome hỗ trợ CDP để tương tác tự động với tab ${spec.label}.`
      };
    }

    const prevCount = Number(await this._eval(id, `document.querySelectorAll(${JSON.stringify(spec.responseSelectors)}).length`)) || 0;

    const submitExpr = `(() => {
      const promptText = ${JSON.stringify(cleanPrompt)};
      const editor = document.querySelector(${JSON.stringify(spec.composerSelectors)});
      if (!editor) return { ok: false, reason: 'NO_COMPOSER' };
      editor.focus();
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        editor.value = promptText;
      } else {
        editor.textContent = promptText;
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText }));
      const sendBtn = document.querySelector(${JSON.stringify(spec.sendSelectors)});
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
        return { ok: true, via: 'button' };
      }
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      return { ok: true, via: 'enter' };
    })()`;

    const submitOut = await this._eval(id, submitExpr);
    if (!submitOut || !submitOut.ok) {
      return {
        ok: false,
        provider: id,
        label: spec.label,
        status: 'COMPOSER_NOT_FOUND',
        url: page?.url || spec.url,
        error: `Không tìm thấy ô nhập liệu trên ${spec.label}. Hãy kiểm tra lại phiên đăng nhập trên trình duyệt.`
      };
    }

    const deadline = this._nowFn() + Math.max(5000, Number(timeoutMs) || 45000);
    let lastText = '';
    let stableTicks = 0;

    while (this._nowFn() < deadline) {
      await this._sleepFn(750);
      const pollVal = await this._eval(id, `(() => {
        const title = document.title || '';
        const url = location.href || '';
        const bodyText = (document.body?.innerText || '').slice(0, 1500);
        const nodes = Array.from(document.querySelectorAll(${JSON.stringify(spec.responseSelectors)}));
        const latest = nodes.length > ${prevCount} ? nodes[nodes.length - 1] : null;
        const text = latest ? (latest.innerText || latest.textContent || '').trim() : '';
        return { count: nodes.length, text, title, url, bodyText };
      })()`);

      const midGate = detectWebAiPageState(id, {
        url: pollVal?.url || '',
        title: pollVal?.title || '',
        text: pollVal?.bodyText || ''
      });
      if (!midGate.ok) {
        this.statusByProvider[id] = { status: midGate.status, lastCheckedAt: new Date(this._nowFn()).toISOString() };
        return {
          ok: false,
          provider: id,
          label: spec.label,
          status: midGate.status,
          reason: midGate.reason,
          url: pollVal?.url || spec.url,
          error: midGate.message
        };
      }

      const currentText = String(pollVal?.text || '').trim();
      const hasNewResponse = Number(pollVal?.count || 0) > prevCount;
      if (hasNewResponse && currentText) {
        if (currentText === lastText) {
          stableTicks += 1;
          if (stableTicks >= 2) {
            this._setCached(id, cleanPrompt, currentText, pollVal?.url || spec.url);
            this.statusByProvider[id] = { status: 'READY', lastCheckedAt: new Date(this._nowFn()).toISOString() };
            return {
              ok: true,
              provider: id,
              label: spec.label,
              status: 'OK',
              cached: false,
              engine: id,
              url: pollVal?.url || spec.url,
              reply: currentText
            };
          }
        } else {
          lastText = currentText;
          stableTicks = 0;
        }
      }
    }

    if (lastText) {
      this._setCached(id, cleanPrompt, lastText, spec.url);
      return { ok: true, provider: id, label: spec.label, status: 'OK_PARTIAL', cached: false, engine: id, url: spec.url, reply: lastText };
    }

    return { ok: false, provider: id, label: spec.label, status: 'TIMEOUT', url: spec.url, error: `Hết thời gian chờ phản hồi từ ${spec.label}.` };
  }
}
