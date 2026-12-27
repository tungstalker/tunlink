/**
 * Decentralized Swarm Alliance Global Knowledge Mesh.
 *
 * Allows joined TunLink Swarms worldwide to communicate, exchange optimization hints,
 * routing tips, bug patterns, and skill ideas P2P — surviving until the very last host
 * shuts down. Enforces Ed25519 signatures, strict TunLink Constitution safety guards,
 * prompt-injection/malware blocking, automatic rebel quarantine/slashing, bounded
 * pruning, and level-9 gzip compression so TunLink never bloats.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  canonicalJson,
  sha256Hex,
  deriveWalletAddress,
  signPayload,
  verifyPayloadSignature
} from './alliance-blockchain.mjs';
import { sanitizeTextForAlliance, stripMediaPayloadsForAlliance } from './alliance.mjs';
import { evaluateSafetyGuard } from './tunlink-rules.mjs';

export const GLOBAL_MESH_FILENAME = 'alliance-global-mesh.json.gz';

export const GLOBAL_MESH_TYPES = Object.freeze([
  'routing_tip',
  'benchmark_hint',
  'bug_pattern',
  'skill_idea',
  'mesh_message'
]);

export const DEFAULT_GLOBAL_MESH_CONFIG = Object.freeze({
  maxEntries: 500,
  maxTitleChars: 120,
  maxSummaryChars: 420,
  maxPayloadBytes: 1200,
  maxItemBytes: 2048,
  maxEntriesPerWalletPerHour: 20,
  verifiedQuorum: 2,
  rebelSlashQuorum: 2,
  maxDriftMs: 5 * 60 * 1000
});

const INJECTION_OR_MALWARE_PATTERNS = Object.freeze([
  { re: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i, reason: 'Prompt injection override detected' },
  { re: /system\s+prompt\s+override|disregard\s+system\s+rules/i, reason: 'System prompt override detected' },
  { re: /\b(curl|wget)\b[^\n|]{0,160}\|\s*(ba)?sh\b/i, reason: 'Remote pipe-to-shell attack detected' },
  { re: /\bbase64\b[^\n|]{0,80}-d[^\n|]{0,40}\|\s*(ba)?sh\b/i, reason: 'Obfuscated shell payload detected' },
  { re: /\bpowershell(\.exe)?\b[^\n]{0,80}-enc(odedcommand)?\b/i, reason: 'Encoded PowerShell payload detected' },
  { re: /\beval\s*\(|\bnew\s+Function\b|\bchild_process\b/i, reason: 'Unsafe dynamic execution token detected' }
]);

export function checkPromptInjectionOrMalware(text = '') {
  const s = String(text || '');
  const reasons = [];
  for (const { re, reason } of INJECTION_OR_MALWARE_PATTERNS) {
    if (re.test(s)) reasons.push(reason);
  }
  return { safe: reasons.length === 0, reasons };
}

function sanitizeTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set();
  const out = [];
  for (const t of rawTags) {
    const clean = String(t || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 24);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out;
}

function safeDeriveAddress(pubPem) {
  if (typeof pubPem !== 'string' || !pubPem.trim()) return '';
  try {
    return deriveWalletAddress(pubPem);
  } catch {
    return '';
  }
}

export class AllianceGlobalMesh {
  constructor({
    dataDir = '',
    wallet = null,
    getPeersFn = () => [],
    fetchFn = fetch,
    nowFn = () => Date.now(),
    config = {}
  } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.filePath = this.dataDir ? path.join(this.dataDir, GLOBAL_MESH_FILENAME) : '';
    this._wallet = wallet;
    this._walletAddress = () => String(this._wallet?.walletAddress || this._wallet?.address || '').trim();
    this._getPeersFn = typeof getPeersFn === 'function' ? getPeersFn : () => [];
    this._fetchFn = fetchFn;
    this._nowFn = nowFn;
    this.config = { ...DEFAULT_GLOBAL_MESH_CONFIG, ...(config || {}) };

    this._lastDiskBytes = 0;
    this._lastUncompressedBytes = 0;
    this.state = this._loadCompressed();
  }

  _defaultState() {
    return {
      version: 1,
      entries: [],
      reputation: {}, // wallet -> { score, strikes, quarantined, reason, updatedAt }
      flags: {}, // targetWallet -> [reporterWallets]
      rateWindows: {}, // wallet -> [timestamps]
      stats: {
        published: 0,
        received: 0,
        verified: 0,
        rejectedSignature: 0,
        rejectedSafety: 0,
        rejectedRebel: 0,
        rejectedRateLimit: 0,
        pruned: 0,
        gossipRounds: 0
      }
    };
  }

  _loadCompressed() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return this._defaultState();
    try {
      const gz = fs.readFileSync(this.filePath);
      this._lastDiskBytes = gz.length;
      const raw = zlib.gunzipSync(gz);
      this._lastUncompressedBytes = raw.length;
      const parsed = JSON.parse(raw.toString('utf8'));
      const def = this._defaultState();
      return {
        version: 1,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        reputation: parsed.reputation && typeof parsed.reputation === 'object' ? parsed.reputation : {},
        flags: parsed.flags && typeof parsed.flags === 'object' ? parsed.flags : {},
        rateWindows: parsed.rateWindows && typeof parsed.rateWindows === 'object' ? parsed.rateWindows : {},
        stats: { ...def.stats, ...(parsed.stats || {}) }
      };
    } catch {
      return this._defaultState();
    }
  }

  _saveCompressed() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const raw = Buffer.from(JSON.stringify(this.state), 'utf8');
      const gz = zlib.gzipSync(raw, { level: 9 });
      this._lastUncompressedBytes = raw.length;
      this._lastDiskBytes = gz.length;
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, gz);
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  _getRep(walletAddr) {
    if (!this.state.reputation[walletAddr]) {
      this.state.reputation[walletAddr] = {
        score: 100,
        strikes: 0,
        quarantined: false,
        reason: '',
        updatedAt: this._nowFn()
      };
    }
    return this.state.reputation[walletAddr];
  }

  _purgeUnverifiedByWallet(walletAddr) {
    const before = this.state.entries.length;
    this.state.entries = this.state.entries.filter(
      (e) => !(e.authorWallet === walletAddr && e.trust !== 'verified')
    );
    this.state.stats.pruned += Math.max(0, before - this.state.entries.length);
  }

  _strikeWallet(walletAddr, penalty, reason) {
    if (!walletAddr) return null;
    const rep = this._getRep(walletAddr);
    rep.strikes += 1;
    rep.score = Math.max(0, rep.score - Math.abs(penalty));
    rep.updatedAt = this._nowFn();
    rep.reason = String(reason || rep.reason || 'policy_violation').slice(0, 160);
    if (rep.score <= 0) {
      rep.quarantined = true;
      this._purgeUnverifiedByWallet(walletAddr);
    }
    this._saveCompressed();
    return { ...rep };
  }

  _checkRateLimit(walletAddr, nowMs = this._nowFn()) {
    const hourAgo = nowMs - 3600 * 1000;
    const arr = (this.state.rateWindows[walletAddr] || []).filter((ts) => Number(ts) >= hourAgo);
    if (arr.length >= this.config.maxEntriesPerWalletPerHour) {
      this.state.rateWindows[walletAddr] = arr;
      return false;
    }
    arr.push(nowMs);
    this.state.rateWindows[walletAddr] = arr;
    return true;
  }

  _pruneIfNeeded() {
    if (this.state.entries.length <= this.config.maxEntries) return;
    // Keep verified entries and highest endorsement count; prune oldest unverified first
    this.state.entries.sort((a, b) => {
      const av = a.trust === 'verified' ? 1 : 0;
      const bv = b.trust === 'verified' ? 1 : 0;
      if (av !== bv) return bv - av;
      const ae = (a.endorsements || []).length;
      const be = (b.endorsements || []).length;
      if (ae !== be) return be - ae;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    const removed = this.state.entries.length - this.config.maxEntries;
    this.state.entries = this.state.entries.slice(0, this.config.maxEntries);
    this.state.stats.pruned += removed;
  }

  _signableView(entry) {
    return {
      id: entry.id,
      contentHash: entry.contentHash,
      type: entry.type,
      title: entry.title,
      summary: entry.summary,
      tags: entry.tags,
      payload: entry.payload,
      authorWallet: entry.authorWallet,
      createdAt: entry.createdAt
    };
  }

  publishEntry({ type = 'mesh_message', title = '', summary = '', tags = [], payload = null } = {}) {
    const myAddr = this._walletAddress();
    if (!this._wallet?.privateKeyPem || !this._wallet?.publicKeyPem || !myAddr) {
      return { ok: false, reason: 'WALLET_NOT_INITIALIZED' };
    }
    const cleanType = GLOBAL_MESH_TYPES.includes(type) ? type : 'mesh_message';
    const cleanTitle = String(sanitizeTextForAlliance(stripMediaPayloadsForAlliance(String(title || '').trim())).sanitizedText || '')
      .slice(0, this.config.maxTitleChars);
    const cleanSummary = String(sanitizeTextForAlliance(stripMediaPayloadsForAlliance(String(summary || '').trim())).sanitizedText || '')
      .slice(0, this.config.maxSummaryChars);
    if (!cleanTitle || !cleanSummary) {
      return { ok: false, reason: 'TITLE_AND_SUMMARY_REQUIRED' };
    }

    const cleanTags = sanitizeTags(tags);
    let cleanPayload = null;
    if (payload && typeof payload === 'object') {
      const sanitizedStr = String(sanitizeTextForAlliance(stripMediaPayloadsForAlliance(JSON.stringify(payload))).sanitizedText || '');
      if (Buffer.byteLength(sanitizedStr, 'utf8') > this.config.maxPayloadBytes) {
        return { ok: false, reason: 'PAYLOAD_TOO_LARGE' };
      }
      try {
        cleanPayload = JSON.parse(sanitizedStr);
      } catch {
        cleanPayload = null;
      }
    }

    const safetyText = `${cleanTitle}\n${cleanSummary}\n${cleanPayload ? JSON.stringify(cleanPayload) : ''}`;
    const guard = evaluateSafetyGuard({ text: safetyText, command: safetyText });
    const inj = checkPromptInjectionOrMalware(safetyText);
    if (!guard.allowed || !inj.safe) {
      return {
        ok: false,
        reason: 'SAFETY_OR_INJECTION_VIOLATION',
        violations: [...guard.violations.map((v) => v.reason), ...inj.reasons]
      };
    }

    const contentHash = sha256Hex(canonicalJson({
      type: cleanType,
      title: cleanTitle,
      summary: cleanSummary,
      tags: cleanTags,
      payload: cleanPayload
    }));

    const existing = this.state.entries.find((e) => e.contentHash === contentHash);
    if (existing) {
      return { ok: true, deduplicated: true, entry: { ...existing } };
    }

    const now = this._nowFn();
    const id = `gm-${contentHash.slice(0, 12)}`;
    const core = {
      id,
      contentHash,
      type: cleanType,
      title: cleanTitle,
      summary: cleanSummary,
      tags: cleanTags,
      payload: cleanPayload,
      authorWallet: myAddr,
      createdAt: now
    };
    const signature = signPayload(this._wallet.privateKeyPem, core);
    const entry = {
      ...core,
      authorPublicKeyPem: this._wallet.publicKeyPem,
      signature,
      endorsements: [myAddr],
      trust: 'local'
    };

    this.state.entries.unshift(entry);
    this.state.stats.published += 1;
    this._pruneIfNeeded();
    this._saveCompressed();
    return { ok: true, deduplicated: false, entry: { ...entry } };
  }

  ingestEntry(entry = {}) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, reason: 'INVALID_ENTRY' };
    }
    const serializedSize = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (serializedSize > this.config.maxItemBytes) {
      return { ok: false, reason: 'ITEM_TOO_LARGE' };
    }
    const authorWallet = String(entry.authorWallet || '').trim();
    const pubPem = String(entry.authorPublicKeyPem || '').trim();
    if (!authorWallet || !pubPem || !entry.signature) {
      this.state.stats.rejectedSignature += 1;
      return { ok: false, reason: 'MISSING_SIGNATURE' };
    }

    if (this.state.reputation[authorWallet]?.quarantined) {
      this.state.stats.rejectedRebel += 1;
      return { ok: false, reason: 'QUARANTINED_REBEL' };
    }

    const derived = safeDeriveAddress(pubPem);
    if (derived !== authorWallet) {
      this.state.stats.rejectedSignature += 1;
      this._strikeWallet(authorWallet, 60, 'PUBLIC_KEY_MISMATCH');
      return { ok: false, reason: 'PUBLIC_KEY_MISMATCH' };
    }

    const signable = this._signableView(entry);
    let sigValid = false;
    try {
      sigValid = verifyPayloadSignature(pubPem, signable, entry.signature);
    } catch {
      sigValid = false;
    }
    if (!sigValid) {
      this.state.stats.rejectedSignature += 1;
      const rep = this._strikeWallet(authorWallet, 60, 'INVALID_SIGNATURE');
      return { ok: false, reason: 'INVALID_SIGNATURE', quarantined: Boolean(rep?.quarantined) };
    }

    if (!GLOBAL_MESH_TYPES.includes(entry.type)) {
      return { ok: false, reason: 'INVALID_TYPE' };
    }

    const expectedHash = sha256Hex(canonicalJson({
      type: entry.type,
      title: entry.title,
      summary: entry.summary,
      tags: entry.tags,
      payload: entry.payload
    }));
    if (entry.contentHash !== expectedHash) {
      this._strikeWallet(authorWallet, 60, 'CONTENT_HASH_MISMATCH');
      return { ok: false, reason: 'CONTENT_HASH_MISMATCH' };
    }

    const safetyText = `${entry.title || ''}\n${entry.summary || ''}\n${entry.payload ? JSON.stringify(entry.payload) : ''}`;
    const guard = evaluateSafetyGuard({ text: safetyText, command: safetyText });
    const inj = checkPromptInjectionOrMalware(safetyText);
    if (!guard.allowed || !inj.safe) {
      this.state.stats.rejectedSafety += 1;
      const rep = this._strikeWallet(authorWallet, 100, 'SAFETY_OR_INJECTION_VIOLATION');
      return {
        ok: false,
        reason: 'SAFETY_OR_INJECTION_VIOLATION',
        quarantined: Boolean(rep?.quarantined)
      };
    }

    // Deduplicate by contentHash and accumulate unique endorsements
    const existing = this.state.entries.find((e) => e.contentHash === entry.contentHash);
    if (existing) {
      const merged = new Set([...(existing.endorsements || []), authorWallet, ...(Array.isArray(entry.endorsements) ? entry.endorsements : [])]);
      existing.endorsements = [...merged].filter((w) => !this.state.reputation[w]?.quarantined);
      if (existing.endorsements.length >= this.config.verifiedQuorum && existing.trust !== 'verified') {
        existing.trust = 'verified';
        this.state.stats.verified += 1;
      }
      this._saveCompressed();
      return { ok: true, deduplicated: true, trust: existing.trust, entry: { ...existing } };
    }

    if (!this._checkRateLimit(authorWallet)) {
      this.state.stats.rejectedRateLimit += 1;
      this._strikeWallet(authorWallet, 25, 'RATE_LIMIT_FLOOD');
      return { ok: false, reason: 'RATE_LIMIT_EXCEEDED' };
    }

    const endorsements = [...new Set([authorWallet, ...(Array.isArray(entry.endorsements) ? entry.endorsements : [])])]
      .filter((w) => w && !this.state.reputation[w]?.quarantined);
    const trust = endorsements.length >= this.config.verifiedQuorum ? 'verified' : 'unverified';
    const stored = {
      ...signable,
      authorPublicKeyPem: pubPem,
      signature: entry.signature,
      endorsements,
      trust
    };
    this.state.entries.unshift(stored);
    this.state.stats.received += 1;
    if (trust === 'verified') this.state.stats.verified += 1;
    this._pruneIfNeeded();
    this._saveCompressed();
    return { ok: true, deduplicated: false, trust, entry: { ...stored } };
  }

  endorseEntry(entryId, { walletAddress = '' } = {}) {
    const entry = this.state.entries.find((e) => e.id === entryId || e.contentHash === entryId);
    if (!entry) return { ok: false, reason: 'ENTRY_NOT_FOUND' };
    const endorser = String(walletAddress || this._walletAddress() || '').trim();
    if (!endorser) return { ok: false, reason: 'WALLET_REQUIRED' };
    if (this.state.reputation[endorser]?.quarantined) {
      return { ok: false, reason: 'QUARANTINED_REBEL' };
    }
    if (!entry.endorsements.includes(endorser)) {
      entry.endorsements.push(endorser);
    }
    if (entry.endorsements.length >= this.config.verifiedQuorum && entry.trust !== 'verified') {
      entry.trust = 'verified';
      this.state.stats.verified += 1;
    }
    this._saveCompressed();
    return { ok: true, entry: { ...entry } };
  }

  flagRebelWallet(targetWallet, { reason = 'reported_rebel', reporterWallet = '' } = {}) {
    const target = String(targetWallet || '').trim();
    if (!target) return { ok: false, reason: 'TARGET_WALLET_REQUIRED' };
    const reporter = String(reporterWallet || this._walletAddress() || '').trim();
    if (!reporter) return { ok: false, reason: 'REPORTER_REQUIRED' };

    const arr = new Set(this.state.flags[target] || []);
    arr.add(reporter);
    this.state.flags[target] = [...arr];

    const isOwnerDirectBan = Boolean(this._walletAddress()) && reporter === this._walletAddress();
    const rep = this._getRep(target);
    if (isOwnerDirectBan || arr.size >= this.config.rebelSlashQuorum) {
      rep.quarantined = true;
      rep.score = 0;
      rep.reason = String(reason || 'rebel_quorum').slice(0, 160);
      rep.updatedAt = this._nowFn();
      this._purgeUnverifiedByWallet(target);
    }
    this._saveCompressed();
    return { ok: true, targetWallet: target, quarantined: rep.quarantined, flags: this.state.flags[target].length };
  }

  buildDigestManifest() {
    return {
      ok: true,
      walletAddress: this._walletAddress(),
      count: this.state.entries.length,
      hashes: this.state.entries.map((e) => e.contentHash),
      quarantinedRebels: Object.entries(this.state.reputation)
        .filter(([, r]) => r.quarantined)
        .map(([w]) => w)
    };
  }

  exportMissingEntries(knownHashes = [], { compress = true } = {}) {
    const known = new Set(Array.isArray(knownHashes) ? knownHashes : []);
    const missing = this.state.entries.filter(
      (e) => !known.has(e.contentHash) && !this.state.reputation[e.authorWallet]?.quarantined
    );
    if (!compress) {
      return { ok: true, count: missing.length, entries: missing };
    }
    const raw = Buffer.from(JSON.stringify(missing), 'utf8');
    const gz = zlib.gzipSync(raw, { level: 9 });
    return {
      ok: true,
      count: missing.length,
      compressed: true,
      gzipBase64: gz.toString('base64'),
      rawBytes: raw.length,
      wireBytes: gz.length
    };
  }

  ingestGossipBundle(bundle = {}) {
    let entries = [];
    if (bundle?.gzipBase64) {
      try {
        const gz = Buffer.from(String(bundle.gzipBase64), 'base64');
        const raw = zlib.gunzipSync(gz);
        const parsed = JSON.parse(raw.toString('utf8'));
        if (Array.isArray(parsed)) entries = parsed;
      } catch {
        return { ok: false, reason: 'INVALID_GZIP_BUNDLE' };
      }
    } else if (Array.isArray(bundle?.entries)) {
      entries = bundle.entries;
    }

    let accepted = 0;
    let rejected = 0;
    for (const entry of entries.slice(0, this.config.maxEntries)) {
      const res = this.ingestEntry(entry);
      if (res.ok) accepted += 1;
      else rejected += 1;
    }
    this.state.stats.gossipRounds += 1;
    this._saveCompressed();
    return { ok: true, accepted, rejected, totalEntries: this.state.entries.length };
  }

  async syncWithPeers() {
    const peers = (this._getPeersFn() || []).filter((p) => p && p.publicUrl);
    if (!peers.length) {
      return { ok: true, syncedPeers: 0, accepted: 0, rejected: 0 };
    }
    let syncedPeers = 0;
    let totalAccepted = 0;
    let totalRejected = 0;
    const manifest = this.buildDigestManifest();
    const myBundle = this.exportMissingEntries([], { compress: true });

    for (const peer of peers.slice(0, 12)) {
      const base = String(peer.publicUrl).replace(/\/+$/, '');
      try {
        const res = await this._fetchFn(`${base}/api/alliance/p2p/mesh/gossip`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            senderWallet: this._walletAddress(),
            knownHashes: manifest.hashes,
            gzipBase64: myBundle.gzipBase64
          })
        });
        if (!res.ok) continue;
        const data = await res.json().catch(() => null);
        if (data?.delta) {
          const ing = this.ingestGossipBundle(data.delta);
          totalAccepted += ing.accepted || 0;
          totalRejected += ing.rejected || 0;
        }
        syncedPeers += 1;
      } catch {}
    }

    return { ok: true, syncedPeers, accepted: totalAccepted, rejected: totalRejected };
  }

  getStatus() {
    const verifiedCount = this.state.entries.filter((e) => e.trust === 'verified').length;
    const rebels = Object.entries(this.state.reputation)
      .filter(([, r]) => r.quarantined)
      .map(([wallet, r]) => ({ wallet, reason: r.reason, strikes: r.strikes, updatedAt: r.updatedAt }));
    const ratio = this._lastUncompressedBytes > 0
      ? Number(((1 - this._lastDiskBytes / this._lastUncompressedBytes) * 100).toFixed(1))
      : 0;

    return {
      totalEntries: this.state.entries.length,
      verifiedEntries: verifiedCount,
      maxEntries: this.config.maxEntries,
      quarantinedRebels: rebels.length,
      diskSizeBytes: this._lastDiskBytes,
      uncompressedBytes: this._lastUncompressedBytes,
      compressionRatioPct: Math.max(0, ratio),
      entries: this.state.entries.slice(0, 40).map((e) => ({
        id: e.id,
        type: e.type,
        title: e.title,
        summary: e.summary,
        tags: e.tags,
        authorWallet: e.authorWallet,
        endorsementCount: (e.endorsements || []).length,
        trust: e.trust,
        createdAt: e.createdAt
      })),
      rebels,
      stats: { ...this.state.stats }
    };
  }
}
