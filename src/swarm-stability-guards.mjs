import fs from 'node:fs';
import path from 'node:path';

const HTML_SAFE_TAGS = new Set([
  'div', 'span', 'br', 'hr', 'html', 'head', 'body',
  'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'
]);

const BARE_IDENT_RE = /^[a-zA-Z0-9._-]{1,32}$/;
const HEADING_ONLY_RE = /^#{1,6}\s+[^\r\n]+$/;
const PLACEHOLDER_TAG_RE = /<([a-zA-Z][a-zA-Z0-9_.-]{1,48})>/g;
const MUSTACHE_PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)\s*\}\}/g;
const NPM_RUN_RE = /^(?:npm|pnpm|yarn)\s+run(?:\s+(?:--silent|-s))?\s+([a-zA-Z0-9:._/@-]+)(?:\s|$)/i;
const CD_SEGMENT_RE = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/i;
const WEAK_MODEL_RE = /(?:^|[^0-9])(0\.5|1|1\.5|2|3|4)b(?:[^0-9a-z]|$)/i;
const STRONG_MODEL_RE = /(?:^|[^0-9])(7|8|9|12|14|20|22|24|27|30|32|35|70|72)b(?:[^0-9a-z]|$)/i;

export function stripMarkdownForLength(text = '') {
  return String(text || '')
    .replace(/(?:^|\n)\s*#{1,6}\s*/g, ' ')
    .replace(/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+/g, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractCleanSubtaskTitle(text = '', fallback = 'Subtask') {
  const cleaned = String(text || '')
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^__|__$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  const firstClause = cleaned.split(/[.:;–—]|\s+-\s+/)[0]?.trim() || cleaned;
  const title = firstClause.replace(/\*\*|__|`/g, '').trim();
  return (title || fallback).slice(0, 80);
}

export function isDegenerateSubtaskText(text = '', { minRealChars = 40 } = {}) {
  const raw = String(text || '').trim();
  if (!raw) return true;
  if (!raw.includes('\n') && HEADING_ONLY_RE.test(raw)) return true;
  const stripped = stripMarkdownForLength(raw);
  if (!stripped) return true;
  if (BARE_IDENT_RE.test(stripped)) return true;
  return stripped.length < Math.max(1, Number(minRealChars) || 40);
}

export function normalizeFanOutSubtasks(
  rawPlan = [],
  originalInstruction = '',
  { minRealChars = 40, callerExplicit = false } = {}
) {
  const list = Array.isArray(rawPlan) ? rawPlan : [];
  const valid = [];

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const prompt = String(item.prompt || item.instruction || item.title || '').trim();
    if (!prompt) continue;
    const stripped = stripMarkdownForLength(prompt);
    if (!stripped) continue;
    if (BARE_IDENT_RE.test(stripped)) continue;
    if (!prompt.includes('\n') && HEADING_ONLY_RE.test(prompt)) continue;
    if ((!callerExplicit || !item.allowShort) && stripped.length < minRealChars) continue;

    const rawTitle = String(item.title || '').trim();
    const titleLooksBad = !rawTitle
      || BARE_IDENT_RE.test(rawTitle)
      || HEADING_ONLY_RE.test(rawTitle);
    const title = titleLooksBad
      ? extractCleanSubtaskTitle(prompt, `Subtask ${valid.length + 1}`)
      : extractCleanSubtaskTitle(rawTitle, `Subtask ${valid.length + 1}`);

    valid.push({
      ...item,
      id: String(item.id || `s${valid.length + 1}`),
      title,
      prompt
    });
  }

  const origTrimmed = String(originalInstruction || '').trim();
  if (valid.length < 2 && origTrimmed) {
    return {
      plan: [{
        id: 's1',
        title: extractCleanSubtaskTitle(origTrimmed, 'Primary task'),
        weight: null,
        prompt: origTrimmed
      }],
      collapsedToSingle: true,
      reason: 'single-unified'
    };
  }

  return {
    plan: valid,
    collapsedToSingle: false,
    reason: valid.length >= 2 ? 'fan-out' : 'empty'
  };
}

function makeAbortError(message = 'Aborted while waiting in node queue') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

export class NodeConcurrencyQueue {
  constructor() {
    this._buckets = new Map();
  }

  _getBucket(nodeId, limit = 1) {
    const key = String(nodeId || '__default__').trim() || '__default__';
    const effLimit = Math.max(1, Math.floor(Number(limit) || 1));
    let bucket = this._buckets.get(key);
    if (!bucket) {
      bucket = { active: 0, limit: effLimit, queue: [] };
      this._buckets.set(key, bucket);
    } else {
      bucket.limit = effLimit;
    }
    return { key, bucket };
  }

  getActiveCount(nodeId) {
    const key = String(nodeId || '__default__').trim() || '__default__';
    return this._buckets.get(key)?.active || 0;
  }

  getPendingCount(nodeId) {
    const key = String(nodeId || '__default__').trim() || '__default__';
    return this._buckets.get(key)?.queue.length || 0;
  }

  async run(nodeId, limit = 1, fn, { signal = null } = {}) {
    if (signal?.aborted) throw makeAbortError();
    const { key, bucket } = this._getBucket(nodeId, limit);
    const enqueueAt = Date.now();

    if (bucket.active >= bucket.limit) {
      await new Promise((resolve, reject) => {
        const entry = {
          resolve: () => {
            cleanup();
            resolve();
          },
          reject: (err) => {
            cleanup();
            reject(err);
          }
        };
        const onAbort = () => {
          const idx = bucket.queue.indexOf(entry);
          if (idx >= 0) bucket.queue.splice(idx, 1);
          entry.reject(makeAbortError());
        };
        const cleanup = () => {
          if (signal) signal.removeEventListener('abort', onAbort);
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        bucket.queue.push(entry);
      });
    }

    if (signal?.aborted) {
      this._drain(key);
      throw makeAbortError();
    }

    bucket.active += 1;
    const waitedMs = Math.max(0, Date.now() - enqueueAt);
    try {
      return await fn({ waitedMs });
    } finally {
      bucket.active = Math.max(0, bucket.active - 1);
      this._drain(key);
    }
  }

  _drain(key) {
    const bucket = this._buckets.get(key);
    if (!bucket) return;
    while (bucket.active < bucket.limit && bucket.queue.length > 0) {
      const next = bucket.queue.shift();
      next.resolve();
      break;
    }
    if (bucket.active === 0 && bucket.queue.length === 0) {
      this._buckets.delete(key);
    }
  }
}

export function validateAiShellCommand(command = '', cwd = '') {
  const cmd = String(command || '').trim();
  if (!cmd) return { ok: true };

  const placeholders = [];
  const seen = new Set();
  PLACEHOLDER_TAG_RE.lastIndex = 0;
  let m;
  while ((m = PLACEHOLDER_TAG_RE.exec(cmd)) !== null) {
    const inner = String(m[1] || '');
    const lower = inner.toLowerCase();
    if (HTML_SAFE_TAGS.has(lower)) continue;
    const prev = m.index > 0 ? cmd[m.index - 1] : '';
    const next = cmd[m.index + m[0].length] || '';
    // Ignore bash process substitution / heredoc markers that don't form a standalone placeholder
    if (prev === '<' || next === '<') continue;
    const token = m[0];
    if (!seen.has(token)) {
      seen.add(token);
      placeholders.push(token);
    }
  }

  if (!/--format\b/i.test(cmd)) {
    MUSTACHE_PLACEHOLDER_RE.lastIndex = 0;
    while ((m = MUSTACHE_PLACEHOLDER_RE.exec(cmd)) !== null) {
      const token = m[0].trim();
      if (!seen.has(token)) {
        seen.add(token);
        placeholders.push(token);
      }
    }
  }

  if (placeholders.length > 0) {
    return {
      ok: false,
      code: 'SHELL_PLACEHOLDER_DETECTED',
      placeholders,
      reason: `🛡️ Đã chặn lệnh vì chứa placeholder chưa thay thế (${placeholders.join(', ')}). Hãy thay bằng giá trị thật rồi thử lại.`
    };
  }

  const segments = cmd.split(/(?:&&|\|\||;)/).map((s) => s.trim()).filter(Boolean);
  let effectiveDir = cwd ? path.resolve(String(cwd)) : '';

  for (const seg of segments) {
    const cdMatch = seg.match(CD_SEGMENT_RE);
    if (cdMatch) {
      const target = cdMatch[1] || cdMatch[2] || cdMatch[3] || '';
      if (target) {
        effectiveDir = path.isAbsolute(target)
          ? target
          : path.resolve(effectiveDir || process.cwd(), target);
      }
      continue;
    }

    const npmMatch = seg.match(NPM_RUN_RE);
    if (!npmMatch) continue;
    const scriptName = String(npmMatch[1] || '').trim();
    if (!scriptName || scriptName.startsWith('-')) continue;
    const pkgPath = path.join(effectiveDir || process.cwd(), 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch {
      continue;
    }
    const scripts = (pkg && typeof pkg.scripts === 'object' && pkg.scripts) ? pkg.scripts : {};
    if (!Object.prototype.hasOwnProperty.call(scripts, scriptName)) {
      const availableScripts = Object.keys(scripts);
      return {
        ok: false,
        code: 'NPM_SCRIPT_NOT_FOUND',
        missingScript: scriptName,
        availableScripts,
        reason: availableScripts.length > 0
          ? `🛡️ Script "${scriptName}" không tồn tại trong package.json. Các scripts có sẵn: ${availableScripts.join(', ')}.`
          : `🛡️ Script "${scriptName}" không tồn tại (package.json không có scripts nào).`
      };
    }
  }

  return { ok: true };
}

function isNodeWeakModel(node = {}, vramGb = 0, minHeavyVramGb = 8) {
  if (vramGb >= minHeavyVramGb) return false;
  const models = [
    ...(Array.isArray(node.models) ? node.models : []),
    node.activeModel || ''
  ].map((m) => String(typeof m === 'string' ? m : m?.name || m?.model || '').toLowerCase()).filter(Boolean);
  if (models.length === 0) return vramGb < minHeavyVramGb;
  const hasStrong = models.some((m) => STRONG_MODEL_RE.test(m));
  if (hasStrong) return false;
  return models.every((m) => WEAK_MODEL_RE.test(m));
}

export function rankLocalFailoverNodes(
  roster = [],
  { excludeNodeIds = [], activeWorkByNode = null, taskWeight = 'heavy', minHeavyVramGb = 8, isBreakerOpen = null } = {}
) {
  const excluded = new Set((Array.isArray(excludeNodeIds) ? excludeNodeIds : []).map((x) => String(x || '')));
  const idleStrong = [];
  const busyStrong = [];
  const weakOnly = [];
  const idleWeak = [];

  for (const n of (Array.isArray(roster) ? roster : [])) {
    if (!n || n.online === false || !n.nodeId || excluded.has(n.nodeId)) continue;
    const hasLocal = (Boolean(n.ollamaAvailable) && Array.isArray(n.models) && n.models.length > 0)
      || Boolean(n.strataAvailable)
      || Boolean(n.basaltAvailable)
      || Boolean(n.magnitudeAvailable);
    if (!hasLocal) continue;
    if (typeof isBreakerOpen === 'function' && isBreakerOpen(n.nodeId)) continue;

    const vramGb = Number(n.vramGb ?? n.gpu?.vramGb ?? 0) || 0;
    const inFlight = activeWorkByNode instanceof Map
      ? (activeWorkByNode.get(n.nodeId)?.size ?? (Number(activeWorkByNode.get(n.nodeId)) || 0))
      : 0;
    const busy = Boolean(n.busy || inFlight > 0);
    const weak = isNodeWeakModel(n, vramGb, minHeavyVramGb);
    const entry = { ...n, vramGb, inFlight, busy, isWeak: weak };

    if (weak) {
      weakOnly.push(entry);
      if (!busy) idleWeak.push(entry);
    } else if (busy) {
      busyStrong.push(entry);
    } else {
      idleStrong.push(entry);
    }
  }

  const byPower = (a, b) => (b.vramGb - a.vramGb) || (a.inFlight - b.inFlight) || ((Number(b.ramGb || 0)) - (Number(a.ramGb || 0)));
  idleStrong.sort(byPower);
  busyStrong.sort(byPower);
  idleWeak.sort(byPower);
  weakOnly.sort(byPower);

  const busyWeak = weakOnly.filter((x) => x.busy);
  const isHeavy = String(taskWeight || 'heavy').toLowerCase() === 'heavy';
  const ordered = isHeavy
    ? [...idleStrong, ...busyStrong, ...idleWeak, ...busyWeak]
    : [...idleStrong, ...idleWeak, ...busyStrong, ...busyWeak];

  return {
    ordered,
    idleCapable: [...idleStrong, ...idleWeak],
    busyStrong,
    weakOnly
  };
}

export function formatFailoverTrail(steps = []) {
  const clean = [];
  for (const raw of (Array.isArray(steps) ? steps : [])) {
    const s = String(raw || '').trim();
    if (!s) continue;
    if (clean.length === 0 || clean[clean.length - 1] !== s) clean.push(s);
  }
  return clean.join(' → ');
}
