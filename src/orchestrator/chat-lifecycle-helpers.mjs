import fs from 'node:fs';
import path from 'node:path';

const GENERIC_TOPIC_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'app', 'web', 'site',
  'project', 'dự', 'án', 'du', 'an', 'của', 'cua', 'một', 'mot', 'với', 'voi',
  'cho', 'làm', 'lam', 'xem', 'tôi', 'toi', 'bạn', 'ban', 'anh', 'em', 'api',
  'bot', 'chat', 'server', 'client', 'local', 'test', 'dev', 'new', 'moi', 'mới'
]);

function normalizeText(raw) {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}._/-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getMountOrVolumeRoot(absPath) {
  const norm = path.resolve(absPath).replace(/\\/g, '/');
  // POSIX external/removable mount conventions: /media/<user>/<vol>, /mnt/<vol>, /Volumes/<vol>
  const mediaMatch = /^(\/media\/[^/]+\/[^/]+)(?:\/|$)/.exec(norm);
  if (mediaMatch) return mediaMatch[1];
  const mntMatch = /^(\/mnt\/[^/]+)(?:\/|$)/.exec(norm);
  if (mntMatch) return mntMatch[1];
  const macVolMatch = /^(\/Volumes\/[^/]+)(?:\/|$)/.exec(norm);
  if (macVolMatch) return macVolMatch[1];
  return path.parse(absPath).root;
}

/**
 * Remove local projects whose folder was manually deleted on disk.
 * Never prunes projects located on an unmounted external volume (/media, /mnt, /Volumes).
 */
export function pruneProjectsWithMissingFolders(projects = [], { fsExistsSync = fs.existsSync } = {}) {
  const list = Array.isArray(projects) ? projects : [];
  const kept = [];
  const removed = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const rawPath = String(p.path || '').trim();
    if (!rawPath) {
      kept.push(p);
      continue;
    }
    const absPath = path.resolve(rawPath);
    let exists = false;
    try {
      exists = Boolean(fsExistsSync(absPath));
    } catch {
      exists = false;
    }
    if (exists) {
      kept.push(p);
      continue;
    }
    const mountRoot = getMountOrVolumeRoot(absPath);
    let mountPresent = false;
    try {
      mountPresent = Boolean(mountRoot && fsExistsSync(mountRoot));
    } catch {
      mountPresent = false;
    }
    if (!mountPresent) {
      // External drive unmounted or inaccessible — keep project entry safely.
      kept.push(p);
      continue;
    }
    removed.push(p);
  }
  return { projects: kept, removed };
}

/**
 * Drop empty (0-message) conversations unless pinned, starred, or explicitly kept.
 */
export function dedupeAndPruneEmptyConversations(conversations = [], chatMessages = [], { keepIds = [] } = {}) {
  const keepSet = new Set((Array.isArray(keepIds) ? keepIds : []).filter(Boolean));
  const counts = new Map();
  for (const m of (Array.isArray(chatMessages) ? chatMessages : [])) {
    if (!m) continue;
    const cid = String(m.conversationId || 'default');
    counts.set(cid, (counts.get(cid) || 0) + 1);
  }
  const kept = [];
  const prunedIds = [];
  for (const c of (Array.isArray(conversations) ? conversations : [])) {
    if (!c || !c.id) continue;
    const count = counts.get(c.id) || 0;
    const preserve = count > 0 || Boolean(c.pinned) || Boolean(c.starred) || keepSet.has(c.id);
    if (preserve) {
      kept.push(c);
    } else {
      prunedIds.push(c.id);
    }
  }
  return { conversations: kept, prunedIds };
}

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractTokens(text) {
  return normalizeText(text)
    .split(/[^a-z0-9\p{L}]+/iu)
    .filter((tok) => tok.length >= 3 && !GENERIC_TOPIC_WORDS.has(tok));
}

