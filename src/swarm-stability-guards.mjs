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
const GIT_REPO_CMD_RE = /^git\s+(?!init\b|clone\b|help\b|--version\b|-v\b)[a-z]/i;
const PROJECT_CMD_RE = /^(?:node\s+(?:--test\b|--check\b|scripts\/|src\/|tests\/)|(?:npm|pnpm|yarn|npx)\b)/i;
const PROMISE_STUB_RE = /^\s*(?:đang phân bổ|đang thực hiện|đang tiến hành|đang chạy|đang kiểm tra|sẽ tiến hành)/iu;
const ACTION_INTENT_RE = /(?:^|[\s,.;:(])(chạy|kiểm tra|audit|sửa|test|quét|xác minh|verify|fix|debug|run|check|build|deploy|cài đặt|cập nhật)(?:$|[\s,.;:)?!])/iu;
const HOLLOW_ACK_REPLY_RE = /(đã tiếp nhận|đã nhận yêu cầu|đã lập kế hoạch|đang phân bổ|đang thực hiện|đang tiến hành|sẽ tiến hành|bắt đầu kiểm tra|sẽ chạy|sẽ kiểm tra|i have received|plan created|starting the audit)/iu;
const CONCRETE_EVIDENCE_RE = /(```|exit\s*=?\s*\d+|\bPASS\b|\bFAIL\b|Deep-Import Violations:|diff --git)/i;
export const ZERO_TOOL_NUDGE_PROMPT = 'BẠN VỪA TRẢ LỜI HỨA SUÔNG (0 tool call / 0 lệnh thực thi). TUYỆT ĐỐI KHÔNG chỉ nói "Đã tiếp nhận" hay "Đã lập kế hoạch". Hãy trả về NGAY JSON kế hoạch {"mode":"delegate","subtasks":[...]} hoặc gọi lệnh/tool thật để kiểm tra và trả kết quả thực tế.';

export function shouldNudgeZeroToolActionReply({ instruction = '', reply = '', toolCallCount = 0 } = {}) {
  if (Number(toolCallCount) > 0 || !ACTION_INTENT_RE.test(String(instruction || ''))) return false;
  const r = String(reply || '').trim();
  if (!r) return true;
  if (CONCRETE_EVIDENCE_RE.test(r)) return false;
  return HOLLOW_ACK_REPLY_RE.test(r);
}
const WEAK_MODEL_RE = /(?:^|[^0-9])(0\.5|1|1\.5|2|3|4)b(?:[^0-9a-z]|$)/i;
const STRONG_MODEL_RE = /(?:^|[^0-9])(7|8|9|12|14|20|22|24|27|30|32|35|70|72)b(?:[^0-9a-z]|$)/i;
const RULE_SECTION_KW_RE = /(nguyên tắc|quy tắc|ràng buộc|đầu ra|kiểm tra|bắt buộc|lưu ý|hạng mục|tiêu chí|quy trình|yêu cầu|phạm vi|bàn giao|rules?|constraints?|requirements?|outputs?|checklist|guidelines?|scope|deliverables?)/i;
const PARALLEL_INTENT_RE = /(chạy song song|fan-?out|chia đều.*máy|giao nhiều máy độc lập|tách thành.*subtask độc lập|run in parallel|parallel fan-?out)/i;
const AUDIT_SPEC_RE = /(tổng kiểm tra|read-only audit|chỉ đọc.*báo cáo|chỉ đọc.*kiểm tra|kiểm tra toàn bộ|phân tích tổng thể|quét lỗi toàn|báo cáo lỗi.*tổng|audit toàn bộ|chạy test cô lập và báo cáo)/i;
const FAKE_ALL_CLEAR_RE = /(hệ thống.*vận hành ổn định|không phát hiện lỗi|tất cả.*đều ổn|all systems? (?:are )?healthy|no issues? found)/i;

export function isRuleSectionHeading(line = '') {
  const s = String(line || '').trim();
  if (!s) return false;
  if (/^#{1,6}\s+/.test(s) || /^\*\*[^*\r\n]{2,90}\*\*:?$/.test(s)) return RULE_SECTION_KW_RE.test(s);
  return false;
}

export function hasExplicitParallelIntent(instruction = '') {
  return PARALLEL_INTENT_RE.test(String(instruction || ''));
}

export function isStructuredAuditOrSpecPrompt(instruction = '') {
  const text = String(instruction || '').trim();
  if (!text) return false;
  if (AUDIT_SPEC_RE.test(text)) return true;
  const lines = text.split(/\r?\n/);
  if (lines.some((l) => isRuleSectionHeading(l))) return true;
  const headings = lines.filter((l) => /^#{1,6}\s+/.test(l.trim())).length;
  const bullets = lines.filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l)).length;
  return headings >= 2 && bullets >= 1;
}

export function shouldAutoFanOut(instruction = '', { explicitFanOut = false } = {}) {
  if (isStructuredAuditOrSpecPrompt(instruction)) return false;
  if (explicitFanOut) return true;
  return hasExplicitParallelIntent(instruction);
}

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
  return (firstClause.replace(/\*\*|__|`/g, '').trim() || fallback).slice(0, 80);
}

