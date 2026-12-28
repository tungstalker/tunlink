import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { detectSecurityChallenge } from './browser-agent.mjs';
import { ObscuraAdapter, detectObscuraBinary } from './browser-engines/obscura-adapter.mjs';
import { PlaywrightAdapter, detectPlaywrightBackend } from './browser-engines/playwright-adapter.mjs';
import { pickBrowserNodeForCapability } from './capability-routing.mjs';

export const DEFAULT_BROWSER_PROFILE_DIR = path.join(os.homedir(), '.tunlink', 'browser-profile');

const SENSITIVE_KEY_RE = /^(cookie|set-cookie|authorization|proxy-authorization|x-api-key|api[-_]?key|password|passwd|pwd|secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|session[-_]?id|sid|csrf|xsrf|auth)$/i;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const COOKIE_PAIR_RE = /\b(session|sessionid|sid|auth_token|access_token|refresh_token|csrf_token|xsrf_token|jwt)=([^;\s,&]+)/gi;

function parseIpv4ToInt(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    val = (val << 8) | n;
  }
  return val >>> 0;
}

function normalizeMappedIpv4(ip) {
  const raw = String(ip || '').trim().toLowerCase();
  const mapped = raw.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  const mappedHex = raw.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return raw;
}

function ipv4InCidr(ipInt, baseStr, prefixLen) {
  const baseInt = parseIpv4ToInt(baseStr);
  if (ipInt === null || baseInt === null) return false;
  const mask = prefixLen === 0 ? 0 : ((0xffffffff << (32 - prefixLen)) >>> 0);
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Returns true strictly for Tailscale CGNAT addresses: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255).
 */
export function isTailscaleIp(ip) {
  const normalized = normalizeMappedIpv4(ip);
  const v4 = parseIpv4ToInt(normalized);
  if (v4 === null) return false;
  return ipv4InCidr(v4, '100.64.0.0', 10);
}

export function isLoopbackIp(ip) {
  const raw = String(ip || '').trim().toLowerCase();
  if (raw === '::1' || raw === '0:0:0:0:0:0:0:1') return true;
  const normalized = normalizeMappedIpv4(raw);
  const v4 = parseIpv4ToInt(normalized);
  if (v4 === null) return false;
  return ipv4InCidr(v4, '127.0.0.0', 8);
}

/**
 * Returns true for any private, loopback, link-local, metadata, CGNAT/Tailscale, or unspecified IP.
 */
export function isPrivateOrRestrictedIp(ip) {
  const raw = String(ip || '').trim().toLowerCase();
  if (!raw) return true;
  const normalized = normalizeMappedIpv4(raw);

  const v4 = parseIpv4ToInt(normalized);
  if (v4 !== null) {
    return (
      ipv4InCidr(v4, '0.0.0.0', 8) ||
      ipv4InCidr(v4, '10.0.0.0', 8) ||
      ipv4InCidr(v4, '100.64.0.0', 10) ||
      ipv4InCidr(v4, '127.0.0.0', 8) ||
      ipv4InCidr(v4, '169.254.0.0', 16) ||
      ipv4InCidr(v4, '172.16.0.0', 12) ||
      ipv4InCidr(v4, '192.0.0.0', 24) ||
      ipv4InCidr(v4, '192.168.0.0', 16) ||
      ipv4InCidr(v4, '198.18.0.0', 15) ||
      ipv4InCidr(v4, '224.0.0.0', 4) ||
      ipv4InCidr(v4, '240.0.0.0', 4)
    );
  }

  // IPv6 checks
  if (net.isIPv6(raw)) {
    if (raw === '::' || raw === '::1' || raw === '0:0:0:0:0:0:0:1' || raw === '0:0:0:0:0:0:0:0') return true;
    const firstHextet = parseInt((raw.split(':')[0] || '0'), 16);
    if (!Number.isFinite(firstHextet)) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (raw.startsWith('::ffff:')) return true; // conservatively block unknown IPv4-mapped IPv6
    return false;
  }

  return true;
}

