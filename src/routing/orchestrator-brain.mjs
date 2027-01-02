/**
 * 3-Mode Orchestrator Brain Selector (`auto` | `by_task` | `manual`).
 * Ranks candidates by model tier + real tok/s from Ledger/Fact Sheet (never raw VRAM)
 * while leaving the physical Hub/Host node completely unchanged.
 * Layer 2 `routing` domain: zero cross-domain imports, zero npm deps.
 */
import fs from 'node:fs';
import path from 'node:path';

export const ORCHESTRATOR_MODES = Object.freeze(['auto', 'by_task', 'manual']);
export const ORCHESTRATOR_MODE_LABELS = Object.freeze({
  auto: 'Tự động',
  by_task: 'Theo task',
  manual: 'Thủ công'
});

const DEFAULT_BRAIN_CONFIG = Object.freeze({
  mode: 'auto',
  manual_node_id: '',
  manual_model_id: '',
  manual_engine: '',
  updated_at: null
});

const BLOCKED_HOST_STATES = new Set(['GAMING', 'HEAVY_GPU']);

export function estimateModelTierScore(modelId = '') {
  const raw = String(modelId || '').trim().toLowerCase();
  if (!raw) return 0;
  let score = 10;
  const paramMatch = raw.match(/(\d+(?:\.\d+)?)\s*b(?:\b|[-_:])/);
  const paramsB = paramMatch ? Number(paramMatch[1]) : 0;
  if (paramsB > 0) score = Math.min(200, Math.round(paramsB * 3));
  if (/qwen4|deepseek-r1|r1-distill|gpt-oss/.test(raw)) score += 35;
  else if (/qwen3|llama-?3\.3|gemma-?3|mistral-large/.test(raw)) score += 20;
  else if (/qwen2\.5|llama-?3\.2|coder/.test(raw)) score += 10;
  if (/\ba3b\b|moe|active/.test(raw)) score += 10;
  return score;
}

export function extractModelParamsB(modelId = '') {
  const m = String(modelId || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*b(?:\b|[-_:])/);
  return m ? Number(m[1]) : 0;
}

export function estimateModelVramGb(modelId = '', modelSizeGb = 0) {
  const explicit = Number(modelSizeGb) || 0;
  if (explicit > 0) return Number((explicit + 1.0).toFixed(2));
  const raw = String(modelId || '').toLowerCase();
  const paramsB = extractModelParamsB(raw);
  if (paramsB <= 0) return 0;
  if (/q8|8bit|fp8/.test(raw)) return Number((paramsB * 1.05 + 1.0).toFixed(2));
  if (/4bit|q4|int4|awq|gptq/.test(raw)) return Number((paramsB * 0.58 + 1.0).toFixed(2));
  return Number((paramsB * 0.62 + 1.0).toFixed(2));
}

export function shortModelLabel(modelId = '') {
  const base = String(modelId || '').split('/').pop() || '';
  return base.replace(/-MLX-4bit.*|-4bit.*|-Instruct.*/i, '').slice(0, 22);
}

export function getLedgerTokPerSec(ledger, nodeId = '', modelId = '') {
  if (!ledger || typeof ledger.listActive !== 'function') {
  console.error('Invalid ledger provided to getLedgerTokPerSec:', ledger);
  return 0;
}
  const wantNode = String(nodeId || '').trim().toLowerCase();
  const wantModel = String(modelId || '').trim().toLowerCase();
  let best = 0;
  for (const e of ledger.listActive()) {
    if (!e) continue;
    const nodeMatch = !wantNode || String(e.node_id || '').trim().toLowerCase() === wantNode;
    const modelMatch = wantModel && String(e.model_id || '').trim().toLowerCase() === wantModel;
    if (nodeMatch && modelMatch) best = Math.max(best, Number(e.tok_per_sec) || 0);
  }
  return best;
}

