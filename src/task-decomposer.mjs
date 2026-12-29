// Task decomposer + parallel map-reduce.
//
// Large requests (multi-file audits, several bullet points, long multi-paragraph
// briefs) are split into independent parts, each part runs on an available
// swarm node at the same time, and the lead AI (or a deterministic joiner)
// combines the partial answers.
//
// The splitter is heuristic and synchronous on purpose: it must never depend on
// an LLM call, otherwise a broken planner would break the feature it is meant to
// rescue. An LLM planner still runs first in the normal swarm flow; this path is
// the fallback/accelerator behind TUNLINK_MAP_REDUCE=1.

import { ZeroLeakSlotManager } from './slot-manager.mjs';
import {
  extractCleanSubtaskTitle,
  isDegenerateSubtaskText,
  stripMarkdownForLength,
  isRuleSectionHeading,
  isStructuredAuditOrSpecPrompt,
  shouldAutoFanOut
} from './swarm-stability-guards.mjs';

const RULE_BULLET_RE = /^\*{0,2}(?:CHỈ ĐỌC|KHÔNG ĐƯỢC|TUYỆT ĐỐI|BẮT BUỘC|LƯU Ý)\b/i;

function extractNonRuleBullets(text = '') {
  const out = [];
  let inRuleSection = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) {
      inRuleSection = isRuleSectionHeading(trimmed);
      continue;
    }
    const m = trimmed.match(BULLET_RE);
    if (!m || !m[1]) continue;
    if (inRuleSection || RULE_BULLET_RE.test(m[1].trim())) continue;
    out.push(m[1]);
  }
  return out;
}

function envFlag(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return !/^(0|false|off|no)$/i.test(String(raw).trim());
}

