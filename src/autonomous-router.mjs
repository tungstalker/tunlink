import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  openUrlOnMachine,
  sendRemoteInput,
  normalizeRemoteInputPayload,
  executePowerAction,
  getClipboardText,
  setClipboardText,
  getLiveTelemetry,
  getTopProcesses,
  captureScreenJpeg,
  getActiveDesktopWindow,
  listDesktopWindows,
  focusDesktopWindow
} from './control.mjs';
import { runShell, extractJsonObject, isLocalAiFailureOrInadequate } from './executor.mjs';
import {
  inferNodeCapabilities,
  rankNodesForTask,
  annotateLeadWithCapabilities,
  isCapabilityRoutingEnabled,
  isVisionModel,
  getVisionModelsForNode,
  VISION_MODEL_MISSING_HINT
} from './capability-routing.mjs';
import { getSharedCircuitBreakers, nodeEngineKey, cliAccountKey } from './circuit-breaker.mjs';
import {
  isTechnicalSystemTaskPrompt,
  shouldTriggerImageGenIntent,
  shouldRouteVideoGenComfyBeforeStudio,
  isExplicitDesignStudioPrompt,
  selectBestComfyMediaWorker,
  rankEqualTierWithLoadBalance
} from './routing/index.mjs';
export { isLocalAiFailureOrInadequate };

const execFileAsync = promisify(execFile);

// =========================================================
// 1B. Dynamic Task-Based Local Model Matcher (Benchmark-Aware + Mesh Rotation!)
// =========================================================
const VALID_TASK_CATEGORIES = new Set(['vision', 'coding', 'reasoning', 'fast_chat']);
const CATEGORY_LABELS_VI = {
  coding: 'lập trình/code',
  reasoning: 'phân tích sâu/suy luận',
  vision: 'xử lý hình ảnh',
  fast_chat: 'chat nhanh'
};

export function classifyTaskCategory(instruction = '') {
  const lower = String(instruction || '').toLowerCase();
  const isCodeOrProjectCheck = /(code|lập trình|fix bug|sửa lỗi|debug|script|python|javascript|typescript|node|rust|kotlin|java\b|golang|c\+\+|html|css|sql|refactor|function|class\b|component|endpoint|api\b|patch|json|regex|git\b|docker|bash|powershell|unit test|test case|viết hàm|tối ưu code|review code|kiểm tra dự án|giao diện dự án|dev server)/i.test(lower);
  const explicitVisionInspection = /(đọc ảnh|xem ảnh|nhận diện ảnh|phân tích ảnh|ocr|multimodal|\bimage\b|\bphoto\b|\bpicture\b|\bdiagram\b|nhìn màn hình)/i.test(lower);
  if (
    explicitVisionInspection ||
    (!isCodeOrProjectCheck && /(ảnh|hình|screenshot|chụp màn hình|vision|biểu đồ ảnh)/i.test(lower))
  ) {
    return 'vision';
  }
  if (isCodeOrProjectCheck) {
    return 'coding';
  }
  if (
    /(phân tích sâu|kiến trúc|kế hoạch|so sánh|toán|logic|tối ưu|chiến lược|giải thích chi tiết|nghiên cứu|chứng minh|suy luận|đánh giá|thiết kế hệ thống|roadmap|benchmark|trade-?off|architecture|algorithm|\bmath\b|\bprove\b|deep dive|reasoning|analyze|complex)/i.test(
      lower
    )
  ) {
    return 'reasoning';
  }
  return 'fast_chat';
}

function normalizeModelTagName(modelName) {
  const clean = String(modelName || '').trim().toLowerCase();
  if (!clean) return '';
  return clean.includes(':') ? clean : `${clean}:latest`;
}

function lookupBenchmarkEntry(benchmarkMap, modelName) {
  if (!benchmarkMap || !modelName) return null;
  const target = String(modelName).trim();
  const targetLower = target.toLowerCase();
  const targetNorm = normalizeModelTagName(target);

  if (benchmarkMap instanceof Map) {
    if (benchmarkMap.has(target)) return benchmarkMap.get(target);
    for (const [k, v] of benchmarkMap.entries()) {
      const kl = String(k).toLowerCase();
      if (kl === targetLower || normalizeModelTagName(k) === targetNorm) return v;
    }
    return null;
  }

  if (typeof benchmarkMap === 'object') {
    if (benchmarkMap[target]) return benchmarkMap[target];
    for (const [k, v] of Object.entries(benchmarkMap)) {
      const kl = String(k).toLowerCase();
      if (kl === targetLower || normalizeModelTagName(k) === targetNorm) return v;
    }
  }
  return null;
}

function computeModelPriorScore(nameRaw, category) {
  const n = String(nameRaw || '').toLowerCase();
  let score = 40;
  if (category === 'vision') {
    if (/(vl|vision|llava|minicpm-v|pixtral|bakllava|moondream|qwen2\.5-vl|qwen2-vl|llama3\.2-vision|qwen4|mimo)/i.test(n)) {
      score += 48;
    } else if (/(gemma3|gemma-3|inkling|mistral-small3\.1)/i.test(n)) {
      score += 24;
    } else {
      score -= 15;
    }
  } else if (category === 'coding') {
    if (/(coder|codestral|devstral|starcoder|codellama|deepseek-coder|qwen2\.5-coder|qwen3-coder|qwen4)/i.test(n)) {
      score += 46;
    } else if (/(qwen3\.6|qwen3\.5|qwen3|qwen2\.5|deepseek|claude|llama3\.3|mistral|phi4|gemma3)/i.test(n)) {
      score += 24;
    }
    if (/(14b|24b|27b|32b|35b)/i.test(n)) score += 6;
  } else if (category === 'reasoning') {
    if (/(r1|qwq|think|reason|deepseek-r1|qwen4|qwen3\.6|qwen3\.5|qwen3|phi4|llama3\.3|o1|o3)/i.test(n)) {
      score += 44;
    } else if (/(qwen2\.5|gemma3|mistral)/i.test(n)) {
      score += 16;
    }
    if (/(14b|24b|27b|32b|35b|70b|72b)/i.test(n)) score += 14;
  } else {
    // fast_chat: prefer capable 7B-35B-A3B models over tiny <=3B models when available
    if (/(qwen4|35b-a3b)/i.test(n)) {
      score += 36;
    } else if (/(mini|flash|small|lite|(^|[:\-_])(?:7|8|9)b\b)/i.test(n)) {
      score += 34;
    } else if (/(qwen3\.6|qwen3\.5|qwen3|qwen2\.5|gemma|llama3\.2|phi)/i.test(n)) {
      score += 24;
    }
    if (/(^|[:\-_])(?:0\.5|1|1\.5|2|3)b\b/i.test(n)) {
      score -= 10;
    }
    if (/(70b|72b|32b)/i.test(n)) score -= 12;
  }
  return Math.max(10, Math.min(95, score));
}

function computeBenchmarkWeightedScore(bench, category, rotationMode) {
  const quality = Number(bench?.qualityScore) || Number(bench?.efficiencyScore) || 0;
  const speed = Number(bench?.speedScore) || 0;
  const resource = Number(bench?.resourceScore) || 0;
  const rawCat = Number(bench?.categoryScores?.[category]) || 0;

  let categoryOrQuality = quality;
  if (category === 'vision') {
    categoryOrQuality = rawCat > 0 ? rawCat : Math.min(35, quality * 0.45);
  } else if (rawCat > 0) {
    categoryOrQuality = rawCat * 0.65 + quality * 0.35;
  }

  if (rotationMode === 'speed_first') {
    return 0.65 * speed + 0.25 * categoryOrQuality + 0.10 * resource;
  }
  if (rotationMode === 'quality_first') {
    return 0.75 * categoryOrQuality + 0.15 * speed + 0.10 * resource;
  }
  if (rotationMode === 'resource_saver') {
    return 0.55 * resource + 0.25 * speed + 0.20 * categoryOrQuality;
  }
  // auto_smart (default)
  return 0.55 * categoryOrQuality + 0.30 * speed + 0.15 * resource;
}

export function pickBestModelForTask(instruction = '', availableModels = [], activeModel = '', options = {}) {
  const {
    benchmarkMap = null,
    rotationMode = 'auto_smart',
    categoryOverride = ''
  } = options && typeof options === 'object' ? options : {};

  const models = (Array.isArray(availableModels) ? availableModels : [])
    .map((m) => (typeof m === 'string' ? m.trim() : String(m?.name || '').trim()))
    .filter(Boolean);

  const category = VALID_TASK_CATEGORIES.has(categoryOverride)
    ? categoryOverride
    : classifyTaskCategory(instruction);
  const mode = ['auto_smart', 'speed_first', 'quality_first', 'resource_saver', 'manual'].includes(rotationMode)
    ? rotationMode
    : 'auto_smart';
  const catLabel = CATEGORY_LABELS_VI[category] || category;

  if (models.length === 0) {
    return {
      category,
      recommendedModel: activeModel || '',
      shouldSwitch: false,
      score: 0,
      reason: 'Không có model Ollama nào',
      candidates: []
    };
  }

  const activeLower = String(activeModel || '').trim().toLowerCase();
  let anyBenchmarked = false;

  const ranked = models
    .map((name) => {
      const priorScore = computeModelPriorScore(name, category);
      const bench = lookupBenchmarkEntry(benchmarkMap, name);
      const hasBenchmark = Boolean(
        bench &&
          (Number(bench.efficiencyScore) > 0 ||
            Number(bench.qualityScore) > 0 ||
            Number(bench.speedScore) > 0)
      );
      if (hasBenchmark) anyBenchmarked = true;

      let score = priorScore;
      let benchScore = 0;
      if (hasBenchmark) {
        benchScore = computeBenchmarkWeightedScore(bench, category, mode);
        score = benchScore * 0.75 + priorScore * 0.25;
      }

      const isActive = Boolean(activeLower && name.toLowerCase() === activeLower);
      if (isActive) {
        // Small tie-breaker for already-loaded model to avoid pointless VRAM thrashing
        score += mode === 'auto_smart' ? 6 : 4;
      }

      return {
        name,
        score: Math.round(score * 10) / 10,
        priorScore,
        benchScore: Math.round(benchScore * 10) / 10,
        hasBenchmark,
        isActive,
        efficiencyScore: Number(bench?.efficiencyScore) || 0,
        qualityScore: Number(bench?.qualityScore) || 0,
        speedScore: Number(bench?.speedScore) || 0,
        resourceScore: Number(bench?.resourceScore) || 0,
        tokensPerSec: Number(bench?.tokensPerSec) || 0,
        ttftMs: Number(bench?.ttftMs) || 0,
        grade: bench?.grade || '',
        categoryScore: Number(bench?.categoryScores?.[category]) || 0
      };
    })
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  const currentEntry = ranked.find((r) => r.isActive);

  if (models.length === 1) {
    return {
      category,
      recommendedModel: best.name,
      shouldSwitch: false,
      score: best.score,
      reason: `Chỉ có 1 model (${best.name})`,
      candidates: ranked
    };
  }

  if (mode === 'manual') {
    return {
      category,
      recommendedModel: activeModel || best.name,
      shouldSwitch: false,
      score: currentEntry ? currentEntry.score : best.score,
      reason: `Chế độ thủ công — giữ model ${activeModel || best.name}`,
      candidates: ranked
    };
  }

  const switchMargin = anyBenchmarked ? 8 : 12;
  const shouldSwitch = Boolean(
    best &&
      (!currentEntry || best.score - currentEntry.score >= switchMargin) &&
      best.name.toLowerCase() !== activeLower
  );

  const benchTag = best.hasBenchmark
    ? ` • ${best.efficiencyScore}đ, ${best.tokensPerSec} tok/s`
    : '';
  const reason = shouldSwitch
    ? `Tự đổi model sang ${best.name} (tối ưu ${catLabel}${benchTag})`
    : `Giữ model ${activeModel || best.name} (phù hợp ${catLabel}${currentEntry?.hasBenchmark ? ` • ${currentEntry.efficiencyScore}đ` : ''})`;

  return {
    category,
    recommendedModel: best.name,
    shouldSwitch,
    score: best.score,
    reason,
    candidates: ranked
  };
}

function resolveMeshBenchmark(benchmarkLookup, nodeId, modelName) {
  if (!benchmarkLookup || !nodeId || !modelName) return null;
  if (typeof benchmarkLookup === 'function') {
    return benchmarkLookup(nodeId, modelName) || benchmarkLookup(nodeId, normalizeModelTagName(modelName)) || null;
  }
  const key = `${nodeId}::${modelName}`;
  const keyLower = key.toLowerCase();
  const keyNorm = `${String(nodeId).trim()}::${normalizeModelTagName(modelName)}`.toLowerCase();
  if (benchmarkLookup instanceof Map) {
    if (benchmarkLookup.has(key)) return benchmarkLookup.get(key);
    for (const [k, v] of benchmarkLookup.entries()) {
      const kl = String(k).toLowerCase();
      if (kl === keyLower || kl === keyNorm) return v;
    }
    return null;
  }
  if (typeof benchmarkLookup === 'object') {
    if (benchmarkLookup[key]) return benchmarkLookup[key];
    for (const [k, v] of Object.entries(benchmarkLookup)) {
      const kl = String(k).toLowerCase();
      if (kl === keyLower || kl === keyNorm) return v;
    }
  }
  return null;
}

