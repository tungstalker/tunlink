/**
 * AI Self-Profiler & Provision Planner (zero npm deps).
 * Calls Tier 1 (Mac Mini Qwen4) for a strict JSON plan, enforces hard guardrails,
 * retries at most once with rejection feedback, then falls back to cloud API.
 */
import { validateProvisionPlan } from './provision-guardrails.mjs';

export const PROVISION_PLAN_KEYS = Object.freeze([
  'action',
  'target_node_id',
  'target_slot_id',
  'engine',
  'model_id',
  'estimated_vram_gb',
  'estimated_disk_gb',
  'evict_models',
  'reasoning'
]);

export const DEFAULT_TIER1_MODEL = 'mlx-community/Qwen4-35B-A3B-4bit';
export const MAX_PROVISION_RETRIES = 1;

export function buildProvisionPrompt(missingCapability, swarmFactSheets, { rejectionFeedback = '', quarantinedModels = [] } = {}) {
  if (missingCapability == null) {
    throw new Error('missingCapability cannot be null or undefined');
  }
  const safeFactSheets = Array.isArray(swarmFactSheets) ? swarmFactSheets : [];
  const quarantinedBlock = Array.isArray(quarantinedModels) && quarantinedModels.length > 0
    ? `\nDO NOT SELECT THESE QUARANTINED MODELS: ${quarantinedModels.join(', ')}\n`
    : '';
  const feedbackBlock = rejectionFeedback
    ? `\nPREVIOUS PLAN REJECTED BY HARD GUARDRAILS:\n${rejectionFeedback}\nFix every violation above or choose action="route_cloud_api".\n`
    : '';
  return [
    'You are the TunLink AI Self-Profiler. Propose ONE safe provisioning plan as STRICT JSON only (no markdown fences, no extra prose).',
    `Required JSON keys: ${PROVISION_PLAN_KEYS.join(', ')}.`,
    'Allowed actions: "pull_model", "load_model", "install_engine_and_pull", "route_cloud_api".',
    'Hard rules: only use storage with allow_models=true and >=20GB free headroom; keep estimated_vram_gb <= 85% of discrete GPU vram_total_gb or <= 75% of Apple Silicon unified_ram vram_total_gb; use only whitelisted registries (Ollama official or HF orgs like Qwen/, mlx-community/, Systran/).',
    `Missing capability: ${typeof missingCapability === 'string' ? missingCapability : JSON.stringify(missingCapability)}`,
    `Swarm fact sheets: ${JSON.stringify(safeFactSheets)}`,
    quarantinedBlock,
    feedbackBlock
  ].join('\n');
}

export function parseStrictProvisionJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return { ok: false, plan: null, error: 'EMPTY_PLANNER_OUTPUT' };

  let obj;
  try {
    obj = JSON.parse(cleaned);
  } catch (err) {
    return { ok: false, plan: null, error: `INVALID_JSON: ${err?.message || 'parse failed'}` };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, plan: null, error: 'INVALID_JSON: expected JSON object' };
  }

  for (const key of PROVISION_PLAN_KEYS) {
    if (!(key in obj)) {
      return { ok: false, plan: null, error: `MISSING_KEY: "${key}"` };
    }
  }
  const estVram = Number(obj.estimated_vram_gb);
  const estDisk = Number(obj.estimated_disk_gb);
  if (!Number.isFinite(estVram) || !Number.isFinite(estDisk)) {
    return { ok: false, plan: null, error: 'INVALID_NUMERIC_ESTIMATE: estimated_vram_gb and estimated_disk_gb must be numbers' };
  }

  const evictModels = Array.isArray(obj.evict_models)
    ? obj.evict_models.map((m) => String(m || '').trim()).filter(Boolean)
    : [];

  return {
    ok: true,
    error: '',
    plan: {
      action: String(obj.action || '').trim(),
      target_node_id: obj.target_node_id == null ? null : String(obj.target_node_id).trim(),
      target_slot_id: obj.target_slot_id == null ? null : String(obj.target_slot_id).trim(),
      engine: String(obj.engine || '').trim(),
      model_id: String(obj.model_id || '').trim(),
      estimated_vram_gb: estVram,
      estimated_disk_gb: estDisk,
      evict_models: evictModels,
      reasoning: String(obj.reasoning || '').trim()
    }
  };
}

export function buildCloudFallbackPlan(missingCapability, reason = '') {
  const cap = typeof missingCapability === 'string'
    ? missingCapability
    : (missingCapability?.capability || missingCapability?.name || 'unknown');
  return {
    action: 'route_cloud_api',
    target_node_id: null,
    target_slot_id: null,
    engine: 'cloud-api',
    model_id: 'cloud-default',
    estimated_vram_gb: 0,
    estimated_disk_gb: 0,
    evict_models: [],
    reasoning: `Fallback to cloud API for "${cap}": ${reason || 'guardrail rejection'}`
  };
}

