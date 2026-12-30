import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export const PROFILE_COOKIE_PREFIX = 'tunlink_profile_token_';
export const CLIENT_ID_HEADER = 'x-tunlink-client-id';
export const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

const SLUG_RE = /[^a-z0-9._-]/g;
const CLIENT_ID_RE = /[^a-zA-Z0-9._:-]/g;
const EPOCH = 'Thu, 01 Jan 1970 00:00:00 GMT';

export function normalizeProfileSessionSlug(slug) {
  return String(slug || '').trim().toLowerCase().replace(SLUG_RE, '') || 'default';
}

export function parseCookieHeader(cookieHeader = '') {
  const obj = {};
  const raw = String(cookieHeader || '');
  if (!raw) return obj;
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=');
    if (idx < 1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (!k) continue;
    try {
      obj[decodeURIComponent(k)] = decodeURIComponent(v);
    } catch {
      obj[k] = v;
    }
  }
  return obj;
}

export function filterProfileCookies(cookieHeader = '') {
  const raw = String(cookieHeader || '');
  if (!raw) return '';
  return raw
    .split(';')
    .map((c) => c.trim())
    .filter((c) => {
      const i = c.indexOf('=');
      return i > 0 && c.slice(0, i).trim().startsWith(PROFILE_COOKIE_PREFIX);
    })
    .join('; ');
}

export function buildSessionSetCookies({
  activeSlug = 'default',
  token = '',
  revokedSlugs = [],
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  secure = false
} = {}) {
  const cookies = [];
  const cleanActive = normalizeProfileSessionSlug(activeSlug);
  const maxAgeSec = Math.max(1, Math.ceil((Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS) / 1000));
  const base = 'Path=/; HttpOnly; SameSite=Lax';
  const sec = secure ? '; Secure' : '';
  const seenCleared = new Set();

  for (const rawSlug of Array.isArray(revokedSlugs) ? revokedSlugs : []) {
    const cs = normalizeProfileSessionSlug(rawSlug);
    if (!cs || seenCleared.has(cs)) continue;
    if (cs === cleanActive && token) continue;
    seenCleared.add(cs);
    cookies.push(`${PROFILE_COOKIE_PREFIX}${cs}=; ${base}; Max-Age=0; Expires=${EPOCH}${sec}`);
  }
  if (token && cleanActive) {
    cookies.push(`${PROFILE_COOKIE_PREFIX}${cleanActive}=${encodeURIComponent(token)}; ${base}; Max-Age=${maxAgeSec}${sec}`);
  }
  return cookies;
}

