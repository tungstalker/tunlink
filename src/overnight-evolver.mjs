import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { validateProposalJson } from './post-task-evolution.mjs';
import { evaluateSafetyGuard } from './tunlink-rules.mjs';
import { checkDiskCapGuard, DISK_HARD_CAP_PERCENT } from './disk-watch.mjs';
import {
  evaluateChangedFilesPolicy,
  EvolutionStrikeTracker,
  buildEvolutionEscalationPayload,
  upsertEvolutionEscalation,
  shouldTriggerAutonomousDevelop
} from './evolution/index.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_OVERNIGHT_CONFIG = Object.freeze({
  enabled: true,
  maxCyclesPerWindow: 72,
  windowMs: 12 * 60 * 60 * 1000,
  consecutiveFailureThreshold: 2,
  cooldownMs: 45 * 60 * 1000,
  maxCyclesStored: 40,
  testTimeoutMs: 45_000,
  schedulerIntervalMs: 8 * 60 * 1000,
  initialDelayMs: 60_000,
  minFreeRamGb: 4,
  maxDiskUsedPercent: DISK_HARD_CAP_PERCENT,
  autonomousDevelopEnabled: true,
  maxAutonomousReleasesPerWindow: 24
});

export const CORE_REGRESSION_TESTS = Object.freeze([
  'tests/swarm-anti-hang.test.mjs',
  'tests/swarm-peer-healer.test.mjs',
  'tests/project-orchestrator.test.mjs',
  'tests/durable-task-evolution.test.mjs',
  'tests/alliance-global-mesh.test.mjs'
]);

const HARD_BLOCK_STATES = new Set(['GAMING', 'HEAVY_GPU']);

function anonymizeInsight(raw = '') {
  return String(raw || '')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[lan-ip]')
    .replace(/(?:\/home\/|\/media\/|\/Users\/)[A-Za-z0-9._\-/ ]+/g, '[local-path]')
    .replace(/\b(?:sk|ghp|AIza|xoxb|glpat)-[A-Za-z0-9_\-]{12,}\b/g, '[redacted-key]')
    .trim()
    .slice(0, 600);
}

function parseTestSummary(stdout = '', stderr = '') {
  const text = `${stdout}\n${stderr}`;
  const passMatch = text.match(/ℹ pass (\d+)/);
  const failMatch = text.match(/ℹ fail (\d+)/);
  const totalMatch = text.match(/ℹ tests (\d+)/);
  const pass = passMatch ? Number(passMatch[1]) : 0;
  const fail = failMatch ? Number(failMatch[1]) : 0;
  const total = totalMatch ? Number(totalMatch[1]) : pass + fail;
  return { total, pass, fail };
}

/**
 * Autonomous, constitution-guarded overnight co-evolution & supervision loop.
 * Runs ONLY when host is IDLE (never during GAMING/HEAVY_GPU or P0 peer healing).
 * Never mutates production source code or protected files directly.
 */
