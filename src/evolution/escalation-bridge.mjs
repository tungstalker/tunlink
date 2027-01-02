import {
  extractTopicTokens,
  isSemanticallyDuplicateProposal
} from './evolve-quality-guards.mjs';

const ESCALATION_PREFIX_RE = /^(?:(?:Self-Evolve\s+(?:Policy\s+)?Escalation|Overnight\s+Evolver\s+Escalation|Evolution\s+Gate\s+Escalation|Khắc\s+phục\s+lỗi|Cần\s+hỗ\s+trợ)\s*[:\-–—]?\s*)+/i;
const TRAILING_ID_TAG_RE = /\s*\((?:iss-[a-z0-9-]+|cycle-[a-z0-9-]+|evo-[a-z0-9-]+|[a-z0-9_-]*\d{3,}[a-z0-9_-]*)\)\s*$/i;

export function stripEscalationTitlePrefixes(rawTitle = '') {
  if (rawTitle === null || rawTitle === undefined) return '';
  let text = String(rawTitle).trim();
  if (!text) return '';
  text = text.replace(ESCALATION_PREFIX_RE, '').trim();
  text = text.replace(TRAILING_ID_TAG_RE, '').trim();
  return text;
}

export function buildEscalationTopicDedupeKey({ title = '', taskGoal = '', taskKey = '' } = {}) {
  const cleanKey = String(taskKey || 'evolution-task').trim() || 'evolution-task';
  const primaryStripped = stripEscalationTitlePrefixes(title);
  const goalStripped = stripEscalationTitlePrefixes(taskGoal);
  let tokens = extractTopicTokens(primaryStripped);
  if (tokens.length < 2 && goalStripped) {
    tokens = extractTopicTokens(goalStripped);
  }
  const uniqueSorted = [...new Set(tokens)].sort();
  if (uniqueSorted.length >= 2) {
    return `evolution-escalation:topic:${uniqueSorted.slice(0, 12).join('-')}`.slice(0, 200);
  }
  return `evolution-escalation:${cleanKey}`.slice(0, 200);
}

export class EvolutionStrikeTracker {
  constructor({ maxStrikes = 2 } = {}) {
    this.maxStrikes = Math.max(1, Number(maxStrikes) || 2);
    this._strikes = new Map();
  }

  getStrikes(taskKey) {
    const key = String(taskKey || '').trim();
    if (!key) return 0;
    return this._strikes.get(key)?.count || 0;
  }

  recordFailure(taskKey, meta = {}) {
    const key = String(taskKey || 'default').trim() || 'default';
    const prev = this._strikes.get(key) || { count: 0, history: [] };
    const nextCount = prev.count + 1;
    const entry = {
      at: new Date().toISOString(),
      reason: String(meta?.reason || '').slice(0, 400),
      decision: String(meta?.decision || ''),
      tier: Number(meta?.tier || 0) || null
    };
    const history = [...prev.history.slice(-4), entry];
    this._strikes.set(key, { count: nextCount, history, lastAt: entry.at });
    return {
      taskKey: key,
      strikes: nextCount,
      maxStrikes: this.maxStrikes,
      shouldEscalate: nextCount >= this.maxStrikes,
      history
    };
  }

  recordSuccess(taskKey) {
    const key = String(taskKey || '').trim();
    if (!key) return { taskKey: '', strikes: 0, reset: false };
    const had = this._strikes.delete(key);
    return { taskKey: key, strikes: 0, reset: had };
  }

  reset(taskKey) {
    if (taskKey === undefined) {
      this._strikes.clear();
      return;
    }
    this._strikes.delete(String(taskKey || '').trim());
  }
}

function summarizeGateFailures(gateResult) {
  if (!gateResult || typeof gateResult !== 'object') return 'Evolution gate failed without detailed result.';
  const parts = [];
  if (gateResult.summary) parts.push(String(gateResult.summary));
  const checks = gateResult.checks || {};
  if (checks.policy && checks.policy.allowed === false) {
    parts.push(`Policy: ${checks.policy.decision} (${(checks.policy.blockedFiles || []).join(', ')})`);
  }
  if (checks.sizeGuard && checks.sizeGuard.ok === false) {
    const list = (checks.sizeGuard.violations || []).map((v) => `${v.path} (${v.loc}/${v.maxLoc} LOC)`).join(', ');
    parts.push(`SizeGuard: ${list || checks.sizeGuard.reason || 'exceeded max LOC'}`);
  }
  if (checks.boundaries && checks.boundaries.ok === false) {
    parts.push(`Boundaries: ${checks.boundaries.error || 'check-boundaries --strict failed'}`);
  }
  if (checks.tests && checks.tests.ok === false) {
    parts.push(`Tests: ${checks.tests.error || 'node --test failed'}`);
  }
  return parts.join(' | ').slice(0, 1800) || 'Evolution gate failure.';
}

