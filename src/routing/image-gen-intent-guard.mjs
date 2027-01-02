/**
 * Image-gen Intent Guard (Layer 2 `routing` domain).
 * Prevents technical/system/setup/shell prompts from being misrouted to `image-gen`.
 * Pure ESM, zero cross-domain imports, zero npm deps.
 */

export const VISION_READ_INTENT_RE = /(đọc ảnh|xem ảnh|nhận diện ảnh|phân tích ảnh|\bocr\b|chụp màn hình)/i;

export const IMAGE_GEN_INTENT_RE = /(tạo ảnh|vẽ ảnh|vẽ hình|tạo hình ảnh|sinh ảnh|vẽ minh họa|vẽ tranh|generate\s+(?:an?\s+)?image|create\s+(?:an?\s+)?image|draw\s+an?\s+(?:image|picture|illustration)|text[- ]to[- ]image|\bimagen\b)/i;

export const TECHNICAL_SYSTEM_TASK_RE = /(?:(?:\b(?:shell|bash|terminal|wget|curl|nvidia-smi|systemctl|journalctl|docker|chmod|mkdir|rsync|ssh|comfyui|ollama|huggingface-cli|safetensors|gguf|checkpoint)\b)|CUDA_VISIBLE_DEVICES|\bdf\s+-|\bapt(?:-get)?\b|\bpip3?\s+install\b|\bnpm\s+(?:install|run|test)\b|\bgit\s+(?:clone|pull|push|status|checkout)\b|\bhf\.co\/|huggingface\.co|chạy\s+lệnh|run\s+command|tải\s+(?:lại\s+)?model|download\s+(?:the\s+)?model|pull\s+model|cài\s*đặt\b|cài\s+(?:lại\s+)?(?:model|mô\s*hình|comfyui|ollama|driver|cuda|torch|pytorch|venv|gói|package|công\s*cụ|tool)|(?:setup|set\s+up|install|configure)\s+(?:a\s+|the\s+)?(?:model|comfyui|ollama|cuda|gpu|pipeline|workflow|node|server|environment|env)|cấu\s*hình|thiết\s*lập\s+(?:model|môi\s*trường|hệ\s*thống|gpu|comfyui|ollama|server|node)|kiểm\s*tra\s+(?:gpu|vram|ram|ổ\s*đĩa|disk|hệ\s*thống|trạng\s*thái|model|máy|node)|(?:^|\s)(?:\/(?:home|usr|opt|etc|var|mnt|tmp)\/|scripts\/|src\/)|\.(?:mjs|cjs|js|ts|py|sh|yaml|yml|json|toml|safetensors|ckpt|gguf)\b)/i;

export const HF_OLLAMA_FAST_PATH_BLOCK_RE = /(?:(?:\b(?:comfyui|wget|shell)\b)|\.safetensors\b|(?:^|[\s/_.-])(?:diffusion_models|text_encoders|vae)(?:$|[\s/_.-]))/i;

export const EXPLICIT_DESIGN_STUDIO_RE = /(?:\bsvg\b|\bvector\b|\bhtml\b|\bcss\b|\bui\b|giao\s*diện|design\s*studio|website|trang\s*web|landing\s*page|web\s*app|app\s*web|dự\s*án\s*web|name\s*card|danh\s*thiếp|\blogo\b|\bbanner\b|\bposter\b|\bmenu\b|thực\s*đơn|\blayout\b|\bwireframe\b|\bmockup\b|\bfigma\b)/i;

export const VIDEO_GEN_INTENT_RE = /(?:(?:tạo|sinh|render)\s+(?:(?:1|một)\s+)?video|generate\s+(?:a\s+)?video|create\s+(?:a\s+)?video|text[- ]to[- ]video|image[- ]to[- ]video|\bwan\s*2\.?2\b|\bti2v\b)/i;

const MULTI_SCOPE_OR_MARKETING_RE = /(?:website|trang\s*web|kịch\s*bản\s*marketing|trọn\s*bộ|hoàn\s*chỉnh|dự\s*án|bán\s*hàng)/i;

function sanitizePrompt(text) {
  if (typeof text !== 'string') {
    if (text === null || text === undefined) return '';
    try {
      return String(text);
    } catch {
      return '';
    }
  }
  return text;
}

