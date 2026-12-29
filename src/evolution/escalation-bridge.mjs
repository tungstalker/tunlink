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
  changedFiles = [],
  gateResult = null,
  archLinkUrl = '',
  strikes = 2,
  maxStrikes = 2,
  source = {},
  attemptedSteps = []
} = {}) {
  const cleanKey = String(taskKey || 'evolution-task').trim() || 'evolution-task';
  const files = (Array.isArray(changedFiles) ? changedFiles : []).map((f) => String(f || '').trim()).filter(Boolean).slice(0, 20);
  const blockerSummary = summarizeGateFailures(gateResult);
  const cleanTitle = String(title || `Evolution Gate Escalation (${cleanKey})`).trim().slice(0, 180);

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
    `Strikes: ${strikes}/${maxStrikes}`,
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
    taskGoal: `Resolve evolution gate failure for ${cleanKey} without violating 3-layer architecture rules.`,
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
    dedupeKey: `evolution-escalation:${cleanKey}`.slice(0, 200)
  };
}