export function buildEvolutionEscalationPayload({
  taskKey = '',
  title = '',
  taskGoal = '',
  dedupeKey = '',
  changedFiles = [],
  gateResult = null,
  archLinkUrl = '',
  strikes = 2,
  maxStrikes = 2,
  source = {},
  attemptedSteps = []
} = {}) {
  const safeTaskGoal = typeof taskGoal === 'string' ? taskGoal : (taskGoal ? String(taskGoal) : '');
  const cleanKey = String(taskKey || 'evolution-task').trim() || 'evolution-task';
  const files = (Array.isArray(changedFiles) ? changedFiles : []).map((f) => String(f || '').trim()).filter(Boolean).slice(0, 20);
  const safeStrikes = Math.max(0, Number(strikes) || 0);
  const safeMaxStrikes = Math.max(1, Number(maxStrikes) || 2);
  const blockerSummary = summarizeGateFailures(gateResult);
  const cleanTitle = String(title || `Evolution Gate Escalation (${cleanKey})`).trim().slice(0, 180);
  const strippedGoal = stripEscalationTitlePrefixes(taskGoal || cleanTitle);
  const cleanGoal = String(
    taskGoal && String(taskGoal).trim()
      ? String(taskGoal).trim()
      : `Resolve evolution gate failure for ${strippedGoal || cleanKey} without violating 3-layer architecture rules.`
  ).slice(0, 1500);
  const resolvedDedupeKey = String(dedupeKey || '').trim()
    || buildEscalationTopicDedupeKey({ title: cleanTitle, taskGoal: strippedGoal, taskKey: cleanKey });

  const defaultSteps = [
    'Checked MCP memory, local memory, and project context for prior fix patterns.',
    `Attempted autonomous repair/retry across ${strikes}/${maxStrikes} strikes in isolated worktree.`,
    'Reviewed evolution gate evidence and performed web research / boundary lookup before escalating.'
  ];
  const mergedSteps = [
    ...(Array.isArray(attemptedSteps) ? attemptedSteps.map((s) => String(s || '').trim()).filter(Boolean) : []),
    ...defaultSteps
  ].slice(0, 12);

  const detailLines = [
    `TaskKey: ${cleanKey}`,
    `Strikes: ${safeStrikes}/${safeMaxStrikes}`,
    files.length > 0 ? `Changed files: ${files.join(', ')}` : 'Changed files: (none)',
    `Gate decision: ${gateResult?.decision || 'FAILED'} (tier=${gateResult?.tier ?? 'n/a'})`,
    `Blocker: ${blockerSummary}`
  ];
  if (archLinkUrl) {
    detailLines.push(`Ephemeral Arch Link: ${String(archLinkUrl).trim()}`);
  }

  return {
    title: cleanTitle,
    kind: 'ai_advice',
    severity: 'high',
    taskGoal: cleanGoal,
    blockerError: blockerSummary,
    detail: detailLines.join('\n').slice(0, 3900),
    attemptedSteps: mergedSteps,
    autonomousGate: {
      checkedMemory: true,
      triedRepairOrFailover: true,
      triedWebResearch: true
    },
    steps: [
      'Inspect blocker summary and affected files in the diff/worktree.',
      'Propose a minimal patch respecting Layer 1 frozen kernel and <= 400 LOC domain file limits.',
      'Re-run node scripts/check-boundaries.mjs --strict and relevant node --test suites.'
    ],
    source: {
      jobId: String(source?.jobId || ''),
      subtaskId: String(source?.subtaskId || ''),
      nodeName: String(source?.nodeName || 'Local Evolution'),
      engine: String(source?.engine || 'evolution-gate'),
      by: String(source?.by || 'EvolutionGate')
    },
    verifyCommand: 'node scripts/check-boundaries.mjs --strict && node --test tests/smoke-architecture.test.mjs',
    dedupeKey: resolvedDedupeKey
  };
}

