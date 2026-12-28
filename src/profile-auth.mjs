import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROXY_HEADERS = Object.freeze([
  'x-forwarded-for',
  'cf-connecting-ip',
  'cf-ray',
  'x-real-ip',
  'forwarded',
  'via',
  'x-tunlink-portal-proxy',
  'x-tunlink-tunneled-peer',
  'x-tunlink-chat-proxy'
]);

const SCRYPT_PARAMS = Object.freeze({ N: 16384, r: 8, p: 1 });
const SCRYPT_KEYLEN = 64;
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

function timingSafeEqualHex(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sa, 'hex'), Buffer.from(sb, 'hex'));
  } catch {
    return false;
  }
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (!ba.length || !bb.length || ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function hashProfilePassword(password) {
  const raw = String(password ?? '');
  if (raw.length < 4 || raw.length > 128) {
    const err = new Error('Mật khẩu profile phải từ 4 đến 128 ký tự.');
    err.code = 'INVALID_PROFILE_PASSWORD';
    err.statusCode = 400;
    throw err;
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(raw, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
  return `scrypt:v1:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyProfilePassword(password, storedHash) {
  const raw = String(password ?? '');
  const stored = String(storedHash ?? '').trim();
  if (!raw || !stored) return false;
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'scrypt' || parts[1] !== 'v1') return false;
  const saltHex = parts[2];
  const hashHex = parts[3];
  if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(hashHex)) return false;
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const derived = crypto.scryptSync(raw, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
    return timingSafeEqualHex(derived.toString('hex'), hashHex);
  } catch {
    return false;
  }
}

export function hashMcpProfileToken(token) {
  const raw = String(token ?? '').trim();
  if (!raw || raw.length < 8) {
    const err = new Error('MCP profile token không hợp lệ.');
    err.code = 'INVALID_MCP_TOKEN';
    err.statusCode = 400;
    throw err;
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(raw, salt, SCRYPT_KEYLEN, SCRYPT_PARAMS);
  return `scrypt:v1:${salt.toString('hex')}:${derived.toString('hex')}`;
}

export function verifyMcpProfileToken(token, storedHash) {
  return verifyProfilePassword(token, storedHash);
}

export function ensureHostLocalAdminToken(dataDir) {
  const dir = path.resolve(String(dataDir || '.'));
  const tokenPath = path.join(dir, '.host-local-token');
  try {
    if (fs.existsSync(tokenPath)) {
      const existing = fs.readFileSync(tokenPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(existing)) return existing;
    }
  } catch {}
  fs.mkdirSync(dir, { recursive: true });
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tokenPath, 0o600); } catch {}
  return token;
}

export function hasProxyHeaders(req) {
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
  for (const h of PROXY_HEADERS) {
    const v = headers[h];
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      return true;
    }
  }
  return false;
}

export function isLoopbackSocket(req) {
  let remote = String(req?.socket?.remoteAddress || req?.connection?.remoteAddress || '').trim().toLowerCase();
  if (remote.startsWith('::ffff:')) remote = remote.slice(7);
  return remote === '127.0.0.1' || remote === '::1';
}

export function isVerifiedNonProxiedHostLocal(
  req,
  { isThisHost = false, ownerSovereignty = null, hostLocalAdminToken = '' } = {}
) {
  if (isThisHost !== true) {
    return { ok: false, reason: 'NOT_THIS_HOST' };
  }
  if (!isLoopbackSocket(req)) {
    return { ok: false, reason: 'NOT_LOOPBACK_SOCKET' };
  }
  if (hasProxyHeaders(req)) {
    return { ok: false, reason: 'PROXY_HEADERS_PRESENT' };
  }
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
  const token = String(headers['x-tunlink-owner-token'] || headers['x-tunlink-host-token'] || '').trim();
  if (!token) {
    return { ok: false, reason: 'MISSING_HOST_OWNER_TOKEN' };
  }
  const ownerConfigured = Boolean(ownerSovereignty?.getStatus?.()?.configured);
  if (ownerConfigured) {
    const gate = ownerSovereignty.requireOwnerSession(token, { allowWhenUnconfigured: false });
    if (!gate?.ok) return { ok: false, reason: gate?.code || 'INVALID_OWNER_SESSION' };
    return { ok: true, via: 'host-local-bypass' };
  }
  if (hostLocalAdminToken && timingSafeEqualStr(token, hostLocalAdminToken)) {
    return { ok: true, via: 'host-local-bypass' };
  }
  return { ok: false, reason: 'INVALID_HOST_LOCAL_TOKEN' };
}

function parseCookieHeader(cookieHeader = '') {
  const out = {};
  const raw = String(cookieHeader || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export class ProfileSessionManager {
  constructor({ idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS } = {}) {
    this.idleTimeoutMs = Math.max(1000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
    this._sessions = new Map();
  }

  _purgeExpired(now = Date.now()) {
    for (const [token, entry] of this._sessions.entries()) {
      if (!entry || now > entry.expiresAt) {
        this._sessions.delete(token);
      }
    }
  }

  createSession(slug, { now = Date.now() } = {}) {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    if (!cleanSlug) throw new Error('Profile slug required for session');
    this._purgeExpired(now);
    const token = `ptk_${crypto.randomBytes(24).toString('hex')}`;
    const expiresAt = now + this.idleTimeoutMs;
    this._sessions.set(token, {
      slug: cleanSlug,
      createdAt: now,
      lastUsedAt: now,
      expiresAt
    });
    return {
      token,
      slug: cleanSlug,
      expiresAt,
      idleTimeoutMs: this.idleTimeoutMs
    };
  }

  validateSession(slug, token, { now = Date.now() } = {}) {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    const cleanTok = String(token || '').trim();
    if (!cleanSlug || !cleanTok) return false;
    const entry = this._sessions.get(cleanTok);
    if (!entry) return false;
    if (now > entry.expiresAt) {
      this._sessions.delete(cleanTok);
      return false;
    }
    if (entry.slug !== cleanSlug) return false;
    entry.lastUsedAt = now;
    entry.expiresAt = now + this.idleTimeoutMs;
    return true;
  }

  revokeSession(token) {
    const cleanTok = String(token || '').trim();
    if (!cleanTok) return false;
    return this._sessions.delete(cleanTok);
  }

  lockProfile(slug) {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    let count = 0;
    for (const [token, entry] of this._sessions.entries()) {
      if (entry?.slug === cleanSlug) {
        this._sessions.delete(token);
        count += 1;
      }
    }
    return count;
  }

  extractTokenFromRequest(req, slug = '') {
    const cleanSlug = String(slug || '').trim().toLowerCase();
    const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
    const direct = String(headers['x-tunlink-profile-token'] || '').trim();
    if (direct && (!cleanSlug || this._sessions.get(direct)?.slug === cleanSlug || direct.startsWith('mpt_'))) {
      return direct;
    }
    const multiRaw = String(headers['x-tunlink-profile-tokens'] || '').trim();
    if (multiRaw && cleanSlug) {
      try {
        const parsed = JSON.parse(multiRaw);
        if (parsed && typeof parsed === 'object' && typeof parsed[cleanSlug] === 'string') {
          return parsed[cleanSlug].trim();
        }
      } catch {}
    }
    if (cleanSlug) {
      const cookies = parseCookieHeader(headers.cookie || '');
      const cTok = cookies[`tunlink_profile_token_${cleanSlug}`];
      if (cTok) return String(cTok).trim();
    }
    return direct || '';
  }

  getUnlockedSlugs(req, { now = Date.now() } = {}) {
    this._purgeExpired(now);
    const unlocked = new Set();
    const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
    const direct = String(headers['x-tunlink-profile-token'] || '').trim();
    if (direct) {
      const entry = this._sessions.get(direct);
      if (entry && now <= entry.expiresAt) {
        entry.lastUsedAt = now;
        entry.expiresAt = now + this.idleTimeoutMs;
        unlocked.add(entry.slug);
      }
    }
    const multiRaw = String(headers['x-tunlink-profile-tokens'] || '').trim();
    if (multiRaw) {
      try {
        const parsed = JSON.parse(multiRaw);
        if (parsed && typeof parsed === 'object') {
          for (const [slug, tok] of Object.entries(parsed)) {
            if (this.validateSession(slug, tok, { now })) {
              unlocked.add(String(slug).trim().toLowerCase());
            }
          }
        }
      } catch {}
    }
    const cookies = parseCookieHeader(headers.cookie || '');
    const prefix = 'tunlink_profile_token_';
    for (const [k, v] of Object.entries(cookies)) {
      if (k.startsWith(prefix)) {
        const slug = k.slice(prefix.length).trim().toLowerCase();
        if (slug && this.validateSession(slug, v, { now })) {
          unlocked.add(slug);
        }
      }
    }
    return unlocked;
  }
}

export function authorizeProfileAccess({
  req,
  profile,
  sessionMgr,
  password = '',
  mcpActor = null,
  allowHostLocalBypass = false,
  isThisHost = false,
  ownerSovereignty = null,
  hostLocalAdminToken = ''
} = {}) {
  if (!profile || !profile.password_hash) {
    return { ok: true, via: 'open' };
  }
  const slug = String(profile.slug || '').trim().toLowerCase();
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
  const token = sessionMgr ? sessionMgr.extractTokenFromRequest(req, slug) : String(headers['x-tunlink-profile-token'] || '').trim();

  if (sessionMgr && token && sessionMgr.validateSession(slug, token)) {
    return { ok: true, via: 'session' };
  }
  if (password && verifyProfilePassword(password, profile.password_hash)) {
    return { ok: true, via: 'password' };
  }
  // MCP scoped API key bound to this profile OR per-profile MCP token (mpt_...)
  const boundKeyProfile = String(mcpActor?.keyProfile || '').trim().toLowerCase();
  if (boundKeyProfile && boundKeyProfile === slug) {
    return { ok: true, via: 'mcp-token' };
  }
  if (token && profile.mcp_token_hash && verifyMcpProfileToken(token, profile.mcp_token_hash)) {
    return { ok: true, via: 'mcp-token' };
  }
  const rawAuthBearer = String(headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (rawAuthBearer && rawAuthBearer.startsWith('mpt_') && profile.mcp_token_hash && verifyMcpProfileToken(rawAuthBearer, profile.mcp_token_hash)) {
    return { ok: true, via: 'mcp-token' };
  }

  if (allowHostLocalBypass === true) {
    const bypass = isVerifiedNonProxiedHostLocal(req, {
      isThisHost,
      ownerSovereignty,
      hostLocalAdminToken
    });
    if (bypass.ok) return bypass;
  }

  return {
    ok: false,
    statusCode: 401,
    code: 'PROFILE_LOCKED',
    error: `Profile "${slug}" đang khóa mật khẩu. Vui lòng mở khóa trước khi truy cập.`
  };
}
