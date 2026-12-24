/**
 * Gateway/Orchestrator Task Lease Manager with Fencing Tokens, 2-Phase Timeouts,
 * Step Checkpointing, Idempotency Guards, and Escrow Cleanup Hooks.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { routeTaskWithFallback } from './capability-routing.mjs';

export const DEFAULT_LEASE_CONFIG = Object.freeze({
  leaseTtlMs: 25000,
  heartbeatIntervalMs: 4000,
  pickupTimeoutMs: 45000,
  inferenceTimeoutMs: 120000,
  maxAttempts: 3,
  sweepIntervalMs: 2000
});

export const TASK_LEASE_STATES = Object.freeze({
  QUEUED: 'queued',
  LEASED: 'leased',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  FALLBACK_CLOUD: 'fallback_cloud'
});

function cloneJson(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

function sanitizeFileSegment(raw = '') {
  return String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'task';
}

export class TaskLeaseManager {
  /**
   * @param {object} options
   * @param {string} [options.dataDir]
   * @param {object} [options.config]
   * @param {Function} [options.nowFn]
   * @param {Function} [options.onNodeOffline]
   * @param {Function} [options.onLeaseExpired]
   * @param {Function} [options.onTaskRequeued]
   * @param {Function} [options.selectNodeFn]
   */
  constructor({
    dataDir = '',
    config = {},
    nowFn = () => Date.now(),
    onNodeOffline = null,
    onLeaseExpired = null,
    onTaskRequeued = null,
    selectNodeFn = null
  } = {}) {
    this.config = {
      ...DEFAULT_LEASE_CONFIG,
      ...(config && typeof config === 'object' ? config : {})
    };
    this.dataDir = String(dataDir || '').trim();
    this.checkpointDir = this.dataDir ? path.join(this.dataDir, 'task-checkpoints') : '';
    this._nowFn = nowFn;
    this._onNodeOffline = onNodeOffline;
    this._onLeaseExpired = onLeaseExpired;
    this._onTaskRequeued = onTaskRequeued;
    this._selectNodeFn = selectNodeFn;

    this.tasks = new Map();
    this.idempotencyStore = new Map(); // key -> { status, taskId, attemptId, result, sideEffectCommitted }
    this._sweeperTimer = null;
    this.stats = {
      created: 0,
      leased: 0,
      completed: 0,
      expired: 0,
      requeued: 0,
      failed: 0,
      staleDropped: 0,
      deduplicated: 0
    };
  }

  _persistCheckpoint(taskId, checkpoints) {
    if (!this.checkpointDir) return;
    try {
      fs.mkdirSync(this.checkpointDir, { recursive: true });
      const filePath = path.join(this.checkpointDir, `${sanitizeFileSegment(taskId)}.json`);
      const tmpPath = `${filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify({ taskId, checkpoints }, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch {}
  }

  _loadCheckpointFromDisk(taskId) {
    if (!this.checkpointDir) return null;
    try {
      const filePath = path.join(this.checkpointDir, `${sanitizeFileSegment(taskId)}.json`);
      if (!fs.existsSync(filePath)) return null;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed?.checkpoints) ? parsed.checkpoints : null;
    } catch {
      return null;
    }
  }

  /**
   * Create a lease-managed task with optional idempotency deduplication.
   */
  createTask(spec = {}) {
    const idempotencyKey = String(spec.idempotencyKey || '').trim();
    if (idempotencyKey && this.idempotencyStore.has(idempotencyKey)) {
      const existing = this.idempotencyStore.get(idempotencyKey);
      if (existing.status === TASK_LEASE_STATES.COMPLETED) {
        this.stats.deduplicated += 1;
        return {
          deduplicated: true,
          task: this.tasks.get(existing.taskId) || null,
          result: cloneJson(existing.result)
        };
      }
    }

    const now = this._nowFn();
    const taskId = String(spec.taskId || `ltask-${crypto.randomBytes(6).toString('hex')}`).trim();
    if (this.tasks.has(taskId)) {
      return {
        deduplicated: false,
        task: this.tasks.get(taskId),
        result: cloneJson(this.tasks.get(taskId).result)
      };
    }

    const task = {
      taskId,
      jobId: String(spec.jobId || ''),
      escrowId: String(spec.escrowId || ''),
      instruction: String(spec.instruction || ''),
      requiredCapabilities: Array.isArray(spec.requiredCapabilities) ? [...spec.requiredCapabilities] : [],
      minVramFreeGb: Number(spec.minVramFreeGb) || 0,
      requiredContext: Number(spec.requiredContext ?? spec.contextLength) || 0,
      requiredModelTier: String(spec.requiredModelTier || ''),
      needsVision: Boolean(spec.needsVision),
      requireLocal: Boolean(spec.requireLocal),
      allowCloudFallback: spec.allowCloudFallback !== false,
      queueIfNoLocal: Boolean(spec.queueIfNoLocal),
      idempotencyKey,
      sideEffect: Boolean(spec.sideEffect),
      sideEffectCommitted: false,
      maxAttempts: Math.max(1, Number(spec.maxAttempts) || this.config.maxAttempts),
      leaseTtlMs: Math.max(1000, Number(spec.leaseTtlMs) || this.config.leaseTtlMs),
      pickupTimeoutMs: Math.max(1000, Number(spec.pickupTimeoutMs) || this.config.pickupTimeoutMs),
      inferenceTimeoutMs: Math.max(1000, Number(spec.inferenceTimeoutMs) || this.config.inferenceTimeoutMs),
      currentAttemptId: 0,
      status: TASK_LEASE_STATES.QUEUED,
      lease: null,
      checkpoints: [],
      history: [],
      failedNodes: [],
      result: null,
      lastError: '',
      createdAt: now,
      updatedAt: now
    };

    this.tasks.set(taskId, task);
    this.stats.created += 1;
    return { deduplicated: false, task, result: null };
  }

  /**
   * Grant a new lease to `nodeId`, monotonically incrementing `attemptId` (fencing token).
   */
  acquireLease(taskId, nodeId, opts = {}) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    if (task.status === TASK_LEASE_STATES.COMPLETED) {
      return { ok: false, code: 'TASK_ALREADY_COMPLETED' };
    }

    if (task.sideEffect && task.idempotencyKey) {
      const idem = this.idempotencyStore.get(task.idempotencyKey);
      if (task.sideEffectCommitted || idem?.sideEffectCommitted || idem?.status === TASK_LEASE_STATES.COMPLETED) {
        return { ok: false, code: 'SIDE_EFFECT_ALREADY_COMMITTED' };
      }
    }

    const now = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : this._nowFn();
    const cleanNodeId = String(nodeId || '').trim();
    if (!cleanNodeId) return { ok: false, code: 'NODE_ID_REQUIRED' };

    task.currentAttemptId += 1;
    const attemptId = task.currentAttemptId;

    const lease = {
      attemptId,
      nodeId: cleanNodeId,
      phase: 'pickup',
      leasedAt: now,
      pickedUpAt: null,
      lastHeartbeatAt: now,
      leaseExpiresAt: now + task.leaseTtlMs,
      pickupDeadlineAt: now + task.pickupTimeoutMs,
      inferenceDeadlineAt: null,
      progress: 0,
      currentStep: ''
    };

    task.lease = lease;
    task.status = TASK_LEASE_STATES.LEASED;
    task.updatedAt = now;
    task.history.push({
      event: 'leased',
      attemptId,
      nodeId: cleanNodeId,
      at: now
    });
    this.stats.leased += 1;

    return {
      ok: true,
      taskId: task.taskId,
      attemptId,
      nodeId: cleanNodeId,
      phase: lease.phase,
      leaseTtlMs: task.leaseTtlMs,
      heartbeatIntervalMs: this.config.heartbeatIntervalMs,
      pickupTimeoutMs: task.pickupTimeoutMs,
      inferenceTimeoutMs: task.inferenceTimeoutMs,
      leaseExpiresAt: lease.leaseExpiresAt,
      pickupDeadlineAt: lease.pickupDeadlineAt,
      resumeCheckpoint: this.getLatestCheckpoint(task.taskId)
    };
  }

  /**
   * Acknowledge model load completion and transition lease from 'pickup' to 'running'.
   */
  ackPickup(taskId, attemptId, payload = {}) {
    return this.heartbeat(taskId, attemptId, { ...payload, phase: 'running' });
  }

  /**
   * Process a worker heartbeat for an active lease. Stale attemptIds are rejected.
   */
  heartbeat(taskId, attemptId, payload = {}) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, accepted: false, reason: 'TASK_NOT_FOUND' };

    const att = Number(attemptId);
    if (att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      return {
        ok: false,
        accepted: false,
        dropped: true,
        reason: 'STALE_ATTEMPT',
        currentAttemptId: task.currentAttemptId
      };
    }

    if (!task.lease || (task.status !== TASK_LEASE_STATES.LEASED && task.status !== TASK_LEASE_STATES.RUNNING)) {
      return { ok: false, accepted: false, reason: 'LEASE_NOT_ACTIVE', status: task.status };
    }

    const now = Number.isFinite(Number(payload.nowMs)) ? Number(payload.nowMs) : this._nowFn();
    task.lease.lastHeartbeatAt = now;
    task.lease.leaseExpiresAt = now + task.leaseTtlMs;

    if (payload.phase === 'running' && task.lease.phase === 'pickup') {
      task.lease.phase = 'running';
      task.lease.pickedUpAt = now;
      task.lease.inferenceDeadlineAt = now + task.inferenceTimeoutMs;
      task.status = TASK_LEASE_STATES.RUNNING;
    }

    if (payload.progress !== undefined) {
      const p = Number(payload.progress);
      if (Number.isFinite(p)) task.lease.progress = Math.max(0, Math.min(100, p));
    }
    if (payload.currentStep !== undefined) {
      task.lease.currentStep = String(payload.currentStep || '').slice(0, 200);
    }

    if (payload.checkpoint) {
      this.saveCheckpoint(task.taskId, att, payload.checkpoint, now);
    }

    if (payload.sideEffectCommitted === true) {
      task.sideEffectCommitted = true;
      if (task.idempotencyKey) {
        this.idempotencyStore.set(task.idempotencyKey, {
          status: task.status,
          taskId: task.taskId,
          attemptId: att,
          sideEffectCommitted: true,
          result: null
        });
      }
    }

    task.updatedAt = now;
    return {
      ok: true,
      accepted: true,
      attemptId: att,
      phase: task.lease.phase,
      leaseExpiresAt: task.lease.leaseExpiresAt,
      inferenceDeadlineAt: task.lease.inferenceDeadlineAt
    };
  }

  /**
   * Persist a step checkpoint (messages + toolOutputs) under fencing token check.
   */
  saveCheckpoint(taskId, attemptId, checkpoint = {}, nowMs = this._nowFn()) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
    const att = Number(attemptId);
    if (att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      return { ok: false, dropped: true, reason: 'STALE_ATTEMPT', currentAttemptId: task.currentAttemptId };
    }

    const stepIndex = Number.isFinite(Number(checkpoint?.stepIndex))
      ? Number(checkpoint.stepIndex)
      : task.checkpoints.length + 1;
    const entry = {
      stepIndex,
      messages: cloneJson(Array.isArray(checkpoint?.messages) ? checkpoint.messages : []),
      toolOutputs: cloneJson(Array.isArray(checkpoint?.toolOutputs) ? checkpoint.toolOutputs : []),
      metadata: cloneJson(checkpoint?.metadata && typeof checkpoint.metadata === 'object' ? checkpoint.metadata : {}),
      attemptId: att,
      savedAt: nowMs
    };

    task.checkpoints.push(entry);
    task.updatedAt = nowMs;
    this._persistCheckpoint(task.taskId, task.checkpoints);

    return { ok: true, stepIndex, count: task.checkpoints.length };
  }

  /**
   * Retrieve the latest saved checkpoint (deep cloned) for failover resume.
   */
  getLatestCheckpoint(taskId) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return null;
    if (task.checkpoints.length === 0) {
      const fromDisk = this._loadCheckpointFromDisk(task.taskId);
      if (fromDisk && fromDisk.length > 0) {
        task.checkpoints = fromDisk;
      }
    }
    if (task.checkpoints.length === 0) return null;
    return cloneJson(task.checkpoints[task.checkpoints.length - 1]);
  }

  /**
   * Submit final task result. Strictly enforces fencing token (attemptId).
   * Late results from stale/ghost workers are dropped unconditionally.
   */
  submitResult(taskId, attemptId, result = null, nowMs = this._nowFn()) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, accepted: false, dropped: true, reason: 'TASK_NOT_FOUND' };

    const att = Number(attemptId);
    if (task.status === TASK_LEASE_STATES.COMPLETED || att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      task.history.push({
        event: 'stale_result_dropped',
        attemptId: att,
        currentAttemptId: task.currentAttemptId,
        at: nowMs
      });
      return {
        ok: false,
        accepted: false,
        dropped: true,
        reason: task.status === TASK_LEASE_STATES.COMPLETED && att !== task.currentAttemptId
          ? 'STALE_ATTEMPT'
          : (task.status === TASK_LEASE_STATES.COMPLETED ? 'TASK_ALREADY_COMPLETED' : 'STALE_ATTEMPT'),
        currentAttemptId: task.currentAttemptId
      };
    }

    task.status = TASK_LEASE_STATES.COMPLETED;
    task.result = cloneJson(result);
    task.lease = null;
    task.updatedAt = nowMs;
    task.history.push({ event: 'completed', attemptId: att, at: nowMs });

    if (task.idempotencyKey) {
      this.idempotencyStore.set(task.idempotencyKey, {
        status: TASK_LEASE_STATES.COMPLETED,
        taskId: task.taskId,
        attemptId: att,
        sideEffectCommitted: Boolean(task.sideEffectCommitted || task.sideEffect),
        result: cloneJson(result)
      });
    }

    this.stats.completed += 1;
    return {
      ok: true,
      accepted: true,
      dropped: false,
      taskId: task.taskId,
      attemptId: att,
      result: cloneJson(result)
    };
  }

  _expireTaskLease(task, reason, nowMs, { markOffline = false } = {}) {
    const lease = task.lease;
    if (!lease) return null;

    const previousNodeId = lease.nodeId;
    const expiredAttemptId = lease.attemptId;

    task.lease = null;
    task.lastError = reason;
    task.updatedAt = nowMs;
    if (!task.failedNodes.includes(previousNodeId)) {
      task.failedNodes.push(previousNodeId);
    }
    task.history.push({
      event: reason,
      attemptId: expiredAttemptId,
      nodeId: previousNodeId,
      at: nowMs
    });
    this.stats.expired += 1;

    if (markOffline && typeof this._onNodeOffline === 'function') {
      try { this._onNodeOffline(previousNodeId, reason); } catch {}
    }

    if (typeof this._onLeaseExpired === 'function') {
      try {
        this._onLeaseExpired({
          taskId: task.taskId,
          attemptId: expiredAttemptId,
          nodeId: previousNodeId,
          jobId: task.jobId,
          escrowId: task.escrowId,
          reason
        });
      } catch {}
    }

    const resumeCheckpoint = this.getLatestCheckpoint(task.taskId);

    if (task.sideEffect && task.sideEffectCommitted) {
      task.status = TASK_LEASE_STATES.FAILED;
      task.lastError = 'SIDE_EFFECT_UNCERTAIN_AFTER_CRASH';
      this.stats.failed += 1;
      return { outcome: 'failed', taskId: task.taskId, attemptId: expiredAttemptId, nodeId: previousNodeId, reason: task.lastError };
    }

    if (task.currentAttemptId < task.maxAttempts) {
      task.status = TASK_LEASE_STATES.QUEUED;
      this.stats.requeued += 1;
      if (typeof this._onTaskRequeued === 'function') {
        try {
          this._onTaskRequeued(task, { reason, previousNodeId, resumeCheckpoint });
        } catch {}
      }
      return { outcome: 'requeued', taskId: task.taskId, attemptId: expiredAttemptId, nodeId: previousNodeId, reason, resumeCheckpoint };
    }

    task.status = TASK_LEASE_STATES.FAILED;
    task.lastError = 'MAX_ATTEMPTS_EXCEEDED';
    this.stats.failed += 1;
    return { outcome: 'failed', taskId: task.taskId, attemptId: expiredAttemptId, nodeId: previousNodeId, reason: task.lastError };
  }

  /**
   * Sweep all active leases for silent crashes (lease_expired),
   * stuck cold-starts (pickup_timeout), or stuck execution (inference_timeout).
   */
  sweepExpiredLeases(nowMs = this._nowFn()) {
    const expired = [];
    const requeued = [];
    const failed = [];

    for (const task of this.tasks.values()) {
      const lease = task.lease;
      if (!lease) continue;
      if (task.status !== TASK_LEASE_STATES.LEASED && task.status !== TASK_LEASE_STATES.RUNNING) continue;

      let reason = '';
      let markOffline = false;
      if (nowMs > lease.leaseExpiresAt) {
        reason = 'lease_expired';
        markOffline = true;
      } else if (lease.phase === 'pickup' && lease.pickupDeadlineAt !== null && nowMs > lease.pickupDeadlineAt) {
        reason = 'pickup_timeout';
      } else if (lease.phase === 'running' && lease.inferenceDeadlineAt !== null && nowMs > lease.inferenceDeadlineAt) {
        reason = 'inference_timeout';
      }

      if (!reason) continue;
      const result = this._expireTaskLease(task, reason, nowMs, { markOffline });
      if (!result) continue;
      expired.push(result);
      if (result.outcome === 'requeued') requeued.push(result);
      else failed.push(result);
    }

    return { expired, requeued, failed };
  }

  /**
   * Immediately revoke and failover all active leases held by a disconnected node.
   */
  handleNodeDisconnected(nodeId, reason = 'NODE_DISCONNECTED', nowMs = this._nowFn()) {
    const target = String(nodeId || '').trim();
    if (!target) return { expired: [], requeued: [], failed: [] };

    const expired = [];
    const requeued = [];
    const failed = [];

    for (const task of this.tasks.values()) {
      if (!task.lease || task.lease.nodeId !== target) continue;
      if (task.status !== TASK_LEASE_STATES.LEASED && task.status !== TASK_LEASE_STATES.RUNNING) continue;
      const result = this._expireTaskLease(task, reason, nowMs, { markOffline: true });
      if (!result) continue;
      expired.push(result);
      if (result.outcome === 'requeued') requeued.push(result);
      else failed.push(result);
    }

    return { expired, requeued, failed };
  }

  /**
   * Route a queued task across nodes using capability-aware routing and acquire a lease,
   * or transition to cloud fallback / queue waiting when no local node qualifies.
   */
  dispatchTask(taskId, nodes = [], opts = {}) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { action: 'rejected', reason: 'TASK_NOT_FOUND' };
    if (task.status === TASK_LEASE_STATES.COMPLETED) {
      return { action: 'completed', result: cloneJson(task.result) };
    }

    const excludeNodeIds = new Set([
      ...task.failedNodes,
      ...(Array.isArray(opts.excludeNodeIds) ? opts.excludeNodeIds : [])
    ]);

    const routeOpts = {
      instruction: task.instruction,
      contextLength: task.requiredContext,
      requiredContext: task.requiredContext,
      minVramFreeGb: task.minVramFreeGb,
      requiredModelTier: task.requiredModelTier,
      needsVision: task.needsVision,
      requireLocal: task.requireLocal,
      allowCloudFallback: task.allowCloudFallback,
      queueIfNoLocal: task.queueIfNoLocal,
      excludeNodeIds,
      breakers: opts.breakers || null
    };

    const route = typeof this._selectNodeFn === 'function'
      ? this._selectNodeFn(nodes, routeOpts)
      : routeTaskWithFallback(nodes, routeOpts);

    if (route?.target === 'local' && route.node?.nodeId) {
      const lease = this.acquireLease(task.taskId, route.node.nodeId, { nowMs: opts.nowMs });
      if (!lease.ok) {
        return { action: 'rejected', reason: lease.code, lease };
      }
      return { action: 'leased', node: route.node, lease, reason: route.reason };
    }

    if (route?.target === 'cloud') {
      task.status = TASK_LEASE_STATES.FALLBACK_CLOUD;
      task.updatedAt = this._nowFn();
      return { action: 'fallback_cloud', node: null, lease: null, reason: route.reason };
    }

    if (route?.target === 'queue') {
      task.status = TASK_LEASE_STATES.QUEUED;
      task.updatedAt = this._nowFn();
      return { action: 'queued', node: null, lease: null, reason: route.reason };
    }

    return { action: 'rejected', node: null, lease: null, reason: route?.reason || 'NO_QUALIFIED_LOCAL_NODE' };
  }

  startSweeper() {
    if (this._sweeperTimer) return false;
    this._sweeperTimer = setInterval(() => {
      try { this.sweepExpiredLeases(); } catch {}
    }, this.config.sweepIntervalMs);
    this._sweeperTimer.unref?.();
    return true;
  }

  stopSweeper() {
    if (!this._sweeperTimer) return false;
    clearInterval(this._sweeperTimer);
    this._sweeperTimer = null;
    return true;
  }

  getTask(taskId) {
    const task = this.tasks.get(String(taskId || ''));
    return task ? cloneJson(task) : null;
  }

  listTasks(limit = 50) {
    return [...this.tasks.values()]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, Math.max(1, Number(limit) || 50))
      .map((t) => cloneJson(t));
  }

  getStatus() {
    let activeLeases = 0;
    let queuedTasks = 0;
    for (const t of this.tasks.values()) {
      if (t.status === TASK_LEASE_STATES.LEASED || t.status === TASK_LEASE_STATES.RUNNING) activeLeases += 1;
      if (t.status === TASK_LEASE_STATES.QUEUED) queuedTasks += 1;
    }
    return {
      running: Boolean(this._sweeperTimer),
      config: { ...this.config },
      activeLeases,
      queuedTasks,
      totalTasks: this.tasks.size,
      stats: { ...this.stats }
    };
  }
}
