import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { evaluateSafetyGuard } from './tunlink-rules.mjs';

export function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10));
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10));
  if (pa.length < 3 || pb.length < 3 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

export const PEER_HEAL_STAGES = Object.freeze([
  'probe_health',
  'heal_runtime',
  'heal_service_or_update',
  'diagnose_and_escalate'
]);

export const DEFAULT_PEER_HEALER_CONFIG = Object.freeze({
  enabled: true,
  retryCooldownMs: 30_000,
  maxHistory: 50,
  maxAttemptsPerIncident: 3,
  stageTimeoutMs: 15_000
});

function isMobileOrHeadlessPeer(peer = {}) {
  const plat = String(peer.platform || '').toLowerCase();
  const type = String(peer.deviceType || peer.role || '').toLowerCase();
  return plat.includes('android') || plat.includes('ios') || type.includes('mobile') || type.includes('phone');
}

function getPeerGpuScore(peer = {}) {
  const vram = Number(peer.vram_free || peer.vramFreeMb || peer.gpuVramMb || peer.gpu?.vramMb || 0);
  if (vram > 0) return vram;
  return peer.hasGpu || peer.gpu ? 4096 : 0;
}

/**
 * Select healthy online Swarm peers prioritized to rescue a failed peer node.
 * Excludes the failed node itself, offline peers, and peers currently marked healing/unhealthy.
 */
export function selectRescuerPeers(failedNodeId, peers = []) {
  const targetId = String(failedNodeId || '').trim();
  const list = Array.isArray(peers) ? peers : [];
  return list
    .filter((p) => {
      if (!p || !p.nodeId) return false;
      if (String(p.nodeId) === targetId) return false;
      if (p.online === false) return false;
      if (p.healing === true || p.healthStatus === 'offline') return false;
      return true;
    })
    .map((p) => ({
      ...p,
      _score:
        (p.isSelf ? 1_000_000 : 0) +
        (isMobileOrHeadlessPeer(p) ? 0 : 100_000) +
        getPeerGpuScore(p) +
        Math.min(50_000, Number(p.ramFreeMb || p.freeRamMb || 0))
    }))
    .sort((a, b) => b._score - a._score)
    .map(({ _score, ...clean }) => clean);
}

/**
 * Coordinates P0 priority autonomous recovery when any Swarm peer node fails mid-task.
 * Healthy peers pause low-priority background work (e.g., idle evolution) and run escalating
 * safe recovery stages guarded by TunLink's immutable safety rules.
 */
export class SwarmPeerHealer {
  constructor({
    dataDir = '',
    config = {},
    getPeersFn = async () => [],
    probeNodeFn = async () => ({ ok: false, error: 'probe_not_configured' }),
    runRemoteActionFn = async () => ({ ok: false, error: 'action_not_configured' }),
    diagnoseWithAiFn = async () => null,
    notifyTelegramFn = async () => {},
    broadcastSosFn = async () => ({ sent: 0 }),
    getSelfVersionFn = () => '',
    nowFn = () => Date.now()
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.statePath = this.dataDir ? path.join(this.dataDir, 'swarm-peer-healer.json') : '';
    this.config = { ...DEFAULT_PEER_HEALER_CONFIG, ...(config || {}) };
    this.getPeersFn = getPeersFn;
    this.probeNodeFn = probeNodeFn;
    this.runRemoteActionFn = runRemoteActionFn;
    this.diagnoseWithAiFn = diagnoseWithAiFn;
    this.notifyTelegramFn = notifyTelegramFn;
    this.broadcastSosFn = broadcastSosFn;
    this.getSelfVersionFn = getSelfVersionFn;
    this.nowFn = nowFn;

    this.activeIncidents = new Map();
    this.history = [];
    this.stats = {
      totalReports: 0,
      recoveredCount: 0,
      escalatedCount: 0,
      blockedUnsafeSuggestions: 0,
      sosSent: 0,
      sosReceived: 0,
      selfHealAttempts: 0,
      selfHealSucceeded: 0,
      driftNudges: 0
    };
    this._serialChain = Promise.resolve();
    this._monitorTimer = null;
    this._probeFailCounts = new Map();
    this._lastDriftNudgeAt = new Map();
    this._driftAttempts = new Map();
    this._loadState();
  }

  _loadState() {
    if (!this.statePath) return;
    try {
      if (!fs.existsSync(this.statePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (Array.isArray(raw?.history)) {
        this.history = raw.history.slice(-this.config.maxHistory);
      }
      if (Array.isArray(raw?.activeIncidents)) {
        for (const inc of raw.activeIncidents) {
          if (inc?.nodeId && (inc.status === 'open' || inc.status === 'healing' || inc.status === 'needs_human_intervention')) {
            if (/^node-mob-/i.test(String(inc.nodeId)) && /peer_not_found/i.test(String(inc.reason || ''))) {
              this._archiveIncident({ ...inc, status: 'auto_pruned_mobile_relay', resolvedAt: this.nowFn(), resolvedBy: 'auto_pruned_mobile_relay' });
              continue;
            }
            this.activeIncidents.set(String(inc.nodeId), inc);
          }
        }
      }
      if (raw?.stats && typeof raw.stats === 'object') {
        this.stats = { ...this.stats, ...raw.stats };
      }
    } catch {
      // Ignore corrupt persisted state; start fresh.
    }
  }

  _saveState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const payload = {
        updatedAt: this.nowFn(),
        activeIncidents: Array.from(this.activeIncidents.values()),
        history: this.history.slice(-this.config.maxHistory),
        stats: this.stats
      };
      const tmpPath = `${this.statePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2));
      fs.renameSync(tmpPath, this.statePath);
    } catch {
      // Non-fatal persistence error.
    }
  }

  _archiveIncident(incident) {
    this.history.push({ ...incident });
    if (this.history.length > this.config.maxHistory) {
      this.history = this.history.slice(-this.config.maxHistory);
    }
  }

  isHealingPriorityActive() {
    for (const inc of this.activeIncidents.values()) {
      if (inc.status === 'open' || inc.status === 'healing') return true;
    }
    return false;
  }

  getActiveIncidents() {
    return Array.from(this.activeIncidents.values());
  }

  async _safeCall(fn, fallback = { ok: false, error: 'timeout' }) {
    const ms = Math.max(1000, Number(this.config.stageTimeoutMs || 15_000));
    let timer = null;
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ ...fallback, error: 'stage_timeout' }), ms);
          if (typeof timer.unref === 'function') timer.unref();
        })
      ]);
    } catch (err) {
      return { ...fallback, error: err?.message || String(err) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async _runRecovery(incident, errorLog = '') {
    const nodeId = incident.nodeId;
    incident.status = 'healing';
    incident.attempts += 1;
    incident.lastAttemptAt = this.nowFn();
    this._saveState();

    const recordStage = (stage, ok, detail = '') => {
      incident.stages.push({
        stage,
        ok: Boolean(ok),
        detail: String(detail || '').slice(0, 400),
        at: this.nowFn()
      });
    };

    const markRecovered = (stage, by = 'peer_healer') => {
      incident.status = 'recovered';
      incident.recoveredAt = this.nowFn();
      incident.recoveredStage = stage;
      incident.resolvedBy = by;
      this.activeIncidents.delete(nodeId);
      this.stats.recoveredCount += 1;
      this._archiveIncident(incident);
      this._saveState();
      return { ok: true, recovered: true, incident };
    };

    // Refresh rescuer roster.
    let rescuerPeers = [];
    try {
      const peers = await this.getPeersFn();
      rescuerPeers = selectRescuerPeers(nodeId, peers);
    } catch {}
    incident.rescuerPeers = rescuerPeers.map((p) => ({
      nodeId: p.nodeId,
      nodeName: p.nodeName || p.nodeId,
      isSelf: Boolean(p.isSelf),
      platform: p.platform || ''
    }));

    // Stage 1: probe_health
    const s1 = await this._safeCall(() => this.probeNodeFn(nodeId));
    if (s1?.ok) {
      recordStage('probe_health', true, 'Peer responded healthy on direct probe');
      return markRecovered('probe_health');
    }
    recordStage('probe_health', false, s1?.error || 'probe_failed');

    // Stage 2: heal_runtime
    const runtimeActions = ['sleep_runtimes', 'start_ollama', 'clear_hung_busy'];
    const runtimeResults = [];
    for (const action of runtimeActions) {
      const actRes = await this._safeCall(() => this.runRemoteActionFn(nodeId, action));
      runtimeResults.push(`${action}:${actRes?.ok ? 'ok' : actRes?.error || 'fail'}`);
    }
    const s2Probe = await this._safeCall(() => this.probeNodeFn(nodeId));
    if (s2Probe?.ok) {
      recordStage('heal_runtime', true, runtimeResults.join(', '));
      return markRecovered('heal_runtime');
    }
    recordStage('heal_runtime', false, `${runtimeResults.join(', ')} | reprobe:${s2Probe?.error || 'fail'}`);

    // Stage 3: heal_service_or_update
    const serviceActions = ['trigger_watchdog_heal', 'check_ota_update'];
    const serviceResults = [];
    for (const action of serviceActions) {
      const actRes = await this._safeCall(() => this.runRemoteActionFn(nodeId, action));
      serviceResults.push(`${action}:${actRes?.ok ? 'ok' : actRes?.error || 'fail'}`);
    }
    const s3Probe = await this._safeCall(() => this.probeNodeFn(nodeId));
    if (s3Probe?.ok) {
      recordStage('heal_service_or_update', true, serviceResults.join(', '));
      return markRecovered('heal_service_or_update');
    }
    recordStage('heal_service_or_update', false, `${serviceResults.join(', ')} | reprobe:${s3Probe?.error || 'fail'}`);

    // Stage 4: diagnose_and_escalate (with immutable safety guard)
    let rawDiagnosis = '';
    try {
      const aiRes = await this._safeCall(
        () => this.diagnoseWithAiFn({ incident, errorLog, rescuerPeers }),
        null
      );
      if (typeof aiRes === 'string') rawDiagnosis = aiRes;
      else if (aiRes && typeof aiRes === 'object') {
        rawDiagnosis = String(aiRes.suggestion || aiRes.diagnosis || aiRes.summary || aiRes.text || '');
      }
    } catch {}

    const guard = evaluateSafetyGuard({
      command: rawDiagnosis,
      text: rawDiagnosis
    });
    let safeDiagnosis = rawDiagnosis.trim();
    const blockedViolations = guard?.allowed === false ? (guard.violations || []) : [];
    if (blockedViolations.length > 0) {
      this.stats.blockedUnsafeSuggestions += 1;
      const safeReasons = blockedViolations.map((v) => {
        if (typeof v === 'string') return v.replace(/rm\s+-rf/gi, '[destructive-cmd]');
        return String(v.law || v.code || v.reason || 'safety_violation').replace(/rm\s+-rf/gi, '[destructive-cmd]');
      });
      safeDiagnosis = `[BLOCKED BY TUNLINK SAFETY GUARD: ${safeReasons.join('; ')}]`;
    }

    incident.diagnosis = safeDiagnosis.slice(0, 1200);
    incident.blockedViolations = blockedViolations;
    incident.status = 'needs_human_intervention';
    incident.escalatedAt = this.nowFn();
    this.stats.escalatedCount += 1;
    recordStage(
      'diagnose_and_escalate',
      false,
      blockedViolations.length > 0
        ? `Unsafe AI suggestion blocked (${blockedViolations.length} violation(s))`
        : (safeDiagnosis || 'Automated stages exhausted; escalated to human')
    );
    this._saveState();

    const alertLines = [
      `[TunLink P0 Peer-Heal] Node ${incident.nodeName || nodeId} (${nodeId}) needs attention.`,
      `Reason: ${incident.reason}`,
      `Stages tried: probe_health, heal_runtime, heal_service_or_update`,
      safeDiagnosis ? `Diagnosis: ${safeDiagnosis.slice(0, 500)}` : 'Diagnosis: unavailable'
    ];
    await this._safeCall(() => this.notifyTelegramFn(alertLines.join('\n')));

    return { ok: true, recovered: false, escalated: true, incident };
  }

  async reportNodeFailure({ nodeId, nodeName = '', reason = 'node_failure', errorLog = '', taskId = '' } = {}) {
    const cleanId = String(nodeId || '').trim();
    if (!cleanId) return { ok: false, error: 'nodeId_required' };
    if (!this.config.enabled) return { ok: false, error: 'peer_healer_disabled' };
    if (/^node-mob-/i.test(cleanId) && /peer_not_found/i.test(String(reason || ''))) {
      return { ok: true, skipped: true, recovered: false, reason: 'mobile_relay_peer_skipped' };
    }

    this.stats.totalReports += 1;
    const now = this.nowFn();
    const existing = this.activeIncidents.get(cleanId);
    if (existing) {
      const elapsed = now - Number(existing.lastAttemptAt || 0);
      if (existing.status === 'healing' || elapsed < Number(this.config.retryCooldownMs || 30_000)) {
        return { ok: true, deduplicated: true, recovered: false, incident: existing };
      }
      if (existing.attempts >= Number(this.config.maxAttemptsPerIncident || 3)) {
        return { ok: true, deduplicated: true, recovered: false, incident: existing };
      }
      if (reason && !existing.reason.includes(reason)) existing.reason = `${existing.reason}; ${reason}`.slice(0, 240);
      if (taskId) existing.taskId = taskId;
    }

    const incident = existing || {
      id: `heal-${crypto.randomBytes(4).toString('hex')}`,
      nodeId: cleanId,
      nodeName: String(nodeName || cleanId),
      reason: String(reason || 'node_failure').slice(0, 240),
      taskId: String(taskId || ''),
      status: 'open',
      priority: 'P0_PEER_HEAL',
      attempts: 0,
      createdAt: now,
      lastAttemptAt: 0,
      stages: [],
      rescuerPeers: [],
      diagnosis: '',
      blockedViolations: []
    };
    this.activeIncidents.set(cleanId, incident);
    this._saveState();

    // Serialize healing runs so Swarm focuses cleanly on P0 peer recovery.
    const runPromise = this._serialChain.then(() => this._runRecovery(incident, errorLog));
    this._serialChain = runPromise.catch(() => {});
    return runPromise;
  }

  resolveIncident(nodeId, { by = 'manual' } = {}) {
    const cleanId = String(nodeId || '').trim();
    if (!cleanId) return { ok: false, error: 'nodeId_required' };
    const existing = this.activeIncidents.get(cleanId);
    if (!existing) return { ok: true, resolved: false, nodeId: cleanId };

    existing.status = 'recovered';
    existing.recoveredAt = this.nowFn();
    existing.resolvedBy = String(by || 'manual');
    this.activeIncidents.delete(cleanId);
    this.stats.recoveredCount += 1;
    this._archiveIncident(existing);
    this._saveState();
    return { ok: true, resolved: true, incident: existing };
  }

  async reportLocalAiError({ nodeId = '', nodeName = '', reason = 'LOCAL_AI_ERROR', errorLog = '', model = '' } = {}) {
    const cleanId = String(nodeId || '').trim();
    if (!cleanId) return { ok: false, error: 'nodeId_required' };
    this.stats.selfHealAttempts += 1;
    let selfHealed = false;
    try {
      await this._safeCall(() => this.runRemoteActionFn(cleanId, 'sleep_runtimes'));
      await this._safeCall(() => this.runRemoteActionFn(cleanId, 'start_ollama'));
      const check = await this._safeCall(() => this.probeNodeFn(cleanId));
      selfHealed = Boolean(check?.ok);
      if (selfHealed) this.stats.selfHealSucceeded += 1;
    } catch {}

    let sosResult = { sent: 0 };
    if (!selfHealed) {
      this.stats.sosSent += 1;
      sosResult = await this._safeCall(
        () => this.broadcastSosFn({
          failedNodeId: cleanId,
          failedNodeName: String(nodeName || cleanId),
          reason: String(reason || 'LOCAL_AI_ERROR').slice(0, 200),
          errorLog: String(errorLog || '').slice(0, 800),
          model: String(model || ''),
          selfHealed
        }),
        { sent: 0 }
      );
      this._archiveIncident({
        id: `self-${crypto.randomBytes(4).toString('hex')}`,
        nodeId: cleanId,
        nodeName: String(nodeName || cleanId),
        reason: String(reason || 'LOCAL_AI_ERROR').slice(0, 200),
        errorLog: String(errorLog || '').slice(0, 500),
        status: 'sos_broadcast',
        at: this.nowFn(),
        sosSent: Number(sosResult?.sent || 0)
      });
    } else {
      this._archiveIncident({
        id: `self-${crypto.randomBytes(4).toString('hex')}`,
        nodeId: cleanId,
        nodeName: String(nodeName || cleanId),
        reason: String(reason || 'LOCAL_AI_ERROR').slice(0, 200),
        status: 'self_healed',
        recoveredAt: this.nowFn()
      });
    }
    this._saveState();
    return { ok: true, selfHealed, sosSent: Number(sosResult?.sent || 0) };
  }

  async handleIncomingSos({ fromNodeId = '', failedNodeId = '', failedNodeName = '', reason = 'PEER_SOS', errorLog = '' } = {}) {
    const cleanId = String(failedNodeId || '').trim();
    if (!cleanId) return { ok: false, error: 'failedNodeId_required' };
    this.stats.sosReceived += 1;
    this._saveState();
    return this.reportNodeFailure({
      nodeId: cleanId,
      nodeName: String(failedNodeName || cleanId),
      reason: `${reason || 'PEER_SOS'}${fromNodeId ? ` (from ${fromNodeId})` : ''}`,
      errorLog: String(errorLog || '')
    });
  }

  async maybeNudgeVersionDrift(nodeId, probeResult = {}) {
    const pid = String(nodeId || '').trim();
    if (!pid || !probeResult?.ok) return { nudged: false, reason: 'not_eligible' };
    const selfVer = String(this.getSelfVersionFn?.() || '').trim();
    const peerVer = String(probeResult.version || '').trim();
    const hasUpdateAvail = String(probeResult.updaterStatus || '') === 'update-available';
    const isBehind = Boolean(selfVer && peerVer && compareSemver(peerVer, selfVer) < 0);
    if (!hasUpdateAvail && !isBehind) return { nudged: false, reason: 'up_to_date' };
    const now = this.nowFn();
    const lastNudge = Number(this._lastDriftNudgeAt.get(pid) || 0);
    const cooldownMs = 15 * 60 * 1000;
    if (lastNudge && (now - lastNudge) < cooldownMs) {
      return { nudged: false, reason: 'cooldown' };
    }
    this._lastDriftNudgeAt.set(pid, now);
    const attempt = (this._driftAttempts.get(pid) || 0) + 1;
    this._driftAttempts.set(pid, attempt);
    this.stats.driftNudges += 1;
    this._archiveIncident({
      id: `drift-${crypto.randomBytes(4).toString('hex')}`,
      nodeId: pid,
      reason: isBehind ? `VERSION_DRIFT (${peerVer} < ${selfVer})` : 'UPDATE_AVAILABLE_DEFERRED',
      status: 'drift_nudge_sent',
      attempt,
      at: now
    });
    this._saveState();
    Promise.resolve()
      .then(() => this._safeCall(() => this.runRemoteActionFn(pid, 'clear_hung_busy')))
      .then(() => this._safeCall(() => this.runRemoteActionFn(pid, 'check_ota_update')))
      .then(() => {
        if (attempt >= 2) {
          return this._safeCall(() => this.runRemoteActionFn(pid, 'clear_hung_tasks'))
            .then(() => this._safeCall(() => this.runRemoteActionFn(pid, 'restart_tunlink')));
        }
        return null;
      })
      .catch(() => {});
    return { nudged: true, peerVer, selfVer, hasUpdateAvail, isBehind, attempt };
  }

  startHealthMonitor(intervalMs = 45_000) {
    this.stopHealthMonitor();
    const every = Math.max(10_000, Number(intervalMs) || 45_000);
    this._monitorTimer = setInterval(async () => {
      if (!this.config.enabled) return;
      let peers = [];
      try { peers = await this.getPeersFn(); } catch { return; }
      for (const p of Array.isArray(peers) ? peers : []) {
        if (!p || !p.nodeId || p.isSelf || p.online === false) continue;
        const pid = String(p.nodeId);
        const isMobile = isMobileOrHeadlessPeer(p) || /^node-mob-/i.test(pid);
        if (isMobile) {
          const cur = this.activeIncidents.get(pid);
          if (cur && /peer_not_found/i.test(String(cur.reason || ''))) {
            this.resolveIncident(pid, { by: 'mobile_online_skip' });
          }
          continue;
        }
        const isRelay = Boolean(p.viaHub || p.routeType === 'hub-relay');
        const res = await this._safeCall(() => this.probeNodeFn(pid), { ok: false, error: 'probe_timeout' });
        if (res?.ok) {
          this._probeFailCounts.delete(pid);
          if (this.activeIncidents.has(pid)) this.resolveIncident(pid, { by: 'health_monitor_ok' });
          this.maybeNudgeVersionDrift(pid, res).catch(() => {});
        } else if (res?.error === 'peer_not_found' && (isRelay || p.online === true)) {
          this._probeFailCounts.delete(pid);
          const cur = this.activeIncidents.get(pid);
          if (cur && /peer_not_found/i.test(String(cur.reason || ''))) {
            this.resolveIncident(pid, { by: 'relay_peer_online' });
          }
          continue;
        } else {
          const fails = (this._probeFailCounts.get(pid) || 0) + 1;
          this._probeFailCounts.set(pid, fails);
          if (fails >= 2) {
            this._probeFailCounts.set(pid, 0);
            this.reportNodeFailure({
              nodeId: pid,
              nodeName: p.nodeName || pid,
              reason: `HEALTH_MONITOR_FAIL (${res?.error || 'unhealthy'})`
            }).catch(() => {});
          }
        }
      }
    }, every);
    this._monitorTimer.unref?.();
    return true;
  }

  stopHealthMonitor() {
    if (this._monitorTimer) {
      clearInterval(this._monitorTimer);
      this._monitorTimer = null;
    }
  }

  async getStatus() {
    let rescuerPeers = [];
    try {
      const peers = await this.getPeersFn();
      rescuerPeers = selectRescuerPeers('', peers).map((p) => ({
        nodeId: p.nodeId,
        nodeName: p.nodeName || p.nodeId,
        isSelf: Boolean(p.isSelf),
        platform: p.platform || '',
        online: p.online !== false
      }));
    } catch {}
    return {
      ok: true,
      enabled: Boolean(this.config.enabled),
      healthMonitorActive: Boolean(this._monitorTimer),
      healingPriorityActive: this.isHealingPriorityActive(),
      stages: PEER_HEAL_STAGES,
      activeIncidents: this.getActiveIncidents(),
      rescuerPeers,
      stats: { ...this.stats },
      history: this.history.slice(-20),
      config: { ...this.config }
    };
  }
}
