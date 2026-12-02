import crypto from 'node:crypto';

const REQUEST_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RATE_WINDOW_MS = 5 * 60 * 1000;  // 5 minutes
const MAX_FAILS_PER_WINDOW = 5;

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

export class PairingManager {
  constructor() {
    this.outgoing = new Map(); // reqId -> { reqId, targetNodeId, targetNodeName, targetIp, targetPort, halfSecretA, createdAt }
    this.incoming = new Map(); // reqId -> { reqId, fromNodeId, fromNodeName, fromPlatform, fromIp, fromPort, halfSecretA, createdAt }
    this.rateLimits = new Map(); // ip -> { count, resetAt }
  }

  prune() {
    const now = Date.now();
    for (const [id, item] of this.outgoing.entries()) {
      if (now - item.createdAt > REQUEST_TTL_MS) this.outgoing.delete(id);
    }
    for (const [id, item] of this.incoming.entries()) {
      if (now - item.createdAt > REQUEST_TTL_MS) this.incoming.delete(id);
    }
    for (const [ip, rec] of this.rateLimits.entries()) {
      if (now > rec.resetAt) this.rateLimits.delete(ip);
    }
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

  createOutgoing({ targetNodeId, targetNodeName, targetIp, targetPort }) {
    this.prune();
    // Replace any previous outgoing request to the same target
    for (const [id, item] of this.outgoing.entries()) {
      if (item.targetNodeId === targetNodeId) this.outgoing.delete(id);
    }
    const reqId = `pair-${crypto.randomBytes(8).toString('hex')}`;
    const halfSecretA = crypto.randomBytes(32).toString('hex');
    const record = {
      reqId,
      targetNodeId,
      targetNodeName: targetNodeName || targetNodeId,
      targetIp,
      targetPort: Number(targetPort) || 48788,
      halfSecretA,
      createdAt: Date.now()
    };
    this.outgoing.set(reqId, record);
    return record;
  }

  getOutgoing(reqId) {
    this.prune();
    return this.outgoing.get(reqId) || null;
  }

  deleteOutgoing(reqId) {
    this.outgoing.delete(reqId);
  }

  addIncoming({ reqId, fromNodeId, fromNodeName, fromPlatform, fromIp, fromPort, halfSecretA }) {
    this.prune();
    // Replace any previous incoming request from the same node
    for (const [id, item] of this.incoming.entries()) {
      if (item.fromNodeId === fromNodeId) this.incoming.delete(id);
    }
    const record = {
      reqId,
      fromNodeId,
      fromNodeName: fromNodeName || fromNodeId,
      fromPlatform: fromPlatform || 'unknown',
      fromIp,
      fromPort: Number(fromPort) || 48788,
      halfSecretA,
      createdAt: Date.now()
    };
    this.incoming.set(reqId, record);
    return record;
  }

  getIncoming(reqId) {
    this.prune();
    return this.incoming.get(reqId) || null;
  }

  deleteIncoming(reqId) {
    this.incoming.delete(reqId);
  }

  clearNodeRequests(nodeId) {
    for (const [id, item] of this.outgoing.entries()) {
      if (item.targetNodeId === nodeId) this.outgoing.delete(id);
    }
    for (const [id, item] of this.incoming.entries()) {
      if (item.fromNodeId === nodeId) this.incoming.delete(id);
    }
  }

  getPublicPending() {
    this.prune();
    return {
      incoming: Array.from(this.incoming.values()).map((r) => ({
        reqId: r.reqId,
        fromNodeId: r.fromNodeId,
        fromNodeName: r.fromNodeName,
        fromPlatform: r.fromPlatform,
        fromIp: r.fromIp,
        fromPort: r.fromPort,
        createdAt: new Date(r.createdAt).toISOString()
      })),
      outgoing: Array.from(this.outgoing.values()).map((r) => ({
        reqId: r.reqId,
        targetNodeId: r.targetNodeId,
        targetNodeName: r.targetNodeName,
        targetIp: r.targetIp,
        targetPort: r.targetPort,
        createdAt: new Date(r.createdAt).toISOString()
      }))
    };
  }
}