/**
 * Browser MCP HTTP / CDP bind host validator.
 * Allows ONLY loopback (127.0.0.1, ::1, localhost) or Tailscale CGNAT (100.64.0.0/10).
 * Strictly rejects 0.0.0.0, ::, empty, LAN, and public IPs.
 */
export function isAllowedBindHost(host) {
  const clean = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (clean === '0.0.0.0' || clean === '::' || clean === '*') return false;
  if (clean === '127.0.0.1' || clean === '::1' || clean === 'localhost') return true;
  if (isTailscaleIp(clean)) return true;
  return false;
}

function isBlockedHostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.home.arpa') ||
    h === 'metadata.google.internal' ||
    h === 'metadata' ||
    h === 'instance-data'
  ) {
    return true;
  }
  return false;
}

/**
 * Validates an external internet URL to prevent SSRF into loopback, RFC1918 LAN,
 * cloud metadata, or Tailscale mesh space.
 */
export async function validateExternalUrl(rawUrl, { resolveDnsFn = null } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, code: 'INVALID_URL', error: `Invalid URL: ${String(rawUrl || '')}` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'SSRF_BLOCKED', error: `Blocked URL scheme "${parsed.protocol}". Only http/https allowed.` };
  }

  const hostRaw = String(parsed.hostname || '').replace(/^\[|\]$/g, '');
  if (!hostRaw || isBlockedHostname(hostRaw)) {
    return { ok: false, code: 'SSRF_BLOCKED', error: `Blocked private/internal hostname: ${hostRaw}` };
  }

  if (net.isIP(hostRaw)) {
    if (isPrivateOrRestrictedIp(hostRaw)) {
      return { ok: false, code: 'SSRF_BLOCKED', error: `Blocked private/restricted IP: ${hostRaw}` };
    }
    return { ok: true, url: parsed.toString(), hostname: hostRaw, resolvedIps: [hostRaw] };
  }

  const resolver = typeof resolveDnsFn === 'function'
    ? resolveDnsFn
    : async (hostname) => {
      const records = await dns.lookup(hostname, { all: true, verbatim: true });
      return records.map((r) => r.address);
    };

  let ips = [];
  try {
    const res = await resolver(hostRaw);
    ips = (Array.isArray(res) ? res : [res])
      .map((item) => (typeof item === 'string' ? item : item?.address))
      .filter(Boolean);
  } catch (err) {
    return { ok: false, code: 'DNS_LOOKUP_FAILED', error: `DNS lookup failed for ${hostRaw}: ${err?.message || String(err)}` };
  }

  if (ips.length === 0) {
    return { ok: false, code: 'DNS_LOOKUP_FAILED', error: `DNS returned no addresses for ${hostRaw}` };
  }

  for (const ip of ips) {
    if (isPrivateOrRestrictedIp(ip)) {
      return { ok: false, code: 'SSRF_BLOCKED', error: `Blocked hostname ${hostRaw} resolving to private/restricted IP ${ip}` };
    }
  }

  return { ok: true, url: parsed.toString(), hostname: hostRaw, resolvedIps: ips };
}

function matchesAllowlistEntry(parsed, rawEntry) {
  const entry = String(rawEntry || '').trim();
  if (!entry) return false;
  const targetOrigin = parsed.origin.toLowerCase();
  const targetHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const targetPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');

  // Wildcard port pattern e.g. http://100.64.0.10:* or http://localhost:*
  const wildcardPortMatch = entry.match(/^(https?):\/\/([^/:]+|\[\S+\]):\*$/i);
  if (wildcardPortMatch) {
    const [, proto, host] = wildcardPortMatch;
    return parsed.protocol === `${proto.toLowerCase()}:` && targetHost === host.toLowerCase().replace(/^\[|\]$/g, '');
  }

  // Exact origin or URL prefix entry
  if (/^https?:\/\//i.test(entry)) {
    try {
      const eUrl = new URL(entry);
      if (eUrl.pathname && eUrl.pathname !== '/') {
        return parsed.toString().toLowerCase().startsWith(eUrl.toString().toLowerCase().replace(/\/+$/, ''));
      }
      const ePort = eUrl.port || (eUrl.protocol === 'https:' ? '443' : '80');
      return eUrl.protocol === parsed.protocol &&
        eUrl.hostname.toLowerCase().replace(/^\[|\]$/g, '') === targetHost &&
        ePort === targetPort;
    } catch {
      return targetOrigin === entry.toLowerCase().replace(/\/+$/, '');
    }
  }

  // Host:port or bare host entry
  if (entry.includes(':')) {
    return `${targetHost}:${targetPort}` === entry.toLowerCase();
  }
  return targetHost === entry.toLowerCase();
}