export function selectBestLocalModelAcrossMesh({
  instruction = '',
  categoryOverride = '',
  roster = [],
  benchmarkLookup = null,
  rotation = {},
  banditRouter = null,
  preferredNodeId = '',
  breakers = null,
  warmPool = null,
  telemetry = null
} = {}) {
  const category = VALID_TASK_CATEGORIES.has(categoryOverride)
    ? categoryOverride
    : classifyTaskCategory(instruction);
  const catLabel = CATEGORY_LABELS_VI[category] || category;
  const mode = ['auto_smart', 'speed_first', 'quality_first', 'resource_saver', 'bandit_adaptive', 'manual'].includes(rotation?.mode)
    ? rotation.mode
    : 'auto_smart';
  const allowCrossNode = rotation?.allowCrossNode !== false;
  const activeBreakers = breakers || getSharedCircuitBreakers();

  let desktopOllamaNodes = (Array.isArray(roster) ? roster : []).filter(
    (n) =>
      n &&
      n.deviceType !== 'mobile' &&
      n.platform !== 'android' &&
      n.ollamaAvailable &&
      Array.isArray(n.models) &&
      n.models.length > 0 &&
      activeBreakers.state(nodeEngineKey(n.nodeId, 'local-ai')).state !== 'open'
  );

  if (!allowCrossNode) {
    const selfOnly = desktopOllamaNodes.filter((n) => n.isSelf);
    if (selfOnly.length > 0) desktopOllamaNodes = selfOnly;
  }

  if (desktopOllamaNodes.length === 0) {
    return { category, recommended: null, candidates: [] };
  }

  // Build scored candidates across every eligible Ollama node in the mesh
  const candidates = [];
  for (const node of desktopOllamaNodes) {
    const perNodeBench = new Map();
    for (const m of node.models) {
      const mName = typeof m === 'string' ? m : m?.name;
      if (!mName) continue;
      const b = resolveMeshBenchmark(benchmarkLookup, node.nodeId, mName);
      if (b) perNodeBench.set(mName, b);
    }

    const picked = pickBestModelForTask(instruction, node.models, node.activeModel || '', {
      benchmarkMap: perNodeBench,
      rotationMode: mode,
      categoryOverride: category
    });

    const isBusy = Boolean(node.busy);
    const totalVram = Number(node.vramGb) || 0;
    const vramBonus = totalVram >= 20 ? 14 : totalVram >= 12 ? 8 : totalVram >= 8 ? 3 : (totalVram <= 4 ? -8 : 0);
    const vramFreeRaw = node.vram_free ?? node.hostSensor?.vram_free;
    const vramFree = vramFreeRaw !== undefined && vramFreeRaw !== null && vramFreeRaw !== '' ? Number(vramFreeRaw) : NaN;
    const vramFreePenalty = Number.isFinite(vramFree) && vramFree > 0 && vramFree < 2.0 ? -18 : 0;
    const localityBonus = node.isSelf ? 2 : 0;
    const preferredBonus = preferredNodeId && node.nodeId === preferredNodeId && !isBusy ? 10 : 0;
    const warmBonus = warmPool?.isWarm?.(node.nodeId) ? 4 : 0;
    const telScore = telemetry?.score?.(nodeEngineKey(node.nodeId, 'local-ai'));
    const telemetryBonus = Number.isFinite(telScore) ? Math.round((telScore - 0.5) * 8) : 0;
    const busyPenalty = isBusy ? -12 : 0;

    const loadedSet = new Set(
      (Array.isArray(node.loadedModels) ? node.loadedModels : [])
        .map((m) => String(typeof m === 'string' ? m : (m?.name || m?.model || '')).toLowerCase())
        .filter(Boolean)
    );
    const visionTask = category === 'vision';

    for (const c of picked.candidates || []) {
      const currentModel = node.activeModel || '';
      const candLower = String(c.name || '').toLowerCase();
      const sameAsCurrent = Boolean(currentModel && candLower && candLower === String(currentModel).toLowerCase());
      const isHotInVram = Boolean(candLower && (sameAsCurrent || loadedSet.has(candLower)));
      const candIsVision = /(vl|vision|llava|minicpm-v|pixtral|bakllava|moondream|gemma3|gemma-3|gemma4|gemma-4|llama4|qwen4|mimo)/i.test(candLower);
      const hotModelBonus = (mode !== 'manual' && totalVram >= 8 && isHotInVram && (!visionTask || candIsVision)) ? 12 : 0;
      const totalScore = Math.round((c.score + vramBonus + vramFreePenalty + hotModelBonus + localityBonus + preferredBonus + warmBonus + telemetryBonus + busyPenalty) * 10) / 10;
      const shouldSwitch =
        mode !== 'manual' &&
        !sameAsCurrent &&
        Boolean(picked.shouldSwitch || !currentModel);
      const detailParts = [];
      if (c.hasBenchmark) {
        detailParts.push(`${c.efficiencyScore}đ`);
        if (c.tokensPerSec > 0) detailParts.push(`${c.tokensPerSec} tok/s`);
      } else {
        detailParts.push(`ước lượng ${Math.round(c.priorScore)}đ`);
      }
      if (isBusy) detailParts.push('máy đang bận');
      if (vramFreePenalty < 0) detailParts.push(`VRAM trống thấp ${vramFree}GB`);
      if (hotModelBonus > 0) detailParts.push('model đang nóng trên VRAM');

      candidates.push({
        nodeId: node.nodeId,
        nodeName: node.nodeName,
        isSelf: Boolean(node.isSelf),
        busy: isBusy,
        vramGb: Number(node.vramGb) || 0,
        model: c.name,
        currentModel,
        shouldSwitch,
        score: totalScore,
        hasBenchmark: c.hasBenchmark,
        efficiencyScore: c.efficiencyScore,
        tokensPerSec: c.tokensPerSec,
        grade: c.grade,
        pinned: false,
        reason: `${node.nodeName} • ${c.name} tối ưu ${catLabel} (${detailParts.join(', ')})`
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Respect explicit task override pin (`nodeId::model` or `model`) if online & installed
  const overrideRaw = String(rotation?.taskOverrides?.[category] || '').trim();
  if (overrideRaw) {
    let pinnedNodeId = '';
    let pinnedModel = overrideRaw;
    if (overrideRaw.includes('::')) {
      const idx = overrideRaw.indexOf('::');
      pinnedNodeId = overrideRaw.slice(0, idx).trim();
      pinnedModel = overrideRaw.slice(idx + 2).trim();
    }
    const matchedPin = candidates.find(
      (c) =>
        (!pinnedNodeId || c.nodeId === pinnedNodeId) &&
        c.model.toLowerCase() === pinnedModel.toLowerCase()
    );
    if (matchedPin) {
      const pinnedRec = {
        ...matchedPin,
        pinned: true,
        shouldSwitch:
          mode !== 'manual' &&
          matchedPin.model.toLowerCase() !== String(matchedPin.currentModel || '').toLowerCase(),
        reason: `Đã ghim cố định cho tác vụ ${catLabel}: ${matchedPin.nodeName} • ${matchedPin.model}`
      };
      return {
        category,
        recommended: pinnedRec,
        candidates: [pinnedRec, ...candidates.filter((c) => c !== matchedPin)].slice(0, 20)
      };
    }
  }

  let best = candidates[0] || null;
  let explorationUsed = false;
  if (mode === 'bandit_adaptive' && banditRouter && typeof banditRouter.selectCandidate === 'function' && candidates.length > 0) {
    const banditPick = banditRouter.selectCandidate({
      taskCategory: category,
      candidates,
      benchmarkMap: (nId, m) => resolveMeshBenchmark(benchmarkLookup, nId, m)
    });
    if (banditPick?.chosen) {
      best = banditPick.chosen;
      explorationUsed = Boolean(banditPick.explorationUsed);
    }
  }
  const recommended = best
    ? {
        nodeId: best.nodeId,
        nodeName: best.nodeName,
        model: best.model,
        score: best.score,
        reason: best.reason,
        currentModel: best.currentModel,
        shouldSwitch: mode === 'manual' ? false : best.shouldSwitch,
        hasBenchmark: best.hasBenchmark,
        efficiencyScore: best.efficiencyScore,
        tokensPerSec: best.tokensPerSec,
        grade: best.grade,
        busy: best.busy,
        pinned: false,
        explorationUsed
      }
    : null;

  return {
    category,
    recommended,
    explorationUsed,
    candidates: candidates.slice(0, 20)
  };
}

// =========================================================
// 1. Smart Compute Brain Selector: Local AI vs External API vs Auto-Rotate vs Agent
// =========================================================
export function analyzePromptIntent(instruction = '') {
  const text = String(instruction || '').trim();
  const lower = text.toLowerCase();

  const isTechnicalSystemTask = isTechnicalSystemTaskPrompt(text);
  const wantsImageGen = shouldTriggerImageGenIntent(text) && !isExplicitDesignStudioPrompt(text);
  const wantsVideoGen = shouldRouteVideoGenComfyBeforeStudio(text);
  const wantsAndroidGemini = /(android gemini|gemini trên điện thoại|gemini điện thoại|gemini mobile|gemini android|dùng gemini (?:ở|trên) (?:đt|điện thoại|android|phone))/i.test(lower);
  const wantsAndroid = /(điện thoại|android|mobile|phone|trên máy điện thoại|mở app trên đt|zalo trên đt|thông báo điện thoại|pin điện thoại|chụp màn hình đt|vuốt màn hình)/i.test(lower);
  const wantsBrowser = /(trình duyệt|browser|mở web|mở trang|mở link|đọc web|đọc trang|đọc trình duyệt|điền form|webbrowser|web browser|https?:\/\/|tìm trên google|tìm kiếm trên mạng|youtube|facebook|shopee|tiktok|tra cứu web|lên web|mở chrome|mở edge|mở firefox)/i.test(lower);
  const wantsDesktopControl = /(điều khiển máy|mở phần mềm|mở ứng dụng|chụp màn hình|bấm chuột|dùng chuột|click|gõ phím|bàn phím|tự enter|tự bấm|tự đăng nhập|tự xác minh|cửa sổ|focus window|auto-?pilot|tắt tiếng|tăng âm|giảm âm|khóa màn hình|clipboard|khởi động|mở nod|mở unsloth|mở rustdesk|mở crossdesk|mở vscode|mở notepad|mở máy tính)/i.test(lower);
  const wantsCloudBackup = /(google drive|gg drive|onedrive|backup thiết bị|sao lưu thiết bị|khôi phục backup|github issue|github gist|tạo gist|đọc gmail|gửi gmail)/i.test(lower);
  const wantsCodeOrDeepWork = /(viết code|lập trình|sửa lỗi|fix bug|refactor|kiến trúc|phân tích sâu|triển khai|tạo tính năng|review code|tối ưu hiệu năng|thiết kế hệ thống|tài liệu chi tiết|dịch thuật dài)/i.test(lower);
  const wantsLocalPrivacy = /(nội bộ|local ai|ollama|strata|không gửi lên mạng|riêng tư|offline|mật khẩu|nhạy cảm)/i.test(lower);
  const wantsStrata = /\b(strata|strata ai)\b/i.test(lower);
  const wantsWebAi = /(bản web|web ai|gemini web|chatgpt web|claude web|ai studio|aistudio|perplexity web|deepseek web|mở gemini|dùng web ai)/i.test(lower);
  const wantsOnlineModel = !wantsLocalPrivacy && /(\bmodel online\b|\bonline\b|\bgọi.*\b(?:api|cli|claude|gemini|codex|openai|gpt|deepseek|grok|openrouter)\b|test kênh|kiểm tra kênh|tất cả kênh)/i.test(lower);
  const wantsApiOrRotate = wantsOnlineModel || /(dùng api|external api|xoay vòng|rotate|tiết kiệm token|claude|gemini|gpt|openai|deepseek|openrouter|groq|đẩy qua api|chuyển qua api|chuyển api|dùng api ngoài|tác vụ nặng.*api|antigravity|opencode|claude code)/i.test(lower);
  const wantsVm = /(máy ảo|virtual machine|\bvm\b|sandbox|container|docker|multipass|kvm|cô lập|môi trường ảo)/i.test(lower);

  let explicitCli = '';
  if (/\b(antigravity|agy)\b/i.test(lower)) explicitCli = 'agy';
  else if (/\b(claude code|claude cli)\b/i.test(lower)) explicitCli = 'claude';
  else if (/\b(opencode|open code)\b/i.test(lower)) explicitCli = 'opencode';
  else if (/\b(gemini cli)\b/i.test(lower)) explicitCli = 'gemini';
  else if (/\b(codex cli|\bcodex\b)\b/i.test(lower)) explicitCli = 'codex';

  let explicitEcosystem = '';
  if (/\bopenclaw\b/i.test(lower)) explicitEcosystem = 'openclaw';
  else if (/\bhermes\b/i.test(lower)) explicitEcosystem = 'hermes';
  else if (/\bunsloth\b/i.test(lower)) explicitEcosystem = 'unsloth';
  else if (/\bnod\b/i.test(lower) && !/\bnode\b/i.test(lower)) explicitEcosystem = 'nod';

  const isLongOrComplex = text.length > 260 || wantsCodeOrDeepWork || /(nhiều bước|tự chia việc|phân bổ|song song|kế hoạch)/i.test(lower);

  return {
    isTechnicalSystemTask,
    wantsImageGen,
    wantsVideoGen,
    wantsAndroidGemini,
    wantsAndroid,
    wantsBrowser,
    wantsDesktopControl,
    wantsCloudBackup,
    wantsCodeOrDeepWork,
    wantsLocalPrivacy,
    wantsStrata,
    wantsWebAi,
    wantsOnlineModel,
    wantsApiOrRotate,
    wantsVm,
    explicitCli,
    explicitEcosystem,
    isLongOrComplex
  };
}

function parseModelBillions(modelName = '') {
  const m = String(modelName || '').toLowerCase().match(/(\d+(?:\.\d+)?)b\b/);
  return m ? Number(m[1]) : 0;
}

export function assessTaskHeaviness(instruction = '', { localNode = null, contextLength = 0, projectFilesCount = 0 } = {}) {
  const text = String(instruction || '');
  const lower = text.toLowerCase();
  const reasons = [];
  let heavyScore = 0;

  if (text.length > 2400) {
    heavyScore += 50;
    reasons.push(`Prompt rất dài (${text.length} ký tự)`);
  } else if (text.length > 1200) {
    heavyScore += 25;
    reasons.push(`Prompt dài (${text.length} ký tự)`);
  }

  const ctxLen = Number(contextLength) || 0;
  if (ctxLen > 24000) {
    heavyScore += 45;
    reasons.push(`Ngữ cảnh lớn (${ctxLen} ký tự)`);
  } else if (ctxLen > 12000) {
    heavyScore += 25;
    reasons.push(`Ngữ cảnh trung bình-lớn (${ctxLen} ký tự)`);
  }

  if ((Number(projectFilesCount) || 0) > 40) {
    heavyScore += 15;
    reasons.push(`Dự án lớn (${projectFilesCount} file)`);
  }

  if (/(toàn bộ dự án|toàn bộ repo|toàn bộ codebase|toàn bộ mã nguồn|full.?repo|full.?codebase|rewrite|viết lại toàn bộ|migrate|di trú hệ thống|kiểm toán bảo mật|security audit|deep audit)/i.test(lower)) {
    heavyScore += 35;
    reasons.push('Tác vụ đa file / tái cấu trúc quy mô lớn');
  }
  if (/(refactor|kiến trúc|thiết kế hệ thống|phân tích sâu|tối ưu hiệu năng|giải thuật phức tạp|chứng minh|dịch thuật dài|báo cáo chi tiết)/i.test(lower)) {
    heavyScore += 20;
    reasons.push('Tác vụ suy luận / lập trình chuyên sâu');
  }

  const category = classifyTaskCategory(text);
  const models = Array.isArray(localNode?.models)
    ? localNode.models.map((m) => (typeof m === 'string' ? m : String(m?.name || ''))).filter(Boolean)
    : [];
  const ollamaOn = Boolean(localNode?.ollamaAvailable && models.length > 0);
  const activeModel = String(localNode?.activeModel || models[0] || '');
  const paramB = parseModelBillions(activeModel);
  const vramGb = Number(localNode?.vramGb) || 0;
  const ramGb = Number(localNode?.ramGb) || 0;

  let localCapability = 'none';
  if (ollamaOn) {
    if ((vramGb < 8 && ramGb < 16) || (paramB > 0 && paramB <= 8 && vramGb < 12)) {
      localCapability = 'weak';
    } else if (vramGb >= 12 || (vramGb >= 8 && paramB >= 14)) {
      localCapability = 'strong';
    } else {
      localCapability = 'medium';
    }
  }

  const hasVisionModel = (Array.isArray(localNode?.ollama?.models) && localNode.ollama.models.some((m) => isVisionModel(m))) ||
    models.some((m) => isVisionModel(m));
  const visionUnsupported = category === 'vision' && ollamaOn && !hasVisionModel;
  if (visionUnsupported) {
    reasons.push('Local AI chưa có model xử lý hình ảnh (Vision)');
  }
  if (ollamaOn && localNode?.busy && heavyScore >= 40) {
    reasons.push(`Local AI (${localNode.nodeName || 'GPU'}) đang bận`);
  }
  if (localCapability === 'weak' && heavyScore >= 45) {
    reasons.push(`Model/GPU cục bộ (${activeModel || 'nhỏ'}, ${vramGb}GB VRAM) không đủ tải`);
  }
  if (!ollamaOn) {
    reasons.push('Không có Local AI (Ollama) khả dụng');
  }

  heavyScore = Math.min(100, heavyScore);
  const exceedsLocalCapability = Boolean(
    localCapability === 'none' ||
    visionUnsupported ||
    (Boolean(localNode?.busy) && heavyScore >= 40) ||
    (localCapability === 'weak' && heavyScore >= 45) ||
    heavyScore >= 80
  );

  return {
    heavyScore,
    category,
    localCapability,
    visionUnsupported,
    exceedsLocalCapability,
    reasons
  };
}

export function compareLocalEnginesSpeed({ ollamaNode = null, strataInfo = null, strataProvider = null, preferredEngine = 'auto' } = {}) {
  const ollamaOn = Boolean(ollamaNode?.ollamaAvailable && (ollamaNode?.models?.length || 0) > 0);
  const strataOn = Boolean(strataInfo?.available || strataProvider);
  const pref = String(preferredEngine || 'auto').toLowerCase();
  if (!ollamaOn && !strataOn) {
    return { preferred: 'none', reason: 'Chưa có Local AI nào sẵn sàng.', ollama: null, strata: null };
  }
  if (pref === 'strata' && strataOn) {
    return {
      preferred: 'strata',
      reason: 'Người dùng chọn ưu tiên Strata AI (:11435).',
      ollama: ollamaOn ? { available: true, busy: Boolean(ollamaNode?.busy) } : null,
      strata: { available: true, latencyMs: strataInfo?.latencyMs ?? strataProvider?.avgLatencyMs ?? null }
    };
  }
  if (pref === 'ollama' && ollamaOn) {
    return {
      preferred: 'ollama',
      reason: 'Người dùng chọn ưu tiên Ollama (:11434).',
      ollama: { available: true, busy: Boolean(ollamaNode?.busy) },
      strata: strataOn ? { available: true, latencyMs: strataInfo?.latencyMs ?? strataProvider?.avgLatencyMs ?? null } : null
    };
  }
  if (strataOn && !ollamaOn) {
    return {
      preferred: 'strata',
      reason: 'Strata AI (:11435) đang sẵn sàng (Ollama offline).',
      ollama: null,
      strata: { available: true, latencyMs: strataInfo?.latencyMs ?? strataProvider?.avgLatencyMs ?? null }
    };
  }
  if (ollamaOn && !strataOn) {
    return {
      preferred: 'ollama',
      reason: 'Ollama (:11434) đang sẵn sàng.',
      ollama: { available: true, busy: Boolean(ollamaNode?.busy) },
      strata: null
    };
  }

  const strataTps = Number(strataProvider?.tokensPerSec || 0);
  const ollamaTps = Number(ollamaNode?.tokensPerSec || 0);
  const strataLat = Number(strataProvider?.avgLatencyMs || strataInfo?.latencyMs || 0);
  const ollamaLat = Number(ollamaNode?.latencyMs || 0);

  let preferred = 'ollama';
  let reason = 'Ollama & Strata cùng sẵn sàng — giữ cân bằng cục bộ.';
  if (ollamaNode?.busy) {
    preferred = 'strata';
    reason = `Ollama (${ollamaNode.nodeName || 'GPU'}) đang bận → xoay sang Strata AI (:11435).`;
  } else if (strataTps > 0 && ollamaTps > 0 && strataTps >= ollamaTps * 1.15) {
    preferred = 'strata';
    reason = `Strata AI nhanh hơn (${strataTps} tok/s vs Ollama ${ollamaTps} tok/s).`;
  } else if (strataLat > 0 && ollamaLat > 0 && strataLat <= ollamaLat * 0.85) {
    preferred = 'strata';
    reason = `Strata AI phản hồi nhanh hơn (${strataLat}ms vs Ollama ${ollamaLat}ms).`;
  }

  return {
    preferred,
    reason,
    ollama: { available: true, busy: Boolean(ollamaNode?.busy), latencyMs: ollamaLat || null, tokensPerSec: ollamaTps || null },
    strata: { available: true, latencyMs: strataLat || null, tokensPerSec: strataTps || null }
  };
}

function selectSmartComputeStrategyCore({
  instruction,
  roster = [],
  aiPool = null,
  preferredLead = null,
  workflowPolicy = null,
  contextLength = 0,
  projectFilesCount = 0,
  hasMedia = false,
  needsVision = false
}) {
  const intent = analyzePromptIntent(instruction);
  const poolState = aiPool ? aiPool.getPublicState() : null;
  const activeApis = (poolState?.apiProviders || []).filter((p) => p.enabled && !p.inCooldown && (p.hasKey || p.provider === 'strata' || p.provider === 'custom'));
  const onlineApis = activeApis.filter((p) => p.provider !== 'strata');
  const activeCliAccounts = (poolState?.cliAccounts || []).filter((a) => a.enabled && !a.inCooldown);
  const activeWebChannels = (poolState?.webAiChannels || []).filter((w) => w.enabled);
  const desktopNodes = roster.filter((r) => r.deviceType !== 'mobile' && r.platform !== 'android');
  const breakers = getSharedCircuitBreakers();
  const getLocalPrimaryEngineModel = (r) => {
    if (!r) return { engine: 'local-ai', model: '' };
    if (Array.isArray(r.splashModels) && r.splashModels.length > 0 && (r.splashAvailable || r.platform === 'darwin')) {
      return { engine: 'splash', model: r.splashModels[0] };
    }
    if (Array.isArray(r.omlxModels) && r.omlxModels.length > 0 && (r.omlxAvailable || r.platform === 'darwin')) {
      return { engine: 'omlx', model: r.omlxModels[0] };
    }
    if (r.ollamaAvailable && Array.isArray(r.models) && r.models.length > 0) {
      return { engine: 'local-ai', model: r.activeModel || r.models[0] };
    }
    return { engine: 'local-ai', model: r.activeModel || r.models?.[0] || '' };
  };
  const estimateLocalTierScore = (r) => {
    const { model } = getLocalPrimaryEngineModel(r);
    const raw = String(model || '').toLowerCase();
    const pm = raw.match(/(\d+(?:\.\d+)?)\s*b(?:\b|[-_:])/);
    let score = pm ? Math.min(200, Math.round(Number(pm[1]) * 3)) : 10;
    if (/qwen4|deepseek-r1|r1-distill|gpt-oss/.test(raw)) score += 35;
    else if (/qwen3|llama-?3\.3|gemma-?3|mistral-large/.test(raw)) score += 20;
    else if (/qwen2\.5|llama-?3\.2|coder/.test(raw)) score += 10;
    if (/\ba3b\b|moe/.test(raw)) score += 10;
    return score;
  };
  const localCandidates = desktopNodes
    .filter((r) => {
      if (String(r.preferredLocalEngine || 'auto').toLowerCase() === 'none') return false;
      const hasOllama = Boolean(r.ollamaAvailable && (r.models?.length || 0) > 0);
      const hasSplash = Boolean((r.splashAvailable || r.platform === 'darwin') && (r.splashModels?.length || 0) > 0);
      const hasOmlx = Boolean((r.omlxAvailable || r.platform === 'darwin') && (r.omlxModels?.length || 0) > 0);
      return hasOllama || hasSplash || hasOmlx;
    })
    .filter((r) => {
      const prim = getLocalPrimaryEngineModel(r);
      return breakers.state(nodeEngineKey(r.nodeId, prim.engine)).state !== 'open';
    });
  const useCapabilityRouting = isCapabilityRoutingEnabled();
  // Instruction-only heaviness so we can rank nodes before picking bestLocal.
  const preHeaviness = assessTaskHeaviness(instruction, {
    contextLength: Number(contextLength) || 0,
    projectFilesCount: Number(projectFilesCount) || 0
  });
  const effectiveCategory = (needsVision || hasMedia) ? 'vision' : preHeaviness.category;
  const capabilityRankedLocal = useCapabilityRouting
    ? rankNodesForTask(localCandidates, {
        instruction,
        category: effectiveCategory,
        heavyScore: preHeaviness.heavyScore,
        contextLength: Number(contextLength) || 0,
        needsVision: Boolean(needsVision || hasMedia),
        breakers
      })
    : [];
  const baseLocalOrder = capabilityRankedLocal.length > 0
    ? capabilityRankedLocal
    : [...localCandidates]
        .map((node) => ({ node, score: estimateLocalTierScore(node) }))
        .sort((a, b) => (b.score - a.score) || ((b.node.vramGb || 0) - (a.node.vramGb || 0)));
  const ollamaNodes = rankEqualTierWithLoadBalance(baseLocalOrder, {
    poolKey: `auto-local:${effectiveCategory || 'general'}`,
    scoreTolerance: 8,
    advanceCursor: true
  }).map((entry) => entry?.node || entry);
  const cliNodes = desktopNodes.filter((r) => (r.clis?.length || 0) > 0);
  const selfNode = desktopNodes.find((r) => r.isSelf) || desktopNodes[0] || roster[0];
  const strataProviders = activeApis.filter((p) => p.provider === 'strata');
  const strataRosterNode = desktopNodes.find((r) => String(r.preferredLocalEngine || 'auto').toLowerCase() !== 'none' && Boolean(r.strataAvailable)) || null;
  const hasStrata = Boolean(strataRosterNode || strataProviders.length > 0);
  const strataTargetNode = strataRosterNode || desktopNodes.find((r) => String(r.preferredLocalEngine || 'auto').toLowerCase() !== 'none') || selfNode || desktopNodes[0] || null;
  const strataModel = strataRosterNode?.strataModels?.[0] || strataProviders[0]?.model || 'auto';

  const quotaGraph = aiPool && typeof aiPool.buildCliQuotaGraph === 'function'
    ? aiPool.buildCliQuotaGraph({ nodes: roster })
    : null;
  const quotaById = new Map((quotaGraph?.items || []).map((it) => [it.id, it]));
  const isHealthyCli = (cliId, nodeId = '') => {
    const q = quotaById.get(cliId);
    if (q && (q.status === 'exhausted' || q.remainingPct <= 5)) return false;
    if (nodeId && breakers.state(nodeEngineKey(nodeId, cliId)).state === 'open') return false;
    if (aiPool?.breakers?.state?.(cliAccountKey(cliId, ''))?.state === 'open') return false;
    return true;
  };
  const pickBestCliForNode = (node) => {
    if (!node) return '';
    if (breakers.state(nodeEngineKey(node.nodeId, 'auto-rotate')).state === 'open') return '';
    const healthy = (node?.clis || []).filter((c) => isHealthyCli(c, node.nodeId));
    if (healthy.length === 0) return '';
    healthy.sort((a, b) => (quotaById.get(b)?.remainingPct ?? 100) - (quotaById.get(a)?.remainingPct ?? 100));
    return healthy[0];
  };
  const healthyCliNodes = cliNodes
    .map((n) => ({ node: n, bestCli: pickBestCliForNode(n) }))
    .filter((x) => Boolean(x.bestCli))
    .sort((a, b) => (quotaById.get(b.bestCli)?.remainingPct ?? 100) - (quotaById.get(a.bestCli)?.remainingPct ?? 100));

  const bestLocal = ollamaNodes[0] || null;
  const localStrong = Boolean(bestLocal && ((bestLocal.vramGb || 0) >= 8 || (bestLocal.ramGb || 0) >= 16));
  const preferExternal = Boolean(poolState?.rotation?.preferExternalApiOverLocal || workflowPolicy?.mode === 'cloud-first');
  const autoEscalate = poolState?.rotation?.autoEscalateLocalToApi !== false;
  const rotateWithWebAi = poolState?.rotation?.rotateWithWebAi !== false;

  const heaviness = assessTaskHeaviness(instruction, {
    localNode: bestLocal,
    contextLength,
    projectFilesCount
  });
  const escalationChain = [];
  if (onlineApis.length > 0) escalationChain.push('external-api');
  if (healthyCliNodes.length > 0 || activeCliAccounts.length > 0) escalationChain.push('auto-rotate');
  if (rotateWithWebAi && activeWebChannels.length > 0) escalationChain.push('web-ai');

  const visionLocalNodes = localCandidates.filter((r) => getVisionModelsForNode(r).length > 0);
  const visionRequired = Boolean(needsVision || hasMedia);
  if (visionRequired && visionLocalNodes.length === 0) {
    const canUseCloudVision = !intent.wantsLocalPrivacy && onlineApis.length > 0;
    if (!canUseCloudVision) {
      return {
        intent,
        heaviness: { ...heaviness, category: 'vision', visionUnsupported: true },
        escalationChain: [],
        visionUnavailable: true,
        leadAi: null,
        reason: VISION_MODEL_MISSING_HINT,
        recommendedWorkerEngine: 'none'
      };
    }
  }

  // Respect explicit user choice if they pinned a specific non-auto lead (unless user explicitly requested online models/CLIs or pinned local engine is offline)
  if (preferredLead?.nodeId && preferredLead.nodeId !== '__auto__' && preferredLead.engine && preferredLead.engine !== 'auto-smart') {
    const matched = roster.find((r) => r.nodeId === preferredLead.nodeId);
    if (matched) {
      // If the user sent an image/media and the pinned local node/model is text-only, auto-route to a Vision-capable node.
      const matchedVisionModels = getVisionModelsForNode(matched);
      const pinnedIsLocalText = ['local-ai', 'strata', 'basalt', 'magnitude'].includes(String(preferredLead.engine || '').toLowerCase());
      const pinnedModelIsVision = isVisionModel(preferredLead.model || matched.activeModel || '');
      if (visionRequired && pinnedIsLocalText && !pinnedModelIsVision) {
        if (matchedVisionModels.length > 0) {
          const pickedLocalVision = matchedVisionModels[0];
          return {
            intent,
            heaviness: { ...heaviness, category: 'vision', visionUnsupported: false },
            escalationChain,
            leadAi: {
              nodeId: matched.nodeId,
              nodeName: matched.nodeName,
              engine: 'local-ai',
              model: pickedLocalVision
            },
            reason: `👁️ Model đang chọn chỉ hỗ trợ text → tự động chuyển sang model Vision **${pickedLocalVision}** trên **${matched.nodeName}**`,
            recommendedWorkerEngine: 'local-ai'
          };
        }
        if (visionLocalNodes.length > 0) {
          const vNode = [...visionLocalNodes].sort((a, b) => (b.vramGb || 0) - (a.vramGb || 0))[0];
          const vModel = getVisionModelsForNode(vNode)[0];
          return {
            intent,
            heaviness: { ...heaviness, category: 'vision', visionUnsupported: false },
            escalationChain,
            leadAi: {
              nodeId: vNode.nodeId,
              nodeName: vNode.nodeName,
              engine: 'local-ai',
              model: vModel
            },
            reason: `👁️ Máy **${matched.nodeName}** chỉ có model text → tự động chuyển sang **${vNode.nodeName} (${vModel})** có Vision`,
            recommendedWorkerEngine: 'local-ai'
          };
        }
      }
      let effEngine = preferredLead.engine;
      let effModel = preferredLead.model || matched.activeModel || matched.models?.[0] || '';
      const matchedPrefLocal = String(matched.preferredLocalEngine || 'auto').toLowerCase();
      if (matchedPrefLocal === 'none' && (effEngine === 'local-ai' || effEngine === 'strata')) {
        if (onlineApis.length > 0 && selfNode) {
          effEngine = 'external-api';
          effModel = onlineApis[0].model || onlineApis[0].name;
        } else if (healthyCliNodes.length > 0) {
          effEngine = 'auto-rotate';
          effModel = healthyCliNodes[0].bestCli;
        } else if (activeWebChannels.length > 0) {
          effEngine = 'web-ai';
          effModel = activeWebChannels[0].name;
        }
      } else if (effEngine === 'local-ai' && matchedPrefLocal === 'strata' && matched.strataAvailable && !/\bollama\b/i.test(instruction)) {
        effEngine = 'strata';
        effModel = matched.strataModels?.[0] || 'auto';
      } else if (effEngine === 'strata' && matchedPrefLocal === 'ollama' && matched.ollamaAvailable && !intent.wantsStrata) {
        effEngine = 'local-ai';
        effModel = matched.activeModel || matched.models?.[0] || '';
      }

      if (intent.wantsOnlineModel && (effEngine === 'local-ai' || effEngine === 'strata')) {
        if (onlineApis.length > 0 && selfNode) {
          effEngine = 'external-api';
          effModel = onlineApis[0].model || onlineApis[0].name;
        } else if (healthyCliNodes.length > 0) {
          effEngine = 'auto-rotate';
          effModel = healthyCliNodes[0].bestCli;
        } else if (activeWebChannels.length > 0) {
          effEngine = 'web-ai';
          effModel = activeWebChannels[0].name;
        }
      }

      const pinnedLocalDead =
        (effEngine === 'strata' && !matched.strataAvailable) ||
        (effEngine === 'basalt' && !matched.basaltAvailable) ||
        (effEngine === 'magnitude' && !matched.magnitudeAvailable) ||
        (effEngine === 'local-ai' && !matched.ollamaAvailable);
      const isPinnedCli = ['auto-rotate', 'gemini', 'claude', 'codex', 'agy', 'opencode', 'openclaw', 'hermes'].includes(effEngine);
      const altLocalCli = pickBestCliForNode(matched);
      const pinnedCliDead = isPinnedCli && (
        effEngine === 'auto-rotate'
          ? !altLocalCli
          : !isHealthyCli(effEngine, matched.nodeId)
      );
      if (pinnedCliDead) {
        if (altLocalCli) {
          effEngine = 'auto-rotate';
          effModel = altLocalCli;
        } else if (healthyCliNodes.length > 0) {
          effEngine = 'auto-rotate';
          effModel = healthyCliNodes[0].bestCli;
        } else if (bestLocal) {
          effEngine = 'local-ai';
          effModel = bestLocal.activeModel || bestLocal.models?.[0] || '';
        } else if (onlineApis.length > 0 && selfNode && !intent.wantsLocalPrivacy) {
          effEngine = 'external-api';
          effModel = onlineApis[0].model || onlineApis[0].name;
        }
      } else if (pinnedLocalDead && !intent.wantsLocalPrivacy) {
        if (matched.ollamaAvailable && effEngine !== 'local-ai') {
          effEngine = 'local-ai';
          effModel = matched.activeModel || matched.models?.[0] || '';
        } else if (matched.strataAvailable && effEngine !== 'strata') {
          effEngine = 'strata';
          effModel = matched.strataModels?.[0] || 'auto';
        } else if (matched.basaltAvailable && effEngine !== 'basalt') {
          effEngine = 'basalt';
          effModel = matched.basaltModels?.[0] || 'auto';
        } else if (matched.magnitudeAvailable && effEngine !== 'magnitude') {
          effEngine = 'magnitude';
          effModel = matched.magnitudeModels?.[0] || 'auto';
        } else if (onlineApis.length > 0 && selfNode) {
          effEngine = 'external-api';
          effModel = onlineApis[0].model || onlineApis[0].name;
        } else if (healthyCliNodes.length > 0) {
          effEngine = 'auto-rotate';
          effModel = healthyCliNodes[0].bestCli;
        } else if (activeWebChannels.length > 0) {
          effEngine = 'web-ai';
          effModel = activeWebChannels[0].name;
        }
      }

      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: pinnedCliDead && effEngine === 'local-ai' && bestLocal
            ? bestLocal.nodeId
            : (pinnedCliDead && !altLocalCli && effEngine === 'auto-rotate' && healthyCliNodes[0]
                ? healthyCliNodes[0].node.nodeId
                : ((!pinnedCliDead && effEngine === 'auto-rotate' && healthyCliNodes[0]) ? healthyCliNodes[0].node.nodeId : matched.nodeId)),
          nodeName: pinnedCliDead && effEngine === 'local-ai' && bestLocal
            ? bestLocal.nodeName
            : (pinnedCliDead && !altLocalCli && effEngine === 'auto-rotate' && healthyCliNodes[0]
                ? healthyCliNodes[0].node.nodeName
                : ((!pinnedCliDead && effEngine === 'auto-rotate' && healthyCliNodes[0]) ? healthyCliNodes[0].node.nodeName : matched.nodeName)),
          engine: effEngine,
          model: effModel
        },
        reason: pinnedCliDead
          ? `CLI ${preferredLead.engine} trên ${matched.nodeName} đang hết quota/cooldown → tự chuyển sang ${effEngine}`
          : (pinnedLocalDead
              ? `Kênh ${preferredLead.engine} trên ${matched.nodeName} đang tắt → tự chuyển sang ${effEngine}`
              : `Dùng AI điều phối đã chọn (${matched.nodeName} • ${effEngine})`),
        recommendedWorkerEngine: effEngine
      };
    }
  }

  // Case 0A1: AI Image / Video Generation (prefer Local/Swarm ComfyUI before Gemini/Cloud API)
  if ((intent.wantsImageGen || intent.wantsVideoGen) && (selfNode || roster[0])) {
    const mediaKind = intent.wantsVideoGen && !intent.wantsImageGen ? 'video' : 'image';
    const comfyPick = selectBestComfyMediaWorker(roster, { mediaKind });
    if (comfyPick) {
      const label = mediaKind === 'video' ? 'video' : 'ảnh';
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: comfyPick.node.nodeId,
          nodeName: comfyPick.node.nodeName,
          engine: 'image-gen',
          model: comfyPick.presetId
        },
        reason: `🎨 Yêu cầu tạo ${label} AI → route thẳng tới ComfyUI (${comfyPick.node.nodeName} • ${comfyPick.presetId})`,
        recommendedWorkerEngine: 'image-gen'
      };
    }
    if (intent.wantsImageGen) {
      const host = selfNode || desktopNodes[0] || roster[0];
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: host.nodeId,
          nodeName: host.nodeName,
          engine: 'image-gen',
          model: 'Gemini / Imagen'
        },
        reason: '🎨 Yêu cầu tạo ảnh AI → dùng Gemini/Imagen API miễn phí (hoặc fallback kênh Web)',
        recommendedWorkerEngine: 'image-gen'
      };
    }
  }

  // Case 0A2: Android Gemini Worker (use Gemini app on linked Android phone)
  if (intent.wantsAndroidGemini) {
    const androidNode = roster.find((r) => r.platform === 'android' || r.deviceType === 'mobile');
    if (androidNode) {
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: androidNode.nodeId,
          nodeName: androidNode.nodeName,
          engine: 'android-gemini',
          model: 'Gemini Android'
        },
        reason: `💎 Chạy qua ứng dụng Gemini trên điện thoại "${androidNode.nodeName}"`,
        recommendedWorkerEngine: 'android-gemini'
      };
    }
  }

  // Case 0A3: Explicit Strata AI (:11435) request
  if (intent.wantsStrata && hasStrata && strataTargetNode) {
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: strataTargetNode.nodeId,
        nodeName: strataTargetNode.nodeName,
        engine: 'strata',
        model: strataModel
      },
      reason: `⚡ Dùng Strata AI (:11435) trên ${strataTargetNode.nodeName} theo yêu cầu`,
      recommendedWorkerEngine: 'strata'
    };
  }

  // Case 0A: Explicit Web AI ("bản web", Gemini Web, ChatGPT Web...)
  if (intent.wantsWebAi && activeWebChannels.length > 0 && selfNode) {
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: selfNode.nodeId,
        nodeName: selfNode.nodeName,
        engine: 'web-ai',
        model: activeWebChannels[0].name
      },
      reason: `Mở & xoay vòng AI Bản Web (${activeWebChannels[0].name}) theo yêu cầu`,
      recommendedWorkerEngine: 'web-ai'
    };
  }

  // Case 0B: Explicit CLI / Software request (Antigravity, Claude Code, OpenCode, Gemini CLI, Codex)
  if (intent.explicitCli && isHealthyCli(intent.explicitCli)) {
    const cliHost = desktopNodes.find((n) => (n.clis || []).includes(intent.explicitCli));
    if (cliHost) {
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: cliHost.nodeId,
          nodeName: cliHost.nodeName,
          engine: intent.explicitCli,
          model: intent.explicitCli
        },
        reason: `Dùng phần mềm ${intent.explicitCli.toUpperCase()} trên ${cliHost.nodeName} theo yêu cầu`,
        recommendedWorkerEngine: intent.explicitCli
      };
    }
  }

  // Case 1: Strict local privacy requested -> respect preferredLocalEngine (Strata vs Ollama)
  const prefEngCase1 = String(bestLocal?.preferredLocalEngine || strataRosterNode?.preferredLocalEngine || 'auto').toLowerCase();
  if (intent.wantsLocalPrivacy && prefEngCase1 === 'strata' && hasStrata && strataTargetNode) {
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: strataTargetNode.nodeId,
        nodeName: strataTargetNode.nodeName,
        engine: 'strata',
        model: strataModel
      },
      reason: `Ưu tiên Strata AI (${strataTargetNode.nodeName} • :11435) để bảo mật cục bộ`,
      recommendedWorkerEngine: 'strata'
    };
  }
  if (intent.wantsLocalPrivacy && bestLocal) {
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: bestLocal.nodeId,
        nodeName: bestLocal.nodeName,
        engine: 'local-ai',
        model: bestLocal.activeModel || bestLocal.models[0]
      },
      reason: `Ưu tiên Local AI (${bestLocal.nodeName} • ${bestLocal.activeModel || bestLocal.models[0]}) để bảo mật cục bộ`,
      recommendedWorkerEngine: 'local-ai'
    };
  }

  // Case 1A: Heavy Task Offload or explicit Online Request -> push to Online External API / CLI Rotation / Web Bridge!
  const bridgeWebChannels = activeWebChannels.filter((w) => w.hasBridge);
  if (
    !intent.wantsLocalPrivacy &&
    (intent.wantsOnlineModel || (autoEscalate && bestLocal && heaviness.exceedsLocalCapability)) &&
    (onlineApis.length > 0 || healthyCliNodes.length > 0 || (rotateWithWebAi && bridgeWebChannels.length > 0))
  ) {
    const whyHeavy = intent.wantsOnlineModel ? 'Yêu cầu gọi model Online' : (heaviness.reasons[0] || 'Tác vụ nặng vượt khả năng Local AI');
    if (onlineApis.length > 0 && selfNode) {
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: selfNode.nodeId,
          nodeName: selfNode.nodeName,
          engine: 'external-api',
          model: onlineApis[0].model || onlineApis[0].name
        },
        reason: `⚡ ${whyHeavy} → Dùng External API (${onlineApis[0].name})`,
        recommendedWorkerEngine: (activeCliAccounts.length > 0 || healthyCliNodes.length > 0) ? 'auto-rotate' : 'external-api'
      };
    }
    if (healthyCliNodes.length > 0) {
      const { node: n, bestCli } = healthyCliNodes[0];
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          engine: 'auto-rotate',
          model: bestCli
        },
        reason: `⚡ ${whyHeavy} → Xoay vòng CLI Online (${bestCli})`,
        recommendedWorkerEngine: 'auto-rotate'
      };
    }
    if (rotateWithWebAi && bridgeWebChannels.length > 0 && selfNode) {
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: selfNode.nodeId,
          nodeName: selfNode.nodeName,
          engine: 'web-ai',
          model: bridgeWebChannels[0].name
        },
        reason: `⚡ ${whyHeavy} → Dùng Bản Web (${bridgeWebChannels[0].name})`,
        recommendedWorkerEngine: 'web-ai'
      };
    }
  }

  // Case 1B: Strong Local GPU available and user did NOT explicitly request External API / Cloud-First -> compare Ollama vs Strata speed & user preference!
  const prefLocalEng = String(bestLocal?.preferredLocalEngine || strataRosterNode?.preferredLocalEngine || 'auto').toLowerCase();
  if ((bestLocal || hasStrata) && (localStrong || hasStrata) && !intent.wantsApiOrRotate && !preferExternal) {
    if (hasStrata && strataTargetNode) {
      const cmp = compareLocalEnginesSpeed({
        ollamaNode: bestLocal,
        strataInfo: strataRosterNode ? { available: true, latencyMs: strataRosterNode.strataLatencyMs || 0 } : null,
        strataProvider: strataProviders[0] || null,
        preferredEngine: prefLocalEng
      });
      if (cmp.preferred === 'strata') {
        return {
          intent,
          heaviness,
          escalationChain,
          leadAi: {
            nodeId: strataTargetNode.nodeId,
            nodeName: strataTargetNode.nodeName,
            engine: 'strata',
            model: strataModel
          },
          reason: `⚡ ${cmp.reason}`,
          recommendedWorkerEngine: 'strata'
        };
      }
      if (cmp.preferred === 'ollama' && prefLocalEng === 'ollama' && bestLocal) {
        return {
          intent,
          heaviness,
          escalationChain,
          leadAi: {
            nodeId: bestLocal.nodeId,
            nodeName: bestLocal.nodeName,
            engine: 'local-ai',
            model: bestLocal.activeModel || bestLocal.models[0]
          },
          reason: `🦙 ${cmp.reason}`,
          recommendedWorkerEngine: 'local-ai'
        };
      }
    }
    if (bestLocal && localStrong) {
      const prim = getLocalPrimaryEngineModel(bestLocal);
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: bestLocal.nodeId,
          nodeName: bestLocal.nodeName,
          engine: prim.engine,
          model: prim.model
        },
        reason: `Ưu tiên Local AI (${bestLocal.nodeName} • ${prim.model}${bestLocal.vramGb ? `, ${bestLocal.vramGb}GB VRAM` : ''}) miễn phí & sẵn sàng`,
        recommendedWorkerEngine: prim.engine
      };
    }
  }

  // Case 2: Explicit API/Rotate request, cloud-first policy, OR heavy reasoning when local GPU is weak/unavailable
  if ((intent.wantsApiOrRotate || preferExternal || (intent.isLongOrComplex && !localStrong)) && (activeApis.length > 0 || activeCliAccounts.length >= 2 || healthyCliNodes.length > 0)) {
    // Prefer External API Pool for fast JSON planning if available, and auto-rotate for heavy CLI execution
    if (activeApis.length > 0 && selfNode) {
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: selfNode.nodeId,
          nodeName: selfNode.nodeName,
          engine: 'external-api',
          model: activeApis[0].model || activeApis[0].name
        },
        reason: activeApis.length >= 2
          ? `Tác vụ phức tạp → Dùng & xoay vòng ${activeApis.length} External API (${activeApis[0].name})`
          : `Tác vụ phức tạp → Dùng External API (${activeApis[0].name} • ${activeApis[0].model})`,
        recommendedWorkerEngine: (activeCliAccounts.length > 0 || healthyCliNodes.length > 0) ? 'auto-rotate' : 'external-api'
      };
    }
    if (healthyCliNodes.length > 0) {
      const { node: n, bestCli } = healthyCliNodes[0];
      const qPct = quotaById.get(bestCli)?.remainingPct;
      return {
        intent,
        heaviness,
        escalationChain,
        leadAi: {
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          engine: 'auto-rotate',
          model: bestCli
        },
        reason: `Tự xoay vòng CLI (${bestCli}${typeof qPct === 'number' ? ` còn ${qPct}% quota` : ''}) để tiết kiệm token & tránh giới hạn`,
        recommendedWorkerEngine: 'auto-rotate'
      };
    }
  }

  // Case 3: Local GPU / Apple Silicon engine available -> default fast, zero-cost Local AI!
  if (bestLocal) {
    const prim = getLocalPrimaryEngineModel(bestLocal);
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: bestLocal.nodeId,
        nodeName: bestLocal.nodeName,
        engine: prim.engine,
        model: prim.model
      },
      reason: localStrong
        ? `Dùng Local AI miễn phí & nhanh trên ${bestLocal.nodeName} (${prim.model})`
        : `Dùng Local AI trên ${bestLocal.nodeName} (${prim.model})${activeApis.length > 0 ? ' — sẵn sàng chuyển External API khi cần' : ''}`,
      recommendedWorkerEngine: activeApis.length > 0 && intent.isLongOrComplex ? 'external-api' : prim.engine
    };
  }

  // Case 4: No Local Ollama -> fallback to External API Pool -> Auto-Rotate CLI (healthy quota) -> Web AI
  if (activeApis.length > 0 && selfNode) {
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: selfNode.nodeId,
        nodeName: selfNode.nodeName,
        engine: 'external-api',
        model: activeApis[0].model || activeApis[0].name
      },
      reason: `Chưa bật Ollama cục bộ → Tự chuyển sang External API (${activeApis[0].name})`,
      recommendedWorkerEngine: 'external-api'
    };
  }

  if (healthyCliNodes.length > 0) {
    const { node: n, bestCli } = healthyCliNodes[0];
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        engine: 'auto-rotate',
        model: bestCli
      },
      reason: `Dùng xoay vòng CLI (${bestCli}) trên ${n.nodeName}`,
      recommendedWorkerEngine: 'auto-rotate'
    };
  }

  if (rotateWithWebAi && activeWebChannels.length > 0 && selfNode) {
    return {
      intent,
      heaviness,
      escalationChain,
      leadAi: {
        nodeId: selfNode.nodeId,
        nodeName: selfNode.nodeName,
        engine: 'web-ai',
        model: activeWebChannels[0].name
      },
      reason: `Chưa có Local AI/API → Chuyển sang AI Bản Web (${activeWebChannels[0].name})`,
      recommendedWorkerEngine: 'web-ai'
    };
  }

  return {
    intent,
    heaviness,
    escalationChain,
    leadAi: selfNode
      ? { nodeId: selfNode.nodeId, nodeName: selfNode.nodeName, engine: 'local-ai', model: '' }
      : null,
    reason: 'Không tìm thấy Local AI hay External API khả dụng',
    recommendedWorkerEngine: 'local-ai'
  };
}

