// TunLink PoUW - Task Provenance & Reward Pool Conservation Guard.
// Enforces root_task_id lineage, origin rules, max depth/fanout, TTL expiry,
// strict creator != worker separation, and gateway Ed25519 / HMAC-SHA256 signatures.

import crypto from 'node:crypto';
import {
  canonicalJson,
  sha256Hex,
  signPayload,
  verifyPayloadSignature
} from './crypto-wallet.mjs';

export const ORIGIN_TYPES = Object.freeze(['HUMAN', 'EXTERNAL_API', 'AGENT_INTERNAL']);
export const ROOT_ALLOWED_ORIGINS = Object.freeze(['HUMAN', 'EXTERNAL_API']);
export const MAX_DEPTH_CAP = 2;
export const MAX_FANOUT_CAP = 5;
export const DEFAULT_TTL_SECONDS = 3600;
export const MAX_TTL_SECONDS = 7 * 24 * 3600;

export function provenanceSigningBody(envelope) {
  return {
    purpose: 'TUNLINK_POUW_TASK_PROVENANCE',
    task_id: String(envelope?.task_id || ''),
    root_task_id: String(envelope?.root_task_id || ''),
    parent_id: envelope?.parent_id ?? null,
    origin_type: String(envelope?.origin_type || ''),
    owner_id: String(envelope?.owner_id || ''),
    creator_id: String(envelope?.creator_id || ''),
    depth: Number(envelope?.depth ?? 0),
    max_depth: Number(envelope?.max_depth ?? MAX_DEPTH_CAP),
    max_fanout: Number(envelope?.max_fanout ?? MAX_FANOUT_CAP),
    reward_pool: Number(envelope?.reward_pool ?? 0),
    allocated_reward: Number(envelope?.allocated_reward ?? 0),
    ttl_seconds: Number(envelope?.ttl_seconds ?? DEFAULT_TTL_SECONDS),
    created_at: Number(envelope?.created_at ?? 0)
  };
}

function hmacSignHex(secret, body) {
  return crypto
    .createHmac('sha256', String(secret))
    .update(canonicalJson(body), 'utf8')
    .digest('hex');
}

function timingSafeHexEqual(a, b) {
  const sA = String(a || '').trim();
  const sB = String(b || '').trim();
  if (!sA || !sB || sA.length !== sB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sA, 'utf8'), Buffer.from(sB, 'utf8'));
  } catch {
    return false;
  }
}

export function signGatewayEnvelope(envelope, { wallet = null, hmacSecret = '', scheme = '' } = {}) {
  const body = provenanceSigningBody(envelope);
  const chosen = (scheme || (wallet?.privateKeyPem ? 'ed25519' : hmacSecret ? 'hmac-sha256' : '')).toLowerCase();
  if (chosen === 'ed25519') {
    if (!wallet?.privateKeyPem) {
      throw new Error('Ed25519 gateway signing requires a wallet with privateKeyPem.');
    }
    return {
      scheme: 'ed25519',
      signer: String(wallet.walletAddress || ''),
      publicKey: String(wallet.publicKeyPem || ''),
      value: signPayload(wallet.privateKeyPem, body)
    };
  }
  if (chosen === 'hmac-sha256') {
    if (!hmacSecret || String(hmacSecret).length < 16) {
      throw new Error('HMAC gateway signing requires hmacSecret (min 16 chars).');
    }
    return {
      scheme: 'hmac-sha256',
      keyId: sha256Hex(String(hmacSecret)).slice(0, 12),
      value: hmacSignHex(hmacSecret, body)
    };
  }
  throw new Error('Unsupported or missing gateway signing credentials (ed25519 wallet or hmacSecret).');
}

