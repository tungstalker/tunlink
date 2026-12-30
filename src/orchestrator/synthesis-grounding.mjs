/**
 * Orchestrator Synthesis Grounding, Hard Fail Gate & Hub Live Telemetry Snapshot.
 * Layer 2 `orchestrator` domain: pure ESM, zero cross-domain imports, zero npm deps.
 */

export const SYSTEM_TOOL_AND_SYNTHESIS_TEMPERATURE = 0.1;

export const FAILED_OR_INTERRUPTED_STATUSES = new Set([
  'error', 'failed', 'interrupted', 'cancelled', 'canceled', 'aborted', 'timeout', 'timed_out'
]);

export const FINISHED_OR_INTERRUPTED_UPSTREAM_STATUSES = new Set([
  'done', 'warning', 'error', 'failed', 'interrupted', 'cancelled', 'canceled', 'aborted', 'timeout', 'timed_out'
]);

const INTERRUPTED_ONLY_STATUSES = new Set([
  'interrupted', 'cancelled', 'canceled', 'aborted', 'timeout', 'timed_out'
]);

const INTERRUPTED_CODE_RE = /ABORT|CANCEL|INTERRUPT|TIMEOUT/i;
const PLACEHOLDER_OUTPUT_SET = new Set(['(hoàn tất)', '(không có output)', '(empty)', '']);
const SYNTHESIS_REPORT_RE = /(tổng hợp|dán nguyên văn|báo cáo|kết luận|tổng kết|phân tích kết quả|synthesize|summarize|summary|report)/iu;
const SYSTEM_OR_SWARM_STATUS_RE = /(?:trạng\s*thái\s*(?:máy|swarm|hệ\s*thống|node|các\s*máy|gpu|vram|ram|ổ\s*đĩa|disk)|kiểm\s*tra\s*(?:máy|swarm|cấu\s*hình|phần\s*cứng|thiết\s*bị|hệ\s*thống|tài\s*nguyên|gpu|vram|ram|cpu|ổ\s*đĩa|disk|nhiệt\s*độ|model\s*đang\s*nạp)|thông\s*số\s*(?:máy|thiết\s*bị|phần\s*cứng|node|hệ\s*thống|gpu|ram|cpu)|cấu\s*hình\s*(?:máy|thiết\s*bị|phần\s*cứng|node|gpu|ram|cpu)|máy\s*nào\s*(?:đang|có|online|rảnh|bận)|node\s*nào\s*(?:đang|có|online|rảnh|bận)|model\s*đang\s*nạp|swarm\s*status|system\s*status|node\s*status|check\s+(?:gpu|vram|ram|cpu|disk|nodes?|machines?|swarm|telemetry|health|specs?|hardware)|hardware\s+specs?|live\s+telemetry)/i;
const XML_CLOSE_TAG_RE = /<\/(verified_tool_output|live_telemetry_snapshot|subtask|command|stdout|stderr|error)>/gi;

export const STRICT_EVIDENCE_SYNTHESIS_SYSTEM_PROMPT = [
  'Bạn là AI tổng hợp báo cáo hệ thống TunLink hoạt động ở chế độ STRICT EVIDENCE GROUNDING.',
  'QUY TẮC BẮT BUỘC:',
  '1. CHỈ được trích dẫn dữ kiện, con số, tên model, dung lượng, trạng thái có mặt trực tiếp trong thẻ <verified_tool_output> (và <live_telemetry_snapshot> nếu có).',
  '2. TUYỆT ĐỐI CẤM suy đoán, ước lượng hoặc tự bịa bất kỳ thông số thiết bị nào (CPU, RAM, GPU, VRAM, ổ đĩa, nhiệt độ, IP, hệ điều hành, model, version, dịch vụ) khi dữ liệu bị thiếu, rỗng, FAILED hoặc INTERRUPTED.',
  '3. Với mỗi subtask có status="FAILED", status="INTERRUPTED" hoặc <stdout> rỗng, PHẢI nêu đúng status, exitCode và stderr; với thông số không thu được dữ liệu phải ghi rõ: "Không có dữ liệu / không thể xác minh".',
  '4. TUYỆT ĐỐI KHÔNG kết luận "hệ thống ổn định", "không phát hiện lỗi" hoặc "hoàn thành toàn bộ" khi có bất kỳ subtask nào bị lỗi, bị gián đoạn hoặc stdout rỗng.'
].join('\n');

function escapeXmlAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlBody(value, maxLen = 4000) {
  const raw = String(value ?? '');
  const trimmed = raw.length > maxLen ? `${raw.slice(0, maxLen)}\n...(truncated ${raw.length - maxLen} chars)` : raw;
  return trimmed.replace(XML_CLOSE_TAG_RE, '<\\/$1>');
}

function isShellSubtaskLike(sub = {}) {
  const eng = String(sub?.engine || '').trim().toLowerCase();
  return eng === 'shell' || sub?.subtaskType === 'shell_command';
}

export function normalizeSubtaskEvidenceStatus(sub = {}) {
  const st = String(sub?.status || '').trim().toLowerCase();
  const errCode = String(sub?.errorCode || '').trim();
  if (
    INTERRUPTED_ONLY_STATUSES.has(st)
    || Boolean(sub?.interrupted || sub?.interruptedByRestart || sub?.aborted || sub?.timedOut)
    || (errCode && INTERRUPTED_CODE_RE.test(errCode))
  ) {
    return 'INTERRUPTED';
  }
  if (st === 'error' || st === 'failed' || sub?.ok === false) return 'FAILED';
  if (st === 'warning') return 'WARNING';
  return 'DONE';
}

export function extractSubtaskEvidence(sub = {}) {
  const id = String(sub?.id || 'sub-?').trim();
  const title = String(sub?.title || id).trim();
  const nodeName = String(sub?.targetNodeName || sub?.nodeName || 'unknown').trim();
  const engine = String(sub?.engine || '').trim();
  const model = String(sub?.model || '').trim();
  const status = normalizeSubtaskEvidenceStatus(sub);
  const isFailedOrInterrupted = status === 'FAILED' || status === 'INTERRUPTED';
  const rawCmdOutputs = Array.isArray(sub?.commandOutputs) ? sub.commandOutputs.filter(Boolean) : [];
  const isShell = isShellSubtaskLike(sub);

  let exitCode = typeof sub?.exitCode === 'number' && Number.isFinite(sub.exitCode) ? sub.exitCode : null;
  if (exitCode === null && rawCmdOutputs.length > 0) {
    for (let i = rawCmdOutputs.length - 1; i >= 0; i -= 1) {
      if (typeof rawCmdOutputs[i]?.exitCode === 'number' && Number.isFinite(rawCmdOutputs[i].exitCode)) {
        exitCode = rawCmdOutputs[i].exitCode;
        break;
      }
    }
  }
  if (exitCode === null) exitCode = isFailedOrInterrupted ? 1 : 0;

  const commands = rawCmdOutputs.length > 0
    ? rawCmdOutputs.map((c) => String(c.command || sub?.command || '').trim()).filter(Boolean)
    : (sub?.command ? [String(sub.command).trim()] : []);

  let stdout = '';
  if (rawCmdOutputs.length > 0) {
    stdout = rawCmdOutputs
      .map((c) => {
        if (typeof c.stdout === 'string' && c.stdout.trim()) return c.stdout;
        if (c.stdout === undefined && !c.stderr && Number(c.exitCode) === 0 && typeof c.output === 'string') return c.output;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  } else if (typeof sub?.stdout === 'string') {
    stdout = sub.stdout;
  } else if (!isShell && !isFailedOrInterrupted && typeof sub?.output === 'string') {
    const cleaned = sub.output.trim();
    if (!PLACEHOLDER_OUTPUT_SET.has(cleaned.toLowerCase())) stdout = sub.output;
  }

  let stderr = '';
  if (rawCmdOutputs.length > 0) {
    stderr = rawCmdOutputs
      .map((c) => (typeof c.stderr === 'string' ? c.stderr : ''))
      .filter((s) => s.trim())
      .join('\n');
  }
  if (!stderr && typeof sub?.stderr === 'string') stderr = sub.stderr;
  if (!stderr && isFailedOrInterrupted) stderr = String(sub?.error || sub?.selfHealSummary || '').trim();

  const error = String(sub?.error || sub?.selfHealSummary || '').trim();
  const hasUsableStdout = !isFailedOrInterrupted && String(stdout || '').trim().length > 0;

  return {
    id,
    title,
    nodeName,
    engine,
    model,
    status,
    isFailedOrInterrupted,
    commands,
    exitCode,
    stdout: String(stdout || ''),
    stderr: String(stderr || ''),
    error,
    hasUsableStdout
  };
}

export function isSynthesisReportingSubtask(sub = {}, upstreamSubs = []) {
  if (isShellSubtaskLike(sub)) return false;
  if (Array.isArray(sub?.targetFiles) && sub.targetFiles.length > 0) return false;
  if (!Array.isArray(upstreamSubs) || upstreamSubs.length === 0) return false;
  return SYNTHESIS_REPORT_RE.test(`${sub?.title || ''} ${sub?.instruction || ''}`);
}

export function evaluateSynthesisHardFailGate(upstreamSubs = [], { instruction = '' } = {}) {
  const list = Array.isArray(upstreamSubs) ? upstreamSubs.filter(Boolean) : [];
  const evidences = list.map((u) => extractSubtaskEvidence(u));
  const usableCount = evidences.filter((e) => e.hasUsableStdout).length;
  const failedCount = evidences.filter((e) => e.isFailedOrInterrupted).length;
  const emptyStdoutCount = evidences.filter((e) => !e.isFailedOrInterrupted && !e.hasUsableStdout).length;

  if (evidences.length === 0 || usableCount > 0) {
    return { blocked: false, code: '', reason: '', report: '', evidences, usableCount, failedCount, emptyStdoutCount };
  }

  const reason = `Toàn bộ ${evidences.length} subtask lấy dữ liệu đều FAILED/INTERRUPTED (${failedCount}) hoặc stdout rỗng (${emptyStdoutCount}) — bỏ qua bước LLM synthesis để tránh bịa thông số.`;
  const lines = [
    '❌ **HARD FAIL GATE — Đã bỏ qua bước tổng hợp AI (không bịa thông số thiết bị)**',
    '',
    `0/${evidences.length} subtask thu thập dữ liệu trả về stdout hợp lệ (${failedCount} FAILED/INTERRUPTED, ${emptyStdoutCount} stdout rỗng). Hệ thống KHÔNG gọi LLM synthesis và trả thẳng lỗi thực tế:`,
    ''
  ];

  for (const ev of evidences) {
    const labelStatus = ev.isFailedOrInterrupted ? ev.status : 'EMPTY_STDOUT';
    const workerTag = `${ev.nodeName} • ${ev.model || ev.engine || 'unknown'}`;
    const cmdLine = ev.commands.length > 0 ? `\n  - command: \`${ev.commands.join(' && ').slice(0, 300)}\`` : '';
    const errText = (ev.stderr || ev.error || '').trim();
    const stderrDisplay = errText ? errText.slice(0, 1200) : '(rỗng)';
    const rawStdout = ev.stdout.trim();
    const stdoutDisplay = rawStdout ? rawStdout.slice(0, 400) : '(rỗng)';
    lines.push(
      `- **[${ev.id}] ${ev.title}** (*${workerTag}*) — status: \`${labelStatus}\` | exitCode: \`${ev.exitCode}\`${cmdLine}`,
      `  - stderr: \`${stderrDisplay.replace(/`/g, "'").replace(/\r?\n/g, ' | ')}\``,
      `  - stdout: \`${stdoutDisplay.replace(/`/g, "'").replace(/\r?\n/g, ' | ')}\``
    );
  }

  if (instruction) {
    lines.push('', `> Yêu cầu gốc: ${String(instruction).replace(/\s+/g, ' ').slice(0, 240)}`);
  }

  return {
    blocked: true,
    code: 'SYNTHESIS_HARD_FAIL_GATE',
    reason,
    report: lines.join('\n'),
    evidences,
    usableCount: 0,
    failedCount,
    emptyStdoutCount
  };
}

