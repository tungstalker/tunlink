/**
 * Safe Antigravity (`agy_status`) metadata probe & 15s-TTL real-time activity tracker.
 * Zero npm deps; NEVER reads tokens, cookies, passwords, or chat contents.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactSecrets } from './swarm-shield.mjs';

const execFileAsync = promisify(execFile);

export const AGY_ACTIVITY_TTL_MS = 15000;
export const AGY_ACTIVE_RECENT_WINDOW_MS = 30000;

const VALID_PHASES = new Set(['request', 'working', 'reply', 'done']);
const SECRET_HINT_RE = /(sk-|bearer\s|eyJ|AIza|ghp_|github_pat_|password|token|cookie)/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

export function maskAccountEmail(raw = '') {
  const s = String(raw || '').trim();
  if (!s || SECRET_HINT_RE.test(s)) return null;
  const m = EMAIL_RE.exec(s);
  if (!m) return null;
  const [local, domain] = m[0].split('@');
  if (!local || !domain) return null;
  const masked = `${local[0]}***@${domain}`;
  const clean = redactSecrets(masked, { audit: false });
  return clean && !SECRET_HINT_RE.test(clean) ? clean : null;
}

async function runQuiet(runner, file, args) {
  try {
    const out = await runner(file, args, { timeout: 1200, windowsHide: true });
    return typeof out === 'string' ? out : (typeof out?.stdout === 'string' ? out.stdout : '');
  } catch {
    return '';
  }
}

export async function probeAgyStatus({
  platform = process.platform,
  homeDir = os.homedir(),
  execFileFn = null,
  fsStatSync = fs.statSync,
  fsExistsSync = fs.existsSync,
  env = process.env,
  quotaProbeFn = null,
  nowFn = Date.now
} = {}) {
  const runner = execFileFn || execFileAsync;
  const home = String(homeDir || os.homedir());
  const nowMs = typeof nowFn === 'function' ? nowFn() : Date.now();

  const knownBins = platform === 'win32'
    ? [path.join(home, '.gemini', 'antigravity', 'bin', 'agy.exe')]
    : [
        '/snap/bin/agy',
        '/usr/local/bin/agy',
        '/opt/homebrew/bin/agy',
        path.join(home, '.local', 'bin', 'agy'),
        path.join(home, '.gemini', 'antigravity', 'bin', 'agy')
      ];

  let installed = false;
  for (const p of knownBins) {
    try { if (fsExistsSync(p)) { installed = true; break; } } catch {}
  }
  if (!installed) {
    const cmd = platform === 'win32' ? 'where' : 'which';
    const out = await runQuiet(runner, cmd, ['agy']);
    if (out.trim()) installed = true;
  }

  let running = false;
  if (platform === 'win32') {
    const out = await runQuiet(runner, 'tasklist', ['/NH']);
    running = /antigravity|\bagy\.exe\b/i.test(out);
  } else {
    const out = await runQuiet(runner, 'pgrep', ['-f', 'antigravity']);
    running = Boolean(out.trim());
  }

  const statePaths = [
    path.join(home, '.gemini', 'antigravity', 'conversations'),
    path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db-wal'),
    path.join(home, '.gemini', 'antigravity', 'agyhub_summaries_proto.pb')
  ];
  let maxMtimeMs = 0;
  for (const sp of statePaths) {
    try {
      const st = fsStatSync(sp);
      if (st && Number.isFinite(st.mtimeMs) && st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
    } catch {}
  }
  const active_recent = maxMtimeMs > 0 && (nowMs - maxMtimeMs) <= AGY_ACTIVE_RECENT_WINDOW_MS;

  const account = maskAccountEmail(env?.AGY_ACCOUNT_EMAIL || env?.ANTIGRAVITY_ACCOUNT || '');

  let quota = { available: false, label: 'Không có API local' };
  if (typeof quotaProbeFn === 'function') {
    try {
      const q = await quotaProbeFn();
      if (q && typeof q === 'object') {
        const remNum = q.remaining !== undefined ? Number(q.remaining) : NaN;
        const limNum = q.limit !== undefined ? Number(q.limit) : NaN;
        quota = {
          available: Boolean(q.available),
          label: redactSecrets(String(q.label || (q.available ? 'OK' : 'Không có API local')), { audit: false }).slice(0, 80),
          ...(Number.isFinite(remNum) ? { remaining: remNum } : {}),
          ...(Number.isFinite(limNum) ? { limit: limNum } : {})
        };
      }
    } catch {}
  }

  return { installed, running, active_recent, account, quota };
}

export async function robustFetchWithBackoff(url, options = {}, { maxRetries = 3, baseDelayMs = 100, timeoutMs = 5000, fetchFn = globalThis.fetch } = {}) {
  const fn = fetchFn || globalThis.fetch;
  if (typeof fn !== 'function') {
    throw new Error('No fetch implementation available');
  }
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fn(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (!resp.ok && attempt < maxRetries && resp.status >= 500) {
        throw new Error(`HTTP Error Status: ${resp.status}`);
      }
      return resp;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt === maxRetries) break;
      const delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 50;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError || new Error('Fetch failed after max retries');
}

export class AgyActivityTracker {
  constructor({ ttlMs = AGY_ACTIVITY_TTL_MS, doneGraceMs = 2500 } = {}) {
    this.ttlMs = Math.max(1000, Number(ttlMs) || AGY_ACTIVITY_TTL_MS);
    this.doneGraceMs = Math.max(500, Number(doneGraceMs) || 2500);
    this._entries = new Map();
  }

  record({ node_id, peer_node_id = '', phase = 'working', task_label = '', ts = Date.now() } = {}) {
    const cleanNode = String(node_id || '').trim();
    if (!cleanNode) return null;
    const rawPhase = String(phase || 'working').trim().toLowerCase();
    const normPhase = VALID_PHASES.has(rawPhase) ? rawPhase : 'working';
    const tsMs = Number.isFinite(Number(ts)) ? Number(ts) : Date.now();
    const cleanLabel = redactSecrets(String(task_label || '').slice(0, 120), { audit: false });
    const entry = {
      node_id: cleanNode,
      peer_node_id: String(peer_node_id || '').trim(),
      phase: normPhase,
      task_label: cleanLabel,
      ts: tsMs,
      expires_at: tsMs + (normPhase === 'done' ? this.doneGraceMs : this.ttlMs),
      active: true
    };
    this._entries.set(cleanNode, entry);
    return { ...entry };
  }

  getActive(nowMs = Date.now()) {
    const out = [];
    for (const [key, entry] of this._entries.entries()) {
      if (!entry || nowMs > entry.expires_at) {
        this._entries.delete(key);
      } else {
        out.push({ ...entry });
      }
    }
    return out;
  }

  getForNode(nodeId, nowMs = Date.now()) {
    const key = String(nodeId || '').trim();
    if (!key) return null;
    const entry = this._entries.get(key);
    if (!entry) return null;
    if (nowMs > entry.expires_at) {
      this._entries.delete(key);
      return null;
    }
    return { ...entry };
  }

  clear() {
    this._entries.clear();
  }
}
