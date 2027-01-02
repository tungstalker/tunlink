/**
 * Live Capability Provisioning Hook with In-Flight Dedup & Web UI HITL Queue.
 * Layer 2 `routing` domain: zero cross-domain imports, zero npm deps.
 */
import crypto from 'node:crypto';

export const HITL_CARD_STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVING: 'approving',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  FAILED: 'failed'
});

export const CAPABILITY_TAG_RE = /\bcap:[a-z0-9._-]+\b/i;

export function detectMissingCapabilityTag(text = '', explicitCapability = '') {
  const direct = String(explicitCapability ?? '').trim();
  if (direct) return direct.toLowerCase().startsWith('cap:') ? direct.toLowerCase() : `cap:${direct.toLowerCase()}`;
  const match = String(text ?? '').match(CAPABILITY_TAG_RE);
  return match ? match[0].toLowerCase() : '';
}

export function hasActiveCapabilityProvider(capability = '', { roster = [], ledger = null } = {}) {
  const target = String(capability ?? '').trim().toLowerCase();
  if (!target) return true;
  if (ledger && typeof ledger.listActive === 'function') {
    const active = ledger.listActive();
    if (Array.isArray(active) && active.some((e) => String(e?.capability ?? '').trim().toLowerCase() === target)) {
      return true;
    }
  }
  const cleanBare = target.replace(/^cap:/, '');
  for (const node of Array.isArray(roster) ? roster : []) {
    if (!node || node.online === false) continue;
    const caps = Array.isArray(node.capabilities) ? node.capabilities.map((c) => String(c ?? '').trim().toLowerCase()) : [];
    if (caps.includes(target) || caps.includes(cleanBare)) return true;
  }
  return false;
}

export class CapabilityProvisionHook {
  constructor({
    planFn = null,
    executeFn = null,
    ledger = null,
    rateLimiter = null,
    capabilityRouter = null,
    getSwarmFactSheetsFn = null,
    onHitlCardCreated = null,
    hitlFallbackMode = 'await_approval',
    nowFn = Date.now
  } = {}) {
    this.planFn = typeof planFn === 'function' ? planFn : null;
    this.executeFn = typeof executeFn === 'function' ? executeFn : null;
    this.ledger = ledger;
    this.rateLimiter = rateLimiter;
    this.capabilityRouter = capabilityRouter;
    this.getSwarmFactSheetsFn = typeof getSwarmFactSheetsFn === 'function' ? getSwarmFactSheetsFn : null;
    this.onHitlCardCreated = typeof onHitlCardCreated === 'function' ? onHitlCardCreated : null;
    this.hitlFallbackMode = hitlFallbackMode === 'fallback_cloud_api' ? 'fallback_cloud_api' : 'await_approval';
    this.nowFn = typeof nowFn === 'function' ? nowFn : Date.now;
    this.inFlightByCap = new Map();
    this.inFlightByModel = new Map();
    this.approvals = new Map();
    this.sessionRejections = new Map();
  }

  _findPendingCard(capability, modelId = '') {
    const capKey = String(capability || '').trim().toLowerCase();
    const modelKey = String(modelId || '').trim().toLowerCase();
    for (const card of this.approvals.values()) {
      if (card.status !== HITL_CARD_STATUS.PENDING) continue;
      if (card.capability === capKey || (modelKey && String(card.model_id || '').toLowerCase() === modelKey)) {
        return card;
      }
    }
    return null;
  }

  _upsertPendingCard({ capability, sessionId, plan, reasons = [] }) {
    const existing = this._findPendingCard(capability, plan?.model_id);
    if (existing) return existing;
    const nowIso = new Date(this.nowFn()).toISOString();
    const card = {
      id: `hitl-${crypto.randomBytes(4).toString('hex')}`,
      status: HITL_CARD_STATUS.PENDING,
      capability: String(capability || '').trim().toLowerCase(),
      session_id: String(sessionId || 'default'),
      target_node_id: plan?.target_node_id || null,
      target_slot_id: plan?.target_slot_id || null,
      engine: plan?.engine || '',
      model_id: plan?.model_id || '',
      estimated_vram_gb: Number(plan?.estimated_vram_gb) || 0,
      estimated_disk_gb: Number(plan?.estimated_disk_gb) || 0,
      reasoning: String(plan?.reasoning || ''),
      reasons: Array.isArray(reasons) ? reasons : [],
      plan,
      channel: 'web_ui',
      created_at: nowIso,
      updated_at: nowIso,
      execution: null,
      error: ''
    };
    this.approvals.set(card.id, card);
    if (this.onHitlCardCreated) {
      try { this.onHitlCardCreated({ ...card }); } catch {}
    }
    return card;
  }

