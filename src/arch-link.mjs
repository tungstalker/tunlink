import crypto from 'node:crypto';

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_READS = 3;
const DEFAULT_RATE_LIMIT_PER_MIN = 5;
const RATE_WINDOW_MS = 60 * 1000;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

function sha256Buffer(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest();
}

function normalizeOrigin(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withProto);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function isLocalOnlyBaseUrl(rawUrl = '') {
  const norm = normalizeOrigin(rawUrl);
  if (!norm) return true;
  let host = '';
  try {
    host = new URL(norm).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local')
  ) {
    return true;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function resolvePublicArchBaseUrl({
  customBaseUrl = '',
  tunnelPublicUrl = '',
  configPublicUrl = '',
  reqHeaders = {},
  hubPublicUrl = ''
} = {}) {
  const hdrs = reqHeaders && typeof reqHeaders === 'object' ? reqHeaders : {};
  const fwdHost = String(hdrs['x-forwarded-host'] || '').split(',')[0].trim();
  const reqHost = String(hdrs.host || '').split(',')[0].trim();
  const fwdProtoRaw = String(hdrs['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const isCf = Boolean(hdrs['cf-ray'] || hdrs['cf-connecting-ip']);
  const proto = (fwdProtoRaw === 'https' || fwdProtoRaw === 'http')
    ? fwdProtoRaw
    : (isCf ? 'https' : 'http');

  const candidates = [
    { source: 'custom', value: normalizeOrigin(customBaseUrl) },
    { source: 'tunnel', value: normalizeOrigin(tunnelPublicUrl) },
    { source: 'config', value: normalizeOrigin(configPublicUrl) },
    { source: 'forwarded-host', value: fwdHost ? normalizeOrigin(`${proto}://${fwdHost}`) : '' },
    { source: 'request-host', value: reqHost ? normalizeOrigin(`${proto}://${reqHost}`) : '' },
    { source: 'hub', value: normalizeOrigin(hubPublicUrl) }
  ];

  for (const cand of candidates) {
    if (cand.value && !isLocalOnlyBaseUrl(cand.value)) {
      return { baseUrl: cand.value, source: cand.source, isLocalOnly: false };
    }
  }

  const localFallback = reqHost ? normalizeOrigin(`${proto}://${reqHost}`) : normalizeOrigin(customBaseUrl || configPublicUrl);
  return {
    baseUrl: localFallback,
    source: 'local-only',
    isLocalOnly: true
  };
}

export const ARCH_LINK_SUCCESS_HEADERS = Object.freeze({
  'Content-Type': 'text/markdown; charset=utf-8',
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'CDN-Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'Expires': '0',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer'
});

export class EphemeralArchLinkManager {
  constructor({
    ttlMs = DEFAULT_TTL_MS,
    maxReads = DEFAULT_MAX_READS,
    rateLimitPerMin = DEFAULT_RATE_LIMIT_PER_MIN,
    nowFn = () => Date.now()
  } = {}) {
    this.ttlMs = Math.max(1000, Number(ttlMs) || DEFAULT_TTL_MS);
    this.maxReads = Math.max(1, Math.floor(Number(maxReads) || DEFAULT_MAX_READS));
    this.rateLimitPerMin = Math.max(1, Math.floor(Number(rateLimitPerMin) || DEFAULT_RATE_LIMIT_PER_MIN));
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.entries = []; // [{ tokenHash: Buffer, expiresAt: number, remainingReads: number, markdown: string }]
    this.ipHits = new Map(); // ip -> number[]
  }

  _purgeExpired(nowMs) {
    this.entries = this.entries.filter((e) => e && e.remainingReads > 0 && nowMs < e.expiresAt);
  }

  _checkRateLimit(clientIp, nowMs) {
    const ip = String(clientIp || 'unknown').trim() || 'unknown';
    const cutoff = nowMs - RATE_WINDOW_MS;
    const prev = this.ipHits.get(ip) || [];
    const recent = prev.filter((t) => t > cutoff);
    if (recent.length >= this.rateLimitPerMin) {
      this.ipHits.set(ip, recent);
      return false;
    }
    recent.push(nowMs);
    this.ipHits.set(ip, recent);
    if (this.ipHits.size > 2000) {
      for (const [k, arr] of this.ipHits.entries()) {
        const alive = arr.filter((t) => t > cutoff);
        if (alive.length === 0) this.ipHits.delete(k);
        else this.ipHits.set(k, alive);
      }
    }
    return true;
  }

  createLink({ markdown = '', baseUrl = '', ttlMs = this.ttlMs, maxReads = this.maxReads } = {}) {
    const nowMs = this.nowFn();
    this._purgeExpired(nowMs);
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Buffer(token);
    const resolvedTtl = Math.max(1000, Number(ttlMs) || this.ttlMs);
    const resolvedReads = Math.max(1, Math.floor(Number(maxReads) || this.maxReads));
    const expiresAt = nowMs + resolvedTtl;
    this.entries.push({
      tokenHash,
      expiresAt,
      remainingReads: resolvedReads,
      markdown: String(markdown || '')
    });
    const relPath = `/arch/${token}.md`;
    const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
    return {
      token,
      path: relPath,
      url: cleanBase ? `${cleanBase}${relPath}` : relPath,
      expiresAt: new Date(expiresAt).toISOString(),
      maxReads: resolvedReads
    };
  }

  revokeAll() {
    const revokedCount = this.entries.length;
    this.entries = [];
    return { revokedCount };
  }

  consumeRequest({ token = '', clientIp = 'unknown', nowMs = this.nowFn() } = {}) {
    if (!this._checkRateLimit(clientIp, nowMs)) {
      return {
        ok: false,
        status: 429,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' }
      };
    }

    this._purgeExpired(nowMs);

    const cleanToken = String(token || '').trim();
    if (!TOKEN_RE.test(cleanToken)) {
      return {
        ok: false,
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' }
      };
    }

    const probeHash = sha256Buffer(cleanToken);
    let matchedIdx = -1;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (
        entry.tokenHash &&
        entry.tokenHash.length === probeHash.length &&
        crypto.timingSafeEqual(entry.tokenHash, probeHash)
      ) {
        matchedIdx = i;
      }
    }

    if (matchedIdx < 0) {
      return {
        ok: false,
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' }
      };
    }

    const matched = this.entries[matchedIdx];
    const markdown = matched.markdown;
    matched.remainingReads -= 1;
    const remainingReads = matched.remainingReads;
    if (remainingReads <= 0) {
      this.entries.splice(matchedIdx, 1);
    }

    return {
      ok: true,
      status: 200,
      markdown,
      remainingReads,
      headers: { ...ARCH_LINK_SUCCESS_HEADERS }
    };
  }

  getActiveCount(nowMs = this.nowFn()) {
    this._purgeExpired(nowMs);
    return this.entries.length;
  }
}