export function verifyGatewaySignature(envelope, { gatewayPublicKey = '', hmacSecret = '' } = {}) {
  const sig = envelope?.gateway_sig;
  if (!sig || typeof sig !== 'object' || !sig.scheme || !sig.value) {
    return { ok: false, code: 'MISSING_GATEWAY_SIG', error: 'Thiếu chữ ký gateway_sig.' };
  }
  const body = provenanceSigningBody(envelope);
  const scheme = String(sig.scheme).toLowerCase();

  if (scheme === 'ed25519') {
    const pubKey = String(gatewayPublicKey || sig.publicKey || '');
    if (!pubKey) {
      return { ok: false, code: 'INVALID_GATEWAY_SIG', error: 'Thiếu public key để xác minh Ed25519 gateway_sig.' };
    }
    // Never trust an arbitrary embedded key if caller pinned gatewayPublicKey.
    if (gatewayPublicKey && sig.publicKey && sig.publicKey !== gatewayPublicKey) {
      return { ok: false, code: 'INVALID_GATEWAY_SIG', error: 'Public key trong gateway_sig không khớp gateway đã ghim.' };
    }
    try {
      const ok = verifyPayloadSignature(pubKey, body, String(sig.value));
      return ok
        ? { ok: true, scheme: 'ed25519' }
        : { ok: false, code: 'INVALID_GATEWAY_SIG', error: 'Chữ ký Ed25519 gateway_sig không hợp lệ.' };
    } catch {
      return { ok: false, code: 'INVALID_GATEWAY_SIG', error: 'Lỗi xác minh chữ ký Ed25519 gateway_sig.' };
    }
  }

  if (scheme === 'hmac-sha256') {
    if (!hmacSecret) {
      return { ok: false, code: 'INVALID_GATEWAY_SIG', error: 'Thiếu hmacSecret để xác minh HMAC gateway_sig.' };
    }
    const expected = hmacSignHex(hmacSecret, body);
    return timingSafeHexEqual(sig.value, expected)
      ? { ok: true, scheme: 'hmac-sha256' }
      : { ok: false, code: 'INVALID_GATEWAY_SIG', error: 'Chữ ký HMAC gateway_sig không hợp lệ.' };
  }

  return { ok: false, code: 'INVALID_GATEWAY_SIG', error: `Scheme gateway_sig không được hỗ trợ: ${scheme}.` };
}

function clampPositiveInt(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.floor(n);
}

export function createRootTaskEnvelope({
  task_id,
  origin_type = 'HUMAN',
  owner_id,
  creator_id,
  worker_id = null,
  reward_pool = 0,
  max_depth = MAX_DEPTH_CAP,
  max_fanout = MAX_FANOUT_CAP,
  ttl_seconds = DEFAULT_TTL_SECONDS,
  created_at = Date.now(),
  wallet = null,
  hmacSecret = '',
  scheme = ''
} = {}) {
  const id = String(task_id || `task_${crypto.randomBytes(8).toString('hex')}`).trim();
  const origin = String(origin_type || '').trim().toUpperCase();
  const env = {
    task_id: id,
    root_task_id: id,
    parent_id: null,
    origin_type: origin,
    owner_id: String(owner_id || creator_id || '').trim(),
    creator_id: String(creator_id || owner_id || '').trim(),
    worker_id: worker_id ? String(worker_id).trim() : null,
    depth: 0,
    max_depth: clampPositiveInt(max_depth, MAX_DEPTH_CAP),
    max_fanout: clampPositiveInt(max_fanout, MAX_FANOUT_CAP),
    reward_pool: clampPositiveInt(reward_pool, 0),
    allocated_reward: 0,
    ttl_seconds: clampPositiveInt(ttl_seconds, DEFAULT_TTL_SECONDS),
    created_at: Number(created_at),
    gateway_sig: null
  };
  if (wallet || hmacSecret) {
    env.gateway_sig = signGatewayEnvelope(env, { wallet, hmacSecret, scheme });
  }
  return env;
}

