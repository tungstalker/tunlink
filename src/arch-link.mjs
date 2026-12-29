import crypto from 'node:crypto';

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_READS = 2;
const DEFAULT_RATE_LIMIT_PER_MIN = 5;
const RATE_WINDOW_MS = 60 * 1000;
const AUTH_FAIL_LIMIT = 5;
const AUTH_FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_AUDIT_ENTRIES = 50;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

function deriveTokenKeys(token) {
  const clean = String(token || '');
  const lookupId = crypto.createHash('sha256').update(`tunlink-arch-id:${clean}`, 'utf8').digest('hex');
  const lookupIdBuf = Buffer.from(lookupId, 'utf8');
  const encKey = crypto.createHash('sha256').update(`tunlink-arch-key:${clean}`, 'utf8').digest();
  return { lookupId, lookupIdBuf, encKey };
}

function zeroizeBuffer(buf) {
  try {
    if (Buffer.isBuffer(buf) && buf.length > 0) buf.fill(0);
  } catch {}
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

/**
 * Zero-Plaintext Ephemeral Arch Link Manager:
 * - Encrypts Markdown in RAM with AES-256-GCM using a key derived from the random token.
 * - Never stores the raw token, encryption key, or plaintext Markdown anywhere in RAM or disk.
 * - Zeroizes ciphertext/iv/authTag/plaintext buffers on read exhaustion, revocation, or expiry.
 */
export class EphemeralArchLinkManager {
  constructor({
    ttlMs = DEFAULT_TTL_MS,
    maxReads = DEFAULT_MAX_READS,
    rateLimitPerMin = DEFAULT_RATE_LIMIT_PER_MIN,
    authFailLimit = AUTH_FAIL_LIMIT,
    authFailWindowMs = AUTH_FAIL_WINDOW_MS,
    nowFn = () => Date.now()
  } = {}) {
    this.ttlMs = Math.max(1000, Math.min(MAX_TTL_MS, Number(ttlMs) || DEFAULT_TTL_MS));
    this.maxReads = Math.max(1, Math.min(10, Math.floor(Number(maxReads) || DEFAULT_MAX_READS)));
    this.rateLimitPerMin = Math.max(1, Math.floor(Number(rateLimitPerMin) || DEFAULT_RATE_LIMIT_PER_MIN));
    this.authFailLimit = Math.max(1, Math.floor(Number(authFailLimit) || AUTH_FAIL_LIMIT));
    this.authFailWindowMs = Math.max(1000, Number(authFailWindowMs) || AUTH_FAIL_WINDOW_MS);
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
    // Stores ONLY: { lookupIdBuf, ciphertext, iv, authTag, expiresAt, remainingReads, createdAt, createdByIp }
    this.entries = [];
    this.ipHits = new Map(); // GET /arch/* rate limit
    this.authFailures = new Map(); // POST password brute-force lockout
    this.auditLog = []; // Lightweight metadata events (NEVER stores token or password)
  }

  _recordAudit(action, ok, detail = '', nowMs = this.nowFn()) {
    this.auditLog.unshift({
      at: new Date(nowMs).toISOString(),
      action: String(action || 'event'),
      ok: Boolean(ok),
      detail: String(detail || '').slice(0, 140)
    });
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.length = MAX_AUDIT_ENTRIES;
    }
  }

  _destroyEntry(entry) {
    if (!entry) return;
    zeroizeBuffer(entry.ciphertext);
    zeroizeBuffer(entry.iv);
    zeroizeBuffer(entry.authTag);
    zeroizeBuffer(entry.lookupIdBuf);
    entry.remainingReads = 0;
  }

  _purgeExpired(nowMs) {
    const alive = [];
    for (const entry of this.entries) {
      if (entry && entry.remainingReads > 0 && nowMs < entry.expiresAt) {
        alive.push(entry);
      } else {
        this._destroyEntry(entry);
      }
    }
    this.entries = alive;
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
        const kept = arr.filter((t) => t > cutoff);
        if (kept.length === 0) this.ipHits.delete(k);
        else this.ipHits.set(k, kept);
      }
    }
    return true;
  }

  verifyAndGuardPassword({ password = '', clientIp = 'unknown', verifyFn = null, nowMs = this.nowFn() } = {}) {
    const ip = String(clientIp || 'unknown').trim() || 'unknown';
    const cutoff = nowMs - this.authFailWindowMs;
    const prevFails = (this.authFailures.get(ip) || []).filter((t) => t > cutoff);
    if (prevFails.length >= this.authFailLimit) {
      this.authFailures.set(ip, prevFails);
      const oldest = prevFails[0] || nowMs;
      const retryAfterSec = Math.max(1, Math.ceil(((oldest + this.authFailWindowMs) - nowMs) / 1000));
      this._recordAudit('auth_locked', false, `Khóa tạm tạo link (${retryAfterSec}s)`, nowMs);
      return {
        ok: false,
        status: 429,
        code: 'ARCH_AUTH_LOCKED',
        retryAfterSec,
        error: `Nhập sai Mật khẩu Swarm quá ${this.authFailLimit} lần. Vui lòng thử lại sau ${retryAfterSec} giây.`
      };
    }

    const pw = String(password ?? '');
    if (!pw) {
      this._recordAudit('auth_missing', false, 'Thiếu Mật khẩu Swarm', nowMs);
      return {
        ok: false,
        status: 401,
        code: 'SWARM_PASSWORD_REQUIRED',
        error: 'Bắt buộc nhập Mật khẩu Swarm để tạo AI Arch Link.'
      };
    }

    let valid = false;
    try {
      valid = typeof verifyFn === 'function' ? Boolean(verifyFn(pw)) : false;
    } catch {
      valid = false;
    }
    if (!valid) {
      prevFails.push(nowMs);
      this.authFailures.set(ip, prevFails);
      const remainingAttempts = Math.max(0, this.authFailLimit - prevFails.length);
      this._recordAudit('auth_failed', false, `Sai mật khẩu Swarm (còn ${remainingAttempts} lần thử)`, nowMs);
      return {
        ok: false,
        status: 403,
        code: 'INVALID_SWARM_PASSWORD',
        remainingAttempts,
        error: remainingAttempts > 0
          ? `Mật khẩu Swarm không đúng (còn ${remainingAttempts} lần thử trước khi khóa 15 phút).`
          : 'Mật khẩu Swarm không đúng — tạm khóa tạo link trong 15 phút.'
      };
    }

    this.authFailures.delete(ip);
    return { ok: true };
  }

  createLink({
    markdown = '',
    baseUrl = '',
    ttlMs = this.ttlMs,
    maxReads = this.maxReads,
    createdByIp = 'unknown'
  } = {}) {
    const nowMs = this.nowFn();
    this._purgeExpired(nowMs);
    const token = crypto.randomBytes(32).toString('base64url');
    const { lookupIdBuf, encKey } = deriveTokenKeys(token);
    const iv = crypto.randomBytes(12);
    const plainBuf = Buffer.from(String(markdown || ''), 'utf8');
    let ciphertext;
    let authTag;
    try {
      const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
      cipher.setAAD(lookupIdBuf);
      ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
      authTag = cipher.getAuthTag();
    } finally {
      zeroizeBuffer(plainBuf);
      zeroizeBuffer(encKey);
    }

    const resolvedTtl = Math.max(1000, Math.min(MAX_TTL_MS, Number(ttlMs) || this.ttlMs));
    const resolvedReads = Math.max(1, Math.min(10, Math.floor(Number(maxReads) || this.maxReads)));
    const expiresAt = nowMs + resolvedTtl;

    this.entries.push({
      lookupIdBuf,
      ciphertext,
      iv,
      authTag,
      expiresAt,
      remainingReads: resolvedReads,
      createdAt: new Date(nowMs).toISOString(),
      createdByIp: String(createdByIp || 'unknown').slice(0, 64)
    });

    const ttlMin = Math.max(1, Math.round(resolvedTtl / 60000));
    this._recordAudit('created', true, `AES-256-GCM • TTL ${ttlMin}p • tối đa ${resolvedReads} lượt`, nowMs);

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
    for (const entry of this.entries) {
      this._destroyEntry(entry);
    }
    this.entries = [];
    this._recordAudit('revoked', true, `Đã thu hồi & xóa ${revokedCount} ciphertext khỏi RAM`);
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
      this._recordAudit('read_denied', false, 'Token sai định dạng', nowMs);
      return {
        ok: false,
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' }
      };
    }

    const { lookupIdBuf, encKey } = deriveTokenKeys(cleanToken);
    let matchedIdx = -1;
    try {
      for (let i = 0; i < this.entries.length; i++) {
        const entry = this.entries[i];
        if (
          entry.lookupIdBuf &&
          entry.lookupIdBuf.length === lookupIdBuf.length &&
          crypto.timingSafeEqual(entry.lookupIdBuf, lookupIdBuf)
        ) {
          matchedIdx = i;
        }
      }

      if (matchedIdx < 0) {
        this._recordAudit('read_denied', false, 'Token không tồn tại / đã hủy', nowMs);
        return {
          ok: false,
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' }
        };
      }

      const matched = this.entries[matchedIdx];
      let plainBuf;
      let markdown = '';
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, matched.iv);
        decipher.setAAD(lookupIdBuf);
        decipher.setAuthTag(matched.authTag);
        plainBuf = Buffer.concat([decipher.update(matched.ciphertext), decipher.final()]);
        markdown = plainBuf.toString('utf8');
      } catch {
        this._recordAudit('read_denied', false, 'Giải mã AES-256-GCM thất bại', nowMs);
        return {
          ok: false,
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' }
        };
      } finally {
        zeroizeBuffer(plainBuf);
      }

      matched.remainingReads -= 1;
      const remainingReads = matched.remainingReads;
      if (remainingReads <= 0) {
        this._destroyEntry(matched);
        this.entries.splice(matchedIdx, 1);
      }

      this._recordAudit('read_ok', true, `Đọc thành công (còn ${remainingReads} lượt)`, nowMs);
      return {
        ok: true,
        status: 200,
        markdown,
        remainingReads,
        headers: { ...ARCH_LINK_SUCCESS_HEADERS }
      };
    } finally {
      zeroizeBuffer(encKey);
      zeroizeBuffer(lookupIdBuf);
    }
  }

  getAuditLog(limit = 10) {
    const cap = Math.max(1, Math.min(MAX_AUDIT_ENTRIES, Number(limit) || 10));
    return this.auditLog.slice(0, cap).map((e) => ({ ...e }));
  }

  getActiveCount(nowMs = this.nowFn()) {
    this._purgeExpired(nowMs);
    return this.entries.length;
  }
}

export { generateArchMap, generateArchMapMarkdown, redactArchText } from '../scripts/gen-arch-map.mjs';
