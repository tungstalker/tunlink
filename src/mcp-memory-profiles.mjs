import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { checkTextForSecrets } from './secret-guard.mjs';
import { McpMemoryStore } from './mcp-memory-store.mjs';
import {
  CentralMemoryService,
  DEFAULT_MEMORY_INJECT_MAX_TOKENS,
  normalizeNamespace
} from './mcp-memory-service.mjs';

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
        : (['shared', 'project', 'pending'].includes(clean) ? `${clean}/` : clean);
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
    if (out.length >= 24) break;
  }
  return out;
}

export function buildDefaultProfile(nowIso = new Date().toISOString()) {
  return {
    slug: 'default',
    name: 'Mặc định (Swarm)',
    description: 'Profile mặc định dùng chung cho toàn Swarm (kế thừa shared/ & project/).',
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
  const storageMode = slug === 'default'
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
    if (!['shared', 'project', 'agent', 'pending'].includes(lowerNs)) {
      rawDefaultNs = `project/${normalizeProfileSlug(rawDefaultNs) || rawDefaultNs}`;
    }
  } else if (rawDefaultNs.includes('/') && !rawDefaultNs.includes('..')) {
    const parts = rawDefaultNs.replace(/\\/g, '/').split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const top = parts[0].toLowerCase();
      if (['shared', 'project', 'pending'].includes(top)) {
        const rest = parts.slice(1).map((seg) => normalizeProfileSlug(seg) || seg);
        rawDefaultNs = [top, ...rest].join('/');
      }
    }
  }
  const defaultNamespace = normalizeNamespace(rawDefaultNs || defaultNsFallback);

  const readNsFallback = slug === 'default'
    ? ['shared/', 'project/']
    : ['shared/infra', defaultNamespace];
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
    const sec = checkTextForSecrets(systemInstruction);
    if (!sec.ok) {
      throw makeProfileError(
        `Từ chối lưu systemInstruction chứa bí mật/token (${sec.secretName}).`,
        'MEMORY_SECRET_BLOCKED',
        400
      );
    }
    if (/\bsk-tl-[A-Za-z0-9_-]{12,}\b|\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i.test(systemInstruction)) {
      throw makeProfileError(
        'Từ chối lưu systemInstruction chứa API Key/Bearer Token.',
        'MEMORY_SECRET_BLOCKED',
        400
      );
    }
  }

  return {
    slug,
    name,
    description,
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
    map.set('default', def);
    try {
      if (fs.existsSync(this.profilesPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.profilesPath, 'utf8') || '{}');
        const list = Array.isArray(parsed?.profiles) ? parsed.profiles : [];
        for (const raw of list) {
          if (!raw || typeof raw !== 'object') continue;
          try {
            const norm = normalizeProfileInput(raw, raw.slug === 'default' ? def : null);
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
      profiles: this.listProfiles()
    };
    atomicWriteFileSync(this.profilesPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  listProfiles() {
    return Array.from(this._profiles.values()).sort((a, b) => {
      if (a.slug === 'default') return -1;
      if (b.slug === 'default') return 1;
      return a.slug.localeCompare(b.slug);
    });
  }

  getProfile(slug = '') {
    const clean = String(slug || '').trim().toLowerCase() || 'default';
    return this._profiles.get(clean) || null;
  }

  upsertProfile(payload = {}, { nodeId = '' } = {}) {
    const rawSlug = String(payload.slug || '').trim().toLowerCase();
    const existing = rawSlug ? (this._profiles.get(rawSlug) || null) : null;
    const prevStorageMode = existing?.storageMode;
    const profile = normalizeProfileInput(payload, existing, { nodeId });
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
    return { ok: true, created: !existing, profile };
  }

  async deleteProfile(slug) {
    const clean = String(slug || '').trim().toLowerCase();
    if (!clean) throw makeProfileError('Thiếu slug profile.', 'MEMORY_PROFILE_INVALID_SLUG', 400);
    if (clean === 'default') {
      throw makeProfileError('Không thể xóa profile mặc định "default".', 'MEMORY_PROFILE_PROTECTED', 400);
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
    return { ok: true, deletedSlug: clean, profile: existing };
  }

  getDbPathForProfile(profile) {
    if (profile?.storageMode === 'isolated-db' && profile.slug !== 'default') {
      return path.join(this.dataDir, `mcp-memory-${profile.slug}.sqlite`);
    }
    return this.sharedStore.dbPath;
  }

  getServiceForProfile(slug = '') {
    const clean = String(slug || '').trim().toLowerCase() || 'default';
    const profile = this._profiles.get(clean);
    if (!profile) {
      throw makeProfileError(`Không tìm thấy profile "${clean}".`, 'MEMORY_PROFILE_NOT_FOUND', 404);
    }
    if (profile.storageMode === 'isolated-db' && profile.slug !== 'default') {
      let entry = this._isolatedStores.get(profile.slug);
      if (!entry) {
        const dbPath = this.getDbPathForProfile(profile);
        const store = new McpMemoryStore({ dbPath });
        const service = new CentralMemoryService({ store, getConfig: this.getConfig });
        entry = { store, service };
        this._isolatedStores.set(profile.slug, entry);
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
    return profile;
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
