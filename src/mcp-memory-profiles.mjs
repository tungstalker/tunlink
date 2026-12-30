import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { checkTextForSecrets } from './secret-guard.mjs';
import { McpMemoryStore } from './mcp-memory-store.mjs';
import { hashProfilePassword, hashMcpProfileToken } from './profile-auth.mjs';
import {
  CentralMemoryService,
  DEFAULT_MEMORY_INJECT_MAX_TOKENS,
  normalizeNamespace
} from './mcp-memory-service.mjs';
import {
  EXTERNAL_INBOUND_PROFILE_SLUG,
  buildExternalInboundProfileDefinition
} from './routing/index.mjs';

const VALID_STORAGE_MODES = new Set(['shared-db', 'isolated-db']);
const VALID_WORKER_POLICIES = new Set(['strict', 'auto-draft']);
const VALID_ROUTING_MODES = new Set(['auto', 'local-only', 'hybrid']);
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

function makeProfileError(message, code = 'MEMORY_PROFILE_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function normalizeProfileSlug(raw) {
  const slug = String(raw || '')
    .trim()
    .replace(/đ/gi, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48);
  return slug;
}

function normalizeNamespaceList(raw, fallback = []) {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\n,]+/)
      : fallback;
  const out = [];
  const seen = new Set();
  for (const entry of items || []) {
    const clean = String(entry || '').trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+/, '');
    if (!clean) continue;
    // Allow top-level prefixes like "shared/" or "project/" as well as specific namespaces
    const norm = clean.endsWith('/*')
      ? `${clean.slice(0, -1)}`
      : clean.endsWith('/')
        ? clean
        : (['shared', 'project', 'profile', 'pending'].includes(clean) ? `${clean}/` : clean);
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
    if (out.length >= 24) break;
  }
  return out;
}

const VALID_PRIORITIES = new Set(['always', 'high', 'normal']);

function assertNoProfileSecret(text, fieldLabel = 'profile') {
  const s = String(text || '');
  if (!s) return;
  const sec = checkTextForSecrets(s);
  if (!sec.ok) {
    throw makeProfileError(
      `Từ chối lưu ${fieldLabel} chứa bí mật/token (${sec.secretName}).`,
      'MEMORY_SECRET_BLOCKED',
      400
    );
  }
  if (/\bsk-tl-[A-Za-z0-9_-]{12,}\b|\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i.test(s)) {
    throw makeProfileError(
      `Từ chối lưu ${fieldLabel} chứa API Key/Bearer Token.`,
      'MEMORY_SECRET_BLOCKED',
      400
    );
  }
}

