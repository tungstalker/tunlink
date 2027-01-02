/**
 * Owner-Exclusive 24/7 Dual-Brain Continuous Swarm Evolution Orchestrator (Layer 2 `evolution`).
 * Coordinates 2+ Brain nodes (e.g. Tungs-Mac-Mini + Quangs-Mac-Mini Splash 35B) in parallel:
 * Audit -> Dual-Brain Discovery -> Parallel Coder + Companion Pre-Analysis/Cross-Review ->
 * Optional Safe Auto-Release -> Seamless Next Task & Next Cycle, with live Topology flows.
 */
import fs from 'node:fs';
import path from 'node:path';
import { LAYER1_FROZEN_KERNEL, LAYER1_SECURITY_FILES, PROTECTED_DEV_PATH_RE } from './tier-policy.mjs';
import { computeIssueFingerprint } from './project-audit-scanner.mjs';
import { autoReleaseMergedProject, FORBIDDEN_RELEASE_PATH_RE } from './project-auto-release.mjs';
import { isInfraFailureReason } from './project-heal-queue.mjs';

export const SWARM_24X7_STATE_FILENAME = 'swarm-24x7-state.json';
export const DEFAULT_INTER_TASK_MS = 5_000;
export const DEFAULT_INTER_CYCLE_MS = 15_000;
export const DEFAULT_INFRA_BACKOFF_MS = 60_000;

const LAYER1_SET = new Set([...LAYER1_FROZEN_KERNEL, ...LAYER1_SECURITY_FILES]);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'dist', 'build', 'coverage', 'tests', 'test', '.cache', '.next']);
const CODE_EXT_RE = /\.(?:mjs|js|cjs|html|css)$/i;
const toPosix = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
const shortText = (s, n = 38) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

function atomicWriteJson(filePath, data) { fs.mkdirSync(path.dirname(filePath), { recursive: true }); const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, filePath); }

function scoreBrain(node) {
  const models = [
    ...(Array.isArray(node?.splashModels) ? node.splashModels : []),
    ...(Array.isArray(node?.omlxModels) ? node.omlxModels : []),
    ...(Array.isArray(node?.models) ? node.models : []),
    ...(node?.activeModel ? [node.activeModel] : [])
  ].map((m) => String(m?.name || m || '').trim()).filter(Boolean);
  const det = (Array.isArray(node?.detected_engines) ? node.detected_engines : []).find((e) => e?.running && ['splash', 'omlx'].includes(String(e.type || '').toLowerCase()));
  const eng = (node?.splashAvailable || det?.type === 'splash') ? 'splash' : ((node?.omlxAvailable || det?.type === 'omlx') ? 'omlx' : (node?.ollamaAvailable ? 'local-ai' : ''));
  const model = models[0] || det?.active_models?.[0] || '';
  const sizeM = model.match(/(\d+(?:\.\d+)?)\s*b\b/i);
  const paramScore = sizeM ? Number(sizeM[1]) * 3 : (model ? 20 : 0);
  const engBonus = (eng === 'splash' || eng === 'omlx') ? 60 : (eng === 'local-ai' ? 10 : 0);
  return { engine: eng || 'local-ai', model, score: paramScore + engBonus + Number(node?.vramGb || node?.gpu?.vramGb || 0) * 0.5 };
}

export function resolveBrainNodes(nodes = [], preferredNodeIds = []) {
  const list = (Array.isArray(nodes) ? nodes : []).filter((n) => n && n.online !== false && String(n.platform || '').toLowerCase() !== 'android' && String(n.deviceType || '').toLowerCase() !== 'mobile');
  const prefs = [...new Set((Array.isArray(preferredNodeIds) ? preferredNodeIds : []).map((x) => String(x || '').trim()).filter(Boolean))];
  const prefRank = new Map(prefs.map((id, i) => [id, i]));
  const ranked = list.map((n) => {
    const nid = String(n.nodeId || n.id || '').trim();
    const s = scoreBrain(n);
    return { nodeId: nid, nodeName: String(n.nodeName || n.name || nid), engine: s.engine, model: s.model, score: s.score, prefIdx: prefRank.has(nid) ? prefRank.get(nid) : 999 };
  }).filter((x) => x.nodeId && (x.prefIdx < 999 || x.model || x.engine === 'splash' || x.engine === 'omlx'))
    .sort((a, b) => (a.prefIdx - b.prefIdx) || (b.score - a.score));
  const preferredOnline = ranked.filter((x) => x.prefIdx < 999);
  if (preferredOnline.length > 0) return preferredOnline;
  const topScore = ranked[0]?.score || 0;
  return ranked.filter((x) => topScore - x.score <= 40);
}