export function createTier1SwarmCaller({
  baseUrl = 'http://127.0.0.1:48788',
  targetNodeId = '',
  engine = 'splash',
  model = DEFAULT_TIER1_MODEL,
  resolveBrainFn = null,
  fetchFn = globalThis.fetch,
  timeoutMs = 45000
} = {}) {
  const root = String(baseUrl || 'http://127.0.0.1:48788').replace(/\/+$/, '');
  return async (prompt) => {
    if (typeof fetchFn !== 'function') throw new Error('fetch is not available');
    let chosenNodeId = String(targetNodeId || '').trim();
    let chosenEngine = String(engine || 'splash').trim();
    let chosenModel = String(model || DEFAULT_TIER1_MODEL).trim();

    if (!chosenNodeId && typeof resolveBrainFn === 'function') {
      const picked = await resolveBrainFn({ taskType: 'reasoning' });
      if (picked?.node_id) {
        chosenNodeId = String(picked.node_id).trim();
        chosenEngine = String(picked.engine || chosenEngine).trim();
        chosenModel = String(picked.model || chosenModel).trim();
      }
    }

    if (!chosenNodeId) {
      const rosterResp = await fetchFn(`${root}/api/ai-bus/roster`, {
        signal: AbortSignal.timeout ? AbortSignal.timeout(Math.min(5000, timeoutMs)) : undefined
      });
      if (!rosterResp.ok) throw new Error(`Roster request failed: HTTP ${rosterResp.status}`);
      const rosterData = await rosterResp.json();
      const nodes = Array.isArray(rosterData?.roster) ? rosterData.roster : [];
      const macNode = nodes.find((n) => n && n.online && n.platform === 'darwin' && Array.isArray(n.splashModels) && n.splashModels.length > 0)
        || nodes.find((n) => n && n.online && Array.isArray(n.splashModels) && n.splashModels.length > 0);
      if (!macNode) throw new Error('No online Mac Mini Qwen4 splash worker found');
      chosenNodeId = macNode.nodeId;
      chosenModel = macNode.splashModels[0] || chosenModel;
    }

    const askResp = await fetchFn(`${root}/api/ai-bus/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: chosenNodeId, engine: chosenEngine, model: chosenModel, from: 'AIProvisioner', prompt }),
      signal: AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined
    });
    if (!askResp.ok) throw new Error(`Swarm ask failed: HTTP ${askResp.status}`);
    const data = await askResp.json();
    if (!data?.ok) throw new Error(data?.error || 'Swarm ask returned ok=false');
    return String(data.reply || data.output || data.text || '');
  };
}

export async function planCapabilityProvision(
  missingCapability,
  swarmFactSheets = [],
  {
    callPlannerFn = null,
    maxRetries = MAX_PROVISION_RETRIES,
    guardrailOptions = {},
    callerOptions = {}
  } = {}
) {
  const caller = typeof callPlannerFn === 'function' ? callPlannerFn : createTier1SwarmCaller(callerOptions);
  const totalAttempts = 1 + Math.max(0, Number(maxRetries) || 0);
  const rejectionHistory = [];
  let lastReason = '';

  const ledgerQuarantined = Array.isArray(guardrailOptions?.ledger?.listQuarantined?.())
    ? guardrailOptions.ledger.listQuarantined().map((e) => e.model_id)
    : [];
  const quarantinedModels = [...new Set([...(Array.isArray(guardrailOptions?.quarantinedModels) ? guardrailOptions.quarantinedModels : []), ...ledgerQuarantined])];

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    const prompt = buildProvisionPrompt(missingCapability, swarmFactSheets, { rejectionFeedback: lastReason, quarantinedModels });
    let rawOutput = '';
    try {
      rawOutput = await caller(prompt);
    } catch (err) {
      lastReason = `PLANNER_ERROR: ${err?.message || 'call failed'}`;
      rejectionHistory.push({ attempt, reason: lastReason, violations: [] });
      continue;
    }

    const parsed = parseStrictProvisionJson(rawOutput);
    if (!parsed.ok) {
      lastReason = parsed.error;
      rejectionHistory.push({ attempt, reason: lastReason, violations: [] });
      continue;
    }

    const validation = validateProvisionPlan(parsed.plan, swarmFactSheets, guardrailOptions);
    if (validation.valid) {
      const requireHuman = Boolean(validation.require_human_approval);
      return {
        ok: true,
        fallback: false,
        attempts: attempt,
        plan: parsed.plan,
        validation,
        approval_status: validation.approval_status,
        require_human_approval: requireHuman,
        approval_channel: validation.approval_channel,
        approval_card: requireHuman
          ? {
              type: 'provision_approval',
              channel: 'web_ui',
              capability: missingCapability,
              plan: parsed.plan,
              reasons: validation.checks?.hitl?.reasons || []
            }
          : null,
        rejection_history: rejectionHistory
      };
    }

    lastReason = validation.summary || 'Guardrail rejected provision plan';
    rejectionHistory.push({ attempt, reason: lastReason, violations: validation.violations });
  }

  const fallbackPlan = buildCloudFallbackPlan(missingCapability, lastReason);
  const fallbackValidation = validateProvisionPlan(fallbackPlan, swarmFactSheets, guardrailOptions);
  return {
    ok: true,
    fallback: true,
    attempts: totalAttempts,
    plan: fallbackPlan,
    validation: fallbackValidation,
    approval_status: 'auto_approve',
    require_human_approval: false,
    approval_channel: 'none',
    approval_card: null,
    rejection_history: rejectionHistory
  };
}
