/**
 * Error-aware subtask classification, datetime prompt injection, tool-safe fallback routing,
 * and self-healing retry planning for TunLink SwarmOrchestrator.
 */

import { isTechnicalSystemTaskPrompt } from './routing/index.mjs';

export const VALID_SUBTASK_TYPES = Object.freeze(['code_edit', 'shell_command', 'media_gen', 'text_qa']);
export const DEFAULT_MAX_SELF_HEAL = 2;

const VI_WEEKDAYS = Object.freeze([
  'Chủ Nhật',
  'Thứ Hai',
  'Thứ Ba',
  'Thứ Tư',
  'Thứ Năm',
  'Thứ Sáu',
  'Thứ Bảy'
]);

const MEDIA_GEN_RE = /(?:tạo ảnh|vẽ ảnh|hình vẽ|minh họa|text-to-image|image-gen|generate\s+(?:an?\s+)?image|create\s+(?:an?\s+)?image|tạo video|dựng video|ghép video|render video|\btts\b|lồng tiếng)/i;
const DATE_TIME_RE = /(?:hôm nay thứ mấy|mấy giờ|ngày bao nhiêu|ngày mấy|thứ mấy|today'?s date|what day is|current date|current time)/i;
const READ_ONLY_INFO_RE = /(?:review|audit|plan|lập kế hoạch|phân tích|tóm tắt|summary|brainstorm|docs|hướng dẫn|giải thích|explain|translate|dịch|hỏi đáp|trả lời|xem|hiển thị|liệt kê|đọc file|read-only|kiểm tra trạng thái|thông tin|báo cáo|hôm nay|ngày mấy|thứ mấy|mấy giờ)/i;
const CODE_MUTATION_RE = /(?:viết code|sửa code|sửa lỗi|fix bug|fix lỗi|\bpatch\b|implement|refactor|triển khai|chỉnh sửa file|cập nhật file|tạo file|viết file|viết test|thêm test|add test|update code|edit file|write file|modify file|\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|html|css|json|sh|bat)\b)/i;
const SHELL_CMD_RE = /(?:chạy lệnh|run command|execute command|exec\b|shell command|bash\b|terminal\b|systemctl|apt\s+install|npm\s+|git\s+status|ls\s+-|df\s+-|nvidia-smi|ps\s+-)/i;
const TOOL_ENGINES = new Set(['shell', 'computer-control', 'browser-control', 'vm-agent', 'android-agent']);
const TEXT_ONLY_CLOUD_ENGINES = new Set(['external-api', 'web-ai']);
const LOCAL_ENGINES = new Set(['local-ai', 'strata', 'basalt', 'magnitude']);

const pad2 = (n) => String(n).padStart(2, '0');

export function formatCurrentDateTimeContext(now = new Date()) {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const year = d.getFullYear();
  const month = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  const hours = pad2(d.getHours());
  const minutes = pad2(d.getMinutes());
  const seconds = pad2(d.getSeconds());
  const weekdayVi = VI_WEEKDAYS[d.getDay()] || VI_WEEKDAYS[0];
  const dateIso = `${year}-${month}-${day}`;
  const dateVi = `${day}/${month}/${year}`;
  const time = `${hours}:${minutes}:${seconds}`;
  const timezone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();
  const tzOffsetMin = -d.getTimezoneOffset();
  const sign = tzOffsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(tzOffsetMin);
  const offset = `UTC${sign}${pad2(Math.floor(absMin / 60))}:${pad2(absMin % 60)}`;
  const promptLine = `current_datetime: ${weekdayVi}, ${dateVi} ${time} (${dateIso} • ${timezone}, ${offset}). Dùng trực tiếp thông tin này cho mọi câu hỏi về ngày/thứ/giờ hiện tại — KHÔNG tạo subtask shell hay chạy lệnh OS chỉ để kiểm tra ngày giờ.`;
  return {
    iso: d.toISOString(),
    dateIso,
    dateVi,
    weekdayVi,
    time,
    timezone,
    offset,
    promptLine
  };
}

