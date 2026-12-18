import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './config.mjs';
import { BrowserAgentManager, detectBrowserBackends, detectSecurityChallenge } from './browser-agent.mjs';

export const GEMINI_WEB_URL = 'https://gemini.google.com/app';
export const GEMINI_PROFILE_NAME = 'gemini-web';

export function detectGeminiPageState({ url = '', title = '', text = '', hasCaptcha = false, captchaReason = '' } = {}) {
  const cleanUrl = String(url || '').toLowerCase();
  const combined = `${title || ''}\n${text || ''}`;
  const challenge = detectSecurityChallenge(combined, cleanUrl);
  if (hasCaptcha || challenge.blocked) {
    return {
      ok: false,
      status: 'CHALLENGE_DETECTED',
      reason: captchaReason || challenge.reason || 'CAPTCHA / Security Check detected',
      message: 'Phát hiện CAPTCHA hoặc màn hình xác minh bảo mật trên trình duyệt. Vui lòng tự hoàn thành xác minh trong cửa sổ trình duyệt (TunLink không tự vượt CAPTCHA).'
    };
  }

  const isGoogleLoginUrl = /accounts\.google\.com/i.test(cleanUrl);
  const looksSignedOut = /(?:sign in|đăng nhập)\b/i.test(combined)
    && !/(?:ask gemini|nhập câu lệnh|hỏi gemini|enter a prompt)/i.test(combined);
  if (isGoogleLoginUrl || looksSignedOut) {
    return {
      ok: false,
      status: 'LOGIN_REQUIRED',
      reason: 'Google account sign-in required in persistent Chromium profile',
      message: 'Trình duyệt chưa đăng nhập Gemini. Hãy bấm "Mở cửa sổ đăng nhập Gemini Web" và đăng nhập 1 lần để Local AI sử dụng cầu nối.'
    };
  }

  return { ok: true, status: 'READY', reason: '', message: 'Gemini Web sẵn sàng.' };
}

export class GeminiWebBridge {
  constructor({
    dataDir = DATA_DIR,
    browserAgent = null,
    evaluateFn = null,
    sleepFn = null,
    nowFn = null,
    cacheTtlMs = 30 * 60 * 1000,
    maxCacheEntries = 100
  } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.browserAgent = browserAgent || new BrowserAgentManager({ dataDir: this.dataDir });
    this._customEvaluateFn = typeof evaluateFn === 'function' ? evaluateFn : null;
    this._sleepFn = typeof sleepFn === 'function' ? sleepFn : (ms) => new Promise((r) => setTimeout(r, ms));
    this._nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.cacheTtlMs = Math.max(10_000, Number(cacheTtlMs) || 30 * 60 * 1000);
    this.maxCacheEntries = Math.max(10, Number(maxCacheEntries) || 100);
    this.cache = new Map();
    this.lastStatus = 'IDLE';
    this.lastCheckedAt = null;
  }

  _hashPrompt(prompt = '') {
    return crypto.createHash('sha256').update(String(prompt || '').trim()).digest('hex').slice(0, 24);
  }

  _getCached(prompt) {
    const key = this._hashPrompt(prompt);
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (this._nowFn() - hit.at > this.cacheTtlMs) {
      this.cache.delete(key);
      return null;
    }
    return hit;
  }