export function selectDiscoveryBatch(projectPath, cursor = 0, batchSize = 6) {
  const rootAbs = path.resolve(String(projectPath || ''));
  if (!rootAbs || !fs.existsSync(rootAbs)) return { files: [], nextCursor: 0, totalFiles: 0 };
  let stats;
  try { stats = fs.statSync(rootAbs); } catch { return { files: [], nextCursor: 0, totalFiles: 0 }; }
  if (!stats.isDirectory()) return { files: [], nextCursor: 0, totalFiles: 0 };
  const all = [];
  const walk = (abs) => {
    if (all.length >= 400) return;
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of ents) {
      if (all.length >= 400) return;
      const next = path.join(abs, ent.name);
      if (ent.isDirectory()) { if (!SKIP_DIRS.has(ent.name)) walk(next); continue; }
      const rel = toPosix(path.relative(rootAbs, next));
      if (!CODE_EXT_RE.test(rel) || LAYER1_SET.has(rel) || PROTECTED_DEV_PATH_RE.test(rel) || FORBIDDEN_RELEASE_PATH_RE.test(rel) || /\.test\./i.test(rel)) continue;
      all.push(rel);
    }
  };
  for (const sub of ['src', 'public']) if (fs.existsSync(path.join(rootAbs, sub))) walk(path.join(rootAbs, sub));
  if (all.length === 0) walk(rootAbs);
  if (all.length === 0) return { files: [], nextCursor: 0, totalFiles: 0 };
  const count = Math.max(1, Math.min(all.length, Number(batchSize) || 6));
  const start = Math.max(0, Number(cursor) || 0) % all.length;
  const files = Array.from({ length: count }, (_, i) => all[(start + i) % all.length]);
  return { files, nextCursor: (start + count) % all.length, totalFiles: all.length };
}

export function parseDiscoveredIssuesJson(rawReply = '', allowedFiles = []) {
  const txt = String(rawReply || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  if (!txt) return [];
  let parsed = null;
  for (const cand of [txt, txt.match(/\[[\s\S]*\]/)?.[0], txt.match(/\{[\s\S]*\}/)?.[0]].filter(Boolean)) {
    try { parsed = JSON.parse(cand); break; } catch {}
  }
    const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.issues) ? parsed.issues : []);
  const allowSet = Array.isArray(allowedFiles) && allowedFiles.length > 0 ? new Set(allowedFiles.map(toPosix)) : null;
  const out = [];
  for (const it of rawList) {
    if (!it || typeof it !== 'object') continue;
    const file = toPosix(it.file), message = String(it.message || it.title || it.summary || '').trim().slice(0, 220);
    if (!file || !message || LAYER1_SET.has(file) || PROTECTED_DEV_PATH_RE.test(file) || FORBIDDEN_RELEASE_PATH_RE.test(file) || (allowSet && !allowSet.has(file))) continue;
    const prioRaw = String(it.priority || it.severity || 'P2').toUpperCase();
    const issue = { priority: ['P0', 'P1', 'P2'].includes(prioRaw) ? prioRaw : 'P2', category: String(it.category || 'ai_audit').trim().slice(0, 40) || 'ai_audit', file, line: Math.max(1, Number(it.line) || 1), symbol: String(it.symbol || '').trim().slice(0, 64), message };
    out.push({ ...issue, fingerprint: computeIssueFingerprint(issue) });
  }
  return out.slice(0, 6);
}