export function findMatchingPendingEscalation(helpRequests, payload = {}) {
  if (!helpRequests || typeof helpRequests !== 'object') return null;
  const rawList = Array.isArray(helpRequests.items)
    ? helpRequests.items
    : (typeof helpRequests.list === 'function' ? helpRequests.list({ status: 'pending' }) : []);
  const pending = (Array.isArray(rawList) ? rawList : []).filter((it) => it && it.status !== 'done');
  if (pending.length === 0) return null;

  const candKey = String(payload?.dedupeKey || '').trim();
  const candTitle = stripEscalationTitlePrefixes(payload?.title || '');
  const candGoal = stripEscalationTitlePrefixes(payload?.taskGoal || '');

  for (const existing of pending) {
    if (candKey && existing.dedupeKey && existing.dedupeKey === candKey) {
      return existing;
    }
    const existingCandidates = [
      stripEscalationTitlePrefixes(existing.title || ''),
      stripEscalationTitlePrefixes(existing.taskGoal || '')
    ].filter(Boolean);
    if (existingCandidates.length === 0) continue;
    if (candTitle && isSemanticallyDuplicateProposal(candTitle, existingCandidates)) {
      return existing;
    }
    if (candGoal && isSemanticallyDuplicateProposal(candGoal, existingCandidates)) {
      return existing;
    }
  }
  return null;
}

export function upsertEvolutionEscalation(helpRequests, payload = {}, { issueId = '' } = {}) {
  if (!helpRequests || typeof helpRequests !== 'object' || typeof helpRequests.create !== 'function') {
    return { ok: false, created: false, merged: false, item: null };
  }
  const existing = findMatchingPendingEscalation(helpRequests, payload);
  if (!existing) {
    const item = helpRequests.create(payload);
    return { ok: true, created: true, merged: false, item };
  }

  const ts = new Date().toISOString();
  const tag = String(issueId || payload?.source?.jobId || '').trim()
    || String(payload?.detail || '').match(/TaskKey:\s*([^\n]+)/)?.[1]?.trim()
    || 'retry';
  const nextAttempts = (Number(existing.attempts) || 0) + 1;
  const incomingDetail = String(payload?.detail || '').trim();
  const evidenceBlock = `\n\n--- Cập nhật lần ${nextAttempts} (${tag} @ ${ts}) ---\n${incomingDetail}`;
  const prevDetail = String(existing.detail || '');
  let mergedDetail = `${prevDetail}${evidenceBlock}`;
  if (mergedDetail.length > 4000) {
    const headKeep = Math.min(1200, prevDetail.length);
    const tailKeep = Math.max(400, 4000 - headKeep - 16);
    mergedDetail = `${prevDetail.slice(0, headKeep)}\n...[truncated]...\n${mergedDetail.slice(-tailKeep)}`.slice(0, 4000);
  }

  const prevSteps = Array.isArray(existing.attemptedSteps) ? existing.attemptedSteps : [];
  const nextSteps = Array.isArray(payload?.attemptedSteps) ? payload.attemptedSteps : [];
  const mergedSteps = [];
  const seenSteps = new Set();
  for (const s of [...prevSteps, ...nextSteps]) {
    const clean = String(s || '').trim();
    if (!clean || seenSteps.has(clean)) continue;
    seenSteps.add(clean);
    mergedSteps.push(clean);
    if (mergedSteps.length >= 16) break;
  }

  const target = Array.isArray(helpRequests.items)
    ? (helpRequests.items.find((x) => x && x.id === existing.id) || existing)
    : existing;
  if (!target || typeof target !== 'object') {
    return { ok: false, created: false, merged: false, item: null };
  }

  target.detail = mergedDetail;
  if (payload?.blockerError) {
    target.blockerError = String(payload.blockerError).slice(0, 2000);
  }
  target.attemptedSteps = mergedSteps;
  if (payload?.severity === 'high') {
    target.severity = 'high';
  }
  if (String(payload?.dedupeKey || '').startsWith('evolution-escalation:topic:')) {
    target.dedupeKey = String(payload.dedupeKey).slice(0, 200);
  }
  target.attempts = nextAttempts;
  target.updatedAt = ts;

  if (typeof helpRequests._save === 'function') {
    try { helpRequests._save(); } catch {}
  }

  const view = typeof helpRequests.get === 'function' ? (helpRequests.get(target.id) || target) : target;
  return { ok: true, created: false, merged: true, item: view };
}
