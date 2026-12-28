import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { encryptVaultSecret, decryptVaultSecret } from './vault-crypto.mjs';

const VALID_CATEGORIES = new Set(['ssh', 'token', 'api', 'device', 'other']);
const VAULT_REF_RE = /^vault:\/\/([a-z0-9_-]+)\/([a-z0-9._-]+)$/i;

function slugifyVaultPart(raw, fallback = 'item') {
  const s = String(raw || '')
    .trim()
    .replace(/đ/gi, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64);
  return s || fallback;
}

export function parseVaultRef(ref) {
  const m = VAULT_REF_RE.exec(String(ref || '').trim());
  if (!m) return null;
  return { category: m[1].toLowerCase(), id: m[2].toLowerCase() };
}

/**
 * Encrypted local TunLink Brain Vault (AES-256-GCM via src/vault-crypto.mjs).
 * Plaintext secrets are ONLY resolved inside backend runtime tool execution;
 * SQLite, Memory, Devices, Prompts, and Antigravity exports only hold opaque `vault://...` handles.
 */
export class BrainVault {
  constructor({ dataDir } = {}) {
    if (!dataDir) throw new Error('BrainVault requires dataDir');
    this.dataDir = path.resolve(String(dataDir));
    this.vaultPath = path.join(this.dataDir, 'brain-vault.json');
    this.keyPath = path.join(this.dataDir, '.brain-vault.key');
    this._ensureDir = () => fs.mkdirSync(this.dataDir, { recursive: true });
    this._cache = null;
  }

  _load() {
    if (this._cache) return this._cache;
    try {
      if (fs.existsSync(this.vaultPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8') || '{}');
        this._cache = {
          version: 1,
          entries: parsed && typeof parsed.entries === 'object' && parsed.entries ? { ...parsed.entries } : {}
        };
        return this._cache;
      }
    } catch {}
    this._cache = { version: 1, entries: {} };
    return this._cache;
  }

  _save(data) {
    this._ensureDir();
    this._cache = data;
    atomicWriteFileSync(this.vaultPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  storeSecret({ category = 'ssh', refId = '', secret = '', kind = 'password', label = '' } = {}) {
    const cleanSecret = String(secret ?? '');
    if (!cleanSecret) throw new Error('BrainVault.storeSecret requires non-empty secret');
    const cleanCat = VALID_CATEGORIES.has(String(category || '').toLowerCase())
      ? String(category).toLowerCase()
      : 'ssh';
    const cleanId = slugifyVaultPart(refId, `sec-${crypto.randomBytes(4).toString('hex')}`);
    const ref = `vault://${cleanCat}/${cleanId}`;
    const data = this._load();
    const now = new Date().toISOString();
    const prev = data.entries[ref] || {};
    data.entries[ref] = {
      ref,
      category: cleanCat,
      id: cleanId,
      kind: String(kind || prev.kind || 'password').slice(0, 32),
      label: String(label || prev.label || cleanId).slice(0, 120),
      ciphertext: encryptVaultSecret(cleanSecret, this.keyPath, this._ensureDir),
      createdAt: prev.createdAt || now,
      updatedAt: now
    };
    this._save(data);
    return ref;
  }

  resolveSecretRef(secretRef) {
    const cleanRef = String(secretRef || '').trim();
    if (!parseVaultRef(cleanRef)) return '';
    const data = this._load();
    const entry = data.entries[cleanRef];
    if (!entry?.ciphertext) return '';
    return decryptVaultSecret(entry.ciphertext, this.keyPath);
  }

  getSecretMeta(secretRef) {
    const cleanRef = String(secretRef || '').trim();
    if (!parseVaultRef(cleanRef)) return null;
    const data = this._load();
    const entry = data.entries[cleanRef];
    if (!entry) return null;
    return {
      ref: entry.ref,
      category: entry.category,
      id: entry.id,
      kind: entry.kind || 'password',
      label: entry.label || entry.id,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt
    };
  }

  hasSecretRef(secretRef) {
    return Boolean(this.getSecretMeta(secretRef));
  }

  deleteSecretRef(secretRef) {
    const cleanRef = String(secretRef || '').trim();
    const data = this._load();
    if (!data.entries[cleanRef]) return false;
    delete data.entries[cleanRef];
    this._save(data);
    return true;
  }

  listMeta() {
    const data = this._load();
    return Object.values(data.entries).map((e) => ({
      ref: e.ref,
      category: e.category,
      id: e.id,
      kind: e.kind || 'password',
      label: e.label || e.id,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt
    }));
  }
}