export function createSubtaskEnvelope(
  parentEnvelope,
  {
    task_id,
    creator_id,
    worker_id = null,
    allocated_reward = 0,
    ttl_seconds = null,
    created_at = Date.now(),
    wallet = null,
    hmacSecret = '',
    scheme = ''
  } = {}
) {
  if (!parentEnvelope || typeof parentEnvelope !== 'object') {
    throw new Error('createSubtaskEnvelope requires a parent envelope.');
  }
  const id = String(task_id || `sub_${crypto.randomBytes(8).toString('hex')}`).trim();
  const env = {
    task_id: id,
    root_task_id: String(parentEnvelope.root_task_id || parentEnvelope.task_id || '').trim(),
    parent_id: String(parentEnvelope.task_id || '').trim(),
    origin_type: 'AGENT_INTERNAL',
    owner_id: String(parentEnvelope.owner_id || '').trim(),
    creator_id: String(creator_id || '').trim(),
    worker_id: worker_id ? String(worker_id).trim() : null,
    depth: Number(parentEnvelope.depth || 0) + 1,
    max_depth: clampPositiveInt(parentEnvelope.max_depth, MAX_DEPTH_CAP),
    max_fanout: clampPositiveInt(parentEnvelope.max_fanout, MAX_FANOUT_CAP),
    reward_pool: 0, // AGENT_INTERNAL subtasks may NEVER open a new reward_pool
    allocated_reward: clampPositiveInt(allocated_reward, 0),
    ttl_seconds: clampPositiveInt(ttl_seconds ?? parentEnvelope.ttl_seconds, DEFAULT_TTL_SECONDS),
    created_at: Number(created_at),
    gateway_sig: null
  };
  if (wallet || hmacSecret) {
    env.gateway_sig = signGatewayEnvelope(env, { wallet, hmacSecret, scheme });
  }
  return env;
}

export function validateTaskProvenance(
  envelope,
  {
    nowMs = Date.now(),
    gatewayPublicKey = '',
    hmacSecret = '',
    expectedWorkerId = '',
    requireSignature = true
  } = {}
) {
  if (!envelope || typeof envelope !== 'object') {
    return { ok: false, code: 'INVALID_ENVELOPE', error: 'Thiếu provenance envelope.' };
  }
  const taskId = String(envelope.task_id || '').trim();
  const rootId = String(envelope.root_task_id || '').trim();
  const origin = String(envelope.origin_type || '').trim().toUpperCase();
  const ownerId = String(envelope.owner_id || '').trim();
  const creatorId = String(envelope.creator_id || '').trim();
  const workerId = String(expectedWorkerId || envelope.worker_id || '').trim();
  const depth = Number(envelope.depth);
  const maxDepth = Number(envelope.max_depth);
  const maxFanout = Number(envelope.max_fanout);
  const rewardPool = Number(envelope.reward_pool ?? 0);
  const allocatedReward = Number(envelope.allocated_reward ?? 0);
  const ttlSeconds = Number(envelope.ttl_seconds);
  const createdAt = Number(envelope.created_at);

  if (!taskId || !rootId) {
    return { ok: false, code: 'INVALID_TASK_IDS', error: 'Thiếu task_id hoặc root_task_id.' };
  }
  if (!ORIGIN_TYPES.includes(origin)) {
    return { ok: false, code: 'INVALID_ORIGIN_TYPE', error: `origin_type không hợp lệ: ${origin}.` };
  }
  if (!ownerId || !creatorId) {
    return { ok: false, code: 'MISSING_IDENTITY', error: 'Thiếu owner_id hoặc creator_id.' };
  }
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > MAX_DEPTH_CAP) {
    return { ok: false, code: 'INVALID_MAX_DEPTH', error: `max_depth phải nằm trong [0, ${MAX_DEPTH_CAP}].` };
  }
  if (!Number.isInteger(maxFanout) || maxFanout < 1 || maxFanout > MAX_FANOUT_CAP) {
    return { ok: false, code: 'INVALID_MAX_FANOUT', error: `max_fanout phải nằm trong [1, ${MAX_FANOUT_CAP}].` };
  }
  if (!Number.isInteger(depth) || depth < 0 || depth > maxDepth || depth > MAX_DEPTH_CAP) {
    return { ok: false, code: 'MAX_DEPTH_EXCEEDED', error: `Độ sâu task (${depth}) vượt quá giới hạn (${Math.min(maxDepth, MAX_DEPTH_CAP)}).` };
  }
  if (!Number.isInteger(rewardPool) || rewardPool < 0) {
    return { ok: false, code: 'INVALID_REWARD_POOL', error: 'reward_pool phải là số nguyên >= 0.' };
  }
  if (!Number.isInteger(allocatedReward) || allocatedReward < 0) {
    return { ok: false, code: 'INVALID_ALLOCATED_REWARD', error: 'allocated_reward phải là số nguyên >= 0.' };
  }
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > MAX_TTL_SECONDS) {
    return { ok: false, code: 'INVALID_TTL', error: `ttl_seconds phải nằm trong (0, ${MAX_TTL_SECONDS}].` };
  }
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
    return { ok: false, code: 'INVALID_CREATED_AT', error: 'created_at không hợp lệ.' };
  }
  if (nowMs > createdAt + ttlSeconds * 1000) {
    return { ok: false, code: 'TASK_TTL_EXPIRED', error: 'Task đã hết hạn ttl_seconds.' };
  }

  // Hard role separation: creator cannot execute its own task.
  if (workerId && creatorId === workerId) {
    return { ok: false, code: 'SELF_DEALING_FORBIDDEN', error: 'Vi phạm tách quyền cứng: creator_id === worker_id.' };
  }

  if (ROOT_ALLOWED_ORIGINS.includes(origin)) {
    if (depth !== 0 || envelope.parent_id !== null || rootId !== taskId) {
      return {
        ok: false,
        code: 'INVALID_ROOT_LINEAGE',
        error: 'Task gốc (HUMAN|EXTERNAL_API) phải có depth=0, parent_id=null và root_task_id===task_id.'
      };
    }
  } else if (origin === 'AGENT_INTERNAL') {
    if (rewardPool > 0) {
      return {
        ok: false,
        code: 'INTERNAL_MINT_FORBIDDEN',
        error: 'Task AGENT_INTERNAL không được phép mở reward_pool mới (zero minting).'
      };
    }
    if (!envelope.parent_id || depth < 1 || rootId === taskId) {
      return {
        ok: false,
        code: 'INVALID_SUBTASK_LINEAGE',
        error: 'Task AGENT_INTERNAL phải có parent_id hợp lệ, depth >= 1 và root_task_id khác task_id.'
      };
    }
  }

  if (requireSignature) {
    const sigRes = verifyGatewaySignature(envelope, { gatewayPublicKey, hmacSecret });
    if (!sigRes.ok) return sigRes;
  }

  return { ok: true, envelope };
}