/**
 * Validates target URL for `browser_test_app` against an explicit allowlist.
 * Only explicitly allowlisted URLs (e.g. local dev localhost / 127.0.0.1 / Tailscale 100.x.y.z / staging) pass.
 */
export function validateTestAppUrl(rawUrl, { allowlist = [] } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    return { ok: false, code: 'INVALID_URL', error: `Invalid target URL: ${String(rawUrl || '')}` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'SSRF_BLOCKED', error: `Blocked URL scheme "${parsed.protocol}" in browser_test_app.` };
  }

  const normalizedList = (Array.isArray(allowlist) ? allowlist : [])
    .map((x) => String(x || '').trim())
    .filter(Boolean);

  if (normalizedList.length === 0) {
    return {
      ok: false,
      code: 'TEST_APP_NOT_ALLOWLISTED',
      error: `Target "${parsed.origin}" rejected: browserRouter.testAppAllowlist is empty.`
    };
  }

  const matched = normalizedList.some((entry) => matchesAllowlistEntry(parsed, entry));
  if (!matched) {
    return {
      ok: false,
      code: 'TEST_APP_NOT_ALLOWLISTED',
      error: `Target "${parsed.origin}" is not in browserRouter.testAppAllowlist.`
    };
  }

  return { ok: true, url: parsed.toString(), origin: parsed.origin };
}

/**
 * Recursively redacts cookies, auth headers, tokens, and password values from browser logs & outputs.
 */
export function redactBrowserSensitiveData(payload, seen = new WeakSet()) {
  if (payload === null || payload === undefined) return payload;
  if (typeof payload === 'string') {
    return payload
      .replace(BEARER_RE, '$1 [REDACTED]')
      .replace(COOKIE_PAIR_RE, '$1=[REDACTED]');
  }
  if (typeof payload !== 'object') return payload;
  if (Buffer.isBuffer(payload)) return payload;
  if (seen.has(payload)) return '[Circular]';
  seen.add(payload);

  if (Array.isArray(payload)) {
    return payload.map((item) => redactBrowserSensitiveData(item, seen));
  }

  const out = {};
  for (const [key, val] of Object.entries(payload)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = '[REDACTED]';
      continue;
    }
    if (key === 'screenshotBase64') {
      out[key] = val;
      continue;
    }
    if (
      key === 'value' &&
      (payload.type === 'fill' || payload.type === 'type') &&
      /(pass|pwd|secret|token|key|otp|auth|cookie|cred)/i.test(String(payload.selector || payload.name || payload.label || ''))
    ) {
      out[key] = '[REDACTED]';
      continue;
    }
    out[key] = redactBrowserSensitiveData(val, seen);
  }
  return out;
}

