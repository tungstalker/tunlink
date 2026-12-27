import { compareSemver } from './updater.mjs';

export const DEFAULT_HOST_FIRST_CONFIG = Object.freeze({
  enabled: true,
  hostGraceMs: 120_000,
  nudgeCooldownMs: 25_000,
  restartEscalationAttempts: 2
});

/**
 * Coordinates autonomous Host-First Swarm rolling updates.
 * Ensures the Swarm Host updates before worker nodes, automatically unsticks a
 * Host deferred on hung tasks via authorized Watchdog actions (clear-hung-tasks,
 * then one-shot restart-tunlink), and announces new Host versions to workers.
 */
export class HostFirstUpdateCoordinator {
  constructor({
    config = {},
    isSwarmHostFn = () => false,
    getSelfVersionFn = () => '',
    getHostTargetFn = async () => null,
    probeHostHealthFn = async () => ({ ok: false }),
    triggerHostUpdateFn = async () => ({ ok: false }),
    healHostWatchdogFn = async () => ({ ok: false }),
    getOnlinePeersFn = async () => [],
    triggerPeerUpdateFn = async () => false,
    nowFn = () => Date.now()
  } = {}) {
    this.config = { ...DEFAULT_HOST_FIRST_CONFIG, ...(config || {}) };
    this.isSwarmHostFn = isSwarmHostFn;
    this.getSelfVersionFn = getSelfVersionFn;
    this.getHostTargetFn = getHostTargetFn;
    this.probeHostHealthFn = probeHostHealthFn;
    this.triggerHostUpdateFn = triggerHostUpdateFn;
    this.healHostWatchdogFn = healHostWatchdogFn;
    this.getOnlinePeersFn = getOnlinePeersFn;
    this.triggerPeerUpdateFn = triggerPeerUpdateFn;
    this.nowFn = nowFn;

    this._waitStartedAt = 0;
    this._deferUntil = 0;
    this._lastNudgeAt = 0;
    this._stuckNudgeCount = 0;
    this._restartedForVersion = '';
    this.lastEvent = null;
    this.stats = {
      checks: 0,
      deferredForHost: 0,
      hostNudges: 0,
      hostClearHungCalls: 0,
      hostRestartEscalations: 0,
      hostGraceTimeouts: 0,
      swarmAnnouncements: 0,
      peersNotified: 0
    };
  }

  _resetWaitState() {
    this._waitStartedAt = 0;
    this._deferUntil = 0;
    this._stuckNudgeCount = 0;
  }

  isDeferringForHost() {
    return Boolean(this.config.enabled && this._deferUntil > this.nowFn());
  }