export function formatVerifiedToolOutputBlock(upstreamSubs = []) {
  const evidences = (Array.isArray(upstreamSubs) ? upstreamSubs : [])
    .filter(Boolean)
    .map((u) => extractSubtaskEvidence(u));

  const chunks = ['<verified_tool_output>'];
  for (const ev of evidences) {
    const attrs = [
      `id="${escapeXmlAttr(ev.id)}"`,
      `title="${escapeXmlAttr(ev.title)}"`,
      `node="${escapeXmlAttr(ev.nodeName)}"`,
      `engine="${escapeXmlAttr(ev.model ? `${ev.engine}:${ev.model}` : ev.engine || 'unknown')}"`,
      `status="${escapeXmlAttr(ev.status)}"`,
      `exitCode="${escapeXmlAttr(ev.exitCode)}"`
    ].join(' ');
    const stdoutText = ev.stdout.trim() ? escapeXmlBody(ev.stdout, 4000) : '(empty)';
    const stderrText = ev.stderr.trim() ? escapeXmlBody(ev.stderr, 4000) : '(empty)';
    const lines = [
      `  <subtask ${attrs}>`,
      ...(ev.commands.length > 0 ? [`    <command>${escapeXmlBody(ev.commands.join(' && '), 800)}</command>`] : []),
      `    <stdout>${stdoutText}</stdout>`,
      `    <stderr>${stderrText}</stderr>`
    ];
    if (ev.error && !ev.stderr.includes(ev.error)) {
      lines.push(`    <error>${escapeXmlBody(ev.error, 1200)}</error>`);
    }
    lines.push('  </subtask>');
    chunks.push(lines.join('\n'));
  }
  chunks.push('</verified_tool_output>');
  return chunks.join('\n');
}