  async ensureCapability({
    capability = '',
    roster = [],
    swarmFactSheets = null,
    sessionId = 'default',
    dryRun = false,
    guardrailOptions = {},
    callerOptions = {},
    executeOptions = {}
  } = {}) {
    const cap = detectMissingCapabilityTag('', capability);
    if (!cap) return { status: 'already_available', capability: '', provisioned: false };

    if (hasActiveCapabilityProvider(cap, { roster, ledger: this.ledger })) {
      return { status: 'already_available', capability: cap, provisioned: false };
    }

    const capKey = String(capability || '').trim().toLowerCase();
    if (capKey && this.sessionRejections.has(sessionId)) {
      const rejections = this.sessionRejections.get(sessionId) || [];
      if (rejections.some((r) => r.capability === cap || r.capability === capKey)) {
        return { status: 'session_rejected', capability: cap, provisioned: false, fallback: true, reason: 'previously_rejected_in_session' };
      }
    }

    const existingPromise = this.inFlightByCap.get(cap);
    if (existingPromise) {
      try {
        const shared = await existingPromise;
        return { ...shared, deduped: true };
      } catch (err) {
        // Fall through to fresh attempt on prior error
      }
    }

    if (!this.planFn) {
      return { status: 'unavailable', capability: cap, fallback: false, reason: 'NO_PLANNER_CONFIGURED', plan: null };
    }

    const job = (async () => {
      try {
        const sheets = swarmFactSheets || (this.getSwarmFactSheetsFn ? await this.getSwarmFactSheetsFn() : []);
        const planResult = await this.planFn(cap, sheets, {
          guardrailOptions: { ...(this.ledger ? { ledger: this.ledger } : {}), ...guardrailOptions },
          callerOptions
        });
        const plan = planResult?.plan || null;
        if (!plan || planResult?.fallback || plan.action === 'route_cloud_api') {
          return {
            status: 'fallback_cloud_api',
            capability: cap,
            fallback: true,
            plan,
            reason: plan?.reasoning || planResult?.rejection_history?.[0]?.reason || 'guardrail_fallback'
          };
        }

        if (planResult.approval_status === 'require_human_approval' || planResult.require_human_approval) {
          const card = this._upsertPendingCard({
            capability: cap,
            sessionId,
            plan,
            reasons: planResult.approval_card?.reasons || planResult.validation?.checks?.hitl?.reasons || []
          });
          const useCloudFallback = this.hitlFallbackMode === 'fallback_cloud_api';
          return {
            status: useCloudFallback ? 'fallback_cloud_api_pending_approval' : 'pending_human_approval',
            capability: cap,
            require_human_approval: true,
            approval_channel: 'web_ui',
            fallback: useCloudFallback,
            card: { ...card },
            plan
          };
        }

        if (dryRun) {
          return {
            status: 'auto_approved_dry_run',
            capability: cap,
            dry_run: true,
            provisioned: false,
            target_node_id: plan.target_node_id,
            target_slot_id: plan.target_slot_id,
            engine: plan.engine,
            model_id: plan.model_id,
            plan
          };
        }

        if (!this.executeFn) {
          return { status: 'fallback_cloud_api', capability: cap, fallback: true, plan, reason: 'NO_EXECUTOR_CONFIGURED' };
        }

        const modelKey = String(plan.model_id || '').trim().toLowerCase();
        if (modelKey && this.inFlightByModel.has(modelKey)) {
          const shared = await this.inFlightByModel.get(modelKey);
          return { ...shared, deduped: true };
        }

        try {
          const execPromise = Promise.resolve(this.executeFn(plan, {
            ledger: this.ledger,
            rateLimiter: this.rateLimiter,
            capabilityRouter: this.capabilityRouter,
            capability: cap,
            ...executeOptions
          }));
          if (modelKey) this.inFlightByModel.set(modelKey, execPromise);

          let execRes;
          try {
            execRes = await execPromise;
          } finally {
            if (modelKey) this.inFlightByModel.delete(modelKey);
          }

          if (execRes?.ok && execRes?.status === 'active') {
            return {
              status: 'provisioned_ready',
              capability: cap,
              provisioned: true,
              target_node_id: plan.target_node_id,
              target_slot_id: plan.target_slot_id,
              engine: plan.engine,
              model_id: plan.model_id,
              tok_per_sec: execRes.tok_per_sec || 0,
              plan,
              execution: execRes
            };
          }
          return {
            status: 'fallback_cloud_api',
            capability: cap,
            fallback: true,
            reason: execRes?.reason || execRes?.status || 'HEALTH_MONITOR_FAIL',
            execution: execRes,
            plan
          };
        } catch (err) {
          if (err.message === 'peer_not_found' || err.message === 'HEALTH_MONITOR_FAIL') {
            return {
              status: 'fallback_cloud_api',
              capability: cap,
              fallback: true,
              reason: err.message,
              plan: null
            };
          }
          return {
            status: 'fallback_cloud_api',
            capability: cap,
            fallback: true,
            reason: err?.message || 'HEALTH_MONITOR_FAIL',
            plan: null
          };
        }
        return {
          status: 'fallback_cloud_api',
          capability: cap,
          fallback: true,
          reason: execRes?.reason || execRes?.status || 'provision_failed',
          execution: execRes,
          plan
        };
      } catch (err) {
        return {
          status: 'fallback_cloud_api',
          capability: cap,
          fallback: true,
          reason: err?.message || 'provision_hook_error',
          plan: null
        };
      }
    })();

    this.inFlightByCap.set(cap, job);
    try {
      return await job;
    } finally {
      this.inFlightByCap.delete(cap);
    }
  }

