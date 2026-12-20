// TunLink PoUW - Hardened Cross-Node Verification.
// 1. Deterministic code checks (schema, regex, unit test, latency bounds) before AI verifiers.
// 2. Blind & random verifier assignment (excludes owner, creator, worker, same subnet, quarantined).
// 3. Canary / Honeypot injection (5-10%) to catch rubber-stamping verifiers.
// 4. Structured Ed25519-signed JSON verdicts (rejects raw booleans).
// 5. Commit-Reveal coordinator for high-value tasks (>= 2 verifiers).

import crypto from 'node:crypto';
import {
  canonicalJson,
  sha256Hex,
  signPayload,
  verifyPayloadSignature
} from './crypto-wallet.mjs';

export const DEFAULT_CANARY_RATE = 0.08;
export const MIN_CANARY_RATE = 0.05;
export const MAX_CANARY_RATE = 0.10;
export const VERDICT_VALUES = Object.freeze(['PASS', 'FAIL', 'ABSTAIN']);

const BLIND_STRIP_FIELDS = Object.freeze([
  'worker_id',
  'workerId',
  'worker_node_id',
  'workerNodeId',
  'worker_address',
  'workerAddress',
  'creator_id',
  'creatorId',
  'owner_id',
  'ownerId',
  'worker_ip',
  'workerIp'
]);

export function runDeterministicChecks(task = {}, output, { durationMs = null } = {}) {
  const checks = [];
  let text = '';
  if (output === null || output === undefined) {
    checks.push({ name: 'non_empty', ok: false, detail: 'Output is null/undefined' });
    return { ok: false, code: 'EMPTY_OUTPUT', checks };
  }
  if (typeof output === 'object') {
    text = canonicalJson(output);
  } else {
    text = String(output);
  }
  const nonEmpty = text.trim().length > 0;
  checks.push({ name: 'non_empty', ok: nonEmpty, detail: nonEmpty ? 'ok' : 'empty output' });
  if (!nonEmpty) return { ok: false, code: 'EMPTY_OUTPUT', checks };

  // Latency bounds check (catches spoofed instant answers or extreme stalls).
  if (durationMs !== null && Number.isFinite(Number(durationMs))) {
    const dur = Number(durationMs);
    if (Number.isFinite(Number(task.minDurationMs)) && dur < Number(task.minDurationMs)) {
      checks.push({ name: 'min_latency', ok: false, detail: `${dur}ms < ${task.minDurationMs}ms` });
    } else if (Number.isFinite(Number(task.minDurationMs))) {
      checks.push({ name: 'min_latency', ok: true, detail: `${dur}ms` });
    }
    if (Number.isFinite(Number(task.maxDurationMs)) && dur > Number(task.maxDurationMs)) {
      checks.push({ name: 'max_latency', ok: false, detail: `${dur}ms > ${task.maxDurationMs}ms` });
    } else if (Number.isFinite(Number(task.maxDurationMs))) {
      checks.push({ name: 'max_latency', ok: true, detail: `${dur}ms` });
    }
  }

  // Optional JSON schema check: { required: string[], properties?: Record<string, { type: string }> }
  let parsedJson = typeof output === 'object' ? output : null;
  if (task.jsonSchema && typeof task.jsonSchema === 'object') {
    if (parsedJson === null) {
      try {
        parsedJson = JSON.parse(text);
        checks.push({ name: 'json_parse', ok: true, detail: 'valid JSON' });
      } catch (err) {
        checks.push({ name: 'json_parse', ok: false, detail: `invalid JSON: ${err.message}` });
      }
    } else {
      checks.push({ name: 'json_parse', ok: true, detail: 'object input' });
    }
    if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
      const required = Array.isArray(task.jsonSchema.required) ? task.jsonSchema.required : [];
      const missing = required.filter((k) => !(k in parsedJson) || parsedJson[k] === undefined || parsedJson[k] === null);
      checks.push({
        name: 'json_required',
        ok: missing.length === 0,
        detail: missing.length === 0 ? 'all required present' : `missing: ${missing.join(',')}`
      });
      if (task.jsonSchema.properties && typeof task.jsonSchema.properties === 'object') {
        for (const [k, spec] of Object.entries(task.jsonSchema.properties)) {
          if (!(k in parsedJson) || !spec?.type) continue;
          const actual = Array.isArray(parsedJson[k]) ? 'array' : typeof parsedJson[k];
          const expected = String(spec.type).toLowerCase();
          const ok = expected === 'integer'
            ? typeof parsedJson[k] === 'number' && Number.isInteger(parsedJson[k])
            : actual === expected;
          checks.push({ name: `json_type:${k}`, ok, detail: ok ? expected : `expected ${expected}, got ${actual}` });
        }
      }
    } else if (parsedJson !== null) {
      checks.push({ name: 'json_object', ok: false, detail: 'expected JSON object' });
    }
  }

  // Optional regex patterns check.
  if (Array.isArray(task.regexPatterns)) {
    for (const pat of task.regexPatterns) {
      try {
        const re = pat instanceof RegExp ? pat : new RegExp(String(pat));
        const ok = re.test(text);
        checks.push({ name: `regex:${re.source.slice(0, 32)}`, ok, detail: ok ? 'matched' : 'no match' });
      } catch (err) {
        checks.push({ name: 'regex_invalid', ok: false, detail: err.message });
      }
    }
  }

  // Optional deterministic unit test callback.
  if (typeof task.unitTestFn === 'function') {
    try {
      const res = task.unitTestFn(output, parsedJson);
      const ok = res === true || (res && typeof res === 'object' && res.ok === true);
      checks.push({
        name: 'unit_test',
        ok: Boolean(ok),
        detail: typeof res === 'object' && res?.detail ? String(res.detail) : (ok ? 'passed' : 'failed')
      });
    } catch (err) {
      checks.push({ name: 'unit_test', ok: false, detail: String(err?.message || err) });
    }
  }

  const failed = checks.filter((c) => !c.ok);
  if (failed.length > 0) {
    return {
      ok: false,
      code: 'DETERMINISTIC_CHECK_FAILED',
      checks,
      failedChecks: failed.map((f) => f.name)
    };
  }
  return { ok: true, checks };
}