export function normalizeProfileHarness(raw, existing = null) {
  if (raw === undefined) {
    return existing && typeof existing === 'object' ? { ...existing } : {};
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const stackLabel = String(raw.stackLabel || '').trim().slice(0, 120);
  const testCommand = String(raw.testCommand || '').trim().slice(0, 400);
  const buildCommand = String(raw.buildCommand || '').trim().slice(0, 400);
  const lintCommand = String(raw.lintCommand || '').trim().slice(0, 400);
  const verifyChecklist = String(raw.verifyChecklist || '').trim().slice(0, 4000);
  assertNoProfileSecret([stackLabel, testCommand, buildCommand, lintCommand, verifyChecklist].join('\n'), 'harness');
  const protectedPaths = Array.from(new Set(
    (Array.isArray(raw.protectedPaths)
      ? raw.protectedPaths
      : typeof raw.protectedPaths === 'string'
        ? raw.protectedPaths.split(/[\n,]+/)
        : [])
      .map((s) => String(s || '').trim().slice(0, 120))
      .filter(Boolean)
  )).slice(0, 40);
  const rawRounds = Number(raw.maxRepairRounds);
  const maxRepairRounds = Number.isFinite(rawRounds) ? Math.max(0, Math.min(5, Math.round(rawRounds))) : 2;
  return {
    stackLabel,
    testCommand,
    buildCommand,
    lintCommand,
    verifyChecklist,
    autoVerify: raw.autoVerify !== false,
    worktreeIsolation: raw.worktreeIsolation !== false,
    seedUpstreamPatches: raw.seedUpstreamPatches !== false,
    maxRepairRounds,
    protectedPaths
  };
}

export function normalizeProfileSkills(raw, existing = null) {
  if (raw === undefined) {
    return Array.isArray(existing) ? existing.map((x) => ({ ...x })) : [];
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 100);
    const content = String(item.content || '').trim().slice(0, 6000);
    if (!name || !content) continue;
    const id = normalizeProfileSlug(item.id || name) || `skill-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    assertNoProfileSecret(`${name}\n${item.description || ''}\n${content}`, `skill "${name}"`);
    const triggerKeywords = Array.isArray(item.triggerKeywords)
      ? item.triggerKeywords.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean).slice(0, 20)
      : typeof item.triggerKeywords === 'string'
        ? item.triggerKeywords.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean).slice(0, 20)
        : [];
    out.push({
      id,
      name,
      icon: String(item.icon || '⚡').trim().slice(0, 8) || '⚡',
      description: String(item.description || '').trim().slice(0, 300),
      triggerKeywords,
      content,
      source: String(item.source || '').trim().slice(0, 120),
      enabled: item.enabled !== false
    });
    if (out.length >= 40) break;
  }
  return out;
}

export function normalizeProfileRules(raw, existing = null) {
  if (raw === undefined) {
    return Array.isArray(existing) ? existing.map((x) => ({ ...x })) : [];
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 120);
    const content = String(item.content || '').trim().slice(0, 2000);
    if (!name || !content) continue;
    const id = normalizeProfileSlug(item.id || name) || `rule-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    assertNoProfileSecret(`${name}\n${content}`, `rule "${name}"`);
    const rawPri = String(item.priority || 'high').trim().toLowerCase();
    out.push({
      id,
      name,
      icon: String(item.icon || '🛡️').trim().slice(0, 8) || '🛡️',
      priority: VALID_PRIORITIES.has(rawPri) ? rawPri : 'high',
      content,
      enabled: item.enabled !== false
    });
    if (out.length >= 40) break;
  }
  return out;
}

