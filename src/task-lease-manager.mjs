/**
 * Gateway/Orchestrator Task Lease Manager with Fencing Tokens, 2-Phase Timeouts,
 * Step Checkpointing, Idempotency Guards, and Escrow Cleanup Hooks.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { routeTaskWithFallback } from './capability-routing.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';

export const DEFAULT_LEASE_CONFIG = Object.freeze({
  leaseTtlMs: 25000,
  heartbeatIntervalMs: 4000,
  pickupTimeoutMs: 45000,
  inferenceTimeoutMs: 120000,
  maxAttempts: 3,
  maxFailuresPerNode: 1,
  sweepIntervalMs: 2000
});

export const TASK_LEASE_STATES = Object.freeze({
  QUEUED: 'queued',
  LEASED: 'leased',
  RUNNING: 'running',
  CHECKPOINTED: 'checkpointed',
  VERIFYING: 'verifying',
  COMPLETED: 'completed',
  DONE: 'done',
  FAILED: 'failed',
  FAILED_RETRYABLE: 'failed_retryable',
  PAUSED_APPROVAL: 'paused_approval',
  FALLBACK_CLOUD: 'fallback_cloud'
});

const ACTIVE_LEASE_STATES = new Set([
  TASK_LEASE_STATES.LEASED,
  TASK_LEASE_STATES.RUNNING,
  TASK_LEASE_STATES.CHECKPOINTED,
  TASK_LEASE_STATES.VERIFYING
]);

function isActiveLeaseStatus(status) {
  return ACTIVE_LEASE_STATES.has(status);
}

function isTerminalDoneStatus(status) {
  return status === TASK_LEASE_STATES.COMPLETED || status === TASK_LEASE_STATES.DONE;
}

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
   * @param {Function} [options.onTaskComplete]
   * @param {Function} [options.selectNodeFn]
   */
  constructor({
    dataDir = '',
    config = {},
    nowFn = () => Date.now(),
    onNodeOffline = null,
    onLeaseExpired = null,
    onTaskRequeued = null,
    onTaskComplete = null,
    selectNodeFn = null
  } = {}) {
    this.config = {
      ...DEFAULT_LEASE_CONFIG,
      ...(config && typeof config === 'object' ? config : {})
    };
    this.dataDir = String(dataDir || '').trim();
    this.checkpointDir = this.dataDir ? path.join(this.dataDir, 'task-checkpoints') : '';
    this.statePath = this.dataDir ? path.join(this.dataDir, 'task-lease-state.json') : '';
    this.journalPath = this.dataDir ? path.join(this.dataDir, 'task-lease-journal.jsonl') : '';
    this._nowFn = nowFn;
    this._onNodeOffline = onNodeOffline;
    this._onLeaseExpired = onLeaseExpired;
    this._onTaskRequeued = onTaskRequeued;
    this._onTaskComplete = onTaskComplete;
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
      deduplicated: 0,
      pausedApproval: 0
    };
    if (this.dataDir) {
      this._hydrateFromDisk();
    }
  }

  _appendJournal(event, payload = {}) {
    if (!this.journalPath) return;
    try {
      fs.mkdirSync(path.dirname(this.journalPath), { recursive: true });
      const line = JSON.stringify({
        ts: this._nowFn(),
        event,
        ...payload
      });
      fs.appendFileSync(this.journalPath, `${line}\n`, 'utf8');
    } catch {}
  }

  _persistState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const snapshot = {
        savedAt: this._nowFn(),
        tasks: [...this.tasks.values()],
        idempotency: [...this.idempotencyStore.entries()],
        stats: this.stats
      };
      atomicWriteFileSync(this.statePath, JSON.stringify(snapshot, null, 2), 'utf8');
    } catch {}
  }

  _hydrateFromDisk() {
    try {
      if (this.statePath && fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
        if (Array.isArray(parsed?.tasks)) {
          for (const raw of parsed.tasks) {
            if (!raw || !raw.taskId) continue;
            if (!raw.nodeFailureCounts || typeof raw.nodeFailureCounts !== 'object') {
              raw.nodeFailureCounts = {};
            }
            if (!Array.isArray(raw.failedNodes)) raw.failedNodes = [];
            if (!Array.isArray(raw.checkpoints)) raw.checkpoints = [];
            if (!Array.isArray(raw.history)) raw.history = [];
            this.tasks.set(raw.taskId, raw);
          }
        }
        if (Array.isArray(parsed?.idempotency)) {
          for (const entry of parsed.idempotency) {
            if (Array.isArray(entry) && entry[0]) {
              this.idempotencyStore.set(entry[0], entry[1]);
            }
          }
        }
        if (parsed?.stats && typeof parsed.stats === 'object') {
          this.stats = { ...this.stats, ...parsed.stats };
        }
      }
      if (this.journalPath && fs.existsSync(this.journalPath)) {
        const lines = fs.readFileSync(this.journalPath, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;
          let rec;
          try {
            rec = JSON.parse(line);
          } catch {
            continue; // Ignore truncated/corrupted trailing line
          }
          if (rec?.event === 'task_created' && rec.task?.taskId && !this.tasks.has(rec.task.taskId)) {
            this.tasks.set(rec.task.taskId, rec.task);
          } else if (rec?.event === 'checkpoint' && rec.taskId && this.tasks.has(rec.taskId) && rec.entry) {
            const t = this.tasks.get(rec.taskId);
            const exists = t.checkpoints.some((c) => c.stepIndex === rec.entry.stepIndex && c.attemptId === rec.entry.attemptId && c.savedAt === rec.entry.savedAt);
            if (!exists) t.checkpoints.push(rec.entry);
          } else if (rec?.event === 'status_change' && rec.taskId && this.tasks.has(rec.taskId) && rec.status) {
            const t = this.tasks.get(rec.taskId);
            if ((rec.ts || 0) >= (t.updatedAt || 0)) {
              t.status = rec.status;
              if (rec.result !== undefined) t.result = rec.result;
              t.updatedAt = rec.ts || t.updatedAt;
            }
          }
        }
      }
    } catch {}
  }

  _emitTaskComplete(task, status, nowMs) {
    if (typeof this._onTaskComplete !== 'function') return;
    try {
      const errors = (task.history || [])
        .filter((h) => /expired|timeout|failed|disconnect/i.test(String(h?.event || '')))
        .map((h) => String(h.event));
      this._onTaskComplete({
        taskId: task.taskId,
        goal: task.instruction,
        steps: Array.isArray(task.checkpoints) ? task.checkpoints.length : 0,
        errors,
        retries: Math.max(0, (Number(task.currentAttemptId) || 1) - 1),
        latencyMs: Math.max(0, nowMs - (Number(task.createdAt) || nowMs)),
        status: status === 'pass' ? 'pass' : 'fail',
        completedAt: nowMs
      });
    } catch {}
  }

  _persistCheckpoint(taskId, checkpoints) {
    if (!this.checkpointDir) return;
    try {
      const filePath = path.join(this.checkpointDir, `${sanitizeFileSegment(taskId)}.json`);
      atomicWriteFileSync(filePath, JSON.stringify({ taskId, checkpoints }, null, 2), 'utf8');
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
      if (isTerminalDoneStatus(existing.status)) {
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
      nodeFailureCounts: {},
      pendingApprovalStep: null,
      result: null,
      lastError: '',
      createdAt: now,
      updatedAt: now
    };

    this.tasks.set(taskId, task);
    this.stats.created += 1;
    this._appendJournal('task_created', { task });
    this._persistState();
    return { deduplicated: false, task, result: null };
  }

  /**
   * Grant a new lease to `nodeId`, monotonically incrementing `attemptId` (fencing token).
   */
  acquireLease(taskId, nodeId, opts = {}) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, code: 'TASK_NOT_FOUND' };
    if (isTerminalDoneStatus(task.status)) {
      return { ok: false, code: 'TASK_ALREADY_COMPLETED' };
    }
    if (task.status === TASK_LEASE_STATES.PAUSED_APPROVAL) {
      return { ok: false, code: 'PAUSED_APPROVAL' };
    }

    if (task.sideEffect && task.idempotencyKey) {
      const idem = this.idempotencyStore.get(task.idempotencyKey);
      if (task.sideEffectCommitted || idem?.sideEffectCommitted || isTerminalDoneStatus(idem?.status)) {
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
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status, attemptId, nodeId: cleanNodeId });
    this._persistState();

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

    if (!task.lease || !isActiveLeaseStatus(task.status)) {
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
   * Persist a step checkpoint under fencing token check.
   * Accepts both snake_case (`step_index`, `tool_calls`, `output`, `idempotency_key`)
   * and legacy camelCase (`stepIndex`, `messages`, `toolOutputs`, `metadata`).
   */
  saveCheckpoint(taskId, attemptId, checkpoint = {}, nowMs = this._nowFn()) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
    const att = Number(attemptId);
    if (att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      return { ok: false, dropped: true, reason: 'STALE_ATTEMPT', currentAttemptId: task.currentAttemptId };
    }

    const rawStep = checkpoint?.step_index ?? checkpoint?.stepIndex;
    const stepIndex = Number.isFinite(Number(rawStep))
      ? Number(rawStep)
      : task.checkpoints.length + 1;
    const rawToolCalls = Array.isArray(checkpoint?.tool_calls)
      ? checkpoint.tool_calls
      : (Array.isArray(checkpoint?.toolOutputs) ? checkpoint.toolOutputs : []);
    const rawToolOutputs = Array.isArray(checkpoint?.toolOutputs)
      ? checkpoint.toolOutputs
      : (Array.isArray(checkpoint?.tool_calls) ? checkpoint.tool_calls : []);
    const output = checkpoint?.output !== undefined ? cloneJson(checkpoint.output) : null;
    const idempotencyKey = String(checkpoint?.idempotency_key || checkpoint?.idempotencyKey || task.idempotencyKey || '').trim();
    const entry = {
      step_index: stepIndex,
      stepIndex,
      tool_calls: cloneJson(rawToolCalls),
      toolOutputs: cloneJson(rawToolOutputs),
      output,
      idempotency_key: idempotencyKey,
      messages: cloneJson(Array.isArray(checkpoint?.messages) ? checkpoint.messages : []),
      metadata: cloneJson(checkpoint?.metadata && typeof checkpoint.metadata === 'object' ? checkpoint.metadata : {}),
      attemptId: att,
      savedAt: nowMs
    };

    task.checkpoints.push(entry);
    if (task.status === TASK_LEASE_STATES.LEASED || task.status === TASK_LEASE_STATES.RUNNING) {
      task.status = TASK_LEASE_STATES.CHECKPOINTED;
    }
    task.updatedAt = nowMs;
    this._persistCheckpoint(task.taskId, task.checkpoints);
    this._appendJournal('checkpoint', { taskId: task.taskId, entry });
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status, attemptId: att });
    this._persistState();

    return { ok: true, stepIndex, step_index: stepIndex, count: task.checkpoints.length, status: task.status };
  }

  /**
   * Transition an active leased task into VERIFYING state before final DONE/COMPLETED.
   */
  markVerifying(taskId, attemptId, meta = {}, nowMs = this._nowFn()) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
    const att = Number(attemptId);
    if (att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      return { ok: false, dropped: true, reason: 'STALE_ATTEMPT', currentAttemptId: task.currentAttemptId };
    }
    if (!task.lease || !isActiveLeaseStatus(task.status)) {
      return { ok: false, reason: 'LEASE_NOT_ACTIVE', status: task.status };
    }
    task.status = TASK_LEASE_STATES.VERIFYING;
    task.lease.lastHeartbeatAt = nowMs;
    task.lease.leaseExpiresAt = nowMs + task.leaseTtlMs;
    task.updatedAt = nowMs;
    task.history.push({ event: 'verifying', attemptId: att, meta: cloneJson(meta), at: nowMs });
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status, attemptId: att });
    this._persistState();
    return { ok: true, taskId: task.taskId, attemptId: att, status: task.status };
  }

  /**
   * Non-blocking approval gate: pauses ONLY when require_approval === true.
   */
  checkStepApproval(taskId, attemptId, stepSpec = {}, nowMs = this._nowFn()) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
    const att = Number(attemptId);
    if (att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      return { ok: false, dropped: true, reason: 'STALE_ATTEMPT', currentAttemptId: task.currentAttemptId };
    }
    const requiresApproval = stepSpec?.require_approval === true || stepSpec?.requireApproval === true;
    if (!requiresApproval) {
      return { ok: true, approved: true, paused: false, status: task.status };
    }
    task.status = TASK_LEASE_STATES.PAUSED_APPROVAL;
    task.pendingApprovalStep = cloneJson({
      step_index: stepSpec?.step_index ?? stepSpec?.stepIndex ?? task.checkpoints.length + 1,
      title: String(stepSpec?.title || stepSpec?.action || 'approval-required').slice(0, 160),
      requestedAt: nowMs
    });
    task.lease = null; // Pause lease timer while waiting for explicit human approval
    task.updatedAt = nowMs;
    task.history.push({ event: 'paused_approval', attemptId: att, step: task.pendingApprovalStep, at: nowMs });
    this.stats.pausedApproval += 1;
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status, attemptId: att });
    this._persistState();
    return { ok: true, approved: false, paused: true, status: task.status, pendingApprovalStep: cloneJson(task.pendingApprovalStep) };
  }

  /**
   * Resume a PAUSED_APPROVAL task back to QUEUED, preserving all checkpoints.
   */
  approveStep(taskId, { approver = 'owner', nowMs = this._nowFn() } = {}) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
    if (task.status !== TASK_LEASE_STATES.PAUSED_APPROVAL) {
      return { ok: false, reason: 'NOT_PAUSED_APPROVAL', status: task.status };
    }
    task.status = TASK_LEASE_STATES.QUEUED;
    task.pendingApprovalStep = null;
    task.updatedAt = nowMs;
    task.history.push({ event: 'approval_granted', approver: String(approver || 'owner'), at: nowMs });
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status });
    this._persistState();
    return { ok: true, taskId: task.taskId, status: task.status, resumeCheckpoint: this.getLatestCheckpoint(task.taskId) };
  }

  /**
   * Explicitly mark an active attempt as FAILED_RETRYABLE and requeue (or fail if maxAttempts hit).
   */
  markFailedRetryable(taskId, attemptId, reason = 'transient_error', nowMs = this._nowFn()) {
    const task = this.tasks.get(String(taskId || ''));
    if (!task) return { ok: false, reason: 'TASK_NOT_FOUND' };
    const att = Number(attemptId);
    if (att !== task.currentAttemptId) {
      this.stats.staleDropped += 1;
      return { ok: false, dropped: true, reason: 'STALE_ATTEMPT', currentAttemptId: task.currentAttemptId };
    }
    if (!task.lease || !isActiveLeaseStatus(task.status)) {
      return { ok: false, reason: 'LEASE_NOT_ACTIVE', status: task.status };
    }
    const res = this._expireTaskLease(task, String(reason || 'failed_retryable'), nowMs, { markOffline: false });
    return { ok: true, ...res };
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
    if (isTerminalDoneStatus(task.status) || att !== task.currentAttemptId) {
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
        reason: isTerminalDoneStatus(task.status) && att !== task.currentAttemptId
          ? 'STALE_ATTEMPT'
          : (isTerminalDoneStatus(task.status) ? 'TASK_ALREADY_COMPLETED' : 'STALE_ATTEMPT'),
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
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status, attemptId: att, result: task.result });
    this._persistState();
    this._emitTaskComplete(task, 'pass', nowMs);
    return {
      ok: true,
      accepted: true,
      dropped: false,
      taskId: task.taskId,
      attemptId: att,
      status: task.status,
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
    if (!task.nodeFailureCounts || typeof task.nodeFailureCounts !== 'object') {
      task.nodeFailureCounts = {};
    }
    const nextNodeFailures = (Number(task.nodeFailureCounts[previousNodeId]) || 0) + 1;
    task.nodeFailureCounts[previousNodeId] = nextNodeFailures;
    const failThreshold = Math.max(1, Number(this.config.maxFailuresPerNode) || 1);
    if (nextNodeFailures >= failThreshold && !task.failedNodes.includes(previousNodeId)) {
      task.failedNodes.push(previousNodeId);
    }
    task.history.push({
      event: reason,
      attemptId: expiredAttemptId,
      nodeId: previousNodeId,
      nodeFailureCount: nextNodeFailures,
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
      this._appendJournal('status_change', { taskId: task.taskId, status: task.status });
      this._persistState();
      this._emitTaskComplete(task, 'fail', nowMs);
      return { outcome: 'failed', taskId: task.taskId, attemptId: expiredAttemptId, nodeId: previousNodeId, reason: task.lastError };
    }

    if (task.currentAttemptId < task.maxAttempts) {
      task.history.push({
        event: TASK_LEASE_STATES.FAILED_RETRYABLE,
        attemptId: expiredAttemptId,
        nodeId: previousNodeId,
        reason,
        at: nowMs
      });
      task.status = TASK_LEASE_STATES.QUEUED;
      this.stats.requeued += 1;
      this._appendJournal('status_change', { taskId: task.taskId, status: task.status, reason });
      this._persistState();
      if (typeof this._onTaskRequeued === 'function') {
        try {
          this._onTaskRequeued(task, { reason, previousNodeId, resumeCheckpoint });
        } catch {}
      }
      return {
        outcome: 'requeued',
        taskId: task.taskId,
        attemptId: expiredAttemptId,
        nodeId: previousNodeId,
        nodeFailureCount: nextNodeFailures,
        reason,
        resumeCheckpoint
      };
    }

    task.status = TASK_LEASE_STATES.FAILED;
    task.lastError = 'MAX_ATTEMPTS_EXCEEDED';
    this.stats.failed += 1;
    this._appendJournal('status_change', { taskId: task.taskId, status: task.status, reason: task.lastError });
    this._persistState();
    this._emitTaskComplete(task, 'fail', nowMs);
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
      if (!isActiveLeaseStatus(task.status)) continue;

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
      if (!isActiveLeaseStatus(task.status)) continue;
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
    if (isTerminalDoneStatus(task.status)) {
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
      if (isActiveLeaseStatus(t.status)) activeLeases += 1;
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
