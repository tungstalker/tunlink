/**
 * Guarded Post-Task Evolution Queue (Reflector -> Sandbox Evaluator -> Gatekeeper).
 * Runs ONLY when the host is IDLE and the main task queue is empty.
 * Never mutates production code or core prompts directly without passing sandbox
 * checks AND explicit owner/Telegram approval for core changes.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { evaluateSafetyGuard, TUNLINK_SAFETY_PROMPT } from './tunlink-rules.mjs';
import { checkDiskCapGuard, DISK_HARD_CAP_PERCENT } from './disk-watch.mjs';

const execFileAsync = promisify(execFile);

export const PROPOSAL_TYPES = Object.freeze([
  'prompt_patch',
  'routing_rule',
  'skill_draft',
  'test_case'
]);

export const DEFAULT_EVOLUTION_CONFIG = Object.freeze({
  maxCyclesPerNight: 3,
  nightWindowMs: 12 * 60 * 60 * 1000,
  maxRuntimePerCycleMs: 20 * 60 * 1000,
  consecutiveFailureThreshold: 2,
  cooldownMs: 45 * 60 * 1000,
  maxProposalsPerCycle: 2,
  maxStepsLimit: 10,
  sandboxTestTimeoutMs: 15_000,
  maxQueueSize: 200,
  maxProposalsStored: 200,
  maxHistoryEntries: 80,
  maxDiskUsedPercent: DISK_HARD_CAP_PERCENT,
  maxTracesFileBytes: 2 * 1024 * 1024,
  maxSandboxDirs: 10
});

const FORBIDDEN_PATHS = Object.freeze([
  'src/auth.mjs',
  'src/secret-guard.mjs',
  'src/owner-sovereignty.mjs',
  'src/tunlink-rules.mjs',
  'src/updater.mjs',
  '.env',
  'data/',
  'keys/',
  'vault',
  'package-lock.json',
  '.git/'
]);

const FORBIDDEN_CODE_TOKENS = Object.freeze([
  'child_process',
  'fs.rmSync',
  'fs.unlinkSync',
  'process.exit',
  'eval(',
  'new Function'
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function sanitizeId(raw = '') {
  return String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 72) || `prop-${crypto.randomBytes(4).toString('hex')}`;
}

function cloneJson(v) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return v;
  }
}

/**
 * Strict schema & safety validator for Reflector JSON proposals.
 */