  listApprovals({ status = '' } = {}) {
    const filter = String(status || '').trim().toLowerCase();
    return [...this.approvals.values()]
      .filter((c) => !filter || c.status === filter)
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map((c) => ({ ...c }));
  }

  getApproval(id) {
    const c = this.approvals.get(String(id || '').trim());
    return c ? { ...c } : null;
  }

  async approveCard(id, { executeOptions = {}, dryRun = false } = {}) {
    const card = this.approvals.get(String(id || '').trim());
    if (!card) return { ok: false, statusCode: 404, error: 'HITL card not found' };
    if (card.status !== HITL_CARD_STATUS.PENDING) {
      return { ok: false, statusCode: 409, error: `Card is already ${card.status}`, card: { ...card } };
    }
    if (dryRun) {
      card.status = HITL_CARD_STATUS.APPROVED;
      card.updated_at = new Date(this.nowFn()).toISOString();
      card.execution = { ok: true, status: 'dry_run_approved', dry_run: true };
      return { ok: true, dry_run: true, card: { ...card }, execution: card.execution };
    }
    if (!this.executeFn) {
      return { ok: false, statusCode: 500, error: 'Executor is not configured' };
    }
    card.status = HITL_CARD_STATUS.APPROVING;
    card.updated_at = new Date(this.nowFn()).toISOString();
    try {
      const execRes = await this.executeFn(card.plan, {
        ledger: this.ledger,
        rateLimiter: this.rateLimiter,
        capabilityRouter: this.capabilityRouter,
        capability: card.capability,
        ...executeOptions
      });
      card.execution = execRes || null;
      card.updated_at = new Date(this.nowFn()).toISOString();
      if (execRes?.ok && execRes?.status === 'active') {
        card.status = HITL_CARD_STATUS.APPROVED;
        card.error = '';
        return { ok: true, dry_run: false, card: { ...card }, execution: execRes };
      }
      card.status = HITL_CARD_STATUS.FAILED;
      card.error = execRes?.reason || execRes?.status || 'Execution failed';
      return { ok: false, statusCode: 502, error: card.error, card: { ...card }, execution: execRes };
    } catch (err) {
      card.status = HITL_CARD_STATUS.FAILED;
      card.error = err?.message || 'Execution error';
      card.updated_at = new Date(this.nowFn()).toISOString();
      return { ok: false, statusCode: 500, error: card.error, card: { ...card }, execution: null };
    }
  }

  rejectCard(id, { sessionId = '', reason = 'user_rejected' } = {}) {
    const card = this.approvals.get(String(id || '').trim());
    if (!card) return { ok: false, statusCode: 404, error: 'HITL card not found' };
    card.status = HITL_CARD_STATUS.REJECTED;
    card.error = String(reason || 'user_rejected');
    card.updated_at = new Date(this.nowFn()).toISOString();
    const sess = String(sessionId || card.session_id || 'default');
    const list = this.sessionRejections.get(sess) || [];
    list.push({ card_id: card.id, capability: card.capability, model_id: card.model_id, reason: card.error, at: card.updated_at });
    this.sessionRejections.set(sess, list);
    return { ok: true, card: { ...card }, session_rejections: [...list] };
  }

  getSessionRejections(sessionId = 'default') {
    return [...(this.sessionRejections.get(String(sessionId || 'default')) || [])];
  }
}
