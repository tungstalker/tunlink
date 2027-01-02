import { parseModelContextLimit } from '../routing/index.mjs';

export function extractRosterNodeMaxContext(node = {}) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return 0;
  if (node.online === false || node.healthMonitorFailed === true || node.status === 'HEALTH_MONITOR_FAIL') return 0;
  const st = String(node.hostSensor?.node_state || node.node_state || 'READY').trim().toUpperCase();
  if (st === 'DRAINED' || st === 'OFFLINE') return 0;

  const loadedGroups = [
    ...(Array.isArray(node.loadedModels) ? node.loadedModels : []),
    ...(Array.isArray(node.ollama?.loadedModels) ? node.ollama.loadedModels : [])
  ];
  const maxLoaded = loadedGroups.reduce(
    (max, m) => Math.max(max, Number(m?.contextLength || m?.context_length || 0)),
    0
  );

  const modelGroups = [
    ...(Array.isArray(node.ollama?.models) ? node.ollama.models : []),
    ...(Array.isArray(node.models) ? node.models : [])
  ];
  const maxModelMeta = modelGroups.reduce((max, m) => (
    m && typeof m === 'object'
      ? Math.max(max, Number(m.contextLength || m.maxContext || m.details?.context_length || 0))
      : max
  ), 0);

  const sensorCap = Number(node.hostSensor?.max_ctx) || Number(node.max_ctx) || 0;
  const clampedModelMeta = (sensorCap >= 1024 && maxModelMeta > 0)
    ? Math.min(maxModelMeta, sensorCap)
    : maxModelMeta;
  const rawModelMax = Number(node.modelMaxContext) || 0;
  const clampedModelMax = (sensorCap >= 1024 && rawModelMax > 0)
    ? Math.min(rawModelMax, sensorCap)
    : rawModelMax;
  const envCtx = node.isSelf ? (Number(process.env.OLLAMA_CONTEXT_LENGTH) || 0) : 0;
  const best = Math.max(
    0,
    sensorCap,
    maxLoaded,
    clampedModelMeta,
    clampedModelMax,
    Number(node.localAiConfig?.ollama?.ollamaNumCtx) || 0,
    Number(node.ollamaNumCtx) || 0,
    envCtx
  );
  if (best >= 1024) return best;

  const firstModelName = String(
    node.activeModel ||
    (typeof node.models?.[0] === 'string' ? node.models[0] : (node.models?.[0]?.name || node.ollama?.models?.[0]?.name || ''))
  ).toLowerCase();
  const parsed = parseModelContextLimit(firstModelName);
  return parsed >= 1024 ? parsed : 0;
}

export function inferContextWindowForLead(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) options = {};
  const leadAi = options?.leadAi ?? null;
  const roster = options?.roster ?? [];
  const config = options?.config ?? {};
  const loadedContextLength = options?.loadedContextLength ?? 0;
  const isStr = typeof leadAi === 'string';
  const rawEngine = isStr ? leadAi : (leadAi?.engine || '');
  const engine = String(rawEngine || '').trim().toLowerCase();
  const model = isStr ? '' : String(leadAi?.model || '').trim().toLowerCase();
  const nodeId = isStr ? '' : String(leadAi?.nodeId || '').trim();
  const safeRoster = Array.isArray(roster) ? roster : [];
  const matched = nodeId ? (safeRoster.find((r) => r && r.nodeId === nodeId) || null) : null;

  if (engine === 'external-api') {
    if (/gemini/i.test(model)) return 1048576;
    if (/claude|sonnet|opus|haiku/i.test(model)) return 200000;
    if (/gpt-4|gpt-5|o1|o3|o4|deepseek|kimi|qwen/i.test(model)) return 128000;
    return 128000;
  }
  if (engine === 'auto-rotate' || engine === 'web-ai') {
    return /claude/i.test(model) ? 200000 : 128000;
  }

  const isAutoLead =
    !engine ||
    engine === 'auto' ||
    engine === 'auto-smart' ||
    (!model && !nodeId && engine !== 'strata' && engine !== 'basalt' && engine !== 'magnitude' && engine !== 'unsloth' && engine !== 'gpt4all');

  if (isAutoLead) {
    const onlineCtxs = safeRoster.map((r) => extractRosterNodeMaxContext(r));
    const bestCtx = Math.max(
      0,
      ...onlineCtxs,
      Number(loadedContextLength) || 0,
      Number(config?.ollamaNumCtx) || 0,
      Number(process.env.OLLAMA_CONTEXT_LENGTH) || 0
    );
    return bestCtx >= 1024 ? bestCtx : 8192;
  }

  const configuredCtx = Number(config?.ollamaNumCtx) || 0;
  if (engine === 'local-ai' && configuredCtx >= 1024) {
    return configuredCtx;
  }
  const nodeLoaded = Number(matched?.loadedModels?.[0]?.contextLength) || Number(loadedContextLength) || 0;
  if (engine === 'local-ai' && nodeLoaded >= 1024) {
    return nodeLoaded;
  }
  const matchedBest = matched ? extractRosterNodeMaxContext(matched) : 0;
  if (engine === 'local-ai' && matchedBest >= 1024) {
    return matchedBest;
  }
  const nodeSensorCtx = Number(
    matched?.hostSensor?.max_ctx ||
    matched?.max_ctx ||
    matched?.localAiConfig?.ollama?.ollamaNumCtx ||
    0
  );
  if (engine === 'local-ai' && nodeSensorCtx >= 1024) {
    return nodeSensorCtx;
  }
  const effModel = model || String(matched?.activeModel || matched?.models?.[0] || '').toLowerCase();
  if (/qwen4|qwen3\.5|qwen3/i.test(effModel)) {
    return Math.max(32768, parseModelContextLimit(effModel));
  }
  const parsed = parseModelContextLimit(effModel);
  if (parsed > 0) return Math.max(4096, parsed);
  if (engine === 'strata' || engine === 'basalt' || engine === 'magnitude' || engine === 'unsloth' || engine === 'gpt4all') {
    return 32768;
  }
  return 8192;
}