export function extractSubnetPrefix(ip = '') {
  const raw = String(ip || '').trim().split('/')[0];
  if (!raw) return '';
  if (raw.includes('.')) {
    const parts = raw.split('.');
    if (parts.length === 4) return parts.slice(0, 3).join('.');
    return '';
  }
  if (raw.includes(':')) {
    const parts = raw.split(':').filter(Boolean);
    return parts.slice(0, 4).join(':').toLowerCase();
  }
  return '';
}

function defaultRandomInt(max) {
  return crypto.randomInt(0, max);
}

export function selectBlindVerifiers(task = {}, candidates = [], count = 1, { rng = null } = {}) {
  const excludedOwner = String(task.owner_id || task.ownerId || '').trim();
  const excludedCreator = String(task.creator_id || task.creatorId || '').trim();
  const excludedWorker = String(task.worker_id || task.workerId || '').trim();
  const excludedNode = String(task.worker_node_id || task.workerNodeId || '').trim();
  const excludedSubnet = extractSubnetPrefix(task.worker_ip || task.workerIp || '');

  const eligible = [];
  const rejected = [];
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c || typeof c !== 'object') continue;
    const nodeId = String(c.node_id || c.nodeId || '').trim();
    const ownerId = String(c.owner_id || c.ownerId || '').trim();
    const ipSubnet = extractSubnetPrefix(c.ip || c.tailscale_ip || '');
    const quarantined = Boolean(c.quarantined);

    if (quarantined) { rejected.push({ nodeId, reason: 'QUARANTINED' }); continue; }
    if (excludedOwner && ownerId === excludedOwner) { rejected.push({ nodeId, reason: 'SAME_OWNER' }); continue; }
    if (excludedCreator && (nodeId === excludedCreator || ownerId === excludedCreator)) {
      rejected.push({ nodeId, reason: 'IS_CREATOR' });
      continue;
    }
    if (excludedWorker && (nodeId === excludedWorker || ownerId === excludedWorker)) {
      rejected.push({ nodeId, reason: 'IS_WORKER' });
      continue;
    }
    if (excludedNode && nodeId === excludedNode) { rejected.push({ nodeId, reason: 'SAME_NODE' }); continue; }
    if (excludedSubnet && ipSubnet && ipSubnet === excludedSubnet) {
      rejected.push({ nodeId, reason: 'SAME_SUBNET' });
      continue;
    }
    eligible.push(c);
  }

  const wanted = Math.max(1, Math.floor(Number(count) || 1));
  if (eligible.length < wanted) {
    return {
      ok: false,
      code: 'INSUFFICIENT_VERIFIERS',
      verifiers: eligible,
      rejected,
      error: `Không đủ verifier độc lập (${eligible.length}/${wanted}).`
    };
  }

  const pool = [...eligible];
  const selected = [];
  const pickIdx = typeof rng === 'function'
    ? (n) => Math.max(0, Math.min(n - 1, Math.floor(Number(rng()) * n)))
    : (n) => defaultRandomInt(n);

  while (selected.length < wanted && pool.length > 0) {
    const idx = pickIdx(pool.length);
    selected.push(pool.splice(idx, 1)[0]);
  }
  return { ok: true, verifiers: selected, rejected };
}