export function normalizeProfilePlugins(raw, existing = null) {
  if (raw === undefined) {
    return Array.isArray(existing) ? existing.map((x) => ({ ...x })) : [];
  }
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 100);
    if (!name) continue;
    const id = normalizeProfileSlug(item.id || name) || `plugin-${out.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const description = String(item.description || '').trim().slice(0, 300);
    assertNoProfileSecret(`${name}\n${description}`, `plugin "${name}"`);
    const capabilities = Array.isArray(item.capabilities)
      ? item.capabilities.map((c) => String(c || '').trim().slice(0, 60)).filter(Boolean).slice(0, 20)
      : typeof item.capabilities === 'string'
        ? item.capabilities.split(',').map((c) => c.trim().slice(0, 60)).filter(Boolean).slice(0, 20)
        : [];
    out.push({
      id,
      name,
      icon: String(item.icon || '🔌').trim().slice(0, 8) || '🔌',
      source: String(item.source || '').trim().slice(0, 80),
      description,
      capabilities,
      enabled: item.enabled !== false
    });
    if (out.length >= 30) break;
  }
  return out;
}

export function mergeProfileHarness(baseHarness = null, profile = null) {
  const ph = profile?.harness && typeof profile.harness === 'object' ? profile.harness : null;
  if (!ph || Object.keys(ph).length === 0) return baseHarness || null;
  const bh = baseHarness && typeof baseHarness === 'object' ? baseHarness : {};
  const checklistParts = [];
  if (ph.verifyChecklist) checklistParts.push(String(ph.verifyChecklist).trim());
  if (bh.verifyChecklist && !String(ph.verifyChecklist || '').includes(String(bh.verifyChecklist).trim())) {
    checklistParts.push(String(bh.verifyChecklist).trim());
  }
  const protectedPaths = Array.from(new Set([
    ...(Array.isArray(bh.protectedPaths) ? bh.protectedPaths : []),
    ...(Array.isArray(ph.protectedPaths) ? ph.protectedPaths : [])
  ]));
  return {
    ...bh,
    stackLabel: ph.stackLabel || bh.stackLabel || '',
    testCommand: ph.testCommand || bh.testCommand || '',
    buildCommand: ph.buildCommand || bh.buildCommand || '',
    lintCommand: ph.lintCommand || bh.lintCommand || '',
    verifyChecklist: checklistParts.filter(Boolean).join('\n'),
    autoVerify: ph.autoVerify !== undefined ? ph.autoVerify !== false : bh.autoVerify !== false,
    worktreeIsolation: ph.worktreeIsolation !== undefined ? ph.worktreeIsolation !== false : bh.worktreeIsolation !== false,
    seedUpstreamPatches: ph.seedUpstreamPatches !== undefined ? ph.seedUpstreamPatches !== false : bh.seedUpstreamPatches !== false,
    maxRepairRounds: ph.maxRepairRounds ?? bh.maxRepairRounds ?? 2,
    protectedPaths
  };
}

export function buildProfileCapabilityPrompt(profile, { instruction = '', maxChars = 4800 } = {}) {
  if (!profile || typeof profile !== 'object') return '';
  const cap = Math.max(400, Number(maxChars) || 4800);
  const lowInst = String(instruction || '').toLowerCase();
  const sections = [];

  const h = profile.harness && typeof profile.harness === 'object' ? profile.harness : {};
  const hLines = [
    h.stackLabel ? `- Stack: ${h.stackLabel}` : '',
    h.testCommand ? `- Test: \`${h.testCommand}\`` : '',
    h.buildCommand ? `- Build/Check: \`${h.buildCommand}\`` : '',
    h.lintCommand ? `- Lint: \`${h.lintCommand}\`` : '',
    Array.isArray(h.protectedPaths) && h.protectedPaths.length > 0
      ? `- Vùng cấm sửa bừa: ${h.protectedPaths.map((p) => `\`${p}\``).join(', ')}`
      : '',
    h.verifyChecklist ? `- Checklist:\n${h.verifyChecklist}` : ''
  ].filter(Boolean);
  if (hLines.length > 0) {
    sections.push(`### 🧪 Harness\n${hLines.join('\n')}`);
  }

  const priRank = { always: 0, high: 1, normal: 2 };
  const activeRules = (Array.isArray(profile.rules) ? profile.rules : [])
    .filter((r) => r && r.enabled !== false && r.content)
    .sort((a, b) => (priRank[a.priority] ?? 2) - (priRank[b.priority] ?? 2));
  if (activeRules.length > 0) {
    sections.push(`### 🛡️ Rules\n${activeRules.map((r) => `- [${String(r.priority || 'high').toUpperCase()}] ${r.name}: ${r.content}`).join('\n')}`);
  }

  const activeSkills = (Array.isArray(profile.skills) ? profile.skills : []).filter((s) => {
    if (!s || s.enabled === false || !s.content) return false;
    const kws = Array.isArray(s.triggerKeywords) ? s.triggerKeywords : [];
    if (kws.length === 0) return true;
    const slug = normalizeProfileSlug(s.id || s.name);
    if (slug && new RegExp(`(?:^|\\s)\\/${slug}(?:$|\\s|[.,!?])`, 'i').test(lowInst)) return true;
    return kws.some((kw) => kw && lowInst.includes(String(kw).toLowerCase()));
  });
  if (activeSkills.length > 0) {
    sections.push(`### ⚡ Skills\n${activeSkills.map((s) => `#### ${s.icon || '⚡'} ${s.name}\n${s.content}`).join('\n\n')}`);
  }

  const activePlugins = (Array.isArray(profile.plugins) ? profile.plugins : []).filter((p) => p && p.enabled !== false && p.name);
  if (activePlugins.length > 0) {
    const pLines = activePlugins.map((p) => {
      const src = p.source ? ` [${p.source}]` : '';
      const caps = Array.isArray(p.capabilities) && p.capabilities.length ? ` (${p.capabilities.join(', ')})` : '';
      return `- ${p.icon || '🔌'} **${p.name}**${src}${p.description ? `: ${p.description}` : ''}${caps}`;
    });
    sections.push(`### 🔌 Plugins\n${pLines.join('\n')}`);
  }

  if (sections.length === 0) return '';
  const body = `<profile_bundle profile="${profile.slug || 'default'}" name="${profile.name || profile.slug || 'default'}">\n${sections.join('\n\n')}\n</profile_bundle>`;
  if (body.length <= cap) return body;
  return `${body.slice(0, cap - 32).trimEnd()}\n...\n</profile_bundle>`;
}