export function makeWorkspaceKey(hostNodeId = '', projectId = '') {
  const h = String(hostNodeId || '').trim();
  const p = String(projectId || '').trim();
  return h && p ? `${h}:${p}` : '';
}

const GENERIC_CONV_TITLES = new Set([
  '',
  'hội thoại mới',
  'hoi thoai moi',
  'hội thoại chung',
  'hoi thoai chung',
  'new conversation',
  'new chat'
]);

const LOW_INFO_PHRASES = new Set([
  'xin chao', 'xin chào', 'chao', 'chào', 'chao ban', 'chào bạn', 'chao em', 'chào em',
  'chao ai', 'chào ai', 'hello', 'hi', 'hey', 'alo', 'test', 'testing', 'ping',
  'ok', 'oke', 'okay', 'uh', 'uhm', 'ừ', 'ừm', 'vâng', 'dạ', 'cam on', 'cảm ơn',
  'thank you', 'thanks', 'thử', 'thu', 'check'
]);

function clampAtWordBoundary(text, maxLen = 56) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const numericMaxLen = Number(maxLen);
  const limit = Number.isFinite(numericMaxLen) && numericMaxLen > 0
    ? Math.floor(numericMaxLen)
    : 56;
  if (s.length <= limit) return s;
  const slice = s.slice(0, limit).trimEnd();
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(limit * 0.45) ? slice.slice(0, lastSpace).trimEnd() : slice;
  const suffix = limit >= 2 ? '…' : '';
  return `${cut.slice(0, Math.max(1, limit - suffix.length))}${suffix}`;
}

export function isGenericConversationTitle(title) {
  if (title === null || title === undefined) return true;
  const norm = String(title).replace(/\s+/g, ' ').trim().toLowerCase();
  return GENERIC_CONV_TITLES.has(norm);
}

export function isLowInfoTitle(title) {
  if (title === null || title === undefined) return true;
  const raw = String(title).replace(/\s+/g, ' ').trim();
  if (!raw || isGenericConversationTitle(raw)) return true;
  if (/^-\s*hoàn cảnh kích hoạt\s*:/i.test(raw)) return true;
  const stripped = raw
    .toLowerCase()
    .replace(/^[\s"'`~*#>\[\]().,!?:;…-]+|[\s"'`~*#>\[\]().,!?:;…-]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!stripped || stripped.length <= 2) return true;
  return LOW_INFO_PHRASES.has(stripped);
}

export function buildCleanHeuristicTitle(rawText, { maxLen = 56 } = {}) {
  const src = (typeof rawText === 'string' || typeof rawText === 'number') ? String(rawText).trim() : '';
  if (!src) return '';

  const dailyMatch = src.match(/^\[Daily Task[^\]]*?["“]([^"”]+)["”]/i);
  if (dailyMatch && dailyMatch[1]) {
    const taskTitle = dailyMatch[1].replace(/\s+/g, ' ').trim();
    if (taskTitle) return clampAtWordBoundary(`📅 ${taskTitle}`, maxLen);
  }

  const lines = src
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\[Daily Task[^\]]*\]$/i.test(l) && !/^-\s*(Hoàn cảnh kích hoạt|Thời gian|Phạm vi)\s*:/i.test(l));

  let candidate = (lines[0] || src)
    .replace(/^\[Daily Task[^\]]*\]\s*/i, '')
    .replace(/^#+\s+/, '')
    .replace(/^>\s+/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const withoutUrls = candidate.replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
  if (withoutUrls && withoutUrls.length >= 4) {
    candidate = withoutUrls;
  }

  const withoutGreeting = candidate
    .replace(/^(?:xin\s+)?(?:chào|hello|hi|hey|alo)(?:\s+(?:bạn|em|anh|chị|ai|bot|trợ lý))?[\s,!.:;-]+/i, '')
    .trim();
  if (withoutGreeting && withoutGreeting.length >= 4) {
    candidate = withoutGreeting;
  }

  return clampAtWordBoundary(candidate, maxLen);
}

export function sanitizeGeneratedTitle(rawText, { maxLen = 60 } = {}) {
  const raw = (typeof rawText === 'string' || typeof rawText === 'number')
    ? String(rawText).trim()
    : '';
  if (!raw) return '';
  if (/^\s*[\[{]/.test(raw) || /^\s*(❌|Lỗi\s*:|Error\s*:)/i.test(raw)) return '';

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return '';

  let line = lines[0]
    .replace(/^(?:tiêu đề|chủ đề|tên hội thoại|tóm tắt|title|topic)\s*[:：-]\s*/i, '')
    .replace(/^#+\s+/, '')
    .replace(/^[-*•]\s+/, '')
    .replace(/[*_`]+/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[.。!！]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!line || /^\s*[\[{]/.test(line) || /^(❌|lỗi\b|error\b)/i.test(line)) return '';
  return clampAtWordBoundary(line, maxLen);
}