export class SwarmContinuousOrchestrator {
  constructor(opts = {}) {
    this.dataDir = String(opts.dataDir || '').trim();
    this.rootDir = String(opts.rootDir || '').trim();
    this.storePath = this.dataDir ? path.join(this.dataDir, SWARM_24X7_STATE_FILENAME) : '';
    this.healQueue = opts.healQueue || null; this.selfHealer = opts.selfHealer || null; this.matrix = opts.matrix || null;
    this.callSwarmNodeFn = typeof opts.callSwarmNodeFn === 'function' ? opts.callSwarmNodeFn : null;
    this.autoReleaseFn = typeof opts.autoReleaseFn === 'function' ? opts.autoReleaseFn : autoReleaseMergedProject;
    this.canAutoPublish = typeof opts.canAutoPublish === 'function' ? opts.canAutoPublish : () => false;
    this.getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({});
    this.getLinkedNodes = typeof opts.getLinkedNodes === 'function' ? opts.getLinkedNodes : () => [];
    this.nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : () => new Date();
    this.customSleepFn = typeof opts.sleepFn === 'function' ? opts.sleepFn : null;
    this._activePromise = null; this._cancelSleep = null; this._transitionFlowId = null; this._preAnalysis = new Map();
    this.state = this._load();
  }

  _load() {
    const base = { version: 1, running: false, paused: false, projectPath: '', cycleCount: 0, auditedFileCursor: 0, currentPhase: 'idle', activeBrains: [], stopReason: '', startedAt: null, updatedAt: null, stats: { cyclesCompleted: 0, discovered: 0, fixed: 0, reviewed: 0, released: 0, skipped: 0, lastError: '' }, recentEvents: [] };
    if (!this.storePath || !fs.existsSync(this.storePath)) return base;
    try {
      const rawContent = fs.readFileSync(this.storePath, 'utf8');
      if (!rawContent || !rawContent.trim()) return base;
      const p = JSON.parse(rawContent);
      if (!p || typeof p !== 'object') return base;
      return { ...base, ...p, running: false, activeBrains: [], stats: { ...base.stats, ...(p?.stats && typeof p.stats === 'object' ? p.stats : {}) }, recentEvents: Array.isArray(p?.recentEvents) ? p.recentEvents.slice(0, 30) : [] };
    } catch { return base; }
  }

  async _safeCall(fn, fallback = null) {
    if (typeof fn !== 'function') return fallback;
    try {
      const res = await fn();
      return res !== undefined ? res : fallback;
    } catch (err) {
      this._logEvent(`SAFE_CALL_ERR: ${String(err?.message || err).slice(0, 100)}`);
      return fallback;
    }
  }
  _save() { if (this.storePath) { this.state.updatedAt = this.nowFn().toISOString(); atomicWriteJson(this.storePath, this.state); } }
  _logEvent(msg) { this.state.recentEvents.unshift({ at: this.nowFn().toISOString(), msg: String(msg || '').slice(0, 180) }); if (this.state.recentEvents.length > 30) this.state.recentEvents.length = 30; }

  getStatus() {
    const q = this.healQueue?.getQueueStatus?.({ projectPath: this.state.projectPath }) || null;
    return { ok: true, ...this.state, stats: { ...this.state.stats }, activeBrains: this.state.activeBrains.map((b) => ({ ...b })), queueCounts: q?.counts || { pending: 0, in_progress: 0, proposed: 0, skipped: 0, done: 0, total: 0 } };
  }

  pause() {
    Object.assign(this.state, { paused: true, running: false, currentPhase: 'paused', stopReason: 'PAUSED_BY_USER', activeBrains: [] });
    if (this._transitionFlowId) { this.matrix?.endFlow?.(this._transitionFlowId, { status: 'done', detail: 'Tạm dừng bởi Owner' }); this._transitionFlowId = null; }
    if (typeof this._cancelSleep === 'function') { const c = this._cancelSleep; this._cancelSleep = null; c(); }
    this._save();
    return { ok: true, paused: true, status: this.getStatus() };
  }

  _sleepAbortable(ms) {
    const dur = Math.max(0, Number(ms) || 0);
    if (dur <= 0 || this.state.paused) return Promise.resolve();
    if (this.customSleepFn) return Promise.resolve(this.customSleepFn(dur));
    return new Promise((resolve) => { const t = setTimeout(() => { this._cancelSleep = null; resolve(); }, dur); this._cancelSleep = () => { clearTimeout(t); resolve(); }; });
  }
  async _withFlow(params, fn) {
    const fid = this.matrix?.beginFlow?.({ actionType: 'ai-work', sourceType: 'evolution', ...params });
    const hb = fid ? setInterval(() => { try { this.matrix?.updateFlow?.(fid, { detail: params.detail || params.taskLabel }); } catch {} }, 30_000) : null;
    if (hb?.unref) hb.unref();
    let ok = true, endDetail = '';
    try { const out = await fn(fid); if (out && out.ok === false) { ok = false; endDetail = String(out.reason || out.error || ''); } return out; }
    catch (err) { ok = false; endDetail = String(err?.message || err); throw err; }
    finally { if (hb) clearInterval(hb); if (fid) this.matrix?.endFlow?.(fid, { status: ok ? 'done' : 'error', detail: endDetail || params.detail || '' }); }
  }