function containsBounded(haystack, needle) {
  if (!haystack || !needle) return false;
  const rx = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`, 'iu');
  return rx.test(haystack);
}

/**
 * Detect whether an outside-project conversation strongly relates to a registered project.
 * Returns null when already inside a project (currentWorkspaceKey non-empty).
 */
export function detectRelatedProjectForConversation({
  messages = [],
  projects = [],
  currentWorkspaceKey = '',
  dismissedProjectIds = []
} = {}) {
  if (String(currentWorkspaceKey || '').trim()) return null;
  const list = Array.isArray(projects) ? projects : [];
  if (list.length === 0) return null;

  const recentMsgs = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .slice(-6);
  if (recentMsgs.length === 0) return null;

  const combinedText = normalizeText(recentMsgs.map((m) => String(m.text || m.content || '')).join(' '));
  if (!combinedText || combinedText.length < 4) return null;
  const msgTokens = new Set(extractTokens(combinedText));
  const dismissed = new Set((Array.isArray(dismissedProjectIds) ? dismissedProjectIds : []).map((x) => String(x || '').trim()));

  let best = null;
  for (const p of list) {
    if (!p) continue;
    const projectId = String(p.projectId || p.id || '').trim();
    const hostNodeId = String(p.hostNodeId || p.nodeId || '').trim();
    const projectName = String(p.projectName || p.name || projectId).trim();
    const nodeName = String(p.nodeName || p.hostNodeName || hostNodeId).trim();
    const projPath = String(p.projectPath || p.path || '').trim();
    if (!projectId || dismissed.has(projectId)) continue;

    let score = 0;
    const reasons = [];

    const normName = normalizeText(projectName);
    if (normName.length >= 3 && containsBounded(combinedText, normName)) {
      score += 10;
      reasons.push(`nhắc tên dự án "${projectName}"`);
    }

    const baseName = projPath ? path.basename(projPath.replace(/[\\/]+$/, '')) : '';
    const normBase = normalizeText(baseName);
    if (normBase.length >= 3 && normBase !== normName && containsBounded(combinedText, normBase)) {
      score += 8;
      reasons.push(`nhắc thư mục "${baseName}"`);
    }

    const normId = normalizeText(projectId);
    if (normId.length >= 4 && normId !== normName && containsBounded(combinedText, normId)) {
      score += 7;
      reasons.push(`nhắc mã dự án "${projectId}"`);
    }

    const pTokens = new Set(extractTokens(`${projectName} ${baseName} ${p.description || ''}`));
    if (pTokens.size >= 2 && msgTokens.size >= 2) {
      let inter = 0;
      for (const tok of pTokens) {
        if (msgTokens.has(tok)) inter += 1;
      }
      if (inter >= 2 && inter / Math.min(pTokens.size, msgTokens.size) >= 0.6) {
        score += 5;
        reasons.push('trùng nhiều từ khóa chủ đề');
      }
    }

    if (score >= 7 && (!best || score > best.score)) {
      best = {
        hostNodeId,
        projectId,
        projectName,
        nodeName,
        workspaceKey: hostNodeId ? `${hostNodeId}:${projectId}` : projectId,
        reason: reasons.join(', ') || `liên quan đến "${projectName}"`,
        score
      };
    }
  }
  return best;
}

/**
 * Antigravity-style compact relative timestamp: 'now', '4m', '12h', '2d', '3w'.
 */
export function formatRelativeShortTime(isoOrMs, nowMs = Date.now()) {
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(String(isoOrMs || ''));
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d`;
  const diffWeek = Math.floor(diffDay / 7);
  return `${diffWeek}w`;
}

/**
 * Execute a chat lifecycle turn with rigorous timeout, abort handling, stream rejection paths,
 * client disconnect cleanup, and structured lifecycle error reporting.
 */
export function normalizeLifecycleError(err, { aborted = false, healthMonitorFail = false } = {}) {
  const wrapped = err instanceof Error ? err : new Error(String(err || 'Unknown chat lifecycle error'));
  if (!wrapped.code) {
    if (healthMonitorFail) {
      wrapped.code = 'ERR_HEALTH_MONITOR_FAIL';
    } else {
      wrapped.code = aborted ? 'ERR_CHAT_ABORTED' : 'ERR_CHAT_LIFECYCLE_FAILURE';
    }
  }
  if (wrapped.retryable === undefined) {
    wrapped.retryable = Boolean(
      wrapped.code === 'ERR_CHAT_TIMEOUT' ||
      wrapped.code === 'ERR_CHAT_ABORTED' ||
      wrapped.code === 'ERR_HEALTH_MONITOR_FAIL' ||
      /network|timeout|econnreset|etimedout|health/i.test(wrapped.message)
    );
  }
  return {
    code: String(wrapped.code || 'ERR_CHAT_LIFECYCLE_FAILURE'),
    message: String(wrapped.message || 'Unknown error'),
    retryable: Boolean(wrapped.retryable),
    healthMonitorFail: Boolean(healthMonitorFail || wrapped.code === 'ERR_HEALTH_MONITOR_FAIL'),
    timestamp: Date.now()
  };
}

export async function executeChatLifecycleTurn(taskFn, {
  timeoutMs = 30000,
  signal,
  onAbort,
  onError
} = {}) {
  if (typeof taskFn !== 'function') {
    const err = new TypeError('executeChatLifecycleTurn requires a task function');
    err.code = 'ERR_INVALID_TASK';
    if (typeof onError === 'function') onError(err);
    throw err;
  }

  let timer = null;
  let aborted = false;
  const abortController = new AbortController();

  if (signal) {
    if (signal.aborted) {
      aborted = true;
      const err = new Error('Chat lifecycle turn aborted');
      err.code = 'ERR_CHAT_ABORTED';
      if (typeof onAbort === 'function') onAbort(err);
      if (typeof onError === 'function') onError(err);
      throw err;
    }
    signal.addEventListener('abort', () => {
      aborted = true;
      abortController.abort();
      const err = new Error('Chat lifecycle turn aborted');
      err.code = 'ERR_CHAT_ABORTED';
      if (typeof onAbort === 'function') onAbort(err);
    }, { once: true });
  }

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      aborted = true;
      abortController.abort();
      const err = new Error(`Chat lifecycle turn timed out after ${timeoutMs}ms`);
      err.code = 'ERR_CHAT_TIMEOUT';
      reject(err);
    }, Math.max(100, Number(timeoutMs) || 30000));
  });

  try {
    const result = await Promise.race([
      Promise.resolve().then(() => taskFn({ signal: abortController.signal, isAborted: () => aborted })),
      timeoutPromise
    ]);
    return { success: true, result, error: null };
  } catch (err) {
    const wrappedErr = err instanceof Error ? err : new Error(String(err || 'Unknown chat lifecycle error'));
    if (!wrappedErr.code) {
      wrappedErr.code = aborted ? 'ERR_CHAT_ABORTED' : 'ERR_CHAT_LIFECYCLE_FAILURE';
    }
    if (typeof onError === 'function') {
      try {
        onError(wrappedErr);
      } catch {}
    }
    return { success: false, result: null, error: wrappedErr };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
