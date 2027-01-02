import { isShellEngine, resolvePureShellCommand } from '../swarm-stability-guards.mjs';
import {
  FINISHED_OR_INTERRUPTED_UPSTREAM_STATUSES,
  normalizeSubtaskEvidenceStatus,
  formatVerifiedToolOutputBlock,
  isSystemOrSwarmStatusPrompt,
  buildHubLiveTelemetrySnapshot
} from './synthesis-grounding.mjs';

export { isShellEngine, resolvePureShellCommand };

const FINISHED_UPSTREAM_STATUSES = FINISHED_OR_INTERRUPTED_UPSTREAM_STATUSES;

export function prepareSubtaskExecutionInput(sub = {}, ctx = {}) {
  const safeSub = sub && typeof sub === 'object' ? sub : {};
  const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
  if (isShellEngine(safeSub)) {
    const resolved = resolvePureShellCommand(safeSub);
    return {
      isShell: true,
      ok: resolved.ok,
      command: resolved.command,
      instruction: resolved.command,
      harness: null,
      localMemory: null,
      memoryContext: '',
      error: resolved.error || '',
      errorCode: resolved.code || ''
    };
  }
  const {
    workerProjectCtx = '',
    interAiBlock = '',
    obsWorkerHint = '',
    skillsRulesHint = '',
    harness = null,
    localMemory = null,
    memoryContext = ''
  } = safeCtx;
  const subInstruction = safeSub.instruction || '';
  let effectiveInstruction = workerProjectCtx
    ? `${workerProjectCtx}\n\n${subInstruction}\n\n${interAiBlock}`
    : `${subInstruction}\n\n${interAiBlock}`;
  if (obsWorkerHint) {
    effectiveInstruction = `${effectiveInstruction}\n\n${obsWorkerHint}`;
  }
  if (skillsRulesHint) {
    effectiveInstruction = `${effectiveInstruction}\n\n${String(skillsRulesHint).slice(0, 3600)}`;
  }
  return {
    isShell: false,
    ok: true,
    command: '',
    instruction: effectiveInstruction,
    harness: harness || null,
    localMemory: localMemory || null,
    memoryContext: memoryContext || '',
    error: '',
    errorCode: ''
  };
}