export function scoreCandidateBrain(candidate, { ledger = null, taskType = 'general' } = {}) {
  if (!candidate || candidate.online === false || !String(candidate.model || '').trim()) return -Infinity;
  const hs = String(candidate.host_state || 'IDLE').trim().toUpperCase();
  if (BLOCKED_HOST_STATES.has(hs)) return -Infinity;

  const model = String(candidate.model || '').trim();
  const kind = String(candidate.slot_kind || '').toLowerCase();
  const slotVramGb = Number(candidate.slot_vram_gb) || 0;
  const estVramGb = estimateModelVramGb(model, candidate.model_size_gb);
  if (slotVramGb > 0 && estVramGb > 0) {
    if (kind === 'cuda' && estVramGb > slotVramGb * 0.85) return -Infinity;
    if (kind === 'unified_ram' && !candidate.is_active_splash_model && estVramGb > slotVramGb * 0.80) return -Infinity;
  }

  const tierScore = estimateModelTierScore(model);
  const tps = Number(candidate.tok_per_sec) || getLedgerTokPerSec(ledger, candidate.node_id, model);
  const speedBonus = Math.min(45, tps * 0.8);
  const nativeUnifiedBonus = (kind === 'unified_ram' && (candidate.engine === 'splash' || candidate.is_active_splash_model)) ? 18 : 0;
  const loadPenalty = Math.max(0, Number(candidate.active_work_count) || 0) * 14;
  const paramsB = extractModelParamsB(model);
  const task = String(taskType || 'general').toLowerCase();

  let taskBonus = 0;
  if (task === 'media') {
    taskBonus = kind === 'cuda' ? 120 : (candidate.engine === 'comfyui' ? 140 : -20);
  } else if (task === 'triage') {
    taskBonus = paramsB > 0 && paramsB <= 7 ? 90 : (paramsB <= 14 ? 20 : -40);
    taskBonus += Math.min(40, tps * 1.2);
  } else if (task === 'reasoning' || task === 'coding') {
    taskBonus = tierScore * 0.6;
  }

  return Number((tierScore + speedBonus + nativeUnifiedBonus + taskBonus - loadPenalty).toFixed(2));
}