export function sanitizeProfileForPublic(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const { password_hash, mcp_token_hash, ...rest } = profile;
  return {
    ...rest,
    isLocked: Boolean(password_hash),
    hasMcpToken: Boolean(mcp_token_hash)
  };
}

export function buildDefaultProfile(nowIso = new Date().toISOString()) {
  return {
    slug: 'default',
    name: 'Mặc định (Swarm)',
    description: 'Profile mặc định dùng chung cho toàn Swarm (kế thừa shared/ & project/).',
    isSystem: true,
    storageMode: 'shared-db',
    readNamespaces: ['shared/', 'project/'],
    defaultNamespace: 'shared/infra',
    workerWritePolicy: 'strict',
    autoInject: true,
    maxTokens: Number(process.env.MEMORY_INJECT_MAX_TOKENS || DEFAULT_MEMORY_INJECT_MAX_TOKENS) || 600,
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
    createdByNode: '',
    createdAt: nowIso,
    updatedAt: nowIso
  };
}

export function normalizeProfileInput(raw = {}, existing = null, { nodeId = '' } = {}) {
  const nowIso = new Date().toISOString();
  const slug = existing?.slug || normalizeProfileSlug(raw.slug || raw.name || '');
  if (!slug || !SLUG_RE.test(slug)) {
    throw makeProfileError(
      'Slug profile không hợp lệ (chỉ gồm chữ thường, số, dấu -, _, .; tối đa 48 ký tự).',
      'MEMORY_PROFILE_INVALID_SLUG',
      400
    );
  }

  const name = String(raw.name ?? existing?.name ?? slug).trim().slice(0, 80) || slug;
  const description = String(raw.description ?? existing?.description ?? '').trim().slice(0, 300);

  const rawStorage = String(raw.storageMode ?? existing?.storageMode ?? 'shared-db').trim().toLowerCase();
  const isSystem = Boolean(existing?.isSystem || raw.isSystem || slug === 'default' || slug === EXTERNAL_INBOUND_PROFILE_SLUG);
  const storageMode = slug === 'default' || slug === EXTERNAL_INBOUND_PROFILE_SLUG
    ? 'shared-db'
    : (VALID_STORAGE_MODES.has(rawStorage) ? rawStorage : 'shared-db');

  const rawPolicy = String(raw.workerWritePolicy ?? existing?.workerWritePolicy ?? 'strict').trim().toLowerCase();
  const workerWritePolicy = VALID_WORKER_POLICIES.has(rawPolicy) ? rawPolicy : 'strict';

  const defaultNsFallback = slug === 'default' ? 'shared/infra' : `project/${slug}`;
  let rawDefaultNs = String(raw.defaultNamespace ?? existing?.defaultNamespace ?? defaultNsFallback).trim();
  if (!rawDefaultNs || (slug !== 'default' && (rawDefaultNs === 'project' || rawDefaultNs === 'project/'))) {
    rawDefaultNs = defaultNsFallback;
  } else if (!rawDefaultNs.includes('/') && !rawDefaultNs.includes('..')) {
    const lowerNs = rawDefaultNs.toLowerCase();
    if (!['shared', 'project', 'profile', 'agent', 'pending'].includes(lowerNs)) {
      rawDefaultNs = `project/${normalizeProfileSlug(rawDefaultNs) || rawDefaultNs}`;
    }
  } else if (rawDefaultNs.includes('/') && !rawDefaultNs.includes('..')) {
    const parts = rawDefaultNs.replace(/\\/g, '/').split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const top = parts[0].toLowerCase();
      if (['shared', 'project', 'profile', 'pending'].includes(top)) {
        const rest = parts.slice(1).map((seg) => normalizeProfileSlug(seg) || seg);
        rawDefaultNs = [top, ...rest].join('/');
      }
    }
  }
  const defaultNamespace = normalizeNamespace(rawDefaultNs || defaultNsFallback);

  const readNsFallback = slug === 'default'
    ? ['shared/', 'project/']
    : ['shared/infra', defaultNamespace, `profile/${slug}/`];
  const hasExplicitReadNs = raw.readNamespaces !== undefined && (
    Array.isArray(raw.readNamespaces)
      ? raw.readNamespaces.some((s) => String(s || '').trim().length > 0)
      : String(raw.readNamespaces || '').trim().length > 0
  );
  const readNamespaces = hasExplicitReadNs
    ? normalizeNamespaceList(raw.readNamespaces, readNsFallback)
    : (!existing
      ? normalizeNamespaceList(readNsFallback, readNsFallback)
      : normalizeNamespaceList(existing?.readNamespaces, readNsFallback));
  if (readNamespaces.length === 0) {
    readNamespaces.push(...readNsFallback);
  }

  const autoInject = raw.autoInject !== undefined
    ? Boolean(raw.autoInject)
    : (existing ? existing.autoInject !== false : true);
  const rawMaxTokens = raw.maxTokens !== undefined
    ? Number(raw.maxTokens)
    : (existing ? Number(existing.maxTokens) : DEFAULT_MEMORY_INJECT_MAX_TOKENS);
  const maxTokens = Math.max(60, Math.min(4000, Math.round(Number.isFinite(rawMaxTokens) && rawMaxTokens > 0 ? rawMaxTokens : 600)));

  const rawRouting = String(raw.routingMode ?? existing?.routingMode ?? 'auto').trim().toLowerCase();
  const routingMode = VALID_ROUTING_MODES.has(rawRouting) ? rawRouting : 'auto';
  const enginePreference = String(raw.enginePreference ?? existing?.enginePreference ?? 'auto').trim().toLowerCase().slice(0, 40) || 'auto';
  const modelPreference = String(raw.modelPreference ?? existing?.modelPreference ?? '').trim().slice(0, 120);
  const preferredNodeId = String(raw.preferredNodeId ?? existing?.preferredNodeId ?? '').trim().slice(0, 80);

  const systemInstruction = String(raw.systemInstruction ?? existing?.systemInstruction ?? '').trim().slice(0, 2000);
  if (systemInstruction) {
    assertNoProfileSecret(systemInstruction, 'systemInstruction');
  }

  const harness = normalizeProfileHarness(raw.harness, existing?.harness);
  const skills = normalizeProfileSkills(raw.skills, existing?.skills);
  const rules = normalizeProfileRules(raw.rules, existing?.rules);
  const plugins = normalizeProfilePlugins(raw.plugins, existing?.plugins);

  return {
    slug,
    name,
    description,
    isSystem,
    storageMode,
    readNamespaces,
    defaultNamespace,
    workerWritePolicy,
    autoInject,
    maxTokens,
    routingMode,
    enginePreference,
    modelPreference,
    preferredNodeId,
    systemInstruction,
    harness,
    skills,
    rules,
    plugins,
    password_hash: existing?.password_hash ?? (typeof raw.password_hash === 'string' && raw.password_hash.startsWith('scrypt:v1:') ? raw.password_hash : null),
    mcp_token_hash: existing?.mcp_token_hash ?? (typeof raw.mcp_token_hash === 'string' && raw.mcp_token_hash.startsWith('scrypt:v1:') ? raw.mcp_token_hash : null),
    createdByNode: existing?.createdByNode || String(nodeId || raw.createdByNode || '').trim(),
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso
  };
}