export class OvernightEvolver {
  constructor({
    dataDir = '',
    repoRoot = process.cwd(),
    config = {},
    getHostState = () => 'IDLE',
    isPeerHealingActive = () => false,
    checkDiskGuardFn = null,
    collectSnapshotFn = null,
    runRegressionTestsFn = null,
    runChaosSuiteFn = null,
    enqueueTraceFn = null,
    reflectWithLocalAiFn = null,
    publishAllianceKnowledgeFn = null,
    brainConsolidateFn = null,
    autonomousDevelopFn = null,
    onCycleCompleteFn = null,
    helpRequests = null,
    getArchLinkUrl = null,
    nowFn = () => Date.now()
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.repoRoot = String(repoRoot || process.cwd());
    this.logPath = this.dataDir ? path.join(this.dataDir, 'overnight-evolution-log.json') : '';
    this.config = { ...DEFAULT_OVERNIGHT_CONFIG, ...(config || {}) };
    this.getHostState = getHostState;
    this.isPeerHealingActive = isPeerHealingActive;
    this.checkDiskGuardFn = typeof checkDiskGuardFn === 'function' ? checkDiskGuardFn : null;
    this.collectSnapshotFn = collectSnapshotFn;
    this.runRegressionTestsFn = runRegressionTestsFn;
    this.runChaosSuiteFn = runChaosSuiteFn;
    this.enqueueTraceFn = enqueueTraceFn;
    this.reflectWithLocalAiFn = reflectWithLocalAiFn;
    this.publishAllianceKnowledgeFn = publishAllianceKnowledgeFn;
    this.brainConsolidateFn = typeof brainConsolidateFn === 'function' ? brainConsolidateFn : null;
    this.autonomousDevelopFn = typeof autonomousDevelopFn === 'function' ? autonomousDevelopFn : null;
    this.onCycleCompleteFn = typeof onCycleCompleteFn === 'function' ? onCycleCompleteFn : null;
    this.helpRequests = helpRequests;
    this.getArchLinkUrl = typeof getArchLinkUrl === 'function' ? getArchLinkUrl : null;
    this.strikeTracker = new EvolutionStrikeTracker({ maxStrikes: Number(this.config.consecutiveFailureThreshold || 2) });
    this.nowFn = nowFn;

    this.running = false;
    this._timer = null;
    this.cycles = [];
    this.latestSnapshot = null;
    this.stats = {
      totalCycles: 0,
      passedCycles: 0,
      failedCycles: 0,
      skippedCycles: 0,
      proposalsGenerated: 0,
      proposalsRejected: 0,
      alliancePublished: 0,
      consecutiveFailures: 0,
      cooldownUntil: 0,
      lastRunAt: 0
    };
    this._loadState();
  }

  _loadState() {
    if (!this.logPath) return;
    try {
      if (!fs.existsSync(this.logPath)) return;
      const raw = JSON.parse(fs.readFileSync(this.logPath, 'utf8'));
      if (Array.isArray(raw?.cycles)) {
        this.cycles = raw.cycles.slice(-this.config.maxCyclesStored);
      }
      if (raw?.latestSnapshot && typeof raw.latestSnapshot === 'object') {
        this.latestSnapshot = raw.latestSnapshot;
      }
      if (raw?.stats && typeof raw.stats === 'object') {
        this.stats = { ...this.stats, ...raw.stats };
      }
    } catch {
      // Ignore corrupt persisted state and start clean.
    }
  }

  _saveState() {
    if (!this.logPath) return;
    try {
      const payload = {
        updatedAt: this.nowFn(),
        latestSnapshot: this.latestSnapshot,
        stats: this.stats,
        cycles: this.cycles.slice(-this.config.maxCyclesStored)
      };
      atomicWriteFileSync(this.logPath, JSON.stringify(payload, null, 2));
    } catch {
      // Non-fatal persistence error.
    }
  }

  _recentWindowCycles(now) {
    const cutoff = now - Number(this.config.windowMs || DEFAULT_OVERNIGHT_CONFIG.windowMs);
    return this.cycles.filter((c) => Number(c?.at || 0) >= cutoff);
  }

  async _defaultRunRegressionTests() {
    const existing = CORE_REGRESSION_TESTS.filter((rel) =>
      fs.existsSync(path.join(this.repoRoot, rel))
    );
    if (!existing.length) {
      return { ok: true, total: 0, pass: 0, fail: 0, suites: [], durationMs: 0, excerpt: 'no_suites_found' };
    }
    const t0 = this.nowFn();
    try {
      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        ['--test', ...existing],
        {
          cwd: this.repoRoot,
          timeout: Math.max(5_000, Number(this.config.testTimeoutMs || 45_000)),
          maxBuffer: 2 * 1024 * 1024
        }
      );
      const summary = parseTestSummary(stdout, stderr);
      return {
        ok: summary.fail === 0,
        ...summary,
        suites: existing,
        durationMs: Math.max(0, this.nowFn() - t0),
        excerpt: ''
      };
    } catch (err) {
      const summary = parseTestSummary(err?.stdout || '', err?.stderr || '');
      return {
        ok: false,
        total: summary.total,
        pass: summary.pass,
        fail: Math.max(1, summary.fail),
        suites: existing,
        durationMs: Math.max(0, this.nowFn() - t0),
        excerpt: String(err?.stderr || err?.stdout || err?.message || '').slice(0, 600)
      };
    }
  }

