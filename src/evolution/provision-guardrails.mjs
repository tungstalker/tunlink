/**
 * Hard Guardrails for AI Capability Provisioning (pure code, zero npm deps).
 * Enforces Disk headroom, VRAM ratios, Registry whitelist, and HITL Web UI gate.
 */

export const MIN_DISK_HEADROOM_GB = 20;
export const DISCRETE_GPU_VRAM_RATIO = 0.85;
export const UNIFIED_RAM_VRAM_RATIO = 0.75;
export const HITL_AUTO_APPROVE_MAX_GB = 10;

export const DEFAULT_HF_ORG_WHITELIST = Object.freeze([
  'Qwen/',
  'mlx-community/',
  'Systran/',
  'BAAI/',
  'meta-llama/',
  'mistralai/',
  'deepseek-ai/',
  'google/'
]);

export const ALLOWED_ACTIONS = Object.freeze([
  'pull_model',
  'load_model',
  'install_engine_and_pull',
  'route_cloud_api'
]);

const UNSAFE_MODEL_RE = /[;|&$`\s]|(\.\.)|^[a-z]+:\/\//i;
const SIMPLE_OLLAMA_MODEL_RE = /^[a-z0-9][a-z0-9._-]*(?::[a-z0-9._-]+)?$/i;
const HF_REPO_SEGMENT_RE = /^[a-z0-9][a-z0-9._-]*(?::[a-z0-9._-]+)?$/i;
const BLOCKED_HOST_STATES = new Set(['GAMING', 'HEAVY_GPU']);

const round2 = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);

function normalizeMount(mount = '') {
  const s = String(mount || '').trim();
  if (!s) return '';
  if (s === '/') return '/';
  return s.replace(/[\\/]+$/, '').toLowerCase();
}

export function isRegistryWhitelisted(
  modelId = '',
  { engine: _engine = '', hfOrgWhitelist = DEFAULT_HF_ORG_WHITELIST } = {}
) {
  const raw = String(modelId || '').trim();
  if (!raw) {
    return { ok: false, source: 'unknown', reason: 'REGISTRY_INVALID_MODEL_ID: model_id is empty' };
  }
  if (UNSAFE_MODEL_RE.test(raw)) {
    return { ok: false, source: 'unknown', reason: `REGISTRY_INVALID_MODEL_ID: unsafe characters or URL in "${raw}"` };
  }

  if (raw.includes('/')) {
    const cleaned = raw.replace(/^(?:hf\.co|huggingface\.co)\//i, '');
    const segments = cleaned.split('/');
    if (segments.length !== 2 || !segments[0] || !segments[1] || !HF_REPO_SEGMENT_RE.test(segments[1])) {
      return { ok: false, source: 'unknown', reason: `REGISTRY_NOT_WHITELISTED: invalid repo format "${raw}"` };
    }
    const orgLower = segments[0].toLowerCase();
    if (orgLower === 'library') {
      return { ok: true, source: 'ollama_official', reason: '' };
    }
    const matched = (Array.isArray(hfOrgWhitelist) ? hfOrgWhitelist : []).some((entry) => {
      const normalized = String(entry || '').trim().replace(/\/+$/, '').toLowerCase();
      return Boolean(normalized && normalized === orgLower);
    });
    if (matched) {
      return { ok: true, source: 'huggingface_whitelist', reason: '' };
    }
    return { ok: false, source: 'unknown', reason: `REGISTRY_NOT_WHITELISTED: "${raw}" is not in allowed registries` };
  }

  if (SIMPLE_OLLAMA_MODEL_RE.test(raw)) {
    return { ok: true, source: 'ollama_official', reason: '' };
  }
  return { ok: false, source: 'unknown', reason: `REGISTRY_INVALID_MODEL_ID: invalid model name "${raw}"` };
}

export function checkDiskGuard(
  factSheet,
  { estimatedDiskGb = 0, targetMount = '', minHeadroomGb = MIN_DISK_HEADROOM_GB } = {}
) {
  const disks = Array.isArray(factSheet?.storage) ? factSheet.storage : [];
  const needGb = Number(estimatedDiskGb);
  if (!Number.isFinite(needGb) || needGb < 0) {
    return { ok: false, selected_storage: null, free_after_gb: null, reason: 'DISK_GUARD_FAILED: invalid estimated_disk_gb' };
  }

  const reqMount = normalizeMount(targetMount);
  if (reqMount) {
    const exact = disks.find((d) => normalizeMount(d?.mount) === reqMount);
    if (!exact) {
      return { ok: false, selected_storage: null, free_after_gb: null, reason: `DISK_GUARD_FAILED: mount "${targetMount}" not found` };
    }
    if (exact.allow_models !== true) {
      return { ok: false, selected_storage: exact, free_after_gb: round2((Number(exact.free_gb) || 0) - needGb), reason: `DISK_OS_FORBIDDEN: mount "${exact.mount}" does not allow models` };
    }
    const freeAfter = round2((Number(exact.free_gb) || 0) - needGb);
    if (freeAfter < minHeadroomGb) {
      return { ok: false, selected_storage: exact, free_after_gb: freeAfter, reason: `DISK_GUARD_FAILED: mount "${exact.mount}" free after download ${freeAfter}GB < ${minHeadroomGb}GB headroom` };
    }
    return { ok: true, selected_storage: exact, free_after_gb: freeAfter, reason: '' };
  }

  const allowed = disks
    .filter((d) => d && d.allow_models === true)
    .sort((a, b) => (Number(b.free_gb) || 0) - (Number(a.free_gb) || 0));
  if (allowed.length === 0) {
    return { ok: false, selected_storage: null, free_after_gb: null, reason: 'DISK_OS_FORBIDDEN: no storage volume with allow_models=true' };
  }

  const best = allowed[0];
  const freeAfter = round2((Number(best.free_gb) || 0) - needGb);
  if (freeAfter < minHeadroomGb) {
    return { ok: false, selected_storage: best, free_after_gb: freeAfter, reason: `DISK_GUARD_FAILED: best model disk "${best.mount}" free after download ${freeAfter}GB < ${minHeadroomGb}GB headroom` };
  }
  return { ok: true, selected_storage: best, free_after_gb: freeAfter, reason: '' };
}

export function checkVramGuard(
  slot,
  { estimatedVramGb = 0, discreteRatio = DISCRETE_GPU_VRAM_RATIO, unifiedRatio = UNIFIED_RAM_VRAM_RATIO } = {}
) {
  const needGb = Number(estimatedVramGb);
  if (!slot || typeof slot !== 'object') {
    return { ok: false, max_allowed_vram_gb: 0, ratio_applied: discreteRatio, reason: 'VRAM_GUARD_FAILED: compute slot not found' };
  }
  const ratio = slot.kind === 'unified_ram' ? unifiedRatio : discreteRatio;
  const totalGb = Number(slot.vram_total_gb) || 0;
  const maxAllowed = round2(totalGb * ratio);

  if (!Number.isFinite(needGb) || needGb < 0) {
    return { ok: false, max_allowed_vram_gb: maxAllowed, ratio_applied: ratio, reason: 'VRAM_GUARD_FAILED: invalid estimated_vram_gb' };
  }
  if (needGb > 0 && totalGb <= 0) {
    return { ok: false, max_allowed_vram_gb: 0, ratio_applied: ratio, reason: `VRAM_GUARD_FAILED: slot "${slot.slot_id || 'unknown'}" has no usable VRAM` };
  }
  if (needGb > maxAllowed) {
    return {
      ok: false,
      max_allowed_vram_gb: maxAllowed,
      ratio_applied: ratio,
      reason: `VRAM_GUARD_FAILED: ${needGb}GB exceeds ${round2(ratio * 100)}% cap (${maxAllowed}GB of ${totalGb}GB) on "${slot.slot_id || 'unknown'}"`
    };
  }
  return { ok: true, max_allowed_vram_gb: maxAllowed, ratio_applied: ratio, reason: '' };
}

export function evaluateHitlGate({
  action = '',
  engine = '',
  estimatedDiskGb = 0,
  slot = null,
  needsEngineInstall = false,
  autoApproveMaxGb = HITL_AUTO_APPROVE_MAX_GB
} = {}) {
  const reasons = [];
  const diskGb = Number(estimatedDiskGb) || 0;
  const cleanAction = String(action || '').trim().toLowerCase();
  const cleanEngine = String(engine || '').trim().toLowerCase();

  if (diskGb > autoApproveMaxGb) {
    reasons.push(`Model size ${diskGb}GB exceeds auto-approve limit (${autoApproveMaxGb}GB)`);
  }
  if (needsEngineInstall === true || cleanAction === 'install_engine_and_pull') {
    reasons.push(`Engine installation required (${cleanEngine || 'new engine'})`);
  } else if (cleanEngine && Array.isArray(slot?.engines)) {
    const installed = slot.engines.map((e) => String(e || '').trim().toLowerCase());
    if (!installed.includes(cleanEngine)) {
      reasons.push(`Engine "${cleanEngine}" is not installed on slot "${slot.slot_id || 'unknown'}"`);
    }
  }

  const requireHuman = reasons.length > 0;
  return {
    approval_status: requireHuman ? 'require_human_approval' : 'auto_approve',
    require_human_approval: requireHuman,
    approval_channel: requireHuman ? 'web_ui' : 'none',
    reasons
  };
}

function resolveFactSheetEntry(swarmFactSheets, targetNodeId) {
  const want = String(targetNodeId || '').trim();
  if (!want || !swarmFactSheets) return null;

  if (Array.isArray(swarmFactSheets)) {
    for (const item of swarmFactSheets) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.node_id || item.nodeId || '').trim();
      if (id === want) return item.fact_sheet && typeof item.fact_sheet === 'object' ? item.fact_sheet : item;
    }
    return null;
  }
  if (typeof swarmFactSheets === 'object') {
    const item = swarmFactSheets[want];
    if (!item || typeof item !== 'object') return null;
    return item.fact_sheet && typeof item.fact_sheet === 'object' ? item.fact_sheet : item;
  }
  return null;
}

export function validateProvisionPlan(plan, swarmFactSheets = [], options = {}) {
  const violations = [];
  const addViolation = (guard, code, message) => violations.push({ guard, code, message });

  if (!plan || typeof plan !== 'object') {
    addViolation('schema', 'INVALID_PLAN', 'Provision plan must be an object');
    return {
      valid: false, approval_status: 'rejected', require_human_approval: false, approval_channel: 'none',
      violations, checks: { registry: null, disk: null, vram: null, hitl: null },
      selected_storage: null, selected_slot: null, summary: 'Invalid plan object'
    };
  }

  const action = String(plan.action || '').trim().toLowerCase();
  if (!ALLOWED_ACTIONS.includes(action)) {
    addViolation('schema', 'INVALID_ACTION', `Unsupported action "${plan.action || ''}"`);
  }

  if (action === 'route_cloud_api') {
    const hitl = { approval_status: 'auto_approve', require_human_approval: false, approval_channel: 'none', reasons: [] };
    return {
      valid: true, approval_status: 'auto_approve', require_human_approval: false, approval_channel: 'none',
      violations: [], checks: { registry: null, disk: null, vram: null, hitl },
      selected_storage: null, selected_slot: null, summary: 'Fallback routed to cloud API'
    };
  }

  const estVramGb = Number(plan.estimated_vram_gb);
  const estDiskGb = Number(plan.estimated_disk_gb);
  if (!Number.isFinite(estVramGb) || estVramGb < 0) {
    addViolation('schema', 'INVALID_ESTIMATED_VRAM', 'estimated_vram_gb must be a non-negative number');
  }
  if (!Number.isFinite(estDiskGb) || estDiskGb < 0) {
    addViolation('schema', 'INVALID_ESTIMATED_DISK', 'estimated_disk_gb must be a non-negative number');
  }

  const factSheet = resolveFactSheetEntry(swarmFactSheets, plan.target_node_id);
  if (!factSheet) {
    addViolation('node', 'NODE_NOT_FOUND', `Node "${plan.target_node_id || ''}" not found in swarm_fact_sheets`);
  }

  const hostState = String(factSheet?.host_state || 'IDLE').trim().toUpperCase();
  if (factSheet && BLOCKED_HOST_STATES.has(hostState)) {
    addViolation('host_state', 'HOST_BUSY_GPU', `Node "${plan.target_node_id}" is busy (${hostState})`);
  }

  const slots = Array.isArray(factSheet?.compute_slots) ? factSheet.compute_slots : [];
  const selectedSlot = factSheet
    ? (slots.find((s) => s && s.slot_id === plan.target_slot_id) || null)
    : null;
  if (factSheet && !selectedSlot) {
    addViolation('slot', 'SLOT_NOT_FOUND', `Slot "${plan.target_slot_id || ''}" not found on node "${plan.target_node_id}"`);
  }

  const registry = isRegistryWhitelisted(plan.model_id, {
    engine: plan.engine,
    ...(options.hfOrgWhitelist ? { hfOrgWhitelist: options.hfOrgWhitelist } : {})
  });
  if (!registry.ok) {
    addViolation('registry', registry.reason.split(':')[0], registry.reason);
  }

  const quarantinedList = Array.isArray(options.quarantinedModels)
    ? options.quarantinedModels.map((m) => String(m || '').trim().toLowerCase())
    : [];
  const isModelQuarantined = Boolean(
    options.ledger?.isQuarantined?.(plan.model_id, { node_id: plan.target_node_id }) ||
    (plan.model_id && quarantinedList.includes(String(plan.model_id).trim().toLowerCase()))
  );
  if (isModelQuarantined) {
    addViolation('quarantine', 'MODEL_QUARANTINED', `Model "${plan.model_id}" is quarantined in ledger`);
  }

  const disk = factSheet
    ? checkDiskGuard(factSheet, {
        estimatedDiskGb: action === 'load_model' ? 0 : estDiskGb,
        targetMount: plan.target_mount || options.targetMount || '',
        ...(options.minHeadroomGb !== undefined ? { minHeadroomGb: options.minHeadroomGb } : {})
      })
    : null;
  if (disk && !disk.ok) {
    addViolation('disk', disk.reason.split(':')[0], disk.reason);
  }

  const vram = selectedSlot
    ? checkVramGuard(selectedSlot, {
        estimatedVramGb: estVramGb,
        ...(options.discreteRatio !== undefined ? { discreteRatio: options.discreteRatio } : {}),
        ...(options.unifiedRatio !== undefined ? { unifiedRatio: options.unifiedRatio } : {})
      })
    : null;
  if (vram && !vram.ok) {
    addViolation('vram', vram.reason.split(':')[0], vram.reason);
  }

  if (violations.length > 0) {
    return {
      valid: false,
      approval_status: 'rejected',
      require_human_approval: false,
      approval_channel: 'none',
      violations,
      checks: { registry, disk, vram, hitl: null },
      selected_storage: disk?.selected_storage || null,
      selected_slot: selectedSlot,
      summary: violations.map((v) => v.message).join('; ')
    };
  }

  const hitl = evaluateHitlGate({
    action,
    engine: plan.engine,
    estimatedDiskGb: estDiskGb,
    slot: selectedSlot,
    needsEngineInstall: Boolean(plan.needs_engine_install),
    ...(options.autoApproveMaxGb !== undefined ? { autoApproveMaxGb: options.autoApproveMaxGb } : {})
  });

  return {
    valid: true,
    approval_status: hitl.approval_status,
    require_human_approval: hitl.require_human_approval,
    approval_channel: hitl.approval_channel,
    violations: [],
    checks: { registry, disk, vram, hitl },
    selected_storage: disk?.selected_storage || null,
    selected_slot: selectedSlot,
    summary: hitl.require_human_approval
      ? `Approved pending human confirmation (web_ui): ${hitl.reasons.join('; ')}`
      : 'Auto-approved by hard guardrails'
  };
}