export function isDegenerateSubtaskText(text = '', { minRealChars = 40 } = {}) {
  const raw = String(text || '').trim();
  if (!raw || (!raw.includes('\n') && HEADING_ONLY_RE.test(raw))) return true;
  const stripped = stripMarkdownForLength(raw);
  if (!stripped || BARE_IDENT_RE.test(stripped)) return true;
  return stripped.length < Math.max(1, Number(minRealChars) || 40);
}

export function normalizeFanOutSubtasks(rawPlan = [], originalInstruction = '', { minRealChars = 40, callerExplicit = false } = {}) {
  const valid = [];
  for (const item of (Array.isArray(rawPlan) ? rawPlan : [])) {
    if (!item || typeof item !== 'object') continue;
    const prompt = String(item.prompt || item.instruction || item.title || '').trim();
    const stripped = stripMarkdownForLength(prompt);
    if (!prompt || !stripped || BARE_IDENT_RE.test(stripped) || (!prompt.includes('\n') && HEADING_ONLY_RE.test(prompt))) continue;
    if ((!callerExplicit || !item.allowShort) && stripped.length < minRealChars) continue;
    const rawTitle = String(item.title || '').trim();
    const badTitle = !rawTitle || BARE_IDENT_RE.test(rawTitle) || HEADING_ONLY_RE.test(rawTitle);
    valid.push({ ...item, id: String(item.id || `s${valid.length + 1}`), title: extractCleanSubtaskTitle(badTitle ? prompt : rawTitle, `Subtask ${valid.length + 1}`), prompt });
  }
  const origTrimmed = String(originalInstruction || '').trim();
  if (valid.length < 2 && origTrimmed) {
    return {
      plan: [{ id: 's1', title: extractCleanSubtaskTitle(origTrimmed, 'Primary task'), weight: null, prompt: origTrimmed }],
      collapsedToSingle: true,
      reason: 'single-unified'
    };
  }
  return { plan: valid, collapsedToSingle: false, reason: valid.length >= 2 ? 'fan-out' : 'empty' };
}

function makeAbortError(message = 'Aborted while waiting in node queue') {
  return Object.assign(new Error(message), { name: 'AbortError', code: 'ABORT_ERR' });
}