export function buildBlindVerificationPacket(task = {}, output, { outputHash = '' } = {}) {
  const cleanTask = {};
  for (const [k, v] of Object.entries(task || {})) {
    if (BLIND_STRIP_FIELDS.includes(k)) continue;
    cleanTask[k] = v;
  }
  const normalizedOut = typeof output === 'object' && output !== null ? canonicalJson(output) : String(output ?? '');
  const computedHash = outputHash || sha256Hex(normalizedOut);
  return {
    task_id: String(task.task_id || ''),
    output_hash: computedHash,
    task: cleanTask,
    output,
    blind: true
  };
}

export function maybeInjectCanary(
  task = {},
  output,
  { canaryRate = DEFAULT_CANARY_RATE, forceCanary = false, rng = null, poisonedOutput = null } = {}
) {
  const clampedRate = Math.max(MIN_CANARY_RATE, Math.min(MAX_CANARY_RATE, Number(canaryRate) || DEFAULT_CANARY_RATE));
  const roll = typeof rng === 'function' ? Number(rng()) : crypto.randomInt(0, 10000) / 10000;
  const isCanary = Boolean(forceCanary) || roll < clampedRate;
  if (!isCanary) {
    return { isCanary: false, canaryId: null, packetOutput: output, canaryRate: clampedRate };
  }
  const canaryId = `canary_${crypto.randomBytes(6).toString('hex')}`;
  const bad = poisonedOutput !== null && poisonedOutput !== undefined
    ? poisonedOutput
    : { error: 'CORRUPTED_CANARY_RESULT', answer: 'INVALID_KNOWN_WRONG_OUTPUT_0000' };
  return {
    isCanary: true,
    canaryId,
    task_id: String(task.task_id || ''),
    packetOutput: bad,
    expectedVerdict: 'FAIL',
    canaryRate: clampedRate
  };
}

export function evaluateCanaryVerdict(canaryRecord, verdictObj) {
  if (!canaryRecord?.isCanary) return { ok: true, isCanary: false, penalized: false };
  const verdict = String(verdictObj?.verdict || '').toUpperCase();
  if (verdict === 'PASS') {
    return {
      ok: false,
      isCanary: true,
      code: 'CANARY_FAILED',
      penalized: true,
      verifier_id: String(verdictObj?.verifier_id || ''),
      error: 'Verifier gật đầu bừa (PASS) trên canary/honeypot đã biết đáp án sai.'
    };
  }
  return {
    ok: true,
    isCanary: true,
    penalized: false,
    verifier_id: String(verdictObj?.verifier_id || '')
  };
}

export function verdictSigningBody(verdictObj) {
  return {
    purpose: 'TUNLINK_POUW_VERDICT',
    task_id: String(verdictObj?.task_id || ''),
    output_hash: String(verdictObj?.output_hash || ''),
    verdict: String(verdictObj?.verdict || ''),
    checks: Array.isArray(verdictObj?.checks) ? verdictObj.checks : [],
    reason_short: String(verdictObj?.reason_short || ''),
    verifier_id: String(verdictObj?.verifier_id || '')
  };
}

export function signVerdict(wallet, { task_id, output_hash, verdict, checks = [], reason_short = '', verifier_id = '' } = {}) {
  if (!wallet?.privateKeyPem) {
    throw new Error('signVerdict requires a wallet with privateKeyPem.');
  }
  const obj = {
    task_id: String(task_id || ''),
    output_hash: String(output_hash || ''),
    verdict: String(verdict || '').toUpperCase(),
    checks: Array.isArray(checks) ? checks : [],
    reason_short: String(reason_short || '').slice(0, 240),
    verifier_id: String(verifier_id || wallet.walletAddress || '')
  };
  return {
    ...obj,
    verifier_sig: signPayload(wallet.privateKeyPem, verdictSigningBody(obj))
  };
}