export class McpMemoryProfileManager {
  constructor({ dataDir, sharedStore, getConfig = () => ({}) } = {}) {
    if (!dataDir) throw new Error('McpMemoryProfileManager requires dataDir');
    if (!sharedStore) throw new Error('McpMemoryProfileManager requires sharedStore');
    this.dataDir = path.resolve(String(dataDir));
    this.profilesPath = path.join(this.dataDir, 'mcp-memory-profiles.json');
    this.sharedStore = sharedStore;
    this.getConfig = getConfig;
    this.sharedService = new CentralMemoryService({ store: sharedStore, getConfig });
    this._isolatedStores = new Map(); // slug -> { store, service }
    this._profiles = this._loadProfiles();
  }

  _loadProfiles() {
    const map = new Map();
    const def = buildDefaultProfile();
    const extInbound = buildExternalInboundProfileDefinition();
    map.set('default', def);
    map.set(EXTERNAL_INBOUND_PROFILE_SLUG, extInbound);
    try {
      if (fs.existsSync(this.profilesPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.profilesPath, 'utf8') || '{}');
        const list = Array.isArray(parsed?.profiles) ? parsed.profiles : [];
        for (const raw of list) {
          if (!raw || typeof raw !== 'object') continue;
          try {
            const base = raw.slug === 'default'
              ? def
              : (raw.slug === EXTERNAL_INBOUND_PROFILE_SLUG ? extInbound : null);
            const norm = normalizeProfileInput(raw, base);
            map.set(norm.slug, norm);
          } catch {}
        }
      }
    } catch {}
    return map;
  }

  _saveProfiles() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      profiles: this.listProfiles({ includePrivateHashes: true })
    };
    atomicWriteFileSync(this.profilesPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  listProfiles({ includePrivateHashes = false } = {}) {
    return Array.from(this._profiles.values())
      .sort((a, b) => {
        if (a.slug === 'default') return -1;
        if (b.slug === 'default') return 1;
        if (a.slug === EXTERNAL_INBOUND_PROFILE_SLUG) return 1;
        if (b.slug === EXTERNAL_INBOUND_PROFILE_SLUG) return -1;
        return a.slug.localeCompare(b.slug);
      })
      .map((p) => (includePrivateHashes ? p : sanitizeProfileForPublic(p)));
  }

  getProfile(slug = '', { includePrivateHashes = false } = {}) {
    const clean = String(slug || '').trim().toLowerCase() || 'default';
    const found = this._profiles.get(clean) || null;
    if (!found) return null;
    return includePrivateHashes ? found : sanitizeProfileForPublic(found);
  }

  setProfilePassword(slug, newPassword) {
    const clean = String(slug || '').trim().toLowerCase();
    const existing = this._profiles.get(clean);
    if (!existing) {
      throw makeProfileError(`Không tìm thấy profile "${clean}".`, 'MEMORY_PROFILE_NOT_FOUND', 404);
    }
    const raw = String(newPassword ?? '');
    if (!raw) {
      existing.password_hash = null;
    } else {
      existing.password_hash = hashProfilePassword(raw);
    }
    existing.updatedAt = new Date().toISOString();
    this._saveProfiles();
    return sanitizeProfileForPublic(existing);
  }

  rotateProfileMcpToken(slug) {
    const clean = String(slug || '').trim().toLowerCase();
    const existing = this._profiles.get(clean);
    if (!existing) {
      throw makeProfileError(`Không tìm thấy profile "${clean}".`, 'MEMORY_PROFILE_NOT_FOUND', 404);
    }
    const mcpToken = `mpt_${crypto.randomBytes(24).toString('hex')}`;
    existing.mcp_token_hash = hashMcpProfileToken(mcpToken);
    existing.updatedAt = new Date().toISOString();
    this._saveProfiles();
    return { profile: sanitizeProfileForPublic(existing), mcpToken };
  }

  upsertProfile(payload = {}, { nodeId = '' } = {}) {
    const rawSlug = String(payload.slug || '').trim().toLowerCase();
    const existing = rawSlug ? (this._profiles.get(rawSlug) || null) : null;
    const prevStorageMode = existing?.storageMode;
    // Never allow generic upsert to overwrite or clear password_hash/mcp_token_hash on existing profiles
    const safePayload = existing
      ? { ...payload, password_hash: existing.password_hash, mcp_token_hash: existing.mcp_token_hash }
      : { ...payload, password_hash: null, mcp_token_hash: null };
    const profile = normalizeProfileInput(safePayload, existing, { nodeId });
    this._profiles.set(profile.slug, profile);
    this._saveProfiles();

    // If profile switched away from isolated-db, close cached isolated handle cleanly (data kept on disk)
    if (prevStorageMode === 'isolated-db' && profile.storageMode !== 'isolated-db') {
      const entry = this._isolatedStores.get(profile.slug);
      if (entry) {
        this._isolatedStores.delete(profile.slug);
        entry.store.close().catch(() => {});
      }
    }
    return { ok: true, created: !existing, profile: sanitizeProfileForPublic(profile) };
  }

  async deleteProfile(slug) {
    const clean = String(slug || '').trim().toLowerCase();
    if (!clean) throw makeProfileError('Thiếu slug profile.', 'MEMORY_PROFILE_INVALID_SLUG', 400);
    if (clean === 'default' || clean === EXTERNAL_INBOUND_PROFILE_SLUG) {
      throw makeProfileError(`Không thể xóa profile hệ thống "${clean}".`, 'MEMORY_PROFILE_PROTECTED', 400);
    }
    const existing = this._profiles.get(clean);
    if (!existing) {
      throw makeProfileError(`Không tìm thấy profile "${clean}".`, 'MEMORY_PROFILE_NOT_FOUND', 404);
    }
    this._profiles.delete(clean);
    this._saveProfiles();
    const entry = this._isolatedStores.get(clean);
    if (entry) {
      this._isolatedStores.delete(clean);
      await entry.store.close().catch(() => {});
    }
    return { ok: true, deletedSlug: clean, profile: sanitizeProfileForPublic(existing) };
  }

  getDbPathForProfile(profile) {
    if (profile?.storageMode === 'isolated-db' && profile.slug !== 'default') {
      return path.join(this.dataDir, `mcp-memory-${profile.slug}.sqlite`);
    }
    return this.sharedStore.dbPath;
  }

  getServiceForProfile(slug = '') {
    const clean = String(slug || '').trim().toLowerCase() || 'default';
    const rawProfile = this._profiles.get(clean);
    if (!rawProfile) {
      throw makeProfileError(`Không tìm thấy profile "${clean}".`, 'MEMORY_PROFILE_NOT_FOUND', 404);
    }
    const profile = sanitizeProfileForPublic(rawProfile);
    if (rawProfile.storageMode === 'isolated-db' && rawProfile.slug !== 'default') {
      let entry = this._isolatedStores.get(rawProfile.slug);
      if (!entry) {
        const dbPath = this.getDbPathForProfile(rawProfile);
        const store = new McpMemoryStore({ dbPath });
        const service = new CentralMemoryService({ store, getConfig: this.getConfig });
        entry = { store, service };
        this._isolatedStores.set(rawProfile.slug, entry);
      }
      return { profile, store: entry.store, service: entry.service };
    }
    return { profile, store: this.sharedStore, service: this.sharedService };
  }

  resolveProfileForRequest({ explicitSlug = '', keyProfile = '', lockKeyProfile = false, project = '' } = {}) {
    const cleanKey = String(keyProfile || '').trim().toLowerCase();
    const cleanExplicit = String(explicitSlug || '').trim().toLowerCase();
    const cleanProject = String(project || '').trim().toLowerCase();

    let resolvedSlug = 'default';
    if (lockKeyProfile && cleanKey) {
      resolvedSlug = cleanKey;
    } else if (cleanExplicit) {
      resolvedSlug = cleanExplicit;
    } else if (cleanKey) {
      resolvedSlug = cleanKey;
    } else if (cleanProject && this._profiles.has(cleanProject)) {
      resolvedSlug = cleanProject;
    }

    const profile = this._profiles.get(resolvedSlug);
    if (!profile) {
      throw makeProfileError(`Memory profile "${resolvedSlug}" không tồn tại.`, 'MEMORY_PROFILE_NOT_FOUND', 404);
    }
    return sanitizeProfileForPublic(profile);
  }

  async closeAll() {
    const closes = [];
    for (const [slug, entry] of this._isolatedStores.entries()) {
      this._isolatedStores.delete(slug);
      closes.push(entry.store.close().catch(() => {}));
    }
    closes.push(this.sharedStore.close().catch(() => {}));
    await Promise.all(closes);
  }
}