export function classifyPromptIntent(text = '') {
  const raw = sanitizePrompt(text);
  const trimmed = raw.trim();
  const normalizedIntent = trimmed.toLowerCase();

  if (!normalizedIntent) {
    return {
      allow: false,
      reason: 'empty_prompt',
      normalizedIntent: '',
      matchedRule: null
    };
  }

  if (VISION_READ_INTENT_RE.test(raw)) {
    return {
      allow: false,
      reason: 'vision_read_intent',
      normalizedIntent,
      matchedRule: 'VISION_READ_INTENT_RE'
    };
  }

  if (isTechnicalSystemTaskPrompt(raw)) {
    return {
      allow: false,
      reason: 'technical_system_task',
      normalizedIntent,
      matchedRule: 'TECHNICAL_SYSTEM_TASK_RE'
    };
  }

  if (IMAGE_GEN_INTENT_RE.test(raw)) {
    if (isExplicitDesignStudioPrompt(raw)) {
      return {
        allow: false,
        reason: 'explicit_design_studio',
        normalizedIntent,
        matchedRule: 'EXPLICIT_DESIGN_STUDIO_RE'
      };
    }
    return {
      allow: true,
      reason: 'image_gen_matched',
      normalizedIntent,
      matchedRule: 'IMAGE_GEN_INTENT_RE'
    };
  }

  return {
    allow: false,
    reason: 'no_matching_intent',
    normalizedIntent,
    matchedRule: null
  };
}

export function isTechnicalSystemTaskPrompt(text = '') {
  return TECHNICAL_SYSTEM_TASK_RE.test(sanitizePrompt(text));
}

export function isExplicitDesignStudioPrompt(text = '') {
  return EXPLICIT_DESIGN_STUDIO_RE.test(sanitizePrompt(text));
}

export function shouldSkipOllamaPullFastPath(text = '') {
  const s = sanitizePrompt(text);
  if (!s.trim()) return false;
  return HF_OLLAMA_FAST_PATH_BLOCK_RE.test(s);
}

export function shouldTriggerImageGenIntent(text = '') {
  const res = classifyPromptIntent(text);
  return Boolean(res && res.allow === true);
}

export function shouldRouteImageGenBeforeStudio(text = '') {
  const s = sanitizePrompt(text);
  if (!s.trim()) return false;
  const res = classifyPromptIntent(s);
  return Boolean(res && res.allow === true && !isExplicitDesignStudioPrompt(s));
}

export function shouldRouteVideoGenComfyBeforeStudio(text = '') {
  const s = sanitizePrompt(text);
  if (!s.trim()) return false;
  if (isTechnicalSystemTaskPrompt(s)) return false;
  if (isExplicitDesignStudioPrompt(s)) return false;
  if (MULTI_SCOPE_OR_MARKETING_RE.test(s)) return false;
  return VIDEO_GEN_INTENT_RE.test(s);
}

export function selectBestComfyMediaWorker(
  nodes = [],
  options = {}
) {
  const opts = options && typeof options === 'object' ? options : {};
  const mediaKind = opts.mediaKind;
  const requestedPreset = opts.requestedPreset;
  const preferredNodeId = opts.preferredNodeId;
  const excludeSelf = Boolean(opts.excludeSelf);

  const wantReq = String(requestedPreset || '').trim().toLowerCase();
  const isVideo = String(mediaKind || 'image').toLowerCase() === 'video';
  const isVideoPreset = (id) => /wan2\.?2|ti2v|video/i.test(String(id || ''));
  const candidates = [];

  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    if (!n || n.online === false) continue;
    if (excludeSelf && n.isSelf) continue;
    const ie = n.imageEngine;
    if (!ie?.installed || !Array.isArray(ie.installedPresets) || ie.installedPresets.length === 0) continue;
    const presets = ie.installedPresets.map((p) => String(p || '').trim()).filter(Boolean);
    if (presets.length === 0) continue;

    let chosenPreset = '';
    let exactMatch = false;
    if (wantReq && presets.some((p) => p.toLowerCase() === wantReq)) {
      chosenPreset = presets.find((p) => p.toLowerCase() === wantReq);
      exactMatch = true;
    } else if (isVideo) {
      const vidPreset = presets.find((p) => p.toLowerCase() === 'wan2.2-ti2v-5b') || presets.find(isVideoPreset);
      if (!vidPreset) continue;
      chosenPreset = vidPreset;
      exactMatch = true;
    } else {
      const imgPresets = presets.filter((p) => !isVideoPreset(p));
      const pool = imgPresets.length > 0 ? imgPresets : presets;
      const active = String(ie.activePreset || '').trim();
      chosenPreset = pool.find((p) => p.toLowerCase() === 'z-image-turbo-int8')
        || (active && pool.includes(active) ? active : '')
        || pool[0];
      exactMatch = imgPresets.length > 0;
    }

    candidates.push({
      node: n,
      presetId: chosenPreset,
      exactMatch,
      running: Boolean(ie.running),
      isPreferred: Boolean(preferredNodeId && n.nodeId === preferredNodeId),
      vramGb: Number(n.vramGb ?? n.gpu?.vramGb ?? 0) || 0
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (
    (Number(b.exactMatch) - Number(a.exactMatch))
    || (Number(b.running) - Number(a.running))
    || (Number(b.isPreferred) - Number(a.isPreferred))
    || (b.vramGb - a.vramGb)
  ));
  return { node: candidates[0].node, presetId: candidates[0].presetId };
}