export function validateSignedVerdict(
  verdictObj,
  { expectedTaskId = '', expectedOutputHash = '', verifierPublicKey = '' } = {}
) {
  if (typeof verdictObj === 'boolean') {
    return {
      ok: false,
      code: 'RAW_BOOLEAN_VERDICT_REJECTED',
      error: 'Không chấp nhận verdict dạng boolean true/false; bắt buộc JSON có cấu trúc và chữ ký.'
    };
  }
  if (!verdictObj || typeof verdictObj !== 'object' || Array.isArray(verdictObj)) {
    return { ok: false, code: 'INVALID_VERDICT_FORMAT', error: 'Verdict phải là JSON object có cấu trúc.' };
  }
  const required = ['task_id', 'output_hash', 'verdict', 'checks', 'reason_short', 'verifier_sig'];
  for (const field of required) {
    if (!(field in verdictObj) || verdictObj[field] === undefined || verdictObj[field] === null) {
      return { ok: false, code: 'MISSING_VERDICT_FIELD', error: `Thiếu trường bắt buộc trong verdict: ${field}.` };
    }
  }
  const verdict = String(verdictObj.verdict).toUpperCase();
  if (!VERDICT_VALUES.includes(verdict)) {
    return { ok: false, code: 'INVALID_VERDICT_VALUE', error: `verdict phải thuộc ${VERDICT_VALUES.join('|')}.` };
  }
  if (!Array.isArray(verdictObj.checks)) {
    return { ok: false, code: 'INVALID_VERDICT_CHECKS', error: 'verdict.checks phải là array.' };
  }
  if (expectedTaskId && String(verdictObj.task_id) !== String(expectedTaskId)) {
    return { ok: false, code: 'VERDICT_TASK_MISMATCH', error: 'verdict.task_id không khớp task.' };
  }
  if (expectedOutputHash && String(verdictObj.output_hash) !== String(expectedOutputHash)) {
    return { ok: false, code: 'VERDICT_HASH_MISMATCH', error: 'verdict.output_hash không khớp output.' };
  }
  if (!verifierPublicKey) {
    return { ok: false, code: 'MISSING_VERIFIER_KEY', error: 'Thiếu public key để xác minh chữ ký verifier_sig.' };
  }
  try {
    const ok = verifyPayloadSignature(verifierPublicKey, verdictSigningBody(verdictObj), String(verdictObj.verifier_sig));
    if (!ok) {
      return { ok: false, code: 'INVALID_VERIFIER_SIG', error: 'Chữ ký Ed25519 verifier_sig không hợp lệ.' };
    }
  } catch {
    return { ok: false, code: 'INVALID_VERIFIER_SIG', error: 'Lỗi xác minh chữ ký verifier_sig.' };
  }
  return { ok: true, verdict };
}

export function computeVerdictCommitHash({ task_id, output_hash, verdict, salt }) {
  return sha256Hex(canonicalJson({
    task_id: String(task_id || ''),
    output_hash: String(output_hash || ''),
    verdict: String(verdict || '').toUpperCase(),
    salt: String(salt || '')
  }));
}

export class CommitRevealCoordinator {
  constructor({ clock = () => Date.now() } = {}) {
    this.clock = typeof clock === 'function' ? clock : () => Date.now();
    this.sessions = new Map();
  }

  createSession({
    task_id,
    output_hash,
    minVerifiers = 2,
    commitDeadlineMs,
    revealDeadlineMs,
    createdAt = this.clock()
  } = {}) {
    const id = String(task_id || '').trim();
    const minV = Math.max(2, Math.floor(Number(minVerifiers) || 2));
    if (!id || !output_hash) {
      return { ok: false, code: 'INVALID_SESSION_ARGS', error: 'Thiếu task_id hoặc output_hash.' };
    }
    const commitDl = Number(commitDeadlineMs ?? (createdAt + 120_000));
    const revealDl = Number(revealDeadlineMs ?? (commitDl + 120_000));
    if (revealDl <= commitDl) {
      return { ok: false, code: 'INVALID_DEADLINES', error: 'revealDeadlineMs phải lớn hơn commitDeadlineMs.' };
    }
    const session = {
      task_id: id,
      output_hash: String(output_hash),
      minVerifiers: minV,
      createdAt,
      commitDeadlineMs: commitDl,
      revealDeadlineMs: revealDl,
      commits: new Map(), // verifier_id -> { commit_hash, at }
      reveals: new Map()  // verifier_id -> { verdictObj, verdict, at }
    };
    this.sessions.set(id, session);
    return { ok: true, task_id: id, minVerifiers: minV, commitDeadlineMs: commitDl, revealDeadlineMs: revealDl };
  }