export function validateProviderBinary(engine, binaryPath = '') {
  const eng = String(engine || '').trim().toLowerCase();
  const p = String(binaryPath || '').trim();
  if (!p) return true;
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

export function extractBrainCandidates(nodes = [], { aliasStore = null, ledger = null } = {}) {
  const candidates = [];
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (!n || typeof n !== 'object') continue;
    const statusVal = String(n.health_status || n.status || '').trim().toUpperCase();
    const isFailed = n.health_monitor_fail === true || statusVal === 'FAIL' || statusVal === 'HEALTH_MONITOR_FAIL' || statusVal === 'UNHEALTHY';
    if (n.online === false || isFailed) continue;
    const nodeId = String(n.nodeId || n.node_id || '').trim();
    if (!nodeId) continue;
    const hostname = String(n.hostname || n.nodeName || nodeId).trim();
    const display_name = aliasStore ? aliasStore.resolveDisplayName(nodeId, hostname) : (String(n.display_name || '').trim() || hostname);
    const host_state = String(n.hostSensor?.host_state || n.fact_sheet?.host_state || n.host_state || 'IDLE').toUpperCase();
    const activeWork = Number(n.active_work?.count ?? n.activeWorkCount ?? 0) || 0;
    const slots = Array.isArray(n.fact_sheet?.compute_slots) ? n.fact_sheet.compute_slots : [];
    const seen = new Set();

    const push = ({ engine, model, slot_id = '', slot_kind = '', slot_vram_gb = 0, is_active_splash_model = false, tok_per_sec = 0, binary_path = '' }) => {
      const m = String(model || '').trim();
      let eng = String(engine || '').trim().toLowerCase();
      if (!m || !eng) return;
      if (binary_path && !validateProviderBinary(eng, binary_path)) {
        eng = 'none';
      }
      if (eng === 'none') return;
      const key = `${nodeId}::${eng}::${m.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      const isMac = n.platform === 'darwin';
      const inferredKind = slot_kind || slots[0]?.kind || (isMac ? 'unified_ram' : (Number(n.gpu?.vramGb) > 0 ? 'cuda' : 'cpu'));
      const matchedSlot = slots.find((s) => s.slot_id === slot_id) || slots[0] || null;
      const inferredVram = Number(slot_vram_gb) || Number(matchedSlot?.vram_total_gb) || (isMac ? Number(n.ram?.totalGb || n.gpu?.vramGb || 0) : (Number(n.gpu?.count) > 1 ? Number(n.gpu.vramGb) / Number(n.gpu.count) : Number(n.gpu?.vramGb || 0)));
      candidates.push({
        node_id: nodeId,
        display_name,
        hostname,
        online: true,
        host_state,
        active_work_count: activeWork,
        engine: eng,
        model: m,
        slot_id: slot_id || matchedSlot?.slot_id || '',
        slot_kind: inferredKind,
        slot_vram_gb: Number(inferredVram) || 0,
        is_active_splash_model: Boolean(is_active_splash_model),
        tok_per_sec: Number(tok_per_sec) || getLedgerTokPerSec(ledger, nodeId, m)
      });
    };

    for (const sl of slots) {
      const slEng = Array.isArray(sl?.engines) && sl.engines[0] ? sl.engines[0] : (n.platform === 'darwin' ? 'splash' : 'ollama');
      for (const m of Array.isArray(sl?.loaded_models) ? sl.loaded_models : []) {
        push({ engine: slEng, model: m, slot_id: sl.slot_id, slot_kind: sl.kind, slot_vram_gb: sl.vram_total_gb, is_active_splash_model: slEng === 'splash' });
      }
    }
    for (const de of Array.isArray(n.detected_engines) ? n.detected_engines : []) {
      if (!de?.running) continue;
      const activeSet = new Set((de.active_models || []).map((x) => String(x || '').toLowerCase()));
      for (const m of [...(de.active_models || []), ...(de.installed_models || [])]) {
        push({ engine: de.type, model: m, slot_id: n.platform === 'darwin' ? 'unified0' : 'gpu0', slot_kind: n.platform === 'darwin' ? 'unified_ram' : 'cuda', is_active_splash_model: de.type === 'splash' && activeSet.has(String(m || '').toLowerCase()) });
      }
    }
    for (const m of Array.isArray(n.splashModels) ? n.splashModels : []) {
      push({ engine: 'splash', model: m, slot_id: 'unified0', slot_kind: 'unified_ram', is_active_splash_model: true });
    }
    if (n.ollama?.available) {
      for (const m of Array.isArray(n.ollama.models) ? n.ollama.models : []) {
        push({ engine: 'local-ai', model: typeof m === 'string' ? m : m?.name || m?.model, slot_id: slots[0]?.slot_id || 'gpu0', slot_kind: slots[0]?.kind || 'cuda' });
      }
    }
    if (n.activeModel) {
      const eng = Array.isArray(n.splashModels) && n.splashModels.includes(n.activeModel) ? 'splash' : 'local-ai';
      push({ engine: eng, model: n.activeModel });
    }
  }
  return candidates;
}

export class OrchestratorBrainStore {
  constructor({ filePath = '' } = {}) {
    this.filePath = filePath ? path.resolve(String(filePath)) : '';
    this.config = { ...DEFAULT_BRAIN_CONFIG };
    if (this.filePath) this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const mode = ORCHESTRATOR_MODES.includes(raw?.mode) ? raw.mode : 'auto';
      this.config = {
        mode,
        manual_node_id: String(raw?.manual_node_id || '').trim(),
        manual_model_id: String(raw?.manual_model_id || '').trim(),
        manual_engine: String(raw?.manual_engine || '').trim().toLowerCase(),
        updated_at: raw?.updated_at || null
      };
    } catch {}
  }

  _save() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  getConfig() {
    return { ...this.config };
  }

  updateConfig(patch = {}) {
    const mode = patch?.mode !== undefined ? String(patch.mode).trim().toLowerCase() : this.config.mode;
    if (!ORCHESTRATOR_MODES.includes(mode)) {
      return { ok: false, error: `Chế độ không hợp lệ: "${mode}". Chỉ hỗ trợ auto | by_task | manual.` };
    }
    this.config = {
      mode,
      manual_node_id: patch?.manual_node_id !== undefined ? String(patch.manual_node_id || '').trim() : this.config.manual_node_id,
      manual_model_id: patch?.manual_model_id !== undefined ? String(patch.manual_model_id || '').trim() : this.config.manual_model_id,
      manual_engine: patch?.manual_engine !== undefined ? String(patch.manual_engine || '').trim().toLowerCase() : this.config.manual_engine,
      updated_at: new Date().toISOString()
    };
    this._save();
    return { ok: true, config: this.getConfig() };
  }
}

export function selectOrchestratorBrain({
  config = DEFAULT_BRAIN_CONFIG,
  nodes = [],
  candidates = null,
  taskType = 'general',
  ledger = null,
  aliasStore = null
} = {}) {
  const safeConfig = config && typeof config === 'object' ? config : DEFAULT_BRAIN_CONFIG;
  if (!Array.isArray(nodes) && candidates === null) {
    nodes = [];
  }
  const mode = ORCHESTRATOR_MODES.includes(safeConfig?.mode) ? safeConfig.mode : 'auto';
  const mode_label = ORCHESTRATOR_MODE_LABELS[mode] || 'Tự động';
  const list = Array.isArray(candidates) ? candidates : extractBrainCandidates(nodes, { aliasStore, ledger });
  const ranked = list
    .map((c) => ({ c, score: scoreCandidateBrain(c, { ledger, taskType: mode === 'by_task' ? taskType : 'general' }) }))
    .filter((x) => Number.isFinite(x.score))
    .sort((a, b) => b.score - a.score);

  let chosen = null;
  let fallback_used = false;
  let warning = '';

  if (mode === 'manual') {
    const wantNode = String(config?.manual_node_id || '').trim();
    const wantModel = String(config?.manual_model_id || '').trim().toLowerCase();
    const hit = ranked.find((x) => x.c.node_id === wantNode && (!wantModel || x.c.model.toLowerCase() === wantModel));
    if (hit) {
      chosen = hit;
    } else if (ranked.length > 0) {
      chosen = ranked[0];
      fallback_used = true;
      const pinnedName = aliasStore ? aliasStore.resolveDisplayName(wantNode, wantNode) : (wantNode || 'node đã ghim');
      warning = `Node "${pinnedName}" đang offline/bận — tự chuyển tạm sang ${chosen.c.display_name}.`;
    } else {
      warning = `Node "${wantNode || 'đã ghim'}" offline và không có node thay thế.`;
    }
  } else if (mode === 'by_task') {
    const taskFiltered = ranked.filter((x) => x.score > 0);
    chosen = taskFiltered[0] || ranked[0] || null;
  } else {
    chosen = ranked[0] || null;
  }

  if (!chosen) {
    return {
      mode,
      mode_label,
      task_type: taskType,
      node_id: null,
      display_name: '',
      hostname: '',
      engine: '',
      model: '',
      slot_id: '',
      score: 0,
      fallback_used,
      warning: warning || 'Chưa có node Local AI khả dụng.',
      summary_label: `${mode_label} · Chưa có não online`
    };
  }

  const c = chosen.c;
  const shortMod = shortModelLabel(c.model);
  return {
    mode,
    mode_label,
    task_type: taskType,
    node_id: c.node_id,
    display_name: c.display_name,
    hostname: c.hostname,
    engine: c.engine,
    model: c.model,
    slot_id: c.slot_id,
    score: chosen.score,
    fallback_used,
    warning,
    summary_label: `${mode_label} · ${c.display_name}${shortMod ? ` (${shortMod})` : ''}`
  };
}