export class NodeConcurrencyQueue {
  constructor() { this._buckets = new Map(); }
  _getBucket(nodeId, limit = 1) {
    const key = String(nodeId || '__default__').trim() || '__default__';
    const effLimit = Math.max(1, Math.floor(Number(limit) || 1));
    let bucket = this._buckets.get(key);
    if (!bucket) this._buckets.set(key, (bucket = { active: 0, limit: effLimit, queue: [] }));
    else bucket.limit = effLimit;
    return { key, bucket };
  }
  getActiveCount(nodeId) { return this._buckets.get(String(nodeId || '__default__').trim() || '__default__')?.active || 0; }
  getPendingCount(nodeId) { return this._buckets.get(String(nodeId || '__default__').trim() || '__default__')?.queue.length || 0; }
  async run(nodeId, limit = 1, fn, { signal = null } = {}) {
    if (signal?.aborted) throw makeAbortError();
    const { key, bucket } = this._getBucket(nodeId, limit);
    const enqueueAt = Date.now();
    if (bucket.active < bucket.limit) bucket.active += 1;
    else {
      await new Promise((resolve, reject) => {
        const entry = { resolve: () => { cleanup(); resolve(); }, reject: (e) => { cleanup(); reject(e); } };
        const onAbort = () => { const i = bucket.queue.indexOf(entry); if (i >= 0) bucket.queue.splice(i, 1); entry.reject(makeAbortError()); };
        const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        bucket.queue.push(entry);
      });
    }
    if (signal?.aborted) { bucket.active = Math.max(0, bucket.active - 1); this._drain(key); throw makeAbortError(); }
    const waitedMs = Math.max(0, Date.now() - enqueueAt);
    try { return await fn({ waitedMs }); } finally { bucket.active = Math.max(0, bucket.active - 1); this._drain(key); }
  }
  _drain(key) {
    const bucket = this._buckets.get(key);
    if (!bucket) return;
    while (bucket.active < bucket.limit && bucket.queue.length > 0) { bucket.active += 1; bucket.queue.shift().resolve(); }
    if (bucket.active === 0 && bucket.queue.length === 0) this._buckets.delete(key);
  }
}