export class ProfileSessionStore {
  constructor({ idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS, persistPath = '', verifyPassword = null } = {}) {
    this.idleTimeoutMs = Math.max(1000, Number(idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT_MS);
    this.persistPath = String(persistPath || '').trim();
    this.verifyPassword = typeof verifyPassword === 'function' ? verifyPassword : null;
    this._sessions = new Map();
    this._clientStates = new Map();
    if (this.persistPath) this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, 'utf8'));
      const now = Date.now();
      let dirty = false;
      if (raw?.sessions && typeof raw.sessions === 'object') {
        for (const [tok, entry] of Object.entries(raw.sessions)) {
          if (entry && typeof entry === 'object' && entry.slug && Number(entry.expiresAt) > now) {
            this._sessions.set(tok, {
              token: tok,
              slug: this.normalizeSlug(entry.slug),
              clientId: this.normalizeClientId(entry.clientId),
              createdAt: Number(entry.createdAt) || now,
              lastUsedAt: Number(entry.lastUsedAt) || now,
              expiresAt: Number(entry.expiresAt)
            });
          } else {
            dirty = true;
          }
        }
      }
      if (raw?.clientStates && typeof raw.clientStates === 'object') {
        for (const [cid, cs] of Object.entries(raw.clientStates)) {
          const cleanCid = this.normalizeClientId(cid);
          if (!cleanCid || !cs || typeof cs !== 'object') continue;
          const activeToken = String(cs.activeToken || '').trim();
          const tokenAlive = activeToken && this._sessions.has(activeToken);
          this._clientStates.set(cleanCid, {
            clientId: cleanCid,
            activeProfile: activeToken && !tokenAlive ? 'default' : this.normalizeSlug(cs.activeProfile),
            activeToken: tokenAlive ? activeToken : '',
            updatedAt: Number(cs.updatedAt) || now
          });
          if (activeToken && !tokenAlive) dirty = true;
        }
      }
      if (dirty) this._persist();
    } catch {
      // Missing or corrupt persistence file starts clean
    }
  }

  _persist() {
    if (!this.persistPath) return;
    try {
      mkdirSync(dirname(this.persistPath), { recursive: true });
      const data = JSON.stringify({
        version: 1,
        sessions: Object.fromEntries(this._sessions),
        clientStates: Object.fromEntries(this._clientStates)
      });
      const tmp = `${this.persistPath}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.persistPath);
      try { chmodSync(this.persistPath, 0o600); } catch {}
    } catch {
      // Best-effort atomic persistence
    }
  }

  _purgeExpired(now = Date.now()) {
    let changed = false;
    for (const [tok, entry] of this._sessions.entries()) {
      if (!entry || now > entry.expiresAt) {
        this._sessions.delete(tok);
        changed = true;
      }
    }
    for (const [, cs] of this._clientStates.entries()) {
      if (cs.activeToken && !this._sessions.has(cs.activeToken)) {
        cs.activeToken = '';
        cs.activeProfile = 'default';
        cs.updatedAt = now;
        changed = true;
      }
    }
    if (changed) this._persist();
    return changed;
  }

  normalizeSlug(slug) {
    return normalizeProfileSessionSlug(slug);
  }

  normalizeClientId(clientId) {
    return String(clientId || '').trim().replace(CLIENT_ID_RE, '').slice(0, 128);
  }

  extractClientIdFromRequest(req) {
    const h = req?.headers && typeof req.headers === 'object' ? req.headers : {};
    const fromHeader = this.normalizeClientId(h[CLIENT_ID_HEADER] || h['x-client-id'] || '');
    if (fromHeader) return fromHeader;
    if (req?.url) {
      try {
        const parsed = new URL(req.url, 'http://localhost');
        return this.normalizeClientId(parsed.searchParams.get('clientId') || '');
      } catch {}
    }
    return '';
  }

  extractTokenFromRequest(req, slug = '') {
    const cleanSlug = slug ? this.normalizeSlug(slug) : '';
    const h = req?.headers && typeof req.headers === 'object' ? req.headers : {};
    const direct = String(h['x-tunlink-profile-token'] || '').trim();
    if (direct && (!cleanSlug || this._sessions.get(direct)?.slug === cleanSlug || direct.startsWith('mpt_'))) {
      return direct;
    }
    const multiRaw = String(h['x-tunlink-profile-tokens'] || '').trim();
    if (multiRaw && cleanSlug) {
      try {
        const parsed = JSON.parse(multiRaw);
        if (parsed && typeof parsed === 'object' && typeof parsed[cleanSlug] === 'string') {
          return parsed[cleanSlug].trim();
        }
      } catch {}
    }
    if (cleanSlug) {
      const cookies = parseCookieHeader(h.cookie || '');
      const cTok = cookies[`${PROFILE_COOKIE_PREFIX}${cleanSlug}`];
      if (cTok) return String(cTok).trim();
    }
    return direct || '';
  }

  createSession(slug, { now = Date.now(), clientId = '' } = {}) {
    const rawSlug = String(slug || '').trim().toLowerCase().replace(SLUG_RE, '');
    if (!rawSlug) throw new Error('Profile slug required for session');
    const cleanClientId = this.normalizeClientId(clientId);
    this._purgeExpired(now);
    const token = `ptk_${randomBytes(24).toString('hex')}`;
    const expiresAt = now + this.idleTimeoutMs;
    this._sessions.set(token, {
      token,
      slug: rawSlug,
      clientId: cleanClientId,
      createdAt: now,
      lastUsedAt: now,
      expiresAt
    });
    if (cleanClientId) {
      this._clientStates.set(cleanClientId, {
        clientId: cleanClientId,
        activeProfile: rawSlug,
        activeToken: token,
        updatedAt: now
      });
    }
    this._persist();
    return { token, slug: rawSlug, clientId: cleanClientId, expiresAt, idleTimeoutMs: this.idleTimeoutMs };
  }

  validateSession(slug, token, { now = Date.now(), clientId = '' } = {}) {
    const cleanSlug = this.normalizeSlug(slug);
    const cleanTok = String(token || '').trim();
    const cleanClientId = this.normalizeClientId(clientId);
    if (!cleanSlug || !cleanTok) return false;
    const entry = this._sessions.get(cleanTok);
    if (!entry) return false;
    if (now > entry.expiresAt) {
      this._sessions.delete(cleanTok);
      this._purgeExpired(now);
      return false;
    }
    if (entry.slug !== cleanSlug) return false;
    // Strictly reject cross-machine/missing clientId replay when token is bound to a clientId
    if (entry.clientId && entry.clientId !== cleanClientId) return false;
    entry.lastUsedAt = now;
    entry.expiresAt = now + this.idleTimeoutMs;
    return true;
  }

  revokeSession(token) {
    const cleanTok = String(token || '').trim();
    if (!cleanTok) return false;
    const entry = this._sessions.get(cleanTok);
    if (!entry) return false;
    this._sessions.delete(cleanTok);
    if (entry.clientId) {
      const cs = this._clientStates.get(entry.clientId);
      if (cs && cs.activeToken === cleanTok) {
        cs.activeToken = '';
        cs.activeProfile = 'default';
        cs.updatedAt = Date.now();
      }
    }
    this._persist();
    return true;
  }

  revokeClientSessions(clientId, { exceptToken = '' } = {}) {
    const cleanClientId = this.normalizeClientId(clientId);
    if (!cleanClientId) return [];
    const revoked = new Set();
    for (const [tok, entry] of this._sessions.entries()) {
      if (entry?.clientId === cleanClientId && tok !== exceptToken) {
        this._sessions.delete(tok);
        revoked.add(entry.slug);
      }
    }
    const cs = this._clientStates.get(cleanClientId);
    if (cs && cs.activeToken && !this._sessions.has(cs.activeToken)) {
      cs.activeToken = '';
      cs.activeProfile = 'default';
      cs.updatedAt = Date.now();
    }
    if (revoked.size > 0 || (cs && !cs.activeToken)) this._persist();
    return [...revoked];
  }

  lockProfile(slug) {
    const cleanSlug = this.normalizeSlug(slug);
    let count = 0;
    for (const [tok, entry] of this._sessions.entries()) {
      if (entry?.slug === cleanSlug) {
        this._sessions.delete(tok);
        count += 1;
      }
    }
    let clientChanged = false;
    for (const [, cs] of this._clientStates.entries()) {
      if (cs.activeProfile === cleanSlug) {
        cs.activeProfile = 'default';
        cs.activeToken = '';
        cs.updatedAt = Date.now();
        clientChanged = true;
      }
    }
    if (count > 0 || clientChanged) this._persist();
    return count;
  }

  getClientSession(clientId, { now = Date.now() } = {}) {
    this._purgeExpired(now);
    const cleanClientId = this.normalizeClientId(clientId);
    const cs = cleanClientId ? this._clientStates.get(cleanClientId) : null;
    if (!cs) {
      return {
        clientId: cleanClientId,
        activeProfile: 'default',
        activeToken: '',
        authenticated: false,
        expiresAt: 0,
        updatedAt: 0
      };
    }
    const entry = cs.activeToken ? this._sessions.get(cs.activeToken) : null;
    const authenticated = Boolean(entry && entry.expiresAt >= now && entry.slug === cs.activeProfile);
    return {
      clientId: cleanClientId,
      activeProfile: authenticated || !cs.activeToken ? cs.activeProfile : 'default',
      activeToken: authenticated ? cs.activeToken : '',
      authenticated,
      expiresAt: authenticated ? entry.expiresAt : 0,
      updatedAt: cs.updatedAt
    };
  }

  getUnlockedSlugs(req, { now = Date.now() } = {}) {
    this._purgeExpired(now);
    const unlocked = new Set();
    const clientId = this.extractClientIdFromRequest(req);
    const h = req?.headers && typeof req.headers === 'object' ? req.headers : {};

    const direct = String(h['x-tunlink-profile-token'] || '').trim();
    if (direct) {
      const entry = this._sessions.get(direct);
      if (entry && now <= entry.expiresAt && (!entry.clientId || entry.clientId === clientId)) {
        entry.lastUsedAt = now;
        entry.expiresAt = now + this.idleTimeoutMs;
        unlocked.add(entry.slug);
      }
    }
    const multiRaw = String(h['x-tunlink-profile-tokens'] || '').trim();
    if (multiRaw) {
      try {
        const parsed = JSON.parse(multiRaw);
        if (parsed && typeof parsed === 'object') {
          for (const [slug, tok] of Object.entries(parsed)) {
            if (this.validateSession(slug, tok, { now, clientId })) {
              unlocked.add(this.normalizeSlug(slug));
            }
          }
        }
      } catch {}
    }
    const cookies = parseCookieHeader(h.cookie || '');
    for (const [k, v] of Object.entries(cookies)) {
      if (k.startsWith(PROFILE_COOKIE_PREFIX)) {
        const slug = k.slice(PROFILE_COOKIE_PREFIX.length);
        if (slug && this.validateSession(slug, v, { now, clientId })) {
          unlocked.add(this.normalizeSlug(slug));
        }
      }
    }
    if (clientId) {
      const cs = this._clientStates.get(clientId);
      if (cs?.activeToken && this.validateSession(cs.activeProfile, cs.activeToken, { now, clientId })) {
        unlocked.add(this.normalizeSlug(cs.activeProfile));
      }
    }
    return unlocked;
  }

  resolveActiveProfileFromRequest(req, { body = null, url = null, now = Date.now() } = {}) {
    const explicit = body?.profileSlug
      || body?.profileId
      || body?.memoryProfile
      || body?.profile
      || url?.searchParams?.get('profileSlug')
      || url?.searchParams?.get('profile_id')
      || url?.searchParams?.get('profile')
      || req?.headers?.['x-tunlink-memory-profile']
      || '';
    if (String(explicit || '').trim()) {
      return this.normalizeSlug(explicit);
    }
    const clientId = this.extractClientIdFromRequest(req);
    if (clientId) {
      const cs = this.getClientSession(clientId, { now });
      if (cs?.activeProfile) return this.normalizeSlug(cs.activeProfile);
    }
    const unlocked = [...this.getUnlockedSlugs(req, { now })].filter((s) => s && s !== 'default');
    if (unlocked.length > 0) return this.normalizeSlug(unlocked[0]);
    return 'default';
  }

  unlockProfile({ clientId = '', profile, password = '', now = Date.now() } = {}) {
    const cleanClientId = this.normalizeClientId(clientId);
    if (!profile || typeof profile !== 'object') {
      return { ok: false, statusCode: 404, code: 'MEMORY_PROFILE_NOT_FOUND', error: 'Không tìm thấy profile.' };
    }
    const cleanSlug = this.normalizeSlug(profile.slug);
    this._purgeExpired(now);

    if (!profile.password_hash) {
      const revokedSlugs = cleanClientId ? this.revokeClientSessions(cleanClientId) : [];
      if (cleanClientId) {
        this._clientStates.set(cleanClientId, {
          clientId: cleanClientId,
          activeProfile: cleanSlug,
          activeToken: '',
          updatedAt: now
        });
        this._persist();
      }
      return {
        ok: true,
        clientId: cleanClientId,
        profile: cleanSlug,
        isLocked: false,
        token: '',
        expiresAt: 0,
        idleTimeoutMs: this.idleTimeoutMs,
        revokedSlugs
      };
    }

    if (!this.verifyPassword) {
      return { ok: false, statusCode: 500, code: 'VERIFY_UNAVAILABLE', error: 'Bộ xác minh mật khẩu chưa được cấu hình.' };
    }
    if (!password || !this.verifyPassword(password, profile.password_hash)) {
      return {
        ok: false,
        statusCode: 401,
        code: password ? 'INVALID_PROFILE_PASSWORD' : 'PROFILE_LOCKED',
        requiresPassword: true,
        profile: cleanSlug,
        error: password ? 'Mật khẩu profile không đúng.' : `Profile "${cleanSlug}" đang khóa mật khẩu.`
      };
    }

    const revokedSlugs = cleanClientId ? this.revokeClientSessions(cleanClientId) : [];
    const sess = this.createSession(cleanSlug, { now, clientId: cleanClientId });
    return {
      ok: true,
      clientId: cleanClientId,
      profile: cleanSlug,
      isLocked: true,
      token: sess.token,
      expiresAt: sess.expiresAt,
      idleTimeoutMs: this.idleTimeoutMs,
      revokedSlugs
    };
  }

  switchProfile({ clientId = '', targetProfile, password = '', currentToken = '', now = Date.now() } = {}) {
    const cleanClientId = this.normalizeClientId(clientId);
    this._purgeExpired(now);

    if (!targetProfile || typeof targetProfile !== 'object') {
      return { ok: false, statusCode: 404, code: 'MEMORY_PROFILE_NOT_FOUND', error: 'Không tìm thấy profile đích.' };
    }
    const cleanTarget = this.normalizeSlug(targetProfile.slug);
    const currentState = cleanClientId ? this._clientStates.get(cleanClientId) : null;
    const cleanCurTok = String(currentToken || '').trim();
    const curEntry = cleanCurTok ? this._sessions.get(cleanCurTok) : null;
    const prevSlug = currentState?.activeProfile || (curEntry && (!curEntry.clientId || curEntry.clientId === cleanClientId) ? curEntry.slug : 'default');

    // Case 2: Target profile has NO password (including 'default') -> switch freely AND revoke previous session(s)
    if (!targetProfile.password_hash) {
      const revokedSet = new Set();
      if (cleanClientId) {
        for (const s of this.revokeClientSessions(cleanClientId)) revokedSet.add(s);
        this._clientStates.set(cleanClientId, {
          clientId: cleanClientId,
          activeProfile: cleanTarget,
          activeToken: '',
          updatedAt: now
        });
      }
      if (cleanCurTok && curEntry && (!curEntry.clientId || curEntry.clientId === cleanClientId)) {
        revokedSet.add(curEntry.slug);
        this._sessions.delete(cleanCurTok);
      }
      this._persist();
      const revokedSlugs = [...revokedSet];
      return {
        ok: true,
        clientId: cleanClientId,
        profile: cleanTarget,
        isLocked: false,
        revokedPrevious: revokedSlugs.length > 0,
        revokedSlugs,
        token: '',
        expiresAt: 0,
        idleTimeoutMs: this.idleTimeoutMs
      };
    }

    // Target profile IS password-protected (Cases 1, 3, 4)
    // Only reuse currentToken if it is unexpired, bound to THIS clientId (if bound), AND belongs to cleanTarget!
    const hasTargetAuth = Boolean(
      cleanCurTok &&
      this.validateSession(cleanTarget, cleanCurTok, { now, clientId: cleanClientId })
    );
    if (hasTargetAuth) {
      return {
        ok: true,
        clientId: cleanClientId,
        profile: cleanTarget,
        isLocked: true,
        reusedSession: true,
        revokedPrevious: false,
        revokedSlugs: [],
        token: cleanCurTok,
        expiresAt: this._sessions.get(cleanCurTok)?.expiresAt || now + this.idleTimeoutMs,
        idleTimeoutMs: this.idleTimeoutMs
      };
    }

    if (!this.verifyPassword) {
      return { ok: false, statusCode: 500, code: 'VERIFY_UNAVAILABLE', error: 'Bộ xác minh mật khẩu chưa được cấu hình.' };
    }
    if (!password) {
      return {
        ok: false,
        statusCode: 401,
        code: 'PROFILE_LOCKED',
        requiresPassword: true,
        profile: cleanTarget,
        preservedProfile: prevSlug,
        error: `Profile "${cleanTarget}" đang khóa mật khẩu. Vui lòng nhập mật khẩu để mở khóa.`
      };
    }
    if (!this.verifyPassword(password, targetProfile.password_hash)) {
      return {
        ok: false,
        statusCode: 401,
        code: 'INVALID_PROFILE_PASSWORD',
        requiresPassword: true,
        profile: cleanTarget,
        preservedProfile: prevSlug,
        error: 'Mật khẩu profile không đúng.'
      };
    }

    // Password valid -> revoke previous session(s) for THIS clientId only, issue fresh token for target
    const revokedSet = new Set();
    if (cleanClientId) {
      for (const s of this.revokeClientSessions(cleanClientId)) revokedSet.add(s);
    }
    if (cleanCurTok && curEntry && (!curEntry.clientId || curEntry.clientId === cleanClientId)) {
      revokedSet.add(curEntry.slug);
      this._sessions.delete(cleanCurTok);
    }
    const sess = this.createSession(cleanTarget, { now, clientId: cleanClientId });
    const revokedSlugs = [...revokedSet].filter((s) => s !== cleanTarget);
    return {
      ok: true,
      clientId: cleanClientId,
      profile: cleanTarget,
      isLocked: true,
      revokedPrevious: revokedSlugs.length > 0 || revokedSet.size > 0,
      revokedSlugs,
      token: sess.token,
      expiresAt: sess.expiresAt,
      idleTimeoutMs: this.idleTimeoutMs
    };
  }
}