export function isReadOnlyOrInfoSubtask(sub = {}) {
  const targetFiles = Array.isArray(sub?.targetFiles) ? sub.targetFiles.filter(Boolean) : [];
  if (targetFiles.length > 0) return false;
  const text = `${sub?.title || ''} ${sub?.instruction || ''}`.trim();
  const role = String(sub?.role || '').toLowerCase();
  if (DATE_TIME_RE.test(text)) return true;
  if (/(?:reviewer|researcher|analyst|writer|qa|advisor)/.test(role) && !/(?:viết code|sửa code|fix bug|sửa lỗi|patch|edit file|write file|tạo file|chỉnh sửa file)/i.test(text)) {
    return true;
  }
  const hasInfo = READ_ONLY_INFO_RE.test(text);
  const hasMutation = /(?:viết code|sửa code|sửa lỗi|fix bug|patch|chỉnh sửa file|cập nhật file|tạo file|viết file|edit file|write file|modify file|implement|refactor)/i.test(text);
  return hasInfo && !hasMutation;
}

export function classifySubtaskType(sub = {}, jobInstruction = '') {
  const engine = String(sub?.engine || '').trim().toLowerCase();
  const explicitRaw = String(sub?.subtaskType || sub?.type || '').trim().toLowerCase();
  const targetFiles = Array.isArray(sub?.targetFiles) ? sub.targetFiles.filter(Boolean) : [];
  const subText = `${sub?.title || ''} ${sub?.instruction || ''}`.trim();
  const combined = `${subText} ${!sub?.title && !sub?.instruction ? jobInstruction : ''}`.trim();

  // Media generation takes highest precedence, unless it is a shell/tool/setup technical subtask
  if (engine === 'image-gen' || (!TOOL_ENGINES.has(engine) && MEDIA_GEN_RE.test(subText) && !isTechnicalSystemTaskPrompt(subText))) {
    return 'media_gen';
  }

  // Pure date/time / info Q&A never needs code_edit or shell_command unless targetFiles are explicitly set
  if (targetFiles.length === 0 && DATE_TIME_RE.test(subText) && !CODE_MUTATION_RE.test(subText)) {
    return 'text_qa';
  }

  // Explicit tool engines without code file mutation classify as shell_command
  if (TOOL_ENGINES.has(engine) && targetFiles.length === 0 && !CODE_MUTATION_RE.test(subText)) {
    return 'shell_command';
  }

  // Honor explicit valid Planner type when it does not contradict read-only/date-time or media_gen
  if (VALID_SUBTASK_TYPES.includes(explicitRaw)) {
    if (explicitRaw === 'code_edit' && isReadOnlyOrInfoSubtask(sub)) {
      return engine === 'shell' ? 'shell_command' : 'text_qa';
    }
    return explicitRaw;
  }

  if (targetFiles.length > 0) return 'code_edit';

  if (isReadOnlyOrInfoSubtask(sub)) {
    return engine === 'shell' ? 'shell_command' : 'text_qa';
  }

  if (SHELL_CMD_RE.test(combined) && !CODE_MUTATION_RE.test(subText)) {
    return 'shell_command';
  }

  if (CODE_MUTATION_RE.test(subText) || (String(sub?.role || '').toLowerCase() === 'coder' && !isReadOnlyOrInfoSubtask(sub))) {
    return 'code_edit';
  }

  return 'text_qa';
}

export function shouldApplyCodeEditAntiCheatGate(sub = {}) {
  if (!sub || typeof sub !== 'object') return false;
  if (sub.bypassCodeEditGate === true) return false;
  const subtaskType = VALID_SUBTASK_TYPES.includes(sub.subtaskType)
    ? sub.subtaskType
    : classifySubtaskType(sub);
  if (subtaskType !== 'code_edit') return false;
  return String(sub.engine || '').toLowerCase() !== 'local-ai';
}

