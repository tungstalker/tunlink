/**
 * Chat Intent Router & Orchestrator Brain Lead Selector.
 * Layer 2 `orchestrator` domain: zero npm deps.
 */
import { evaluateForceDelegateGuard, getNodeActiveLoad, pickLeastBusyBalancedNode } from '../routing/index.mjs';

const BLOCKED_HOST_STATES = new Set(['GAMING', 'HEAVY_GPU']);

const SWARM_STATUS_QUERY_RE = /(?:máy\s*nào\s*đang\s*(?:làm\s*việc|chạy|bận|rảnh|online|hoạt\s*động)|node\s*nào\s*đang\s*(?:làm\s*việc|chạy|bận|rảnh|online|hoạt\s*động)|swarm\s*(?:có\s*bận|đang\s*(?:bận|làm\s*gì|chạy\s*gì|rảnh)|trạng\s*thái)|trạng\s*thái\s*(?:swarm|hệ\s*thống|các\s*máy|máy)|ai\s*đang\s*(?:làm\s*việc|chạy|rảnh)|which\s+(?:machine|node)s?\s+(?:is|are)\s+(?:busy|working|running|idle|online)|who\s+is\s+(?:busy|working)|swarm\s+status|is\s+the?\s*swarm\s+busy)/i;

const IMPERATIVE_ACTION_RE = /(?:sửa\s+(?:file|code|lỗi|bug|ui|css|html|js|mjs)|tạo\s+(?:file|module|app|web|trang|api|ảnh|video|máy\s*ảo)|viết\s+(?:code|test|script|hàm|api|app)|xóa\s+file|refactor|fix\s+bug|patch|commit|git\s+push|push\s+code|chạy\s+(?:test|lệnh|shell|build)|run\s+test|terminal|audit\s+repo|khởi\s*động\s*lại|restart|deploy|tải\s+model|cài\s+(?:model|công\s*cụ|tool|package)|ollama\s+pull|hf\.co\/|chia\s+việc|chạy\s+song\s*song|phân\s+bổ\s+đa\s+máy|giao\s+cho\s+máy|fan[- ]out|mở\s+trình\s+duyệt|chụp\s+màn\s+hình|điều\s+khiển\s+máy|android|điện\s+thoại|vẽ\s+ảnh|dựng\s+video|máy\s+ảo|\bvm\b|google\s+drive|onedrive|backup)/i;

const GREETING_OR_CASUAL_RE = /^(?:chào|hi|hello|hey|alo|ơi|ok|cảm\s*ơn|thank|test|ping|\?)(?:\b|\s|[!.?])*$/i;

const VISION_NAME_RE = /(?:vl|vision|llava|bakllava|minicpm-v|moondream|qwen2\.5-vl|qwen3-vl|gemma-?3|pixtral|internvl)/i;

function extractParamsB(modelId = '') {
  const m = String(modelId || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*b(?:\b|[-_:])/);
  return m ? Number(m[1]) : 0;
}

function estimateTierScore(modelId = '') {
  const raw = String(modelId || '').trim().toLowerCase();
  if (!raw) return 0;
  const paramsB = extractParamsB(raw);
  let score = paramsB > 0 ? Math.min(200, Math.round(paramsB * 3)) : 10;
  if (/qwen4|deepseek-r1|r1-distill|gpt-oss/.test(raw)) score += 35;
  else if (/qwen3|llama-?3\.3|gemma-?3|mistral-large/.test(raw)) score += 20;
  else if (/qwen2\.5|llama-?3\.2|coder/.test(raw)) score += 10;
  if (/\ba3b\b|moe/.test(raw)) score += 10;
  return score;
}

function hasModelMatching(list, targetModel) {
  const want = String(targetModel || '').trim().toLowerCase();
  if (!want || !Array.isArray(list)) return false;
  return list.some((m) => String(m || '').trim().toLowerCase() === want);
}