export function findGitRepoRoot(dir = '') {
  if (!dir) return '';
  let cur;
  try { cur = path.resolve(String(dir)); } catch { return ''; }
  while (cur) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

function hasProjectContext(dir = '', cmd = '') {
  if (!dir) return false;
  try {
    if (!fs.existsSync(path.join(dir, 'package.json'))) return false;
    if (/(?:^|\s|["'])scripts\//.test(cmd) && !fs.existsSync(path.join(dir, 'scripts'))) return false;
    if (/(?:^|\s|["'])tests\//.test(cmd) && !fs.existsSync(path.join(dir, 'tests'))) return false;
    return true;
  } catch { return false; }
}

export function resolveEffectiveShellCwd(command = '', cwd = '', fallbackDirs = []) {
  const cmd = String(command || '').trim();
  const segs = cmd.split(/(?:&&|\|\||;)/).map((s) => s.trim()).filter(Boolean);
  const hasGitCmd = segs.some((s) => GIT_REPO_CMD_RE.test(s));
  const hasProjCmd = segs.some((s) => PROJECT_CMD_RE.test(s));
  const dirs = Array.isArray(fallbackDirs) ? fallbackDirs.filter(Boolean) : [];
  if (hasGitCmd && !(cwd && findGitRepoRoot(cwd))) {
    for (const cand of dirs) {
      const root = findGitRepoRoot(cand);
      if (root) return { cwd: root, redirected: true, originalCwd: cwd, reason: 'git-root' };
    }
  }
  if (hasProjCmd && !hasProjectContext(cwd, cmd)) {
    for (const cand of dirs) {
      if (hasProjectContext(cand, cmd)) return { cwd: path.resolve(cand), redirected: true, originalCwd: cwd, reason: 'project-root' };
    }
  }
  return { cwd, redirected: false };
}

export function validateAiShellCommand(command = '', cwd = '') {
  const cmd = String(command || '').trim();
  if (!cmd) return { ok: true };
  const placeholders = [];
  const seen = new Set();
  let m;
  PLACEHOLDER_TAG_RE.lastIndex = 0;
  while ((m = PLACEHOLDER_TAG_RE.exec(cmd)) !== null) {
    if (HTML_SAFE_TAGS.has(String(m[1] || '').toLowerCase())) continue;
    if ((m.index > 0 ? cmd[m.index - 1] : '') === '<' || (cmd[m.index + m[0].length] || '') === '<') continue;
    if (!seen.has(m[0])) { seen.add(m[0]); placeholders.push(m[0]); }
  }
  if (!/--format\b/i.test(cmd)) {
    MUSTACHE_PLACEHOLDER_RE.lastIndex = 0;
    while ((m = MUSTACHE_PLACEHOLDER_RE.exec(cmd)) !== null) {
      const tok = m[0].trim();
      if (!seen.has(tok)) { seen.add(tok); placeholders.push(tok); }
    }
  }
  if (placeholders.length > 0) {
    return { ok: false, code: 'SHELL_PLACEHOLDER_DETECTED', placeholders, reason: `🛡️ Đã chặn lệnh vì chứa placeholder chưa thay thế (${placeholders.join(', ')}). Hãy thay bằng giá trị thật rồi thử lại.` };
  }
  let effectiveDir = cwd ? path.resolve(String(cwd)) : '';
  for (const seg of cmd.split(/(?:&&|\|\||;)/).map((s) => s.trim()).filter(Boolean)) {
    const cdMatch = seg.match(CD_SEGMENT_RE);
    if (cdMatch) {
      const target = cdMatch[1] || cdMatch[2] || cdMatch[3] || '';
      if (target) effectiveDir = path.isAbsolute(target) ? target : path.resolve(effectiveDir || process.cwd(), target);
      continue;
    }
    if (GIT_REPO_CMD_RE.test(seg) && effectiveDir && !findGitRepoRoot(effectiveDir)) {
      return { ok: false, code: 'GIT_NOT_A_REPO', cwd: effectiveDir, reason: `🛡️ Thư mục "${effectiveDir}" không phải git repository (.git không tồn tại) — chặn chạy "${seg}" để tránh exit 128.` };
    }
    const npmMatch = seg.match(NPM_RUN_RE);
    if (!npmMatch) continue;
    const scriptName = String(npmMatch[1] || '').trim();
    if (!scriptName || scriptName.startsWith('-')) continue;
    const pkgPath = path.join(effectiveDir || process.cwd(), 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch { continue; }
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
  const models = [...(Array.isArray(node.models) ? node.models : []), node.activeModel || '']
    .map((x) => String(typeof x === 'string' ? x : x?.name || x?.model || '').toLowerCase()).filter(Boolean);
  if (models.length === 0) return vramGb < minHeavyVramGb;
  return !models.some((x) => STRONG_MODEL_RE.test(x)) && models.every((x) => WEAK_MODEL_RE.test(x));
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
      || Boolean(n.strataAvailable || n.basaltAvailable || n.magnitudeAvailable);
    if (!hasLocal || (typeof isBreakerOpen === 'function' && isBreakerOpen(n.nodeId))) continue;
    const vramGb = Number(n.vramGb ?? n.gpu?.vramGb ?? 0) || 0;
    const inFlight = activeWorkByNode instanceof Map
      ? (activeWorkByNode.get(n.nodeId)?.size ?? (Number(activeWorkByNode.get(n.nodeId)) || 0))
      : 0;
    const busy = Boolean(n.busy || inFlight > 0);
    const isWeak = isNodeWeakModel(n, vramGb, minHeavyVramGb);
    const entry = { ...n, vramGb, inFlight, busy, isWeak };
    if (isWeak) { weakOnly.push(entry); if (!busy) idleWeak.push(entry); }
    else if (busy) busyStrong.push(entry);
    else idleStrong.push(entry);
  }
  const byPower = (a, b) => (b.vramGb - a.vramGb) || (a.inFlight - b.inFlight) || (Number(b.ramGb || 0) - Number(a.ramGb || 0));
  idleStrong.sort(byPower); busyStrong.sort(byPower); idleWeak.sort(byPower); weakOnly.sort(byPower);
  const busyWeak = weakOnly.filter((x) => x.busy);
  const ordered = String(taskWeight || 'heavy').toLowerCase() === 'heavy'
    ? [...idleStrong, ...busyStrong, ...idleWeak, ...busyWeak]
    : [...idleStrong, ...idleWeak, ...busyStrong, ...busyWeak];
  return { ordered, idleCapable: [...idleStrong, ...idleWeak], busyStrong, weakOnly };
}

export function enforceHonestPartialFailureSummary({ summary = '', failedParts = [], failedCommands = [], totalParts = 0 } = {}) {
  const parts = Array.isArray(failedParts) ? failedParts.filter(Boolean) : [];
  const cmds = Array.isArray(failedCommands) ? failedCommands.filter(Boolean) : [];
  if (parts.length === 0 && cmds.length === 0) return { status: 'done', summary, enforced: false };
  const head = `⚠️ **PARTIAL_FAILURE** (${parts.length}${totalParts > 0 ? `/${totalParts}` : ''} phần lỗi${cmds.length > 0 ? `, ${cmds.length} lệnh tool lỗi` : ''} — KHÔNG kết luận hệ thống ổn định):`;
  const lines = [head];
  for (const p of parts) {
    const trail = p.failoverTrail ? ` [${p.failoverTrail}]` : '';
    lines.push(`- **${p.title || p.id || 'subtask'}**: ${String(p.error || 'failed').slice(0, 220)}${trail}`);
  }
  for (const c of cmds) {
    const rawOut = String(c.error || c.output || '').trim();
    const tail = rawOut ? rawOut.split(/\r?\n/).filter((l) => l.trim()).slice(-12).join('\n').slice(-1200) : '(không có output)';
    lines.push(`- Lệnh \`${c.command || ''}\` *(exit ${c.exitCode ?? '?'})*:\n\`\`\`\n${tail}\n\`\`\``);
  }
  const filteredLines = String(summary || '').split(/\r?\n/).filter((l) => !FAKE_ALL_CLEAR_RE.test(l));
  const nonStubLines = cmds.length > 0 ? filteredLines.filter((l) => !PROMISE_STUB_RE.test(l)) : filteredLines;
  const cleaned = nonStubLines.join('\n').trim();
  return { status: 'partial_failure', summary: [lines.join('\n'), cleaned].filter(Boolean).join('\n\n'), enforced: true };
}

const SYNTHESIS_RE = /(tổng hợp|dán nguyên văn|báo cáo kết quả|kết luận cuối|synthesize|summarize)/iu;
const VERBATIM_RE = /(dán nguyên văn|nguyên văn|verbatim|raw output)/iu;

export function isShellExecutionSubtask(sub = {}) {
  return String(sub?.engine || '').trim().toLowerCase() === 'shell' || sub?.subtaskType === 'shell_command';
}

export function isPureSynthesisSubtask(sub = {}, upstreamSubs = []) {
  if (isShellExecutionSubtask(sub) || (Array.isArray(sub?.targetFiles) && sub.targetFiles.length > 0)) return false;
  if (!Array.isArray(upstreamSubs) || upstreamSubs.length === 0) return false;
  return SYNTHESIS_RE.test(`${sub?.title || ''} ${sub?.instruction || ''}`);
}

export function isVerbatimShellSynthesis(sub = {}, upstreamSubs = []) {
  return isPureSynthesisSubtask(sub, upstreamSubs)
    && upstreamSubs.every((u) => isShellExecutionSubtask(u))
    && VERBATIM_RE.test(`${sub?.title || ''} ${sub?.instruction || ''}`);
}

export function buildVerbatimShellSynthesis(upstreamSubs = []) {
  return (Array.isArray(upstreamSubs) ? upstreamSubs : []).map((u) => {
    const icon = u?.status === 'error' ? '❌' : (u?.status === 'warning' ? '⚠️' : '✅');
    const cmds = Array.isArray(u?.commandOutputs) && u.commandOutputs.length > 0
      ? u.commandOutputs.map((c) => `**Lệnh:** \`${c.command}\` *(exit ${c.exitCode})*\n\`\`\`\n${String(c.output || '(Không có output)').slice(0, 4000)}\n\`\`\``).join('\n\n')
      : String(u?.output || '(Không có output)').trim();
    return `### ${icon} ${u?.title || u?.id || 'Shell'} (*${u?.targetNodeName || u?.nodeName || 'host'}*)\n${cmds}`;
  }).join('\n\n');
}

export function formatFailoverTrail(steps = []) {
  const clean = [];
  for (const raw of (Array.isArray(steps) ? steps : [])) {
    const s = String(raw || '').trim();
    if (s && clean[clean.length - 1] !== s) clean.push(s);
  }
  return clean.join(' → ');
}