export function buildInterAiHandoffBlock(job, sub, subById, roster = []) {
  const peerSummary = (roster || [])
    .filter((r) => r && r.online !== false)
    .map((r) => {
      const mList = (r.models || []).slice(0, 3).join(', ');
      const engs = (r.engines || []).join('/');
      return `- ${r.nodeName} (${r.platform || 'pc'}, GPU ${r.gpu || 'CPU'} ${r.vramGb || 0}GB, model=${r.activeModel || mList || 'n/a'}, engines=${engs})`;
    })
    .join('\n');

  const completedUpstream = [];
  const seenIds = new Set();
  for (const depId of Array.isArray(sub?.deps) ? sub.deps : []) {
    const depSub = subById?.get ? subById.get(depId) : null;
    if (depSub && FINISHED_UPSTREAM_STATUSES.has(String(depSub.status || '')) && depSub.id !== sub.id) {
      seenIds.add(depSub.id);
      completedUpstream.push(depSub);
    }
  }
  for (const other of job?.subtasks || []) {
    if (!other || other.id === sub?.id || seenIds.has(other.id)) continue;
    if (FINISHED_UPSTREAM_STATUSES.has(String(other.status || '')) && (other.waveIndex || 1) < (sub?.waveIndex || 1)) {
      seenIds.add(other.id);
      completedUpstream.push(other);
    }
  }

  const handoffLines = completedUpstream.map((u) => {
    const statusLabel = normalizeSubtaskEvidenceStatus(u);
    const isFailed = statusLabel === 'FAILED' || statusLabel === 'INTERRUPTED';
    const filesTag = (u.modifiedFiles || []).length > 0 ? ` | Files: ${u.modifiedFiles.join(', ')}` : '';
    const dlTag = (u.downloads || []).length > 0
      ? ` | Downloads: ${u.downloads.map((d) => `${d.label || d.path} (${d.status})`).join(', ')}`
      : '';
    const hasCmdData = Array.isArray(u.commandOutputs) && u.commandOutputs.length > 0;
    const hasStdStreams = typeof u.exitCode === 'number' || Boolean(u.stdout) || Boolean(u.stderr);
    let noteBody = '';
    if (isFailed || hasCmdData || hasStdStreams) {
      const parts = [`Trạng thái: ${statusLabel}${typeof u.exitCode === 'number' ? ` | exitCode: ${u.exitCode}` : ''}`];
      if (hasCmdData) {
        for (const c of u.commandOutputs) {
          parts.push(`Lệnh: ${c.command || u.command || ''} | exitCode: ${c.exitCode ?? u.exitCode ?? '?'}`);
          if (c.stdout) parts.push(`STDOUT:\n${String(c.stdout).slice(0, 1500)}`);
          if (c.stderr) parts.push(`STDERR:\n${String(c.stderr).slice(0, 2000)}`);
          if (!c.stdout && !c.stderr && c.output) parts.push(`OUTPUT:\n${String(c.output).slice(0, 2000)}`);
        }
      } else {
        if (u.command) parts.push(`Lệnh: ${u.command}`);
        if (u.stdout) parts.push(`STDOUT:\n${String(u.stdout).slice(0, 1500)}`);
        if (u.stderr) parts.push(`STDERR:\n${String(u.stderr).slice(0, 2000)}`);
      }
      if (isFailed && u.error && !parts.some((p) => p.includes(String(u.error).slice(0, 80)))) {
        parts.push(`ERROR: ${String(u.error).slice(0, 1000)}`);
      }
      if (!hasCmdData && !u.stdout && !u.stderr && u.output) {
        parts.push(`Kết quả: ${String(u.output).slice(0, 2200)}`);
      }
      if (u.handoffNote) parts.unshift(`Ghi chú: ${u.handoffNote}`);
      noteBody = parts.join('\n');
    } else {
      noteBody = u.handoffNote
        ? `Ghi chú: ${u.handoffNote}\nKết quả: ${String(u.output || '').slice(0, 1500)}`
        : String(u.output || '').slice(0, 2200);
    }
    return `### [${u.id}] ${u.title} [${statusLabel}] (${u.targetNodeName} • ${u.model || u.engine}${filesTag}${dlTag})\n${noteBody}`;
  });

  const verifiedBlock = completedUpstream.length > 0
    ? `${formatVerifiedToolOutputBlock(completedUpstream)}\nCHỈ trích dẫn thông số có thật bên trong <verified_tool_output>; cấm suy đoán hoặc bịa thông số khi subtask FAILED/INTERRUPTED/stdout rỗng.`
    : '';
  const liveTelemetryBlock = (isSystemOrSwarmStatusPrompt(job?.instruction) && Array.isArray(roster) && roster.length > 0)
    ? buildHubLiveTelemetrySnapshot({ roster })
    : '';

  return [
    '=== BẢNG GIAO TIẾP SWARM (HIỂU NHAU GIỮA CÁC AI) ===',
    `Yêu cầu gốc của người dùng: ${String(job?.instruction || '').slice(0, 600)}`,
    job?.planSummary ? `Mục tiêu tổng thể: ${job.planSummary}` : '',
    `Máy & Model hiện tại bạn đang chạy: ${sub?.targetNodeName || ''} (${sub?.model || sub?.engine || 'local-ai'})`,
    peerSummary ? `Các máy AI đồng đội trong mạng:\n${peerSummary}` : '',
    liveTelemetryBlock,
    handoffLines.length > 0
      ? `Ngữ cảnh bàn giao từ các bước trước (gồm cả bước FAILED/INTERRUPTED kèm exitCode/stdout/stderr — hãy báo cáo trung thực, không bịa đặt):\n${handoffLines.join('\n\n')}\n\n${verifiedBlock}`
      : 'Đây là bước khởi đầu — hãy thực thi rõ ràng và ghi tóm tắt kết quả + handoffNote nếu có bước sau.'
  ].filter(Boolean).join('\n\n');
}

