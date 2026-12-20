// TunLink PoUW - Escrow Vesting (24-72h Pending), Reputation/Quarantine & Offline local_credit Ledger.
// Stored as a sidecar JSON file (pouw-vesting-shadow.json) so the main SurvivalLedger
// hash chain schema (pouw-ledger.json, LEDGER_VERSION=1) stays untouched until reviewed.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MIN_VESTING_MS = 24 * 3600 * 1000;
export const MAX_VESTING_MS = 72 * 3600 * 1000;
export const DEFAULT_VESTING_MS = 48 * 3600 * 1000;
export const DEFAULT_REPUTATION_SCORE = 60;
export const DEFAULT_QUARANTINE_MS = 7 * 24 * 3600 * 1000;

export class PouwVestingLedger {
  constructor({
    dataDir,
    filename = 'pouw-vesting-shadow.json',
    holdMs = DEFAULT_VESTING_MS,
    allowShortHoldForTest = false,
    clock = () => Date.now(),
    offlineSingleNode = false
  } = {}) {
    if (!dataDir) throw new Error('PouwVestingLedger requires dataDir.');
    this.dataDir = path.resolve(String(dataDir));
    const safeName = path.basename(String(filename || 'pouw-vesting-shadow.json'));
    if (safeName === 'pouw-ledger.json') {
      throw new Error('PouwVestingLedger must not overwrite pouw-ledger.json.');
    }
    this.storePath = path.join(this.dataDir, safeName);
    this.allowShortHoldForTest = Boolean(allowShortHoldForTest);
    this.defaultHoldMs = this._clampHoldMs(holdMs);
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.offlineSingleNode = Boolean(offlineSingleNode);
    this.state = this._load();
  }

  _clampHoldMs(ms) {
    const raw = Number(ms ?? DEFAULT_VESTING_MS);
    if (!Number.isFinite(raw) || raw < 0) return DEFAULT_VESTING_MS;
    if (this.allowShortHoldForTest) return Math.floor(raw);
    return Math.max(MIN_VESTING_MS, Math.min(MAX_VESTING_MS, Math.floor(raw)));
  }

  _defaultState() {
    return {
      version: 1,
      mode: 'shadow',
      rewards: {}, // rewardId -> { rewardId, taskId, rootTaskId, workerId, amount, status, createdAt, unlockAt, ... }
      accounts: {}, // nodeId -> { pending, confirmed, revoked, local_credit }
      reputation: {}, // nodeId -> { score, quarantined, quarantineUntil, violations: [] }
      localCreditLog: []
    };
  }