  _setCached(prompt, reply, url = GEMINI_WEB_URL) {
    const key = this._hashPrompt(prompt);
    this.cache.set(key, { reply, url, at: this._nowFn() });
    if (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
  }

  getStatus() {
    const backends = detectBrowserBackends();
    const profileDir = path.join(this.dataDir, 'browser-profiles', GEMINI_PROFILE_NAME);
    const profileInitialized = fs.existsSync(profileDir);
    const agentStatus = typeof this.browserAgent.getStatus === 'function'
      ? this.browserAgent.getStatus()
      : { active: false, backend: backends.preferredBackend, url: '' };
    return {
      ok: true,
      url: GEMINI_WEB_URL,
      profileName: GEMINI_PROFILE_NAME,
      profileInitialized,
      preferredBackend: backends.preferredBackend,
      cdpAvailable: Boolean(backends.cdpChromium?.available),
      active: Boolean(agentStatus.active),
      currentUrl: agentStatus.url || '',
      status: this.lastStatus,
      cacheSize: this.cache.size,
      lastCheckedAt: this.lastCheckedAt
    };
  }

  async _eval(expression) {
    if (this._customEvaluateFn) {
      return await this._customEvaluateFn(expression);
    }
    if (typeof this.browserAgent._cdpCall === 'function') {
      const res = await this.browserAgent._cdpCall('Runtime.evaluate', {
        expression,
        returnByValue: true
      });
      return res?.result?.value;
    }
    throw new Error('Phiên CDP Chromium chưa sẵn sàng cho Gemini Web Bridge.');
  }

  async openLoginWindow() {
    const page = await this.browserAgent.open({
      url: GEMINI_WEB_URL,
      headless: false,
      profileName: GEMINI_PROFILE_NAME,
      desktopLaunch: true
    });
    const state = detectGeminiPageState(page);
    this.lastStatus = state.status;
    this.lastCheckedAt = new Date(this._nowFn()).toISOString();
    return {
      ok: state.ok,
      status: state.status,
      url: page?.url || GEMINI_WEB_URL,
      message: state.ok
        ? 'Gemini Web đã đăng nhập và sẵn sàng.'
        : state.message
    };
  }

  async askGeminiWebChat({ prompt = '', timeoutMs = 45000, skipCache = false } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return { ok: false, status: 'INVALID_PROMPT', error: 'Thiếu prompt gửi tới Gemini Web Chat.' };
    }

    if (!skipCache) {
      const cached = this._getCached(cleanPrompt);
      if (cached) {
        return {
          ok: true,
          status: 'OK',
          cached: true,
          engine: 'gemini-web',
          url: cached.url,
          reply: cached.reply
        };
      }
    }

    const page = await this.browserAgent.open({
      url: GEMINI_WEB_URL,
      headless: false,
      profileName: GEMINI_PROFILE_NAME,
      desktopLaunch: true
    });

    const gate = detectGeminiPageState(page);
    this.lastStatus = gate.status;
    this.lastCheckedAt = new Date(this._nowFn()).toISOString();
    if (!gate.ok) {
      return {
        ok: false,
        status: gate.status,
        reason: gate.reason,
        url: page?.url || GEMINI_WEB_URL,
        error: gate.message
      };
    }

    if (!this._customEvaluateFn && page?.backend !== 'cdp-chromium') {
      return {
        ok: false,
        status: 'CDP_REQUIRED',
        url: page?.url || GEMINI_WEB_URL,
        error: 'Cần Chromium/Chrome hỗ trợ CDP (cài Playwright + Chromium hoặc Chrome) để tự động gửi câu hỏi trên tab Gemini Web.'
      };
    }

    const prevCountRes = await this._eval(`document.querySelectorAll('model-response, [data-message-author-role="model"], .model-response-text').length`);
    const prevCount = Number(prevCountRes) || 0;

    const submitExpr = `(() => {
      const promptText = ${JSON.stringify(cleanPrompt)};
      const editor = document.querySelector('rich-textarea [contenteditable="true"], div[contenteditable="true"][role="textbox"], textarea[aria-label*="Gemini"], textarea');
      if (!editor) return { ok: false, reason: 'NO_COMPOSER' };
      editor.focus();
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        editor.value = promptText;
      } else {
        editor.textContent = promptText;
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: promptText }));
      const sendBtn = document.querySelector('button[aria-label*="Send"], button[aria-label*="Gửi"], button.send-button');
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
        return { ok: true, via: 'button' };
      }
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      return { ok: true, via: 'enter' };
    })()`;

    const submitOut = await this._eval(submitExpr);
    if (!submitOut || !submitOut.ok) {
      return {
        ok: false,
        status: 'COMPOSER_NOT_FOUND',
        url: page?.url || GEMINI_WEB_URL,
        error: 'Không tìm thấy ô nhập liệu trên Gemini Web. Hãy kiểm tra lại trạng thái đăng nhập trên tab trình duyệt.'
      };
    }

    const deadline = this._nowFn() + Math.max(5000, Number(timeoutMs) || 45000);
    let lastText = '';
    let stableTicks = 0;

    while (this._nowFn() < deadline) {
      await this._sleepFn(750);
      const pollVal = await this._eval(`(() => {
        const title = document.title || '';
        const url = location.href || '';
        const bodyText = (document.body?.innerText || '').slice(0, 1500);
        const nodes = Array.from(document.querySelectorAll('model-response, [data-message-author-role="model"], .model-response-text'));
        const latest = nodes.length > ${prevCount} ? nodes[nodes.length - 1] : (nodes[nodes.length - 1] || null);
        const text = latest ? (latest.innerText || latest.textContent || '').trim() : '';
        return { count: nodes.length, text, title, url, bodyText };
      })()`);

      const midGate = detectGeminiPageState({
        url: pollVal?.url || '',
        title: pollVal?.title || '',
        text: pollVal?.bodyText || ''
      });
      if (!midGate.ok) {
        this.lastStatus = midGate.status;
        return {
          ok: false,
          status: midGate.status,
          reason: midGate.reason,
          url: pollVal?.url || GEMINI_WEB_URL,
          error: midGate.message
        };
      }

      const currentText = String(pollVal?.text || '').trim();
      const hasNewResponse = Number(pollVal?.count || 0) > prevCount;
      if (hasNewResponse && currentText) {
        if (currentText === lastText) {
          stableTicks += 1;
          if (stableTicks >= 2) {
            this._setCached(cleanPrompt, currentText, pollVal?.url || GEMINI_WEB_URL);
            this.lastStatus = 'READY';
            return {
              ok: true,
              status: 'OK',
              cached: false,
              engine: 'gemini-web',
              url: pollVal?.url || GEMINI_WEB_URL,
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
      this._setCached(cleanPrompt, lastText, GEMINI_WEB_URL);
      return {
        ok: true,
        status: 'OK_PARTIAL',
        cached: false,
        engine: 'gemini-web',
        url: GEMINI_WEB_URL,
        reply: lastText
      };
    }

    return {
      ok: false,
      status: 'TIMEOUT',
      url: GEMINI_WEB_URL,
      error: 'Hết thời gian chờ phản hồi từ Gemini Web Chat.'
    };
  }
}