export class ProvenanceRegistry {
  constructor({ gatewayPublicKey = '', hmacSecret = '', requireSignature = true, clock = () => Date.now() } = {}) {
    this.gatewayPublicKey = gatewayPublicKey;
    this.hmacSecret = hmacSecret;
    this.requireSignature = Boolean(requireSignature);
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.envelopes = new Map();
    this.rootPools = new Map(); // root_task_id -> { initial, remaining, allocated, max_depth, max_fanout, owner_id }
    this.fanoutCounts = new Map(); // parent_id -> count
  }

  registerRoot(envelope, opts = {}) {
    const check = validateTaskProvenance(envelope, {
      nowMs: opts.nowMs ?? this.clock(),
      gatewayPublicKey: opts.gatewayPublicKey ?? this.gatewayPublicKey,
      hmacSecret: opts.hmacSecret ?? this.hmacSecret,
      expectedWorkerId: opts.expectedWorkerId || '',
      requireSignature: opts.requireSignature ?? this.requireSignature
    });
    if (!check.ok) return check;
    if (!ROOT_ALLOWED_ORIGINS.includes(envelope.origin_type)) {
      return {
        ok: false,
        code: 'INTERNAL_MINT_FORBIDDEN',
        error: 'Chỉ HUMAN hoặc EXTERNAL_API mới được mở root task và reward_pool.'
      };
    }
    if (this.envelopes.has(envelope.task_id)) {
      return { ok: false, code: 'DUPLICATE_TASK_ID', error: `task_id đã tồn tại: ${envelope.task_id}.` };
    }
    this.envelopes.set(envelope.task_id, { ...envelope });
    this.rootPools.set(envelope.task_id, {
      initial: envelope.reward_pool,
      remaining: envelope.reward_pool,
      allocated: 0,
      max_depth: envelope.max_depth,
      max_fanout: envelope.max_fanout,
      owner_id: envelope.owner_id
    });
    this.fanoutCounts.set(envelope.task_id, 0);
    return { ok: true, root_task_id: envelope.task_id, remaining: envelope.reward_pool };
  }