function getNodeLocalEngineModelPairs(node) {
  if (!node || node.online === false) return [];
  if (node.deviceType === 'mobile' || node.platform === 'android') return [];
  const pairs = [];
  const seen = new Set();
  const push = (engine, model, bonus = 0) => {
    const eng = String(engine || '').trim().toLowerCase();
    const mod = String(model || '').trim();
    if (!eng || !mod) return;
    const key = `${eng}::${mod.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push({ engine: eng, model: mod, bonus });
  };
  const isMac = node.platform === 'darwin';
  for (const m of Array.isArray(node.splashModels) ? node.splashModels : []) {
    push('splash', m, isMac ? 18 : 10);
  }
  for (const m of Array.isArray(node.omlxModels) ? node.omlxModels : []) {
    push('omlx', m, isMac ? 16 : 8);
  }
  for (const m of Array.isArray(node.strataModels) ? node.strataModels : []) {
    push('strata', m, 6);
  }
  for (const m of Array.isArray(node.basaltModels) ? node.basaltModels : []) {
    push('basalt', m, 4);
  }
  for (const m of Array.isArray(node.magnitudeModels) ? node.magnitudeModels : []) {
    push('magnitude', m, 4);
  }
  if (node.ollamaAvailable) {
    const active = node.activeModel || '';
    if (active) push('local-ai', active, 2);
    for (const m of Array.isArray(node.models) ? node.models : []) {
      push('local-ai', m, 0);
    }
  }
  return pairs;
}

function nodeHasVisionModel(node) {
  if (!node) return false;
  const all = [
    ...(Array.isArray(node.models) ? node.models : []),
    ...(Array.isArray(node.splashModels) ? node.splashModels : []),
    ...(Array.isArray(node.omlxModels) ? node.omlxModels : []),
    ...(Array.isArray(node.strataModels) ? node.strataModels : [])
  ];
  return all.some((m) => VISION_NAME_RE.test(String(m || '')));
}

function resolveEngineForNodeModel(node, requestedEngine = '', requestedModel = '') {
  const reqEng = String(requestedEngine || '').trim().toLowerCase();
  const reqMod = String(requestedModel || '').trim();
  const isSplash = reqEng === 'splash' || hasModelMatching(node.splashModels, reqMod);
  if (isSplash && (node.splashAvailable || (node.splashModels?.length || 0) > 0)) {
    return { engine: 'splash', model: reqMod || node.splashModels[0] };
  }
  const isOmlx = reqEng === 'omlx' || hasModelMatching(node.omlxModels, reqMod);
  if (isOmlx && (node.omlxAvailable || (node.omlxModels?.length || 0) > 0)) {
    return { engine: 'omlx', model: reqMod || node.omlxModels[0] };
  }
  if (reqEng === 'strata' && (node.strataAvailable || (node.strataModels?.length || 0) > 0)) {
    return { engine: 'strata', model: reqMod || node.strataModels[0] };
  }
  if (reqEng === 'basalt' && (node.basaltAvailable || (node.basaltModels?.length || 0) > 0)) {
    return { engine: 'basalt', model: reqMod || node.basaltModels[0] };
  }
  if (reqEng === 'magnitude' && (node.magnitudeAvailable || (node.magnitudeModels?.length || 0) > 0)) {
    return { engine: 'magnitude', model: reqMod || node.magnitudeModels[0] };
  }
  if (node.ollamaAvailable && (node.models?.length || 0) > 0) {
    return { engine: 'local-ai', model: reqMod || node.activeModel || node.models[0] };
  }
  const firstPair = getNodeLocalEngineModelPairs(node)[0];
  if (firstPair) return { engine: firstPair.engine, model: reqMod || firstPair.model };
  return null;
}

export function classifyChatIntent(text, options = {}) {
  try {
    const opts = (options && typeof options === 'object') ? options : {};
    const mode = opts.mode !== undefined ? opts.mode : 'auto';
    const roster = Array.isArray(opts.roster) ? opts.roster : [];
    if (text === null || text === undefined) {
      return {
        kind: 'direct_chat',
        reason: 'null-or-undefined-input',
        shouldSkipPlanner: true,
        preferOrchestratorBrain: true
      };
    }
  const rawText = (typeof text === 'string' || typeof text === 'number') ? String(text) : '';
  if (rawText.length > 50000) {
    return {
      kind: 'direct_chat',
      reason: 'input-too-large',
      shouldSkipPlanner: true,
      preferOrchestratorBrain: true
    };
  }
  const clean = rawText.replace(/\s+/g, ' ').trim();
  if (!clean) {
    return {
      kind: 'direct_chat',
      reason: 'empty-input',
      shouldSkipPlanner: true,
      preferOrchestratorBrain: true
    };
  }
  const normMode = String(mode || 'auto').trim().toLowerCase();
  const safeRoster = Array.isArray(roster) ? roster : [];
  const hasActionVerb = IMPERATIVE_ACTION_RE.test(clean);

  const delegateGuard = evaluateForceDelegateGuard(clean, { roster });
  if (delegateGuard.forceDelegate) {
    return {
      kind: 'multi_step_swarm',
      reason: 'force-delegate-real-node-check',
      shouldSkipPlanner: false,
      preferOrchestratorBrain: true,
      forceDelegate: true,
      forcedSubtasks: delegateGuard.suggestedSubtasks,
      forcedTargetNodeId: delegateGuard.targetNode?.nodeId || ''
    };
  }

  if (clean && SWARM_STATUS_QUERY_RE.test(clean) && !hasActionVerb && normMode !== 'direct') {
    return {
      kind: 'swarm_status',
      reason: 'live-swarm-status-query',
      shouldSkipPlanner: true,
      preferOrchestratorBrain: true
    };
  }

  if (normMode === 'direct') {
    return {
      kind: 'direct_chat',
      reason: 'explicit-direct-mode',
      shouldSkipPlanner: true,
      preferOrchestratorBrain: true
    };
  }

  if (hasActionVerb) {
    return {
      kind: 'multi_step_swarm',
      reason: 'actionable-or-multi-step-task',
      shouldSkipPlanner: false,
      preferOrchestratorBrain: true
    };
  }

  if (normMode === 'swarm' && clean && !GREETING_OR_CASUAL_RE.test(clean)) {
    const looksLikeSimpleQuestion = /^(?:biết|nhớ|bạn\s+có|em\s+có|anh\s+thích|có\s+nhớ|là\s+gì|tại\s+sao|vì\s+sao|như\s+thế\s+nào|giải\s+thích|so\s+sánh|dịch|tóm\s+tắt|kể|nói\s+về)\b/i.test(clean)
      || (clean.length <= 120 && /\b(?:ko|không|hả|nhỉ|sao|thế\s+nào|gì)\s*[?？]?$/i.test(clean));
    if (!looksLikeSimpleQuestion) {
      return {
        kind: 'multi_step_swarm',
        reason: 'actionable-or-multi-step-task',
        shouldSkipPlanner: false,
        preferOrchestratorBrain: true
      };
    }
  }

  return {
    kind: 'direct_chat',
    reason: 'conversational-or-general-qa',
    shouldSkipPlanner: true,
    preferOrchestratorBrain: true
  };
  } catch (err) {
    return {
      kind: 'direct_chat',
      reason: 'classification-error-fallback',
      shouldSkipPlanner: true,
      preferOrchestratorBrain: true
    };
  }
}

export function resolvePreferredBrainLead(config = {}) {
  const cfg = (config && typeof config === 'object') ? config : {};
  const orchestratorBrain = cfg.orchestratorBrain || null;
  const roster = Array.isArray(cfg.roster) ? cfg.roster : [];
  const explicitPin = !!cfg.explicitPin;
  const preferredLead = cfg.preferredLead || null;
  const needsVision = !!cfg.needsVision;
  if (explicitPin) {
    return { leadAi: null, reason: 'explicit-manual-pin', isBrain: false };
  }
  const nodes = Array.isArray(roster) ? roster : [];

  // 1. Prefer the currently selected Orchestrator Brain if online & unblocked (unless busy in auto mode)
  if (orchestratorBrain && orchestratorBrain.node_id) {
    const brainNode = nodes.find((r) => r && r.nodeId === orchestratorBrain.node_id && r.online !== false);
    const hostState = String(brainNode?.hostSensor?.host_state || brainNode?.host_state || 'IDLE').toUpperCase();
    const blocked = BLOCKED_HOST_STATES.has(hostState);
    const visionOk = !needsVision || VISION_NAME_RE.test(String(orchestratorBrain.model || '')) || nodeHasVisionModel(brainNode);
    const brainBusy = brainNode ? getNodeActiveLoad(brainNode).active > 0 : false;
    const isManualBrain = String(orchestratorBrain.mode || 'auto').toLowerCase() === 'manual';
    if (brainNode && !blocked && visionOk && !(brainBusy && !isManualBrain)) {
      const resolved = resolveEngineForNodeModel(brainNode, orchestratorBrain.engine, orchestratorBrain.model);
      if (resolved) {
        const display = orchestratorBrain.display_name || brainNode.nodeName || brainNode.nodeId;
        return {
          leadAi: {
            nodeId: brainNode.nodeId,
            nodeName: brainNode.nodeName || display,
            engine: resolved.engine,
            model: resolved.model
          },
          reason: `🧠 Não điều phối AI đang chọn (${display} • ${resolved.model})`,
          isBrain: true
        };
      }
    }
  }

  // 2. Fallback: pick strongest online local node across splash / omlx / strata / local-ai
  const candidates = [];
  for (const node of nodes) {
    if (!node || node.online === false) continue;
    const hostState = String(node?.hostSensor?.host_state || node?.host_state || 'IDLE').toUpperCase();
    if (BLOCKED_HOST_STATES.has(hostState)) continue;
    if (needsVision && !nodeHasVisionModel(node)) continue;
    const pairs = getNodeLocalEngineModelPairs(node);
    for (const pair of pairs) {
      if (needsVision && !VISION_NAME_RE.test(pair.model)) continue;
      const busyPenalty = (Number(node.active_work?.count) || (node.busy ? 1 : 0)) * 12;
      const score = estimateTierScore(pair.model) + pair.bonus - busyPenalty;
      candidates.push({ node, ...pair, score });
    }
  }

  if (candidates.length === 0) {
    return { leadAi: null, reason: 'no-online-local-brain', isBrain: false };
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = pickLeastBusyBalancedNode(candidates, {
    poolKey: needsVision ? 'brain-lead:vision' : 'brain-lead',
    scoreTolerance: 8,
    advanceCursor: true
  }) || candidates[0];
  const fallbackNote = orchestratorBrain?.node_id
    ? `🧠 Não điều phối tạm offline → dùng model mạnh nhất online (${best.node.nodeName} • ${best.model})`
    : `🧠 Tự chọn model mạnh nhất online (${best.node.nodeName} • ${best.model})`;
  void preferredLead;
  return {
    leadAi: {
      nodeId: best.node.nodeId,
      nodeName: best.node.nodeName || best.node.nodeId,
      engine: best.engine,
      model: best.model
    },
    reason: fallbackNote,
    isBrain: true
  };
}

function listNodeModelsSummary(node) {
  const models = [
    ...(Array.isArray(node?.splashModels) ? node.splashModels : []),
    ...(Array.isArray(node?.omlxModels) ? node.omlxModels : []),
    ...(Array.isArray(node?.loadedModels) ? node.loadedModels : []),
    ...(Array.isArray(node?.strataModels) ? node.strataModels : []),
    ...(Array.isArray(node?.models) ? node.models : [])
  ];
  const uniq = [...new Set(models.filter(Boolean).map((m) => String(m)))];
  if (uniq.length === 0) return 'chưa nạp model';
  return uniq.slice(0, 3).join(', ');
}

export function formatLiveSwarmStatusReply(snapshot = {}) {
  const snap = (snapshot && typeof snapshot === 'object') ? snapshot : {};
  const roster = Array.isArray(snap.roster) ? snap.roster : [];
  const matrixSnapshot = snap.matrixSnapshot || null;
  const activeJobs = Array.isArray(snap.activeJobs) ? snap.activeJobs : [];
  const orchestratorBrain = snap.orchestratorBrain || null;
  const list = Array.isArray(roster) ? roster.filter(Boolean) : [];
  const online = list.filter((n) => n.online !== false);
  const activeFlows = Array.isArray(matrixSnapshot?.activeFlows) ? matrixSnapshot.activeFlows : [];
  const jobs = Array.isArray(activeJobs) ? activeJobs.filter(Boolean) : [];

  const busyByNodeId = new Map();
  for (const f of activeFlows) {
    const nid = f?.toNodeId || f?.fromNodeId;
    if (!nid) continue;
    const arr = busyByNodeId.get(nid) || [];
    const durSec = f.liveDurationMs ? `${Math.round(f.liveDurationMs / 1000)}s` : '';
    arr.push(`${f.actionLabel || f.actionType || 'đang chạy'}${f.model ? ` (${f.model})` : ''}${durSec ? ` • ${durSec}` : ''}`);
    busyByNodeId.set(nid, arr);
  }
  for (const j of jobs) {
    const nid = j?.leadAi?.nodeId;
    if (!nid) continue;
    const arr = busyByNodeId.get(nid) || [];
    arr.push(j.planSummary || String(j.instruction || 'Tác vụ').slice(0, 60));
    busyByNodeId.set(nid, arr);
  }
  for (const n of online) {
    if (n.busy || (Number(n.active_work?.count) || 0) > 0) {
      const arr = busyByNodeId.get(n.nodeId) || [];
      const tasks = Array.isArray(n.active_work?.tasks) ? n.active_work.tasks : [];
      if (tasks.length > 0) {
        for (const t of tasks.slice(0, 2)) arr.push(String(t?.title || t?.label || t || 'đang xử lý'));
      } else if (arr.length === 0) {
        arr.push(`đang xử lý ${Number(n.active_work?.count) || 1} tác vụ`);
      }
      busyByNodeId.set(n.nodeId, arr);
    }
  }

  const busyNodes = online.filter((n) => busyByNodeId.has(n.nodeId));
  const idleNodes = online.filter((n) => !busyByNodeId.has(n.nodeId));

  const brainTxt = orchestratorBrain?.node_id
    ? `${orchestratorBrain.display_name || orchestratorBrain.node_id} (${orchestratorBrain.model || orchestratorBrain.engine || 'auto'})`
    : 'Chưa ghim (tự động chọn)';

  const lines = [
    `📡 **Trạng thái Swarm trực tiếp:** ${online.length}/${list.length} máy online • ${busyNodes.length > 0 ? `${busyNodes.length} máy đang làm việc` : 'tất cả máy đang rảnh'}${jobs.length > 0 ? ` • ${jobs.length} job đang chạy` : ''}`,
    `🧠 **Não điều phối AI:** ${brainTxt}`
  ];

  if (busyNodes.length > 0) {
    lines.push('', '**Đang làm việc:**');
    for (const n of busyNodes) {
      const details = [...new Set(busyByNodeId.get(n.nodeId) || [])].slice(0, 2).join('; ');
      lines.push(`- ⏳ **${n.nodeName || n.nodeId}**: ${details}`);
    }
  }

  if (idleNodes.length > 0) {
    lines.push('', '**Đang rảnh / sẵn sàng:**');
    for (const n of idleNodes) {
      const roleTag = (n.deviceType === 'mobile' || n.platform === 'android') ? 'Android' : listNodeModelsSummary(n);
      lines.push(`- 🟢 **${n.nodeName || n.nodeId}** — ${roleTag}`);
    }
  }

  if (online.length === 0) {
    lines.push('', '- ⚪ Hiện chưa có máy nào đang online.');
  }

  return lines.join('\n');
}
