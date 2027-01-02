/**
 * Async engine operation queue with Idempotency-Key deduplication
 * and strict per-node serialization (max 1 concurrent engine op per nodeId).
 */
import crypto from 'node:crypto';
import { redactAuthHeaders } from './engine-policy.mjs';

function toPublicOp(rec) {
  if (!rec) return null;
  return {
    op_id: rec.op_id,
    node_id: rec.node_id,
    op_type: rec.op_type,
    status: rec.status,
    idempotency_key: rec.idempotency_key || '',
    created_at: rec.created_at,
    started_at: rec.started_at,
    finished_at: rec.finished_at,
    result: rec.result,
    error: rec.error,
    code: rec.code
  };
}

function sanitizeOpResult(value) {
  if (value === null || value === undefined) return null;
  try {
    const raw = JSON.stringify(value, (k, v) => {
      if (/^(api[-_]?key|authorization|secret|token|password)$/i.test(k)) return undefined;
      if (typeof v === 'string') return redactAuthHeaders(v);
      return v;
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function createEngineOpQueue({ maxHistory = 200 } = {}) {
  const ops = new Map();
  const idempIndex = new Map();
  const tails = new Map();
  const order = [];

  const pruneHistory = () => {
    const cap = Math.max(10, Number(maxHistory) || 200);
    while (order.length > cap) {
      const oldestId = order.shift();
      const oldest = ops.get(oldestId);
      if (oldest && (oldest.status === 'queued' || oldest.status === 'running')) {
        order.push(oldestId);
        break;
      }
      if (oldest?.idempotency_key) {
        idempIndex.delete(`${oldest.node_id}:${oldest.op_type}:${oldest.idempotency_key}`);
      }
      ops.delete(oldestId);
    }
  };

  const enqueue = (operation) => {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
      throw new TypeError('Thiếu nodeId khi xếp hàng engine op.');
    }
    const { nodeId, opType, idempotencyKey = '', payload = {}, runFn } = operation;
    const nid = String(nodeId || '').trim();
    const otype = String(opType || 'unknown').trim();
    const ikey = String(idempotencyKey || '').trim().slice(0, 128);
    if (!nid) throw new Error('Thiếu nodeId khi xếp hàng engine op.');
    if (typeof runFn !== 'function') throw new Error('Thiếu runFn khi xếp hàng engine op.');

    const compositeKey = ikey ? `${nid}:${otype}:${ikey}` : '';
    if (compositeKey && idempIndex.has(compositeKey)) {
      const existing = ops.get(idempIndex.get(compositeKey));
      if (existing) return { ...toPublicOp(existing), deduplicated: true };
    }

    const op_id = `op-${crypto.randomBytes(6).toString('hex')}`;
    const rec = {
      op_id,
      node_id: nid,
      op_type: otype,
      status: 'queued',
      idempotency_key: ikey,
      payload: sanitizeOpResult(payload),
      created_at: new Date().toISOString(),
      started_at: null,
      finished_at: null,
      result: null,
      error: null,
      code: null
    };

    ops.set(op_id, rec);
    order.push(op_id);
    if (compositeKey) idempIndex.set(compositeKey, op_id);
    pruneHistory();

    const prevTail = tails.get(nid) || Promise.resolve();
    const nextTail = prevTail
      .catch(() => {})
      .then(async () => {
        rec.status = 'running';
        rec.started_at = new Date().toISOString();
        try {
          const out = await runFn();
          const sanitized = sanitizeOpResult(out);
          rec.finished_at = new Date().toISOString();
          rec.result = sanitized;
          if (out && out.ok === false) {
            rec.status = 'failed';
            rec.error = redactAuthHeaders(String(out.error || 'Operation failed'));
            rec.code = out.code || null;
          } else {
            rec.status = 'succeeded';
            rec.error = null;
            rec.code = null;
          }
        } catch (err) {
          rec.finished_at = new Date().toISOString();
          rec.status = 'failed';
          rec.error = redactAuthHeaders(String(err?.message || 'Operation error'));
          rec.code = err?.code || null;
        }
      })
      .finally(() => {
        if (tails.get(nid) === nextTail) tails.delete(nid);
      });
    tails.set(nid, nextTail);

    return { ...toPublicOp(rec), deduplicated: false };
  };

  const getOp = (opId, nodeId = '') => {
    const rec = ops.get(String(opId || '').trim());
    if (!rec) return null;
    if (nodeId && rec.node_id !== String(nodeId).trim()) return null;
    return toPublicOp(rec);
  };

  const listOps = (nodeId = '', limit = 30) => {
    const nid = String(nodeId || '').trim();
    const cap = Math.max(1, Math.min(200, Number(limit) || 30));
    const matched = [];
    for (let i = order.length - 1; i >= 0 && matched.length < cap; i -= 1) {
      const rec = ops.get(order[i]);
      if (!rec) continue;
      if (nid && rec.node_id !== nid) continue;
      matched.push(toPublicOp(rec));
    }
    return matched;
  };

  return { enqueue, getOp, listOps };
}