  registerChild(envelope, opts = {}) {
    const check = validateTaskProvenance(envelope, {
      nowMs: opts.nowMs ?? this.clock(),
      gatewayPublicKey: opts.gatewayPublicKey ?? this.gatewayPublicKey,
      hmacSecret: opts.hmacSecret ?? this.hmacSecret,
      expectedWorkerId: opts.expectedWorkerId || '',
      requireSignature: opts.requireSignature ?? this.requireSignature
    });
    if (!check.ok) return check;
    if (envelope.origin_type !== 'AGENT_INTERNAL') {
      return { ok: false, code: 'INVALID_SUBTASK_ORIGIN', error: 'Subtask phải có origin_type=AGENT_INTERNAL.' };
    }
    if (this.envelopes.has(envelope.task_id)) {
      return { ok: false, code: 'DUPLICATE_TASK_ID', error: `task_id đã tồn tại: ${envelope.task_id}.` };
    }
    const parent = this.envelopes.get(envelope.parent_id);
    if (!parent) {
      return { ok: false, code: 'PARENT_NOT_FOUND', error: `Không tìm thấy parent_id: ${envelope.parent_id}.` };
    }
    const rootPool = this.rootPools.get(envelope.root_task_id);
    if (!rootPool || parent.root_task_id !== envelope.root_task_id) {
      return { ok: false, code: 'ROOT_NOT_FOUND', error: `Không tìm thấy root_task_id hợp lệ: ${envelope.root_task_id}.` };
    }
    if (envelope.depth !== parent.depth + 1) {
      return { ok: false, code: 'INVALID_DEPTH_STEP', error: `depth (${envelope.depth}) phải bằng parent.depth + 1 (${parent.depth + 1}).` };
    }
    if (envelope.depth > rootPool.max_depth || envelope.depth > MAX_DEPTH_CAP) {
      return { ok: false, code: 'MAX_DEPTH_EXCEEDED', error: `Vượt max_depth (${rootPool.max_depth}).` };
    }
    const currentFanout = this.fanoutCounts.get(parent.task_id) || 0;
    const fanoutCap = Math.min(parent.max_fanout, rootPool.max_fanout, MAX_FANOUT_CAP);
    if (currentFanout >= fanoutCap) {
      return { ok: false, code: 'MAX_FANOUT_EXCEEDED', error: `Vượt max_fanout (${fanoutCap}) cho parent ${parent.task_id}.` };
    }
    if (envelope.allocated_reward > rootPool.remaining) {
      return {
        ok: false,
        code: 'REWARD_POOL_EXHAUSTED',
        error: `Subtask xin ${envelope.allocated_reward} vượt phần dư reward_pool (${rootPool.remaining}) của root ${envelope.root_task_id}.`
      };
    }

    rootPool.remaining -= envelope.allocated_reward;
    rootPool.allocated += envelope.allocated_reward;
    this.fanoutCounts.set(parent.task_id, currentFanout + 1);
    this.fanoutCounts.set(envelope.task_id, 0);
    this.envelopes.set(envelope.task_id, { ...envelope });
    return {
      ok: true,
      task_id: envelope.task_id,
      root_task_id: envelope.root_task_id,
      parent_id: envelope.parent_id,
      allocated_reward: envelope.allocated_reward,
      remaining: rootPool.remaining
    };
  }

  get(taskId) {
    return this.envelopes.get(String(taskId || '')) || null;
  }

  getRootRemaining(rootId) {
    const pool = this.rootPools.get(String(rootId || ''));
    return pool ? pool.remaining : null;
  }

  getFanoutCount(parentId) {
    return this.fanoutCounts.get(String(parentId || '')) || 0;
  }

  summary() {
    return {
      totalTasks: this.envelopes.size,
      activeRoots: this.rootPools.size,
      maxDepthCap: MAX_DEPTH_CAP,
      maxFanoutCap: MAX_FANOUT_CAP
    };
  }
}
