/**
 * Image-gen Intent Guard (Layer 2 `routing` domain).
 * Prevents technical/system/setup/shell prompts from being misrouted to `image-gen`.
 * Pure ESM, zero cross-domain imports, zero npm deps.
 */

export const VISION_READ_INTENT_RE = /(đọc ảnh|xem ảnh|nhận diện ảnh|phân tích ảnh|\bocr\b|chụp màn hình)/i;

export const IMAGE_GEN_INTENT_RE = /(tạo ảnh|vẽ ảnh|vẽ hình|tạo hình ảnh|sinh ảnh|vẽ minh họa|vẽ tranh|generate\s+(?:an?\s+)?image|create\s+(?:an?\s+)?image|draw\s+an?\s+(?:image|picture|illustration)|text[- ]to[- ]image|\bimagen\b)/i;

export const TECHNICAL_SYSTEM_TASK_RE = /(?:(?:\b(?:shell|bash|terminal|wget|curl|nvidia-smi|systemctl|journalctl|docker|chmod|mkdir|rsync|ssh|comfyui|ollama|huggingface-cli|safetensors|gguf|checkpoint)\b)|CUDA_VISIBLE_DEVICES|\bdf\s+-|\bapt(?:-get)?\b|\bpip3?\s+install\b|\bnpm\s+(?:install|run|test)\b|\bgit\s+(?:clone|pull|push|status|checkout)\b|\bhf\.co\/|huggingface\.co|chạy\s+lệnh|run\s+command|tải\s+(?:lại\s+)?model|download\s+(?:the\s+)?model|pull\s+model|cài\s*đặt\b|cài\s+(?:lại\s+)?(?:model|mô\s*hình|comfyui|ollama|driver|cuda|torch|pytorch|venv|gói|package|công\s*cụ|tool)|(?:setup|set\s+up|install|configure)\s+(?:a\s+|the\s+)?(?:model|comfyui|ollama|cuda|gpu|pipeline|workflow|node|server|environment|env)|cấu\s*hình|thiết\s*lập\s+(?:model|môi\s*trường|hệ\s*thống|gpu|comfyui|ollama|server|node)|kiểm\s*tra\s+(?:gpu|vram|ram|ổ\s*đĩa|disk|hệ\s*thống|trạng\s*thái|model|máy|node)|(?:^|\s)(?:\/(?:home|usr|opt|etc|var|mnt|tmp)\/|scripts\/|src\/)|\.(?:mjs|cjs|js|ts|py|sh|yaml|yml|json|toml|safetensors|ckpt|gguf)\b)/i;

export const HF_OLLAMA_FAST_PATH_BLOCK_RE = /(?:(?:\b(?:comfyui|wget|shell)\b)|\.safetensors\b|(?:^|[\s/_.-])(?:diffusion_models|text_encoders|vae)(?:$|[\s/_.-]))/i;

export function isTechnicalSystemTaskPrompt(text = '') {
  return TECHNICAL_SYSTEM_TASK_RE.test(String(text || ''));
}

export function shouldSkipOllamaPullFastPath(text = '') {
  const s = String(text || '');
  if (!s.trim()) return false;
  return HF_OLLAMA_FAST_PATH_BLOCK_RE.test(s);
}

export function shouldTriggerImageGenIntent(text = '') {
  const s = String(text || '');
  if (!s.trim()) return false;
  if (VISION_READ_INTENT_RE.test(s)) return false;
  if (isTechnicalSystemTaskPrompt(s)) return false;
  return IMAGE_GEN_INTENT_RE.test(s);
}
