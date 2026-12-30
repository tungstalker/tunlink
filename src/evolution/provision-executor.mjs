/**
 * Provision Executor: Safe Auto-Pull, Rate Limiter, Micro-Smoke Test & Ledger Sync.
 * Zero npm deps; strictly forbids raw shell execution from AI plans.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isRegistryWhitelisted } from './provision-guardrails.mjs';
import { BUILTIN_ENGINE_ID, DEFAULT_BUILTIN_PORT, selectPreferredEngine } from '../runtime/index.mjs';
export const selectProvisionEngine = selectPreferredEngine;

const execFileAsync = promisify(execFile);

export const PROVISION_COMMAND = 'PROVISION_MODEL';
export const PROVISION_API_PATH = '/api/provision/model';
export const MAX_PULLS_PER_HOUR_PER_NODE = 2;
export const MAX_CONSECUTIVE_PULL_FAILURES = 2;
export const PULL_FAILURE_COOLDOWN_MS = 30 * 60 * 1000;
export const MIN_SMOKE_TOK_PER_SEC = 5;
export const SAFE_ENGINE_ALLOWLIST = Object.freeze(['ollama', 'splash', 'omlx', 'lmstudio', 'hf', BUILTIN_ENGINE_ID]);

const HOUR_MS = 60 * 60 * 1000;
const FORBIDDEN_RAW_FIELDS = ['shell', 'cmd', 'command_line', 'script', 'raw_command'];
const round2 = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);

function assertNoRawShell(plan) {
  if (!plan || typeof plan !== 'object') return { ok: false, error: 'INVALID_PLAN' };
  for (const key of FORBIDDEN_RAW_FIELDS) {
    if (plan[key] !== undefined && plan[key] !== null && String(plan[key]).trim() !== '') {
      return { ok: false, error: `RAW_SHELL_FORBIDDEN: field "${key}" is not allowed` };
    }
  }
  return { ok: true, error: '' };
}

function validateEngineAndModel(engine = '', modelId = '') {
  const cleanEngine = String(engine || '').trim().toLowerCase();
  if (!SAFE_ENGINE_ALLOWLIST.includes(cleanEngine)) {
    return { ok: false, code: 'UNSAFE_ENGINE', reason: `Engine "${engine}" is not in SAFE_ENGINE_ALLOWLIST` };
  }
  const wl = isRegistryWhitelisted(modelId, { engine: cleanEngine });
  if (!wl.ok) {
    return { ok: false, code: wl.reason.split(':')[0], reason: wl.reason };
  }
  return { ok: true, engine: cleanEngine, model_id: String(modelId).trim() };
}

export class ProvisionRateLimiter {
  constructor({
    maxPullsPerHour = MAX_PULLS_PER_HOUR_PER_NODE,
    maxConsecutiveFailures = MAX_CONSECUTIVE_PULL_FAILURES,
    cooldownMs = PULL_FAILURE_COOLDOWN_MS,
    nowFn = Date.now
  } = {}) {
    this.maxPullsPerHour = maxPullsPerHour;
    this.maxConsecutiveFailures = maxConsecutiveFailures;
    this.cooldownMs = cooldownMs;
    this.nowFn = typeof nowFn === 'function' ? nowFn : Date.now;
    this.nodePullTimes = new Map();
    this.pairFailures = new Map();
    this.pairCooldownUntil = new Map();
  }

  _pairKey(nodeId, modelId) {
    return `${String(nodeId || '').trim().toLowerCase()}::${String(modelId || '').trim().toLowerCase()}`;
  }

  _recentPulls(nodeId, nowMs) {
    const key = String(nodeId || '').trim().toLowerCase();
    const list = (this.nodePullTimes.get(key) || []).filter((ts) => nowMs - ts < HOUR_MS);
    this.nodePullTimes.set(key, list);
    return list;
  }

  canAttemptPull(nodeId, modelId, nowMs = this.nowFn()) {
    const pairKey = this._pairKey(nodeId, modelId);
    const until = Number(this.pairCooldownUntil.get(pairKey) || 0);
  if (until > nowMs) return { ok: false, code: 'PULL_COOLDOWN_ACTIVE', reason: `Pull cooldown active for ${modelId} on ${nodeId}`, retry_after_ms: until - nowMs };
  const recent = this._recentPulls(nodeId, nowMs);
  if (recent.length >= this.maxPullsPerHour) return { ok: false, code: 'PULL_RATE_LIMIT_EXCEEDED', reason: `Node ${nodeId} reached ${this.maxPullsPerHour} pulls/hour limit`, retry_after_ms: Math.max(0, HOUR_MS - (nowMs - recent[0])) };
  return { ok: true, code: '', reason: '', retry_after_ms: 0 };
  }

  recordPullAttempt(nodeId, modelId, { ok = false, nowMs = this.nowFn() } = {}) {
    const recent = this._recentPulls(nodeId, nowMs);
    recent.push(nowMs);
    this.nodePullTimes.set(String(nodeId || '').trim().toLowerCase(), recent);

    const pairKey = this._pairKey(nodeId, modelId);
    if (ok) {
      this.pairFailures.set(pairKey, 0);
      this.pairCooldownUntil.delete(pairKey);
      return { failures: 0, pulls_last_hour: recent.length, cooldown_until_ms: 0 };
    }
    const failures = Number(this.pairFailures.get(pairKey) || 0) + 1;
    this.pairFailures.set(pairKey, failures);
    let cooldownUntil = 0;
    if (failures >= this.maxConsecutiveFailures) {
      cooldownUntil = nowMs + this.cooldownMs;
      this.pairCooldownUntil.set(pairKey, cooldownUntil);
    }
    return { failures, pulls_last_hour: recent.length, cooldown_until_ms: cooldownUntil };
  }
}

export async function dispatchProvisionCommand(
  plan,
  { agentTunnel = null, relayFn = null, timeoutMs = 600000, headers = {} } = {}
) {
  const shellCheck = assertNoRawShell(plan);
  if (!shellCheck.ok) {
    return { ok: false, command: PROVISION_COMMAND, code: 'RAW_SHELL_FORBIDDEN', error: shellCheck.error, response: null };
  }
  const safe = validateEngineAndModel(plan.engine, plan.model_id);
  if (!safe.ok) {
    return { ok: false, command: PROVISION_COMMAND, code: safe.code, error: safe.reason, response: null };
  }
  const payload = {
    command: PROVISION_COMMAND,
    target_node_id: String(plan.target_node_id || '').trim(),
    target_slot_id: String(plan.target_slot_id || 'gpu0').trim(),
    engine: safe.engine,
    model_id: safe.model_id,
    evict_models: Array.isArray(plan.evict_models) ? plan.evict_models : [],
    estimated_disk_gb: Number(plan.estimated_disk_gb) || 0,
    estimated_vram_gb: Number(plan.estimated_vram_gb) || 0
  };

  if (typeof relayFn === 'function') {
    const res = await relayFn(payload);
    return {
      ok: Boolean(res?.ok !== false),
      command: PROVISION_COMMAND,
      target_node_id: payload.target_node_id,
      target_slot_id: payload.target_slot_id,
      response: res
    };
  }
  if (!agentTunnel || typeof agentTunnel.fetchLike !== 'function') {
    return { ok: false, command: PROVISION_COMMAND, code: 'NO_RELAY', error: 'No agentTunnel or relayFn provided', response: null };
  }
  const resp = await agentTunnel.fetchLike(payload.target_node_id, PROVISION_API_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload),
    timeoutMs
  });
  let body = null;
  try { body = typeof resp?.json === 'function' ? await resp.json() : resp; } catch { body = null; }
  const ok = Boolean(resp?.ok !== false && body?.ok !== false);
  return {
    ok,
    command: PROVISION_COMMAND,
    target_node_id: payload.target_node_id,
    target_slot_id: payload.target_slot_id,
    response: body
  };
}

export async function executeSafeModelPull({
  engine = '',
  model_id = '',
  target_slot_id = 'gpu0',
  ollamaBaseUrl = 'http://127.0.0.1:11434',
  splashBaseUrl = 'http://127.0.0.1:8000/v1',
  builtinBaseUrl = `http://127.0.0.1:${DEFAULT_BUILTIN_PORT}/v1`,
  fetchFn = globalThis.fetch,
  execFileFn = null,
  hfCliBin = 'huggingface-cli',
  timeoutMs = 300000
} = {}) {
  const safe = validateEngineAndModel(engine, model_id);
  if (!safe.ok) {
    return { ok: false, engine: String(engine || ''), model_id: String(model_id || ''), target_slot_id, status: 'rejected', error: safe.reason };
  }
  const signal = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;

  if (safe.engine === 'hf') {
    const runner = typeof execFileFn === 'function' ? execFileFn : execFileAsync;
    try {
      await runner(hfCliBin, ['download', safe.model_id], { timeout: timeoutMs, shell: false, windowsHide: true });
      return { ok: true, engine: safe.engine, model_id: safe.model_id, target_slot_id, status: 'success', error: '' };
    } catch (err) {
      return { ok: false, engine: safe.engine, model_id: safe.model_id, target_slot_id, status: 'error', error: err?.message || 'hf download failed' };
    }
  }

  if (typeof fetchFn !== 'function') {
    return { ok: false, engine: safe.engine, model_id: safe.model_id, target_slot_id, status: 'error', error: 'fetch unavailable' };
  }

  try {
    const targetBase = safe.engine === BUILTIN_ENGINE_ID ? builtinBaseUrl : splashBaseUrl;
    const url = safe.engine === 'ollama'
      ? `${String(ollamaBaseUrl).replace(/\/+$/, '')}/api/pull`
      : `${String(targetBase).replace(/\/v1\/?$/, '').replace(/\/+$/, '')}/api/pull`;
    const body = safe.engine === 'ollama'
      ? { name: safe.model_id, stream: false }
      : { model: safe.model_id };
    const resp = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal
    });
    if (!resp.ok) {
      return { ok: false, engine: safe.engine, model_id: safe.model_id, target_slot_id, status: `http_${resp.status}`, error: `Pull failed with HTTP ${resp.status}` };
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: data?.ok !== false && !data?.error, engine: safe.engine, model_id: safe.model_id, target_slot_id, status: data?.status || 'success', error: data?.error || '' };
  } catch (err) {
    return { ok: false, engine: safe.engine, model_id: safe.model_id, target_slot_id, status: 'error', error: err?.message || 'pull error' };
  }
}

function tryParseSmokeJson(text = '') {
  const cleaned = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (!cleaned) return false;
  try {
    const obj = JSON.parse(cleaned);
    return Boolean(obj && typeof obj === 'object');
  } catch { return false; }
}

export async function microSmokeTest({
  engine = '',
  model_id = '',
  target_slot_id = 'gpu0',
  ollamaBaseUrl = 'http://127.0.0.1:11434',
  splashBaseUrl = 'http://127.0.0.1:8000/v1',
  builtinBaseUrl = `http://127.0.0.1:${DEFAULT_BUILTIN_PORT}/v1`,
  fetchFn = globalThis.fetch,
  nowFn = Date.now,
  minTokPerSec = MIN_SMOKE_TOK_PER_SEC,
  expectJson = true,
  timeoutMs = 30000
} = {}) {
  const cleanEngine = String(engine || '').trim().toLowerCase();
  const prompt = 'Respond ONLY with valid JSON: {"ok":true,"echo":"smoke"}';
  const startMs = nowFn();
  const signal = AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;

  if (typeof fetchFn !== 'function') {
    return { passed: false, tok_per_sec: 0, output: '', valid_output: false, reason: 'fetch unavailable' };
  }

  try {
    let output = '';
    let tokPerSec = 0;

    if (cleanEngine === 'ollama') {
      const url = `${String(ollamaBaseUrl).replace(/\/+$/, '')}/api/generate`;
      const resp = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: model_id, prompt, stream: false, options: { num_predict: 32, temperature: 0 } }),
        signal
      });
      if (!resp.ok) return { passed: false, tok_per_sec: 0, output: '', valid_output: false, reason: `HTTP ${resp.status}` };
      const data = await resp.json();
      output = String(data?.response || '');
      const evalCount = Number(data?.eval_count) || 0;
      const evalDurNs = Number(data?.eval_duration) || 0;
      const elapsedSec = Math.max(0.001, (nowFn() - startMs) / 1000);
      tokPerSec = evalCount > 0 && evalDurNs > 0
        ? evalCount / (evalDurNs / 1e9)
        : (evalCount > 0 ? evalCount / elapsedSec : 0);
    } else {
      const base = String(cleanEngine === BUILTIN_ENGINE_ID ? builtinBaseUrl : splashBaseUrl).replace(/\/+$/, '');
      const url = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
      const resp = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: model_id, messages: [{ role: 'user', content: prompt }], max_tokens: 32, temperature: 0 }),
        signal
      });
      if (!resp.ok) return { passed: false, tok_per_sec: 0, output: '', valid_output: false, reason: `HTTP ${resp.status}` };
      const data = await resp.json();
      output = String(data?.choices?.[0]?.message?.content || data?.choices?.[0]?.text || '');
      const explicitTps = Number(data?.tok_per_sec);
      const compTokens = Number(data?.usage?.completion_tokens) || 0;
      const elapsedSec = Math.max(0.001, (nowFn() - startMs) / 1000);
      tokPerSec = Number.isFinite(explicitTps) && explicitTps > 0
        ? explicitTps
        : (compTokens > 0 ? compTokens / elapsedSec : 0);
    }

    tokPerSec = round2(tokPerSec);
    const validOutput = Boolean(output.trim()) && (!expectJson || tryParseSmokeJson(output));
    if (!validOutput) {
      return { passed: false, tok_per_sec: tokPerSec, output, valid_output: false, reason: 'INVALID_SMOKE_OUTPUT' };
    }
    if (tokPerSec < minTokPerSec) {
      return { passed: false, tok_per_sec: tokPerSec, output, valid_output: true, reason: `TOO_SLOW: ${tokPerSec} tok/s < ${minTokPerSec} tok/s` };
    }
    return { passed: true, tok_per_sec: tokPerSec, output, valid_output: true, reason: '' };
  } catch (err) {
    return { passed: false, tok_per_sec: 0, output: '', valid_output: false, reason: err?.message || 'smoke test failed' };
  }
}

export async function executeProvisionPlan(
  plan,
  {
    ledger = null,
    rateLimiter = null,
    capabilityRouter = null,
    agentTunnel = null,
    relayFn = null,
    localPullFn = null,
    smokeTestFn = null,
    nowFn = Date.now,
    minTokPerSec = MIN_SMOKE_TOK_PER_SEC,
    ollamaBaseUrl = 'http://127.0.0.1:11434',
    splashBaseUrl = 'http://127.0.0.1:8000/v1',
    fetchFn = globalThis.fetch,
    capability = ''
  } = {}
) {
  const shellCheck = assertNoRawShell(plan);
  if (!shellCheck.ok) {
    return { ok: false, status: 'rejected', code: 'RAW_SHELL_FORBIDDEN', reason: shellCheck.error };
  }
  const nodeId = String(plan.target_node_id || '').trim();
  const slotId = String(plan.target_slot_id || 'gpu0').trim();
  const engine = String(plan.engine || '').trim().toLowerCase();
  const modelId = String(plan.model_id || '').trim();

  if (ledger?.isQuarantined?.(modelId, { node_id: nodeId })) {
    return { ok: false, status: 'quarantined', code: 'MODEL_QUARANTINED', reason: `Model "${modelId}" is quarantined on ${nodeId}` };
  }
  if (rateLimiter?.canAttemptPull) {
    const gate = rateLimiter.canAttemptPull(nodeId, modelId, nowFn());
    if (!gate.ok) {
      return { ok: false, status: 'rate_limited', code: gate.code, reason: gate.reason, retry_after_ms: gate.retry_after_ms };
    }
  }

  let pullRes;
  if (agentTunnel || relayFn) {
    pullRes = await dispatchProvisionCommand(plan, { agentTunnel, relayFn });
  } else if (typeof localPullFn === 'function') {
    pullRes = await localPullFn({ engine, model_id: modelId, target_slot_id: slotId });
  } else {
    pullRes = await executeSafeModelPull({ engine, model_id: modelId, target_slot_id: slotId, ollamaBaseUrl, splashBaseUrl, fetchFn });
  }

  rateLimiter?.recordPullAttempt?.(nodeId, modelId, { ok: Boolean(pullRes?.ok), nowMs: nowFn() });
  if (!pullRes?.ok) {
    return { ok: false, status: 'pull_failed', code: pullRes?.code || 'PULL_FAILED', reason: pullRes?.error || pullRes?.response?.error || 'Pull failed' };
  }

  const smoke = typeof smokeTestFn === 'function'
    ? await smokeTestFn({ engine, model_id: modelId, target_slot_id: slotId })
    : await microSmokeTest({ engine, model_id: modelId, target_slot_id: slotId, ollamaBaseUrl, splashBaseUrl, fetchFn, nowFn, minTokPerSec });

  if (!smoke?.passed) {
    const entry = ledger?.markQuarantined?.({
      node_id: nodeId, slot_id: slotId, engine, model_id: modelId,
      reason: smoke?.reason || 'micro_smoke_test_failed', tok_per_sec: smoke?.tok_per_sec || 0, now: nowFn()
    }) || null;
    return { ok: false, status: 'quarantined', tok_per_sec: smoke?.tok_per_sec || 0, reason: smoke?.reason || 'micro_smoke_test_failed', ledger_entry: entry };
  }

  const ledgerEntry = ledger?.recordModel?.({
    node_id: nodeId, slot_id: slotId, engine, model_id: modelId,
    status: 'active', disk_gb: Number(plan.estimated_disk_gb) || 0,
    tok_per_sec: smoke.tok_per_sec, capability, auto_pulled: true, now: nowFn()
  }) || null;

  let routerUpdated = false;
  if (typeof capabilityRouter?.registerProvisionedModel === 'function') {
    await capabilityRouter.registerProvisionedModel({ node_id: nodeId, slot_id: slotId, engine, model_id: modelId, capability, tok_per_sec: smoke.tok_per_sec });
    routerUpdated = true;
  } else if (typeof capabilityRouter?.updateNodeCapability === 'function') {
    await capabilityRouter.updateNodeCapability(nodeId, { slot_id: slotId, engine, model_id: modelId, capability, tok_per_sec: smoke.tok_per_sec });
    routerUpdated = true;
  }

  return { ok: true, status: 'active', tok_per_sec: smoke.tok_per_sec, ledger_entry: ledgerEntry, router_updated: routerUpdated };
}
