/**
 * Continuous Backlog Worker Queue for Generic Project Self-Healer (Layer 2 `evolution`).
 * Persists per-project issue queues with fingerprint dedupe, retry cap, infra circuit breaker,
 * dual-node round-robin rotation, optional safe autoPublish, and Live Activity Strip flows.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { auditProject, auditProjectAsync, computeIssueFingerprint } from './project-audit-scanner.mjs';
import { autoReleaseMergedProject } from './project-auto-release.mjs';

export const HEAL_QUEUE_FILENAME = 'project-heal-queue.json';
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_MAX_PENDING_PROPOSALS = 10;
export const DEFAULT_COOLDOWN_MS = 15_000;
export const DEFAULT_INFRA_FAIL_LIMIT = 3;

const PRIO_RANK = { P0: 0, P1: 1, P2: 2 };
const INFRA_FAIL_RE = /SWARM_UNAVAILABLE|SWARM_CALLER_UNAVAILABLE|ALL_PREFERRED_NODES_FAILED|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|OFFLINE|TIMEOUT|\b50[23]\b/i;
export const isInfraFailureReason = (reason = '') => INFRA_FAIL_RE.test(String(reason || ''));
const emptyRunner = () => ({ running: false, paused: false, projectPath: '', currentIndex: 0, totalInBatch: 0, currentItemId: '', consecutiveInfraFailures: 0, stopReason: '', startedAt: null, updatedAt: null });
const shortLabel = (issue = {}) => String(issue.message || issue.symbol || issue.file || 'issue').replace(/\s+/g, ' ').trim().slice(0, 36);

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function computeCounts(items = []) {
  const counts = { pending: 0, in_progress: 0, proposed: 0, skipped: 0, done: 0, total: items.length };
  for (const it of items) if (it?.status in counts) counts[it.status] += 1;
  return counts;
}

const sortQueueItems = (items = []) => items.sort((a, b) =>
  ((PRIO_RANK[a?.issue?.priority] ?? 9) - (PRIO_RANK[b?.issue?.priority] ?? 9))
  || String(a?.issue?.file || '').localeCompare(String(b?.issue?.file || ''))
  || ((a?.issue?.line || 0) - (b?.issue?.line || 0)));

export class ProjectHealQueue {
  constructor({ dataDir = '', selfHealer = null, auditFn = auditProject, autoReleaseFn = autoReleaseMergedProject, canAutoPublish = () => true, matrix = null, getConfig = () => ({}), getLinkedNodes = () => [], nowFn = () => new Date(), sleepFn = null } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.storePath = this.dataDir ? path.join(this.dataDir, HEAL_QUEUE_FILENAME) : '';
    this.selfHealer = selfHealer;
    this.auditFn = typeof auditFn === 'function' ? auditFn : auditProject;
    this.autoReleaseFn = typeof autoReleaseFn === 'function' ? autoReleaseFn : autoReleaseMergedProject;
    this.canAutoPublish = typeof canAutoPublish === 'function' ? canAutoPublish : () => true;
    this.matrix = matrix;
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => ({});
    this.getLinkedNodes = typeof getLinkedNodes === 'function' ? getLinkedNodes : () => [];
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => new Date();
    this.customSleepFn = typeof sleepFn === 'function' ? sleepFn : null;
    this._activePromise = null;
    this._cancelSleep = null;
    this.state = this._load();
  }

  _load() {
    const fallback = { version: 1, projects: {}, runner: emptyRunner() };
    if (!this.storePath || !fs.existsSync(this.storePath)) return fallback;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const projects = parsed?.projects && typeof parsed.projects === 'object' ? parsed.projects : {};
      for (const proj of Object.values(projects)) {
        for (const it of (Array.isArray(proj?.items) ? proj.items : [])) if (it?.status === 'in_progress') it.status = 'pending';
      }
      return { version: 1, projects, runner: { ...emptyRunner(), ...(parsed?.runner || {}), running: false, currentItemId: '' } };
    } catch { return fallback; }
  }
  _save() {
    if (!this.storePath) return;
    this.state.runner.updatedAt = this.nowFn().toISOString();
    atomicWriteJson(this.storePath, this.state);
  }
  _ensureProject(rootAbs) {
    if (!this.state.projects[rootAbs]) this.state.projects[rootAbs] = { items: [], updatedAt: this.nowFn().toISOString() };
    if (!Array.isArray(this.state.projects[rootAbs].items)) this.state.projects[rootAbs].items = [];
    return this.state.projects[rootAbs];
  }
  _resolveProjectKey(projectPath = '') {
    const raw = String(projectPath || '').trim();
    return raw ? path.resolve(raw) : (this.state.runner.projectPath || Object.keys(this.state.projects)[0] || '');
  }
  _pendingProposals(rootAbs) {
    const list = this.selfHealer?.listProposals?.({ status: 'pending' })?.proposals;
    return Array.isArray(list) ? list.filter((p) => p && path.resolve(String(p.projectPath || '')) === rootAbs) : [];
  }

  enqueueIssues(projectPath, issues = [], { maxRetries = DEFAULT_MAX_RETRIES } = {}) {
    const rawPath = String(projectPath || '').trim();
    if (!rawPath) return { ok: false, error: 'PROJECT_PATH_MISSING', projectPath: '', added: 0, counts: computeCounts([]), queue: [], handled: false };
    if (projectPath === 'full') return { ok: false, error: 'QUEUE_FULL', projectPath: '', added: 0, counts: computeCounts([]), queue: [], handled: false };
    const rootAbs = path.resolve(rawPath);
    if (!rootAbs || !fs.existsSync(rootAbs)) return { ok: false, error: 'PROJECT_PATH_MISSING', projectPath: rootAbs, added: 0, counts: computeCounts([]), queue: [] };
    const proj = this._ensureProject(rootAbs);
    const seen = new Set(proj.items.map((it) => String(it?.fingerprint || '')).filter(Boolean));
    for (const p of this._pendingProposals(rootAbs)) { const fp = String(p.issueFingerprint || p.issue?.fingerprint || ''); if (fp) seen.add(fp); }
    const nowIso = this.nowFn().toISOString();
    let added = 0;
    for (const rawIssue of (Array.isArray(issues) ? issues : [])) {
      if (!rawIssue?.file) continue;
      const fp = String(rawIssue.fingerprint || computeIssueFingerprint(rawIssue));
      if (seen.has(fp)) continue;
      seen.add(fp);
      proj.items.push({
        id: `hq-${crypto.randomBytes(4).toString('hex')}`, fingerprint: fp, projectPath: rootAbs,
        issue: { ...rawIssue, fingerprint: fp }, status: 'pending', attempts: 0,
        maxRetries: Math.max(1, Number(maxRetries) || DEFAULT_MAX_RETRIES),
        lastError: '', branch: '', proposalId: '', createdAt: nowIso, updatedAt: nowIso
      });
      added += 1;
    }
    sortQueueItems(proj.items);
    proj.updatedAt = nowIso;
    this._save();
    return { ok: true, projectPath: rootAbs, added, counts: computeCounts(proj.items), queue: proj.items.map((i) => ({ ...i })) };
  }

  rescanProject(projectPath, { runTests = true, maxRetries = DEFAULT_MAX_RETRIES } = {}) {
    const rootAbs = path.resolve(String(projectPath || ''));
    if (!rootAbs || !fs.existsSync(rootAbs)) return { ok: false, error: 'PROJECT_PATH_MISSING', projectPath: rootAbs, added: 0, counts: computeCounts([]), queue: [] };
    const audit = this.auditFn(rootAbs, { runTests });
    return this.enqueueIssues(rootAbs, audit?.issues || [], { maxRetries });
  }

  async rescanProjectAsync(projectPath, { runTests = true, maxRetries = DEFAULT_MAX_RETRIES } = {}) {
    const rootAbs = path.resolve(String(projectPath || ''));
    if (!rootAbs || !fs.existsSync(rootAbs)) return { ok: false, error: 'PROJECT_PATH_MISSING', projectPath: rootAbs, added: 0, counts: computeCounts([]), queue: [] };
    const audit = this.auditFn === auditProject
      ? await auditProjectAsync(rootAbs, { runTests })
      : await Promise.resolve(this.auditFn(rootAbs, { runTests }));
    return this.enqueueIssues(rootAbs, audit?.issues || [], { maxRetries });
  }

  getNextPendingItems(projectPath, limit = 2) {
    const key = this._resolveProjectKey(projectPath);
    const items = key && this.state.projects[key]?.items ? this.state.projects[key].items : [];
    sortQueueItems(items);
    return items.filter((i) => i && i.status === 'pending').slice(0, Math.max(1, Number(limit) || 1));
  }

  updateItem(projectPath, itemId, patch = {}) {
    const key = this._resolveProjectKey(projectPath);
    const items = key && this.state.projects[key]?.items ? this.state.projects[key].items : [];
    const it = items.find((x) => x && x.id === itemId);
    if (!it) return null;
    Object.assign(it, patch, { updatedAt: this.nowFn().toISOString() });
    this._save();
    return it;
  }

  getQueueStatus({ projectPath = '' } = {}) {
    const key = this._resolveProjectKey(projectPath);
    const items = key && this.state.projects[key]?.items ? this.state.projects[key].items : [];
    return { ok: true, projectPath: key, running: Boolean(this.state.runner.running), paused: Boolean(this.state.runner.paused), runner: { ...this.state.runner }, counts: computeCounts(items), items: items.map((i) => ({ ...i })) };
  }

  pause() {
    Object.assign(this.state.runner, { paused: true, running: false, stopReason: 'PAUSED_BY_USER' });
    if (typeof this._cancelSleep === 'function') { const c = this._cancelSleep; this._cancelSleep = null; c(); }
    this._save();
    return { ok: true, paused: true, status: this.getQueueStatus({ projectPath: this.state.runner.projectPath }) };
  }

  markProposalResolved(idOrBranch, nextStatus = 'done') {
    const key = String(idOrBranch || '').trim();
    if (!key) return false;
    const status = nextStatus === 'skipped' ? 'skipped' : 'done';
    let changed = false;
    const nowIso = this.nowFn().toISOString();
    for (const proj of Object.values(this.state.projects)) {
      for (const it of (proj?.items || [])) {
        if (it.proposalId === key || it.branch === key) { it.status = status; it.updatedAt = nowIso; changed = true; }
      }
    }
    if (changed) this._save();
    return changed;
  }

  _sleepAbortable(ms) {
    const dur = Math.max(0, Number(ms) || 0);
    if (dur <= 0 || this.state.runner.paused) return Promise.resolve();
    if (this.customSleepFn) return Promise.resolve(this.customSleepFn(dur));
    return new Promise((resolve) => {
      const t = setTimeout(() => { this._cancelSleep = null; resolve(); }, dur);
      this._cancelSleep = () => { clearTimeout(t); resolve(); };
    });
  }

  async _targetName(targetNodeId, fallback) {
    if (!targetNodeId) return fallback || 'Swarm Worker';
    try {
      const nodes = await Promise.resolve(this.getLinkedNodes());
      const m = Array.isArray(nodes) ? nodes.find((n) => n && (n.nodeId === targetNodeId || n.id === targetNodeId)) : null;
      return m?.name || m?.nodeName || targetNodeId;
    } catch { return targetNodeId; }
  }

  startContinuous(opts = {}) {
    if (this._activePromise) return Promise.resolve({ ok: false, code: 'ALREADY_RUNNING', error: 'Heal queue is already running', status: this.getQueueStatus({ projectPath: opts.projectPath }) });
    const rootAbs = path.resolve(String(opts.projectPath || ''));
    if (!rootAbs || !fs.existsSync(rootAbs)) return Promise.resolve({ ok: false, code: 'PROJECT_PATH_MISSING', error: 'Project path missing', projectPath: rootAbs });
    this._activePromise = this._runLoop({ ...opts, rootAbs });
    return this._activePromise;
  }

  _checkBreaker(rootAbs, proposalsCap, infraCap) {
    if (this.state.runner.paused) return 'PAUSED_BY_USER';
    if (this._pendingProposals(rootAbs).length >= proposalsCap) return 'MAX_PENDING_PROPOSALS_REACHED';
    if (this.state.runner.consecutiveInfraFailures >= infraCap) return 'INFRA_CIRCUIT_BREAKER';
    return '';
  }

  async _tryAutoPublish({ item, proposal, rootAbs, cfg, toNodeId, toNodeName, stepNum, batchTotal, runVerifyFn, retriesCap }) {
    if (!this.canAutoPublish({ projectPath: rootAbs, proposal })) return { published: false, skipped: true };
    const relLabel = `🚀 [Auto-Release ${stepNum}/${batchTotal}] ${proposal.branch}`;
    const relFlowId = this.matrix?.beginFlow?.({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId, toNodeName, actionType: 'ai-work', actionLabel: relLabel, sourceType: 'daily_task', taskLabel: relLabel, engine: 'auto-release', model: 'git', detail: proposal.branch });
    try {
      const approveRes = await this.selfHealer.approveBranch(proposal.id, { runVerifyFn });
      if (!approveRes?.ok || !approveRes?.merged) return { published: false, error: approveRes?.reason || 'MERGE_FAILED' };
      const relRes = await this.autoReleaseFn({ projectPath: rootAbs, proposal, baseBranch: proposal.baseBranch || 'main', runVerifyFn });
      if (!relRes?.ok) return { published: false, error: relRes?.reason || 'AUTO_RELEASE_FAILED' };
      Object.assign(item, { status: 'done', branch: String(proposal.branch || ''), proposalId: String(proposal.id || ''), releasedVersion: String(relRes.version || ''), lastError: '' });
      return { published: true, version: String(relRes.version || '') };
    } catch (err) {
      return { published: false, error: String(err?.message || 'AUTO_RELEASE_ERROR').slice(0, 240) };
    } finally {
      if (relFlowId) this.matrix?.endFlow?.(relFlowId, { status: item.status === 'done' ? 'done' : 'error', detail: item.releasedVersion || item.lastError || '' });
    }
  }

  async _runLoop({ rootAbs, preferredNodeIds = [], maxPendingProposals = DEFAULT_MAX_PENDING_PROPOSALS, cooldownMs = DEFAULT_COOLDOWN_MS, maxRetries = DEFAULT_MAX_RETRIES, infraFailLimit = DEFAULT_INFRA_FAIL_LIMIT, rescanFirst = true, runTests = true, autoPublish = false, taskId = '', callModelFn = null, runVerifyFn = null }) {
    const runner = this.state.runner;
    const proj = this._ensureProject(rootAbs);
    const prefs = Array.isArray(preferredNodeIds) ? [...new Set(preferredNodeIds.map((x) => String(x || '').trim()).filter(Boolean))] : [];
    const retriesCap = Math.max(1, Number(maxRetries) || DEFAULT_MAX_RETRIES);
    const proposalsCap = Math.max(1, Number(maxPendingProposals) || DEFAULT_MAX_PENDING_PROPOSALS);
    const infraCap = Math.max(1, Number(infraFailLimit) || DEFAULT_INFRA_FAIL_LIMIT);
    let processed = 0, proposed = 0, released = 0, skipped = 0;

    Object.assign(runner, { running: true, paused: false, projectPath: rootAbs, currentIndex: 0, currentItemId: '', consecutiveInfraFailures: 0, stopReason: '', startedAt: this.nowFn().toISOString() });
    this._save();
    try {
      if (rescanFirst) this.rescanProject(rootAbs, { runTests, maxRetries: retriesCap });
      runner.totalInBatch = proj.items.filter((i) => i.status === 'pending').length;
      this._save();
      while (runner.running && !runner.paused) {
        const stop = this._checkBreaker(rootAbs, proposalsCap, infraCap);
        if (stop) { runner.stopReason = stop; break; }
        sortQueueItems(proj.items);
        const item = proj.items.find((i) => i.status === 'pending');
        if (!item) { runner.stopReason = 'QUEUE_EMPTY'; break; }

        const stepNum = processed + 1;
        const batchTotal = Math.max(runner.totalInBatch, stepNum);
        const offset = prefs.length > 1 ? (stepNum - 1) % prefs.length : 0;
        const stepPrefs = prefs.length > 1 ? [...prefs.slice(offset), ...prefs.slice(0, offset)] : prefs;
        Object.assign(item, { status: 'in_progress', updatedAt: this.nowFn().toISOString() });
        Object.assign(runner, { currentIndex: stepNum, currentItemId: item.id });
        this._save();

        const cfg = this.getConfig() || {};
        const toNodeId = stepPrefs[0] || cfg.nodeId || '';
        const toNodeName = await this._targetName(toNodeId, path.basename(rootAbs));
        const taskLabel = `🔁 [Self-Heal ${stepNum}/${batchTotal}] ${shortLabel(item.issue)}`;
        const flowId = this.matrix?.beginFlow?.({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId, toNodeName, actionType: 'ai-work', actionLabel: taskLabel, sourceType: 'daily_task', taskLabel, engine: 'react-coder', model: 'self-heal', detail: `${item.issue.file}:${item.issue.line || 1}` });
        let res = null;
        try {
          res = await this.selfHealer.runSelfHealForProject({ projectPath: rootAbs, preferredNodeIds: stepPrefs, taskId, runTests, targetIssue: item.issue, callModelFn, runVerifyFn });
        } catch (err) { res = { ok: false, reason: err?.message || 'HEAL_ERROR' }; }
        finally { if (flowId) this.matrix?.endFlow?.(flowId, { status: res?.ok && res?.proposal ? 'done' : 'error', detail: res?.reason || res?.proposal?.branch || '' }); }

        item.updatedAt = this.nowFn().toISOString();
        if (res?.ok && res?.proposal) {
          Object.assign(item, { status: 'proposed', branch: String(res.proposal.branch || ''), proposalId: String(res.proposal.id || ''), lastError: '' });
          runner.consecutiveInfraFailures = 0; processed += 1;
          if (autoPublish) {
            const pub = await this._tryAutoPublish({ item, proposal: res.proposal, rootAbs, cfg, toNodeId, toNodeName, stepNum, batchTotal, runVerifyFn, retriesCap });
            if (pub.published) released += 1;
            else if (pub.skipped) proposed += 1;
            else {
              item.attempts = Number(item.attempts || 0) + 1;
              item.lastError = pub.error || 'AUTO_RELEASE_FAILED';
              if (item.attempts >= Math.max(1, Number(item.maxRetries) || retriesCap)) { item.status = 'skipped'; skipped += 1; }
              else item.status = 'pending';
            }
          } else { proposed += 1; }
        } else if (isInfraFailureReason(res?.reason)) {
          runner.consecutiveInfraFailures += 1;
          Object.assign(item, { lastError: String(res?.reason || 'INFRA_ERROR').slice(0, 240), status: 'pending' });
        } else {
          runner.consecutiveInfraFailures = 0;
          item.attempts = Number(item.attempts || 0) + 1;
          item.lastError = String(res?.reason || 'VERIFY_FAILED').slice(0, 240);
          if (item.attempts >= Math.max(1, Number(item.maxRetries) || retriesCap)) { item.status = 'skipped'; skipped += 1; processed += 1; }
          else item.status = 'pending';
        }
        this._save();
        const postStop = this._checkBreaker(rootAbs, proposalsCap, infraCap);
        if (postStop) { runner.stopReason = postStop; break; }
        if (proj.items.some((i) => i.status === 'pending')) {
          await this._sleepAbortable(cooldownMs);
          if (runner.paused) { runner.stopReason = 'PAUSED_BY_USER'; break; }
        }
      }
      runner.stopReason = runner.stopReason || (runner.paused ? 'PAUSED_BY_USER' : 'QUEUE_EMPTY');
      return { ok: true, projectPath: rootAbs, stopReason: runner.stopReason, processed, proposed, released, skipped, counts: computeCounts(proj.items), runner: { ...runner } };
    } finally {
      Object.assign(runner, { running: false, currentItemId: '' });
      this._cancelSleep = null; this._activePromise = null; this._save();
    }
  }
}