export function buildStrictEvidenceSynthesisMessages({
  instruction = '',
  subInstruction = '',
  upstreamSubs = [],
  telemetrySnapshot = ''
} = {}) {
  const toolBlock = formatVerifiedToolOutputBlock(upstreamSubs);
  const userParts = [
    instruction ? `Yêu cầu gốc:\n${String(instruction).trim()}` : '',
    subInstruction && subInstruction.trim() !== instruction.trim()
      ? `Hướng dẫn tổng hợp:\n${String(subInstruction).trim()}`
      : '',
    toolBlock,
    telemetrySnapshot ? String(telemetrySnapshot).trim() : '',
    'Hãy tổng hợp CHỈ dựa trên dữ kiện xác thực bên trong <verified_tool_output> (và <live_telemetry_snapshot> nếu có). Với mọi subtask FAILED, INTERRUPTED hoặc stdout rỗng, ghi rõ status, exitCode, stderr và nêu "Không có dữ liệu / không thể xác minh" cho các thông số bị thiếu.'
  ].filter(Boolean);

  return [
    { role: 'system', content: STRICT_EVIDENCE_SYNTHESIS_SYSTEM_PROMPT },
    { role: 'user', content: userParts.join('\n\n') }
  ];
}

export function isSystemOrSwarmStatusPrompt(text = '') {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return SYSTEM_OR_SWARM_STATUS_RE.test(clean);
}

function formatStorageSummary(raw, rosterItem) {
  const mounts = [];
  const factStorage = Array.isArray(raw?.fact_sheet?.storage)
    ? raw.fact_sheet.storage
    : (Array.isArray(rosterItem?.fact_sheet?.storage) ? rosterItem.fact_sheet.storage : []);
  for (const s of factStorage.slice(0, 4)) {
    if (!s) continue;
    const mount = s.mount || s.path || s.device || '';
    const used = typeof s.used_pct === 'number' ? `${s.used_pct}%` : (typeof s.usedPct === 'number' ? `${s.usedPct}%` : '');
    const free = typeof s.free_gb === 'number' ? `${s.free_gb}GB free` : (typeof s.freeGb === 'number' ? `${s.freeGb}GB free` : '');
    if (mount && (used || free)) mounts.push(`${mount}:${[used, free].filter(Boolean).join('/')}`);
  }
  if (mounts.length === 0) {
    const disks = Array.isArray(raw?.telemetry?.disks) ? raw.telemetry.disks : (Array.isArray(rosterItem?.telemetry?.disks) ? rosterItem.telemetry.disks : []);
    for (const d of disks.slice(0, 4)) {
      if (!d) continue;
      const mount = d.mount || d.device || '';
      const pct = typeof d.percent === 'number' ? `${d.percent}%` : (typeof d.usedPct === 'number' ? `${d.usedPct}%` : '');
      const free = typeof d.freeGb === 'number' ? `${d.freeGb}GB free` : '';
      if (mount && (pct || free)) mounts.push(`${mount}:${[pct, free].filter(Boolean).join('/')}`);
    }
  }
  return mounts.join(', ');
}

