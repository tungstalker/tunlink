/**
 * Per-Profile Operational Settings Store & External Inbound Isolation Resolver.
 * Layer 2 `routing` domain: zero cross-domain imports, zero npm dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ORCHESTRATOR_MODES } from './orchestrator-brain.mjs';
import {
  OPTIMIZER_MODES,
  DEFAULT_CONTEXT_OPTIMIZER,
  EXTERNAL_INBOUND_CONTEXT_OPTIMIZER,
  normalizeContextOptimizerConfig,
  defaultContextOptimizerRegistry
} from './context-optimizer-registry.mjs';
import {
  DEFAULT_PROFILE_IDENTITY,
  defaultWorkspaceRootForProfile,
  normalizeProfileIdentity,
  normalizeProfileWorkspace,
  ensureProfileWorkspaceDirs,
  scanProfileProjects,
  slugifyProjectName,
  buildActiveProfileContextBlock
} from './profile-workspace.mjs';

export const EXTERNAL_INBOUND_PROFILE_SLUG = 'external-inbound';
export const EXTERNAL_INBOUND_PROFILE_NAME = 'External Inbound · API/Liên minh';

export const VALID_WORKFLOW_MODES = Object.freeze([
  'auto',
  'gpu-vram-first',
  'resource-saver',
  'quality-first',
  'cloud-first',
  'speed-first'
]);

export const VALID_ENGINE_PREFERENCES = Object.freeze([
  'auto',
  'builtin_first',
  'external_first'
]);

const DEFAULT_ORCHESTRATOR_BRAIN = Object.freeze({
  mode: 'auto',
  manual_node_id: '',
  manual_model_id: '',
  manual_engine: ''
});

export const DEFAULT_PROFILE_SETTINGS = Object.freeze({
  orchestrator_brain: DEFAULT_ORCHESTRATOR_BRAIN,
  workflow_mode: 'auto',
  context_optimizer: DEFAULT_CONTEXT_OPTIMIZER,
  engine_preference: 'auto',
  swarm_shield_strict: false,
  owner_dev_mode: false,
  identity: DEFAULT_PROFILE_IDENTITY
});

export const EXTERNAL_INBOUND_DEFAULTS = Object.freeze({
  orchestrator_brain: DEFAULT_ORCHESTRATOR_BRAIN,
  workflow_mode: 'auto',
  context_optimizer: EXTERNAL_INBOUND_CONTEXT_OPTIMIZER,
  engine_preference: 'auto',
  swarm_shield_strict: true,
  owner_dev_mode: false,
  identity: DEFAULT_PROFILE_IDENTITY
});

const PROFILE_ID_RE = /[^a-z0-9._-]/g;

function normalizeProfileId(raw) {
  return String(raw || '').trim().toLowerCase().replace(PROFILE_ID_RE, '').slice(0, 48) || 'default';
}

export function normalizeOrchestratorBrainSetting(raw, fallback = DEFAULT_ORCHESTRATOR_BRAIN) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_ORCHESTRATOR_BRAIN;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      mode: ORCHESTRATOR_MODES.includes(base.mode) ? base.mode : 'auto',
      manual_node_id: String(base.manual_node_id || '').trim(),
      manual_model_id: String(base.manual_model_id || '').trim(),
      manual_engine: String(base.manual_engine || '').trim().toLowerCase()
    };
  }
  const rawMode = raw.mode !== undefined ? String(raw.mode).trim().toLowerCase() : String(base.mode || 'auto').trim().toLowerCase();
  const mode = ORCHESTRATOR_MODES.includes(rawMode) ? rawMode : (ORCHESTRATOR_MODES.includes(base.mode) ? base.mode : 'auto');
  const nodeVal = raw.manual_node_id !== undefined
    ? raw.manual_node_id
    : (raw.target_node !== undefined ? raw.target_node : raw.targetNodeId);
  return {
    mode,
    manual_node_id: nodeVal !== undefined ? String(nodeVal || '').trim().slice(0, 80) : String(base.manual_node_id || '').trim(),
    manual_model_id: raw.manual_model_id !== undefined ? String(raw.manual_model_id || '').trim().slice(0, 160) : String(base.manual_model_id || '').trim(),
    manual_engine: raw.manual_engine !== undefined ? String(raw.manual_engine || '').trim().toLowerCase().slice(0, 40) : String(base.manual_engine || '').trim().toLowerCase()
  };
}

export function normalizeProfileSettings(raw = {}, fallback = DEFAULT_PROFILE_SETTINGS) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_PROFILE_SETTINGS;
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawWf = src.workflow_mode !== undefined ? String(src.workflow_mode).trim().toLowerCase() : String(base.workflow_mode || 'auto').trim().toLowerCase();
  const rawEng = src.engine_preference !== undefined ? String(src.engine_preference).trim().toLowerCase() : String(base.engine_preference || 'auto').trim().toLowerCase();
  return {
    orchestrator_brain: normalizeOrchestratorBrainSetting(src.orchestrator_brain, base.orchestrator_brain),
    workflow_mode: VALID_WORKFLOW_MODES.includes(rawWf) ? rawWf : (VALID_WORKFLOW_MODES.includes(base.workflow_mode) ? base.workflow_mode : 'auto'),
    context_optimizer: normalizeContextOptimizerConfig(src.context_optimizer, base.context_optimizer),
    engine_preference: VALID_ENGINE_PREFERENCES.includes(rawEng) ? rawEng : (VALID_ENGINE_PREFERENCES.includes(base.engine_preference) ? base.engine_preference : 'auto'),
    swarm_shield_strict: src.swarm_shield_strict !== undefined ? Boolean(src.swarm_shield_strict) : Boolean(base.swarm_shield_strict),
    owner_dev_mode: src.owner_dev_mode !== undefined ? Boolean(src.owner_dev_mode) : Boolean(base.owner_dev_mode),
    identity: normalizeProfileIdentity(src.identity, base.identity)
  };
}

export function buildExternalInboundProfileDefinition(nowIso = new Date().toISOString()) {
  return {
    slug: EXTERNAL_INBOUND_PROFILE_SLUG,
    name: EXTERNAL_INBOUND_PROFILE_NAME,
    description: 'Profile hệ thống cô lập cho World API /v1, Alliance AI và Nhóm bạn.',
    isSystem: true,
    storageMode: 'shared-db',
    readNamespaces: [`profile/${EXTERNAL_INBOUND_PROFILE_SLUG}/`],
    defaultNamespace: `profile/${EXTERNAL_INBOUND_PROFILE_SLUG}`,
    workerWritePolicy: 'strict',
    autoInject: false,
    maxTokens: 600,
    routingMode: 'auto',
    enginePreference: 'auto',
    modelPreference: '',
    preferredNodeId: '',
    systemInstruction: '',
    harness: {},
    skills: [],
    rules: [],
    plugins: [],
    password_hash: null,
    mcp_token_hash: null,
    settings: normalizeProfileSettings(EXTERNAL_INBOUND_DEFAULTS, EXTERNAL_INBOUND_DEFAULTS),
    createdByNode: 'system',
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

function cloneObj(obj) {
  if (!obj || typeof obj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : v;
  }
  return out;
}

function mergeSettingsLayers(base, override) {
  const b = base || {};
  const o = override && typeof override === 'object' ? override : {};
  const brainMerged = o.orchestrator_brain && typeof o.orchestrator_brain === 'object'
    ? { ...(b.orchestrator_brain || {}), ...o.orchestrator_brain }
    : b.orchestrator_brain;
  const optMerged = o.context_optimizer && typeof o.context_optimizer === 'object'
    ? { ...(b.context_optimizer || {}), ...o.context_optimizer }
    : b.context_optimizer;
  return normalizeProfileSettings(
    {
      ...b,
      ...o,
      orchestrator_brain: brainMerged,
      context_optimizer: optMerged
    },
    b
  );
}

function invalidSetting(error) {
  return { ok: false, statusCode: 400, code: 'INVALID_PROFILE_SETTING', error };
}

export class ProfileSettingsStore {
  constructor({ filePath = '', dataDir = '', optimizerRegistry = defaultContextOptimizerRegistry } = {}) {
    this.filePath = filePath ? path.resolve(String(filePath)) : '';
    this.dataDir = dataDir ? path.resolve(String(dataDir)) : (this.filePath ? path.dirname(this.filePath) : '');
    this.optimizerRegistry = optimizerRegistry || defaultContextOptimizerRegistry;
    this._overrides = {};
    if (this.filePath) this._load();
    if (!this._overrides.default) this._overrides.default = {};
    if (!this._overrides[EXTERNAL_INBOUND_PROFILE_SLUG]) this._overrides[EXTERNAL_INBOUND_PROFILE_SLUG] = {};
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8') || '{}');
      const map = raw?.profiles && typeof raw.profiles === 'object' ? raw.profiles : {};
      for (const [k, v] of Object.entries(map)) {
        const id = normalizeProfileId(k);
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          this._overrides[id] = cloneObj(v);
        }
      }
    } catch {
      // Missing or corrupt settings file starts clean with defaults
    }
  }

  _save() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      const payload = { version: 1, updated_at: new Date().toISOString(), profiles: this._overrides };
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Best-effort atomic persistence
    }
  }

  normalizeId(id) {
    return normalizeProfileId(id);
  }

  getRawOverrides(profileId) {
    const id = this.normalizeId(profileId);
    return cloneObj(this._overrides[id] || {});
  }

  getSettings(profileId = 'default', { inheritFromDefault = true } = {}) {
    const id = this.normalizeId(profileId);
    const ownOverride = this._overrides[id] || {};
    let merged;
    if (id === EXTERNAL_INBOUND_PROFILE_SLUG) {
      merged = mergeSettingsLayers(EXTERNAL_INBOUND_DEFAULTS, ownOverride);
    } else if (id === 'default' || !inheritFromDefault) {
      merged = mergeSettingsLayers(DEFAULT_PROFILE_SETTINGS, ownOverride);
    } else {
      const defaultEffective = mergeSettingsLayers(DEFAULT_PROFILE_SETTINGS, this._overrides.default);
      merged = mergeSettingsLayers(defaultEffective, ownOverride);
    }
    // Workspace is STRICTLY isolated per profile — NEVER inherited from default
    merged.workspace = normalizeProfileWorkspace(ownOverride.workspace, {
      profileId: id,
      dataDir: this.dataDir
    });
    return merged;
  }

  updateSettings(profileId = 'default', patch = {}) {
    const id = this.normalizeId(profileId);
    const src = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};

    // Strict validation before mutating state
    if (src.orchestrator_brain !== undefined) {
      if (!src.orchestrator_brain || typeof src.orchestrator_brain !== 'object' || Array.isArray(src.orchestrator_brain)) {
        return invalidSetting('orchestrator_brain phải là object.');
      }
      if (src.orchestrator_brain.mode !== undefined) {
        const m = String(src.orchestrator_brain.mode || '').trim().toLowerCase();
        if (!ORCHESTRATOR_MODES.includes(m)) {
          return invalidSetting(`orchestrator_brain.mode không hợp lệ: "${m}".`);
        }
      }
    }
    if (src.workflow_mode !== undefined) {
      const wf = String(src.workflow_mode || '').trim().toLowerCase();
      if (!VALID_WORKFLOW_MODES.includes(wf)) {
        return invalidSetting(`workflow_mode không hợp lệ: "${wf}".`);
      }
    }
    if (src.engine_preference !== undefined) {
      const ep = String(src.engine_preference || '').trim().toLowerCase();
      if (!VALID_ENGINE_PREFERENCES.includes(ep)) {
        return invalidSetting(`engine_preference không hợp lệ: "${ep}".`);
      }
    }
    if (src.context_optimizer !== undefined) {
      if (!src.context_optimizer || typeof src.context_optimizer !== 'object' || Array.isArray(src.context_optimizer)) {
        return invalidSetting('context_optimizer phải là object.');
      }
      if (src.context_optimizer.mode !== undefined) {
        const om = String(src.context_optimizer.mode || '').trim().toLowerCase();
        if (!OPTIMIZER_MODES.includes(om)) {
          return invalidSetting(`context_optimizer.mode không hợp lệ: "${om}".`);
        }
      }
    }

    const cur = cloneObj(this._overrides[id] || {});
    if (src.orchestrator_brain !== undefined) {
      const prevBrain = cur.orchestrator_brain && typeof cur.orchestrator_brain === 'object' ? { ...cur.orchestrator_brain } : {};
      const b = src.orchestrator_brain;
      if (b.mode !== undefined) prevBrain.mode = String(b.mode).trim().toLowerCase();
      const nodeVal = b.manual_node_id !== undefined ? b.manual_node_id : (b.target_node !== undefined ? b.target_node : b.targetNodeId);
      if (nodeVal !== undefined) prevBrain.manual_node_id = String(nodeVal || '').trim().slice(0, 80);
      if (b.manual_model_id !== undefined) prevBrain.manual_model_id = String(b.manual_model_id || '').trim().slice(0, 160);
      if (b.manual_engine !== undefined) prevBrain.manual_engine = String(b.manual_engine || '').trim().toLowerCase().slice(0, 40);
      cur.orchestrator_brain = prevBrain;
    }
    if (src.workflow_mode !== undefined) {
      cur.workflow_mode = String(src.workflow_mode).trim().toLowerCase();
    }
    if (src.engine_preference !== undefined) {
      cur.engine_preference = String(src.engine_preference).trim().toLowerCase();
    }
    if (src.context_optimizer !== undefined) {
      const prevOpt = cur.context_optimizer && typeof cur.context_optimizer === 'object' ? { ...cur.context_optimizer } : {};
      const o = src.context_optimizer;
      if (o.enabled !== undefined) prevOpt.enabled = Boolean(o.enabled);
      if (o.provider !== undefined) prevOpt.provider = String(o.provider || '').trim().toLowerCase().slice(0, 48) || 'none';
      if (o.mode !== undefined) prevOpt.mode = String(o.mode).trim().toLowerCase();
      cur.context_optimizer = prevOpt;
    }
    if (src.swarm_shield_strict !== undefined) {
      cur.swarm_shield_strict = Boolean(src.swarm_shield_strict);
    }
    if (src.owner_dev_mode !== undefined) {
      cur.owner_dev_mode = Boolean(src.owner_dev_mode);
    }

    if (src.identity !== undefined) {
      if (!src.identity || typeof src.identity !== 'object' || Array.isArray(src.identity)) {
        return invalidSetting('identity phải là object.');
      }
      cur.identity = normalizeProfileIdentity(src.identity, cur.identity);
    }
    if (src.workspace !== undefined) {
      if (!src.workspace || typeof src.workspace !== 'object' || Array.isArray(src.workspace)) {
        return invalidSetting('workspace phải là object.');
      }
      cur.workspace = normalizeProfileWorkspace(src.workspace, {
        profileId: id,
        dataDir: this.dataDir,
        fallback: cur.workspace
      });
    }

    this._overrides[id] = cur;
    this._save();
    const effective = this.getSettings(id);
    return {
      ok: true,
      profile_id: id,
      overrides: this.getRawOverrides(id),
      settings: effective,
      effective
    };
  }

  touchActiveProject(profileId = 'default', { slug, name = '', projectPath = '' } = {}) {
    const id = this.normalizeId(profileId);
    const cleanSlug = slugifyProjectName(slug || name || '');
    if (!cleanSlug) return this.getSettings(id).workspace;
    const curWs = this.getSettings(id).workspace;
    const nextPath = String(projectPath || path.join(curWs.workspaceRoot, cleanSlug)).trim();
    const nowIso = new Date().toISOString();
    const rest = (curWs.recentProjects || []).filter((p) => p.slug !== cleanSlug);
    const recentProjects = [{ slug: cleanSlug, name: String(name || cleanSlug).trim(), path: nextPath, updatedAt: nowIso }, ...rest].slice(0, 20);
    const res = this.updateSettings(id, {
      workspace: {
        workspaceRoot: curWs.workspaceRoot,
        activeProjectSlug: cleanSlug,
        recentProjects
      }
    });
    return res.settings?.workspace || curWs;
  }

  getProfileWorkspaceSnapshot(profileId = 'default') {
    const id = this.normalizeId(profileId);
    const settings = this.getSettings(id);
    const workspaceRoot = settings.workspace.workspaceRoot || defaultWorkspaceRootForProfile(id, this.dataDir);
    ensureProfileWorkspaceDirs(workspaceRoot);
    const projects = scanProfileProjects(workspaceRoot, { ownerProfileId: id });
    const contextBlock = buildActiveProfileContextBlock({
      profileId: id,
      identity: settings.identity,
      workspace: { ...settings.workspace, workspaceRoot },
      projects
    });
    return {
      profileId: id,
      identity: settings.identity,
      workspace: { ...settings.workspace, workspaceRoot },
      projects,
      contextBlock
    };
  }

  deleteSettings(profileId) {
    const id = this.normalizeId(profileId);
    if (id === 'default' || id === EXTERNAL_INBOUND_PROFILE_SLUG) {
      return {
        ok: false,
        statusCode: 400,
        code: 'SYSTEM_PROFILE_PROTECTED',
        error: `Không thể xóa cấu hình của profile hệ thống "${id}".`
      };
    }
    delete this._overrides[id];
    this._save();
    return { ok: true, deleted: id };
  }

  resolveExternalInboundProfile({ source = 'world-api', keyProfile = '', lockKeyProfile = false } = {}) {
    const src = String(source || 'world-api').trim().toLowerCase();
    const cleanKeyProfile = String(keyProfile || '').trim().toLowerCase().replace(PROFILE_ID_RE, '').slice(0, 48);
    let profileId = EXTERNAL_INBOUND_PROFILE_SLUG;
    if ((src === 'world-api' || src === 'v1') && cleanKeyProfile) {
      profileId = cleanKeyProfile;
    }
    const settings = this.getSettings(profileId);
    const isExternalInbound = profileId === EXTERNAL_INBOUND_PROFILE_SLUG;
    const resolvedOpt = this.optimizerRegistry.resolveEffective(settings.context_optimizer, {
      allowInternalGraph: !isExternalInbound
    });
    const allowInternalCodeGraph = !isExternalInbound && Boolean(resolvedOpt.active);
    return {
      profileId,
      isExternalInbound,
      lockMemoryProfile: isExternalInbound ? true : Boolean(lockKeyProfile),
      settings,
      policy: {
        swarm_shield_strict: Boolean(settings.swarm_shield_strict),
        owner_dev_mode: isExternalInbound ? false : Boolean(settings.owner_dev_mode),
        allow_internal_code_graph: allowInternalCodeGraph
      }
    };
  }

  listAll() {
    const ids = new Set(['default', EXTERNAL_INBOUND_PROFILE_SLUG, ...Object.keys(this._overrides)]);
    const out = {};
    for (const id of ids) out[id] = this.getSettings(id);
    return out;
  }
}