export function requiresNodeToolExecution(sub = {}) {
  if (!sub || typeof sub !== 'object') return false;
  const engine = String(sub.engine || '').trim().toLowerCase();
  if (TOOL_ENGINES.has(engine)) return true;
  if (Array.isArray(sub.actions) && sub.actions.length > 0) return true;
  const subtaskType = VALID_SUBTASK_TYPES.includes(sub.subtaskType)
    ? sub.subtaskType
    : classifySubtaskType(sub);
  return subtaskType === 'shell_command' || subtaskType === 'code_edit';
}

export function isTextOnlyCloudApiEngine(engine = '') {
  return TEXT_ONLY_CLOUD_ENGINES.has(String(engine || '').trim().toLowerCase());
}

export function classifySubtaskFailure(reasonRaw = '', { sub = {}, workerRes = null } = {}) {
  const txt = `${String(reasonRaw || '')} ${String(workerRes?.error || '')}`.trim();
  if (
    sub?.dishonestCompletionBlocked === true ||
    /ANTI_CHEAT_NO_DIFF|Bị chặn chống gian dối|không có diff\/patch|no diff\/patch/i.test(txt)
  ) {
    return 'ANTI_CHEAT_NO_DIFF';
  }
  if (
    /AUTO_REAPED|auto-reaped|Bị treo không có tín hiệu|Quá thời gian|timed?\s*out|ETIMEDOUT|PEER_TIMEOUT|AbortError/i.test(txt)
  ) {
    return 'AUTO_REAPED';
  }
  if (
    /TOOL_UNAVAILABLE_ON_FALLBACK|không có công cụ|no tool|tool.?calling.*unavailable|text-only/i.test(txt) ||
    (requiresNodeToolExecution(sub) && isTextOnlyCloudApiEngine(sub?.engine))
  ) {
    return 'TOOL_UNAVAILABLE_ON_FALLBACK';
  }
  if (/API key|unauthoriz|forbidden|401|403|invalid_api_key|login required|chưa đăng nhập|auth/i.test(txt)) {
    return 'THIRD_PARTY_AUTH';
  }
  return 'GENERIC';
}

function estimateModelParamB(modelName = '') {
  const m = String(modelName || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*b\b/);
  if (m) return Number(m[1]) || 0;
  if (/tiny|mini|nano/.test(String(modelName || '').toLowerCase())) return 1.5;
  if (/qwen4/.test(String(modelName || '').toLowerCase())) return 35;
  return 0;
}

export function pickLighterFallbackModel(models = [], currentModel = '') {
  const list = Array.isArray(models)
    ? models.map((m) => (typeof m === 'string' ? m : m?.name)).filter(Boolean)
    : [];
  const cur = String(currentModel || '').trim();
  const curSize = estimateModelParamB(cur);
  const candidates = list
    .filter((m) => m !== cur)
    .map((m) => ({ name: m, size: estimateModelParamB(m) }))
    .filter((c) => c.size > 0 && (curSize === 0 || c.size < curSize))
    .sort((a, b) => a.size - b.size);
  if (candidates.length > 0) return candidates[0].name;
  return list.find((m) => m !== cur) || '';
}

function isHealthyLocalNode(node) {
  if (!node || node.online === false) return false;
  if (node.deviceType === 'mobile' || node.platform === 'android') return false;
  return Boolean(node.ollamaAvailable || (Array.isArray(node.models) && node.models.length > 0));
}

function isHealthyCliNode(node) {
  if (!node || node.online === false) return false;
  if (node.deviceType === 'mobile' || node.platform === 'android') return false;
  return Array.isArray(node.clis) && node.clis.length > 0;
}

function formatSelfHealSummary({ errorCode, reasonRaw, history = [], maxSelfHeal = DEFAULT_MAX_SELF_HEAL }) {
  const cleanRoot = String(reasonRaw || errorCode || 'Lỗi không rõ').replace(/\s+/g, ' ').trim().slice(0, 220);
  const attemptsTxt = history.length > 0
    ? history.map((h, i) => `#${i + 1} [${h.strategy}] ${h.detail || h.errorCode}`).join(' → ')
    : 'không có chiến lược khả dụng mới';
  return `Lỗi gốc (${errorCode}): ${cleanRoot} | Đã thử tự khắc phục ${history.length}/${maxSelfHeal} vòng: ${attemptsTxt}`;
}