const LOGIN_WALL_RE = /\b(sign\s*in\s+to\s+continue|log\s*in\s+to\s+continue|please\s+log\s*in|please\s+sign\s*in|authentication\s+required|unauthorized|enter\s+your\s+password|single\s+sign-?on|continue\s+with\s+google|continue\s+with\s+sso|oauth\s+login|two-factor\s+authentication|2fa\s+code)\b/i;
const CAPTCHA_WALL_RE = /\b(cloudflare|cf-browser-verification|turnstile|hcaptcha|recaptcha|verify\s+you\s+are\s+human|attention\s+required|just\s+a\s+moment\.\.\.|checking\s+your\s+browser|access\s+denied|bot\s+detection|perimeterx|datadome|akamai\s+bot)\b/i;
const SPA_SHELL_RE = /(<div[^>]+id=["'](root|app|__next|__nuxt)["'][^>]*>\s*<\/div>|__NEXT_DATA__|__NUXT__|enable\s+javascript\s+to\s+run|you\s+need\s+to\s+enable\s+javascript|javascript\s+is\s+required|noscript)/i;
const IFRAME_FIDELITY_RE = /\b(webgl\s+(is\s+)?(not\s+supported|required|disabled|context)|canvas\s+not\s+supported|blocked\s+by\s+x-frame-options|cross-?origin\s+frame|iframe\s+error|unsupported\s+browser|please\s+upgrade\s+your\s+browser)\b/i;

/**
 * Inspects an Obscura read result and returns an escalation reason string, or null if healthy.
 */
export function detectEscalationReason(obscuraResult = {}) {
  if (!obscuraResult || typeof obscuraResult !== 'object') return 'obscura_error';
  if (obscuraResult.ok === false) {
    const errText = `${obscuraResult.code || ''} ${obscuraResult.error || ''}`;
    if (CAPTCHA_WALL_RE.test(errText) || obscuraResult.statusCode === 403 || obscuraResult.statusCode === 429) {
      return 'captcha_or_bot_wall';
    }
    if (obscuraResult.statusCode === 401) {
      return 'login_wall';
    }
    return 'obscura_error';
  }

  const status = Number(obscuraResult.statusCode || 0);
  if (status === 401) return 'login_wall';
  if (status === 403 || status === 429) return 'captcha_or_bot_wall';

  const title = String(obscuraResult.title || '');
  const text = String(obscuraResult.text || obscuraResult.markdown || '');
  const rawHtml = String(obscuraResult.rawHtml || '');
  const combined = `${title}\n${text}\n${rawHtml}`;
  const trimmedText = text.trim();

  if (typeof detectSecurityChallenge === 'function') {
    const chal = detectSecurityChallenge(combined, String(obscuraResult.url || ''));
    if (chal?.detected) return 'captcha_or_bot_wall';
  }
  if (CAPTCHA_WALL_RE.test(combined) && trimmedText.length < 1500) {
    return 'captcha_or_bot_wall';
  }
  if (LOGIN_WALL_RE.test(combined) && trimmedText.length < 1500) {
    return 'login_wall';
  }
  if (IFRAME_FIDELITY_RE.test(combined)) {
    return 'iframe_or_fidelity_error';
  }
  if (trimmedText.length < 80 && (SPA_SHELL_RE.test(combined) || rawHtml.length > 200 || trimmedText.length === 0)) {
    return 'blank_spa';
  }
  return null;
}

export function detectLocalBrowserCapabilities({ obscuraBin = '', toolsDir = '' } = {}) {
  const obscura = detectObscuraBinary({ obscuraBin, toolsDir });
  const playwright = detectPlaywrightBackend({ toolsDir });
  const capabilities = [];
  if (obscura.available) capabilities.push('browser:obscura');
  if (playwright.available) capabilities.push('browser:playwright');
  return { capabilities, obscura, playwright };
}

function normalizeEngine(raw) {
  const clean = String(raw || 'auto').trim().toLowerCase();
  if (clean === 'obscura' || clean === 'playwright' || clean === 'auto') return clean;
  return 'auto';
}

export class BrowserRouter {
  constructor({
    config = {},
    obscuraAdapter = null,
    playwrightAdapter = null,
    resolveDnsFn = null,
    remoteExecutorFn = null,
    getSwarmNodesFn = null,
    localNodeId = '',
    logger = null
  } = {}) {
    this.config = config || {};
    this.localNodeId = String(localNodeId || config?.nodeId || 'self');
    this.resolveDnsFn = resolveDnsFn;
    this.remoteExecutorFn = typeof remoteExecutorFn === 'function' ? remoteExecutorFn : null;
    this.getSwarmNodesFn = typeof getSwarmNodesFn === 'function' ? getSwarmNodesFn : null;
    this.logger = logger || ((entry) => {
      try { console.log('[BrowserRouter]', JSON.stringify(redactBrowserSensitiveData(entry))); } catch {}
    });

    this.obscuraAdapter = obscuraAdapter || new ObscuraAdapter({
      binPath: this.config.obscuraBin || '',
      toolsDir: this.config.toolsDir || '',
      stealth: true
    });

    this.playwrightAdapter = playwrightAdapter || new PlaywrightAdapter({
      profileDir: this.config.profileDir || DEFAULT_BROWSER_PROFILE_DIR,
      toolsDir: this.config.toolsDir || ''
    });
  }

  getTestAppAllowlist() {
    const fromCfg = Array.isArray(this.config?.testAppAllowlist) ? this.config.testAppAllowlist : [];
    const fromEnv = String(process.env.TUNLINK_BROWSER_TEST_ALLOWLIST || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return [...new Set([...fromCfg, ...fromEnv])];
  }

  getCapabilities() {
    const caps = [];
    const hasObscura = typeof this.obscuraAdapter?.isAvailable === 'function'
      ? Boolean(this.obscuraAdapter.isAvailable())
      : detectObscuraBinary({ obscuraBin: this.config.obscuraBin || '', toolsDir: this.config.toolsDir || '' }).available;
    const hasPlaywright = typeof this.playwrightAdapter?.isAvailable === 'function'
      ? Boolean(this.playwrightAdapter.isAvailable())
      : detectPlaywrightBackend({ toolsDir: this.config.toolsDir || '' }).available;
    if (hasObscura) caps.push('browser:obscura');
    if (hasPlaywright) caps.push('browser:playwright');
    return caps;
  }

  async _findRemotePlaywrightNode() {
    if (!this.getSwarmNodesFn || !this.remoteExecutorFn) return null;
    try {
      const nodes = await this.getSwarmNodesFn();
      const picked = pickBrowserNodeForCapability(nodes, 'browser:playwright', {
        preferLocalNodeId: ''
      });
      if (picked && picked.nodeId && picked.nodeId !== this.localNodeId && !picked.isSelf) {
        return picked;
      }
    } catch {}
    return null;
  }

  async _runPlaywrightOrRemote(action, payload, { fallbackLabel = 'playwright' } = {}) {
    const caps = this.getCapabilities();
    if (caps.includes('browser:playwright')) {
      let out;
      if (action === 'read') out = await this.playwrightAdapter.read(payload.url, payload);
      else if (action === 'interact') out = await this.playwrightAdapter.interact(payload);
      else if (action === 'test_app') out = await this.playwrightAdapter.testApp(payload);
      else out = { ok: false, error: `Unsupported playwright action: ${action}` };
      return { result: redactBrowserSensitiveData(out), executedOnNode: this.localNodeId, remote: false };
    }

    const remoteNode = await this._findRemotePlaywrightNode();
    if (remoteNode) {
      this._log({ event: 'browser_swarm_forward', capability: 'browser:playwright', action, targetNodeId: remoteNode.nodeId });
      const remoteRes = await this.remoteExecutorFn({
        node: remoteNode,
        action,
        payload
      });
      return {
        result: redactBrowserSensitiveData(remoteRes),
        executedOnNode: remoteNode.nodeId,
        remote: true
      };
    }

    return {
      result: {
        ok: false,
        engine: fallbackLabel,
        code: 'PLAYWRIGHT_UNAVAILABLE_IN_SWARM',
        error: 'No local or online Swarm node advertises browser:playwright capability.'
      },
      executedOnNode: this.localNodeId,
      remote: false
    };
  }

  _log(entry) {
    try {
      this.logger(redactBrowserSensitiveData({ ts: new Date().toISOString(), ...entry }));
    } catch {}
  }

  async browserRead({ url = '', engine = 'auto', render_js = true, renderJs = undefined, maxChars = 24000, timeoutMs = 30000 } = {}) {
    const requestedEngine = normalizeEngine(engine);
    const shouldRenderJs = renderJs !== undefined ? Boolean(renderJs) : render_js !== false;
    const validation = await validateExternalUrl(url, { resolveDnsFn: this.resolveDnsFn });
    if (!validation.ok) {
      this._log({ event: 'browser_blocked', tool: 'browser_read', code: validation.code, url: String(url || '') });
      return {
        ...validation,
        routing: { requestedEngine, selectedEngine: 'none', escalated: false, escalationReason: null, executedOnNode: this.localNodeId }
      };
    }

    const targetUrl = validation.url;

    if (requestedEngine === 'playwright') {
      const { result, executedOnNode } = await this._runPlaywrightOrRemote('read', {
        url: targetUrl,
        renderJs: shouldRenderJs,
        maxChars,
        timeoutMs
      });
      return {
        ...result,
        routing: {
          requestedEngine,
          selectedEngine: 'playwright',
          escalated: false,
          escalationReason: null,
          executedOnNode
        }
      };
    }

    const hasObscura = this.getCapabilities().includes('browser:obscura');
    let obscuraRes = null;

    if (hasObscura) {
      obscuraRes = redactBrowserSensitiveData(
        await this.obscuraAdapter.read(targetUrl, { renderJs: shouldRenderJs, maxChars, timeoutMs })
      );
      if (requestedEngine === 'obscura') {
        return {
          ...obscuraRes,
          routing: {
            requestedEngine,
            selectedEngine: 'obscura',
            escalated: false,
            escalationReason: null,
            executedOnNode: this.localNodeId
          }
        };
      }

      const reason = this.config.autoEscalate === false ? null : detectEscalationReason(obscuraRes);
      if (!reason) {
        return {
          ...obscuraRes,
          routing: {
            requestedEngine,
            selectedEngine: 'obscura',
            escalated: false,
            escalationReason: null,
            executedOnNode: this.localNodeId
          }
        };
      }

      this._log({
        event: 'browser_escalate',
        from: 'obscura',
        to: 'playwright',
        reason,
        url: targetUrl
      });

      const { result, executedOnNode } = await this._runPlaywrightOrRemote('read', {
        url: targetUrl,
        renderJs: shouldRenderJs,
        maxChars,
        timeoutMs
      });

      if (result?.ok) {
        return {
          ...result,
          routing: {
            requestedEngine,
            selectedEngine: 'playwright',
            escalated: true,
            escalationReason: reason,
            executedOnNode
          }
        };
      }

      return {
        ...result,
        fallbackObscuraError: obscuraRes?.error || null,
        routing: {
          requestedEngine,
          selectedEngine: 'playwright',
          escalated: true,
          escalationReason: reason,
          executedOnNode
        }
      };
    }

    if (requestedEngine === 'obscura') {
      return {
        ok: false,
        engine: 'obscura',
        code: 'OBSCURA_NOT_INSTALLED',
        error: 'Obscura binary is not installed on this node.',
        routing: { requestedEngine, selectedEngine: 'obscura', escalated: false, escalationReason: null, executedOnNode: this.localNodeId }
      };
    }

    // auto mode when Obscura isn't installed -> escalate to Playwright
    const reason = 'obscura_unavailable';
    this._log({ event: 'browser_escalate', from: 'obscura', to: 'playwright', reason, url: targetUrl });
    const { result, executedOnNode } = await this._runPlaywrightOrRemote('read', {
      url: targetUrl,
      renderJs: shouldRenderJs,
      maxChars,
      timeoutMs
    });
    return {
      ...result,
      routing: {
        requestedEngine,
        selectedEngine: 'playwright',
        escalated: true,
        escalationReason: reason,
        executedOnNode
      }
    };
  }

  async browserScrape({ urls = [], concurrency = 4, render_js = true, renderJs = undefined, timeoutMs = 30000 } = {}) {
    const rawUrls = Array.isArray(urls) ? urls : [];
    const shouldRenderJs = renderJs !== undefined ? Boolean(renderJs) : render_js !== false;
    const boundedConcurrency = Math.max(1, Math.min(12, Math.floor(Number(concurrency) || Number(this.config.defaultConcurrency) || 4)));

    const validatedEntries = await Promise.all(
      rawUrls.map(async (u, idx) => {
        const v = await validateExternalUrl(u, { resolveDnsFn: this.resolveDnsFn });
        return { idx, raw: u, validation: v };
      })
    );

    const allowedEntries = validatedEntries.filter((e) => e.validation.ok);
    const results = new Array(rawUrls.length);

    for (const entry of validatedEntries) {
      if (!entry.validation.ok) {
        this._log({ event: 'browser_blocked', tool: 'browser_scrape', code: entry.validation.code, url: String(entry.raw || '') });
        results[entry.idx] = {
          url: String(entry.raw || ''),
          ...entry.validation,
          engine: 'obscura'
        };
      }
    }

    if (allowedEntries.length > 0) {
      const scrapeOut = await this.obscuraAdapter.scrape(
        allowedEntries.map((e) => e.validation.url),
        { concurrency: boundedConcurrency, renderJs: shouldRenderJs, timeoutMs }
      );
      const itemList = Array.isArray(scrapeOut?.results) ? scrapeOut.results : [];
      allowedEntries.forEach((entry, i) => {
        results[entry.idx] = redactBrowserSensitiveData(itemList[i] || { ok: false, url: entry.validation.url, engine: 'obscura', error: 'Missing scrape result' });
      });
    }

    const succeeded = results.filter((r) => r?.ok).length;
    return {
      ok: true,
      engine: 'obscura',
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
      concurrency: boundedConcurrency,
      results,
      routing: { selectedEngine: 'obscura', executedOnNode: this.localNodeId }
    };
  }

  async browserInteract({ task_url = '', taskUrl = '', actions = [], session = 'persistent', headed = false, timeoutMs = 60000 } = {}) {
    const rawUrl = String(task_url || taskUrl || '').trim();
    const allowlist = this.getTestAppAllowlist();
    const testAllowCheck = validateTestAppUrl(rawUrl, { allowlist });
    let finalUrl = '';

    if (testAllowCheck.ok) {
      finalUrl = testAllowCheck.url;
    } else {
      const extCheck = await validateExternalUrl(rawUrl, { resolveDnsFn: this.resolveDnsFn });
      if (!extCheck.ok) {
        this._log({ event: 'browser_blocked', tool: 'browser_interact', code: extCheck.code, url: rawUrl });
        return {
          ...extCheck,
          routing: { selectedEngine: 'playwright', executedOnNode: this.localNodeId }
        };
      }
      finalUrl = extCheck.url;
    }

    const normalizedSession = String(session || 'persistent').toLowerCase() === 'ephemeral' ? 'ephemeral' : 'persistent';
    const { result, executedOnNode, remote } = await this._runPlaywrightOrRemote('interact', {
      taskUrl: finalUrl,
      actions: Array.isArray(actions) ? actions : [],
      session: normalizedSession,
      headed: Boolean(headed),
      timeoutMs
    });

    return {
      ...redactBrowserSensitiveData(result),
      routing: {
        selectedEngine: 'playwright',
        session: normalizedSession,
        headed: Boolean(headed),
        remote,
        executedOnNode
      }
    };
  }

  async browserTestApp({ target_url = '', targetUrl = '', checks = [], capture_screenshot = true, captureScreenshot = undefined, timeoutMs = 45000 } = {}) {
    const rawUrl = String(target_url || targetUrl || '').trim();
    const shouldCapture = captureScreenshot !== undefined ? Boolean(captureScreenshot) : capture_screenshot !== false;
    const allowlist = this.getTestAppAllowlist();
    const validation = validateTestAppUrl(rawUrl, { allowlist });
    if (!validation.ok) {
      this._log({ event: 'browser_blocked', tool: 'browser_test_app', code: validation.code, url: rawUrl });
      return {
        ...validation,
        routing: { selectedEngine: 'playwright', executedOnNode: this.localNodeId }
      };
    }

    const { result, executedOnNode, remote } = await this._runPlaywrightOrRemote('test_app', {
      targetUrl: validation.url,
      checks: Array.isArray(checks) ? checks : [],
      captureScreenshot: shouldCapture,
      timeoutMs
    });

    return {
      ...redactBrowserSensitiveData(result),
      routing: {
        selectedEngine: 'playwright',
        remote,
        executedOnNode
      }
    };
  }
}