export function buildHubLiveTelemetrySnapshot({
  nodes = [],
  roster = [],
  matrixSnapshot = null,
  activeJobs = [],
  orchestratorBrain = null,
  capturedAt = new Date().toISOString()
} = {}) {
  const rawList = Array.isArray(nodes) ? nodes.filter(Boolean) : [];
  const rosterList = Array.isArray(roster) ? roster.filter(Boolean) : [];
  const rawById = new Map(rawList.map((n) => [String(n.nodeId || ''), n]));
  const rosterById = new Map(rosterList.map((r) => [String(r.nodeId || ''), r]));
  const allIds = [...new Set([...rawById.keys(), ...rosterById.keys()].filter(Boolean))];
  const onlineCount = allIds.filter((id) => (rosterById.get(id)?.online ?? rawById.get(id)?.online) !== false).length;
  const jobs = Array.isArray(activeJobs) ? activeJobs.filter(Boolean) : [];
  const activeFlows = Array.isArray(matrixSnapshot?.activeFlows) ? matrixSnapshot.activeFlows : [];

  const busyIds = new Set();
  for (const f of activeFlows) {
    if (f?.toNodeId) busyIds.add(String(f.toNodeId));
    if (f?.fromNodeId) busyIds.add(String(f.fromNodeId));
  }
  for (const j of jobs) {
    if (j?.leadAi?.nodeId) busyIds.add(String(j.leadAi.nodeId));
  }
  for (const id of allIds) {
    const r = rosterById.get(id);
    const raw = rawById.get(id);
    if (r?.busy || raw?.busy || (Number(r?.active_work?.count) || 0) > 0) busyIds.add(id);
  }

  const lines = [
    `<live_telemetry_snapshot source="hub-registry" access="read-only" capturedAt="${escapeXmlAttr(capturedAt)}">`,
    `  summary: online=${onlineCount}/${allIds.length} busy=${busyIds.size} activeJobs=${jobs.length}${orchestratorBrain?.node_id ? ` brain=${escapeXmlAttr(orchestratorBrain.display_name || orchestratorBrain.node_id)}(${escapeXmlAttr(orchestratorBrain.model || orchestratorBrain.engine || 'auto')})` : ''}`
  ];

  for (const id of allIds) {
    const raw = rawById.get(id) || null;
    const r = rosterById.get(id) || null;
    const name = r?.nodeName || raw?.nodeName || id;
    const online = (r?.online ?? raw?.online) !== false;
    const state = r?.hostSensor?.host_state || raw?.hostSensor?.host_state || r?.node_state || raw?.node_state || (online ? 'READY' : 'OFFLINE');
    const platform = r?.platform || raw?.platform || '';
    const arch = raw?.arch || raw?.fact_sheet?.arch || '';
    const tel = raw?.telemetry || r?.telemetry || null;
    const gpuName = raw?.gpu?.name || (typeof r?.gpu === 'string' ? r.gpu : '') || '';
    const vramTotal = typeof raw?.gpu?.vramGb === 'number' && raw.gpu.vramGb > 0 ? raw.gpu.vramGb : (typeof r?.vramGb === 'number' && r.vramGb > 0 ? r.vramGb : null);
    const vramFreeRaw = raw?.hostSensor?.vram_free ?? r?.hostSensor?.vram_free ?? raw?.vram_free ?? r?.vram_free;
    const vramFree = typeof vramFreeRaw === 'number' && Number.isFinite(vramFreeRaw) && vramFreeRaw >= 0 ? vramFreeRaw : null;
    const ramTotal = typeof raw?.ram?.totalGb === 'number' && raw.ram.totalGb > 0 ? raw.ram.totalGb : (typeof r?.ramGb === 'number' && r.ramGb > 0 ? r.ramGb : null);
    const ramFree = typeof raw?.ram?.freeGb === 'number' && raw.ram.freeGb >= 0 ? raw.ram.freeGb : (typeof r?.ramFreeGb === 'number' && r.ramFreeGb >= 0 ? r.ramFreeGb : null);
    const cpuPct = typeof tel?.cpuPercent === 'number' ? tel.cpuPercent : (typeof tel?.cpu === 'number' ? tel.cpu : null);
    const gpuTemp = typeof tel?.gpuTempC === 'number' ? tel.gpuTempC : (typeof tel?.gpuTemp === 'number' ? tel.gpuTemp : null);
    const gpuUtil = typeof tel?.gpuUtilPercent === 'number' ? tel.gpuUtilPercent : (typeof tel?.gpuUtil === 'number' ? tel.gpuUtil : null);
    const storageStr = formatStorageSummary(raw, r);

    const loadedModels = [
      ...(Array.isArray(raw?.ollama?.loadedModels) ? raw.ollama.loadedModels.map((m) => (typeof m === 'string' ? m : m?.name || m?.model)) : []),
      ...(Array.isArray(r?.loadedModels) ? r.loadedModels.map((m) => (typeof m === 'string' ? m : m?.name || m?.model)) : []),
      ...(Array.isArray(r?.splashModels) ? r.splashModels : []),
      ...(Array.isArray(r?.omlxModels) ? r.omlxModels : []),
      ...(Array.isArray(r?.strataModels) ? r.strataModels : [])
    ].filter(Boolean);
    const uniqLoaded = [...new Set(loadedModels)];
    const engines = Array.isArray(r?.engines) ? r.engines.filter((e) => e && e !== 'shell') : [];
    const clis = Array.isArray(r?.clis) ? r.clis.filter(Boolean) : [];
    const activeCount = Number(r?.active_work?.count) || (busyIds.has(id) ? 1 : 0);

    const fields = [
      `id="${escapeXmlAttr(id)}"`,
      `name="${escapeXmlAttr(name)}"`,
      `online="${online}"`,
      `state="${escapeXmlAttr(state)}"`
    ];
    if (platform) fields.push(`os="${escapeXmlAttr(arch ? `${platform}/${arch}` : platform)}"`);
    if (r?.version || raw?.version) fields.push(`version="${escapeXmlAttr(r?.version || raw?.version)}"`);
    if (gpuName && gpuName !== 'Offline') fields.push(`gpu="${escapeXmlAttr(gpuName)}"`);
    if (vramTotal !== null) fields.push(`vramTotalGb="${vramTotal}"`);
    if (vramFree !== null) fields.push(`vramFreeGb="${vramFree}"`);
    if (ramTotal !== null) fields.push(`ramTotalGb="${ramTotal}"`);
    if (ramFree !== null) fields.push(`ramFreeGb="${ramFree}"`);
    if (cpuPct !== null) fields.push(`cpuPct="${cpuPct}"`);
    if (gpuUtil !== null) fields.push(`gpuUtilPct="${gpuUtil}"`);
    if (gpuTemp !== null) fields.push(`gpuTempC="${gpuTemp}"`);
    if (storageStr) fields.push(`storage="${escapeXmlAttr(storageStr)}"`);
    if (engines.length > 0) fields.push(`engines="${escapeXmlAttr(engines.slice(0, 6).join(','))}"`);
    if (uniqLoaded.length > 0) fields.push(`loadedModels="${escapeXmlAttr(uniqLoaded.slice(0, 4).join(','))}"`);
    else if (r?.activeModel || raw?.activeModel) fields.push(`activeModel="${escapeXmlAttr(r?.activeModel || raw?.activeModel)}"`);
    if (clis.length > 0) fields.push(`clis="${escapeXmlAttr(clis.slice(0, 6).join(','))}"`);
    fields.push(`activeTasks="${activeCount}"`);
    if (!online && (raw?.offlineReason || r?.offlineReason)) fields.push(`offlineReason="${escapeXmlAttr(raw?.offlineReason || r?.offlineReason)}"`);

    lines.push(`  <node ${fields.join(' ')} />`);
  }

  if (allIds.length === 0) lines.push('  <node status="none" note="Chưa có node nào trong Hub registry" />');
  lines.push('</live_telemetry_snapshot>');
  lines.push('Dữ liệu trên là bản chụp chỉ đọc (read-only) trực tiếp từ Hub registry; chỉ trích dẫn các thông số có thật trong thẻ <live_telemetry_snapshot>, tuyệt đối không tự bịa thêm.');
  return lines.join('\n');
}