  commit({ task_id, verifier_id, commit_hash, nowMs = this.clock() } = {}) {
    const s = this.sessions.get(String(task_id || ''));
    if (!s) return { ok: false, code: 'SESSION_NOT_FOUND', error: 'Không tìm thấy phiên commit-reveal.' };
    if (nowMs > s.commitDeadlineMs) {
      return { ok: false, code: 'COMMIT_DEADLINE_PASSED', error: 'Đã quá hạn commit verdict.' };
    }
    const vId = String(verifier_id || '').trim();
    const hash = String(commit_hash || '').trim().toLowerCase();
    if (!vId || !/^[a-f0-9]{64}$/.test(hash)) {
      return { ok: false, code: 'INVALID_COMMIT', error: 'verifier_id hoặc commit_hash (SHA-256 hex) không hợp lệ.' };
    }
    if (s.commits.has(vId)) {
      return { ok: false, code: 'DUPLICATE_COMMIT', error: `Verifier ${vId} đã commit trước đó.` };
    }
    s.commits.set(vId, { commit_hash: hash, at: nowMs });
    return { ok: true, task_id: s.task_id, verifier_id: vId, totalCommits: s.commits.size };
  }

  reveal({ task_id, verifier_id, verdictObj, salt, verifierPublicKey, nowMs = this.clock() } = {}) {
    const s = this.sessions.get(String(task_id || ''));
    if (!s) return { ok: false, code: 'SESSION_NOT_FOUND', error: 'Không tìm thấy phiên commit-reveal.' };
    if (nowMs > s.revealDeadlineMs) {
      return { ok: false, code: 'REVEAL_DEADLINE_PASSED', error: 'Đã quá hạn reveal verdict.' };
    }
    const vId = String(verifier_id || '').trim();
    const committed = s.commits.get(vId);
    if (!committed) {
      return { ok: false, code: 'NO_PRIOR_COMMIT', error: `Verifier ${vId} chưa commit trước khi reveal.` };
    }
    const check = validateSignedVerdict(verdictObj, {
      expectedTaskId: s.task_id,
      expectedOutputHash: s.output_hash,
      verifierPublicKey
    });
    if (!check.ok) return check;

    const recomputed = computeVerdictCommitHash({
      task_id: s.task_id,
      output_hash: s.output_hash,
      verdict: check.verdict,
      salt
    });
    if (recomputed !== committed.commit_hash) {
      return { ok: false, code: 'COMMIT_HASH_MISMATCH', error: 'Hash khi reveal không khớp commit trước đó.' };
    }
    s.reveals.set(vId, { verdictObj, verdict: check.verdict, at: nowMs });
    return { ok: true, task_id: s.task_id, verifier_id: vId, verdict: check.verdict, totalReveals: s.reveals.size };
  }

  getConsensus(taskId) {
    const s = this.sessions.get(String(taskId || ''));
    if (!s) return { ok: false, code: 'SESSION_NOT_FOUND', error: 'Không tìm thấy phiên commit-reveal.' };
    if (s.reveals.size < s.minVerifiers) {
      return {
        ok: true,
        settled: false,
        status: 'PENDING',
        reveals: s.reveals.size,
        required: s.minVerifiers
      };
    }
    const counts = { PASS: 0, FAIL: 0, ABSTAIN: 0 };
    for (const r of s.reveals.values()) {
      counts[r.verdict] = (counts[r.verdict] || 0) + 1;
    }
    let status = 'DISPUTED';
    if (counts.PASS > counts.FAIL && counts.PASS >= Math.ceil(s.reveals.size / 2) + (s.reveals.size % 2 === 0 ? 1 : 0)) {
      status = 'PASS';
    } else if (counts.FAIL > counts.PASS && counts.FAIL >= Math.ceil(s.reveals.size / 2) + (s.reveals.size % 2 === 0 ? 1 : 0)) {
      status = 'FAIL';
    } else if (counts.PASS === s.reveals.size) {
      status = 'PASS';
    } else if (counts.FAIL === s.reveals.size) {
      status = 'FAIL';
    }
    return { ok: true, settled: true, status, counts, reveals: s.reveals.size, required: s.minVerifiers };
  }
}