  canRun({ force = false } = {}) {
    const now = this.nowFn();
    if (!this.config.enabled && !force) {
      return { allowed: false, reason: 'disabled' };
    }
    if (this.running) {
      return { allowed: false, reason: 'already_running' };
    }
    const hostState = String(this.getHostState?.() || 'IDLE').toUpperCase();
    if (HARD_BLOCK_STATES.has(hostState)) {
      return { allowed: false, reason: `host_state_blocked:${hostState}`, hostState };
    }
    if (!force && hostState !== 'IDLE') {
      return { allowed: false, reason: `host_not_idle:${hostState}`, hostState };
    }
    if (this.isPeerHealingActive?.()) {
      return { allowed: false, reason: 'peer_healing_active' };
    }
    const maxDiskPct = Number(this.config.maxDiskUsedPercent || DISK_HARD_CAP_PERCENT);
    const diskCheck = this.checkDiskGuardFn
      ? this.checkDiskGuardFn({ maxUsedPercent: maxDiskPct })
      : checkDiskCapGuard({
          paths: [this.dataDir, this.repoRoot].filter(Boolean),
          maxUsedPercent: maxDiskPct
        });
    if (diskCheck && diskCheck.allowed === false) {
      const pct = diskCheck.blockedBy?.[0]?.usedPercent ?? maxDiskPct;
      return { allowed: false, reason: `disk_cap_exceeded:${pct}%`, diskGuard: diskCheck };
    }
    if (!force && this.stats.cooldownUntil && now < this.stats.cooldownUntil) {
      return { allowed: false, reason: 'cooldown_active', cooldownUntil: this.stats.cooldownUntil };
    }
    const windowCount = this._recentWindowCycles(now).length;
    if (!force && windowCount >= Number(this.config.maxCyclesPerWindow || 6)) {
      return { allowed: false, reason: 'window_cap_reached', windowCount };
    }
    return { allowed: true, hostState };
  }