const FAILOVER_ELIGIBLE_ENGINES = new Set([
  'claude', 'codex', 'gemini', 'agy', 'opencode', 'openclaw', 'hermes', 'auto-rotate', 'external-api', 'shell'
]);
export const CLI_ENGINE_SET = new Set([
  'auto-rotate', 'claude', 'codex', 'gemini', 'agy', 'opencode', 'openclaw', 'hermes'
]);
export const CLI_OR_SHELL_ERROR_RE = /(not logged in|authentication required|authentication failed|not trusted|approval mode overridden|429|rate[ _-]?limit|too[ _-]?many[ _-]?requests|resource[ _-]?exhausted|quota(?:[ _-]?(?:exceeded|limit|reached|exhausted|depleted|full))?|out of quota|usage[ _-]?limit|credit balance|insufficient[ _-]?quota|limit reached|hit your limit|reached (?:your |the )?limit|(?:daily|weekly|hourly|5-hour|session|window|message|usage|spend|monthly)[ _-]?(?:limit|cap|quota)|resets? (?:in|at)\b|at capacity|capacity[ _-]?exhausted|service[ _-]?unavailable|hết quota|hết hạn mức|chạm giới hạn|đang cooldown|không có phần mềm cli|thất bại hoặc hết hạn mức|not found|syntax error|exit code 1)/i;

const THIRD_PARTY_AUTH_ERROR_RE = /(not logged in|login required|log in to continue|please (?:log|sign) ?in|sign[- ]?in required|authentication (?:required|failed|error)|unauthenticated|unauthori[sz]ed|\b401\b|\b403\b|forbidden|invalid (?:api[- ]?key|token|credentials?|grant)|incorrect api key|api key (?:not found|missing|invalid|expired)|expired (?:token|session|credentials?)|token (?:expired|revoked|invalid)|session (?:expired|invalid)|oauth|invalid_grant|permission denied|access denied|credentials? (?:missing|required|invalid)|please set an auth method|verify (?:it'?s|that) you|captcha|two[- ]factor|2fa|chưa đăng nhập|hết hạn (?:phiên|token)|sai (?:mật khẩu|api key)|cần đăng nhập|xác thực)/i;

export function isThirdPartyAuthError(text) {
  return THIRD_PARTY_AUTH_ERROR_RE.test(String(text || ''));
}

export function isLocalCapableRosterNode(r) {
  if (!r || r.online === false || r.deviceType === 'mobile' || r.platform === 'android') return false;
  const nodeState = String(r.node_state || r.hostSensor?.node_state || '').trim().toUpperCase();
  if (nodeState === 'DRAINED' || nodeState === 'OFFLINE') return false;
  if (r.ollamaAvailable && Array.isArray(r.models) && r.models.length > 0) return true;
  if (r.splashAvailable || r.omlxAvailable || r.lmstudioAvailable) return true;
  return Boolean(r.magnitudeAvailable || r.strataAvailable || r.basaltAvailable || r.unslothAvailable || r.gpt4allAvailable);
}

export function isCliOrShellFailoverEligible(engine, workerRes) {
  if (!workerRes || typeof workerRes !== 'object') return false;
  const eng = String(engine || '').trim().toLowerCase();
  const out = String(workerRes?.output || '') + ' ' + String(workerRes?.error || '');
  const isHealthMonitorFail = /HEALTH_MONITOR_FAIL/i.test(out);
  if (isHealthMonitorFail) {
    if (eng === 'local-ai') return false;
    return true;
  }
  if (workerRes?.peerNotFound === true || /peer_not_found|node not found|offline peer|unreachable node|network timeout|ETIMEDOUT|ECONNREFUSED/i.test(out)) {
    if (eng && eng !== 'local-ai' && FAILOVER_ELIGIBLE_ENGINES.has(eng)) {
      return true;
    }
    if (eng === 'claude' || eng === 'codex' || eng === 'gemini' || eng === 'agy' || eng === 'opencode' || eng === 'openclaw' || eng === 'hermes' || eng === 'shell') {
      return true;
    }
  }
  if (!eng || eng === 'local-ai' || eng === 'splash' || eng === 'omlx' || eng === 'lmstudio' || eng === 'strata' || eng === 'basalt' || eng === 'magnitude' || eng === 'unsloth' || eng === 'gpt4all') return false;
  if (isThirdPartyAuthError(out)) return true;
  if (!FAILOVER_ELIGIBLE_ENGINES.has(eng)) return false;
  if (workerRes?.ok === false || workerRes?.quotaExhausted === true) return true;
  const rawOut = String(workerRes?.output || '');
  return rawOut.length <= 1200 && CLI_OR_SHELL_ERROR_RE.test(rawOut);
}