  async _sleepWithFlow(cfg, primary, ms, taskLabel, detail = '') {
    if (ms <= 0 || this.state.paused) return;
    this._transitionFlowId = this.matrix?.beginFlow?.({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: primary.nodeId, toNodeName: primary.nodeName, actionType: 'ai-work', sourceType: 'evolution', engine: 'swarm-24x7', model: primary.model || 'dual-brain', taskLabel, detail });
    await this._sleepAbortable(ms);
    if (this._transitionFlowId) { this.matrix?.endFlow?.(this._transitionFlowId, { status: 'done' }); this._transitionFlowId = null; }
  }

  start24x7(opts = {}) {
    if (this._activePromise) return Promise.resolve({ ok: true, alreadyRunning: true, status: this.getStatus() });
    const rawPath = String(opts.projectPath || '__self__').trim();
    const rootAbs = path.resolve(String((!rawPath || rawPath === '__self__') ? this.rootDir : rawPath));
    if (!rootAbs || !fs.existsSync(rootAbs)) return Promise.resolve({ ok: false, code: 'PROJECT_PATH_MISSING', error: 'Project path missing', projectPath: rootAbs });
    this._activePromise = this._runLoop({ ...opts, rootAbs });
    return this._activePromise;
  }

  async _discoverWithDualBrains({ rootAbs, brains, cycleNum, cfg }) {
    if (!this.callSwarmNodeFn || !Array.isArray(brains) || brains.length === 0) return 0;
    const batch = selectDiscoveryBatch(rootAbs, this.state.auditedFileCursor, Math.max(4, brains.length * 3));
    if (batch.files.length === 0) return 0;
    this.state.auditedFileCursor = batch.nextCursor;
    const active = brains.slice(0, 2), half = Math.ceil(batch.files.length / active.length);
    this.state.activeBrains = active.map((b, idx) => ({ nodeId: b.nodeId, nodeName: b.nodeName, role: idx === 0 ? 'Brain #1 Backend/Routing' : 'Brain #2 UI/Security', model: b.model }));
    this._save();
    const settled = await Promise.all(active.map((brain, idx) => {
      const slice = batch.files.slice(idx * half, (idx + 1) * half);
      if (slice.length === 0) return Promise.resolve([]);
      const snippets = slice.map((rel) => { try { return `--- ${rel} ---\n${fs.readFileSync(path.join(rootAbs, rel), 'utf8').slice(0, 2200)}`; } catch { return ''; } }).join('\n');
      const roleDesc = idx === 0 ? 'backend bugs, routing, failover, crash risks' : 'frontend UI dead buttons, missing handlers, XSS/security, perf';
      const prompt = `Strict bug audit (${roleDesc}). Report ONLY real verifiable bugs with exact line & behavior; NO style nits; NEVER touch Layer 1 frozen files. Return STRICT JSON array ONLY (max 3 items, [] if none): [{"priority":"P1|P2","category":"ai_audit","file":"<exact rel path>","line":1,"symbol":"<fn/id>","message":"<concise bug>"}]\n\n${snippets}`;
      const label = `🧬 [24/7 C#${cycleNum} • Brain #${idx + 1} Khám phá] ${slice.map((f) => path.basename(f)).join(', ')}`;
      return this._withFlow({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: brain.nodeId, toNodeName: brain.nodeName, engine: brain.engine, model: brain.model || '35B', taskLabel: label, actionLabel: label, detail: slice.join(', ') }, async () => parseDiscoveredIssuesJson((await this.callSwarmNodeFn({ targetNodeId: brain.nodeId, model: brain.model, prompt }))?.reply, slice)).catch(() => []);
    }));
    const merged = settled.flat();
    this.state.activeBrains = [];
    if (merged.length > 0 && this.healQueue?.enqueueIssues) {
      const enq = this.healQueue.enqueueIssues(rootAbs, merged);
      this.state.stats.discovered += Number(enq?.added || 0);
      this._logEvent(`C#${cycleNum}: Dual-Brain phát hiện ${enq?.added || 0} việc mới`);
      return Number(enq?.added || 0);
    }
    return 0;
  }