  async runCycle({ force = false, reason = 'scheduled', preferredNodeIds = [] } = {}) {
    const gate = this.canRun({ force });
    if (!gate.allowed) {
      this.stats.skippedCycles += 1;
      this._saveState();
      return { ok: false, skipped: true, reason: gate.reason, hostState: gate.hostState };
    }

    this.running = true;
    const startedAt = this.nowFn();
    const cycleId = `ov-${crypto.randomBytes(4).toString('hex')}`;
    const prefIds = Array.isArray(preferredNodeIds)
      ? [...new Set(preferredNodeIds.map((x) => String(x || '').trim()).filter(Boolean))]
      : [];
    const cycle = {
      id: cycleId,
      at: startedAt,
      reason: String(reason || 'scheduled'),
      hostState: gate.hostState,
      preferredNodeIds: prefIds,
      ok: false,
      snapshotSummary: null,
      testResult: null,
      proposals: [],
      rejectedProposals: 0,
      alliancePublished: false,
      warnings: []
    };

    try {
      // 1) Collect Swarm & Hardware Snapshot (dependency-safe)
      let snapshot = null;
      if (typeof this.collectSnapshotFn === 'function') {
        try {
          snapshot = await this.collectSnapshotFn();
        } catch (err) {
          cycle.warnings.push(`snapshot_failed:${err?.message || 'error'}`);
        }
      }
      if (snapshot && typeof snapshot === 'object') {
        this.latestSnapshot = { ...snapshot, capturedAt: startedAt };
        cycle.snapshotSummary = {
          version: String(snapshot.version || ''),
          onlineNodes: Number(snapshot.onlineNodes ?? snapshot.nodes?.filter?.((n) => n?.online !== false).length ?? 0),
          driftedNodes: Number(snapshot.driftedNodes || 0),
          freeRamGb: snapshot.freeRamGb ?? null,
          diskFreeGb: snapshot.diskFreeGb ?? null,
          diskUsedPercent: snapshot.diskUsedPercent ?? null,
          resumableRuns: Number(snapshot.resumableRuns || 0),
          activeIncidents: Number(snapshot.activeIncidents || 0)
        };
        const maxDiskPct = Number(this.config.maxDiskUsedPercent || DISK_HARD_CAP_PERCENT);
        if (snapshot.diskUsedPercent !== null && snapshot.diskUsedPercent !== undefined) {
          const usedPct = Number(snapshot.diskUsedPercent);
          if (Number.isFinite(usedPct) && usedPct >= maxDiskPct) {
            cycle.warnings.push(`disk_cap_skip:${usedPct}%`);
            this.stats.skippedCycles += 1;
            this._saveState();
            return { ok: false, skipped: true, reason: `disk_cap_exceeded:${usedPct}%`, cycle };
          }
        }
        if (!force && snapshot.freeRamGb !== null && snapshot.freeRamGb !== undefined) {
          const ram = Number(snapshot.freeRamGb);
          if (Number.isFinite(ram) && ram < Number(this.config.minFreeRamGb || 4)) {
            cycle.warnings.push(`low_ram_skip:${ram}GB`);
            this.stats.skippedCycles += 1;
            this._saveState();
            return { ok: false, skipped: true, reason: `low_ram:${ram}GB`, cycle };
          }
        }
      }

      // 2) Run Core Regression Tests in isolated child process
      const runner = typeof this.runRegressionTestsFn === 'function'
        ? this.runRegressionTestsFn
        : () => this._defaultRunRegressionTests();
      let testResult;
      try {
        testResult = await runner();
      } catch (err) {
        testResult = { ok: false, total: 0, pass: 0, fail: 1, durationMs: 0, excerpt: err?.message || 'test_runner_error' };
      }
      cycle.testResult = {
        ok: Boolean(testResult?.ok),
        total: Number(testResult?.total || 0),
        pass: Number(testResult?.pass || 0),
        fail: Number(testResult?.fail || 0),
        durationMs: Number(testResult?.durationMs || 0),
        excerpt: String(testResult?.excerpt || '').slice(0, 400)
      };

      // 2b) Run 7-scenario Swarm Chaos Self-Test if wired
      let chaosOk = true;
      if (typeof this.runChaosSuiteFn === 'function') {
        try {
          const ch = await this.runChaosSuiteFn();
          chaosOk = Boolean(ch?.ok);
          cycle.chaosResult = {
            ok: chaosOk,
            passed: Number(ch?.passed || 0),
            total: Number(ch?.total || 0),
            scorePct: Number(ch?.scorePct || 0),
            failedIds: Array.isArray(ch?.scenarios)
              ? ch.scenarios.filter((s) => !s.ok).map((s) => s.id)
              : []
          };
        } catch (err) {
          chaosOk = false;
          cycle.chaosResult = { ok: false, passed: 0, total: 0, scorePct: 0, failedIds: ['chaos_runner_error'] };
          cycle.warnings.push(`chaos_failed:${err?.message || 'error'}`);
        }
      }

      // 3) Enqueue concise trace into postTaskEvolution (non-fatal)
      if (typeof this.enqueueTraceFn === 'function') {
        try {
          this.enqueueTraceFn({
            goal: `overnight_supervision:${cycleId}`,
            steps: 2,
            errors: cycle.testResult.ok ? [] : [cycle.testResult.excerpt || 'regression_failed'],
            retries: 0,
            latencyMs: Math.max(0, this.nowFn() - startedAt),
            pass: cycle.testResult.ok
          });
        } catch (err) {
          cycle.warnings.push(`trace_enqueue_failed:${err?.message || 'error'}`);
        }
      }

      // 4) Ask Local AI Swarm for 1-2 safe proposals and validate strictly
      if (typeof this.reflectWithLocalAiFn === 'function') {
        try {
          const rawProposals = await this.reflectWithLocalAiFn(snapshot, cycle.testResult, { preferredNodeIds: prefIds });
          const arr = Array.isArray(rawProposals) ? rawProposals.slice(0, 2) : [];
          for (const prop of arr) {
            const schemaCheck = validateProposalJson(prop);
            const safetyCheck = evaluateSafetyGuard({ text: JSON.stringify(prop || {}) });
            const propFiles = [
              ...(Array.isArray(prop?.files) ? prop.files : []),
              ...(Array.isArray(prop?.targetFiles) ? prop.targetFiles : []),
              ...(Array.isArray(prop?.changedFiles) ? prop.changedFiles : [])
            ].filter(Boolean);
            const tierCheck = propFiles.length > 0
              ? evaluateChangedFilesPolicy(propFiles, { actor: 'local-ai' })
              : { allowed: true, tier: 3, decision: 'AUTO_PROMOTE' };
            if (!schemaCheck.valid || safetyCheck?.allowed === false || !tierCheck.allowed || tierCheck.decision === 'BLOCK_LAYER1') {
              cycle.rejectedProposals += 1;
              this.stats.proposalsRejected += 1;
              continue;
            }
            cycle.proposals.push({
              id: String(prop.id),
              type: String(prop.type),
              title: String(prop.title).slice(0, 120),
              summary: String(prop.summary || '').slice(0, 400),
              max_steps: Number(prop.max_steps ?? prop.maxSteps ?? 3),
              evolutionTier: tierCheck.tier,
              evolutionDecision: tierCheck.decision
            });
            this.stats.proposalsGenerated += 1;
          }
        } catch (err) {
          cycle.warnings.push(`reflector_failed:${err?.message || 'error'}`);
        }
      }

      // 5) Publish anonymized optimization insight to Alliance Mesh on pass (non-fatal)
      if (cycle.testResult.ok && cycle.proposals.length > 0 && typeof this.publishAllianceKnowledgeFn === 'function') {
        try {
          const top = cycle.proposals[0];
          const safeTitle = anonymizeInsight(top.title);
          const safeSummary = anonymizeInsight(top.summary);
          const guard = evaluateSafetyGuard({ text: `${safeTitle}\n${safeSummary}` });
          if (guard?.allowed !== false && safeTitle) {
            const pubRes = await this.publishAllianceKnowledgeFn({
              type: 'optimization_insight',
              title: safeTitle,
              summary: safeSummary,
              tags: ['overnight-evolver', top.type],
              payload: {
                pass: cycle.testResult.pass,
                total: cycle.testResult.total,
                proposalType: top.type
              }
            });
            if (pubRes?.ok !== false) {
              cycle.alliancePublished = true;
              this.stats.alliancePublished += 1;
            }
          }
        } catch (err) {
          cycle.warnings.push(`alliance_publish_failed:${err?.message || 'error'}`);
        }
      }

      // 5b) Dreaming memory consolidation (merge duplicates, decay HOT->WARM->COLD, flag weak skills)
      if (this.brainConsolidateFn) {
        try {
          cycle.brainConsolidation = await this.brainConsolidateFn();
        } catch (err) {
          cycle.warnings.push(`brain_consolidate_failed:${err?.message || 'error'}`);
        }
      }

      // 5c) Guarded Autonomous Swarm R&D (web research -> isolated worktree -> verify -> auto-release)
      if (this.autonomousDevelopFn) {
        const recentReleases = this._recentWindowCycles(this.nowFn())
          .filter((c) => Boolean(c?.autonomousDevelop?.published || c?.autonomousDevelop?.ok && c?.autonomousDevelop?.result?.published)).length;
        const devGate = shouldTriggerAutonomousDevelop({
          enabled: Boolean(this.config.autonomousDevelopEnabled),
          hostState: gate.hostState,
          peerHealingActive: Boolean(this.isPeerHealingActive?.()),
          diskOk: true,
          testsOk: Boolean(cycle.testResult.ok && chaosOk),
          recentAutoReleases: recentReleases,
          maxReleasesPerWindow: Number(this.config.maxAutonomousReleasesPerWindow || 4)
        });
        if (devGate.allow) {
          try {
            cycle.autonomousDevelop = await this.autonomousDevelopFn({
              snapshot,
              testResult: cycle.testResult,
              proposals: cycle.proposals,
              preferredNodeIds: prefIds
            });
          } catch (err) {
            cycle.warnings.push(`autonomous_develop_failed:${err?.message || 'error'}`);
          }
        } else {
          cycle.autonomousDevelop = { skipped: true, reason: devGate.reason };
        }
      }

      cycle.ok = cycle.testResult.ok && chaosOk;
      cycle.durationMs = Math.max(0, this.nowFn() - startedAt);

      this.stats.totalCycles += 1;
      this.stats.lastRunAt = this.nowFn();
      if (cycle.ok) {
        this.stats.passedCycles += 1;
        this.stats.consecutiveFailures = 0;
        this.stats.cooldownUntil = 0;
        this.strikeTracker.recordSuccess('overnight-evolver');
      } else {
        this.stats.failedCycles += 1;
        this.stats.consecutiveFailures += 1;
        const strike = this.strikeTracker.recordFailure('overnight-evolver', {
          reason: cycle.testResult?.excerpt || (chaosOk ? 'cycle_failed' : 'chaos_failed'),
          decision: 'CYCLE_FAILED'
        });
        if (strike.shouldEscalate && this.helpRequests?.create) {
          try {
            const archUrl = this.getArchLinkUrl ? this.getArchLinkUrl() : '';
            upsertEvolutionEscalation(
              this.helpRequests,
              buildEvolutionEscalationPayload({
                taskKey: 'overnight-evolver',
                title: `Overnight Evolver Escalation (${cycle.id})`,
                changedFiles: [],
                gateResult: {
                  decision: 'CYCLE_FAILED',
                  tier: 2,
                  summary: cycle.testResult?.excerpt || 'Overnight regression/chaos cycle failed repeatedly.'
                },
                archLinkUrl: archUrl,
                strikes: strike.strikes,
                maxStrikes: strike.maxStrikes,
                source: { nodeName: 'OvernightEvolver', engine: 'overnight-evolver', by: 'OvernightEvolver' }
              }),
              { issueId: cycle.id }
            );
          } catch {}
        }
        if (this.stats.consecutiveFailures >= Number(this.config.consecutiveFailureThreshold || 2)) {
          this.stats.cooldownUntil = this.nowFn() + Number(this.config.cooldownMs || 45 * 60 * 1000);
        }
      }

      this.cycles.push(cycle);
      if (this.cycles.length > this.config.maxCyclesStored) {
        this.cycles = this.cycles.slice(-this.config.maxCyclesStored);
      }
      this._saveState();
      if (typeof this.onCycleCompleteFn === 'function') {
        try {
          this.onCycleCompleteFn({ cycle, stats: { ...this.stats } });
        } catch {}
      }
      return { ok: true, cycle, stats: { ...this.stats } };
    } finally {
      this.running = false;
    }
  }