// Public entry point: adds tier/capabilities/maxContext to the chosen lead so
// callers (chat UI, diagnostics, worker allocator) can see why it was picked.
export function selectSmartComputeStrategy(options = {}) {
  const result = selectSmartComputeStrategyCore(options);
  if (result?.leadAi) {
    const matched = (Array.isArray(options.roster) ? options.roster : [])
      .find((r) => r && r.nodeId === result.leadAi.nodeId);
    if (matched) {
      result.leadAi = annotateLeadWithCapabilities(result.leadAi, matched);
    } else if (!result.leadAi.capabilities) {
      result.leadAi = {
        ...result.leadAi,
        tier: 'cloud',
        capabilities: ['cloud'],
        maxContext: 0,
        isLocalGPU: false
      };
    }
  }
  return result;
}

// =========================================================
// 2. Computer & Browser Action Executor (Local PC or Remote Peer!)
// =========================================================
function launchDesktopAppLocal(appQuery = '') {
  const q = String(appQuery || '').trim();
  if (!q) throw new Error('Thiếu tên ứng dụng cần mở.');
  const lower = q.toLowerCase();

  if (process.platform === 'win32') {
    const winPresets = {
      chrome: 'chrome',
      edge: 'msedge',
      firefox: 'firefox',
      notepad: 'notepad',
      calc: 'calc',
      calculator: 'calc',
      explorer: 'explorer',
      cmd: 'cmd',
      powershell: 'powershell',
      vscode: 'code',
      code: 'code',
      paint: 'mspaint',
      taskmgr: 'taskmgr',
      settings: 'ms-settings:',
      rustdesk: 'C:\\Program Files\\RustDesk\\rustdesk.exe',
      crossdesk: 'C:\\Program Files\\CrossDesk\\CrossDesk.exe',
      unsloth: 'D:\\Unsloth\\unsloth-studio.exe',
      nod: `${process.env.LOCALAPPDATA || ''}\\Programs\\nod\\nod.exe`
    };
    const target = winPresets[lower] || q;
    spawn('cmd.exe', ['/c', 'start', '', target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return { ok: true, launched: target };
  }

  if (process.platform === 'darwin') {
    spawn('open', ['-a', q], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, launched: q };
  }

  spawn('sh', ['-lc', `nohup ${q} >/dev/null 2>&1 &`], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, launched: q };
}

async function fetchWebSummary(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('URL phải bắt đầu bằng http:// hoặc https://');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TunLink-Agent/5.1' }
    });
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : url;
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2500);
    return { ok: true, url, status: res.status, title, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeLocalComputerAction(
  actionSpec = {},
  { ecosystem = null, browserAgent = null, cliAutoPilot = null, readAccountOtpFn = null, authAssist = null } = {}
) {
  const act = String(actionSpec.action || actionSpec.type || actionSpec.cmd || '').toLowerCase();

  if (act === 'open_url') {
    const url = String(actionSpec.url || '').trim();
    if (browserAgent && typeof browserAgent.open === 'function') {
      const out = await browserAgent.open({
        url,
        headless: Boolean(actionSpec.headless),
        desktopLaunch: actionSpec.desktopLaunch !== false
      });
      if (out?.hasCaptcha && authAssist) {
        try {
          authAssist.createSession({
            service: 'Web Browser CAPTCHA',
            verifyUrl: out.url || url,
            requestedBy: 'ai',
            notes: out.captchaReason || 'Trang web yêu cầu xác minh người thật (CAPTCHA).'
          });
        } catch {}
      }
      return {
        ok: out?.ok !== false,
        browserData: out,
        output: `🌐 Đã mở trình duyệt (${out.backend || 'browser'}) tới: ${out.url || url}${out.title ? ` — "${out.title}"` : ''}${out.hasCaptcha ? `\n⚠️ ${out.captchaReason}` : ''}`
      };
    }
    const res = await openUrlOnMachine(url);
    return { ok: true, output: `🌐 Đã mở trình duyệt tới: ${res.url}` };
  }

  if (act === 'browser_open') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.open({
      url: actionSpec.url || '',
      headless: Boolean(actionSpec.headless),
      profileName: actionSpec.profileName || 'default',
      desktopLaunch: actionSpec.desktopLaunch !== false
    });
    if (out?.hasCaptcha && authAssist) {
      try {
        authAssist.createSession({
          service: 'Web Browser CAPTCHA',
          verifyUrl: out.url || actionSpec.url || '',
          requestedBy: 'ai',
          notes: out.captchaReason || 'Trang web yêu cầu xác minh người thật (CAPTCHA).'
        });
      } catch {}
    }
    return {
      ok: out?.ok !== false,
      browserData: out,
      output: `🌐 [${out.backend}] ${out.title || out.url} (${(out.elements || []).length} phần tử tương tác)`
    };
  }

  if (act === 'browser_read') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.readPage({
      maxChars: Number(actionSpec.maxChars || 5000),
      includeElements: actionSpec.includeElements !== false,
      includeScreenshot: Boolean(actionSpec.includeScreenshot),
      fromActiveWindow: Boolean(actionSpec.fromActiveWindow)
    });
    if (out?.hasCaptcha && authAssist) {
      try {
        authAssist.createSession({
          service: 'Web Browser CAPTCHA',
          verifyUrl: out.url || '',
          requestedBy: 'ai',
          notes: out.captchaReason || 'Trang web yêu cầu xác minh người thật (CAPTCHA).'
        });
      } catch {}
    }
    const elsPreview = (out.elements || [])
      .slice(0, 15)
      .map((e) => `[#${e.idx}] <${e.tag}> ${e.text || e.placeholder || e.selector}${e.href ? ` (${e.href.slice(0, 60)})` : ''}`)
      .join('\n');
    return {
      ok: out?.ok !== false,
      browserData: out,
      output: `🌐 **${out.title || '(Trang web)'}** (${out.url || ''})\n${String(out.text || '').slice(0, 1500)}${elsPreview ? `\n\nPhần tử tương tác:\n${elsPreview}` : ''}`
    };
  }

  if (act === 'browser_click') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.click({
      selector: actionSpec.selector || '',
      idx: Number(actionSpec.idx || 0),
      text: actionSpec.text || '',
      x: actionSpec.x,
      y: actionSpec.y
    });
    return {
      ok: out?.ok !== false,
      browserData: out,
      output: `🖱️ Đã bấm trên trình duyệt: ${out.clicked || actionSpec.selector || actionSpec.text || actionSpec.idx}`
    };
  }

  if (act === 'browser_fill') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.fill({
      selector: actionSpec.selector || '',
      idx: Number(actionSpec.idx || 0),
      text: actionSpec.text || '',
      value: actionSpec.value ?? actionSpec.input ?? '',
      submit: Boolean(actionSpec.submit)
    });
    return {
      ok: out?.ok !== false,
      browserData: out,
      output: `⌨️ Đã điền ô "${out.filled || actionSpec.selector || actionSpec.text || actionSpec.idx}" trên trình duyệt.`
    };
  }

  if (act === 'browser_key') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.pressKey({ key: actionSpec.key || 'Enter' });
    return { ok: out?.ok !== false, output: `⌨️ Đã bấm phím "${out.key}" trên trình duyệt.` };
  }

  if (act === 'browser_scroll') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.scroll({ deltaY: Number(actionSpec.deltaY ?? actionSpec.delta ?? 500) });
    return { ok: out?.ok !== false, output: `📜 Đã cuộn trang (${out.deltaY}px).` };
  }

  if (act === 'browser_wait') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.waitFor({
      text: actionSpec.text || '',
      selector: actionSpec.selector || '',
      timeoutMs: Number(actionSpec.timeoutMs || 8000)
    });
    return { ok: out?.ok !== false, browserData: out, output: `⏳ Đã thấy "${out.matched}" trên trang web.` };
  }

  if (act === 'browser_eval') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.evalJs({ expression: actionSpec.expression || actionSpec.code || '' });
    return { ok: out?.ok !== false, output: `🧪 JS result: ${JSON.stringify(out.value).slice(0, 1200)}` };
  }

  if (act === 'browser_screenshot') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const out = await browserAgent.screenshot();
    return { ok: out?.ok !== false, browserData: out, output: `📸 Đã chụp trình duyệt (${out.backend}).` };
  }

  if (act === 'browser_status') {
    if (!browserAgent) throw new Error('BrowserAgent chưa được khởi tạo.');
    const st = browserAgent.getStatus();
    return { ok: true, browserData: st, output: `🌐 Browser [${st.backend}]: ${st.active ? st.url : 'chưa mở trang nào'}` };
  }

  if (act === 'browser_close') {
    if (!browserAgent) return { ok: true, output: '🌐 Trình duyệt đã đóng.' };
    await browserAgent.close();
    return { ok: true, output: '🌐 Đã đóng phiên trình duyệt tự động.' };
  }

  if (act === 'browser_search' || act === 'web_search') {
    const query = String(actionSpec.query || actionSpec.text || '').trim();
    if (!query) throw new Error('Thiếu từ khóa tìm kiếm.');
    const engine = String(actionSpec.searchEngine || 'google').toLowerCase();
    const url =
      engine === 'youtube'
        ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
        : engine === 'github'
        ? `https://github.com/search?q=${encodeURIComponent(query)}`
        : `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    if (browserAgent && typeof browserAgent.open === 'function') {
      const out = await browserAgent.open({ url, headless: Boolean(actionSpec.headless), desktopLaunch: actionSpec.desktopLaunch !== false });
      return { ok: out?.ok !== false, browserData: out, output: `🔎 Đã mở & đọc kết quả tìm "${query}" tại ${url}` };
    }
    await openUrlOnMachine(url);
    return { ok: true, output: `🔎 Đã mở trình duyệt tìm "${query}" tại ${url}` };
  }

  if (act === 'fetch_web') {
    const data = await fetchWebSummary(actionSpec.url);
    return { ok: true, output: `🌐 **${data.title}** (${data.url})\n${data.text}` };
  }

  if (act === 'launch_app') {
    const app = String(actionSpec.app || actionSpec.name || actionSpec.query || '').trim();
    if (ecosystem && ['nod', 'unsloth', 'openclaw', 'hermes'].includes(app.toLowerCase())) {
      const out = await ecosystem.launchApp(app.toLowerCase());
      return { ok: true, output: `🚀 ${out.message}` };
    }
    const res = launchDesktopAppLocal(app);
    return { ok: true, output: `🚀 Đã mở ứng dụng: ${res.launched}` };
  }

  if (
    act === 'desktop_input' ||
    act === 'click' ||
    act === 'dblclick' ||
    act === 'double_click' ||
    act === 'right_click' ||
    act === 'move' ||
    act === 'drag' ||
    act === 'type' ||
    act === 'paste' ||
    act === 'key' ||
    act === 'scroll' ||
    act === 'wheel'
  ) {
    const rawInput =
      act === 'desktop_input' && actionSpec.input && typeof actionSpec.input === 'object'
        ? actionSpec.input
        : { ...actionSpec, cmd: act };
    const payload = normalizeRemoteInputPayload(rawInput);
    await sendRemoteInput(payload);
    return { ok: true, output: `🖱️ Đã gửi thao tác máy tính (${payload.cmd})` };
  }

  if (act === 'list_windows') {
    const out = await listDesktopWindows(Number(actionSpec.limit || 20));
    const listTxt = (out.windows || []).map((w) => `- [${w.id}] ${w.title}`).join('\n');
    return { ok: out.ok, output: `🪟 Cửa sổ đang mở (${(out.windows || []).length}):\n${listTxt || '(Không thấy cửa sổ)'}` };
  }

  if (act === 'active_window') {
    const out = await getActiveDesktopWindow();
    return { ok: out.ok, output: `🪟 Cửa sổ hiện tại: ${out.title || '(Không rõ)'}` };
  }

  if (act === 'focus_window') {
    const out = await focusDesktopWindow(actionSpec.title || actionSpec.query || actionSpec.name || '');
    return { ok: out.ok, output: `🪟 Đã chuyển tiêu điểm sang cửa sổ: ${out.title}` };
  }

  if (act === 'wait') {
    const ms = Math.max(100, Math.min(15000, Number(actionSpec.ms || actionSpec.timeoutMs || 1000)));
    await new Promise((r) => setTimeout(r, ms));
    return { ok: true, output: `⏳ Đã chờ ${ms}ms.` };
  }

  if (act === 'read_otp') {
    if (typeof readAccountOtpFn !== 'function') {
      throw new Error('Chức năng đọc OTP Email chưa được kết nối.');
    }
    const out = await readAccountOtpFn({
      accountId: actionSpec.accountId || '',
      email: actionSpec.email || '',
      senderFilter: actionSpec.sender || actionSpec.senderFilter || '',
      subjectFilter: actionSpec.subject || actionSpec.subjectFilter || '',
      requestedBy: 'ai'
    });
    if (out?.ok && authAssist) {
      try {
        const active = authAssist.findActiveSessionByEmail(out.email || actionSpec.email || '');
        if (active) authAssist.attachOtp(active.id, out);
      } catch {}
    }
    return {
      ok: Boolean(out?.ok),
      otpData: out,
      output: out?.ok
        ? (out.code ? `📩 Mã OTP (${out.email}): ${out.code} (nguồn: ${out.source})` : `🔗 Link xác minh (${out.email}): ${out.verifyUrl}`)
        : `⚠️ ${out?.error || 'Chưa tìm thấy mã OTP mới'}`
    };
  }

  if (act === 'cli_run') {
    if (!cliAutoPilot) throw new Error('CLI Auto-Pilot chưa được khởi tạo.');
    const session = await cliAutoPilot.startSession({
      command: actionSpec.command || actionSpec.cmd || '',
      args: Array.isArray(actionSpec.args) ? actionSpec.args : [],
      cwd: actionSpec.cwd || os.homedir(),
      accountId: actionSpec.accountId || '',
      accountEmail: actionSpec.email || actionSpec.accountEmail || '',
      engine: actionSpec.engine || actionSpec.command || 'cli',
      timeoutMs: Number(actionSpec.timeoutMs || 60000)
    });
    return { ok: true, cliSession: session, output: `🤖 Đã khởi chạy CLI Auto-Pilot (${session.id}): ${session.command}` };
  }

  if (act === 'clipboard_get') {
    const text = await getClipboardText();
    return { ok: true, output: `📋 Nội dung Clipboard:\n${text || '(Trống)'}` };
  }

  if (act === 'clipboard_set') {
    await setClipboardText(String(actionSpec.text || ''));
    return { ok: true, output: `📋 Đã ghi vào Clipboard (${String(actionSpec.text || '').length} ký tự).` };
  }

  if (act === 'telemetry' || act === 'system_info') {
    const t = await getLiveTelemetry();
    return {
      ok: true,
      output: `📊 ${t.hostname} (${t.platform}): CPU ${t.cpuPercent}% (${t.cpuCores} cores), RAM ${t.ramUsedGb}/${t.ramTotalGb} GB (${t.ramPercent}%)${t.gpu ? `, GPU ${t.gpu.name} ${t.gpu.utilPercent}% (${t.gpu.vramUsedGb}/${t.gpu.vramTotalGb} GB, ${t.gpu.tempC}°C)` : ''}`
    };
  }

  if (act === 'processes') {
    const list = await getTopProcesses(10);
    return {
      ok: true,
      output: `📊 Top 10 tiến trình:\n${list.map((p) => `- ${p.name} (PID ${p.pid}): ${p.memMb} MB`).join('\n')}`
    };
  }

  if (act === 'screenshot') {
    const img = await captureScreenJpeg(60);
    return { ok: true, output: `📸 Đã chụp màn hình (${img.width}x${img.height}, ${(img.buffer.length / 1024).toFixed(1)} KB).` };
  }

  if (act === 'power') {
    const powerAct = String(actionSpec.powerAction || actionSpec.cmd || '').toLowerCase();
    const out = await executePowerAction(powerAct);
    return { ok: true, output: `⚡ ${out.message || `Đã thực hiện ${powerAct}`}` };
  }

  if (act === 'shell') {
    const cmd = String(actionSpec.command || actionSpec.cmd || '').trim();
    if (!cmd) throw new Error('Thiếu lệnh shell.');
    const r = await runShell(cmd, actionSpec.cwd || os.homedir(), 45000);
    return {
      ok: r.exitCode === 0,
      output: [r.stdout, r.stderr].filter(Boolean).join('\n').slice(0, 2000) || `(exit ${r.exitCode})`
    };
  }

  throw new Error(`Thao tác máy tính/trình duyệt không hỗ trợ: ${act}`);
}

export async function runAutonomousDesktopBrowserTask({
  instruction = '',
  callAiBrain = null,
  ecosystem = null,
  browserAgent = null,
  cliAutoPilot = null,
  readAccountOtpFn = null,
  authAssist = null,
  maxSteps = 10,
  useVision = false
} = {}) {
  if (!callAiBrain) {
    throw new Error('Thiếu AI Brain để tự động lập kế hoạch Desktop/Browser.');
  }
  const stepsLimit = Math.min(16, Math.max(1, Number(maxSteps) || 10));
  const history = [];

  for (let step = 1; step <= stepsLimit; step++) {
    let browserObservation = '';
    const images = [];

    if (browserAgent && typeof browserAgent.getStatus === 'function') {
      const st = browserAgent.getStatus();
      if (st.active) {
        try {
          const page = await browserAgent.readPage({ maxChars: 3500, includeElements: true, includeScreenshot: Boolean(useVision) });
          if (page.hasCaptcha) {
            if (authAssist) {
              try {
                authAssist.createSession({
                  service: 'Web Browser CAPTCHA',
                  verifyUrl: page.url || '',
                  requestedBy: 'ai',
                  notes: page.captchaReason || 'Trang web yêu cầu xác minh người thật (CAPTCHA).'
                });
              } catch {}
            }
            return {
              ok: false,
              captchaBlocked: true,
              output: `🛡️ Đã dừng tự động vì trang web yêu cầu xác minh người thật (${page.captchaReason || 'CAPTCHA'}). Vui lòng hoàn tất xác minh thủ công trên giao diện TunLink / trình duyệt.`,
              steps: history
            };
          }
          if (page.screenshotBase64) images.push(page.screenshotBase64);
          const elsText = (page.elements || [])
            .slice(0, 25)
            .map((e) => `  #${e.idx} <${e.tag}${e.type ? ` type=${e.type}` : ''}> text="${e.text}" sel="${e.selector}"${e.href ? ` href="${e.href}"` : ''}`)
            .join('\n');
          browserObservation = [
            `Trạng thái Trình duyệt [${page.backend}]:`,
            `- URL: ${page.url || '(trống)'}`,
            `- Tiêu đề: ${page.title || '(trống)'}`,
            `- Nội dung tóm tắt:\n${String(page.text || '').slice(0, 2000)}`,
            elsText ? `- Phần tử tương tác:\n${elsText}` : '- Phần tử tương tác: (không có)'
          ].join('\n');
        } catch {}
      }
    }

    if (useVision && images.length === 0) {
      try {
        const scr = await captureScreenJpeg({ quality: 55, maxWidth: 1024 });
        if (scr?.buffer) images.push(scr.buffer.toString('base64'));
      } catch {}
    }

    const activeWin = await getActiveDesktopWindow().catch(() => null);
    const desktopObservation = activeWin?.title ? `Cửa sổ Desktop đang focus: "${activeWin.title}"` : 'Desktop sẵn sàng.';

    const stepPrompt = [
      `Bạn là AI Agent tự động điều khiển Trình duyệt Web, Chuột/Bàn phím Desktop và CLI (bước ${step}/${stepsLimit}).`,
      `Mục tiêu của người dùng: ${instruction}`,
      history.length > 0 ? `Các bước đã thực hiện:\n${history.join('\n')}` : '',
      desktopObservation,
      browserObservation || 'Trình duyệt tự động chưa mở trang nào.',
      '',
      'Hãy trả về DUY NHẤT 1 JSON lệnh tiếp theo (KHÔNG giải thích thêm):',
      '- Mở trang web: {"action":"browser_open","url":"https://..."}',
      '- Đọc lại trang web hiện tại: {"action":"browser_read"}',
      '- Bấm phần tử web: {"action":"browser_click","idx":1} hoặc {"action":"browser_click","selector":"...","text":"..."}',
      '- Điền ô nhập web: {"action":"browser_fill","idx":2,"value":"...","submit":true}',
      '- Phím/Cuộn trên web: {"action":"browser_key","key":"Enter"} hoặc {"action":"browser_scroll","deltaY":500}',
      '- Bấm chuột Desktop (tọa độ 0..1): {"action":"click","x":0.5,"y":0.5} hoặc {"action":"dblclick","x":0.5,"y":0.5}',
      '- Gõ chữ / Bấm phím Desktop: {"action":"type","text":"..."} hoặc {"action":"key","key":"enter|ctrl+l|tab"}',
      '- Liệt kê/Chuyển cửa sổ: {"action":"list_windows"} hoặc {"action":"focus_window","title":"..."}',
      '- Đọc mã OTP Gmail: {"action":"read_otp","email":"..."}',
      '- Chạy CLI tự động không cần bấm tay: {"action":"cli_run","command":"...","args":[]}',
      '- Chạy lệnh shell: {"action":"shell","command":"..."}',
      '- Chờ: {"action":"wait","ms":1000}',
      '- Hoàn tất & xác minh xong: {"action":"done","summary":"Tóm tắt kết quả đã làm và xác minh bằng tiếng Việt"}'
    ].filter(Boolean).join('\n');

    const aiResp = await callAiBrain(stepPrompt, { images });
    const cmd = extractJsonObject(aiResp?.reply || '');
    if (!cmd || !(cmd.action || cmd.type || cmd.cmd)) {
      return {
        ok: history.length > 0,
        output: history.length > 0
          ? `🤖 Hoàn tất ${history.length} bước:\n${history.join('\n')}\n\n${String(aiResp?.reply || '').slice(0, 600)}`
          : (aiResp?.reply || 'Không phân tích được hành động tiếp theo.'),
        steps: history
      };
    }

    const actName = String(cmd.action || cmd.type || cmd.cmd).toLowerCase();
    if (actName === 'done') {
      return {
        ok: true,
        output: `✅ ${cmd.summary || 'Đã tự động hoàn thành và xác minh xong.'}${history.length ? `\n\nCác bước đã thực thi:\n${history.join('\n')}` : ''}`,
        steps: history
      };
    }

    try {
      const r = await executeLocalComputerAction(cmd, {
        ecosystem,
        browserAgent,
        cliAutoPilot,
        readAccountOtpFn,
        authAssist
      });
      if (r?.browserData?.hasCaptcha) {
        return {
          ok: false,
          captchaBlocked: true,
          output: `🛡️ Đã dừng tự động vì trang web yêu cầu xác minh người thật (${r.browserData.captchaReason || 'CAPTCHA'}).`,
          steps: history
        };
      }
      history.push(`B${step} [${actName}]: ${r.output}`);
    } catch (stepErr) {
      history.push(`B${step} [${actName}] LỖI: ${stepErr.message}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return {
    ok: true,
    output: `🤖 Đã thực hiện ${stepsLimit} bước tự động:\n${history.join('\n')}`,
    steps: history
  };
}

export async function runComputerControlSequence({
  actions = [],
  instruction = '',
  callAiBrain = null,
  ecosystem = null,
  browserAgent = null,
  cliAutoPilot = null,
  readAccountOtpFn = null,
  authAssist = null,
  autonomous = true,
  maxSteps = 10,
  useVision = false
}) {
  let steps = Array.isArray(actions) ? actions : [];

  if (steps.length === 0 && instruction && callAiBrain && autonomous !== false) {
    return runAutonomousDesktopBrowserTask({
      instruction,
      callAiBrain,
      ecosystem,
      browserAgent,
      cliAutoPilot,
      readAccountOtpFn,
      authAssist,
      maxSteps,
      useVision
    });
  }

  // Heuristic fallback when callAiBrain is unavailable
  if (steps.length === 0 && instruction) {
    const urlMatch = instruction.match(/https?:\/\/\S+/i);
    if (urlMatch) {
      steps = [{ action: 'open_url', url: urlMatch[0].replace(/[),.;]+$/, '') }];
    } else if (/youtube/i.test(instruction)) {
      const q = instruction.replace(/.*youtube\s*/i, '').trim() || instruction;
      steps = [{ action: 'browser_search', query: q, searchEngine: 'youtube' }];
    } else if (/(tìm|search|google)/i.test(instruction)) {
      const q = instruction.replace(/^(hãy\s+)?(lên\s+mạng\s+|mở\s+trình\s+duyệt\s+)?(tìm(\s+kiếm)?|google|search)\s*/i, '').trim() || instruction;
      steps = [{ action: 'browser_search', query: q, searchEngine: 'google' }];
    } else if (/mở\s+(nod|unsloth|chrome|edge|notepad|vscode|rustdesk|crossdesk|calc|firefox)/i.test(instruction)) {
      const m = instruction.match(/mở\s+(nod|unsloth|chrome|edge|notepad|vscode|rustdesk|crossdesk|calc|firefox)/i);
      steps = [{ action: 'launch_app', app: m[1] }];
    }
  }

  if (steps.length === 0) {
    throw new Error('Không phân tích được thao tác máy tính/trình duyệt cụ thể từ yêu cầu.');
  }

  const logs = [];
  let allOk = true;
  for (const step of steps.slice(0, 12)) {
    const r = await executeLocalComputerAction(step, {
      ecosystem,
      browserAgent,
      cliAutoPilot,
      readAccountOtpFn,
      authAssist
    });
    allOk = allOk && (r?.ok !== false);
    logs.push(r.output);
    await new Promise((res) => setTimeout(res, 250));
  }
  return { ok: allOk, output: logs.join('\n') };
}

// =========================================================
// 3. Autonomous Hub-Driven Android Mobile Agent Loop (Works with ANY AI Brain!)
// =========================================================
export async function runAndroidAutonomousTask({
  resolved,
  peerFetch,
  instruction = '',
  actions = null,
  callAiBrain = null,
  maxSteps = 12,
  includeScreenshot = false
}) {
  if (!resolved || !peerFetch) throw new Error('Không tìm thấy thiết bị Android đích.');
  const phoneName = resolved.node?.nodeName || 'Android';
  const stepsLimit = Math.min(20, Math.max(1, Number(maxSteps) || 12));

  // Direct structured actions fast-path
  if (Array.isArray(actions) && actions.length > 0) {
    const res = await peerFetch(resolved, '/api/mobile/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions, returnState: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Android trả lỗi HTTP ${res.status}`);
    return {
      ok: true,
      output: `📱 Đã thực thi ${actions.length} thao tác trên ${phoneName}: ${JSON.stringify(data).slice(0, 800)}`,
      steps: actions.map((a, idx) => `B${idx + 1}: ${a.action || 'act'}`),
      finalPackage: data.state?.packageName || ''
    };
  }

  const lower = String(instruction || '').toLowerCase();

  // Fast-path queries (Notifications / Apps list / Logcat / Explicit shell)
  if (/(logcat|crash log|xem log android|nhật ký android)/i.test(lower) && !/(mở|bấm|cài)/i.test(lower)) {
    const r = await peerFetch(resolved, '/api/mobile/logcat?lines=80');
    const data = await r.json().catch(() => ({}));
    const text = String(data.text || '').trim();
    return {
      ok: r.ok !== false,
      output: text
        ? `📱 **Logcat gần đây trên ${phoneName} (${data.count || 0} dòng):**\n\`\`\`\n${text.slice(0, 3500)}\n\`\`\``
        : `📱 ${phoneName}: Không có logcat phù hợp.`,
      steps: ['logcat'],
      finalPackage: ''
    };
  }

  const shellMatch = String(instruction || '').match(/^(?:shell|sh|adb shell|chạy lệnh shell)\s*[:\-]\s*(.+)$/is);
  if (shellMatch && shellMatch[1]?.trim()) {
    const cmdText = shellMatch[1].trim();
    const r = await peerFetch(resolved, '/api/mobile/shell', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: cmdText, timeoutSec: 30 })
    });
    const data = await r.json().catch(() => ({}));
    return {
      ok: Boolean(data.ok),
      output: `📱 **Shell trên ${phoneName}** (exit ${data.exitCode ?? '?'}):\n${data.output || data.error || '(Không có output)'}`,
      steps: [`shell(${cmdText})`],
      finalPackage: ''
    };
  }

  if (/(thông báo|notification|tin nhắn mới trên đt)/i.test(lower) && !/(trả lời|gửi|mở|bấm)/i.test(lower)) {
    const r = await peerFetch(resolved, '/api/mobile/notifications');
    const data = await r.json().catch(() => ({}));
    const list = data.notifications || data.items || [];
    if (list.length === 0) return { ok: true, output: `📱 ${phoneName}: Hiện không có thông báo nào.`, steps: ['notifications'], finalPackage: '' };
    const lines = list.slice(0, 12).map((n) => `- **${n.app || n.packageName || 'App'}**: ${n.title || ''} — ${n.text || ''}`);
    return { ok: true, output: `📱 **Thông báo gần đây trên ${phoneName}:**\n${lines.join('\n')}`, steps: ['notifications'], finalPackage: '' };
  }

  if (/(danh sách app|ứng dụng đã cài|có app gì)/i.test(lower)) {
    const r = await peerFetch(resolved, '/api/mobile/apps');
    const data = await r.json().catch(() => ({}));
    const apps = data.apps || [];
    const lines = apps.slice(0, 30).map((a) => `- ${a.label || a.name} (\`${a.packageName || a.pkg}\`)`);
    return { ok: true, output: `📱 **Ứng dụng trên ${phoneName} (${apps.length} app):**\n${lines.join('\n')}`, steps: ['apps'], finalPackage: '' };
  }

  // Multi-step Observe -> Think -> Act loop driven by TunLink's Smart AI Brain!
  const history = [];
  let finalPackage = '';
  for (let step = 1; step <= stepsLimit; step++) {
    const ssFlag = includeScreenshot ? '1' : '0';
    const stRes = await peerFetch(resolved, `/api/mobile/state?screenshot=${ssFlag}`);
    if (!stRes.ok) {
      throw new Error(`Không đọc được trạng thái UI của ${phoneName} (HTTP ${stRes.status}). Hãy đảm bảo đã bật TunLink Accessibility Service trên điện thoại.`);
    }
    const uiState = await stRes.json().catch(() => ({}));
    finalPackage = uiState.packageName || finalPackage;
    const { screenshotBase64: _ss, ...treeWithoutB64 } = uiState || {};
    const compactTree = JSON.stringify(treeWithoutB64).slice(0, 8000);

    if (!callAiBrain) {
      return {
        ok: true,
        output: `📱 Trạng thái hiện tại của ${phoneName}:\n${compactTree.slice(0, 1500)}`,
        steps: history,
        finalPackage
      };
    }

    const stepPrompt = [
      `Bạn đang điều khiển điện thoại Android "${phoneName}" (bước ${step}/${stepsLimit}).`,
      `Mục tiêu của người dùng: ${instruction}`,
      history.length > 0 ? `Các bước đã làm:\n${history.join('\n')}` : '',
      `Cây UI hiện tại trên màn hình Android:\n${compactTree}`,
      '',
      'Hãy trả về DUY NHẤT 1 JSON lệnh tiếp theo:',
      '- Mở app: {"action":"open_app","packageName":"tên app hoặc package"}',
      '- Mở Intent/Activity/Deep-link: {"action":"open_intent","intentAction":"android.intent.action.VIEW","uri":"...","packageName":"..."}',
      '- Mở link web: {"action":"open_url","url":"https://..."}',
      '- Bấm phần tử theo id trên cây UI: {"action":"tap_id","id":5}',
      '- Bấm tọa độ chuẩn hóa 0..1: {"action":"tap_xy","nx":0.5,"ny":0.5}',
      '- Nhập chữ vào ô (kèm id nếu có): {"action":"input_text","id":3,"text":"nội dung"}',
      '- Xóa chữ trong ô nhập liệu: {"action":"clear_text","id":3}',
      '- Cuộn tìm chữ trên màn hình: {"action":"scroll_to_text","text":"nội dung","maxSwipes":5}',
      '- Chờ UI xuất hiện: {"action":"wait_for","text":"...","timeoutMs":5000}',
      '- Kiểm tra UI (assert): {"action":"assert_ui","text":"..."}',
      '- Đọc clipboard: {"action":"get_clipboard"}',
      '- Vuốt màn hình: {"action":"swipe","nx1":0.5,"ny1":0.8,"nx2":0.5,"ny2":0.2,"durationMs":350}',
      '- Phím hệ thống: {"action":"press_key","key":"home|back|recents|notifications|enter"}',
      '- Hoàn tất nhiệm vụ: {"action":"done","summary":"Tóm tắt kết quả bằng tiếng Việt"}'
    ].filter(Boolean).join('\n');

    const aiResp = await callAiBrain(stepPrompt);
    const cmd = extractJsonObject(aiResp.reply || '');
    if (!cmd || !cmd.action) {
      return {
        ok: true,
        output: `📱 ${phoneName} — AI dừng ở bước ${step}: ${(aiResp.reply || '').slice(0, 500)}`,
        steps: history,
        finalPackage
      };
    }

    const actName = String(cmd.action).toLowerCase();
    if (actName === 'open_app') {
      const pkg = cmd.packageName || cmd.package || cmd.query || '';
      if (pkg) cmd.packageName = pkg;
    }
    if (actName === 'done') {
      return {
        ok: true,
        output: `📱 **${phoneName}** (hoàn tất sau ${step} bước): ${cmd.summary || 'Đã xong!'}\n${history.length ? `Các bước: ${history.join(' → ')}` : ''}`,
        steps: history,
        finalPackage
      };
    }

    const actRes = await peerFetch(resolved, '/api/mobile/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd)
    });
    const actData = await actRes.json().catch(() => ({}));
    history.push(`B${step}: ${actName}(${cmd.packageName || cmd.query || cmd.url || cmd.uri || cmd.text || cmd.key || cmd.id || ''}) -> ${actRes.ok ? 'OK' : (actData.error || actRes.status)}`);
    await new Promise((r) => setTimeout(r, 900));
  }

  return {
    ok: true,
    output: `📱 Đã thực hiện ${stepsLimit} bước trên ${phoneName}:\n${history.join('\n')}`,
    steps: history,
    finalPackage
  };
}

