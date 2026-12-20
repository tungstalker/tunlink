// TunLink PoUW - Unified Anti-Abuse Guard Facade (Shadow/Testnet Mode by default).
// Coordinates provenance validation, loop/semantic dedup guard, deterministic + blind
// verification, canary/honeypot detection, commit-reveal consensus, and 24-72h vesting
// with offline local_credit isolation.

import { ProvenanceRegistry } from './pouw-provenance.mjs';
import { PouwLoopGuard } from './pouw-loop-guard.mjs';
import {
  CommitRevealCoordinator,
  runDeterministicChecks,
  maybeInjectCanary,
  evaluateCanaryVerdict
} from './pouw-verifier.mjs';
import { PouwVestingLedger } from './pouw-vesting-ledger.mjs';

export class PouwAntiAbuseGuard {
  constructor({
    dataDir,
    mode = 'shadow',
    gatewayPublicKey = '',
    hmacSecret = '',
    requireSignature = true,
    dailyCap = 500,
    semanticThreshold = 0.92,
    onSemanticDuplicate = 'reject',
    offlineSingleNode = false,
    allowShortHoldForTest = false,
    holdMs,
    clock = () => Date.now()
  } = {}) {
    this.mode = String(mode || 'shadow');
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.provenance = new ProvenanceRegistry({
      gatewayPublicKey,
      hmacSecret,
      requireSignature,
      clock: this.clock
    });
    this.loopGuard = new PouwLoopGuard({
      semanticThreshold,
      onSemanticDuplicate,
      dailyCap,
      mode: this.mode,
      clock: this.clock
    });
    this.commitReveal = new CommitRevealCoordinator({ clock: this.clock });
    this.vesting = new PouwVestingLedger({
      dataDir,
      mode: this.mode,
      offlineSingleNode,
      allowShortHoldForTest,
      ...(holdMs !== undefined ? { holdMs } : {}),
      clock: this.clock
    });
    this.canaries = new Map(); // canaryId -> record
  }

  admitTask({
    envelope,
    prompt = '',
    embedding = null,
    budget = null,
    expectedWorkerId = '',
    requireSignature,
    nowMs = this.clock()
  } = {}) {
    const provRes = envelope?.origin_type === 'AGENT_INTERNAL'
      ? this.provenance.registerChild(envelope, { expectedWorkerId, requireSignature, nowMs })
      : this.provenance.registerRoot(envelope, { expectedWorkerId, requireSignature, nowMs });
    if (!provRes.ok) return provRes;

    if (budget && envelope.origin_type !== 'AGENT_INTERNAL') {
      this.loopGuard.registerRootBudget({
        root_task_id: envelope.root_task_id,
        token_budget: budget.token_budget,
        max_retries: budget.max_retries,
        wall_clock_timeout_ms: budget.wall_clock_timeout_ms,
        created_at: envelope.created_at
      });
    }

    const limitRes = this.loopGuard.checkRootLimits(envelope.root_task_id, { nowMs });
    if (!limitRes.ok) return limitRes;

    let dedupRes = { ok: true, reward_eligible: true };
    if (prompt) {
      dedupRes = this.loopGuard.checkPrompt({
        owner_id: envelope.owner_id,
        prompt,
        embedding,
        nowMs
      });
      if (!dedupRes.ok) return dedupRes;
    }

    const rewardAmount = envelope.origin_type === 'AGENT_INTERNAL'
      ? Number(envelope.allocated_reward || 0)
      : Number(envelope.reward_pool || 0);

    let capRes = { ok: true };
    if (dedupRes.reward_eligible && rewardAmount > 0) {
      capRes = this.loopGuard.checkAndConsumeDailyCap(rewardAmount, { nowMs });
      if (!capRes.ok) return capRes;
    }

    return {
      ok: true,
      mode: this.mode,
      task_id: envelope.task_id,
      root_task_id: envelope.root_task_id,
      reward_eligible: dedupRes.reward_eligible,
      provenance: provRes,
      dedup: dedupRes,
      dailyCap: capRes
    };
  }

  prepareCanary(task, output, opts = {}) {
    const rec = maybeInjectCanary(task, output, opts);
    if (rec.isCanary) {
      this.canaries.set(rec.canaryId, rec);
    }
    return rec;
  }

  recordCanaryVerdict(canaryId, verdictObj, { nowMs = this.clock() } = {}) {
    const rec = this.canaries.get(String(canaryId || ''));
    if (!rec) return { ok: false, code: 'CANARY_NOT_FOUND', error: 'Không tìm thấy canaryId.' };
    const evalRes = evaluateCanaryVerdict(rec, verdictObj);
    if (!evalRes.ok && evalRes.penalized && evalRes.verifier_id) {
      const penalty = this.vesting.penalizeNode({
        nodeId: evalRes.verifier_id,
        reason: 'canary-rubber-stamp',
        nowMs
      });
      return { ...evalRes, penalty };
    }
    return evalRes;
  }

  verifyAndCredit({
    task = {},
    output,
    workerId,
    amount = 0,
    durationMs = null,
    offline = false,
    nowMs = this.clock()
  } = {}) {
    const det = runDeterministicChecks(task, output, { durationMs });
    if (!det.ok) return det;

    const reward = this.vesting.creditPending({
      taskId: task.task_id || task.id || '',
      rootTaskId: task.root_task_id || task.rootTaskId || '',
      workerId,
      amount,
      offline,
      reason: 'pouw-shadow-verified',
      nowMs
    });
    return {
      ok: reward.ok,
      deterministic: det,
      reward
    };
  }

  status(nowMs = this.clock()) {
    return {
      ok: true,
      mode: this.mode,
      provenance: this.provenance.summary(),
      loopGuard: this.loopGuard.status(nowMs),
      vesting: this.vesting.status({ nowMs }),
      activeCanaries: this.canaries.size
    };
  }
}