  async _runLoop({ rootAbs, preferredNodeIds = [], autoPublish = false, interTaskDelayMs = DEFAULT_INTER_TASK_MS, interCycleDelayMs = DEFAULT_INTER_CYCLE_MS, infraBackoffMs = DEFAULT_INFRA_BACKOFF_MS, maxCycles = 0, maxRetries = 2, infraFailLimit = 3, runTests = true, taskId = '', callModelFn = null, runVerifyFn = null }) {
    Object.assign(this.state, { running: true, paused: false, projectPath: rootAbs, stopReason: '', startedAt: this.nowFn().toISOString() });
    this._save();
    let consecutiveInfra = 0, stepIndex = 0;
    const cyclesCap = Math.max(0, Number(maxCycles) || 0), retriesCap = Math.max(1, Number(maxRetries) || 2), infraCap = Math.max(1, Number(infraFailLimit) || 3);

    try {
      while (this.state.running && !this.state.paused && (cyclesCap === 0 || this.state.cycleCount < cyclesCap)) {
        this.state.cycleCount += 1;
        const cycleNum = this.state.cycleCount, cfg = this.getConfig() || {};
        const linkedNodesRaw = await Promise.resolve(this.getLinkedNodes()).catch(() => []);
        const brains = resolveBrainNodes(linkedNodesRaw, preferredNodeIds);
        if (brains.length === 0 && Array.isArray(linkedNodesRaw) && linkedNodesRaw.length > 0) {
          this._logEvent(`C#${cycleNum}: HEALTH_MONITOR_FAIL peer-not-found / offline nodes detected`);
        }
        const primary = brains[0] || { nodeId: cfg.nodeId || 'fallback-hub', nodeName: cfg.nodeName || 'Hub', engine: 'local-ai', model: 'self-heal' };

        this.state.currentPhase = 'audit'; this._save();
        await this._withFlow({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: primary.nodeId, toNodeName: primary.nodeName, engine: primary.engine, model: primary.model || 'scanner', taskLabel: `🧬 [24/7 C#${cycleNum} • Quét lỗi] Audit dự án`, actionLabel: `Quét lỗi C#${cycleNum}`, detail: rootAbs }, async () => {
          if (typeof this.healQueue?.rescanProjectAsync === 'function') await this.healQueue.rescanProjectAsync(rootAbs, { runTests, maxRetries: retriesCap });
          else this.healQueue?.rescanProject?.(rootAbs, { runTests, maxRetries: retriesCap });
          return { ok: true };
        }).catch(() => {});

        if (this.state.paused) break;
        let pending = this.healQueue?.getNextPendingItems?.(rootAbs, 2) || [];
        if (pending.length === 0) {
          this.state.currentPhase = 'discover'; this._save();
          await this._discoverWithDualBrains({ rootAbs, brains, cycleNum, cfg });
          pending = this.healQueue?.getNextPendingItems?.(rootAbs, 2) || [];
        }

        while (this.state.running && !this.state.paused && pending.length > 0) {
          const [item, nextItem] = pending;
          const coder = brains.length > 0 ? brains[stepIndex % brains.length] : primary;
          const companion = brains.length >= 2 ? brains[(stepIndex + 1) % brains.length] : null;
          const rotatedPrefs = brains.length > 0 ? [...brains.slice(stepIndex % brains.length), ...brains.slice(0, stepIndex % brains.length)].map((b) => b.nodeId) : preferredNodeIds;
          const qc = this.healQueue.getQueueStatus({ projectPath: rootAbs })?.counts || {};
          const curIdx = (qc.done || 0) + (qc.proposed || 0) + 1;
          const totalBatch = Math.max(curIdx, (qc.pending || 0) + (qc.done || 0) + (qc.proposed || 0));

          this.state.currentPhase = 'work';
          this.healQueue.updateItem(rootAbs, item.id, { status: 'in_progress' });
          this.state.activeBrains = [{ nodeId: coder.nodeId, nodeName: coder.nodeName, role: `Coder (${shortText(item.issue?.file, 24)})`, model: coder.model }, ...(companion ? [{ nodeId: companion.nodeId, nodeName: companion.nodeName, role: nextItem ? `Phân tích trước #${curIdx + 1}` : 'Cross-Review', model: companion.model }] : [])];
          this._save();

          const hint = this._preAnalysis.get(item.fingerprint) || '';
          const issueForFix = hint ? { ...item.issue, message: `${item.issue.message} [Brain hint: ${shortText(hint, 120)}]` } : item.issue;
          const coderLabel = `🧬 [24/7 C#${cycleNum} • Brain #${(stepIndex % Math.max(1, brains.length)) + 1} Sửa ${curIdx}/${totalBatch}] ${shortText(item.issue?.message || item.issue?.file)}`;
          const coderJob = this._withFlow({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: coder.nodeId, toNodeName: coder.nodeName, engine: coder.engine, model: coder.model || '35B', taskLabel: coderLabel, actionLabel: coderLabel, detail: `${item.issue?.file}:${item.issue?.line || 1}` }, () =>
            this.selfHealer.runSelfHealForProject({ projectPath: rootAbs, preferredNodeIds: rotatedPrefs, taskId, runTests, targetIssue: issueForFix, callModelFn, runVerifyFn })
          ).catch((err) => ({ ok: false, reason: err?.message || 'HEAL_ERROR' }));

          const compLabel = nextItem ? `🧠 [24/7 C#${cycleNum} • Brain #${((stepIndex + 1) % Math.max(1, brains.length)) + 1} Phân tích #${curIdx + 1}] ${shortText(nextItem.issue?.file, 26)}` : `🧠 [24/7 C#${cycleNum} • Brain #${((stepIndex + 1) % Math.max(1, brains.length)) + 1} Rà soát song song] ${shortText(item.issue?.file, 24)}`;
          const companionJob = (companion && this.callSwarmNodeFn)
            ? this._withFlow({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: companion.nodeId, toNodeName: companion.nodeName, engine: companion.engine, model: companion.model || '35B', taskLabel: compLabel, actionLabel: 'Dual-Brain Companion', detail: nextItem?.issue?.file || item.issue?.file || '' }, async () => {
              const resp = await this.callSwarmNodeFn({ targetNodeId: companion.nodeId, model: companion.model, prompt: `Give a 2-sentence root-cause & safe fix hint (no Layer 1 edits) for: ${JSON.stringify(nextItem?.issue || item.issue)}` });
              if (nextItem?.fingerprint && (resp?.reply || typeof resp === 'string')) this._preAnalysis.set(nextItem.fingerprint, String(resp?.reply ?? resp).slice(0, 240));
              return { ok: true };
            }).catch(() => ({ ok: false })) : Promise.resolve({ ok: true });

          const [res] = await Promise.all([coderJob, companionJob]);
          stepIndex += 1;

          if (res?.ok && res?.proposal) {
            consecutiveInfra = 0; this.state.stats.fixed += 1;
            let reviewOk = true;
            if (companion && this.callSwarmNodeFn) {
              const rvLabel = `🔍 [24/7 C#${cycleNum} • Cross-Review] ${shortText(res.proposal.branch, 30)}`;
              await this._withFlow({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: companion.nodeId, toNodeName: companion.nodeName, engine: companion.engine, model: companion.model || '35B', taskLabel: rvLabel, actionLabel: rvLabel, detail: res.proposal.branch }, async () => {
                const rv = await this.callSwarmNodeFn({ targetNodeId: companion.nodeId, model: companion.model, prompt: `Review diff for regressions or Layer 1 violations. Reply PASS or REJECT + reason:\n${String(res.proposal.diffPreview || '').slice(0, 2400)}` });
                if (/^\s*REJECT\b/i.test(String(rv?.reply ?? rv ?? ''))) reviewOk = false;
                this.state.stats.reviewed += 1;
                return { ok: reviewOk };
              }).catch(() => {});
            }
            if (autoPublish && reviewOk && this.canAutoPublish({ projectPath: rootAbs, proposal: res.proposal })) {
              const relLabel = `🚀 [24/7 C#${cycleNum} • Auto-Release] ${shortText(res.proposal.branch, 28)}`;
              const relOut = await this._withFlow({ fromNodeId: cfg.nodeId || '', fromNodeName: cfg.nodeName || 'Hub', toNodeId: coder.nodeId, toNodeName: coder.nodeName, engine: 'auto-release', model: 'git', taskLabel: relLabel, actionLabel: relLabel, detail: res.proposal.branch }, async () => {
                const ap = await this.selfHealer.approveBranch(res.proposal.id, { runVerifyFn });
                return (ap?.ok && ap?.merged) ? this.autoReleaseFn({ projectPath: rootAbs, proposal: res.proposal, baseBranch: res.proposal.baseBranch || 'main', runVerifyFn }) : { ok: false, reason: ap?.reason || 'MERGE_FAILED' };
              }).catch((e) => ({ ok: false, reason: e?.message || 'AUTO_RELEASE_ERROR' }));
              if (relOut?.ok) {
                this.healQueue.updateItem(rootAbs, item.id, { status: 'done', branch: res.proposal.branch, proposalId: res.proposal.id, releasedVersion: relOut.version || '', lastError: '' });
                this.state.stats.released += 1; this._logEvent(`C#${cycleNum}: Tự sửa & phát hành ${relOut.version || res.proposal.branch}`);
              } else { this.healQueue.updateItem(rootAbs, item.id, { status: 'proposed', branch: res.proposal.branch, proposalId: res.proposal.id, lastError: relOut?.reason || '' }); }
            } else {
              this.healQueue.updateItem(rootAbs, item.id, { status: 'proposed', branch: res.proposal.branch, proposalId: res.proposal.id, lastError: reviewOk ? '' : 'CROSS_REVIEW_FLAGGED' });
              this._logEvent(`C#${cycleNum}: Tạo nhánh chờ duyệt ${res.proposal.branch}`);
            }
          } else if (isInfraFailureReason(res?.reason)) {
            consecutiveInfra += 1; this.state.stats.lastError = String(res?.reason || 'INFRA_ERROR').slice(0, 180);
            this.healQueue.updateItem(rootAbs, item.id, { status: 'pending', lastError: this.state.stats.lastError });
            if (consecutiveInfra >= infraCap) {
              if (cyclesCap > 0) { this.state.stopReason = 'INFRA_CIRCUIT_BREAKER'; break; }
              await this._sleepWithFlow(cfg, primary, infraBackoffMs, `⚠️ [24/7 C#${cycleNum} • Chờ Brain hồi phục]`, this.state.stats.lastError);
              consecutiveInfra = 0;
            }
          } else {
            consecutiveInfra = 0;
            const attempts = Number(item.attempts || 0) + 1, hitSkip = attempts >= Math.max(1, Number(item.maxRetries) || retriesCap);
            this.healQueue.updateItem(rootAbs, item.id, { status: hitSkip ? 'skipped' : 'pending', attempts, lastError: String(res?.reason || 'VERIFY_FAILED').slice(0, 180) });
            if (hitSkip) this.state.stats.skipped += 1;
          }

          this.state.activeBrains = []; this._save();
          if (this.state.paused || this.state.stopReason) break;
          pending = this.healQueue?.getNextPendingItems?.(rootAbs, 2) || [];
          if (pending.length > 0) await this._sleepWithFlow(cfg, primary, interTaskDelayMs, `🔄 [24/7 C#${cycleNum}] Xong việc • Chuyển sang lỗi kế tiếp (${pending.length} chờ)`, pending[0]?.issue?.file || '');
        }

        if (this.state.paused || this.state.stopReason) break;
        this.state.stats.cyclesCompleted += 1; this.state.currentPhase = 'cycle_transition'; this._save();
        if (cyclesCap > 0 && this.state.cycleCount >= cyclesCap) { this.state.stopReason = 'MAX_CYCLES_REACHED'; break; }
        await this._sleepWithFlow(cfg, primary, interCycleDelayMs, `🔄 [24/7 C#${cycleNum} → C#${cycleNum + 1}] Đã sửa ${this.state.stats.fixed} • Tiếp tục chu kỳ mới`, 'Continuous 24/7');
      }
      this.state.stopReason = this.state.stopReason || (this.state.paused ? 'PAUSED_BY_USER' : 'STOPPED');
      return { ok: true, stopReason: this.state.stopReason, status: this.getStatus() };
    } finally {
      if (this._transitionFlowId) { this.matrix?.endFlow?.(this._transitionFlowId, { status: 'done' }); this._transitionFlowId = null; }
      Object.assign(this.state, { running: false, activeBrains: [], currentPhase: this.state.paused ? 'paused' : 'idle' });
      this._cancelSleep = null; this._activePromise = null; this._save();
    }
  }
}
