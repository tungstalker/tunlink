import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

const REQUEST_TTL_MS = 30 * 60 * 1000; // 30 minutes
const RATE_WINDOW_MS = 5 * 60 * 1000;  // 5 minutes
const MAX_FAILS_PER_WINDOW = 8;

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest();
}

export function normalizePassword(pw) {
  return String(pw || '').trim().replace(/[\s-]+/g, '').toUpperCase();
}

export function verifyPassword(input, expected) {
  const a = normalizePassword(input);
  const b = normalizePassword(expected);
  if (!a || !b) return false;
  return crypto.timingSafeEqual(sha256Buf(a), sha256Buf(b));
}

export function verifySecret(input, expected) {
  if (!input || !expected) return false;
  return crypto.timingSafeEqual(sha256Buf(input), sha256Buf(expected));
}

export function deriveSharedSecret(halfA, halfB, nodeIdA, nodeIdB) {
  const pairs = [
    { id: String(nodeIdA), half: String(halfA) },
    { id: String(nodeIdB), half: String(halfB) }
  ].sort((x, y) => x.id.localeCompare(y.id));
  return crypto
    .createHash('sha256')
    .update(`tunlink-v3:${pairs[0].id}:${pairs[0].half}:${pairs[1].id}:${pairs[1].half}`, 'utf8')
    .digest('hex');
}

// Keep v2 derivation helper for backward compatibility when pairing with v2.x peers
export function deriveSharedSecretLegacy(halfA, halfB, nodeIdA, nodeIdB) {
  const sortedIds = [String(nodeIdA), String(nodeIdB)].sort();
  return crypto
    .createHash('sha256')
    .update(`tunlink-v2:${halfA}:${halfB}:${sortedIds[0]}:${sortedIds[1]}`, 'utf8')
    .digest('hex');
}

export function computeNonceProof(sharedSecret, nonce) {
  return crypto
    .createHmac('sha256', String(sharedSecret))
    .update(String(nonce))
    .digest('hex');
}

export function normalizeIp(remoteAddress) {
  const ip = String(remoteAddress || '').trim();
  if (ip.startsWith('::ffff:')) return ip.slice(7);
  return ip;
}

export function getClientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return normalizeIp(Array.isArray(cf) ? cf[0] : cf);
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(Array.isArray(xff) ? xff[0] : xff).split(',')[0].trim();
    if (first) return normalizeIp(first);
  }
  const real = req.headers['x-real-ip'];
  if (real) return normalizeIp(Array.isArray(real) ? real[0] : real);
  return normalizeIp(req.socket?.remoteAddress || '');
}

export function generateVerificationCode() {
  const a = crypto.randomInt(100, 1000);
  const b = crypto.randomInt(100, 1000);
  return `${a}-${b}`;
}

function classifyJoinCode(rawCode = '') {
  const clean = String(rawCode || '').trim();
  if (!clean) return 'none';
  if (/^inv_[a-zA-Z0-9_-]{8,}$/i.test(clean)) return 'invite';
  const digits = clean.replace(/[\s-]+/g, '');
  if (/^\d{4,8}$/.test(digits)) return 'pair_code';
  return 'token';
}

function stripJoinEndpointPath(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `http://${s}`;
    const u = new URL(withProto);
    const cleanedPath = u.pathname.replace(/\/(?:join(?:\.sh|\.ps1)?|index\.html)?\/?$/i, '');
    return cleanedPath && cleanedPath !== '/' ? `${u.origin}${cleanedPath}` : u.origin;
  } catch {
    return s.replace(/\/(?:join(?:\.sh|\.ps1)?)\/?$/i, '');
  }
}

/**
 * Smart parser for ANY Swarm join input a user pastes:
 * - Bare IP / IP:port / custom domain (e.g. "192.168.1.100", "hub.example.com")
 * - Web join link ("https://host/join?invite=inv_xxx")
 * - Deep link ("tunlink://join?lan=http://...&pub=https://...&tok=inv_xxx")
 * - 1-line CLI command ('curl -sSL "https://host/join.sh?invite=inv_xxx" | bash' or 'irm ...')
 */