function envInt(name, fallback, min, max) {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

export const POUW_MAX_FANOUT = 5;
export const POUW_MAX_DEPTH = 2;

export function isMapReduceEnabled() {
  return envFlag('TUNLINK_MAP_REDUCE', true);
}

export function mapReduceMaxParts() {
  return envInt('TUNLINK_MAP_REDUCE_MAX_PARTS', 4, 2, 8);
}

export function mapReduceConcurrency() {
  return envInt('TUNLINK_MAP_REDUCE_CONCURRENCY', 4, 1, 12);
}

const FILE_PATH_RE = /(?:^|[\s`"'(])([\w./-]+\.(?:mjs|js|ts|tsx|jsx|json|py|md|css|scss|html|yml|yaml|sh|bat|ps1|toml|ini|sql))\b/g;
const BULLET_RE = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/;

function unique(items) {
  return [...new Set(items.map((x) => String(x || '').trim()).filter(Boolean))];
}

export function extractMentionedFiles(instruction = '') {
  const text = String(instruction || '');
  const found = [];
  let m;
  FILE_PATH_RE.lastIndex = 0;
  while ((m = FILE_PATH_RE.exec(text)) !== null) {
    if (m[1]) found.push(m[1]);
  }
  return unique(found);
}

export function classifyPartWeight(text = '') {
  const lower = String(text || '').toLowerCase();
  if (/(kiến trúc|architecture|refactor|multi-file|nhiều file|toàn bộ|tối ưu sâu|debug phức tạp|thuật toán|algorithm|backend|database|security|bảo mật)/i.test(lower)) {
    return 'heavy';
  }
  if (/(tóm tắt|summary|review|kiểm tra|ghi chú|docs?|readme|test|unit test|format|css|html|ui|label|dịch|translate|boilerplate|checklist|liệt kê|so sánh ngắn|góp ý)/i.test(lower)) {
    return 'light';
  }
  return lower.length >= 280 ? 'heavy' : 'light';
}

export function isDecomposable(instruction = '', { minChars = 700, minParts = 2, multiNode = false, explicitParallel = false } = {}) {
  const text = String(instruction || '').trim();
  const effectiveMinChars = multiNode ? Math.min(minChars, 180) : minChars;
  if (text.length < effectiveMinChars) return false;
  if (isStructuredAuditOrSpecPrompt(text)) return false;
  const rawBullets = extractNonRuleBullets(text);
  const bullets = rawBullets.filter((b) => {
    const stripped = stripMarkdownForLength(b);
    return stripped.length >= 20 && !isDegenerateSubtaskText(b, { minRealChars: 20 });
  }).length;
  if (!explicitParallel && !multiNode && bullets < minParts && !shouldAutoFanOut(text, { explicitFanOut: explicitParallel })) return false;
  const paragraphs = text.split(/\n\s*\n+/).filter((p) => stripMarkdownForLength(p).length >= 40).length;
  const files = extractMentionedFiles(text).length;
  const sentences = (text.match(/[.!?;](?:\s|$)/g) || []).length;
  const hasMultiClause = multiNode && /(?:^|[\s,.;])(đồng thời|ngoài ra|cũng như|sau đó|song song|alongside|meanwhile|additionally)(?:$|[\s,.;])/i.test(text);
  return bullets >= minParts || paragraphs >= minParts || files >= minParts || sentences >= (multiNode ? 3 : 6) || hasMultiClause;
}

function contextHeader(instruction = '', maxChars = 500) {
  const clean = String(instruction || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}…`;
}

function buildPart(index, total, title, body, context) {
  return {
    id: `map-${index + 1}`,
    title: String(title || `Phần ${index + 1}`).slice(0, 120),
    role: 'map',
    weight: classifyPartWeight(body),
    instruction: [
      `Bạn đang xử lý PHẦN ${index + 1}/${total} của một yêu cầu lớn.`,
      'Chỉ trả lời đúng phần này, ngắn gọn và đầy đủ; không nhắc lại toàn bộ yêu cầu.',
      context ? `Bối cảnh chung: ${context}` : '',
      'Nội dung phần này:',
      String(body || '').trim()
    ].filter(Boolean).join('\n\n')
  };
}

export function splitInstruction(instruction = '', { maxParts = 4, provenance = null, explicitParallel = false } = {}) {
  const text = String(instruction || '').trim();
  if (!text || isStructuredAuditOrSpecPrompt(text)) return [];
  const rawLimit = provenance ? Math.min(POUW_MAX_FANOUT, Number(maxParts) || POUW_MAX_FANOUT) : (Number(maxParts) || 4);
  const limit = Math.max(2, Math.min(provenance ? POUW_MAX_FANOUT : 8, rawLimit));
  const nextDepth = provenance ? Number(provenance.depth || 0) + 1 : 0;
  if (provenance && nextDepth > Math.min(POUW_MAX_DEPTH, Number(provenance.max_depth ?? POUW_MAX_DEPTH))) {
    return [];
  }
  const context = contextHeader(text);
  const bullets = extractNonRuleBullets(text)
    .filter((b) => b && !isDegenerateSubtaskText(b, { minRealChars: 40 }));

  let bodies = [];
  let titles = [];

  if (bullets.length >= 2) {
    const groups = Math.min(limit, bullets.length);
    const buckets = Array.from({ length: groups }, () => []);
    bullets.forEach((b, i) => buckets[i % groups].push(b));
    bodies = buckets.map((b) => b.map((x) => `- ${x}`).join('\n'));
    titles = buckets.map((b, i) => extractCleanSubtaskTitle(String(b[0] || ''), `Phần ${i + 1}`));
  } else {
    const files = extractMentionedFiles(text);
    if (files.length >= 2) {
      bodies = files.slice(0, limit).map((f) => `Tập trung phân tích / sửa file \`${f}\` trong bối cảnh yêu cầu chung. Nêu rõ thay đổi cần làm cho file này.`);
      titles = files.slice(0, limit);
    } else {
      const paragraphs = text.split(/\n\s*\n+/).map((p) => p.trim()).filter((p) => !isDegenerateSubtaskText(p, { minRealChars: 40 }));
      if (paragraphs.length >= 2) {
        const groups = Math.min(limit, paragraphs.length);
        bodies = Array.from({ length: groups }, () => []);
        paragraphs.forEach((p, i) => bodies[i % groups].push(p));
        bodies = bodies.map((g) => g.join('\n\n'));
        titles = bodies.map((b, i) => extractCleanSubtaskTitle(b, `Nhóm nội dung ${i + 1}`));
      } else {
        const clauses = text
          .split(/(?:;\s+|(?:\s*,\s*|\s+)(?:đồng thời|ngoài ra|cũng như|alongside|meanwhile|additionally)\s+|(?<=[.!?])\s+)/i)
          .map((s) => s.trim())
          .filter((s) => !isDegenerateSubtaskText(s, { minRealChars: 40 }));
        if (clauses.length >= 2) {
          const groups = Math.min(limit, clauses.length);
          bodies = Array.from({ length: groups }, () => []);
          clauses.forEach((s, i) => bodies[i % groups].push(s));
          bodies = bodies.map((g) => g.join(' '));
          titles = bodies.map((b, i) => extractCleanSubtaskTitle(b, `Đoạn suy luận ${i + 1}`));
        }
      }
    }
  }

  const validPairs = bodies
    .map((b, i) => ({ body: String(b || '').trim(), title: titles[i] }))
    .filter(({ body }) => body && !isDegenerateSubtaskText(body, { minRealChars: 40 }));
  bodies = validPairs.map((p) => p.body);
  titles = validPairs.map((p) => p.title);
  if (bodies.length < 2) return [];
  const parts = bodies.map((body, i) => buildPart(i, bodies.length, titles[i], body, context));
  if (!provenance) return parts;
  const parentPool = Math.max(0, Math.floor(Number(provenance.remaining_reward ?? provenance.reward_pool ?? 0)));
  const perPartReward = parentPool > 0 ? Math.floor(parentPool / parts.length) : 0;
  return parts.map((p) => ({
    ...p,
    provenance: {
      root_task_id: String(provenance.root_task_id || provenance.task_id || ''),
      parent_id: String(provenance.task_id || ''),
      origin_type: 'AGENT_INTERNAL',
      owner_id: String(provenance.owner_id || ''),
      depth: nextDepth,
      max_depth: Math.min(POUW_MAX_DEPTH, Number(provenance.max_depth ?? POUW_MAX_DEPTH)),
      max_fanout: Math.min(POUW_MAX_FANOUT, Number(provenance.max_fanout ?? POUW_MAX_FANOUT)),
      reward_pool: 0,
      allocated_reward: perPartReward
    }
  }));
}

export function decomposeTask(instruction = '', { maxParts = mapReduceMaxParts(), minChars = 700, multiNode = false, provenance = null, explicitParallel = false } = {}) {
  if (provenance) {
    const nextDepth = Number(provenance.depth || 0) + 1;
    const maxDepth = Math.min(POUW_MAX_DEPTH, Number(provenance.max_depth ?? POUW_MAX_DEPTH));
    if (nextDepth > maxDepth) {
      return {
        enabled: isMapReduceEnabled(),
        parts: [],
        blocked: true,
        code: 'MAX_DEPTH_EXCEEDED',
        reason: `Không thể chia nhỏ: depth (${nextDepth}) vượt quá max_depth (${maxDepth}).`
      };
    }
  }
  if (isStructuredAuditOrSpecPrompt(instruction)) {
    return { enabled: isMapReduceEnabled(), parts: [], reason: 'Prompt là spec/audit có cấu trúc — chạy luồng single-lead bền bỉ thay vì fan-out.' };
  }
  if (!isDecomposable(instruction, { minChars, multiNode, explicitParallel })) {
    return { enabled: isMapReduceEnabled(), parts: [], reason: 'Yêu cầu ngắn hoặc không yêu cầu chạy song song rõ ràng.' };
  }
  const effectiveMax = provenance ? Math.min(POUW_MAX_FANOUT, maxParts) : maxParts;
  const parts = splitInstruction(instruction, { maxParts: effectiveMax, provenance, explicitParallel });
  return {
    enabled: isMapReduceEnabled(),
    parts,
    reason: parts.length >= 2
      ? `Chia thành ${parts.length} phần độc lập để chạy song song.`
      : 'Không tách được phần độc lập.'
  };
}

function withTimeout(promise, timeoutMs, message) {
  if (!(Number(timeoutMs) > 0)) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message);
      err.code = 'MAP_TIMEOUT';
      reject(err);
    }, Number(timeoutMs));
    if (typeof timer?.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function runMapReduce({
  tasks = [],
  runTask,
  synthesize = null,
  concurrency = mapReduceConcurrency(),
  taskTimeoutMs = 180000,
  totalTimeoutMs = 0,
  signal = null,
  onProgress = null,
  slotName = 'map-reduce'
} = {}) {
  const list = Array.isArray(tasks) ? tasks.filter((t) => t && typeof t === 'object') : [];
  if (typeof runTask !== 'function') throw new Error('runMapReduce cần hàm runTask.');
  const startedAt = Date.now();
  const slots = new ZeroLeakSlotManager({
    limit: Math.max(1, Math.min(12, Number(concurrency) || 4)),
    name: slotName,
    leaseTimeoutMs: Math.max(30000, Number(taskTimeoutMs) * 2 || 180000),
    orphanSweepIntervalMs: 5000,
    onOrphan: ({ id, owner }) => {
      try {
        onProgress?.({ type: 'orphan', id, owner });
      } catch {}
    }
  });

  const runOne = async (task, index) => {
    const t0 = Date.now();
    const taskCtrl = new AbortController();
    const onParentAbort = () => taskCtrl.abort(signal?.reason || new Error('ABORTED'));
    if (signal) {
      if (signal.aborted) taskCtrl.abort(signal.reason || new Error('ABORTED'));
      else signal.addEventListener('abort', onParentAbort, { once: true });
    }
    let abortTimer = null;
    if (Number(taskTimeoutMs) > 0) {
      abortTimer = setTimeout(() => {
        const tErr = new Error(`Phần "${task.title || task.id}" quá thời gian ${taskTimeoutMs}ms.`);
        tErr.code = 'MAP_TIMEOUT';
        taskCtrl.abort(tErr);
      }, Number(taskTimeoutMs));
    }
    try {
      const rawOut = await slots.run(
        () => withTimeout(
          Promise.resolve().then(() => runTask(task, index, { signal: taskCtrl.signal })),
          taskTimeoutMs,
          `Phần "${task.title || task.id}" quá thời gian ${taskTimeoutMs}ms.`
        ),
        { timeoutMs: taskTimeoutMs + 1500, owner: task.id || `part-${index + 1}` }
      );
      const isObj = rawOut && typeof rawOut === 'object';
      const output = isObj ? String(rawOut.output ?? '') : String(rawOut ?? '');
      const failoverTrail = isObj ? String(rawOut.failoverTrail || '') : '';
      const item = {
        task,
        index,
        ok: true,
        output,
        ...(failoverTrail ? { failoverTrail } : {}),
        ...(isObj && rawOut.nodeName ? { nodeName: rawOut.nodeName } : {}),
        ...(isObj && rawOut.engine ? { engine: rawOut.engine } : {}),
        ...(isObj && rawOut.model ? { model: rawOut.model } : {}),
        durationMs: Math.max(1, Date.now() - t0)
      };
      try { onProgress?.({ type: 'done', ...item }); } catch {}
      return item;
    } catch (err) {
      const failoverTrail = String(err?.failoverTrail || (Array.isArray(err?.failoverSteps) ? err.failoverSteps.join(' → ') : '') || '');
      const item = {
        task,
        index,
        ok: false,
        output: '',
        error: String(err?.message || err).slice(0, 300),
        ...(failoverTrail ? { failoverTrail } : {}),
        durationMs: Math.max(1, Date.now() - t0)
      };
      try { onProgress?.({ type: 'failed', ...item }); } catch {}
      return item;
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  };

  const runner = Promise.all(list.map((task, index) => runOne(task, index)));
  let results;
  try {
    results = await (Number(totalTimeoutMs) > 0
      ? withTimeout(runner, totalTimeoutMs, `Map-reduce quá thời gian tổng ${totalTimeoutMs}ms.`)
      : runner);
  } finally {
    slots.stopCleaner();
  }

  results.sort((a, b) => a.index - b.index);
  const succeeded = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);

  let summary = '';
  let synthesisMode = 'join';
  if (succeeded.length > 0) {
    const joined = succeeded
      .map((r) => `### ${r.task.title || r.task.id}\n${String(r.output || '').trim()}`)
      .join('\n\n');
    if (typeof synthesize === 'function') {
      try {
        summary = String(await synthesize({ results: succeeded, failed, joined }) || '').trim();
        synthesisMode = 'synthesized';
      } catch (err) {
        summary = joined;
        synthesisMode = 'join-after-synthesis-error';
      }
    } else {
      summary = joined;
    }
  }

  return {
    ok: succeeded.length > 0,
    total: results.length,
    succeeded: succeeded.length,
    failed: failed.length,
    results,
    failures: failed.map((r) => ({ id: r.task?.id, title: r.task?.title, error: r.error, ...(r.failoverTrail ? { failoverTrail: r.failoverTrail } : {}) })),
    summary,
    synthesisMode,
    durationMs: Math.max(1, Date.now() - startedAt),
    slots: slots.stats
  };
}