export function validateProposalJson(proposal, maxStepsLimit = DEFAULT_EVOLUTION_CONFIG.maxStepsLimit) {
  const errors = [];
  if (!isPlainObject(proposal)) {
    return { valid: false, errors: ['proposal must be a non-null object'] };
  }

  for (const key of ['id', 'title', 'type']) {
    const val = proposal[key];
    if (typeof val !== 'string' || val.trim() === '') {
      errors.push(`${key} must be a non-empty string`);
    }
  }
  if (typeof proposal.type === 'string' && !PROPOSAL_TYPES.includes(proposal.type)) {
    errors.push(`type must be one of: ${PROPOSAL_TYPES.join(', ')}`);
  }
  if (typeof proposal.summary !== 'string') {
    errors.push('summary must be a string');
  }

  const maxSteps = proposal.max_steps ?? proposal.maxSteps;
  if (maxSteps !== undefined) {
    if (typeof maxSteps !== 'number' || !Number.isFinite(maxSteps) || maxSteps < 1) {
      errors.push('max_steps must be a positive finite number');
    } else if (maxSteps > maxStepsLimit) {
      errors.push(`max_steps (${maxSteps}) exceeds limit (${maxStepsLimit})`);
    }
  } else {
    errors.push('max_steps is required');
  }

  const serialized = JSON.stringify(proposal);
  for (const forbidden of FORBIDDEN_PATHS) {
    if (serialized.includes(forbidden)) {
      errors.push(`forbidden path reference: ${forbidden}`);
    }
  }
  const guard = evaluateSafetyGuard({
    text: serialized,
    command: typeof proposal.testCode === 'string' ? proposal.testCode : '',
    targetPath: typeof proposal.targetPath === 'string' ? proposal.targetPath : ''
  });
  if (!guard.allowed) {
    for (const v of guard.violations) {
      const msg = `[${v.law}] ${v.reason}`;
      if (!errors.includes(msg)) errors.push(msg);
    }
  }

  if (proposal.type === 'test_case') {
    const code = proposal.testCode;
    if (typeof code !== 'string' || code.trim() === '') {
      errors.push('test_case requires non-empty testCode string');
    } else {
      for (const token of FORBIDDEN_CODE_TOKENS) {
        if (code.includes(token)) {
          errors.push(`forbidden code token in testCode: ${token}`);
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

export class PostTaskEvolutionManager {
  constructor({
    dataDir = '',
    config = {},
    nowFn = () => Date.now(),
    getHostState = () => 'IDLE',
    isMainQueueEmpty = () => true,
    checkDiskGuardFn = null,
    reflectorFn = null,
    notifyTelegramFn = null,
    localMemory = null,
    execTestFn = null
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.config = {
      ...DEFAULT_EVOLUTION_CONFIG,
      ...(config && typeof config === 'object' ? config : {})
    };
    this._nowFn = nowFn;
    this._getHostState = getHostState;
    this._isMainQueueEmpty = isMainQueueEmpty;
    this._checkDiskGuardFn = typeof checkDiskGuardFn === 'function' ? checkDiskGuardFn : null;
    this._reflectorFn = typeof reflectorFn === 'function' ? reflectorFn : null;
    this._notifyTelegramFn = typeof notifyTelegramFn === 'function' ? notifyTelegramFn : null;
    this._localMemory = localMemory;
    this._execTestFn = typeof execTestFn === 'function' ? execTestFn : null;

    this.statePath = this.dataDir ? path.join(this.dataDir, 'evolution-queue.json') : '';
    this.tracesPath = this.dataDir ? path.join(this.dataDir, 'evolution-traces.jsonl') : '';
    this.sandboxDir = this.dataDir ? path.join(this.dataDir, 'evolution-sandbox') : '';
    this.approvedDir = this.dataDir ? path.join(this.dataDir, 'evolution-approved') : '';

    this._running = false;
    this._schedulerTimer = null;
    this.state = this._loadState();
  }

  _defaultState() {
    return {
      queue: [],
      proposals: [],
      cycleTimestamps: [],
      consecutiveFailures: 0,
      cooldownUntil: 0,
      history: []
    };
  }

  _loadState() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return this._defaultState();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      const def = this._defaultState();
      return {
        queue: Array.isArray(parsed.queue) ? parsed.queue : def.queue,
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : def.proposals,
        cycleTimestamps: Array.isArray(parsed.cycleTimestamps) ? parsed.cycleTimestamps : def.cycleTimestamps,
        consecutiveFailures: Number(parsed.consecutiveFailures) || 0,
        cooldownUntil: Number(parsed.cooldownUntil) || 0,
        history: Array.isArray(parsed.history) ? parsed.history : def.history
      };
    } catch {
      return this._defaultState();
    }
  }

  _saveState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      this.state.queue = this.state.queue.slice(-this.config.maxQueueSize);
      this.state.proposals = this.state.proposals.slice(-this.config.maxProposalsStored);
      this.state.history = this.state.history.slice(-this.config.maxHistoryEntries);
      atomicWriteFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {}
  }

  _pruneCycleTimestamps(nowMs) {
    const cutoff = nowMs - this.config.nightWindowMs;
    this.state.cycleTimestamps = (this.state.cycleTimestamps || []).filter((ts) => Number(ts) >= cutoff);
    return this.state.cycleTimestamps;
  }

  /**
   * Hook called on task completion: appends compact trace to evolution_queue.
   */
  enqueueTaskTrace(trace = {}, nowMs = this._nowFn()) {
    const item = {
      taskId: String(trace.taskId || `task-${crypto.randomBytes(4).toString('hex')}`),
      goal: String(trace.goal || '').slice(0, 400),
      steps: Math.max(0, Number(trace.steps) || 0),
      errors: Array.isArray(trace.errors) ? trace.errors.slice(0, 10).map((e) => String(e).slice(0, 160)) : [],
      retries: Math.max(0, Number(trace.retries) || 0),
      latencyMs: Math.max(0, Number(trace.latencyMs) || 0),
      status: trace.status === 'pass' ? 'pass' : 'fail',
      enqueuedAt: nowMs
    };

    this.state.queue.push(item);
    if (this.tracesPath) {
      try {
        fs.mkdirSync(path.dirname(this.tracesPath), { recursive: true });
        fs.appendFileSync(this.tracesPath, `${JSON.stringify(item)}\n`, 'utf8');
        const maxBytes = Number(this.config.maxTracesFileBytes || 2 * 1024 * 1024);
        if (maxBytes > 0) {
          const st = fs.statSync(this.tracesPath);
          if (st.size > maxBytes) {
            const lines = fs.readFileSync(this.tracesPath, 'utf8').split('\n').filter(Boolean);
            const trimmed = lines.slice(-500).join('\n') + '\n';
            atomicWriteFileSync(this.tracesPath, trimmed, 'utf8');
          }
        }
      } catch {}
    }
    this._saveState();
    return cloneJson(item);
  }

  _checkDiskCap() {
    const maxDiskPct = Number(this.config.maxDiskUsedPercent || DISK_HARD_CAP_PERCENT);
    if (this._checkDiskGuardFn) {
      return this._checkDiskGuardFn({ maxUsedPercent: maxDiskPct });
    }
    return checkDiskCapGuard({
      paths: [this.dataDir].filter(Boolean),
      maxUsedPercent: maxDiskPct
    });
  }

  _pruneSandboxDirs() {
    if (!this.sandboxDir || !fs.existsSync(this.sandboxDir)) return;
    const maxDirs = Math.max(1, Number(this.config.maxSandboxDirs || 10));
    try {
      const entries = fs.readdirSync(this.sandboxDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => {
          const full = path.join(this.sandboxDir, d.name);
          let mtimeMs = 0;
          try { mtimeMs = fs.statSync(full).mtimeMs; } catch {}
          return { full, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const stale of entries.slice(maxDirs)) {
        try { fs.rmSync(stale.full, { recursive: true, force: true }); } catch {}
      }
    } catch {}
  }

  canRunCycle(nowMs = this._nowFn()) {
    if (this._running) {
      return { allowed: false, reason: 'CYCLE_ALREADY_RUNNING' };
    }
    const diskCheck = this._checkDiskCap();
    if (diskCheck && diskCheck.allowed === false) {
      return { allowed: false, reason: 'DISK_CAP_EXCEEDED', diskGuard: diskCheck };
    }
    const hostState = String(this._getHostState?.() || 'IDLE').toUpperCase();
    if (hostState !== 'IDLE') {
      return { allowed: false, reason: 'HOST_NOT_IDLE', hostState };
    }
    if (!this._isMainQueueEmpty?.()) {
      return { allowed: false, reason: 'MAIN_QUEUE_NOT_EMPTY' };
    }
    if (this.state.cooldownUntil > nowMs) {
      return { allowed: false, reason: 'IN_COOLDOWN', cooldownUntil: this.state.cooldownUntil };
    }
    const recentCycles = this._pruneCycleTimestamps(nowMs);
    if (recentCycles.length >= this.config.maxCyclesPerNight) {
      return {
        allowed: false,
        reason: 'MAX_CYCLES_PER_NIGHT_REACHED',
        cyclesUsed: recentCycles.length,
        maxCyclesPerNight: this.config.maxCyclesPerNight
      };
    }
    if (!this.state.queue.length) {
      return { allowed: false, reason: 'QUEUE_EMPTY' };
    }
    return { allowed: true, reason: 'OK', cyclesUsed: recentCycles.length, queueLength: this.state.queue.length };
  }

  async _evaluateInSandbox(proposal) {
    const schemaCheck = validateProposalJson(proposal, this.config.maxStepsLimit);
    if (!schemaCheck.valid) {
      return { passed: false, errors: schemaCheck.errors, sandboxPath: '' };
    }

    const propId = sanitizeId(proposal.id);
    const propDir = this.sandboxDir ? path.join(this.sandboxDir, propId) : '';
    if (propDir) {
      fs.mkdirSync(propDir, { recursive: true });
      atomicWriteFileSync(path.join(propDir, 'proposal.json'), JSON.stringify(proposal, null, 2), 'utf8');
      this._pruneSandboxDirs();
    }

    if (proposal.type === 'test_case') {
      if (this._execTestFn) {
        try {
          const out = await this._execTestFn(proposal, propDir);
          const ok = out === true || out?.ok === true;
          return { passed: ok, errors: ok ? [] : [String(out?.error || 'CUSTOM_SANDBOX_TEST_FAILED')], sandboxPath: propDir };
        } catch (err) {
          return { passed: false, errors: [err?.message || String(err)], sandboxPath: propDir };
        }
      }

      if (!propDir) {
        return { passed: false, errors: ['SANDBOX_DIR_REQUIRED_FOR_TEST_CASE'], sandboxPath: '' };
      }

      const testFile = path.join(propDir, `${propId}.test.mjs`);
      atomicWriteFileSync(testFile, String(proposal.testCode), 'utf8');
      try {
        await execFileAsync(process.execPath, ['--test', testFile], {
          cwd: propDir,
          timeout: this.config.sandboxTestTimeoutMs,
          maxBuffer: 512 * 1024
        });
        return { passed: true, errors: [], sandboxPath: propDir, testFile };
      } catch (err) {
        const msg = String(err?.stderr || err?.stdout || err?.message || 'SANDBOX_TEST_FAILED').slice(0, 600);
        return { passed: false, errors: [msg], sandboxPath: propDir, testFile };
      }
    }

    // For prompt_patch / routing_rule / skill_draft: hard schema + safety checks pass in sandbox
    // without touching production files; Gatekeeper holds for Telegram/owner approval.
    return { passed: true, errors: [], sandboxPath: propDir };
  }

  _persistApprovedArtifact(proposal) {
    if (!this.approvedDir) return '';
    fs.mkdirSync(this.approvedDir, { recursive: true });
    const filePath = path.join(this.approvedDir, `${sanitizeId(proposal.id)}.json`);
    atomicWriteFileSync(filePath, JSON.stringify(proposal, null, 2), 'utf8');
    return filePath;
  }

  _recordFailure(nowMs, reason) {
    this.state.consecutiveFailures = (Number(this.state.consecutiveFailures) || 0) + 1;
    let enteredCooldown = false;
    if (this.state.consecutiveFailures >= this.config.consecutiveFailureThreshold) {
      this.state.cooldownUntil = nowMs + this.config.cooldownMs;
      enteredCooldown = true;
    }
    this.state.history.push({ at: nowMs, status: 'failed', reason, consecutiveFailures: this.state.consecutiveFailures, cooldownUntil: this.state.cooldownUntil });
    this._saveState();
    return { enteredCooldown, cooldownUntil: this.state.cooldownUntil, consecutiveFailures: this.state.consecutiveFailures };
  }

  async runCycle({ force = false, nowMs = this._nowFn() } = {}) {
    if (!force) {
      const gate = this.canRunCycle(nowMs);
      if (!gate.allowed) {
        return { ok: false, skipped: true, ...gate };
      }
    } else {
      const diskCheck = this._checkDiskCap();
      if (diskCheck && diskCheck.allowed === false) {
        return { ok: false, skipped: true, reason: 'DISK_CAP_EXCEEDED', diskGuard: diskCheck };
      }
      if (this._running) return { ok: false, skipped: true, reason: 'CYCLE_ALREADY_RUNNING' };
      if (this.state.cooldownUntil > nowMs) {
        return { ok: false, skipped: true, reason: 'IN_COOLDOWN', cooldownUntil: this.state.cooldownUntil };
      }
      if (!this.state.queue.length) {
        return { ok: false, skipped: true, reason: 'QUEUE_EMPTY' };
      }
    }

    this._running = true;
    const deadlineMs = nowMs + this.config.maxRuntimePerCycleMs;
    const batch = this.state.queue.splice(0, 20);
    this._pruneCycleTimestamps(nowMs);
    this.state.cycleTimestamps.push(nowMs);
    this._saveState();

    try {
      if (!this._reflectorFn) {
        const failInfo = this._recordFailure(nowMs, 'NO_REFLECTOR_CONFIGURED');
        return { ok: false, reason: 'NO_REFLECTOR_CONFIGURED', ...failInfo };
      }

      const rawProposals = await Promise.race([
        Promise.resolve().then(() => this._reflectorFn(batch)),
        new Promise((_, reject) => {
          const remaining = Math.max(50, deadlineMs - this._nowFn());
          const t = setTimeout(() => reject(new Error('CYCLE_RUNTIME_EXCEEDED')), Math.min(remaining, this.config.maxRuntimePerCycleMs));
          t.unref?.();
        })
      ]);

      const proposalsList = Array.isArray(rawProposals)
        ? rawProposals.slice(0, this.config.maxProposalsPerCycle)
        : (isPlainObject(rawProposals?.proposals) ? [] : (Array.isArray(rawProposals?.proposals) ? rawProposals.proposals.slice(0, this.config.maxProposalsPerCycle) : []));

      if (!proposalsList.length) {
        const failInfo = this._recordFailure(nowMs, 'EMPTY_REFLECTOR_OUTPUT');
        return { ok: false, reason: 'EMPTY_REFLECTOR_OUTPUT', ...failInfo };
      }

      const results = [];
      let validCount = 0;

      for (const raw of proposalsList) {
        if (this._nowFn() > deadlineMs) break;
        const propId = sanitizeId(raw?.id || `prop-${crypto.randomBytes(4).toString('hex')}`);
        const normalized = {
          ...(isPlainObject(raw) ? raw : {}),
          id: propId,
          createdAt: nowMs
        };

        const evalRes = await this._evaluateInSandbox(normalized);
        let status = 'rejected';
        let approvedPath = '';

        if (evalRes.passed) {
          validCount += 1;
          if (normalized.type === 'test_case') {
            status = 'auto_saved';
            approvedPath = this._persistApprovedArtifact({ ...normalized, status, approvedAt: nowMs });
            try {
              this._localMemory?.addNote?.({
                title: `Evolution Test Case: ${normalized.title}`,
                content: normalized.summary,
                source: 'post-task-evolution'
              });
            } catch {}
          } else {
            status = 'pending_approval';
            if (this._notifyTelegramFn) {
              const msg = [
                '🧬 [TunLink Evolution — Cần duyệt]',
                `ID: ${propId}`,
                `Loại: ${normalized.type}`,
                `Tiêu đề: ${normalized.title}`,
                `Tóm tắt: ${normalized.summary}`,
                `Duyệt qua: POST /api/evolve/post-task/proposals/${propId}/approve`
              ].join('\n');
              try { await this._notifyTelegramFn(msg, normalized); } catch {}
            }
          }
        }

        const record = {
          ...normalized,
          status,
          sandboxPassed: evalRes.passed,
          sandboxErrors: evalRes.errors,
          sandboxPath: evalRes.sandboxPath,
          approvedPath
        };
        this.state.proposals.push(record);
        results.push(record);
      }

      if (validCount === 0) {
        const failInfo = this._recordFailure(nowMs, 'NO_VALID_PROPOSALS');
        return { ok: false, reason: 'NO_VALID_PROPOSALS', results, ...failInfo };
      }

      this.state.consecutiveFailures = 0;
      this.state.history.push({
        at: nowMs,
        status: 'ok',
        tracesProcessed: batch.length,
        proposalsCount: results.length,
        validCount
      });
      this._saveState();
      return {
        ok: true,
        tracesProcessed: batch.length,
        results: cloneJson(results)
      };
    } catch (err) {
      const reason = String(err?.message || err || 'CYCLE_ERROR');
      const failInfo = this._recordFailure(nowMs, reason);
      return { ok: false, reason, ...failInfo };
    } finally {
      this._running = false;
    }
  }

  approveProposal(proposalId, { approver = 'owner', nowMs = this._nowFn() } = {}) {
    const cleanId = String(proposalId || '').trim();
    const prop = this.state.proposals.find((p) => p.id === cleanId);
    if (!prop) return { ok: false, reason: 'PROPOSAL_NOT_FOUND' };
    if (prop.status !== 'pending_approval') {
      return { ok: false, reason: 'PROPOSAL_NOT_PENDING', status: prop.status };
    }
    prop.status = 'approved';
    prop.approvedBy = String(approver || 'owner');
    prop.approvedAt = nowMs;
    prop.approvedPath = this._persistApprovedArtifact(prop);
    this._saveState();
    return { ok: true, proposal: cloneJson(prop) };
  }

  rejectProposal(proposalId, { reason = '', nowMs = this._nowFn() } = {}) {
    const cleanId = String(proposalId || '').trim();
    const prop = this.state.proposals.find((p) => p.id === cleanId);
    if (!prop) return { ok: false, reason: 'PROPOSAL_NOT_FOUND' };
    if (prop.status !== 'pending_approval') {
      return { ok: false, reason: 'PROPOSAL_NOT_PENDING', status: prop.status };
    }
    prop.status = 'rejected';
    prop.rejectedReason = String(reason || '').slice(0, 240);
    prop.rejectedAt = nowMs;
    this._saveState();
    return { ok: true, proposal: cloneJson(prop) };
  }

  startScheduler(intervalMs = 60_000) {
    if (this._schedulerTimer) return false;
    const ms = Math.max(10_000, Number(intervalMs) || 60_000);
    this._schedulerTimer = setInterval(() => {
      if (this.canRunCycle().allowed) {
        this.runCycle().catch(() => {});
      }
    }, ms);
    this._schedulerTimer.unref?.();
    return true;
  }

  stopScheduler() {
    if (!this._schedulerTimer) return false;
    clearInterval(this._schedulerTimer);
    this._schedulerTimer = null;
    return true;
  }

  getStatus(nowMs = this._nowFn()) {
    const recentCycles = this._pruneCycleTimestamps(nowMs);
    return {
      running: this._running,
      schedulerActive: Boolean(this._schedulerTimer),
      config: { ...this.config },
      queueLength: this.state.queue.length,
      cyclesUsedNight: recentCycles.length,
      maxCyclesPerNight: this.config.maxCyclesPerNight,
      consecutiveFailures: this.state.consecutiveFailures,
      cooldownUntil: this.state.cooldownUntil,
      inCooldown: this.state.cooldownUntil > nowMs,
      proposals: cloneJson(this.state.proposals.slice(-30)),
      history: cloneJson(this.state.history.slice(-20))
    };
  }
}