  getStatus() {
    const lastCycle = this.cycles.length ? this.cycles[this.cycles.length - 1] : null;
    return {
      enabled: Boolean(this.config.enabled),
      running: this.running,
      schedulerActive: Boolean(this._timer),
      hostState: String(this.getHostState?.() || 'IDLE').toUpperCase(),
      peerHealingActive: Boolean(this.isPeerHealingActive?.()),
      stats: { ...this.stats },
      lastCycle,
      recentCycles: this.cycles.slice(-10),
      latestSnapshot: this.latestSnapshot,
      config: { ...this.config }
    };
  }

  buildMorningReport() {
    const generatedAt = this.nowFn();
    const recent = this.cycles.slice(-10);
    const last = recent.length ? recent[recent.length - 1] : null;
    const snap = this.latestSnapshot || {};
    const summary = {
      totalCycles: this.stats.totalCycles,
      passedCycles: this.stats.passedCycles,
      failedCycles: this.stats.failedCycles,
      proposalsGenerated: this.stats.proposalsGenerated,
      proposalsRejected: this.stats.proposalsRejected,
      alliancePublished: this.stats.alliancePublished,
      lastStatus: last ? (last.ok ? 'PASS' : 'FAIL') : 'NONE',
      hostState: String(this.getHostState?.() || 'IDLE').toUpperCase()
    };
    const lines = [
      `# Báo cáo giám sát & tự tiến hóa TunLink`,
      `- Thời điểm: ${new Date(generatedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`,
      `- Trạng thái máy: **${summary.hostState}** | Phiên bản: **${snap.version || 'N/A'}**`,
      `- Vòng tiến hóa: **${summary.passedCycles}/${summary.totalCycles} PASS** (lỗi: ${summary.failedCycles}, bỏ qua: ${this.stats.skippedCycles})`,
      `- Đề xuất Local AI an toàn: **${summary.proposalsGenerated}** (chặn unsafe: ${summary.proposalsRejected}) | Đã chia sẻ Liên minh: **${summary.alliancePublished}**`
    ];
    if (snap.onlineNodes !== undefined) {
      lines.push(`- Swarm nodes online: **${snap.onlineNodes}** | Lệch phiên bản: **${snap.driftedNodes || 0}** | Sự cố đang mở: **${snap.activeIncidents || 0}**`);
    }
    if (last?.testResult) {
      lines.push(`- Lần kiểm chứng gần nhất (${last.id}): **${last.ok ? 'PASS' : 'FAIL'}** (${last.testResult.pass}/${last.testResult.total} tests, ${last.testResult.durationMs}ms)`);
    }
    if (last?.chaosResult) {
      lines.push(`- Chaos self-test 7 kịch bản: **${last.chaosResult.passed}/${last.chaosResult.total} PASS (${last.chaosResult.scorePct}%)**${last.chaosResult.failedIds?.length ? ` • lỗi: ${last.chaosResult.failedIds.join(', ')}` : ''}`);
    }
    if (last?.proposals?.length) {
      lines.push(`- Đề xuất mới nhất:`);
      for (const p of last.proposals) {
        lines.push(`  - [${p.type}] ${p.title}`);
      }
    }
    if (this.stats.cooldownUntil > generatedAt) {
      const mins = Math.ceil((this.stats.cooldownUntil - generatedAt) / 60_000);
      lines.push(`- ⚠️ Đang tạm nghỉ an toàn (cooldown): còn ~${mins} phút`);
    }
    return {
      ok: true,
      generatedAt,
      summary,
      latestSnapshot: this.latestSnapshot,
      recentCycles: recent,
      stats: { ...this.stats },
      markdown: lines.join('\n')
    };
  }

  startScheduler(intervalMs = this.config.schedulerIntervalMs, { initialDelayMs = this.config.initialDelayMs } = {}) {
    this.stopScheduler();
    const every = Math.max(60_000, Number(intervalMs) || DEFAULT_OVERNIGHT_CONFIG.schedulerIntervalMs);
    const delay = Number(initialDelayMs) || 0;
    if (delay > 0) {
      this._initialTimer = setTimeout(() => {
        this._initialTimer = null;
        this.runCycle({ force: false, reason: 'scheduled-initial' }).catch(() => {});
      }, delay);
      this._initialTimer.unref?.();
    }
    this._timer = setInterval(() => {
      this.runCycle({ force: false, reason: 'scheduled' }).catch(() => {});
    }, every);
    this._timer.unref?.();
    return true;
  }

  stopScheduler() {
    if (this._initialTimer) {
      clearTimeout(this._initialTimer);
      this._initialTimer = null;
    }
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}