  async ensureHostUpdatedFirst({ targetVersion = '', reason = 'worker_update' } = {}) {
    this.stats.checks += 1;
    if (!this.config.enabled) {
      this._resetWaitState();
      return { allowWorkerUpdate: true, reason: 'disabled' };
    }
    if (this.isSwarmHostFn()) {
      this._resetWaitState();
      return { allowWorkerUpdate: true, role: 'host', reason: 'self_is_host' };
    }

    let host = null;
    try {
      host = await this.getHostTargetFn();
    } catch {}
    if (!host || !host.nodeId || host.online === false) {
      this._resetWaitState();
      return { allowWorkerUpdate: true, role: 'worker', reason: 'host_offline_or_unset' };
    }

    let health = null;
    try {
      health = await this.probeHostHealthFn(host.nodeId);
    } catch {
      health = { ok: false, error: 'probe_failed' };
    }
    if (!health?.ok) {
      // Allow worker to proceed only if we aren't actively waiting for a Host restart,
      // or once grace window expires.
      const now = this.nowFn();
      if (this._waitStartedAt && (now - this._waitStartedAt) <= Number(this.config.hostGraceMs || 120_000)) {
        this._deferUntil = now + 20_000;
        return {
          allowWorkerUpdate: false,
          deferredForHost: true,
          reason: 'host_restarting_or_unreachable',
          hostNodeId: host.nodeId,
          hostName: host.nodeName || host.nodeId
        };
      }
      this._resetWaitState();
      return { allowWorkerUpdate: true, role: 'worker', reason: 'host_unreachable' };
    }

    const hostVer = String(health.version || '').trim().replace(/^v/i, '');
    const cleanTarget = String(targetVersion || '').trim().replace(/^v/i, '');
    const hostHasPendingUpdate = String(health.updaterStatus || '') === 'update-available';
    const hostBehind = Boolean(
      (cleanTarget && hostVer && compareSemver(hostVer, cleanTarget) < 0) ||
      (!cleanTarget && hostHasPendingUpdate)
    );

    if (!hostBehind) {
      this._resetWaitState();
      this.lastEvent = {
        at: this.nowFn(),
        action: 'host_up_to_date',
        hostNodeId: host.nodeId,
        hostVersion: hostVer,
        targetVersion: cleanTarget,
        reason
      };
      return { allowWorkerUpdate: true, hostUpdated: true, hostVersion: hostVer };
    }

    const now = this.nowFn();
    if (!this._waitStartedAt) this._waitStartedAt = now;
    if (now - this._waitStartedAt > Number(this.config.hostGraceMs || 120_000)) {
      this.stats.hostGraceTimeouts += 1;
      this._resetWaitState();
      this.lastEvent = {
        at: now,
        action: 'host_grace_timeout',
        hostNodeId: host.nodeId,
        hostVersion: hostVer,
        targetVersion: cleanTarget,
        reason
      };
      return {
        allowWorkerUpdate: true,
        reason: 'host_grace_timeout',
        hostNodeId: host.nodeId,
        hostVersion: hostVer
      };
    }

    this.stats.deferredForHost += 1;
    this._deferUntil = now + Math.max(15_000, Number(this.config.nudgeCooldownMs || 25_000));

    let nudged = false;
    let clearedHung = false;
    let escalatedRestart = false;
    let updateRes = null;

    if (!this._lastNudgeAt || (now - this._lastNudgeAt) >= Number(this.config.nudgeCooldownMs || 25_000)) {
      this._lastNudgeAt = now;
      nudged = true;
      this.stats.hostNudges += 1;
      try {
        updateRes = await this.triggerHostUpdateFn(host.nodeId);
      } catch (err) {
        updateRes = { ok: false, error: err?.message || 'trigger_failed' };
      }

      const hostStillBehind = Boolean(
        updateRes?.deferred ||
        updateRes?.ok === false ||
        (updateRes?.updated === false && !updateRes?.restarting)
      );

      if (hostStillBehind) {
        this._stuckNudgeCount += 1;
        // First clear hung tasks via authorized Watchdog and retry once.
        try {
          await this.healHostWatchdogFn(host.nodeId, 'clear-hung-tasks');
          clearedHung = true;
          this.stats.hostClearHungCalls += 1;
        } catch {}
        try {
          updateRes = await this.triggerHostUpdateFn(host.nodeId);
        } catch {}

        const restartKey = cleanTarget || hostVer;
        const stillStuck = Boolean(
          updateRes?.deferred ||
          updateRes?.ok === false ||
          (updateRes?.updated === false && !updateRes?.restarting)
        );
        if (
          stillStuck &&
          this._stuckNudgeCount >= Number(this.config.restartEscalationAttempts || 2) &&
          this._restartedForVersion !== restartKey
        ) {
          this._restartedForVersion = restartKey;
          this.stats.hostRestartEscalations += 1;
          escalatedRestart = true;
          try {
            await this.healHostWatchdogFn(host.nodeId, 'restart-tunlink');
          } catch {}
        }
      } else if (updateRes?.restarting || updateRes?.updated) {
        this._stuckNudgeCount = 0;
      }
    }

    this.lastEvent = {
      at: now,
      action: escalatedRestart ? 'escalated_host_restart' : (clearedHung ? 'cleared_hung_and_retried' : 'deferred_for_host'),
      hostNodeId: host.nodeId,
      hostName: host.nodeName || host.nodeId,
      hostVersion: hostVer,
      targetVersion: cleanTarget,
      nudged,
      clearedHung,
      escalatedRestart,
      stuckNudgeCount: this._stuckNudgeCount,
      reason
    };

    return {
      allowWorkerUpdate: false,
      deferredForHost: true,
      hostNodeId: host.nodeId,
      hostName: host.nodeName || host.nodeId,
      hostVersion: hostVer,
      targetVersion: cleanTarget,
      nudged,
      clearedHung,
      escalatedRestart
    };
  }

  async announceHostVersionToSwarm() {
    if (!this.isSwarmHostFn()) {
      return { ok: true, skipped: true, reason: 'not_host' };
    }
    const selfVer = String(this.getSelfVersionFn() || '').trim().replace(/^v/i, '');
    if (!selfVer) return { ok: false, reason: 'missing_self_version' };
    let peers = [];
    try {
      peers = await this.getOnlinePeersFn();
    } catch {
      peers = [];
    }
    this.stats.swarmAnnouncements += 1;
    const notified = [];
    for (const p of Array.isArray(peers) ? peers : []) {
      if (!p || !p.nodeId || p.isSelf || p.online === false) continue;
      if (p.platform === 'android' || p.deviceType === 'mobile') continue;
      const peerVer = String(p.version || '').trim().replace(/^v/i, '');
      if (peerVer && compareSemver(selfVer, peerVer) > 0) {
        try {
          await this.triggerPeerUpdateFn(p.nodeId, peerVer, p.nodeName || p.nodeId);
          notified.push({ nodeId: p.nodeId, nodeName: p.nodeName || p.nodeId, fromVersion: peerVer, toVersion: selfVer });
          this.stats.peersNotified += 1;
        } catch {}
      }
    }
    this.lastEvent = {
      at: this.nowFn(),
      action: 'announce_host_version',
      hostVersion: selfVer,
      notifiedCount: notified.length
    };
    return { ok: true, hostVersion: selfVer, notifiedCount: notified.length, peers: notified };
  }

  getStatus() {
    return {
      ok: true,
      enabled: Boolean(this.config.enabled),
      role: this.isSwarmHostFn() ? 'host' : 'worker',
      deferringForHost: this.isDeferringForHost(),
      waitStartedAt: this._waitStartedAt || 0,
      stuckNudgeCount: this._stuckNudgeCount || 0,
      stats: { ...this.stats },
      lastEvent: this.lastEvent,
      config: { ...this.config }
    };
  }
}