// =========================================================
// PoUW (Proof of Useful AI Work) budget estimation
// =========================================================
// Turns the same heaviness score used for routing into a token budget for the
// escrow lock, so a heavy coding/vision task costs more than a quick chat and the
// requester never locks more than the task is worth.
export function estimatePouwTokenBudget(instruction = '', { localNode = null, contextLength = 0, projectFilesCount = 0, min = 10, max = 5000 } = {}) {
  const heaviness = assessTaskHeaviness(instruction, { localNode, contextLength, projectFilesCount });
  const categoryWeight = { fast_chat: 30, vision: 120, coding: 150, reasoning: 180 }[heaviness.category] || 50;
  const lengthFactor = Math.min(1200, Math.floor(String(instruction || '').length / 4));
  const raw = 60 + categoryWeight + heaviness.heavyScore * 18 + lengthFactor;
  const clamped = Math.max(Number(min) || 10, Math.min(Number(max) || 5000, raw));
  return Math.max(10, Math.round(clamped / 10) * 10);
}

export function pouwRequiresEscrow(instruction = '', budget = 0, { threshold = 100 } = {}) {
  return Number(budget) >= Number(threshold);
}

// =========================================================
// Tiered Routing (Right-Sizing to Minimize Token & VRAM Waste)
// =========================================================
export function classifyRoutingTier(instruction = '', { messages = [], contextLength = 0, projectFilesCount = 0 } = {}) {
  const rawText = String(instruction || '').trim() || (
    Array.isArray(messages) && messages.length > 0
      ? String(messages[messages.length - 1]?.content || '').trim()
      : ''
  );
  const lower = rawText.toLowerCase();
  const totalCtxChars = Number(contextLength) || (
    Array.isArray(messages)
      ? messages.reduce((sum, m) => sum + String(m?.content || '').length, 0)
      : rawText.length
  );

  const reasons = [];
  let score = 0;

  const isHeartbeatOrFormatting = /\b(ping|heartbeat|healthcheck|health check|status|classify|sentiment|tag|extract|format json|to json|csv|yaml|translate word|yes or no|ok\?)\b/i.test(lower);
  const isDeepReasoningOrArch = /(architecture|kiến trúc|security audit|kiểm toán bảo mật|deep audit|full[- ]?repo|full[- ]?codebase|toàn bộ repo|rewrite|migrate|prove|theorem|chứng minh|multi-step|design system|thiết kế hệ thống|refactor|tối ưu hiệu năng)/i.test(lower);
  const isStandardCodingOrSummary = /(code|function|bug|debug|test|unit test|summarize|tóm tắt|explain|giải thích|write a script|viết code|sửa lỗi|sql|regex)/i.test(lower);

  if (totalCtxChars > 12000) {
    score += 45;
    reasons.push(`Long context (${totalCtxChars} chars)`);
  } else if (totalCtxChars > 3000) {
    score += 20;
    reasons.push(`Medium context (${totalCtxChars} chars)`);
  }

  if ((Number(projectFilesCount) || 0) > 40) {
    score += 20;
    reasons.push(`Large project (${projectFilesCount} files)`);
  }

  if (isDeepReasoningOrArch) {
    score += 45;
    reasons.push('Deep architecture/security/multi-step reasoning');
  } else if (isStandardCodingOrSummary) {
    score += 22;
    reasons.push('Standard coding or summarization task');
  }

  if (isHeartbeatOrFormatting && !isDeepReasoningOrArch && rawText.length < 360) {
    score = Math.min(score, 15);
    reasons.push('Heartbeat / formatting / classification task');
  }

  let tier = 'standard';
  if (score >= 50) {
    tier = 'heavy';
  } else if (score <= 20 && rawText.length < 360 && totalCtxChars <= 2400) {
    tier = 'light';
  }

  const recommendedModelPatterns = tier === 'light'
    ? ['1b', '1.5b', '2b', '3b', '4b', 'mini', 'nano', 'tiny', 'flash-lite']
    : tier === 'standard'
      ? ['7b', '8b', '9b', '12b', '14b', 'tiny', 'coder', 'flash']
      : ['32b', '70b', '72b', 'pro', 'opus', 'sonnet', 'reasoning'];

  return {
    tier,
    score: Math.min(100, score),
    reasons,
    recommendedModelPatterns
  };
}