export function parseSwarmJoinInput(rawInput = '', rawCode = '') {
  const text = String(rawInput || '').trim();
  let code = String(rawCode || '').trim();
  const candidates = [];

  const pushUnique = (u) => {
    const cleaned = stripJoinEndpointPath(u);
    if (cleaned && !candidates.includes(cleaned)) candidates.push(cleaned);
  };

  if (text) {
    // 1. Check for tunlink://join deep link anywhere inside the pasted text
    const deepMatch = text.match(/tunlink:\/\/join\?[^\s"'<>]+/i);
    if (deepMatch) {
      try {
        const parsed = new URL(deepMatch[0]);
        const lan = parsed.searchParams.get('lan') || '';
        const ts = parsed.searchParams.get('ts') || '';
        const pub = parsed.searchParams.get('pub') || '';
        const tok = parsed.searchParams.get('tok') || parsed.searchParams.get('invite') || parsed.searchParams.get('code') || '';
        if (lan) pushUnique(lan);
        if (ts) pushUnique(ts);
        if (pub) pushUnique(pub);
        if (!code && tok) code = tok.trim();
      } catch {}
    }

    // 2. Check for HTTP(S) URL inside CLI commands (curl/irm) or bare web join links
    if (candidates.length === 0) {
      const httpMatch = text.match(/https?:\/\/[^\s"'|;&<>]+/i);
      if (httpMatch) {
        try {
          const u = new URL(httpMatch[0]);
          const qCode = u.searchParams.get('invite') || u.searchParams.get('tok') || u.searchParams.get('token') || u.searchParams.get('code') || '';
          if (!code && qCode) code = qCode.trim();
          pushUnique(`${u.origin}${u.pathname}`);
        } catch {
          pushUnique(httpMatch[0]);
        }
      }
    }

    // 3. Fallback: bare IP, IP:port, or domain name
    if (candidates.length === 0) {
      const token = text.split(/\s+/)[0].replace(/^["']|["']$/g, '');
      if (token) {
        const isBareIpOrLocal = /^(localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/.*)?$/i.test(token);
        if (isBareIpOrLocal) {
          pushUnique(/:\d+/.test(token) ? `http://${token}` : `http://${token}:48788`);
        } else {
          pushUnique(/^https?:\/\//i.test(token) ? token : `https://${token}`);
        }
      }
    }
  }

  return {
    hubUrl: candidates[0] || '',
    fallbackUrls: candidates.slice(1),
    code,
    codeKind: classifyJoinCode(code)
  };
}

export class PairingManager {
  constructor() {
    this.storePath = path.join(DATA_DIR, 'pairing.pending.json');
    this.outgoing = new Map();
    this.incoming = new Map();
    this.joinOutgoing = new Map();
    this.joinIncoming = new Map();
    this.invites = new Map(); // token -> { token, label, multiUse, maxUses, usedCount, createdAt, expiresAt }
    this.rateLimits = new Map();
    this.load();
  }

  load() {
    let rawText = '';
    try {
      rawText = fs.readFileSync(this.storePath, 'utf8');
    } catch {
      return;
    }
    try {
      const raw = JSON.parse(rawText);
      const now = Date.now();
      const isFreshReq = (item) => {
        const ts = Number(item?.createdAt);
        return Boolean(item?.reqId) && Number.isFinite(ts) && now - ts <= REQUEST_TTL_MS;
      };
      for (const item of raw?.outgoing || []) {
        if (isFreshReq(item)) this.outgoing.set(item.reqId, item);
      }
      for (const item of raw?.incoming || []) {
        if (isFreshReq(item)) this.incoming.set(item.reqId, item);
      }
      for (const item of raw?.joinOutgoing || []) {
        if (isFreshReq(item)) this.joinOutgoing.set(item.reqId, item);
      }
      for (const item of raw?.joinIncoming || []) {
        if (isFreshReq(item)) this.joinIncoming.set(item.reqId, item);
      }
      for (const inv of raw?.invites || []) {
        const exp = Number(inv?.expiresAt);
        if (inv?.token && Number.isFinite(exp) && exp > now) {
          this.invites.set(inv.token, inv);
        }
      }
    } catch {
      // ignore corrupted pending store
    }
  }

  persist() {
    try {
      ensureDataDir();
      atomicWriteFileSync(
        this.storePath,
        JSON.stringify(
          {
            outgoing: Array.from(this.outgoing.values()),
            incoming: Array.from(this.incoming.values()),
            joinOutgoing: Array.from(this.joinOutgoing.values()),
            joinIncoming: Array.from(this.joinIncoming.values()),
            invites: Array.from(this.invites.values())
          },
          null,
          2
        ),
        { encoding: 'utf8', mode: 0o600 }
      );
    } catch {
      // ignore write errors
    }
  }

  prune() {
    const now = Date.now();
    let changed = false;
    const isExpiredReq = (item) => {
      const ts = Number(item?.createdAt);
      return !Number.isFinite(ts) || now - ts > REQUEST_TTL_MS;
    };
    for (const [id, item] of this.outgoing.entries()) {
      if (isExpiredReq(item)) {
        this.outgoing.delete(id);
        changed = true;
      }
    }
    for (const [id, item] of this.incoming.entries()) {
      if (isExpiredReq(item)) {
        this.incoming.delete(id);
        changed = true;
      }
    }
    for (const [id, item] of this.joinOutgoing.entries()) {
      if (isExpiredReq(item)) {
        this.joinOutgoing.delete(id);
        changed = true;
      }
    }
    for (const [id, item] of this.joinIncoming.entries()) {
      if (isExpiredReq(item)) {
        this.joinIncoming.delete(id);
        changed = true;
      }
    }
    for (const [tok, inv] of this.invites.entries()) {
      const exp = Number(inv?.expiresAt);
      if (!Number.isFinite(exp) || now > exp || (!inv?.multiUse && inv?.usedCount >= inv?.maxUses)) {
        this.invites.delete(tok);
        changed = true;
      }
    }
    for (const [ip, rec] of this.rateLimits.entries()) {
      const resetAt = Number(rec?.resetAt);
      if (!Number.isFinite(resetAt) || now > resetAt) this.rateLimits.delete(ip);
    }
    if (changed) this.persist();
  }

  createInvite({ ttlMinutes = 1440, multiUse = true, maxUses = 25, label = '' } = {}) {
    this.prune();
    const ttlMs = Math.max(1, Math.min(10080, Number(ttlMinutes) || 1440)) * 60 * 1000;
    const token = `inv_${crypto.randomBytes(16).toString('hex')}`;
    const now = Date.now();
    const isMulti = multiUse !== false;
    const record = {
      token,
      label: String(label || '').trim().slice(0, 60),
      multiUse: isMulti,
      maxUses: isMulti ? Math.max(2, Math.min(100, Number(maxUses) || 25)) : 1,
      usedCount: 0,
      createdAt: now,
      expiresAt: now + ttlMs
    };
    this.invites.set(token, record);
    this.persist();
    return record;
  }

  consumeInvite(rawToken) {
    this.prune();
    const tok = String(rawToken || '').trim();
    if (!tok) return { ok: false, error: 'Thiếu mã mời kết nối.' };
    const inv = this.invites.get(tok);
    if (!inv) return { ok: false, error: 'Mã QR / Link kết nối không tồn tại hoặc đã hết hạn.' };
    if (Date.now() > inv.expiresAt) {
      this.invites.delete(tok);
      this.persist();
      return { ok: false, error: 'Mã QR / Link kết nối đã hết hạn.' };
    }
    if (inv.usedCount >= inv.maxUses) {
      this.invites.delete(tok);
      this.persist();
      return { ok: false, error: 'Mã QR / Link kết nối đã đạt giới hạn lượt sử dụng.' };
    }
    inv.usedCount += 1;
    if (!inv.multiUse && inv.usedCount >= inv.maxUses) {
      this.invites.delete(tok);
    }
    this.persist();
    return { ok: true, invite: inv };
  }

  listInvites() {
    this.prune();
    return Array.from(this.invites.values()).map((inv) => ({
      token: inv.token,
      label: inv.label,
      multiUse: inv.multiUse,
      maxUses: inv.maxUses,
      usedCount: inv.usedCount,
      createdAt: new Date(inv.createdAt).toISOString(),
      expiresAt: new Date(inv.expiresAt).toISOString()
    }));
  }

  revokeInvite(token) {
    if (this.invites.delete(String(token || '').trim())) {
      this.persist();
      return true;
    }
    return false;
  }

  checkRateLimit(rawIp) {
    this.prune();
    const ip = normalizeIp(rawIp);
    const rec = this.rateLimits.get(ip);
    if (!rec) return { allowed: true };
    if (rec.count >= MAX_FAILS_PER_WINDOW) {
      const retrySec = Math.max(1, Math.ceil((rec.resetAt - Date.now()) / 1000));
      return { allowed: false, retrySec };
    }
    return { allowed: true };
  }

  recordFailure(rawIp) {
    const ip = normalizeIp(rawIp);
    const now = Date.now();
    const rec = this.rateLimits.get(ip);
    if (!rec || now > rec.resetAt) {
      this.rateLimits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    } else {
      rec.count += 1;
    }
  }

  clearFailures(rawIp) {
    this.rateLimits.delete(normalizeIp(rawIp));
  }

  createOutgoing({ targetNodeId, targetNodeName, targetUrl, targetLanUrl = '', targetRemoteUrl = '', asMemberSwarm = false, hubSwarmName = '' }) {
    this.prune();
    for (const [id, item] of this.outgoing.entries()) {
      if (item.targetNodeId === targetNodeId) this.outgoing.delete(id);
    }
    const reqId = `pair-${crypto.randomBytes(8).toString('hex')}`;
    const halfSecretA = crypto.randomBytes(32).toString('hex');
    const record = {
      reqId,
      targetNodeId,
      targetNodeName: targetNodeName || targetNodeId,
      targetUrl,
      targetLanUrl,
      targetRemoteUrl,
      asMemberSwarm: Boolean(asMemberSwarm),
      hubSwarmName: String(hubSwarmName || ''),
      halfSecretA,
      createdAt: Date.now()
    };
    this.outgoing.set(reqId, record);
    this.persist();
    return record;
  }

  getOutgoing(reqId) {
    this.prune();
    return this.outgoing.get(reqId) || null;
  }

  findOutgoingByTarget(targetNodeId) {
    this.prune();
    for (const item of this.outgoing.values()) {
      if (item.targetNodeId === targetNodeId) return item;
    }
    return null;
  }

  getAllOutgoing() {
    this.prune();
    return Array.from(this.outgoing.values());
  }

  deleteOutgoing(reqId) {
    if (this.outgoing.delete(reqId)) this.persist();
  }

  addIncoming({ reqId, fromNodeId, fromNodeName, fromPlatform, fromUrl, fromLanUrl = '', fromRemoteUrl = '', halfSecretA }) {
    this.prune();
    for (const [id, item] of this.incoming.entries()) {
      if (item.fromNodeId === fromNodeId) this.incoming.delete(id);
    }
    const record = {
      reqId,
      fromNodeId,
      fromNodeName: fromNodeName || fromNodeId,
      fromPlatform: fromPlatform || 'unknown',
      fromUrl: fromUrl || '',
      fromLanUrl,
      fromRemoteUrl,
      halfSecretA,
      approval: null,
      lastError: null,
      createdAt: Date.now()
    };
    this.incoming.set(reqId, record);
    this.persist();
    return record;
  }

  getIncoming(reqId) {
    this.prune();
    return this.incoming.get(reqId) || null;
  }

  findIncomingBySender(fromNodeId) {
    this.prune();
    for (const item of this.incoming.values()) {
      if (item.fromNodeId === fromNodeId) return item;
    }
    return null;
  }

  deleteIncoming(reqId) {
    if (this.incoming.delete(reqId)) this.persist();
  }

  createJoinOutgoing({ hubNodeId, hubNodeName, hubUrl }) {
    this.prune();
    for (const [id, item] of this.joinOutgoing.entries()) {
      if (item.hubNodeId === hubNodeId) this.joinOutgoing.delete(id);
    }
    const reqId = `join-${crypto.randomBytes(8).toString('hex')}`;
    const halfSecretA = crypto.randomBytes(32).toString('hex');
    const verificationCode = generateVerificationCode();
    const record = {
      reqId,
      hubNodeId,
      hubNodeName: hubNodeName || hubNodeId,
      hubUrl,
      halfSecretA,
      verificationCode,
      status: 'pending',
      error: null,
      createdAt: Date.now()
    };
    this.joinOutgoing.set(reqId, record);
    this.persist();
    return record;
  }

  getJoinOutgoing(reqId) {
    this.prune();
    return this.joinOutgoing.get(reqId) || null;
  }

  findJoinOutgoingByHub(hubNodeId) {
    this.prune();
    for (const item of this.joinOutgoing.values()) {
      if (item.hubNodeId === hubNodeId) return item;
    }
    return null;
  }

  getAllJoinOutgoing() {
    this.prune();
    return Array.from(this.joinOutgoing.values());
  }

  deleteJoinOutgoing(reqId) {
    if (this.joinOutgoing.delete(reqId)) this.persist();
  }

  addJoinIncoming({ reqId, fromNodeId, fromNodeName, fromPlatform, fromUrl, fromLanUrl = '', fromRemoteUrl = '', halfSecretA, verificationCode = '' }) {
    this.prune();
    for (const [id, item] of this.joinIncoming.entries()) {
      if (item.fromNodeId === fromNodeId) this.joinIncoming.delete(id);
    }
    const record = {
      reqId,
      fromNodeId,
      fromNodeName: fromNodeName || fromNodeId,
      fromPlatform: fromPlatform || 'unknown',
      fromUrl: fromUrl || '',
      fromLanUrl,
      fromRemoteUrl,
      halfSecretA,
      verificationCode: verificationCode || generateVerificationCode(),
      approval: null,
      rejected: false,
      lastError: null,
      createdAt: Date.now()
    };
    this.joinIncoming.set(reqId, record);
    this.persist();
    return record;
  }

  getJoinIncoming(reqId) {
    this.prune();
    return this.joinIncoming.get(reqId) || null;
  }

  findJoinIncomingBySender(fromNodeId) {
    this.prune();
    for (const item of this.joinIncoming.values()) {
      if (item.fromNodeId === fromNodeId) return item;
    }
    return null;
  }

  deleteJoinIncoming(reqId) {
    if (this.joinIncoming.delete(reqId)) this.persist();
  }

  clearNodeRequests(nodeId) {
    let changed = false;
    for (const [id, item] of this.outgoing.entries()) {
      if (item.targetNodeId === nodeId) { this.outgoing.delete(id); changed = true; }
    }
    for (const [id, item] of this.incoming.entries()) {
      if (item.fromNodeId === nodeId) { this.incoming.delete(id); changed = true; }
    }
    for (const [id, item] of this.joinOutgoing.entries()) {
      if (item.hubNodeId === nodeId) { this.joinOutgoing.delete(id); changed = true; }
    }
    for (const [id, item] of this.joinIncoming.entries()) {
      if (item.fromNodeId === nodeId) { this.joinIncoming.delete(id); changed = true; }
    }
    if (changed) this.persist();
  }

  getPublicPending() {
    this.prune();
    return {
      incoming: Array.from(this.incoming.values()).map((r) => ({
        reqId: r.reqId,
        fromNodeId: r.fromNodeId,
        fromNodeName: r.fromNodeName,
        fromPlatform: r.fromPlatform,
        fromUrl: r.fromUrl || r.fromRemoteUrl || r.fromLanUrl || 'NAT / Remote',
        waitingClaim: Boolean(r.approval),
        lastError: r.lastError || null,
        createdAt: new Date(r.createdAt).toISOString()
      })),
      outgoing: Array.from(this.outgoing.values()).map((r) => ({
        reqId: r.reqId,
        targetNodeId: r.targetNodeId,
        targetNodeName: r.targetNodeName,
        targetUrl: r.targetUrl,
        createdAt: new Date(r.createdAt).toISOString()
      })),
      joinIncoming: Array.from(this.joinIncoming.values())
        .filter((r) => !r.rejected)
        .map((r) => ({
          reqId: r.reqId,
          fromNodeId: r.fromNodeId,
          fromNodeName: r.fromNodeName,
          fromPlatform: r.fromPlatform,
          fromUrl: r.fromUrl || r.fromRemoteUrl || r.fromLanUrl || 'NAT / Remote',
          verificationCode: r.verificationCode,
          waitingClaim: Boolean(r.approval),
          lastError: r.lastError || null,
          createdAt: new Date(r.createdAt).toISOString()
        })),
      joinOutgoing: Array.from(this.joinOutgoing.values()).map((r) => ({
        reqId: r.reqId,
        hubNodeId: r.hubNodeId,
        hubNodeName: r.hubNodeName,
        hubUrl: r.hubUrl,
        verificationCode: r.verificationCode,
        status: r.status || 'pending',
        error: r.error || null,
        createdAt: new Date(r.createdAt).toISOString()
      }))
    };
  }
}