  _load() {
    try {
      if (!fs.existsSync(this.storePath)) return this._defaultState();
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const def = this._defaultState();
      return {
        version: Number(parsed?.version || 1),
        mode: String(parsed?.mode || 'shadow'),
        rewards: parsed?.rewards && typeof parsed.rewards === 'object' ? parsed.rewards : def.rewards,
        accounts: parsed?.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : def.accounts,
        reputation: parsed?.reputation && typeof parsed.reputation === 'object' ? parsed.reputation : def.reputation,
        localCreditLog: Array.isArray(parsed?.localCreditLog) ? parsed.localCreditLog.slice(-500) : []
      };
    } catch {
      return this._defaultState();
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmp = `${this.storePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.storePath);
  }

  _ensureAccount(nodeId) {
    const id = String(nodeId || '').trim();
    if (!this.state.accounts[id]) {
      this.state.accounts[id] = { pending: 0, confirmed: 0, revoked: 0, local_credit: 0 };
    }
    return this.state.accounts[id];
  }

  _ensureReputation(nodeId) {
    const id = String(nodeId || '').trim();
    if (!this.state.reputation[id]) {
      this.state.reputation[id] = {
        score: DEFAULT_REPUTATION_SCORE,
        quarantined: false,
        quarantineUntil: 0,
        violations: []
      };
    }
    return this.state.reputation[id];
  }

  creditLocal(nodeId, amount, { taskId = '', reason = 'offline-single-node', nowMs = this.clock() } = {}) {
    const id = String(nodeId || '').trim();
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (!id || amt <= 0) {
      return { ok: false, code: 'INVALID_CREDIT', error: 'nodeId hoặc amount không hợp lệ.' };
    }
    const acc = this._ensureAccount(id);
    acc.local_credit += amt;
    this.state.localCreditLog.push({
      at: nowMs,
      nodeId: id,
      taskId: String(taskId || ''),
      amount: amt,
      reason: String(reason || 'offline-single-node')
    });
    if (this.state.localCreditLog.length > 500) {
      this.state.localCreditLog.splice(0, this.state.localCreditLog.length - 500);
    }
    this._save();
    return {
      ok: true,
      bucket: 'local_credit',
      convertible: false,
      nodeId: id,
      amount: amt,
      local_credit: acc.local_credit
    };
  }

  convertLocalCreditToSwarmToken({ nodeId = '', amount = 0 } = {}) {
    return {
      ok: false,
      code: 'LOCAL_CREDIT_NON_CONVERTIBLE',
      nodeId: String(nodeId || ''),
      requestedAmount: Number(amount) || 0,
      error: 'local_credit khi chạy single-node offline không được phép quy đổi thẳng sang swarm_token.'
    };
  }

  creditPending({
    rewardId = '',
    taskId = '',
    rootTaskId = '',
    workerId = '',
    amount = 0,
    holdMs = null,
    offline = false,
    reason = 'pouw-work-verified',
    nowMs = this.clock()
  } = {}) {
    const worker = String(workerId || '').trim();
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (!worker || amt <= 0) {
      return { ok: false, code: 'INVALID_CREDIT', error: 'workerId hoặc amount không hợp lệ.' };
    }
    if (this.offlineSingleNode || offline) {
      return this.creditLocal(worker, amt, { taskId, reason: reason || 'offline-single-node', nowMs });
    }
    const rep = this._ensureReputation(worker);
    if (rep.quarantined && (!rep.quarantineUntil || nowMs < rep.quarantineUntil)) {
      return { ok: false, code: 'NODE_QUARANTINED', error: `Node ${worker} đang bị quarantine.` };
    }
    const id = String(rewardId || `rew_${crypto.randomBytes(6).toString('hex')}`).trim();
    if (this.state.rewards[id]) {
      return { ok: false, code: 'DUPLICATE_REWARD_ID', error: `rewardId đã tồn tại: ${id}.` };
    }
    const actualHold = holdMs === null ? this.defaultHoldMs : this._clampHoldMs(holdMs);
    const unlockAt = nowMs + actualHold;
    const record = {
      rewardId: id,
      taskId: String(taskId || ''),
      rootTaskId: String(rootTaskId || ''),
      workerId: worker,
      amount: amt,
      status: 'pending',
      createdAt: nowMs,
      unlockAt,
      holdMs: actualHold,
      reason: String(reason || '')
    };
    this.state.rewards[id] = record;
    const acc = this._ensureAccount(worker);
    acc.pending += amt;
    this._save();
    return { ok: true, bucket: 'pending', reward: { ...record } };
  }

  confirmReward(rewardId, { nowMs = this.clock() } = {}) {
    const id = String(rewardId || '').trim();
    const rec = this.state.rewards[id];
    if (!rec) return { ok: false, code: 'REWARD_NOT_FOUND', error: `Không tìm thấy reward ${id}.` };
    if (rec.status !== 'pending') {
      return { ok: false, code: 'REWARD_NOT_PENDING', status: rec.status, error: `Reward đang ở trạng thái ${rec.status}.` };
    }
    const rep = this._ensureReputation(rec.workerId);
    if (rep.quarantined && (!rep.quarantineUntil || nowMs < rep.quarantineUntil)) {
      return { ok: false, code: 'NODE_QUARANTINED', error: `Node ${rec.workerId} đang bị quarantine; không thể confirm.` };
    }
    if (nowMs < rec.unlockAt) {
      return {
        ok: false,
        code: 'VESTING_NOT_MATURED',
        unlockAt: rec.unlockAt,
        remainingMs: rec.unlockAt - nowMs,
        error: 'Reward chưa hết thời gian giữ pending (24–72h).'
      };
    }
    const acc = this._ensureAccount(rec.workerId);
    acc.pending = Math.max(0, acc.pending - rec.amount);
    acc.confirmed += rec.amount;
    rec.status = 'confirmed';
    rec.confirmedAt = nowMs;
    this._save();
    return { ok: true, reward: { ...rec }, account: { ...acc } };
  }

  confirmMatured({ nowMs = this.clock() } = {}) {
    const confirmed = [];
    const skipped = [];
    for (const rec of Object.values(this.state.rewards)) {
      if (rec.status !== 'pending') continue;
      if (nowMs < rec.unlockAt) continue;
      const res = this.confirmReward(rec.rewardId, { nowMs });
      if (res.ok) confirmed.push(rec.rewardId);
      else skipped.push({ rewardId: rec.rewardId, code: res.code });
    }
    return { ok: true, confirmed, skipped };
  }

  penalizeNode({
    nodeId,
    reason = 'fraud-or-canary-failure',
    scorePenalty = 25,
    quarantineMs = DEFAULT_QUARANTINE_MS,
    nowMs = this.clock()
  } = {}) {
    const id = String(nodeId || '').trim();
    if (!id) return { ok: false, code: 'INVALID_NODE_ID', error: 'Thiếu nodeId.' };

    const rep = this._ensureReputation(id);
    const acc = this._ensureAccount(id);
    const revokedIds = [];
    let revokedAmount = 0;

    for (const rec of Object.values(this.state.rewards)) {
      if (rec.workerId === id && rec.status === 'pending') {
        rec.status = 'revoked';
        rec.revokedAt = nowMs;
        rec.revokedReason = String(reason || '');
        revokedAmount += rec.amount;
        revokedIds.push(rec.rewardId);
      }
    }

    acc.pending = Math.max(0, acc.pending - revokedAmount);
    acc.revoked += revokedAmount;
    rep.score = Math.max(0, Math.min(100, rep.score - Math.max(0, Number(scorePenalty) || 25)));
    rep.quarantined = true;
    rep.quarantineUntil = nowMs + Math.max(1000, Number(quarantineMs) || DEFAULT_QUARANTINE_MS);
    rep.violations.push({ at: nowMs, reason: String(reason || ''), revokedAmount, revokedCount: revokedIds.length });
    if (rep.violations.length > 100) rep.violations.splice(0, rep.violations.length - 100);

    this._save();
    return {
      ok: true,
      nodeId: id,
      revokedIds,
      revokedAmount,
      reputation_score: rep.score,
      quarantined: true,
      quarantineUntil: rep.quarantineUntil
    };
  }

  recordVerifiedSuccess(nodeId, { scoreBonus = 2, nowMs = this.clock() } = {}) {
    const id = String(nodeId || '').trim();
    const rep = this._ensureReputation(id);
    if (rep.quarantined && rep.quarantineUntil && nowMs >= rep.quarantineUntil) {
      rep.quarantined = false;
      rep.quarantineUntil = 0;
    }
    rep.score = Math.max(0, Math.min(100, rep.score + Math.max(0, Number(scoreBonus) || 0)));
    this._save();
    return { ok: true, nodeId: id, reputation_score: rep.score, quarantined: rep.quarantined };
  }

  getNodeStatus(nodeId, { nowMs = this.clock() } = {}) {
    const id = String(nodeId || '').trim();
    const rep = this._ensureReputation(id);
    const activeQuarantine = Boolean(rep.quarantined && (!rep.quarantineUntil || nowMs < rep.quarantineUntil));
    return {
      nodeId: id,
      reputation_score: rep.score,
      quarantined: activeQuarantine,
      quarantineUntil: rep.quarantineUntil,
      violationsCount: rep.violations.length,
      account: this.getAccount(id)
    };
  }

  getAccount(nodeId) {
    const id = String(nodeId || '').trim();
    const acc = this.state.accounts[id];
    return acc ? { ...acc } : { pending: 0, confirmed: 0, revoked: 0, local_credit: 0 };
  }

  status({ nowMs = this.clock() } = {}) {
    let pendingRewards = 0;
    let confirmedRewards = 0;
    let revokedRewards = 0;
    for (const r of Object.values(this.state.rewards)) {
      if (r.status === 'pending') pendingRewards += 1;
      else if (r.status === 'confirmed') confirmedRewards += 1;
      else if (r.status === 'revoked') revokedRewards += 1;
    }
    const quarantinedNodes = Object.entries(this.state.reputation)
      .filter(([, rep]) => rep.quarantined && (!rep.quarantineUntil || nowMs < rep.quarantineUntil))
      .map(([id]) => id);
    return {
      mode: this.state.mode,
      storePath: this.storePath,
      offlineSingleNode: this.offlineSingleNode,
      defaultHoldMs: this.defaultHoldMs,
      pendingRewards,
      confirmedRewards,
      revokedRewards,
      quarantinedCount: quarantinedNodes.length,
      quarantinedNodes
    };
  }
}