export function selectTieredRoute({
  instruction = '',
  messages = [],
  availableLocalModels = [],
  cloudAvailable = false,
  localVramGb = 0,
  contextLength = 0,
  projectFilesCount = 0
} = {}) {
  const classification = classifyRoutingTier(instruction, { messages, contextLength, projectFilesCount });
  const models = (Array.isArray(availableLocalModels) ? availableLocalModels : [])
    .map((m) => (typeof m === 'string' ? m : String(m?.name || m?.id || '')))
    .filter(Boolean);

  const parsed = models.map((name) => ({ name, billions: parseModelBillions(name) }));
  const sortedAsc = [...parsed].sort((a, b) => (a.billions || 99) - (b.billions || 99));
  const sortedDesc = [...parsed].sort((a, b) => (b.billions || 0) - (a.billions || 0));

  if (classification.tier === 'light') {
    const tiny = sortedAsc.find((m) => m.billions > 0 && m.billions <= 4) || sortedAsc[0];
    if (tiny) {
      return {
        ...classification,
        target: 'local',
        model: tiny.name,
        cloudBypassed: true
      };
    }
  }

  if (classification.tier === 'standard') {
    const mid = sortedAsc.find((m) => m.billions > 4 && m.billions <= 14) || sortedAsc[0];
    if (mid) {
      return {
        ...classification,
        target: 'local',
        model: mid.name,
        cloudBypassed: true
      };
    }
  }

  if (classification.tier === 'heavy') {
    const bigLocal = sortedDesc.find((m) => m.billions >= 14);
    if (bigLocal && Number(localVramGb) >= 12) {
      return {
        ...classification,
        target: 'local',
        model: bigLocal.name,
        cloudBypassed: true
      };
    }
    if (cloudAvailable) {
      return {
        ...classification,
        target: 'cloud',
        model: sortedDesc[0]?.name || 'cloud/reasoning',
        cloudBypassed: false
      };
    }
  }

  return {
    ...classification,
    target: sortedDesc[0] ? 'local' : (cloudAvailable ? 'cloud' : 'none'),
    model: sortedDesc[0]?.name || '',
    cloudBypassed: Boolean(sortedDesc[0])
  };
}