export function planSelfHealRecovery({
  errorCode = 'GENERIC',
  reasonRaw = '',
  sub = {},
  roster = [],
  hostNodeId = '',
  triedStrategies = new Set(),
  triedNodes = new Set(),
  healRound = 0,
  maxSelfHeal = DEFAULT_MAX_SELF_HEAL,
  checkpointNote = ''
} = {}) {
  const history = Array.isArray(sub?.selfHealHistory) ? sub.selfHealHistory : [];
  if (healRound >= maxSelfHeal) {
    return {
      canRetry: false,
      circuitBroken: true,
      errorCode,
      summary: formatSelfHealSummary({ errorCode, reasonRaw, history, maxSelfHeal })
    };
  }

  const curNodeId = String(sub?.targetNodeId || '');
  const curEngine = String(sub?.engine || '').toLowerCase();
  const curModel = String(sub?.model || '');
  const cleanReason = String(reasonRaw || 'không rõ').replace(/\s+/g, ' ').trim().slice(0, 500);

  // Shell subtasks are OS/host-bound: never reroute to another machine or OS (e.g. Linux -> Windows)
  if (curEngine === 'shell' || sub?.subtaskType === 'shell_command') {
    const strategyKey = `shell-same-node-retry:${curNodeId}:${healRound}`;
    if (healRound >= maxSelfHeal || triedStrategies.has(strategyKey)) {
      return {
        canRetry: false,
        circuitBroken: true,
        errorCode,
        summary: formatSelfHealSummary({ errorCode, reasonRaw, history, maxSelfHeal })
      };
    }
    return {
      canRetry: true,
      errorCode,
      strategy: 'shell-same-node-retry',
      strategyKey,
      nextNodeId: curNodeId,
      nextNodeName: sub?.targetNodeName || '',
      nextEngine: 'shell',
      nextModel: curModel,
      detail: `Giữ nguyên máy ${sub?.targetNodeName || curNodeId} (shell) để thử lại cùng OS (${healRound + 1}/${maxSelfHeal})`,
      repairPromptNote: `[TỰ KHẮC PHỤC shell cùng máy vòng ${healRound + 1}/${maxSelfHeal}] Lần trước lỗi: ${cleanReason}. Giữ nguyên máy đích và sửa lệnh cho đúng.`
    };
  }
  const desktopRoster = (Array.isArray(roster) ? roster : []).filter(
    (r) => r && r.online !== false && r.deviceType !== 'mobile' && r.platform !== 'android'
  );
  const idleLocalAlt = desktopRoster
    .filter((r) => isHealthyLocalNode(r) && !triedNodes.has(r.nodeId))
    .sort((a, b) => (Number(!a.busy) - Number(!b.busy)) * -1 || (Number(b.vramGb) || 0) - (Number(a.vramGb) || 0))[0] || null;
  const anyLocalNode = desktopRoster
    .filter((r) => isHealthyLocalNode(r))
    .sort((a, b) => (b.nodeId === hostNodeId ? 1 : 0) - (a.nodeId === hostNodeId ? 1 : 0) || (Number(!a.busy) - Number(!b.busy)) * -1 || (Number(b.vramGb) || 0) - (Number(a.vramGb) || 0))[0] || null;
  const cliAlt = desktopRoster
    .filter((r) => isHealthyCliNode(r) && !triedNodes.has(r.nodeId))
    .sort((a, b) => (b.nodeId === hostNodeId ? 1 : 0) - (a.nodeId === hostNodeId ? 1 : 0))[0] || null;

  // 1. ANTI_CHEAT_NO_DIFF
  if (errorCode === 'ANTI_CHEAT_NO_DIFF') {
    if (isReadOnlyOrInfoSubtask(sub)) {
      const strategyKey = `reclassify-readonly-bypass-diff-gate:${sub.id || ''}`;
      if (!triedStrategies.has(strategyKey)) {
        const nextType = curEngine === 'shell' ? 'shell_command' : 'text_qa';
        return {
          canRetry: true,
          acceptExistingOutputIfValid: true,
          errorCode,
          strategy: 'reclassify-readonly-bypass-diff-gate',
          strategyKey,
          nextSubtaskType: nextType,
          bypassCodeEditGate: true,
          nextNodeId: curNodeId,
          nextNodeName: sub?.targetNodeName || '',
          nextEngine: curEngine,
          nextModel: curModel,
          detail: `Chuyển loại ${sub.subtaskType || 'code_edit'} → ${nextType} (read-only), bỏ diff gate`,
          repairPromptNote: `[TỰ KHẮC PHỤC] Tác vụ này là đọc/trả lời thông tin (${nextType}), KHÔNG yêu cầu sửa file code. Hãy trả lời đầy đủ, trực tiếp.`
        };
      }
    } else {
      const altNode = cliAlt || idleLocalAlt || null;
      const nextEngine = cliAlt ? 'auto-rotate' : (altNode ? 'local-ai' : curEngine);
      const nextNodeId = altNode ? altNode.nodeId : curNodeId;
      const nextNodeName = altNode ? altNode.nodeName : (sub?.targetNodeName || '');
      const nextModel = nextEngine === 'local-ai'
        ? (altNode?.activeModel || altNode?.models?.[0] || curModel)
        : (nextEngine === 'auto-rotate' ? 'auto-rotate' : curModel);
      const strategyKey = `code-edit-diff-repair:${nextNodeId}:${nextEngine}:${healRound}`;
      if (!triedStrategies.has(strategyKey)) {
        return {
          canRetry: true,
          errorCode,
          strategy: 'code-edit-diff-repair',
          strategyKey,
          nextSubtaskType: 'code_edit',
          bypassCodeEditGate: false,
          nextNodeId,
          nextNodeName,
          nextEngine,
          nextModel,
          detail: `Gửi lý do từ chối (${cleanReason.slice(0, 80)}) → yêu cầu tạo diff/patch & test thật @ ${nextNodeName || nextNodeId}`,
          repairPromptNote: `[TỰ KHẮC PHỤC ANTI_CHEAT_NO_DIFF vòng ${healRound + 1}/${maxSelfHeal}] Lần trước bị chặn: ${cleanReason}. BẮT BUỘC thực sự ghi file/diff (patches) và chạy lệnh kiểm chứng thành công trước khi báo hoàn thành.`
        };
      }
    }
  }

  // 2. AUTO_REAPED / TIMEOUT
  if (errorCode === 'AUTO_REAPED') {
    if (idleLocalAlt) {
      const strategyKey = `reroute-idle-node:${idleLocalAlt.nodeId}`;
      if (!triedStrategies.has(strategyKey)) {
        const pickedModel = idleLocalAlt.activeModel || idleLocalAlt.models?.[0] || '';
        return {
          canRetry: true,
          errorCode,
          strategy: 'reroute-idle-node',
          strategyKey,
          nextNodeId: idleLocalAlt.nodeId,
          nextNodeName: idleLocalAlt.nodeName,
          nextEngine: 'local-ai',
          nextModel: pickedModel,
          detail: `Chuyển từ ${sub?.targetNodeName || curNodeId} sang node rảnh ${idleLocalAlt.nodeName} (${pickedModel || 'local-ai'})`,
          repairPromptNote: `[TỰ KHẮC PHỤC AUTO_REAPED vòng ${healRound + 1}/${maxSelfHeal}] Lần trước bị treo/timeout trên ${sub?.targetNodeName || curNodeId} (${cleanReason}). Đã chuyển sang ${idleLocalAlt.nodeName}.${checkpointNote ? ` Giữ tiến độ checkpoint: ${checkpointNote}` : ''}`
        };
      }
    }
    const curNodeObj = desktopRoster.find((r) => r.nodeId === curNodeId);
    const lighter = pickLighterFallbackModel(curNodeObj?.models || [], curModel);
    if (lighter) {
      const strategyKey = `fallback-lighter-model:${curNodeId}:${lighter}`;
      if (!triedStrategies.has(strategyKey)) {
        return {
          canRetry: true,
          errorCode,
          strategy: 'fallback-lighter-model',
          strategyKey,
          nextNodeId: curNodeId,
          nextNodeName: sub?.targetNodeName || curNodeObj?.nodeName || '',
          nextEngine: 'local-ai',
          nextModel: lighter,
          detail: `Chuyển sang model nhẹ hơn: ${curModel || '?'} → ${lighter}`,
          repairPromptNote: `[TỰ KHẮC PHỤC AUTO_REAPED vòng ${healRound + 1}/${maxSelfHeal}] Model cũ (${curModel}) bị treo/timeout. Đã chuyển sang model nhẹ hơn (${lighter}). Trả lời súc tích, hoàn chỉnh.${checkpointNote ? ` Checkpoint: ${checkpointNote}` : ''}`
        };
      }
    }
    if (cliAlt && !requiresNodeToolExecution(sub)) {
      const strategyKey = `reroute-cli-on-timeout:${cliAlt.nodeId}`;
      if (!triedStrategies.has(strategyKey)) {
        return {
          canRetry: true,
          errorCode,
          strategy: 'reroute-cli-on-timeout',
          strategyKey,
          nextNodeId: cliAlt.nodeId,
          nextNodeName: cliAlt.nodeName,
          nextEngine: 'auto-rotate',
          nextModel: 'auto-rotate',
          detail: `Chuyển sang CLI trên ${cliAlt.nodeName}`,
          repairPromptNote: `[TỰ KHẮC PHỤC AUTO_REAPED vòng ${healRound + 1}/${maxSelfHeal}] Node trước bị timeout (${cleanReason}). Hãy hoàn thành trực tiếp.`
        };
      }
    }
  }

  // 3. TOOL_UNAVAILABLE_ON_FALLBACK (or tool subtask wrongly placed on text-only cloud API)
  if (errorCode === 'TOOL_UNAVAILABLE_ON_FALLBACK') {
    const toolNode = cliAlt || anyLocalNode;
    if (toolNode) {
      const useCli = Boolean(cliAlt && toolNode.nodeId === cliAlt.nodeId && sub?.subtaskType === 'code_edit');
      const nextEngine = useCli ? 'auto-rotate' : (sub?.engine === 'shell' ? 'shell' : 'local-ai');
      const nextModel = useCli ? 'auto-rotate' : (toolNode.activeModel || toolNode.models?.[0] || 'local-ai');
      const strategyKey = `reroute-local-tool-agent:${toolNode.nodeId}:${nextEngine}`;
      if (!triedStrategies.has(strategyKey)) {
        return {
          canRetry: true,
          errorCode,
          strategy: 'reroute-local-tool-agent',
          strategyKey,
          nextNodeId: toolNode.nodeId,
          nextNodeName: toolNode.nodeName,
          nextEngine,
          nextModel,
          detail: `Chuyển về node agent có công cụ ${toolNode.nodeName} (${nextEngine})`,
          repairPromptNote: `[TỰ KHẮC PHỤC TOOL_UNAVAILABLE_ON_FALLBACK vòng ${healRound + 1}/${maxSelfHeal}] Không dùng Cloud API chỉ có text cho tác vụ cần shell/file. Đã chuyển về ${toolNode.nodeName} (${nextEngine}).`
        };
      }
    }
  }

  // 4. THIRD_PARTY_AUTH -> switch to local AI
  if (errorCode === 'THIRD_PARTY_AUTH' && !LOCAL_ENGINES.has(curEngine) && anyLocalNode) {
    const strategyKey = `reroute-local-auth-fallback:${anyLocalNode.nodeId}`;
    if (!triedStrategies.has(strategyKey)) {
      const nextModel = anyLocalNode.activeModel || anyLocalNode.models?.[0] || 'auto';
      return {
        canRetry: true,
        errorCode,
        strategy: 'reroute-local-auth-fallback',
        strategyKey,
        nextNodeId: anyLocalNode.nodeId,
        nextNodeName: anyLocalNode.nodeName,
        nextEngine: 'local-ai',
        nextModel,
        detail: `Lỗi xác thực bên thứ 3 → chuyển về Local AI ${anyLocalNode.nodeName} (${nextModel})`,
        repairPromptNote: `[ĐIỀU PHỐI VỀ LOCAL AI] Dịch vụ bên thứ 3 lỗi xác thực (${cleanReason}). Không dùng dịch vụ cần đăng nhập/API key; hãy tự hoàn thành bằng công cụ & model local trong Swarm.`
      };
    }
  }

  // 5. GENERIC -> ONLY retry if we can genuinely change node or model/engine (never blind retry!)
  if (idleLocalAlt) {
    const strategyKey = `switch-node:${idleLocalAlt.nodeId}:local-ai`;
    if (!triedStrategies.has(strategyKey)) {
      const nextModel = idleLocalAlt.activeModel || idleLocalAlt.models?.[0] || curModel;
      return {
        canRetry: true,
        errorCode,
        strategy: 'switch-node',
        strategyKey,
        nextNodeId: idleLocalAlt.nodeId,
        nextNodeName: idleLocalAlt.nodeName,
        nextEngine: 'local-ai',
        nextModel,
        detail: `Đổi máy thực thi: ${sub?.targetNodeName || curNodeId} → ${idleLocalAlt.nodeName} (${nextModel})`,
        repairPromptNote: `[TỰ KHẮC PHỤC vòng ${healRound + 1}/${maxSelfHeal}] Lần trước thất bại (${cleanReason}). Đã chuyển sang ${idleLocalAlt.nodeName} (${nextModel}). Hãy tìm nguyên nhân gốc và làm lại bằng cách khác.`
      };
    }
  }

  const curNodeObj = desktopRoster.find((r) => r.nodeId === curNodeId);
  const lighterModel = pickLighterFallbackModel(curNodeObj?.models || [], curModel);
  if (lighterModel && LOCAL_ENGINES.has(curEngine)) {
    const strategyKey = `switch-model:${curNodeId}:${lighterModel}`;
    if (!triedStrategies.has(strategyKey)) {
      return {
        canRetry: true,
        errorCode,
        strategy: 'switch-model',
        strategyKey,
        nextNodeId: curNodeId,
        nextNodeName: sub?.targetNodeName || '',
        nextEngine: 'local-ai',
        nextModel: lighterModel,
        detail: `Đổi model trên ${sub?.targetNodeName || curNodeId}: ${curModel} → ${lighterModel}`,
        repairPromptNote: `[TỰ KHẮC PHỤC vòng ${healRound + 1}/${maxSelfHeal}] Lần trước thất bại (${cleanReason}). Đã đổi sang model ${lighterModel}. Hãy xử lý lại.`
      };
    }
  }

  if (cliAlt && !isTextOnlyCloudApiEngine(curEngine)) {
    const strategyKey = `switch-cli-node:${cliAlt.nodeId}`;
    if (!triedStrategies.has(strategyKey)) {
      return {
        canRetry: true,
        errorCode,
        strategy: 'switch-cli-node',
        strategyKey,
        nextNodeId: cliAlt.nodeId,
        nextNodeName: cliAlt.nodeName,
        nextEngine: 'auto-rotate',
        nextModel: 'auto-rotate',
        detail: `Chuyển sang CLI node ${cliAlt.nodeName}`,
        repairPromptNote: `[TỰ KHẮC PHỤC vòng ${healRound + 1}/${maxSelfHeal}] Lần trước thất bại (${cleanReason}). Đã chuyển sang CLI @ ${cliAlt.nodeName}.`
      };
    }
  }

  return {
    canRetry: false,
    circuitBroken: true,
    errorCode,
    summary: formatSelfHealSummary({ errorCode, reasonRaw, history, maxSelfHeal })
  };
}
