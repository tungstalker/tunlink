import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { Transform } from 'node:stream';
import { DATA_DIR, ROOT_DIR, ensureDataDir } from './config.mjs';
import { getLiveTelemetry } from './control.mjs';
import {
  getOllamaDetails,
  showOllamaModel,
  deleteOllamaModel,
  startPullOllamaModel,
  startPullOllamaModelVerified,
  getPullProgress,
  streamBenchmarkOllamaChat,
  inspectLocalOllamaModelBlobs,
  checkOllamaBlobExists,
  pushStreamToOllamaBlob,
  createOllamaModelFromBlobs,
  getStrataDetails,
  getStrataLocalApiKey,
  getBasaltDetails,
  DEFAULT_BASALT_URL,
  getMagnitudeDetails,
  DEFAULT_MAGNITUDE_URL,
  recommendLocalAiEngine
} from './ai-models.mjs';
import {
  classifyTaskCategory,
  pickBestModelForTask,
  selectBestLocalModelAcrossMesh
} from './autonomous-router.mjs';

export const LOCAL_AI_RUNTIMES = Object.freeze([
  {
    id: 'ollama',
    label: 'Ollama',
    icon: '🦙',
    port: 11434,
    status: 'active',
    apiStyle: 'ollama',
    supportsBenchmark: true,
    requiresBlackwell: false,
    desc: 'Đa nền tảng, ổn định, hỗ trợ GGUF & ghép đa VGA'
  },
  {
    id: 'strata',
    label: 'Strata',
    icon: '⚡',
    port: 11435,
    status: 'active',
    apiStyle: 'openai',
    supportsBenchmark: true,
    requiresBlackwell: false,
    desc: 'MoE cỡ lớn vượt VRAM, tự offload chuyên gia sang RAM'
  },
  {
    id: 'basalt',
    label: 'Basalt',
    icon: '🪨',
    port: 11436,
    status: 'active',
    apiStyle: 'openai',
    supportsBenchmark: true,
    requiresBlackwell: true,
    desc: 'NVFP4 chuyên dụng NVIDIA Blackwell (RTX 50 / GB10)'
  },
  {
    id: 'magnitude',
    label: 'Magnitude',
    icon: '🧲',
    port: 10100,
    status: 'active',
    apiStyle: 'openai',
    supportsBenchmark: true,
    requiresBlackwell: false,
    desc: 'Chia tải GPU + RAM + SSD, tự tinh chỉnh kernel cho model lớn'
  },
  {
    id: 'llama_cpp',
    label: 'llama.cpp Server',
    icon: '🧩',
    port: 11437,
    status: 'coming_soon',
    apiStyle: 'openai',
    supportsBenchmark: false,
    requiresBlackwell: false,
    desc: 'Sắp hỗ trợ — GGUF thuần gọn nhẹ tối đa'
  },
  {
    id: 'vllm',
    label: 'vLLM',
    icon: '🚀',
    port: 8000,
    status: 'coming_soon',
    apiStyle: 'openai',
    supportsBenchmark: false,
    requiresBlackwell: false,
    desc: 'Sắp hỗ trợ — PagedAttention batching tốc độ cao'
  },
  {
    id: 'mlx',
    label: 'MLX LM',
    icon: '🍎',
    port: 11438,
    status: 'coming_soon',
    apiStyle: 'openai',
    supportsBenchmark: false,
    requiresBlackwell: false,
    desc: 'Sắp hỗ trợ — Apple Silicon Unified Memory'
  }
]);

export function normalizeBenchRuntime(raw = 'ollama') {
  const s = String(raw || 'ollama').trim().toLowerCase().replace(/[-\s]+/g, '_');
  if (['strata', 'strata_ai'].includes(s)) return 'strata';
  if (['basalt', 'basalt_ai'].includes(s)) return 'basalt';
  if (['magnitude', 'magnitude_ai'].includes(s)) return 'magnitude';
  if (['llama_cpp', 'llamacpp', 'llama'].includes(s)) return 'llama_cpp';
  if (s === 'vllm') return 'vllm';
  if (['mlx', 'mlx_lm'].includes(s)) return 'mlx';
  return 'ollama';
}

export function getRuntimeMeta(runtimeId = 'ollama') {
  const norm = normalizeBenchRuntime(runtimeId);
  return LOCAL_AI_RUNTIMES.find((r) => r.id === norm) || LOCAL_AI_RUNTIMES[0];
}

export const MODEL_LAB_STATE_PATH = path.join(DATA_DIR, 'model-lab.state.json');

const MAX_BENCHMARK_HISTORY = 100;
const MAX_ROTATION_HISTORY = 50;
const MAX_MEMORY_JOBS = 30;
const VALID_PROFILES = ['quick', 'standard', 'full'];
const VALID_ROTATION_MODES = ['auto_smart', 'speed_first', 'quality_first', 'resource_saver', 'bandit_adaptive', 'manual'];
const TASK_CATEGORIES = ['fast_chat', 'coding', 'reasoning', 'vision'];

function normalizeSearchCategory(raw) {
  const c = String(raw || 'all').trim().toLowerCase();
  if (c === 'chat' || c === 'fast') return 'fast_chat';
  if (c === 'lightweight' || c === 'lite' || c === 'tiny') return 'small';
  return c || 'all';
}

function normalizeTaskCat(raw) {
  const c = String(raw || '').trim().toLowerCase();
  if (!c) return '';
  if (c === 'chat' || c === 'fast' || c === 'general') return 'fast_chat';
  if (TASK_CATEGORIES.includes(c)) return c;
  return '';
}

function toUiTaskType(cat) {
  return cat === 'fast_chat' ? 'chat' : String(cat || 'chat');
}

function parsePinString(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object' && val.nodeId && val.model) {
    return `${String(val.nodeId).trim()}::${String(val.model).trim()}`;
  }
  return '';
}

// =========================================================
// Strict Local LAN vs Internet Route Detection
// (Excludes Tailscale 100.64.0.0/10, Cloudflare Tunnels, public domains & reverse WS!)
// =========================================================
export function isStrictLocalLanUrl(urlStr) {
  try {
    const { hostname } = new URL(String(urlStr || '').trim());
    if (!hostname) return false;
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
    if (/^10\./.test(hostname)) return true;
    if (/^192\.168\./.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function getNodeNetworkInfo(nodeProfile, fallbackBaseUrl = '') {
  if (!nodeProfile) {
    return { routeType: 'offline', isLan: false, connectionLabel: 'Offline' };
  }
  if (nodeProfile.isSelf) {
    return { routeType: 'self', isLan: true, connectionLabel: 'Máy cục bộ (LAN)' };
  }
  if (!nodeProfile.online) {
    return { routeType: 'offline', isLan: false, connectionLabel: 'Offline' };
  }
  const rawRoute = String(nodeProfile.routeType || '').trim().toLowerCase();
  const activeUrl = String(nodeProfile.activeUrl || fallbackBaseUrl || '').trim();
  const urlIsStrictLan = activeUrl ? isStrictLocalLanUrl(activeUrl) : false;

  if (rawRoute === 'lan' && (!activeUrl || urlIsStrictLan)) {
    return { routeType: 'lan', isLan: true, connectionLabel: 'Cùng mạng LAN' };
  }
  if (!rawRoute && urlIsStrictLan) {
    return { routeType: 'lan', isLan: true, connectionLabel: 'Cùng mạng LAN' };
  }
  if (rawRoute === 'tailscale') {
    return { routeType: 'tailscale', isLan: false, connectionLabel: 'Internet (Tailscale VPN)' };
  }
  if (rawRoute === 'agent-ws') {
    return { routeType: 'agent-ws', isLan: false, connectionLabel: 'Internet (Reverse WS)' };
  }
  return {
    routeType: rawRoute || 'remote',
    isLan: false,
    connectionLabel: 'Internet (Domain/Tunnel)'
  };
}

export function evaluateTransferRoute(srcNode, dstNode, srcBaseUrl = '', dstBaseUrl = '') {
  const srcNet = getNodeNetworkInfo(srcNode, srcBaseUrl);
  const dstNet = getNodeNetworkInfo(dstNode, dstBaseUrl);
  const isLan = Boolean(srcNet.isLan && dstNet.isLan);
  if (isLan) {
    return {
      isLan: true,
      routeType: 'lan',
      srcRouteType: srcNet.routeType,
      dstRouteType: dstNet.routeType,
      reason: `Cùng mạng LAN (${srcNode?.nodeName || 'nguồn'} → ${dstNode?.nodeName || 'đích'}) — tự động gửi nội bộ tiết kiệm băng thông Internet`
    };
  }
  const wanLabel = !srcNet.isLan ? srcNet.connectionLabel : dstNet.connectionLabel;
  return {
    isLan: false,
    routeType: 'internet',
    srcRouteType: srcNet.routeType,
    dstRouteType: dstNet.routeType,
    reason: `Chỉ kết nối qua ${wanLabel} (không cùng mạng LAN) — tự động tải online trực tiếp trên máy đích`
  };
}

export const CURATED_MODELS = [
  // Small / Ultra-Fast (<= 4GB)
  {
    name: 'qwen2.5:1.5b',
    category: 'small',
    categories: ['small', 'fast_chat'],
    parameterSize: '1.5B',
    sizeGb: 1.0,
    minVramGb: 2,
    description: 'Siêu nhẹ, chạy mượt cả trên CPU/RAM yếu, phản hồi tức thì.',
    tags: ['fast', 'tiny', 'vietnamese', 'cpu']
  },
  {
    name: 'qwen2.5-coder:1.5b',
    category: 'coding',
    categories: ['small', 'coding'],
    parameterSize: '1.5B',
    sizeGb: 1.0,
    minVramGb: 2,
    description: 'Model code siêu gọn, phù hợp autocomplete & máy RAM thấp.',
    tags: ['coding', 'tiny', 'fast']
  },
  {
    name: 'llama3.2:3b',
    category: 'fast_chat',
    categories: ['small', 'fast_chat'],
    parameterSize: '3B',
    sizeGb: 2.0,
    minVramGb: 4,
    description: 'Llama 3.2 3B cân bằng tốc độ & chat đa dụng, hợp GPU 4GB.',
    tags: ['fast', 'chat', 'meta', 'small']
  },
  {
    name: 'qwen2.5:3b',
    category: 'fast_chat',
    categories: ['small', 'fast_chat'],
    parameterSize: '3B',
    sizeGb: 1.9,
    minVramGb: 4,
    description: 'Hỗ trợ tiếng Việt tốt, rất nhanh cho chat và tóm tắt.',
    tags: ['vietnamese', 'fast', 'small']
  },
  {
    name: 'qwen3:4b',
    category: 'fast_chat',
    categories: ['small', 'fast_chat', 'reasoning'],
    parameterSize: '4B',
    sizeGb: 2.6,
    minVramGb: 4,
    description: 'Qwen3 4B thế hệ mới, hỗ trợ suy luận gọn & tiếng Việt tự nhiên.',
    tags: ['qwen3', 'vietnamese', 'fast', 'thinking']
  },
  {
    name: 'gemma3:4b',
    category: 'vision',
    categories: ['small', 'fast_chat', 'vision'],
    parameterSize: '4B',
    sizeGb: 3.3,
    minVramGb: 6,
    description: 'Google Gemma 3 4B đa phương thức (hỗ trợ đọc ảnh + chat nhanh).',
    tags: ['google', 'vision', 'multimodal', 'fast']
  },
  {
    name: 'phi4-mini',
    category: 'reasoning',
    categories: ['small', 'fast_chat', 'reasoning'],
    parameterSize: '3.8B',
    sizeGb: 2.5,
    minVramGb: 4,
    description: 'Microsoft Phi-4 Mini mạnh về logic/toán gọn trên GPU 4-6GB.',
    tags: ['microsoft', 'reasoning', 'small']
  },
  {
    name: 'moondream',
    category: 'vision',
    categories: ['small', 'vision'],
    parameterSize: '1.8B',
    sizeGb: 1.7,
    minVramGb: 3,
    description: 'Model đọc ảnh cực nhẹ, chạy nhanh cho OCR & mô tả ảnh.',
    tags: ['vision', 'ocr', 'tiny']
  },
  // Mid-range 7B–9B (6–8GB VRAM)
  {
    name: 'qwen2.5-coder:7b',
    category: 'coding',
    categories: ['coding'],
    parameterSize: '7B',
    sizeGb: 4.7,
    minVramGb: 6,
    description: 'Vua lập trình tầm trung 7B, viết JS/Python/Rust/SQL cực chuẩn.',
    tags: ['coding', 'qwen', 'recommended', 'js', 'python']
  },
  {
    name: 'qwen3:8b',
    category: 'fast_chat',
    categories: ['fast_chat', 'coding', 'reasoning'],
    parameterSize: '8B',
    sizeGb: 5.2,
    minVramGb: 8,
    description: 'Qwen3 8B toàn diện: tiếng Việt rất mượt, code tốt & suy luận chắc.',
    tags: ['qwen3', 'vietnamese', 'all-rounder', 'recommended']
  },
  {
    name: 'llama3.1:8b',
    category: 'fast_chat',
    categories: ['fast_chat'],
    parameterSize: '8B',
    sizeGb: 4.9,
    minVramGb: 8,
    description: 'Llama 3.1 8B ổn định, hỗ trợ tool calling & context rộng.',
    tags: ['meta', 'chat', 'tools']
  },
  {
    name: 'deepseek-r1:7b',
    category: 'reasoning',
    categories: ['reasoning', 'coding'],
    parameterSize: '7B',
    sizeGb: 4.7,
    minVramGb: 6,
    description: 'DeepSeek-R1 7B chuyên suy luận chuỗi tư duy (CoT) & toán logic.',
    tags: ['deepseek', 'reasoning', 'math', 'thinking']
  },
  {
    name: 'deepseek-r1:8b',
    category: 'reasoning',
    categories: ['reasoning'],
    parameterSize: '8B',
    sizeGb: 4.9,
    minVramGb: 8,
    description: 'DeepSeek-R1 distill Llama 8B, phân tích logic sắc bén.',
    tags: ['deepseek', 'reasoning', 'thinking']
  },
  {
    name: 'qwen2.5vl:7b',
    category: 'vision',
    categories: ['vision'],
    parameterSize: '7B',
    sizeGb: 6.0,
    minVramGb: 8,
    description: 'Qwen2.5-VL 7B đọc ảnh, bảng biểu, OCR tiếng Việt/Anh xuất sắc.',
    tags: ['vision', 'ocr', 'qwen', 'recommended']
  },
  {
    name: 'minicpm-v:8b',
    category: 'vision',
    categories: ['vision'],
    parameterSize: '8B',
    sizeGb: 5.5,
    minVramGb: 8,
    description: 'MiniCPM-V 8B nhận diện ảnh màn hình & tài liệu chất lượng cao.',
    tags: ['vision', 'screenshot', 'ocr']
  },
  {
    name: 'llava:7b',
    category: 'vision',
    categories: ['vision'],
    parameterSize: '7B',
    sizeGb: 4.7,
    minVramGb: 6,
    description: 'LLaVA 7B phổ biến, tương thích rộng cho phân tích hình ảnh.',
    tags: ['vision', 'multimodal']
  },
  {
    name: 'mistral:7b',
    category: 'fast_chat',
    categories: ['fast_chat'],
    parameterSize: '7B',
    sizeGb: 4.1,
    minVramGb: 6,
    description: 'Mistral 7B tốc độ cao, trả lời rõ ràng & bám sát chỉ dẫn.',
    tags: ['mistral', 'fast', 'chat']
  },
  // High-capability 12B–16B (10–16GB VRAM)
  {
    name: 'gemma3:12b',
    category: 'vision',
    categories: ['vision', 'fast_chat', 'reasoning'],
    parameterSize: '12B',
    sizeGb: 8.1,
    minVramGb: 12,
    description: 'Gemma 3 12B cực mạnh đa phương thức (văn bản + hình ảnh), tối ưu GPU 12GB.',
    tags: ['google', 'vision', '12gb-vram', 'recommended']
  },
  {
    name: 'qwen2.5-coder:14b',
    category: 'coding',
    categories: ['coding', 'reasoning'],
    parameterSize: '14B',
    sizeGb: 9.0,
    minVramGb: 12,
    description: 'Model viết code 14B chất lượng cao, refactor & debug cực chuẩn.',
    tags: ['coding', '12gb-vram', 'recommended']
  },
  {
    name: 'qwen3:14b',
    category: 'reasoning',
    categories: ['reasoning', 'coding', 'fast_chat'],
    parameterSize: '14B',
    sizeGb: 9.3,
    minVramGb: 12,
    description: 'Qwen3 14B xuất sắc cho suy luận phức tạp, lập kế hoạch & tiếng Việt.',
    tags: ['qwen3', 'reasoning', 'vietnamese', '12gb-vram', 'recommended']
  },
  {
    name: 'deepseek-r1:14b',
    category: 'reasoning',
    categories: ['reasoning', 'coding'],
    parameterSize: '14B',
    sizeGb: 9.0,
    minVramGb: 12,
    description: 'DeepSeek-R1 14B phân tích kiến trúc, thuật toán và toán học mạnh.',
    tags: ['deepseek', 'reasoning', '12gb-vram']
  },
  {
    name: 'phi4:14b',
    category: 'reasoning',
    categories: ['reasoning', 'coding'],
    parameterSize: '14B',
    sizeGb: 9.1,
    minVramGb: 12,
    description: 'Microsoft Phi-4 14B vượt trội về STEM, toán & suy luận chặt chẽ.',
    tags: ['microsoft', 'reasoning', 'math', '12gb-vram']
  },
  {
    name: 'llama3.2-vision:11b',
    category: 'vision',
    categories: ['vision'],
    parameterSize: '11B',
    sizeGb: 7.9,
    minVramGb: 12,
    description: 'Llama 3.2 Vision 11B đọc biểu đồ, ảnh chụp và suy luận thị giác.',
    tags: ['meta', 'vision', '12gb-vram']
  },
  // Heavy / Workstation 24B–32B (16–24GB+ VRAM)
  {
    name: 'devstral:24b',
    category: 'coding',
    categories: ['coding'],
    parameterSize: '24B',
    sizeGb: 14.3,
    minVramGb: 16,
    description: 'Mistral Devstral 24B chuyên tác vụ Software Engineering Agent.',
    tags: ['coding', 'agent', 'mistral', 'workstation']
  },
  {
    name: 'qwen2.5-coder:32b',
    category: 'coding',
    categories: ['coding', 'reasoning'],
    parameterSize: '32B',
    sizeGb: 19.8,
    minVramGb: 24,
    description: 'Đỉnh cao lập trình cục bộ 32B cho máy GPU 24GB VRAM hoặc RAM lớn.',
    tags: ['coding', 'workstation', 'heavy']
  },
  {
    name: 'qwen3:32b',
    category: 'reasoning',
    categories: ['reasoning', 'coding'],
    parameterSize: '32B',
    sizeGb: 20.2,
    minVramGb: 24,
    description: 'Qwen3 32B cấp độ flagship cục bộ cho kiến trúc & phân tích sâu.',
    tags: ['qwen3', 'reasoning', 'workstation', 'heavy']
  },
  {
    name: 'gemma3:27b',
    category: 'reasoning',
    categories: ['reasoning', 'vision'],
    parameterSize: '27B',
    sizeGb: 17.4,
    minVramGb: 20,
    description: 'Gemma 3 27B đa phương thức cao cấp cho GPU 24GB.',
    tags: ['google', 'vision', 'workstation', 'heavy']
  },
  // Latest 2025-2026 Frontier Local Models
  {
    name: 'hf.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF:IQ3_XXS',
    category: 'reasoning',
    categories: ['reasoning', 'coding', 'agent'],
    parameterSize: '35B-A3B',
    sizeGb: 14.5,
    minVramGb: 16,
    releasedAt: '2026-12-08',
    isNew: true,
    supportedRuntimes: ['ollama', 'strata'],
    description: 'Qwen4 35B-A3B MoE (chỉ kích hoạt 3B mỗi token) nén IQ3_XXS — vừa gọn 24GB VRAM chạy ~88 tok/s.',
    tags: ['qwen4', 'moe', 'new', '24gb-vram']
  },
  {
    name: 'qwen3.6',
    category: 'coding',
    categories: ['coding', 'reasoning', 'agent', 'fast_chat'],
    parameterSize: '9B',
    sizeGb: 6.2,
    minVramGb: 8,
    releasedAt: '2026-11-20',
    isNew: true,
    supportedRuntimes: ['ollama', 'strata'],
    description: 'Qwen 3.6 đa năng thế hệ mới, tiếng Việt xuất sắc & gọi tool/agent chuẩn xác.',
    tags: ['qwen3.6', 'new', 'agent', 'vietnamese']
  },
  {
    name: 'gemma4:12b',
    category: 'vision',
    categories: ['vision', 'fast_chat', 'reasoning'],
    parameterSize: '12B',
    sizeGb: 8.1,
    minVramGb: 10,
    releasedAt: '2026-11-12',
    isNew: true,
    supportedRuntimes: ['ollama', 'strata'],
    description: 'Google Gemma 4 12B thế hệ mới — đọc ảnh, OCR & tiếng Việt vượt trội cho GPU 12GB.',
    tags: ['gemma4', 'google', 'vision', 'new']
  },
  {
    name: 'gemma4:27b',
    category: 'reasoning',
    categories: ['reasoning', 'vision', 'coding'],
    parameterSize: '27B',
    sizeGb: 17.0,
    minVramGb: 20,
    releasedAt: '2026-11-12',
    isNew: true,
    supportedRuntimes: ['ollama', 'strata'],
    description: 'Google Gemma 4 27B bản flagship hỗ trợ hình ảnh & lập trình cho GPU 24GB.',
    tags: ['gemma4', 'google', 'vision', 'new']
  },
  {
    name: 'llama4:scout',
    category: 'reasoning',
    categories: ['reasoning', 'coding', 'vision', 'agent'],
    parameterSize: '109B-A17B MoE',
    sizeGb: 38.0,
    minVramGb: 48,
    releasedAt: '2026-10-15',
    isNew: true,
    supportedRuntimes: ['strata', 'ollama'],
    description: 'Meta Llama 4 Scout MoE context siêu dài — nên chạy với Strata trên máy RAM >= 64GB hoặc nhiều GPU.',
    tags: ['llama4', 'meta', 'moe', 'strata', 'new']
  },
  {
    name: 'qwen3-coder:30b',
    category: 'coding',
    categories: ['coding', 'agent'],
    parameterSize: '30B-A3B MoE',
    sizeGb: 18.6,
    minVramGb: 22,
    releasedAt: '2026-09-25',
    isNew: true,
    supportedRuntimes: ['ollama', 'strata'],
    description: 'Qwen3-Coder 30B-A3B MoE chuyên Agent lập trình repo lớn với tốc độ rất cao.',
    tags: ['qwen3', 'coding', 'moe', 'agent', 'new']
  },
  {
    name: 'phi4-reasoning:14b',
    category: 'reasoning',
    categories: ['reasoning', 'coding'],
    parameterSize: '14B',
    sizeGb: 9.1,
    minVramGb: 12,
    releasedAt: '2026-08-30',
    isNew: true,
    supportedRuntimes: ['ollama', 'strata'],
    description: 'Microsoft Phi-4 Reasoning 14B tối ưu suy luận toán học & logic chặt chẽ cho GPU 12GB.',
    tags: ['microsoft', 'phi4', 'reasoning', '12gb-vram']
  },
  {
    name: 'Qwen4-35B-A3B-NVFP4',
    category: 'reasoning',
    categories: ['reasoning', 'coding', 'agent'],
    parameterSize: '35B-A3B NVFP4',
    sizeGb: 18.5,
    minVramGb: 24,
    releasedAt: '2026-12-09',
    isNew: true,
    supportedRuntimes: ['basalt', 'strata'],
    requiresBlackwell: true,
    description: 'Gói NVFP4 chuyên dụng cho Basalt trên NVIDIA Blackwell (RTX 5080/5090/GB10) tốc độ cực đại.',
    tags: ['basalt', 'nvfp4', 'blackwell', 'new']
  }
];

export const BENCHMARK_PROFILES = {
  quick: {
    id: 'quick',
    label: 'Nhanh (~15–30s)',
    prompts: ['fast_chat', 'coding', 'reasoning'],
    numPredict: { fast_chat: 140, coding: 180, reasoning: 160 }
  },
  standard: {
    id: 'standard',
    label: 'Tiêu chuẩn (~30–60s)',
    prompts: ['fast_chat', 'coding', 'reasoning', 'json_extraction'],
    numPredict: { fast_chat: 220, coding: 260, reasoning: 240, json_extraction: 220 }
  },
  full: {
    id: 'full',
    label: 'Toàn diện (~1–2 phút)',
    prompts: ['fast_chat', 'coding', 'reasoning', 'json_extraction', 'instruction_vn'],
    numPredict: { fast_chat: 260, coding: 320, reasoning: 280, json_extraction: 260, instruction_vn: 180 }
  }
};

// =========================================================
// Deterministic Prompt Evaluators (Zero External Judge!)
// =========================================================
function stripThinkBlocks(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

function tryExtractJsonObjects(text) {
  const results = [];
  const cleaned = String(text || '').trim();
  if (!cleaned) return results;

  // Try direct parse first
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      results.push(direct);
    }
  } catch {}

  // Try code-fenced JSON blocks
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let m;
  while ((m = fenceRe.exec(cleaned)) !== null) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push(parsed);
      }
    } catch {}
  }

  // Regex fallback for inline `{...}` objects
  const braceRe = /\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g;
  while ((m = braceRe.exec(cleaned)) !== null) {
    try {
      const parsed = JSON.parse(m[0]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push(parsed);
      }
    } catch {}
  }
  return results;
}

function hasSevereRepetition(text) {
  const s = String(text || '').trim();
  if (s.length < 80) return false;
  // Detect obvious 4x consecutive repeated 12+ char chunk
  return /(.{12,60})\1{3,}/.test(s);
}

const BENCHMARK_CASES = {
  fast_chat: {
    id: 'fast_chat',
    label: 'Chat tiếng Việt nhanh',
    system: 'Bạn là trợ lý AI súc tích. Trả lời trực tiếp vào trọng tâm, không giải thích dài dòng.',
    user: 'Hãy viết đúng 3 gạch đầu dòng ngắn gọn bằng tiếng Việt giải thích lợi ích của việc chạy AI cục bộ (Local AI) về bảo mật và tốc độ.',
    evaluate(content, thinking) {
      const answer = stripThinkBlocks(content);
      if (!answer) {
        return {
          score: thinking ? 18 : 0,
          notes: thinking ? 'Chỉ sinh thinking, chưa ra câu trả lời cuối' : 'Phản hồi rỗng'
        };
      }
      let score = 0;
      const notes = [];
      const hasVi = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(answer);
      if (hasVi) {
        score += 30;
      } else {
        notes.push('thiếu dấu tiếng Việt');
      }

      const bulletMatches = answer.match(/^\s*(?:[-*•+]|\d+[.)])\s+\S/gm) || [];
      const nonEmptyLines = answer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const count = Math.max(bulletMatches.length, nonEmptyLines.length >= 3 ? 3 : nonEmptyLines.length);
      if (bulletMatches.length >= 3) {
        score += 35;
      } else if (count >= 3) {
        score += 28;
      } else if (count === 2) {
        score += 18;
        notes.push('chỉ có 2 ý');
      } else {
        score += 8;
        notes.push('chưa đủ 3 gạch đầu dòng');
      }

      if (/(bảo mật|riêng tư|cục bộ|offline|dữ liệu|nội bộ|không gửi|privacy)/i.test(answer)) {
        score += 15;
      } else {
        notes.push('thiếu ý bảo mật');
      }

      if (/(tốc độ|nhanh|độ trễ|phản hồi|không phụ thuộc mạng|latency|speed)/i.test(answer)) {
        score += 10;
      } else {
        notes.push('thiếu ý tốc độ');
      }

      const cleanLen = answer.length >= 50 && answer.length <= 1600 && !hasSevereRepetition(answer);
      if (cleanLen) {
        score += 10;
      } else {
        notes.push(hasSevereRepetition(answer) ? 'lặp chữ' : 'độ dài chưa hợp lý');
      }

      return {
        score: Math.max(0, Math.min(100, score)),
        notes: notes.length ? notes.join(', ') : 'Đạt chuẩn 3 ý tiếng Việt rõ ràng'
      };
    }
  },
  coding: {
    id: 'coding',
    label: 'Lập trình JavaScript',
    system: 'Bạn là kỹ sư phần mềm. Trả lời bằng mã nguồn JavaScript sạch, chính xác, không giải thích dài.',
    user: 'Viết hàm JavaScript tên `isPrime(n)` kiểm tra số nguyên tố, xử lý `n <= 1`, `n === 2` và số chẵn. Chỉ trả về code.',
    evaluate(content, thinking) {
      const answer = stripThinkBlocks(content) || stripThinkBlocks(thinking);
      if (!answer) return { score: 0, notes: 'Phản hồi rỗng' };

      const fence = answer.match(/```(?:js|javascript|ts|typescript)?\s*([\s\S]*?)```/i);
      const code = fence ? fence[1].trim() : answer;

      let score = 0;
      const notes = [];

      if (/\bfunction\s+isPrime\s*\(|\b(?:const|let|var)\s+isPrime\s*=\s*(?:\([^)]*\)|[a-zA-Z_$]\w*)\s*=>/.test(code)) {
        score += 25;
      } else if (/isPrime/.test(code)) {
        score += 12;
        notes.push('khai báo hàm chưa chuẩn');
      } else {
        notes.push('thiếu hàm isPrime');
      }

      if (/(n\s*<=\s*1|n\s*<\s*2|1\s*>=\s*n|2\s*>\s*n)/.test(code)) {
        score += 20;
      } else {
        notes.push('chưa xử lý n <= 1');
      }

      if (/(n\s*===?\s*2|n\s*%\s*2\s*===?\s*0|n\s*<=\s*3)/.test(code)) {
        score += 15;
      } else {
        notes.push('chưa tối ưu n === 2 / số chẵn');
      }

      if (/\b(?:for|while)\s*\(/.test(code) && /%/.test(code)) {
        score += 20;
      } else {
        notes.push('thiếu vòng lặp hoặc phép chia lấy dư %');
      }

      if (/\breturn\s+true\b/.test(code) && /\breturn\s+false\b/.test(code)) {
        score += 15;
      } else if (/\breturn\b/.test(code)) {
        score += 7;
        notes.push('thiếu return true/false rõ ràng');
      } else {
        notes.push('thiếu return');
      }

      const openBraces = (code.match(/\{/g) || []).length;
      const closeBraces = (code.match(/\}/g) || []).length;
      if (openBraces > 0 && openBraces === closeBraces && !hasSevereRepetition(code)) {
        score += 5;
      } else {
        notes.push('ngoặc code không cân');
      }

      return {
        score: Math.max(0, Math.min(100, score)),
        notes: notes.length ? notes.join(', ') : 'Code isPrime(n) đúng cấu trúc & edge-case'
      };
    }
  },
  reasoning: {
    id: 'reasoning',
    label: 'Suy luận toán & JSON',
    system: 'Bạn là chuyên gia suy luận chính xác. Chỉ xuất DUY NHẤT một đối tượng JSON hợp lệ, không kèm giải thích ngoài JSON.',
    user: 'Một máy chủ có 3 GPU với dung lượng VRAM lần lượt là 12GB, 4GB và 8GB. Model A cần 5.5GB VRAM, Model B cần 7.2GB VRAM. Tính tổng VRAM máy chủ (totalVram), kiểm tra Model A có vừa trên GPU 12GB không (fitsOnGpu12), và tính VRAM còn trống trên GPU 12GB sau khi nạp Model A (remainingAfterA). Chỉ trả về DUY NHẤT JSON dạng {"totalVram":<số>,"fitsOnGpu12":<true/false>,"remainingAfterA":<số>}.',
    evaluate(content, thinking) {
      const answer = stripThinkBlocks(content);
      const fallbackText = answer || stripThinkBlocks(thinking);
      if (!fallbackText) return { score: 0, notes: 'Phản hồi rỗng' };

      const objs = tryExtractJsonObjects(answer);
      const picked =
        objs.find((o) => 'totalVram' in o || 'remainingAfterA' in o || 'fitsOnGpu12' in o) ||
        objs[0] ||
        null;

      if (picked) {
        let score = 25; // valid JSON
        const notes = [];
        const total = Number(picked.totalVram);
        if (Math.abs(total - 24) < 0.01) score += 25;
        else notes.push(`totalVram=${picked.totalVram} (đúng: 24)`);

        if (picked.fitsOnGpu12 === true) score += 25;
        else if (String(picked.fitsOnGpu12).toLowerCase() === 'true') {
          score += 15;
          notes.push('fitsOnGpu12 nên là boolean');
        } else {
          notes.push(`fitsOnGpu12=${picked.fitsOnGpu12} (đúng: true)`);
        }

        const rem = Number(picked.remainingAfterA);
        if (Math.abs(rem - 6.5) < 0.01) score += 25;
        else notes.push(`remainingAfterA=${picked.remainingAfterA} (đúng: 6.5)`);

        return {
          score: Math.max(0, Math.min(100, score)),
          notes: notes.length ? notes.join(', ') : 'JSON chính xác tuyệt đối (24, true, 6.5)'
        };
      }

      // Partial credit if model answered in prose without strict JSON
      let partial = 0;
      if (/\b24\b/.test(fallbackText)) partial += 15;
      if (/\b6\.5\b/.test(fallbackText)) partial += 15;
      if (/\btrue\b|có vừa|đủ vram/i.test(fallbackText)) partial += 10;
      return {
        score: Math.min(40, partial),
        notes: 'Không trả đúng định dạng JSON'
      };
    }
  },
  json_extraction: {
    id: 'json_extraction',
    label: 'Trích xuất cấu trúc JSON',
    system: 'Chỉ xuất DUY NHẤT một đối tượng JSON hợp lệ theo đúng các khóa yêu cầu.',
    user: 'Trích xuất dữ liệu từ đoạn sau thành JSON gồm 4 khóa: node (string), gpu (string), vramGb (number), modelsCount (number). Đoạn văn: "Máy chủ Ubuntu-GPU-01 trang bị card RTX 4060 Ti dung lượng 16 GB VRAM và đang cài sẵn 3 mô hình Ollama."',
    evaluate(content, thinking) {
      const answer = stripThinkBlocks(content) || stripThinkBlocks(thinking);
      if (!answer) return { score: 0, notes: 'Phản hồi rỗng' };

      const objs = tryExtractJsonObjects(answer);
      const picked = objs.find((o) => 'node' in o || 'gpu' in o || 'vramGb' in o) || objs[0] || null;
      if (!picked) return { score: 10, notes: 'Không parse được JSON' };

      let score = 20;
      const notes = [];
      if (/ubuntu-gpu-01/i.test(String(picked.node || ''))) score += 20;
      else notes.push('sai trường node');

      if (/4060/i.test(String(picked.gpu || ''))) score += 20;
      else notes.push('sai trường gpu');

      if (Math.abs(Number(picked.vramGb) - 16) < 0.01) score += 20;
      else notes.push('sai vramGb');

      if (Number(picked.modelsCount) === 3) score += 20;
      else notes.push('sai modelsCount');

      return {
        score: Math.max(0, Math.min(100, score)),
        notes: notes.length ? notes.join(', ') : 'Trích xuất JSON chuẩn 4/4 trường'
      };
    }
  },
  instruction_vn: {
    id: 'instruction_vn',
    label: 'Tuân thủ ràng buộc tiếng Việt',
    system: 'Trả lời cực kỳ ngắn gọn bằng tiếng Việt theo đúng định dạng yêu cầu, không thêm mở bài/kết luận.',
    user: 'Liệt kê ĐÚNG 2 lệnh Git để xem lịch sử commit ngắn gọn và tạo nhánh mới tên `feat/ai`. Mỗi lệnh trên 1 dòng bắt đầu bằng `- `, dùng backtick bao quanh lệnh.',
    evaluate(content, thinking) {
      const answer = stripThinkBlocks(content) || stripThinkBlocks(thinking);
      if (!answer) return { score: 0, notes: 'Phản hồi rỗng' };
      const lines = answer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const bulletLines = lines.filter((l) => /^[-*•]\s+/.test(l));
      let score = 0;
      const notes = [];
      if (bulletLines.length === 2) score += 30;
      else if (bulletLines.length >= 1) { score += 15; notes.push(`có ${bulletLines.length} dòng gạch đầu dòng (chuẩn: 2)`); }
      else notes.push('thiếu gạch đầu dòng - ');

      if (/git\s+log/i.test(answer)) score += 30;
      else notes.push('thiếu lệnh git log');

      if (/git\s+(?:checkout\s+-b|switch\s+-c)\s+feat\/ai/i.test(answer)) score += 30;
      else notes.push('thiếu lệnh tạo nhánh feat/ai');

      if (!hasSevereRepetition(answer) && answer.length <= 360) score += 10;
      else notes.push('dài dòng hoặc lặp');

      return {
        score: Math.max(0, Math.min(100, score)),
        notes: notes.length ? notes.join(', ') : 'Tuân thủ chính xác ràng buộc tiếng Việt (2/2 lệnh)'
      };
    }
  }
};

function computeSpeedScore(avgTokensPerSec, avgWarmTtftMs) {
  const tps = Number(avgTokensPerSec) || 0;
  if (tps <= 0) return 0;
  // Smooth log curve: 5 tok/s ~35, 15 tok/s ~63, 30 tok/s ~82, 60+ tok/s ~98-100
  let score = 19.5 * Math.log2(tps + 0.8) - 14.5;
  const warmTtft = Number(avgWarmTtftMs) || 0;
  if (warmTtft > 5000) score -= 10;
  else if (warmTtft > 2500) score -= 5;
  else if (warmTtft > 1200) score -= 2;
  else if (warmTtft > 0 && warmTtft < 400) score += 3;
  return Math.max(5, Math.min(100, Math.round(score)));
}

function computeResourceScore({ vramGb, sizeGb, machineVramGb, machineRamGb, maxLoadMs }) {
  const loadedSize = Number(sizeGb) || Number(vramGb) || 0;
  const usedVram = Number(vramGb) || 0;
  const gpuCap = Number(machineVramGb) || 0;
  const ramCap = Number(machineRamGb) || 0;
  const loadMs = Number(maxLoadMs) || 0;

  let vramFitLabel = '100% GPU';
  let score = 75;

  if (gpuCap > 0) {
    const vramRatio = loadedSize > 0 ? usedVram / loadedSize : 0;
    if (usedVram > 0 && vramRatio >= 0.9 && usedVram <= gpuCap * 0.98) {
      vramFitLabel = '100% GPU';
      const fillRatio = Math.min(1, usedVram / gpuCap);
      score = Math.round(96 - fillRatio * 24);
    } else if (usedVram > 0 && vramRatio >= 0.4) {
      vramFitLabel = 'GPU + RAM';
      score = Math.round(52 + vramRatio * 22);
    } else if (usedVram === 0 && loadedSize > 0) {
      const ramRatio = ramCap > 0 ? loadedSize / ramCap : 0.5;
      if (ramRatio > 0.78) {
        vramFitLabel = 'Rất nặng';
        score = 26;
      } else {
        vramFitLabel = 'Chạy RAM/CPU';
        score = Math.round(56 - ramRatio * 26);
      }
    } else if (loadedSize > 0) {
      vramFitLabel = 'Rất nặng';
      score = 32;
    }
  } else {
    // CPU / RAM only machine
    const ramRatio = ramCap > 0 && loadedSize > 0 ? loadedSize / ramCap : 0.35;
    if (ramRatio > 0.75) {
      vramFitLabel = 'Rất nặng';
      score = 26;
    } else {
      vramFitLabel = 'Chạy RAM/CPU';
      score = Math.max(36, Math.min(82, Math.round(80 - ramRatio * 45)));
    }
  }

  if (loadMs > 30000) score -= 15;
  else if (loadMs > 15000) score -= 8;
  else if (loadMs > 8000) score -= 3;

  return {
    resourceScore: Math.max(5, Math.min(100, Math.round(score))),
    vramFitLabel
  };
}

function scoreToGrade(score) {
  if (score >= 88) return 'S';
  if (score >= 78) return 'A';
  if (score >= 66) return 'B';
  if (score >= 52) return 'C';
  return 'D';
}

function buildVietnameseVerdict({ grade, efficiencyScore, tokensPerSec, vramFitLabel, qualityScore }) {
  if (grade === 'S') {
    return `Hạng S (${efficiencyScore}đ) — ${tokensPerSec} tok/s, ${vramFitLabel}, chất lượng ${qualityScore}đ. Xuất sắc làm model chủ lực trên máy này.`;
  }
  if (grade === 'A') {
    return `Hạng A (${efficiencyScore}đ) — ${tokensPerSec} tok/s, ${vramFitLabel}, chất lượng ${qualityScore}đ. Rất hiệu quả và ổn định.`;
  }
  if (grade === 'B') {
    return `Hạng B (${efficiencyScore}đ) — ${tokensPerSec} tok/s, ${vramFitLabel}. Dùng tốt cho tác vụ chuyên biệt.`;
  }
  if (grade === 'C') {
    return `Hạng C (${efficiencyScore}đ) — ${tokensPerSec} tok/s, ${vramFitLabel}. Trung bình, nên cân nhắc model nhẹ/tối ưu hơn.`;
  }
  return `Hạng D (${efficiencyScore}đ) — ${tokensPerSec} tok/s, ${vramFitLabel}. Chưa phù hợp phần cứng máy này, nên thay bằng model khác hoặc chuyển sang máy VRAM cao hơn.`;
}

function hasVisionSupport(modelName, capabilities = []) {
  if (Array.isArray(capabilities) && capabilities.some((c) => /vision|image/i.test(String(c)))) {
    return true;
  }
  return /(vl|vision|llava|minicpm-v|pixtral|bakllava|moondream|gemma3|gemma-3|gemma4|gemma-4|llama4|qwen4|qwen3\.5|mimo|mistral-small3\.1|inkling)/i.test(String(modelName || ''));
}

function estimateModelParamsGb(modelName = '', sizeGb = 0) {
  const s = Number(sizeGb) || 0;
  if (s > 0) return s;
  const low = String(modelName || '').toLowerCase();
  const m = low.match(/\b(\d+(?:\.\d+)?)b\b/);
  if (!m) return 0;
  const b = Number(m[1]);
  if (!Number.isFinite(b) || b <= 0) return 0;
  if (/iq3|q3/.test(low)) return Math.round(b * 0.45 * 10) / 10;
  if (/iq2|q2/.test(low)) return Math.round(b * 0.35 * 10) / 10;
  if (/q8/.test(low)) return Math.round(b * 1.05 * 10) / 10;
  return Math.round(b * 0.62 * 10) / 10;
}

export function recommendOptimalModelConfig({
  model = '',
  modelMeta = {},
  benchmark = null,
  node = null,
  runtime = ''
} = {}) {
  const nameLower = String(model || '').toLowerCase();
  const gpus = Array.isArray(node?.gpu?.gpus) ? node.gpu.gpus : (Array.isArray(node?.gpus) ? node.gpus : []);
  const gpuCount = Number(node?.gpu?.count) || (gpus.length > 0 ? gpus.length : (Number(node?.gpu?.vramGb || node?.vramGb) > 0 ? 1 : 0));
  const gpuName = String(node?.gpu?.name || '').trim();
  const vramGb = Number(node?.gpu?.vramGb ?? node?.vramGb ?? benchmark?.telemetry?.gpuVramTotalGb ?? 0) || 0;
  const ramGb = Number(node?.ram?.totalGb ?? node?.ramGb ?? benchmark?.telemetry?.ramTotalGb ?? 0) || 0;
  const platform = String(node?.platform || '').toLowerCase();
  const estSizeGb = Number(modelMeta?.vramGb || benchmark?.modelMeta?.vramGb || modelMeta?.sizeGb || benchmark?.modelMeta?.sizeGb)
    || estimateModelParamsGb(model, 0);
  const isMoe = /(a\d+b|moe|mixtral|qwen4|deepseek-v[34]|scout|maverick)/i.test(nameLower);
  const isNvfp4 = /(nvfp4|basalt|fp4)/i.test(nameLower);

  const engRec = recommendLocalAiEngine({ platform, gpu: { name: gpuName, vramGb, count: gpuCount }, gpus, ram: { totalGb: ramGb } });
  const requestedRuntime = runtime ? normalizeBenchRuntime(runtime) : '';

  let recommendedRuntime = requestedRuntime || 'ollama';
  if (!requestedRuntime) {
    if (engRec.basaltCompatible && (isNvfp4 || isMoe)) {
      recommendedRuntime = 'basalt';
    } else if (isMoe && estSizeGb > 0 && vramGb > 0 && estSizeGb > vramGb * 0.95 && ramGb >= 32) {
      recommendedRuntime = 'strata';
    } else {
      recommendedRuntime = 'ollama';
    }
  }

  const freeVram = vramGb > 0 && estSizeGb > 0 ? vramGb - estSizeGb : (vramGb - 6);
  let numCtx = 8192;
  let kvCacheType = 'q8_0';
  let keepAlive = '10m';
  let suggestedQuant = 'Q4_K_M';

  if (vramGb >= 20) {
    if (freeVram >= 6) {
      numCtx = 32768;
      kvCacheType = 'q8_0';
      keepAlive = '15m';
      suggestedQuant = freeVram >= 12 ? 'Q6_K / Q8_0' : 'Q4_K_M';
    } else if (freeVram >= 2) {
      numCtx = 16384;
      kvCacheType = 'q8_0';
      keepAlive = '10m';
      suggestedQuant = isMoe ? 'IQ3_XXS / Q4_K_M' : 'Q4_K_M';
    } else {
      numCtx = 16384;
      kvCacheType = 'q4_0';
      keepAlive = '5m';
      suggestedQuant = 'IQ3_XXS / IQ2_XS';
    }
  } else if (vramGb >= 12) {
    if (freeVram >= 3) {
      numCtx = 16384;
      kvCacheType = 'q8_0';
      keepAlive = '10m';
      suggestedQuant = 'Q4_K_M';
    } else {
      numCtx = 8192;
      kvCacheType = 'q4_0';
      keepAlive = '5m';
      suggestedQuant = 'IQ3_XXS / Q4_K_S';
    }
  } else if (vramGb > 0) {
    numCtx = freeVram >= 2 ? 8192 : 4096;
    kvCacheType = 'q4_0';
    keepAlive = '5m';
    suggestedQuant = 'Q4_K_M / IQ4_XS';
  } else {
    numCtx = ramGb >= 32 ? 16384 : 8192;
    kvCacheType = 'q8_0';
    keepAlive = '5m';
    suggestedQuant = 'Q4_K_M (CPU)';
  }

  if (engRec.basaltCompatible && recommendedRuntime === 'basalt') {
    suggestedQuant = 'NVFP4';
  }

  const cudaVisibleDevices = gpuCount > 1
    ? (gpus.length > 0 ? gpus.map((g, idx) => String(g.index ?? idx)).join(',') : Array.from({ length: gpuCount }, (_, i) => String(i)).join(','))
    : '';
  const strataGpuIds = gpuCount > 1 ? 'all' : (gpuCount === 1 ? '0' : '');
  const flashAttention = vramGb > 0 || platform === 'darwin' ? '1' : '';

  const ollamaConfig = {
    numCtx,
    kvCacheType,
    flashAttention,
    keepAlive,
    numParallel: 1,
    maxLoadedModels: 1,
    cudaVisibleDevices
  };
  const strataConfig = {
    gpuIds: strataGpuIds,
    access: 'lan',
    idleAutoStopMin: 15
  };
  const basaltConfig = {
    gpuIds: strataGpuIds,
    kvCache: vramGb >= 24 ? 'bf16' : 'fp8',
    access: 'lan'
  };

  const ctxLabel = numCtx >= 1024 ? `${Math.round(numCtx / 1024)}K` : String(numCtx);
  const rtIcon = getRuntimeMeta(recommendedRuntime).icon;
  const rtLabel = getRuntimeMeta(recommendedRuntime).label;
  const multiGpuNote = gpuCount > 1 ? ` • ${gpuCount}× VGA (${cudaVisibleDevices})` : '';
  const summary = recommendedRuntime === 'basalt'
    ? `${rtIcon} ${rtLabel}${multiGpuNote} • NVFP4 • KV ${basaltConfig.kvCache.toUpperCase()} • Context ${ctxLabel}`
    : recommendedRuntime === 'strata'
    ? `${rtIcon} ${rtLabel}${multiGpuNote} • Tự offload RAM • Tự ngủ ${strataConfig.idleAutoStopMin}p • Quant ${suggestedQuant}`
    : `${rtIcon} ${rtLabel}${multiGpuNote} • num_ctx ${ctxLabel} • KV ${kvCacheType} • FlashAttn ${flashAttention === '1' ? 'BẬT' : 'Auto'} • Max 1 model`;

  const reasons = [];
  if (gpuCount > 1) {
    reasons.push(`Ghép cả ${gpuCount} GPU (${vramGb} GB VRAM tổng) để tránh rớt layer ra CPU.`);
  }
  if (vramGb > 0 && estSizeGb > 0) {
    reasons.push(estSizeGb <= vramGb * 0.9
      ? `Model (~${estSizeGb} GB) nằm gọn 100% trong ${vramGb} GB VRAM, giữ FlashAttn BẬT + KV ${kvCacheType}.`
      : `Model (~${estSizeGb} GB) sát ngưỡng ${vramGb} GB VRAM — nên giới hạn maxLoadedModels=1 và dùng KV ${kvCacheType}.`);
  }
  if (isMoe && !engRec.basaltCompatible && vramGb < estSizeGb && ramGb >= 32) {
    reasons.push('Model MoE lớn hơn VRAM — Strata có thể offload chuyên gia sang RAM hiệu quả hơn.');
  }
  if (isNvfp4 && !engRec.basaltCompatible) {
    reasons.push('Lưu ý: NVFP4/Basalt cần GPU NVIDIA Blackwell (RTX 50-series / GB10); máy này nên dùng GGUF trên Ollama.');
  }

  return {
    recommendedRuntime,
    suggestedQuant,
    summary,
    reasons,
    ollama: ollamaConfig,
    strata: strataConfig,
    basalt: basaltConfig
  };
}

async function streamBenchmarkOpenAiChat(apiBaseUrl, { model = 'auto', messages = [], maxTokens = 200, apiKey = '', timeoutMs = 150000 } = {}) {
  const cleanBase = String(apiBaseUrl || '').replace(/\/+$/, '');
  const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const startedAt = performance.now();
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: model || 'auto',
      messages,
      temperature: 0.1,
      max_tokens: Number(maxTokens) || 200,
      stream: true
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
  }

  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('text/event-stream') && !ct.includes('ndjson')) {
    const json = await res.json().catch(() => ({}));
    const wallMs = Math.max(1, Math.round(performance.now() - startedAt));
    const content = String(json.choices?.[0]?.message?.content || json.message?.content || '');
    const thinking = String(json.choices?.[0]?.message?.reasoning_content || '');
    const completionTokens = Number(json.usage?.completion_tokens) || Math.max(1, Math.round(content.length / 4));
    const tokensPerSec = Math.round((completionTokens / (wallMs / 1000)) * 10) / 10;
    return {
      content,
      thinking,
      tokensPerSec,
      promptTokensPerSec: 0,
      ttftMs: wallMs,
      warmTtftMs: wallMs,
      loadMs: 0,
      wallMs,
      evalCount: completionTokens
    };
  }

  let firstTokenAt = 0;
  let content = '';
  let thinking = '';
  let evalCount = 0;
  let promptTokensPerSec = 0;
  let explicitTps = 0;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line === 'data: [DONE]' || line === '[DONE]') continue;
      const jsonStr = line.startsWith('data:') ? line.slice(5).trim() : line;
      let chunk;
      try {
        chunk = JSON.parse(jsonStr);
      } catch {
        continue;
      }
      const delta = chunk.choices?.[0]?.delta || {};
      if (typeof delta.content === 'string' && delta.content) {
        if (!firstTokenAt) firstTokenAt = performance.now();
        content += delta.content;
        evalCount += 1;
      }
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        if (!firstTokenAt) firstTokenAt = performance.now();
        thinking += delta.reasoning_content;
      }
      if (chunk.usage?.completion_tokens) {
        evalCount = Number(chunk.usage.completion_tokens) || evalCount;
      }
      if (chunk.timings?.predicted_per_second) {
        explicitTps = Number(chunk.timings.predicted_per_second) || explicitTps;
      }
      if (chunk.timings?.prompt_per_second) {
        promptTokensPerSec = Number(chunk.timings.prompt_per_second) || promptTokensPerSec;
      }
    }
  }

  const endAt = performance.now();
  const wallMs = Math.max(1, Math.round(endAt - startedAt));
  const ttftMs = firstTokenAt ? Math.max(1, Math.round(firstTokenAt - startedAt)) : wallMs;
  const genMs = firstTokenAt ? Math.max(50, endAt - firstTokenAt) : wallMs;
  const effectiveEval = evalCount > 0 ? evalCount : Math.max(1, Math.round((content.length + thinking.length) / 4));
  const computedTps = Math.round((effectiveEval / (genMs / 1000)) * 10) / 10;
  return {
    content,
    thinking,
    tokensPerSec: explicitTps > 0 ? Math.round(explicitTps * 10) / 10 : computedTps,
    promptTokensPerSec: Math.round(promptTokensPerSec * 10) / 10,
    ttftMs,
    warmTtftMs: ttftMs,
    loadMs: 0,
    wallMs,
    evalCount: effectiveEval
  };
}

const MODEL_LOAD_FAILURE_RULES = [
  {
    code: 'ILLEGAL_SPLIT_FILE',
    re: /illegal split file/i,
    corrupt: true,
    hint: '⚠️ File GGUF nhiều phần (split) bị hỏng hoặc tải thiếu. Hãy xoá model này rồi pull/tải lại TOÀN BỘ blob (kể cả các phần -00001-of-0000N).'
  },
  {
    code: 'CORRUPT_MODEL_BLOB',
    re: /error loading model|invalid magic|failed to load model|unexpected end of file|tensor\b.*not found|missing (?:tensor|metadata)/i,
    corrupt: true,
    hint: '⚠️ Blob model GGUF không hợp lệ (hỏng hoặc tải thiếu). Hãy xoá model và tải lại từ đầu.'
  },
  {
    code: 'MODEL_FILE_MISSING',
    re: /no such file or directory|blob .*not found|cannot open|file not found/i,
    corrupt: true,
    hint: '⚠️ Không tìm thấy file/blob model trên đĩa. Hãy xoá model và pull lại.'
  },
  {
    code: 'INSUFFICIENT_MEMORY',
    re: /out of memory|cuda (?:malloc|error)|hip out of memory|failed to allocate|not enough memory/i,
    corrupt: false,
    hint: '⚠️ Không đủ VRAM/RAM để nạp model. Hãy giảm ctx, dùng bản quant nhỏ hơn hoặc chọn máy khác.'
  },
  {
    code: 'LLAMA_SERVER_CRASH',
    re: /llama-server process has terminated|process has terminated|exit status/i,
    corrupt: false,
    hint: '⚠️ llama-server thoát khi khởi động. Kiểm tra log engine, unload model rồi thử lại.'
  }
];

export function classifyModelLoadFailure(rawError, modelName = '') {
  const msg = String(rawError || '').replace(/\s+/g, ' ').trim();
  const details = { model: String(modelName || '') };
  if (!msg) {
    return { fatal: false, code: 'BENCHMARK_FAILED', corruptModel: false, message: '', hint: '', details };
  }
  for (const rule of MODEL_LOAD_FAILURE_RULES) {
    if (rule.re.test(msg)) {
      return {
        fatal: true,
        code: rule.code,
        corruptModel: Boolean(rule.corrupt),
        message: msg,
        hint: rule.hint,
        details
      };
    }
  }
  return { fatal: false, code: 'BENCHMARK_FAILED', corruptModel: false, message: msg, hint: '', details };
}

export async function runLocalBenchmark({
  ollamaUrl,
  strataUrl = 'http://127.0.0.1:11435',
  basaltUrl = DEFAULT_BASALT_URL,
  magnitudeUrl = DEFAULT_MAGNITUDE_URL,
  strataApiKey = '',
  runtime = 'ollama',
  model,
  profile = 'quick',
  nodeId = '',
  nodeName = '',
  gpuName = '',
  gpuCount = 1,
  gpus = [],
  gpuVramGb = 0,
  ramTotalGb = 0,
  numCtx = 0,
  onStep = null
} = {}) {
  const rtId = normalizeBenchRuntime(runtime);
  const rtMeta = getRuntimeMeta(rtId);
  if (rtMeta.status === 'coming_soon' || !rtMeta.supportsBenchmark) {
    throw new Error(`Môi trường "${rtMeta.label}" đang ở trạng thái Sắp hỗ trợ — chưa thể benchmark trực tiếp.`);
  }

  const targetModel = String(model || (rtId !== 'ollama' ? 'auto' : '')).trim();
  if (!targetModel) throw new Error('Thiếu tên model cần benchmark.');

  const rawCtx = Number(numCtx) || 0;
  const cleanNumCtx = rawCtx >= 1024 && rawCtx <= 1048576 ? Math.round(rawCtx) : 0;

  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const profKey = VALID_PROFILES.includes(profile) ? profile : 'quick';
  const prof = BENCHMARK_PROFILES[profKey];
  const startedAt = new Date().toISOString();
  const benchStartMs = Date.now();

  let effectiveOpenAiBase = '';
  let effectiveApiKey = strataApiKey || '';
  if (rtId === 'strata') {
    const st = await getStrataDetails(strataUrl, { apiKey: strataApiKey }).catch(() => ({ available: false }));
    if (!st.available) throw new Error('Strata AI (:11435) chưa bật trên máy này.');
    effectiveOpenAiBase = st.apiBaseUrl || `${String(strataUrl).replace(/\/+$/, '')}/v1`;
    if (!effectiveApiKey) {
      effectiveApiKey = await getStrataLocalApiKey().catch(() => '');
    }
  } else if (rtId === 'basalt') {
    const ba = await getBasaltDetails(basaltUrl).catch(() => ({ available: false }));
    if (!ba.available) throw new Error('Basalt AI (:11436) chưa bật trên máy này.');
    effectiveOpenAiBase = ba.apiBaseUrl || `${String(basaltUrl).replace(/\/+$/, '')}/v1`;
  } else if (rtId === 'magnitude') {
    const mg = await getMagnitudeDetails(magnitudeUrl).catch(() => ({ available: false }));
    if (!mg.available) throw new Error('Magnitude AI (:10100) chưa bật trên máy này.');
    effectiveOpenAiBase = mg.apiBaseUrl || `${String(magnitudeUrl).replace(/\/+$/, '')}/inference/v1`;
  }

  const tests = [];
  let liveTelemetry = null;
  let ollamaSnapshot = null;

  for (let i = 0; i < prof.prompts.length; i++) {
    const caseKey = prof.prompts[i];
    const testCase = BENCHMARK_CASES[caseKey];
    if (!testCase) continue;

    if (typeof onStep === 'function') {
      try {
        onStep({
          stepIndex: i + 1,
          totalSteps: prof.prompts.length,
          caseId: caseKey,
          label: `${rtMeta.icon} ${testCase.label}`,
          model: targetModel,
          runtime: rtId
        });
      } catch {}
    }

    const numPredict = prof.numPredict[caseKey] || 180;
    const ollamaOpts = { temperature: 0.1, num_predict: numPredict };
    if (cleanNumCtx >= 1024) ollamaOpts.num_ctx = cleanNumCtx;
    try {
      const r = rtId === 'ollama'
        ? await streamBenchmarkOllamaChat(base, {
            model: targetModel,
            messages: [
              { role: 'system', content: testCase.system },
              { role: 'user', content: testCase.user }
            ],
            options: ollamaOpts,
            timeoutMs: 150000
          })
        : await streamBenchmarkOpenAiChat(effectiveOpenAiBase, {
            model: targetModel,
            messages: [
              { role: 'system', content: testCase.system },
              { role: 'user', content: testCase.user }
            ],
            maxTokens: numPredict,
            apiKey: effectiveApiKey,
            timeoutMs: 150000
          });
      const evalRes = testCase.evaluate(r.content, r.thinking);
      tests.push({
        id: caseKey,
        label: testCase.label,
        ok: true,
        qualityScore: evalRes.score,
        notes: evalRes.notes,
        tokensPerSec: r.tokensPerSec,
        promptTokensPerSec: r.promptTokensPerSec,
        ttftMs: r.ttftMs,
        warmTtftMs: r.warmTtftMs,
        loadMs: r.loadMs,
        wallMs: r.wallMs,
        evalCount: r.evalCount,
        preview: stripThinkBlocks(r.content).slice(0, 220)
      });

      if (i === 0 || i === prof.prompts.length - 1) {
        const [tel, oll] = await Promise.all([
          getLiveTelemetry().catch(() => null),
          rtId === 'ollama' ? getOllamaDetails(base).catch(() => null) : Promise.resolve(null)
        ]);
        if (tel) liveTelemetry = tel;
        if (oll) ollamaSnapshot = oll;
      }
    } catch (err) {
      tests.push({
        id: caseKey,
        label: testCase.label,
        ok: false,
        qualityScore: 0,
        notes: `Lỗi: ${err.message}`,
        tokensPerSec: 0,
        promptTokensPerSec: 0,
        ttftMs: 0,
        warmTtftMs: 0,
        loadMs: 0,
        wallMs: 0,
        evalCount: 0,
        error: err.message
      });
      // Model hỏng (GGUF split sai, thiếu blob...) → dừng sớm, không chạy tiếp các prompt còn lại
      if (classifyModelLoadFailure(err.message, targetModel).fatal) break;
    }
  }

  const succeeded = tests.filter((t) => t.ok);
  if (succeeded.length === 0) {
    const firstErr = tests[0]?.error || `Không chạy được benchmark trên ${rtMeta.label}.`;
    const diag = classifyModelLoadFailure(firstErr, targetModel);
    const err = new Error(
      diag.fatal
        ? `Benchmark "${targetModel}" (${rtMeta.label}) thất bại: ${diag.message}${diag.hint ? `\n${diag.hint}` : ''}`
        : `Benchmark "${targetModel}" (${rtMeta.label}) thất bại: ${firstErr}`
    );
    err.code = diag.fatal ? diag.code : 'BENCHMARK_FAILED';
    err.model = targetModel;
    err.runtime = rtId;
    err.fatal = diag.fatal;
    err.corruptModel = Boolean(diag.corruptModel);
    err.hint = diag.hint || '';
    err.details = diag.details || {};
    throw err;
  }

  const showInfo = rtId === 'ollama' ? await showOllamaModel(base, targetModel).catch(() => null) : null;
  const capabilities = Array.isArray(showInfo?.capabilities) ? showInfo.capabilities : [];

  const normMatch = (a, b) => {
    const al = String(a || '').toLowerCase();
    const bl = String(b || '').toLowerCase();
    return al === bl || al === `${bl}:latest` || `${al}:latest` === bl;
  };
  const loadedEntry = (ollamaSnapshot?.loadedModels || []).find((m) => normMatch(m.name, targetModel)) || null;
  const tagEntry = (ollamaSnapshot?.models || []).find((m) => normMatch(m.name, targetModel)) || null;

  const vramGb = loadedEntry?.vramGb || tagEntry?.vramGb || liveTelemetry?.gpu?.vramUsedGb || 0;
  const sizeGb = loadedEntry?.sizeGb || tagEntry?.sizeGb || 0;
  const contextLength = loadedEntry?.contextLength || tagEntry?.contextLength || tagEntry?.maxContext || 0;

  const machineVramGb = liveTelemetry?.gpu?.vramTotalGb || Number(gpuVramGb) || 0;
  const machineRamGb = liveTelemetry?.ramTotalGb || Number(ramTotalGb) || 0;

  const tpsList = succeeded.map((t) => t.tokensPerSec).filter((v) => v > 0);
  const tokensPerSec =
    tpsList.length > 0
      ? Math.round((tpsList.reduce((a, b) => a + b, 0) / tpsList.length) * 10) / 10
      : 0;

  const promptTpsList = succeeded.map((t) => t.promptTokensPerSec).filter((v) => v > 0);
  const promptTokensPerSec =
    promptTpsList.length > 0
      ? Math.round((promptTpsList.reduce((a, b) => a + b, 0) / promptTpsList.length) * 10) / 10
      : 0;

  const ttftMs = Math.round(succeeded.reduce((a, b) => a + (b.ttftMs || 0), 0) / succeeded.length);
  const warmSubset = succeeded.length > 1 ? succeeded.slice(1) : succeeded;
  const warmTtftMs = Math.round(
    warmSubset.reduce((a, b) => a + (b.warmTtftMs || 0), 0) / warmSubset.length
  );
  const loadMs = Math.max(0, ...succeeded.map((t) => t.loadMs || 0));

  const qualityScore = Math.round(tests.reduce((a, b) => a + (b.qualityScore || 0), 0) / tests.length);
  const speedScore = computeSpeedScore(tokensPerSec, warmTtftMs);
  const { resourceScore, vramFitLabel } = computeResourceScore({
    vramGb,
    sizeGb,
    machineVramGb,
    machineRamGb,
    maxLoadMs: loadMs
  });

  const efficiencyScore = Math.round(qualityScore * 0.45 + speedScore * 0.35 + resourceScore * 0.20);
  const grade = scoreToGrade(efficiencyScore);

  const testById = new Map(tests.map((t) => [t.id, t]));
  const fastChatQ = testById.get('fast_chat')?.qualityScore ?? qualityScore;
  const codingQ = testById.get('coding')?.qualityScore ?? qualityScore;
  const reasoningQ = testById.get('reasoning')?.qualityScore ?? qualityScore;
  const jsonQ = testById.get('json_extraction')?.qualityScore ?? reasoningQ;
  const stabilityScore = Math.round((succeeded.length / Math.max(1, tests.length)) * 100);
  const isVision = hasVisionSupport(targetModel, capabilities);

  const categoryScores = {
    fast_chat: Math.round(fastChatQ * 0.6 + speedScore * 0.4),
    coding: Math.round(codingQ * 0.75 + speedScore * 0.25),
    reasoning: Math.round(reasoningQ * 0.8 + speedScore * 0.2),
    vision: isVision ? Math.round(qualityScore * 0.7 + speedScore * 0.3) : 0
  };

  const criteria = {
    speed: speedScore,
    quality: qualityScore,
    coding: codingQ,
    reasoning: reasoningQ,
    chat: fastChatQ,
    jsonAccuracy: jsonQ,
    vramEfficiency: resourceScore,
    stability: stabilityScore
  };

  const modelMeta = {
    sizeGb,
    vramGb,
    contextLength,
    family: tagEntry?.family || showInfo?.details?.family || '',
    parameterSize: tagEntry?.parameterSize || showInfo?.details?.parameter_size || '',
    quantization: tagEntry?.quantization || showInfo?.details?.quantization_level || ''
  };
  const telemetry = {
    gpuName: liveTelemetry?.gpu?.name || gpuName || '',
    gpuUtilPercent: liveTelemetry?.gpu?.utilPercent || 0,
    gpuTempC: liveTelemetry?.gpu?.tempC || 0,
    gpuVramTotalGb: machineVramGb,
    ramTotalGb: machineRamGb,
    ramPercent: liveTelemetry?.ramPercent || 0,
    cpuPercent: liveTelemetry?.cpuPercent || 0
  };
  const recommendedConfig = recommendOptimalModelConfig({
    model: targetModel,
    modelMeta,
    benchmark: { efficiencyScore, tokensPerSec, modelMeta, telemetry },
    node: {
      platform: process.platform,
      gpu: { name: telemetry.gpuName, vramGb: machineVramGb, count: gpuCount, gpus },
      ram: { totalGb: machineRamGb }
    },
    runtime: rtId
  });

  const verdict = buildVietnameseVerdict({
    grade,
    efficiencyScore,
    tokensPerSec,
    vramFitLabel,
    qualityScore
  });

  return {
    ok: true,
    id: `benchrec-${crypto.randomBytes(4).toString('hex')}`,
    nodeId,
    nodeName,
    model: targetModel,
    runtime: rtId,
    runtimeLabel: rtMeta.label,
    profile: profKey,
    numCtx: cleanNumCtx,
    tokensPerSec,
    promptTokensPerSec,
    ttftMs,
    warmTtftMs,
    loadMs,
    durationMs: Math.max(1, Date.now() - benchStartMs),
    speedScore,
    qualityScore,
    resourceScore,
    efficiencyScore,
    grade,
    vramFitLabel,
    categoryScores,
    criteria,
    recommendedConfig,
    verdict,
    capabilities,
    modelMeta,
    telemetry,
    tests,
    startedAt,
    benchmarkedAt: new Date().toISOString()
  };
}

// =========================================================
// Native Streaming Helpers for Peer-to-Peer Blob Transfer
// =========================================================
function openRemoteBlobReadStream(baseUrl, authHeaders, digest) {
  const url = new URL(`${String(baseUrl).replace(/\/+$/, '')}/api/peer-ai/model-lab/export-blob`);
  url.searchParams.set('digest', digest);
  const client = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { ...(authHeaders || {}) }
      },
      (res) => {
        if (res.statusCode === 200) {
          settled = true;
          resolve({
            stream: res,
            contentLength: Number(res.headers['content-length']) || 0
          });
          return;
        }
        const chunks = [];
        let len = 0;
        res.on('data', (c) => {
          if (len < 4096) {
            chunks.push(c);
            len += c.length;
          }
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          const errTxt = Buffer.concat(chunks).toString('utf8').slice(0, 260);
          reject(new Error(`Máy nguồn từ chối xuất blob ${digest.slice(0, 19)} (HTTP ${res.statusCode}): ${errTxt}`));
        });
        res.on('error', (err) => {
          if (settled) return;
          settled = true;
          reject(new Error(`Lỗi đọc phản hồi blob từ máy nguồn: ${err.message}`));
        });
      }
    );
    req.setTimeout(0);
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new Error(`Lỗi kết nối đọc blob từ máy nguồn: ${err.message}`));
    });
    req.end();
  });
}

function postJsonLongTimeout(baseUrl, authHeaders, apiPath, payload, timeoutMs = 720000) {
  const url = new URL(`${String(baseUrl).replace(/\/+$/, '')}${apiPath}`);
  const client = url.protocol === 'https:' ? https : http;
  const bodyBuf = Buffer.from(JSON.stringify(payload || {}), 'utf8');

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          ...(authHeaders || {}),
          'Content-Type': 'application/json',
          'Content-Length': String(bodyBuf.length)
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch {
            data = { raw: text };
          }
          finish(null, { ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300, status: res.statusCode || 0, data });
        });
        res.on('error', (err) => finish(err));
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout sau ${Math.round(timeoutMs / 1000)}s khi chờ máy đích benchmark`));
    });
    req.on('error', (err) => finish(err));
    req.write(bodyBuf);
    req.end();
  });
}

function pushStreamToRemotePeerBlob(baseUrl, authHeaders, digest, readableStream, contentLength = 0) {
  const url = new URL(`${String(baseUrl).replace(/\/+$/, '')}/api/peer-ai/model-lab/receive-blob`);
  url.searchParams.set('digest', digest);
  const client = url.protocol === 'https:' ? https : http;

  const headers = {
    ...(authHeaders || {}),
    'Content-Type': 'application/octet-stream'
  };
  const lenNum = Number(contentLength);
  if (Number.isFinite(lenNum) && lenNum > 0) {
    headers['Content-Length'] = String(Math.floor(lenNum));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers
      },
      (res) => {
        const chunks = [];
        let collected = 0;
        res.on('data', (c) => {
          if (collected < 4096) {
            chunks.push(c);
            collected += c.length;
          }
        });
        res.on('end', () => {
          const status = res.statusCode || 0;
          const bodyStr = Buffer.concat(chunks).toString('utf8').slice(0, 300);
          if (status === 200 || status === 201) {
            finish(null, { ok: true, status });
          } else {
            try { readableStream.destroy(); } catch {}
            try { req.destroy(); } catch {}
            finish(new Error(`Máy đích từ chối nhận blob ${digest.slice(0, 19)} (HTTP ${status}): ${bodyStr}`));
          }
        });
        res.on('error', (err) => {
          try { readableStream.destroy(); } catch {}
          try { req.destroy(); } catch {}
          finish(new Error(`Lỗi nhận phản hồi blob từ máy đích: ${err.message}`));
        });
      }
    );

    req.setTimeout(0);

    req.on('error', (err) => {
      try { readableStream.destroy(); } catch {}
      finish(new Error(`Lỗi truyền blob tới máy đích: ${err.message}`));
    });

    readableStream.on('error', (err) => {
      try { req.destroy(err); } catch {}
      finish(new Error(`Lỗi luồng đọc khi truyền blob: ${err.message}`));
    });

    readableStream.pipe(req);
  });
}

// =========================================================
// Online Model Search Helpers (Graceful Offline Fallback)
// =========================================================
async function searchOllamaRegistryOnline(query) {
  try {
    const res = await fetch(`https://ollama.com/search?q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 TunLink-ModelLab/5.1' },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return { ok: false, items: [] };
    const html = await res.text();
    const items = [];
    const seen = new Set();

    // Extract library model links + nearby description text
    const cardRe = /href="\/library\/([a-z0-9][a-z0-9._-]{0,60})"[\s\S]{0,900}?(?:<p[^>]*>([\s\S]*?)<\/p>)?/gi;
    let m;
    while ((m = cardRe.exec(html)) !== null && items.length < 10) {
      const slug = String(m[1] || '').trim().toLowerCase();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const rawDesc = String(m[2] || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);
      items.push({
        name: slug,
        source: 'ollama.com',
        category: inferCatalogCategory(slug, rawDesc),
        categories: [inferCatalogCategory(slug, rawDesc)],
        parameterSize: '',
        sizeGb: 0,
        minVramGb: 0,
        description: rawDesc || `Model cộng đồng trên Ollama Library (${slug})`,
        tags: ['ollama.com']
      });
    }
    return { ok: true, items };
  } catch {
    return { ok: false, items: [] };
  }
}

async function searchHuggingFaceGgufOnline(query) {
  try {
    const url = `https://huggingface.co/api/models?search=${encodeURIComponent(query)}&filter=gguf&sort=downloads&direction=-1&limit=8`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'TunLink-ModelLab/5.1' },
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) return { ok: false, items: [] };
    const list = await res.json();
    if (!Array.isArray(list)) return { ok: false, items: [] };

    const items = list
      .filter((m) => m && m.id && typeof m.id === 'string')
      .map((m) => {
        const pullName = `hf.co/${m.id}`;
        const downloads = Number(m.downloads) || 0;
        const likes = Number(m.likes) || 0;
        const cat = inferCatalogCategory(m.id, (m.tags || []).join(' '));
        const releasedAt = String(m.lastModified || m.createdAt || '').slice(0, 10);
        return {
          name: pullName,
          source: 'huggingface',
          category: cat,
          categories: [cat],
          parameterSize: extractParamHint(m.id),
          sizeGb: estimateModelParamsGb(m.id, 0),
          minVramGb: 0,
          downloads,
          likes,
          releasedAt,
          isNew: Boolean(releasedAt && (Date.now() - Date.parse(releasedAt)) < 60 * 86400 * 1000),
          supportedRuntimes: /nvfp4|basalt/i.test(m.id) ? ['basalt', 'strata'] : ['ollama', 'strata'],
          description: `GGUF Hugging Face (${downloads.toLocaleString('en-US')} lượt tải${likes ? `, ${likes} ♥` : ''}) — Pull trực tiếp bằng Ollama`,
          tags: ['hf.co', 'gguf']
        };
      });
    return { ok: true, items };
  } catch {
    return { ok: false, items: [] };
  }
}

const DISCOVER_CACHE_TTL_MS = 10 * 60 * 1000;
const discoverOnlineCache = new Map(); // cacheKey -> { at, items, ok }

async function fetchRecentHuggingFaceModels(query = '', { sort = 'recent', force = false } = {}) {
  const cleanQ = String(query || '').trim();
  const hfSort = sort === 'trending' ? 'downloads' : 'lastModified';
  const cacheKey = `hf:${hfSort}:${cleanQ.toLowerCase()}`;
  const cached = discoverOnlineCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < DISCOVER_CACHE_TTL_MS) {
    return { ok: cached.ok, items: cached.items };
  }
  try {
    const qParam = cleanQ ? `&search=${encodeURIComponent(cleanQ)}` : '';
    const url = `https://huggingface.co/api/models?filter=gguf${qParam}&sort=${hfSort}&direction=-1&limit=16`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'TunLink-ModelLab/5.18' },
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return { ok: false, items: cached?.items || [] };
    const list = await res.json();
    if (!Array.isArray(list)) return { ok: false, items: [] };

    const items = list
      .filter((m) => m && m.id && typeof m.id === 'string')
      .map((m) => {
        const pullName = `hf.co/${m.id}`;
        const downloads = Number(m.downloads) || 0;
        const likes = Number(m.likes) || 0;
        const cat = inferCatalogCategory(m.id, (m.tags || []).join(' '));
        const releasedAt = String(m.lastModified || m.createdAt || '').slice(0, 10);
        const estGb = estimateModelParamsGb(m.id, 0);
        return {
          name: pullName,
          source: 'huggingface',
          category: cat,
          categories: [cat],
          parameterSize: extractParamHint(m.id),
          sizeGb: estGb,
          minVramGb: estGb > 0 ? Math.ceil(estGb * 1.15) : 0,
          downloads,
          likes,
          releasedAt,
          isNew: Boolean(releasedAt && (Date.now() - Date.parse(releasedAt)) < 60 * 86400 * 1000),
          supportedRuntimes: /nvfp4|basalt/i.test(m.id) ? ['basalt', 'strata'] : ['ollama', 'strata'],
          description: `Hugging Face GGUF${releasedAt ? ` • cập nhật ${releasedAt}` : ''} (${downloads.toLocaleString('en-US')} tải${likes ? `, ${likes} ♥` : ''})`,
          tags: ['hf.co', 'gguf']
        };
      });
    discoverOnlineCache.set(cacheKey, { at: Date.now(), ok: true, items });
    return { ok: true, items };
  } catch {
    return { ok: false, items: cached?.items || [] };
  }
}

async function fetchRecentOllamaModels(query = '', { sort = 'recent', force = false } = {}) {
  const cleanQ = String(query || '').trim();
  const cacheKey = `oll:${sort}:${cleanQ.toLowerCase()}`;
  const cached = discoverOnlineCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < DISCOVER_CACHE_TTL_MS) {
    return { ok: cached.ok, items: cached.items };
  }
  const url = cleanQ
    ? `https://ollama.com/search?q=${encodeURIComponent(cleanQ)}`
    : `https://ollama.com/search?o=${sort === 'recent' ? 'newest' : 'popular'}`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 TunLink-ModelLab/5.18' },
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) return { ok: false, items: cached?.items || [] };
    const html = await res.text();
    const items = [];
    const seen = new Set();
    const cardRe = /href="\/library\/([a-z0-9][a-z0-9._-]{0,60})"[\s\S]{0,900}?(?:<p[^>]*>([\s\S]*?)<\/p>)?/gi;
    let m;
    while ((m = cardRe.exec(html)) !== null && items.length < 14) {
      const slug = String(m[1] || '').trim().toLowerCase();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      const rawDesc = String(m[2] || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);
      const cat = inferCatalogCategory(slug, rawDesc);
      items.push({
        name: slug,
        source: 'ollama.com',
        category: cat,
        categories: [cat],
        parameterSize: extractParamHint(slug) || extractParamHint(rawDesc),
        sizeGb: estimateModelParamsGb(slug, 0),
        minVramGb: 0,
        releasedAt: sort === 'recent' ? new Date().toISOString().slice(0, 10) : '',
        isNew: sort === 'recent',
        supportedRuntimes: ['ollama', 'strata'],
        description: rawDesc || `Ollama Official Library (${slug})`,
        tags: ['ollama.com']
      });
    }
    discoverOnlineCache.set(cacheKey, { at: Date.now(), ok: true, items });
    return { ok: true, items };
  } catch {
    return { ok: false, items: cached?.items || [] };
  }
}

function inferCatalogCategory(name, desc = '') {
  const s = `${name} ${desc}`.toLowerCase();
  if (/(vl|vision|llava|minicpm-v|moondream|pixtral|multimodal|ocr)/i.test(s)) return 'vision';
  if (/(coder|codestral|devstral|starcoder|codellama|code)/i.test(s)) return 'coding';
  if (/(r1|qwq|reason|think|phi4|math)/i.test(s)) return 'reasoning';
  if (/(1b|1\.5b|2b|3b|4b|mini|tiny|small|nano)/i.test(s)) return 'small';
  return 'fast_chat';
}

function extractParamHint(str) {
  const m = String(str || '').match(/\b(\d+(?:\.\d+)?[bB])\b/);
  return m ? m[1].toUpperCase() : '';
}

function estimateHardwareCompatibility(sizeGb, minVramGb, targetNode) {
  if (!targetNode) return { status: 'unknown', label: 'Chưa chọn máy' };
  const sz = Number(sizeGb) || 0;
  const needVram = Number(minVramGb) || (sz > 0 ? Math.ceil(sz * 1.25) : 0);
  if (sz <= 0 && needVram <= 0) {
    return { status: 'unknown', label: 'Chưa rõ kích thước' };
  }

  const nodeVram = Number(targetNode.gpu?.vramGb ?? targetNode.vramGb) || 0;
  const nodeRam = Number(targetNode.ram?.totalGb ?? targetNode.ramGb) || 0;

  if (nodeVram > 0 && needVram <= nodeVram) {
    return { status: 'optimal', label: `Tối ưu 100% GPU (${nodeVram}GB VRAM)` };
  }
  if (nodeVram > 0 && sz > 0 && sz <= nodeVram + nodeRam * 0.45) {
    return { status: 'partial', label: `GPU + RAM (${nodeVram}GB VRAM + RAM)` };
  }
  if (nodeVram === 0 && sz > 0 && sz <= Math.min(4.5, nodeRam * 0.45)) {
    return { status: 'optimal', label: `Chạy tốt trên RAM (${nodeRam}GB)` };
  }
  if (sz > 0 && nodeRam > 0 && sz <= nodeRam * 0.65) {
    return { status: 'partial', label: `Chạy RAM/CPU (${nodeRam}GB RAM)` };
  }
  return { status: 'heavy', label: `Rất nặng cho máy này (cần ~${needVram || Math.ceil(sz * 1.3)}GB)` };
}

// =========================================================
// State Persistence (Atomic-Safe JSON)
// =========================================================
function createDefaultState() {
  return {
    settings: {
      maxModelsPerNode: 3,
      autoPrune: true,
      defaultBenchmarkProfile: 'quick'
    },
    rotation: {
      enabled: true,
      mode: 'auto_smart',
      allowCrossNode: true,
      taskOverrides: {
        fast_chat: '',
        coding: '',
        reasoning: '',
        vision: ''
      },
      history: []
    },
    modelMeta: {},
    benchmarks: {},
    benchmarksHistory: []
  };
}

function loadState() {
  ensureDataDir();
  const def = createDefaultState();
  if (!fs.existsSync(MODEL_LAB_STATE_PATH)) return def;
  try {
    const raw = fs.readFileSync(MODEL_LAB_STATE_PATH, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return {
      settings: {
        maxModelsPerNode: Math.max(1, Math.min(12, Number(parsed?.settings?.maxModelsPerNode) || 3)),
        autoPrune: typeof parsed?.settings?.autoPrune === 'boolean' ? parsed.settings.autoPrune : true,
        defaultBenchmarkProfile: VALID_PROFILES.includes(parsed?.settings?.defaultBenchmarkProfile)
          ? parsed.settings.defaultBenchmarkProfile
          : 'quick'
      },
      rotation: {
        enabled: typeof parsed?.rotation?.enabled === 'boolean' ? parsed.rotation.enabled : true,
        mode: VALID_ROTATION_MODES.includes(parsed?.rotation?.mode) ? parsed.rotation.mode : 'auto_smart',
        allowCrossNode:
          typeof parsed?.rotation?.allowCrossNode === 'boolean' ? parsed.rotation.allowCrossNode : true,
        taskOverrides: {
          fast_chat: String(parsed?.rotation?.taskOverrides?.fast_chat || ''),
          coding: String(parsed?.rotation?.taskOverrides?.coding || ''),
          reasoning: String(parsed?.rotation?.taskOverrides?.reasoning || ''),
          vision: String(parsed?.rotation?.taskOverrides?.vision || '')
        },
        history: Array.isArray(parsed?.rotation?.history)
          ? parsed.rotation.history.slice(0, MAX_ROTATION_HISTORY)
          : []
      },
      modelMeta:
        parsed?.modelMeta && typeof parsed.modelMeta === 'object' && !Array.isArray(parsed.modelMeta)
          ? parsed.modelMeta
          : {},
      benchmarks:
        parsed?.benchmarks && typeof parsed.benchmarks === 'object' && !Array.isArray(parsed.benchmarks)
          ? parsed.benchmarks
          : {},
      benchmarksHistory: Array.isArray(parsed?.benchmarksHistory)
        ? parsed.benchmarksHistory.slice(0, MAX_BENCHMARK_HISTORY)
        : []
    };
  } catch {
    return def;
  }
}

function saveStateAtomic(state) {
  ensureDataDir();
  const json = JSON.stringify(state, null, 2);
  const expectedBytes = Buffer.byteLength(json, 'utf8');
  const tmpPath = `${MODEL_LAB_STATE_PATH}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, json, 'utf8');
    if (fs.statSync(tmpPath).size !== expectedBytes) {
      throw new Error(`SHORT_WRITE: expected ${expectedBytes} bytes`);
    }
    fs.renameSync(tmpPath, MODEL_LAB_STATE_PATH);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    // Never fall back to in-place writeFileSync on ENOSPC or short write.
    console.error(`[ModelLab] saveStateAtomic skipped (existing state preserved): ${err?.message || err}`);
  }
}

// =========================================================
// ModelLabManager Class
// =========================================================
export class ModelLabManager {
  constructor({
    getConfig,
    saveConfig = null,
    getLinkedNodes,
    resolveTarget,
    peerFetch,
    peerAuthHeaders,
    switchNodeModel = null,
    refreshPeers = null,
    matrix = null,
    worklog = null,
    banditRouter = null
  }) {
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.getLinkedNodes = getLinkedNodes;
    this.resolveTarget = resolveTarget;
    this.peerFetch = peerFetch;
    this.peerAuthHeaders = peerAuthHeaders;
    this.switchNodeModel = switchNodeModel;
    this.refreshPeers = refreshPeers;
    this.matrix = matrix;
    this.worklog = worklog;
    this.banditRouter = banditRouter;

    this.state = loadState();
    this.benchmarkJobs = new Map(); // jobId -> job
    this.transferJobs = new Map(); // jobId -> job
    this.remotePullWatchers = new Map(); // key -> status
  }

  _save() {
    saveStateAtomic(this.state);
  }

  _normalizeModelTag(model) {
    const clean = String(model || '').trim().toLowerCase();
    if (!clean) return '';
    return clean.includes(':') ? clean : `${clean}:latest`;
  }

  _modelKey(nodeId, model, runtime = 'ollama') {
    const rt = normalizeBenchRuntime(runtime);
    const base = `${String(nodeId || '').trim()}::${this._normalizeModelTag(model)}`;
    return rt === 'ollama' ? base : `${base}::${rt}`;
  }

  _rawModelKey(nodeId, model, runtime = 'ollama') {
    const rt = normalizeBenchRuntime(runtime);
    const base = `${String(nodeId || '').trim()}::${String(model || '').trim()}`;
    return rt === 'ollama' ? base : `${base}::${rt}`;
  }

  _getExtraModelDirs() {
    const dirs = [path.resolve(ROOT_DIR, '..', 'OllamaModels')];
    if (process.env.OLLAMA_MODELS) dirs.unshift(process.env.OLLAMA_MODELS);
    return dirs;
  }

  _trimJobMap(map) {
    if (map.size <= MAX_MEMORY_JOBS) return;
    const entries = Array.from(map.entries());
    const finished = entries.filter(([, j]) => j.status === 'done' || j.status === 'error');
    for (const [id] of finished.slice(0, Math.max(0, map.size - MAX_MEMORY_JOBS))) {
      map.delete(id);
    }
  }

  _buildRosterFromNodes(nodes) {
    return (nodes || [])
      .filter((n) => n && n.online)
      .map((n) => ({
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        isSelf: Boolean(n.isSelf),
        platform: n.platform,
        deviceType: n.deviceType || (n.platform === 'android' ? 'mobile' : 'desktop'),
        busy: Boolean(n.busy),
        gpu: n.gpu?.name || 'CPU',
        vramGb: Number(n.gpu?.vramGb) || 0,
        ramGb: Number(n.ram?.totalGb) || 0,
        ollamaAvailable: Boolean(n.ollama?.available || (Array.isArray(n.ollama?.models) && n.ollama.models.length > 0)),
        activeModel:
          n.activeModel ||
          n.ollama?.loadedModels?.[0]?.name ||
          n.ollama?.models?.[0]?.name ||
          '',
        models: (n.ollama?.models || []).map((m) => m.name)
      }));
  }

  // ---------------------------------------------------------
  // Settings & Rotation Config
  // ---------------------------------------------------------
  getSettings() {
    return { ...this.state.settings };
  }

  updateSettings(patch = {}) {
    if (patch.maxModelsPerNode !== undefined) {
      const n = Number(patch.maxModelsPerNode);
      if (Number.isFinite(n)) {
        this.state.settings.maxModelsPerNode = Math.max(1, Math.min(12, Math.round(n)));
      }
    }
    if (typeof patch.autoPrune === 'boolean') {
      this.state.settings.autoPrune = patch.autoPrune;
    }
    if (typeof patch.defaultBenchmarkProfile === 'string' && VALID_PROFILES.includes(patch.defaultBenchmarkProfile)) {
      this.state.settings.defaultBenchmarkProfile = patch.defaultBenchmarkProfile;
    }
    this._save();
    return this.getSettings();
  }

  getRotationConfig() {
    return {
      ...this.state.rotation,
      taskOverrides: { ...this.state.rotation.taskOverrides },
      history: this.state.rotation.history.slice(0, MAX_ROTATION_HISTORY)
    };
  }

  updateRotationConfig(patch = {}) {
    if (typeof patch.enabled === 'boolean') {
      this.state.rotation.enabled = patch.enabled;
    }
    if (typeof patch.mode === 'string' && VALID_ROTATION_MODES.includes(patch.mode)) {
      this.state.rotation.mode = patch.mode;
    }
    if (typeof patch.allowCrossNode === 'boolean') {
      this.state.rotation.allowCrossNode = patch.allowCrossNode;
    }
    const rawOverrides = patch.taskOverrides || patch.pins || patch.overrides;
    if (rawOverrides && typeof rawOverrides === 'object') {
      for (const [k, v] of Object.entries(rawOverrides)) {
        const cat = normalizeTaskCat(k);
        if (cat) {
          this.state.rotation.taskOverrides[cat] = parsePinString(v);
        }
      }
    }
    this._save();
    return this.getRotationConfig();
  }

  recordRotation(entry = {}) {
    const cat = normalizeTaskCat(entry.category || entry.taskType) || 'fast_chat';
    const rec = {
      id: `rot-${crypto.randomBytes(4).toString('hex')}`,
      category: cat,
      taskType: toUiTaskType(cat),
      nodeId: String(entry.nodeId || entry.toNodeId || ''),
      nodeName: String(entry.nodeName || entry.toNodeName || ''),
      toNodeId: String(entry.toNodeId || entry.nodeId || ''),
      toNodeName: String(entry.toNodeName || entry.nodeName || ''),
      fromNodeId: String(entry.fromNodeId || ''),
      fromNodeName: String(entry.fromNodeName || ''),
      fromModel: String(entry.fromModel || ''),
      toModel: String(entry.toModel || entry.model || ''),
      mode: String(entry.mode || this.state.rotation.mode || 'auto_smart'),
      reason: String(entry.reason || '').slice(0, 220),
      trigger: String(entry.trigger || 'auto'),
      at: new Date().toISOString()
    };
    this.state.rotation.history.unshift(rec);
    if (this.state.rotation.history.length > MAX_ROTATION_HISTORY) {
      this.state.rotation.history = this.state.rotation.history.slice(0, MAX_ROTATION_HISTORY);
    }
    this._save();
    return rec;
  }

  // ---------------------------------------------------------
  // Model Metadata & Lock / Unlock
  // ---------------------------------------------------------
  getModelMeta(nodeId, model) {
    const key = this._modelKey(nodeId, model);
    const rawKey = this._rawModelKey(nodeId, model);
    const entry = this.state.modelMeta[key] || this.state.modelMeta[rawKey] || null;
    return entry ? { ...entry } : null;
  }

  setModelLock(nodeId, model, locked, { source } = {}) {
    const nId = String(nodeId || '').trim();
    const mod = String(model || '').trim();
    if (!nId || !mod) throw new Error('Thiếu nodeId hoặc tên model để khóa/mở khóa.');

    const key = this._modelKey(nId, mod);
    const rawKey = this._rawModelKey(nId, mod);
    const existing = this.state.modelMeta[key] || this.state.modelMeta[rawKey];
    const now = new Date().toISOString();
    const isLocked = Boolean(locked);

    const updated = {
      nodeId: nId,
      model: mod,
      locked: isLocked,
      source: source || existing?.source || (isLocked ? 'user_request' : 'preinstalled'),
      lockedAt: isLocked ? (existing?.locked ? existing.lockedAt : now) : null,
      installedAt: existing?.installedAt || now,
      updatedAt: now
    };
    this.state.modelMeta[key] = updated;
    if (rawKey !== key && this.state.modelMeta[rawKey]) {
      delete this.state.modelMeta[rawKey];
    }
    this._save();
    return { ...updated };
  }

  getBenchmarkRecord(nodeId, model, runtime = 'ollama') {
    const key = this._modelKey(nodeId, model, runtime);
    const rawKey = this._rawModelKey(nodeId, model, runtime);
    return this.state.benchmarks[key] || this.state.benchmarks[rawKey] || null;
  }

  listBenchmarksForNode(nodeId) {
    const prefix = `${String(nodeId || '').trim()}::`;
    return Object.values(this.state.benchmarks || {}).filter(
      (b) => b && (b.nodeId === nodeId || String(b.key || '').startsWith(prefix))
    );
  }

  // ---------------------------------------------------------
  // Top-N Quota Policy Evaluation & Enforcement
  // ---------------------------------------------------------
  _computeHardwareFitPrior(modelObj, nodeProfile) {
    const name = String(modelObj?.name || '').toLowerCase();
    const sizeGb = Number(modelObj?.sizeGb) || 0;
    const nodeVram = Number(nodeProfile?.gpu?.vramGb) || 0;
    const nodeRam = Number(nodeProfile?.ram?.totalGb) || 0;

    let score = 38;
    if (nodeVram > 0 && sizeGb > 0) {
      if (sizeGb <= nodeVram * 0.88) score += 16;
      else if (sizeGb <= nodeVram * 1.15) score += 8;
      else if (sizeGb > nodeVram * 2) score -= 12;
    } else if (nodeRam > 0 && sizeGb > 0) {
      if (sizeGb <= nodeRam * 0.35) score += 12;
      else if (sizeGb > nodeRam * 0.7) score -= 12;
    }
    if (/(qwen3|qwen2\.5-coder|gemma3|deepseek-r1|llama3\.2|phi4|inkling)/i.test(name)) {
      score += 6;
    }
    // Cap unbenchmarked prior at 60 so verified benchmarked models rank above untested guesses
    return Math.max(15, Math.min(60, Math.round(score)));
  }

  _inferModelSpecialty(name) {
    const n = String(name || '').toLowerCase();
    if (/(vl|vision|llava|minicpm-v|pixtral|moondream)/i.test(n)) return 'vision';
    if (/(coder|codestral|devstral|starcoder|codellama)/i.test(n)) return 'coding';
    if (/(r1|qwq|reason|think)/i.test(n)) return 'reasoning';
    return 'general';
  }

  evaluateNodeQuota(nodeProfile) {
    const maxModels = this.state.settings.maxModelsPerNode || 3;
    const nodeId = nodeProfile?.nodeId || '';
    const rawModels = Array.isArray(nodeProfile?.ollama?.models) ? nodeProfile.ollama.models : [];

    // Count specialty diversity so the sole coding or vision specialist gets a tiny +5 tie-breaker when >maxModels
    const specialtyCounts = {};
    for (const m of rawModels) {
      const sp = this._inferModelSpecialty(m.name);
      specialtyCounts[sp] = (specialtyCounts[sp] || 0) + 1;
    }

    const enriched = rawModels.map((m) => {
      const meta = this.getModelMeta(nodeId, m.name);
      const bench = this.getBenchmarkRecord(nodeId, m.name, 'ollama');
      const locked = Boolean(meta?.locked);
      const source = meta?.source || 'preinstalled';
      const benchScore = Number(bench?.efficiencyScore) || 0;
      const priorScore = this._computeHardwareFitPrior(m, nodeProfile);
      const sp = this._inferModelSpecialty(m.name);
      const diversityBonus =
        rawModels.length > maxModels && sp !== 'general' && specialtyCounts[sp] === 1 ? 5 : 0;

      const rankingScore =
        benchScore > 0 ? Math.min(105, benchScore + diversityBonus) : Math.min(65, priorScore + diversityBonus);

      const recommendedConfig = recommendOptimalModelConfig({
        model: m.name,
        modelMeta: m,
        benchmark: bench,
        node: nodeProfile
      });

      return {
        name: m.name,
        sizeGb: Number(m.sizeGb) || 0,
        family: m.family || bench?.modelMeta?.family || '',
        parameterSize: m.parameterSize || bench?.modelMeta?.parameterSize || '',
        quantization: m.quantization || bench?.modelMeta?.quantization || '',
        maxContext: Number(m.maxContext) || 0,
        loaded: Boolean(m.loaded),
        vramGb: Number(m.vramGb) || bench?.modelMeta?.vramGb || 0,
        contextLength: Number(m.contextLength) || bench?.modelMeta?.contextLength || 0,
        locked,
        source,
        lockedAt: meta?.lockedAt || null,
        benchmarked: benchScore > 0,
        benchmark: bench,
        recommendedConfig,
        specialty: sp,
        rankingScore,
        rank: 0,
        quotaStatus: 'top_keep',
        aiDecision: 'keep',
        aiReason: ''
      };
    });

    // Assign unified global efficiency rank (1..N) across ALL installed models (including locked)
    const byGlobalScore = [...enriched].sort((a, b) => {
      if (b.rankingScore !== a.rankingScore) return b.rankingScore - a.rankingScore;
      if (b.benchmarked !== a.benchmarked) return Number(b.benchmarked) - Number(a.benchmarked);
      return Number(b.loaded) - Number(a.loaded);
    });
    byGlobalScore.forEach((m, idx) => {
      m.rank = idx + 1;
    });

    const lockedModels = enriched.filter((m) => m.locked);
    const unlockedModels = enriched
      .filter((m) => !m.locked)
      .sort((a, b) => {
        if (b.rankingScore !== a.rankingScore) return b.rankingScore - a.rankingScore;
        if (b.benchmarked !== a.benchmarked) return Number(b.benchmarked) - Number(a.benchmarked);
        return Number(b.loaded) - Number(a.loaded);
      });

    for (const m of lockedModels) {
      m.quotaStatus = 'locked_keep';
      m.inTopQuota = true;
      m.aiDecision = 'protected';
      m.aiReason = `Đã khóa bởi người dùng (Hạng #${m.rank}) — AI không được xóa`;
      m.aiDecisionReason = m.aiReason;
    }

    const remainingSlots = Math.max(0, maxModels - lockedModels.length);
    unlockedModels.forEach((m, idx) => {
      const scoreText = m.benchmarked
        ? `${m.benchmark.efficiencyScore}đ • ${m.benchmark.tokensPerSec} tok/s`
        : `ước lượng ${m.rankingScore}đ — chưa benchmark`;
      if (idx < remainingSlots) {
        m.quotaStatus = 'top_keep';
        m.inTopQuota = true;
        m.aiDecision = 'keep';
        m.aiReason = `Top #${m.rank} hiệu quả trên máy này (${scoreText})`;
        m.aiDecisionReason = m.aiReason;
      } else {
        m.quotaStatus = 'evict_candidate';
        m.inTopQuota = false;
        m.aiDecision = 'evict';
        m.aiReason = `Ngoài hạn mức Top ${maxModels} (Hạng #${m.rank}, ${scoreText}) — AI đề xuất xóa để tối ưu dung lượng`;
        m.aiDecisionReason = m.aiReason;
      }
    });

    // Display order: locked first, then top_keep by rank, then evict_candidate
    const orderWeight = { locked_keep: 0, top_keep: 1, evict_candidate: 2 };
    enriched.sort((a, b) => {
      if (orderWeight[a.quotaStatus] !== orderWeight[b.quotaStatus]) {
        return orderWeight[a.quotaStatus] - orderWeight[b.quotaStatus];
      }
      return b.rankingScore - a.rankingScore;
    });

    const evictCount = unlockedModels.filter((m) => m.quotaStatus === 'evict_candidate').length;
    const keepCount = lockedModels.length + Math.min(remainingSlots, unlockedModels.length);
    let warning = '';
    if (lockedModels.length > maxModels) {
      warning = `Có ${lockedModels.length} model đang bị khóa, vượt hạn mức ${maxModels} model/máy. AI vẫn giữ nguyên tất cả model đã khóa.`;
    } else if (lockedModels.length >= maxModels && evictCount > 0) {
      warning = `Đã khóa đủ ${lockedModels.length}/${maxModels} slot; ${evictCount} model chưa khóa nằm trong danh sách đề xuất dọn dẹp.`;
    }

    const netInfo = getNodeNetworkInfo(nodeProfile);
    const strataModels = Array.isArray(nodeProfile?.strata?.models) ? nodeProfile.strata.models : [];
    const basaltModels = Array.isArray(nodeProfile?.basalt?.models) ? nodeProfile.basalt.models : [];
    const magnitudeModels = Array.isArray(nodeProfile?.magnitude?.models) ? nodeProfile.magnitude.models : [];

    return {
      nodeId,
      nodeName: nodeProfile?.nodeName || nodeId,
      isSelf: Boolean(nodeProfile?.isSelf),
      online: Boolean(nodeProfile?.online),
      routeType: netInfo.routeType,
      isLan: netInfo.isLan,
      connectionLabel: netInfo.connectionLabel,
      platform: nodeProfile?.platform || 'unknown',
      gpu: nodeProfile?.gpu || { name: 'CPU', vramGb: 0 },
      vramGb: Number(nodeProfile?.gpu?.vramGb) || 0,
      ramGb: Number(nodeProfile?.ram?.totalGb) || 0,
      preferredLocalEngine: nodeProfile?.preferredLocalEngine || 'auto',
      localAiRecommendation: nodeProfile?.localAiRecommendation || recommendLocalAiEngine(nodeProfile),
      localAiConfig: nodeProfile?.localAiConfig || null,
      ollamaAvailable: Boolean(nodeProfile?.ollama?.available || (Array.isArray(nodeProfile?.ollama?.models) && nodeProfile.ollama.models.length > 0)),
      strataAvailable: Boolean(nodeProfile?.strata?.available),
      basaltAvailable: Boolean(nodeProfile?.basalt?.available),
      magnitudeAvailable: Boolean(nodeProfile?.magnitude?.available),
      runtimes: {
        ollama: {
          available: Boolean(nodeProfile?.ollama?.available),
          installed: Boolean(nodeProfile?.ollama?.installed || nodeProfile?.ollama?.available || rawModels.length > 0),
          models: rawModels.map((m) => m.name)
        },
        strata: {
          available: Boolean(nodeProfile?.strata?.available),
          installed: Boolean(nodeProfile?.strata?.installed || nodeProfile?.strata?.available),
          starting: Boolean(nodeProfile?.strata?.starting),
          models: strataModels.map((m) => m.name || m.id || m).filter(Boolean)
        },
        basalt: {
          available: Boolean(nodeProfile?.basalt?.available),
          installed: Boolean(nodeProfile?.basalt?.installed || nodeProfile?.basalt?.available),
          starting: Boolean(nodeProfile?.basalt?.starting),
          version: nodeProfile?.basalt?.version || '',
          models: basaltModels.map((m) => m.name || m.id || m).filter(Boolean)
        },
        magnitude: {
          available: Boolean(nodeProfile?.magnitude?.available),
          installed: Boolean(nodeProfile?.magnitude?.installed || nodeProfile?.magnitude?.available),
          starting: Boolean(nodeProfile?.magnitude?.starting),
          version: nodeProfile?.magnitude?.version || '',
          models: magnitudeModels.map((m) => m.name || m.id || m).filter(Boolean)
        }
      },
      activeModel:
        nodeProfile?.activeModel ||
        nodeProfile?.ollama?.loadedModels?.[0]?.name ||
        rawModels[0]?.name ||
        '',
      busy: Boolean(nodeProfile?.busy),
      maxModels,
      installedCount: enriched.length,
      lockedCount: lockedModels.length,
      keepCount,
      evictCount,
      overQuota: evictCount > 0,
      warning,
      pulls: Array.isArray(nodeProfile?.ollama?.pulls) ? nodeProfile.ollama.pulls : [],
      models: enriched
    };
  }

  async deleteModelOnNode({ nodeId, model, forceBypassLock = false } = {}) {
    const cfg = this.getConfig();
    const targetNodeId = String(nodeId || cfg.nodeId || '').trim();
    const targetModel = String(model || '').trim();
    if (!targetModel) throw new Error('Thiếu tên model cần xóa.');

    const resolved = this.resolveTarget(targetNodeId, null);
    if (!resolved) throw new Error(`Không tìm thấy máy "${targetNodeId}".`);
    const resolvedId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
    const resolvedName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;

    const meta = this.getModelMeta(resolvedId, targetModel);
    if (!forceBypassLock && meta?.locked) {
      const err = new Error(`Model "${targetModel}" trên ${resolvedName} đang được KHÓA. Hãy mở khóa trước khi xóa.`);
      err.statusCode = 409;
      err.code = 'MODEL_LOCKED';
      throw err;
    }

    if (resolved.isSelf) {
      await deleteOllamaModel(cfg.ollamaUrl, targetModel);
      const normDel = this._normalizeModelTag(targetModel);
      if (this._normalizeModelTag(cfg.activeModel) === normDel || this._normalizeModelTag(cfg.defaultModel) === normDel) {
        const afterDetails = await getOllamaDetails(cfg.ollamaUrl).catch(() => ({ models: [] }));
        const fallback = afterDetails.models?.[0]?.name || '';
        if (this._normalizeModelTag(cfg.activeModel) === normDel) cfg.activeModel = fallback;
        if (this._normalizeModelTag(cfg.defaultModel) === normDel) cfg.defaultModel = fallback;
        try { this.saveConfig?.(cfg); } catch {}
      }
    } else {
      if (!resolved.node?.online) {
        throw new Error(`Máy "${resolvedName}" hiện đang offline, không thể xóa model.`);
      }
      const res = await this.peerFetch(resolved, '/api/peer-ai/model-lab/delete-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: targetModel }),
        signal: AbortSignal.timeout(45000)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Xóa model "${targetModel}" trên ${resolvedName} thất bại (HTTP ${res.status})`);
      }
    }

    // Remove active metadata & active benchmark slot (both normalized & legacy raw key), keeping benchmarksHistory intact!
    const key = this._modelKey(resolvedId, targetModel);
    const rawKey = this._rawModelKey(resolvedId, targetModel);
    delete this.state.modelMeta[key];
    delete this.state.modelMeta[rawKey];
    delete this.state.benchmarks[key];
    delete this.state.benchmarks[rawKey];
    this._save();

    if (!resolved.isSelf && typeof this.refreshPeers === 'function') {
      await this.refreshPeers().catch(() => {});
    }

    return { ok: true, nodeId: resolvedId, nodeName: resolvedName, deleted: targetModel };
  }

  async enforceQuotaOnNode({ nodeId, allNodes = false, dryRun = false } = {}) {
    const cfg = this.getConfig();
    if (allNodes || (!nodeId && allNodes !== false && nodeId === null)) {
      const linked = await this.getLinkedNodes();
      const onlineOllama = linked.filter(
        (n) => n && n.online && n.deviceType !== 'mobile' && n.platform !== 'android' && n.ollama?.available
      );
      const results = [];
      const allRemoved = [];
      let totalFreedGb = 0;
      for (const n of onlineOllama) {
        try {
          const r = await this.enforceQuotaOnNode({ nodeId: n.nodeId, allNodes: false, dryRun });
          results.push(r);
          for (const d of r.deleted || []) {
            allRemoved.push({ nodeId: n.nodeId, nodeName: n.nodeName, ...d });
          }
          totalFreedGb += Number(r.freedGb) || 0;
        } catch (err) {
          results.push({ ok: false, nodeId: n.nodeId, nodeName: n.nodeName, error: err.message });
        }
      }
      return {
        ok: true,
        allNodes: true,
        dryRun: Boolean(dryRun),
        results,
        removed: allRemoved,
        removedCount: allRemoved.length,
        freedGb: Math.round(totalFreedGb * 10) / 10
      };
    }

    const targetNodeId = String(nodeId || cfg.nodeId || '').trim();
    const nodes = await this.getLinkedNodes();
    const node = nodes.find((n) => n.nodeId === targetNodeId || n.nodeName === targetNodeId);
    if (!node) throw new Error(`Không tìm thấy máy "${targetNodeId}".`);
    if (!node.online) throw new Error(`Máy "${node.nodeName}" hiện đang offline.`);

    const evaluation = this.evaluateNodeQuota(node);
    const candidates = evaluation.models.filter((m) => m.quotaStatus === 'evict_candidate' && !m.locked);

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        nodeId: node.nodeId,
        nodeName: node.nodeName,
        maxModels: evaluation.maxModels,
        wouldDelete: candidates.map((c) => ({
          model: c.name,
          sizeGb: c.sizeGb,
          rankingScore: c.rankingScore,
          reason: c.aiReason
        })),
        removed: [],
        removedCount: 0,
        evaluation
      };
    }

    const deleted = [];
    const failed = [];
    let freedGb = 0;

    for (const c of candidates) {
      try {
        await this.deleteModelOnNode({
          nodeId: node.nodeId,
          model: c.name,
          forceBypassLock: false
        });
        deleted.push({ model: c.name, sizeGb: c.sizeGb, reason: c.aiReason });
        freedGb += Number(c.sizeGb) || 0;
      } catch (err) {
        failed.push({ model: c.name, error: err.message });
      }
    }

    freedGb = Math.round(freedGb * 10) / 10;

    if (deleted.length > 0) {
      try {
        this.matrix?.recordInstant({
          fromNodeId: cfg.nodeId,
          fromNodeName: cfg.nodeName,
          toNodeId: node.nodeId,
          toNodeName: node.nodeName,
          actionType: 'verify',
          actionLabel: `Dọn Top-${evaluation.maxModels} Model Lab`,
          engine: 'model-lab',
          model: deleted.map((d) => d.model).join(', '),
          detail: `Đã xóa ${deleted.length} model ngoài Top ${evaluation.maxModels} (~${freedGb} GB)`
        });
      } catch {}
      try {
        this.worklog?.addReport({
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          agent: 'Model Lab Quota',
          engine: 'model-lab',
          model: deleted.map((d) => d.model).join(', '),
          title: `Dọn hạn mức Top-${evaluation.maxModels} trên ${node.nodeName}`,
          report: `Đã giữ lại ${evaluation.keepCount} model tốt nhất/đã khóa và xóa ${deleted.length} model dư thừa (giải phóng ~${freedGb} GB): ${deleted.map((d) => d.model).join(', ')}`,
          status: failed.length > 0 ? 'warning' : 'done',
          source: 'model-lab'
        });
      } catch {}
    }

    return {
      ok: true,
      dryRun: false,
      nodeId: node.nodeId,
      nodeName: node.nodeName,
      deleted,
      removed: deleted,
      removedCount: deleted.length,
      failed,
      freedGb,
      evaluation
    };
  }

  // ---------------------------------------------------------
  // Automatic LAN P2P vs Internet Online Delivery Planner & Acquirer
  // ---------------------------------------------------------
  _findInstalledModelOnNode(node, modelName) {
    const targetTag = this._normalizeModelTag(modelName);
    if (!targetTag || !node) return null;
    for (const m of node.ollama?.models || []) {
      if (this._normalizeModelTag(m.name) === targetTag) {
        return m.name;
      }
    }
    return null;
  }

  _resolveDeliveryPlan(allNodes, targetNode, modelName) {
    const cleanModel = String(modelName || '').trim();
    if (!targetNode || !cleanModel) {
      return {
        method: 'online_pull',
        donorNodeId: '',
        donorNodeName: '',
        donorModelName: '',
        lanDonors: [],
        internetPeers: [],
        reason: 'Thiếu thông tin máy đích hoặc model.'
      };
    }

    const existingOnTarget = this._findInstalledModelOnNode(targetNode, cleanModel);
    if (existingOnTarget) {
      return {
        method: 'installed',
        donorNodeId: targetNode.nodeId,
        donorNodeName: targetNode.nodeName,
        donorModelName: existingOnTarget,
        lanDonors: [],
        internetPeers: [],
        reason: `Đã có sẵn trên ${targetNode.nodeName} — chạy ngay không cần truyền hay tải`
      };
    }

    const targetResolved = this.resolveTarget(targetNode.nodeId, null);
    const targetBaseUrl = targetResolved?.baseUrl || targetNode.activeUrl || '';
    const lanDonors = [];
    const internetPeers = [];

    for (const n of allNodes || []) {
      if (!n || n.nodeId === targetNode.nodeId || !n.online) continue;
      if (n.deviceType === 'mobile' || n.platform === 'android' || !n.ollama?.available) continue;
      const matchedName = this._findInstalledModelOnNode(n, cleanModel);
      if (!matchedName) continue;

      const srcResolved = this.resolveTarget(n.nodeId, null);
      const srcBaseUrl = srcResolved?.baseUrl || n.activeUrl || '';
      const route = evaluateTransferRoute(n, targetNode, srcBaseUrl, targetBaseUrl);
      const srcNet = getNodeNetworkInfo(n, srcBaseUrl);

      if (route.isLan) {
        lanDonors.push({
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          isSelf: Boolean(n.isSelf),
          busy: Boolean(n.busy),
          ramGb: Number(n.ram?.totalGb) || 0,
          matchedModelName: matchedName,
          routeType: srcNet.routeType,
          connectionLabel: srcNet.connectionLabel
        });
      } else {
        internetPeers.push({
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          routeType: srcNet.routeType,
          connectionLabel: srcNet.connectionLabel
        });
      }
    }

    if (lanDonors.length > 0) {
      // Prefer Hub/self first (direct 1-hop LAN stream), then idle nodes
      lanDonors.sort((a, b) => {
        if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
        if (a.busy !== b.busy) return a.busy ? 1 : -1;
        return b.ramGb - a.ramGb;
      });
      const donor = lanDonors[0];
      return {
        method: 'lan_p2p',
        donorNodeId: donor.nodeId,
        donorNodeName: donor.nodeName,
        donorModelName: donor.matchedModelName,
        lanDonors: lanDonors.map((d) => ({ nodeId: d.nodeId, nodeName: d.nodeName })),
        internetPeers,
        reason: `Máy ${donor.nodeName} đã có sẵn trong mạng LAN — tự động gửi qua LAN sang ${targetNode.nodeName} để tiết kiệm băng thông Internet`
      };
    }

    if (internetPeers.length > 0) {
      return {
        method: 'online_pull',
        donorNodeId: '',
        donorNodeName: '',
        donorModelName: '',
        lanDonors: [],
        internetPeers,
        reason: `Máy ${internetPeers[0].nodeName} có sẵn model nhưng chỉ thấy nhau qua ${internetPeers[0].connectionLabel} → tự động tải online trực tiếp trên ${targetNode.nodeName}`
      };
    }

    return {
      method: 'online_pull',
      donorNodeId: '',
      donorNodeName: '',
      donorModelName: '',
      lanDonors: [],
      internetPeers: [],
      reason: `Chưa có máy nào trong mạng LAN có sẵn "${cleanModel}" → tự động tải online về ${targetNode.nodeName}`
    };
  }

  async getDeliveryPlan({ targets = [], nodeId = '', model = '' } = {}) {
    const allNodes = await this.getLinkedNodes();
    const list = Array.isArray(targets) && targets.length > 0
      ? targets
      : (nodeId && model ? [{ nodeId, model }] : []);

    const plans = list.map((t) => {
      const node = allNodes.find((n) => n.nodeId === t.nodeId || n.nodeName === t.nodeId);
      const net = getNodeNetworkInfo(node, this.resolveTarget(t.nodeId, null)?.baseUrl || '');
      const plan = this._resolveDeliveryPlan(allNodes, node, t.model || model);
      return {
        nodeId: node?.nodeId || t.nodeId,
        nodeName: node?.nodeName || t.nodeId,
        model: t.model || model,
        isLan: net.isLan,
        routeType: net.routeType,
        connectionLabel: net.connectionLabel,
        ...plan
      };
    });

    return { ok: true, plans };
  }

  async _pullModelAndWait({ targetNode, model, onProgress = null }) {
    const cfg = this.getConfig();
    const targetModel = String(model || '').trim();
    const resolved = this.resolveTarget(targetNode.nodeId, null);
    if (!resolved) throw new Error(`Không tìm thấy máy đích "${targetNode.nodeName || targetNode.nodeId}".`);

    if (resolved.isSelf) {
      return new Promise((resolve, reject) => {
        let timer = null;
        let settled = false;
        const finish = (st) => {
          if (settled) return;
          settled = true;
          if (timer) { clearInterval(timer); timer = null; }
          if (st?.status === 'success') resolve({ ok: true, pull: st });
          else reject(new Error(st?.error || `Tải online model "${targetModel}" thất bại`));
        };
        const { pull } = startPullOllamaModel(cfg.ollamaUrl, targetModel, {
          onComplete: (st) => finish(st)
        });
        // Pull có thể đã kết thúc ngay trước khi onComplete kịp đăng ký
        // (gọi lần 2 khi pull cũ vừa xong) -> phải tự kiểm tra trạng thái,
        // tuyệt đối KHÔNG dùng timeout ngắn: model 20GB thật mất nhiều phút.
        if (pull && (pull.status === 'success' || pull.status === 'error' || pull.status === 'cancelled')) {
          finish(pull);
          return;
        }
        timer = setInterval(() => {
          if (typeof onProgress === 'function') {
            onProgress({ percent: pull.percent || 0, status: pull.status || 'pulling' });
          }
          if (pull.status === 'success' || pull.status === 'error' || pull.status === 'cancelled') {
            finish(pull);
          }
        }, 400);
        timer.unref?.();
      });
    }

    // Remote online pull + poll peer profile until installed or error
    const startRes = await this.peerFetch(resolved, '/api/peer-ai/pull-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: targetModel }),
      signal: AbortSignal.timeout(20000)
    });
    const startData = await startRes.json().catch(() => ({}));
    if (!startRes.ok) {
      throw new Error(startData.error || `Không gửi được lệnh tải online sang ${targetNode.nodeName} (HTTP ${startRes.status})`);
    }

    const maxWaitMs = 30 * 60 * 1000;
    const startedAt = Date.now();
    const normTarget = this._normalizeModelTag(targetModel);

    while (Date.now() - startedAt < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 1500));
      const profRes = await this.peerFetch(resolved, '/api/node/profile', {
        signal: AbortSignal.timeout(8000)
      }).catch(() => null);
      if (!profRes || !profRes.ok) continue;
      const prof = await profRes.json().catch(() => null);
      if (!prof?.ollama) continue;

      const activePull = (prof.ollama.pulls || []).find(
        (p) => this._normalizeModelTag(p.model) === normTarget
      );
      if (activePull) {
        if (typeof onProgress === 'function') {
          onProgress({ percent: activePull.percent || 0, status: activePull.status || 'pulling' });
        }
        if (activePull.status === 'error') {
          throw new Error(activePull.error || `Tải online "${targetModel}" trên ${targetNode.nodeName} thất bại`);
        }
      }

      const installed = (prof.ollama.models || []).some(
        (m) => this._normalizeModelTag(m.name) === normTarget
      );
      if (installed && (!activePull || activePull.status === 'success')) {
        if (typeof this.refreshPeers === 'function') {
          await this.refreshPeers().catch(() => {});
        }
        return { ok: true };
      }
    }
    throw new Error(`Hết thời gian chờ tải online "${targetModel}" trên ${targetNode.nodeName}.`);
  }

  async _ensureModelReadyForBenchmark({ targetNode, model, allNodes, job, targetIndex, totalTargets }) {
    const plan = this._resolveDeliveryPlan(allNodes, targetNode, model);
    if (plan.method === 'installed') {
      return {
        method: 'local_cached',
        donorNodeName: '',
        reason: plan.reason,
        actualModelName: plan.donorModelName || model
      };
    }

    const basePct = (targetIndex / Math.max(1, totalTargets)) * 100;
    const acqWeightPct = (0.45 / Math.max(1, totalTargets)) * 100;

    if (plan.method === 'lan_p2p') {
      job.stage = `📡 Tự gửi qua LAN (${plan.donorNodeName} → ${targetNode.nodeName}): đang chuẩn bị...`;
      job.currentTarget = {
        nodeId: targetNode.nodeId,
        nodeName: targetNode.nodeName,
        model,
        step: job.stage
      };
      job.updatedAt = new Date().toISOString();

      try {
        const txRes = await this.startTransferJob({
          sourceNodeId: plan.donorNodeId,
          targetNodeId: targetNode.nodeId,
          model: plan.donorModelName || model,
          targetModelName: model,
          lockOnTarget: false,
          autoBenchmark: false,
          autoEnforceQuota: false,
          trigger: 'auto-lan',
          allowInternetTransfer: false
        });

        if (txRes.job && txRes._completionPromise) {
          const txJob = txRes.job;
          const poll = setInterval(() => {
            const p = Math.max(0, Math.min(100, Number(txJob.percent) || 0));
            const spd = Number(txJob.speedMBps) || 0;
            job.stage = `📡 Tự gửi qua LAN (${plan.donorNodeName} → ${targetNode.nodeName}): ${p}%${spd > 0 ? ` • ${spd} MB/s` : ''}`;
            job.currentTarget = {
              nodeId: targetNode.nodeId,
              nodeName: targetNode.nodeName,
              model,
              step: job.stage
            };
            const overall = Math.min(99, Math.round(basePct + (p / 100) * acqWeightPct));
            job.percent = overall;
            job.progressPercent = overall;
            job.updatedAt = new Date().toISOString();
          }, 300);
          poll.unref?.();
          try {
            await txRes._completionPromise;
          } finally {
            clearInterval(poll);
          }
          if (txJob.status !== 'done') {
            throw new Error(txJob.error || 'Chuyển model qua LAN thất bại');
          }
          // Record model on target in our in-memory batch snapshot so subsequent LAN nodes see it too
          if (Array.isArray(targetNode.ollama?.models) && !this._findInstalledModelOnNode(targetNode, model)) {
            targetNode.ollama.models.push({ name: model });
          }
          return {
            method: 'lan_p2p',
            donorNodeId: plan.donorNodeId,
            donorNodeName: plan.donorNodeName,
            reason: plan.reason,
            actualModelName: model
          };
        }
      } catch (lanErr) {
        // LAN transfer failed unexpectedly — gracefully fall back to online pull!
        job.stage = `⚠️ Lỗi gửi LAN (${lanErr.message}) → tự động chuyển sang tải online...`;
        job.updatedAt = new Date().toISOString();
      }
    }

    // Online pull path (either no LAN donor, Internet-only peer, or LAN fallback)
    const wanHint = plan.internetPeers?.length
      ? `🌐 Chỉ thấy nhau qua Internet (${plan.internetPeers[0].nodeName}) → tự tải online`
      : `⬇️ Tự tải online`;
    job.stage = `${wanHint} "${model}" trên ${targetNode.nodeName}...`;
    job.currentTarget = {
      nodeId: targetNode.nodeId,
      nodeName: targetNode.nodeName,
      model,
      step: job.stage
    };
    job.updatedAt = new Date().toISOString();

    await this._pullModelAndWait({
      targetNode,
      model,
      onProgress: ({ percent, status }) => {
        const p = Math.max(0, Math.min(100, Number(percent) || 0));
        job.stage = `${wanHint} "${model}" trên ${targetNode.nodeName}: ${p}% (${status})`;
        job.currentTarget = {
          nodeId: targetNode.nodeId,
          nodeName: targetNode.nodeName,
          model,
          step: job.stage
        };
        const overall = Math.min(99, Math.round(basePct + (p / 100) * acqWeightPct));
        job.percent = overall;
        job.progressPercent = overall;
        job.updatedAt = new Date().toISOString();
      }
    });

    if (Array.isArray(targetNode.ollama?.models) && !this._findInstalledModelOnNode(targetNode, model)) {
      targetNode.ollama.models.push({ name: model });
    }

    return {
      method: 'online_pull',
      donorNodeName: '',
      internetDonorsSkipped: plan.internetPeers || [],
      reason: plan.reason,
      actualModelName: model
    };
  }

  // ---------------------------------------------------------
  // Multi-Node Benchmark Orchestrator
  // ---------------------------------------------------------
  async startBenchmarkJob({
    nodeId = '',
    nodeIds = null,
    model = '',
    runtime = 'ollama',
    targets: explicitTargets = null,
    scope = 'single',
    profile = '',
    numCtx = 0,
    autoEnforceQuota = false,
    autoPrune = undefined
  } = {}) {
    const cfg = this.getConfig();
    const rawCtx = Number(numCtx) || 0;
    const cleanNumCtx = rawCtx >= 1024 && rawCtx <= 1048576 ? Math.round(rawCtx) : 0;
    const rtId = normalizeBenchRuntime(runtime);
    const rtMeta = getRuntimeMeta(rtId);
    if (rtMeta.status === 'coming_soon' || !rtMeta.supportsBenchmark) {
      throw new Error(`Môi trường "${rtMeta.label}" hiện đang Sắp hỗ trợ — hãy chọn Ollama, Strata hoặc Basalt để chạy Test.`);
    }
    const profKey = VALID_PROFILES.includes(profile)
      ? profile
      : this.state.settings.defaultBenchmarkProfile || 'quick';
    const shouldEnforce = Boolean(autoEnforceQuota || autoPrune);
    const cleanScope = ['single', 'node', 'cluster'].includes(scope) ? scope : 'single';

    const nodes = await this.getLinkedNodes();
    const nodeHasRuntime = (n) => {
      if (!n || !n.online || n.deviceType === 'mobile' || n.platform === 'android') return false;
      if (rtId === 'strata') return Boolean(n.strata?.available);
      if (rtId === 'basalt') return Boolean(n.basalt?.available);
      if (rtId === 'magnitude') return Boolean(n.magnitude?.available);
      return Boolean(n.ollama?.available);
    };
    const runtimeModelsOf = (n) => {
      if (rtId === 'strata') {
        const list = (n.strata?.models || []).map((m) => m.name || m.id || m).filter(Boolean);
        return list.length > 0 ? list.map((name) => ({ name })) : [{ name: n.strata?.activeModel || 'auto' }];
      }
      if (rtId === 'basalt') {
        const list = (n.basalt?.models || []).map((m) => m.name || m.id || m).filter(Boolean);
        return list.length > 0 ? list.map((name) => ({ name })) : [{ name: n.basalt?.activeModel || 'auto' }];
      }
      if (rtId === 'magnitude') {
        const list = (n.magnitude?.models || []).map((m) => m.name || m.id || m).filter(Boolean);
        return list.length > 0 ? list.map((name) => ({ name })) : [{ name: n.magnitude?.activeModel || 'auto' }];
      }
      return Array.isArray(n.ollama?.models) ? n.ollama.models : [];
    };
    const desktopCapable = nodes.filter(nodeHasRuntime);

    const targets = [];
    if (Array.isArray(explicitTargets) && explicitTargets.length > 0) {
      for (const t of explicitTargets) {
        if (!t || !t.nodeId) continue;
        const n = desktopCapable.find((x) => x.nodeId === t.nodeId || x.nodeName === t.nodeId);
        if (!n) continue;
        const rModels = runtimeModelsOf(n);
        const mName = String(t.model || model || (rtId === 'ollama' ? (n.activeModel || rModels[0]?.name) : rModels[0]?.name) || '').trim();
        if (mName) targets.push({ node: n, model: mName });
      }
    } else if (Array.isArray(nodeIds) && nodeIds.length > 0 && (model || rtId !== 'ollama')) {
      for (const nId of nodeIds) {
        const n = desktopCapable.find((x) => x.nodeId === nId || x.nodeName === nId);
        if (!n) continue;
        const mName = String(model || runtimeModelsOf(n)[0]?.name || 'auto').trim();
        if (mName) targets.push({ node: n, model: mName });
      }
    } else if (cleanScope === 'cluster') {
      for (const n of desktopCapable) {
        for (const m of runtimeModelsOf(n)) {
          targets.push({ node: n, model: m.name });
        }
      }
    } else if (cleanScope === 'node') {
      const targetId = String(nodeId || cfg.nodeId).trim();
      const n = desktopCapable.find((x) => x.nodeId === targetId || x.nodeName === targetId);
      if (!n) throw new Error(`Máy "${targetId}" chưa bật ${rtMeta.label} hoặc không có model nào.`);
      for (const m of runtimeModelsOf(n)) {
        targets.push({ node: n, model: m.name });
      }
    } else {
      const targetId = String(nodeId || cfg.nodeId).trim();
      const n = desktopCapable.find((x) => x.nodeId === targetId || x.nodeName === targetId);
      if (!n) throw new Error(`Máy "${targetId}" chưa bật ${rtMeta.label} hoặc không online.`);
      const rModels = runtimeModelsOf(n);
      const targetModel = String(model || (rtId === 'ollama' ? (n.activeModel || rModels[0]?.name) : rModels[0]?.name) || '').trim();
      if (!targetModel) throw new Error('Thiếu tên model cần benchmark.');
      targets.push({ node: n, model: targetModel });
    }

    if (targets.length === 0) {
      throw new Error(`Không tìm thấy máy hoặc model ${rtMeta.label} nào đang online để chạy benchmark.`);
    }

    const jobId = `bench-${crypto.randomBytes(4).toString('hex')}`;
    const job = {
      id: jobId,
      status: 'running',
      runtime: rtId,
      runtimeLabel: rtMeta.label,
      scope: explicitTargets?.length > 1 ? 'multi' : cleanScope,
      profile: profKey,
      numCtx: cleanNumCtx,
      autoEnforceQuota: shouldEnforce && rtId === 'ollama',
      totalTargets: targets.length,
      totalCount: targets.length,
      completedTargets: 0,
      completedCount: 0,
      progressPercent: 0,
      percent: 0,
      nodeId: targets[0]?.node?.nodeId || '',
      nodeName: targets.length === 1 ? targets[0]?.node?.nodeName : `${new Set(targets.map((t) => t.node.nodeId)).size} máy`,
      model: targets[0]?.model || '',
      stage: `Bắt đầu test (${rtMeta.icon} ${rtMeta.label}) ${targets.length} lượt...`,
      currentTarget: null,
      results: [],
      errors: [],
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      finishedAt: null
    };
    this.benchmarkJobs.set(jobId, job);
    this._trimJobMap(this.benchmarkJobs);

    // Run asynchronously so UI receives live progress
    (async () => {
      const touchedNodes = new Set();
      try {
        for (let i = 0; i < targets.length; i++) {
          const { node, model: mName } = targets[i];
          touchedNodes.add(node.nodeId);
          job.currentTarget = {
            nodeId: node.nodeId,
            nodeName: node.nodeName,
            model: mName,
            runtime: rtId,
            step: `Đang test trên ${rtMeta.label} (${i + 1}/${targets.length})`
          };
          job.model = mName;
          job.nodeId = node.nodeId;
          job.nodeName = node.nodeName;
          job.stage = job.currentTarget.step;
          job.updatedAt = new Date().toISOString();

          const flowId = this.matrix?.beginFlow({
            fromNodeId: cfg.nodeId,
            fromNodeName: cfg.nodeName,
            toNodeId: node.nodeId,
            toNodeName: node.nodeName,
            actionType: 'verify',
            actionLabel: `Benchmark ${mName} (${rtMeta.label} • ${profKey})`,
            engine: 'model-lab',
            model: mName,
            detail: `Đo tốc độ, chất lượng & VRAM trên ${node.nodeName} (${rtMeta.label})`
          });

          try {
            const delivery = rtId === 'ollama'
              ? await this._ensureModelReadyForBenchmark({
                  targetNode: node,
                  model: mName,
                  allNodes: nodes,
                  job,
                  targetIndex: i,
                  totalTargets: targets.length
                })
              : { method: 'local_cached', donorNodeName: '', reason: '', actualModelName: mName };
            const benchModelName = delivery.actualModelName || mName;

            job.stage = `🧪 Đang test "${benchModelName}" (${rtMeta.icon} ${rtMeta.label}) trên ${node.nodeName}...`;
            job.currentTarget = {
              nodeId: node.nodeId,
              nodeName: node.nodeName,
              model: benchModelName,
              runtime: rtId,
              step: job.stage
            };
            job.updatedAt = new Date().toISOString();

            let record;
            if (node.isSelf) {
              record = await runLocalBenchmark({
                ollamaUrl: cfg.ollamaUrl,
                strataUrl: cfg.strataUrl || 'http://127.0.0.1:11435',
                basaltUrl: cfg.basaltUrl || DEFAULT_BASALT_URL,
                magnitudeUrl: cfg.magnitudeUrl || DEFAULT_MAGNITUDE_URL,
                runtime: rtId,
                model: benchModelName,
                profile: profKey,
                nodeId: node.nodeId,
                nodeName: node.nodeName,
                gpuName: node.gpu?.name || '',
                gpuCount: Number(node.gpu?.count) || 1,
                gpus: Array.isArray(node.gpu?.gpus) ? node.gpu.gpus : [],
                gpuVramGb: node.gpu?.vramGb || 0,
                ramTotalGb: node.ram?.totalGb || 0,
                numCtx: cleanNumCtx,
                onStep: (st) => {
                  job.currentTarget = {
                    nodeId: node.nodeId,
                    nodeName: node.nodeName,
                    model: benchModelName,
                    runtime: rtId,
                    step: `${st.label} (${st.stepIndex}/${st.totalSteps})`
                  };
                  job.stage = job.currentTarget.step;
                  const subFrac = 0.45 + ((st.stepIndex - 0.5) / Math.max(1, st.totalSteps)) * 0.55;
                  const pct = Math.min(99, Math.round(((i + subFrac) / Math.max(1, targets.length)) * 100));
                  job.progressPercent = pct;
                  job.percent = pct;
                  job.updatedAt = new Date().toISOString();
                }
              });
            } else {
              const resolved = this.resolveTarget(node.nodeId, null);
              if (!resolved) throw new Error(`Không định tuyến được tới máy ${node.nodeName}`);
              let ok = false;
              let status = 0;
              let data = {};
              if (resolved.baseUrl && /^https?:\/\//i.test(resolved.baseUrl) && resolved.peer) {
                const longRes = await postJsonLongTimeout(
                  resolved.baseUrl,
                  this.peerAuthHeaders(resolved.peer),
                  '/api/peer-ai/model-lab/benchmark-local',
                  { model: benchModelName, profile: profKey, runtime: rtId, numCtx: cleanNumCtx },
                  720000
                );
                ok = longRes.ok;
                status = longRes.status;
                data = longRes.data || {};
              } else {
                const res = await this.peerFetch(resolved, '/api/peer-ai/model-lab/benchmark-local', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ model: benchModelName, profile: profKey, runtime: rtId, numCtx: cleanNumCtx }),
                  signal: AbortSignal.timeout(660000)
                });
                ok = res.ok;
                status = res.status;
                data = await res.json().catch(() => ({}));
              }
              if (!ok || !data.ok) {
                const baseMsg = data.error || `Peer ${node.nodeName} benchmark lỗi HTTP ${status}`;
                const peerErr = new Error(data.hint ? `${baseMsg}\n${data.hint}` : baseMsg);
                peerErr.code = data.code || 'BENCHMARK_FAILED';
                peerErr.corruptModel = Boolean(data.corruptModel);
                peerErr.nodeName = node.nodeName;
                throw peerErr;
              }
              record = {
                ...data,
                nodeId: node.nodeId,
                nodeName: node.nodeName,
                model: benchModelName,
                runtime: rtId,
                runtimeLabel: rtMeta.label
              };
            }

            const key = this._modelKey(node.nodeId, benchModelName, rtId);
            this.state.benchmarks[key] = record;
            this.state.benchmarksHistory.unshift(record);
            if (this.state.benchmarksHistory.length > MAX_BENCHMARK_HISTORY) {
              this.state.benchmarksHistory = this.state.benchmarksHistory.slice(0, MAX_BENCHMARK_HISTORY);
            }
            this._save();

            job.results.push({
              nodeId: node.nodeId,
              nodeName: node.nodeName,
              model: benchModelName,
              runtime: rtId,
              runtimeLabel: rtMeta.label,
              deliveryMethod: delivery.method,
              deliverySource: delivery.donorNodeName || '',
              efficiencyScore: record.efficiencyScore,
              qualityScore: record.qualityScore,
              speedScore: record.speedScore,
              resourceScore: record.resourceScore,
              criteria: record.criteria || null,
              recommendedConfig: record.recommendedConfig || null,
              tokensPerSec: record.tokensPerSec,
              ttftMs: record.ttftMs,
              grade: record.grade,
              vramFitLabel: record.vramFitLabel
            });

            this.matrix?.endFlow(flowId, {
              status: 'done',
              model: benchModelName,
              detail: `[${rtMeta.label}] Hạng ${record.grade} (${record.efficiencyScore}đ) • ${record.tokensPerSec} tok/s • ${record.vramFitLabel}`
            });
          } catch (err) {
            job.errors.push({ nodeId: node.nodeId, nodeName: node.nodeName, model: mName, runtime: rtId, error: err.message });
            this.matrix?.endFlow(flowId, { status: 'error', detail: err.message });
          }

          job.completedTargets = i + 1;
          job.completedCount = i + 1;
          job.progressPercent = Math.round(((i + 1) / targets.length) * 100);
          job.percent = job.progressPercent;
          job.updatedAt = new Date().toISOString();
        }

        if (job.autoEnforceQuota) {
          for (const nId of touchedNodes) {
            await this.enforceQuotaOnNode({ nodeId: nId, dryRun: false }).catch(() => {});
          }
        }

        job.currentTarget = null;
        job.status = job.results.length > 0 ? 'done' : 'error';
        job.percent = 100;
        job.progressPercent = 100;
        job.stage = job.status === 'done'
          ? `Hoàn tất ${job.results.length}/${targets.length} lượt test`
          : (job.errors[0]?.error || 'Benchmark thất bại');
        job.finishedAt = new Date().toISOString();
        job.updatedAt = job.finishedAt;

        try {
          const topSummary = job.results
            .slice()
            .sort((a, b) => b.efficiencyScore - a.efficiencyScore)
            .slice(0, 5)
            .map((r) => `${r.nodeName}/${r.model}: ${r.grade} (${r.efficiencyScore}đ, ${r.tokensPerSec} tok/s)`)
            .join(' | ');
          this.worklog?.addReport({
            nodeId: cfg.nodeId,
            nodeName: cfg.nodeName,
            agent: 'Model Lab Benchmark',
            engine: 'model-lab',
            model: job.results[0]?.model || '',
            title: `Benchmark ${cleanScope} (${job.results.length}/${targets.length} model, profile=${profKey})`,
            report: topSummary || job.errors.map((e) => `${e.model}: ${e.error}`).join('; '),
            status: job.errors.length > 0 && job.results.length === 0 ? 'error' : 'done',
            durationMs: Math.max(0, Date.now() - new Date(job.startedAt).getTime()),
            source: 'model-lab'
          });
        } catch {}
      } catch (err) {
        job.status = 'error';
        job.errors.push({ error: err.message });
        job.finishedAt = new Date().toISOString();
      }
    })();

    return { ok: true, job };
  }

  // ---------------------------------------------------------
  // Search Catalog (Curated + Ollama.com + HuggingFace GGUF) & On-Demand Pull
  // ---------------------------------------------------------
  async searchModels({ query = '', category = 'all', targetNodeId = '', targetNode = null } = {}) {
    const q = String(query || '').trim();
    const qLower = q.toLowerCase();
    const cat = normalizeSearchCategory(category);

    const nodes = await this.getLinkedNodes().catch(() => []);
    const resolvedTargetNode =
      targetNode ||
      (targetNodeId
        ? nodes.find((n) => n.nodeId === targetNodeId || n.nodeName === targetNodeId)
        : nodes.find((n) => n.isSelf)) ||
      null;

    // Build installed lookup across all online nodes (with LAN vs Internet route info)
    const installedByModel = new Map(); // lowerName -> [{ nodeId, nodeName, isLan, routeType, connectionLabel }]
    for (const n of nodes) {
      const nRes = this.resolveTarget(n.nodeId, null);
      const net = getNodeNetworkInfo(n, nRes?.baseUrl || '');
      const entry = {
        nodeId: n.nodeId,
        nodeName: n.nodeName,
        online: Boolean(n.online),
        isLan: net.isLan,
        routeType: net.routeType,
        connectionLabel: net.connectionLabel
      };
      for (const m of n.ollama?.models || []) {
        const key = String(m.name || '').toLowerCase();
        if (!installedByModel.has(key)) installedByModel.set(key, []);
        installedByModel.get(key).push(entry);
        // Also index base slug without `:latest`
        if (key.endsWith(':latest')) {
          const baseKey = key.slice(0, -':latest'.length);
          if (!installedByModel.has(baseKey)) installedByModel.set(baseKey, []);
          installedByModel.get(baseKey).push(entry);
        }
      }
    }

    // 1. Filter curated catalog
    const curatedMatches = CURATED_MODELS.filter((item) => {
      const catOk =
        cat === 'all' ||
        item.category === cat ||
        (Array.isArray(item.categories) && item.categories.includes(cat));
      if (!catOk) return false;
      if (!qLower) return true;
      const hay = `${item.name} ${item.description} ${item.parameterSize} ${(item.tags || []).join(' ')}`.toLowerCase();
      return hay.includes(qLower);
    }).map((item) => ({ ...item, source: 'curated' }));

    // 2. Parallel online search when user types a query (4s timeout, never fails offline!)
    let onlineMeta = { ollama: false, huggingface: false };
    let onlineItems = [];
    if (q.length >= 2) {
      const [ollRes, hfRes] = await Promise.all([
        searchOllamaRegistryOnline(q),
        searchHuggingFaceGgufOnline(q)
      ]);
      onlineMeta = { ollama: ollRes.ok, huggingface: hfRes.ok };
      onlineItems = [...ollRes.items, ...hfRes.items].filter((item) => {
        if (cat === 'all') return true;
        return item.category === cat || (Array.isArray(item.categories) && item.categories.includes(cat));
      });
    }

    // 3. Deduplicate by model name (curated takes priority)
    const seen = new Set();
    const merged = [];
    for (const item of [...curatedMatches, ...onlineItems]) {
      const key = String(item.name || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const installedOnNodes =
        installedByModel.get(key) || installedByModel.get(`${key}:latest`) || [];
      const compat = estimateHardwareCompatibility(item.sizeGb, item.minVramGb, resolvedTargetNode);
      const deliveryPlan = resolvedTargetNode
        ? this._resolveDeliveryPlan(nodes, resolvedTargetNode, item.name)
        : { method: 'online_pull', lanDonors: [], internetPeers: [], reason: '' };

      merged.push({
        ...item,
        installedOnNodes,
        installedOn: installedOnNodes,
        installedOnTarget: Boolean(
          resolvedTargetNode && installedOnNodes.some((x) => x.nodeId === resolvedTargetNode.nodeId)
        ),
        lanDonors: deliveryPlan.lanDonors || [],
        internetPeers: deliveryPlan.internetPeers || [],
        deliveryPlan: {
          method: deliveryPlan.method,
          donorNodeId: deliveryPlan.donorNodeId || '',
          donorNodeName: deliveryPlan.donorNodeName || '',
          reason: deliveryPlan.reason || ''
        },
        compatibility: compat.status,
        compatibilityLabel: compat.label
      });
    }

    return {
      ok: true,
      query: q,
      category: cat,
      targetNode: resolvedTargetNode
        ? {
            nodeId: resolvedTargetNode.nodeId,
            nodeName: resolvedTargetNode.nodeName,
            vramGb: Number(resolvedTargetNode.gpu?.vramGb) || 0,
            ramGb: Number(resolvedTargetNode.ram?.totalGb) || 0
          }
        : null,
      onlineSources: onlineMeta,
      results: merged
    };
  }

  async discoverModels({
    query = '',
    category = 'all',
    runtime = 'all',
    vramTier = 'all',
    sort = 'recent',
    source = 'all',
    targetNodeId = '',
    force = false
  } = {}) {
    const q = String(query || '').trim();
    const qLower = q.toLowerCase();
    const cat = normalizeSearchCategory(category);
    const rtFilter = String(runtime || 'all').trim().toLowerCase().replace(/[-\s]+/g, '_');
    const vramFilter = String(vramTier || 'all').trim().toLowerCase();
    const sortBy = ['recent', 'trending', 'fit', 'lightest'].includes(sort) ? sort : 'recent';
    const srcFilter = String(source || 'all').trim().toLowerCase();

    const nodes = await this.getLinkedNodes().catch(() => []);
    const desktopNodes = nodes.filter((n) => n && n.deviceType !== 'mobile' && n.platform !== 'android');
    const resolvedTargetNode =
      (targetNodeId
        ? desktopNodes.find((n) => n.nodeId === targetNodeId || n.nodeName === targetNodeId)
        : desktopNodes.find((n) => n.online && n.isSelf) || desktopNodes.find((n) => n.online) || desktopNodes[0]) ||
      null;

    const installedOnTargetSet = new Set();
    if (resolvedTargetNode) {
      for (const m of resolvedTargetNode.ollama?.models || []) {
        const k = String(m.name || '').toLowerCase();
        if (k) installedOnTargetSet.add(k);
        if (k.endsWith(':latest')) installedOnTargetSet.add(k.slice(0, -':latest'.length));
      }
    }

    const curatedList = CURATED_MODELS.map((item) => ({
      ...item,
      source: 'curated',
      releasedAt: item.releasedAt || '2025-11-01',
      supportedRuntimes: Array.isArray(item.supportedRuntimes) && item.supportedRuntimes.length > 0
        ? item.supportedRuntimes
        : ['ollama', 'strata']
    }));

    let onlineMeta = { ollama: false, huggingface: false };
    let onlineItems = [];
    if (srcFilter === 'all' || srcFilter === 'huggingface' || srcFilter === 'ollama.com') {
      const [ollRes, hfRes] = await Promise.all([
        (srcFilter === 'all' || srcFilter === 'ollama.com')
          ? fetchRecentOllamaModels(q, { sort: sortBy, force })
          : Promise.resolve({ ok: false, items: [] }),
        (srcFilter === 'all' || srcFilter === 'huggingface')
          ? fetchRecentHuggingFaceModels(q, { sort: sortBy, force })
          : Promise.resolve({ ok: false, items: [] })
      ]);
      onlineMeta = { ollama: ollRes.ok, huggingface: hfRes.ok };
      onlineItems = [...ollRes.items, ...hfRes.items];
    }

    const seen = new Set();
    const candidates = [];
    for (const item of [...curatedList, ...onlineItems]) {
      const key = String(item.name || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);

      if (srcFilter !== 'all' && String(item.source || '').toLowerCase() !== srcFilter) continue;

      if (qLower) {
        const hay = `${item.name} ${item.description || ''} ${item.parameterSize || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(qLower)) continue;
      }

      const itemCats = [item.category, ...(Array.isArray(item.categories) ? item.categories : [])].filter(Boolean);
      if (cat !== 'all' && !itemCats.includes(cat)) continue;

      const supportedRuntimes = Array.isArray(item.supportedRuntimes) && item.supportedRuntimes.length > 0
        ? item.supportedRuntimes
        : ['ollama', 'strata'];
      if (rtFilter !== 'all' && !supportedRuntimes.includes(rtFilter)) continue;

      const estSize = Number(item.sizeGb) || estimateModelParamsGb(item.name, 0);
      const compat = estimateHardwareCompatibility(estSize, item.minVramGb, resolvedTargetNode);

      if (vramFilter === 'fits_gpu' && compat.status !== 'optimal') continue;
      if (vramFilter === 'under_8' && !(estSize > 0 && estSize <= 8)) continue;
      if (vramFilter === '8_16' && !(estSize > 8 && estSize <= 16)) continue;
      if (vramFilter === '16_24' && !(estSize > 16 && estSize <= 24)) continue;
      if (vramFilter === 'over_24' && !(estSize > 24)) continue;

      const recommendedConfig = resolvedTargetNode
        ? recommendOptimalModelConfig({
            model: item.name,
            modelMeta: { sizeGb: estSize, parameterSize: item.parameterSize || '' },
            node: resolvedTargetNode
          })
        : null;

      candidates.push({
        ...item,
        sizeGb: estSize,
        supportedRuntimes,
        installedOnTarget: installedOnTargetSet.has(key) || installedOnTargetSet.has(`${key}:latest`),
        compatibility: compat.status,
        compatibilityLabel: compat.label,
        recommendedConfig
      });
    }

    const compatRank = { optimal: 0, partial: 1, unknown: 2, heavy: 3 };
    candidates.sort((a, b) => {
      if (sortBy === 'lightest') {
        const sa = Number(a.sizeGb) || 999;
        const sb = Number(b.sizeGb) || 999;
        return sa - sb || a.name.localeCompare(b.name);
      }
      if (sortBy === 'fit') {
        const ca = compatRank[a.compatibility] ?? 2;
        const cb = compatRank[b.compatibility] ?? 2;
        if (ca !== cb) return ca - cb;
        return (Number(b.downloads) || 0) - (Number(a.downloads) || 0);
      }
      if (sortBy === 'trending') {
        const dt = (Number(b.downloads) || 0) - (Number(a.downloads) || 0);
        if (dt !== 0) return dt;
        return Number(Boolean(b.isNew)) - Number(Boolean(a.isNew));
      }
      // recent (default): newest date / isNew first, then downloads
      const newDiff = Number(Boolean(b.isNew)) - Number(Boolean(a.isNew));
      if (newDiff !== 0) return newDiff;
      const dateDiff = String(b.releasedAt || '').localeCompare(String(a.releasedAt || ''));
      if (dateDiff !== 0) return dateDiff;
      return (Number(b.downloads) || 0) - (Number(a.downloads) || 0);
    });

    const summaryNodes = desktopNodes.map((n) => ({
      nodeId: n.nodeId,
      nodeName: n.nodeName,
      isSelf: Boolean(n.isSelf),
      online: Boolean(n.online),
      platform: n.platform || 'unknown',
      gpu: n.gpu || { name: 'CPU', vramGb: 0 },
      ramGb: Number(n.ram?.totalGb) || 0,
      preferredLocalEngine: n.preferredLocalEngine || 'auto',
      localAiRecommendation: n.localAiRecommendation || recommendLocalAiEngine(n),
      ollamaAvailable: Boolean(n.ollama?.available),
      strataAvailable: Boolean(n.strata?.available),
      basaltAvailable: Boolean(n.basalt?.available)
    }));

    return {
      ok: true,
      query: q,
      filters: { category: cat, runtime: rtFilter, vramTier: vramFilter, sort: sortBy, source: srcFilter },
      runtimes: LOCAL_AI_RUNTIMES,
      targetNode: resolvedTargetNode
        ? {
            nodeId: resolvedTargetNode.nodeId,
            nodeName: resolvedTargetNode.nodeName,
            online: Boolean(resolvedTargetNode.online),
            gpuName: resolvedTargetNode.gpu?.name || 'CPU',
            vramGb: Number(resolvedTargetNode.gpu?.vramGb) || 0,
            ramGb: Number(resolvedTargetNode.ram?.totalGb) || 0,
            localAiRecommendation: resolvedTargetNode.localAiRecommendation || recommendLocalAiEngine(resolvedTargetNode)
          }
        : null,
      nodes: summaryNodes,
      onlineSources: onlineMeta,
      totalCount: candidates.length,
      results: candidates.slice(0, 80)
    };
  }

  async pullModelOnDemand({
    targetNodeId = '',
    model,
    lockOnDownload = true,
    autoBenchmark = false,
    benchmarkProfile = '',
    forceOnline = false
  } = {}) {
    const cfg = this.getConfig();
    const targetModel = String(model || '').trim();
    if (!targetModel) throw new Error('Thiếu tên model cần tải (vd: qwen3:8b hoặc hf.co/...).');

    const resolved = this.resolveTarget(targetNodeId || cfg.nodeId, null);
    if (!resolved) throw new Error(`Không tìm thấy máy đích "${targetNodeId}".`);

    const resolvedId = resolved.isSelf ? cfg.nodeId : resolved.node.nodeId;
    const resolvedName = resolved.isSelf ? cfg.nodeName : resolved.node.nodeName;
    const profKey = VALID_PROFILES.includes(benchmarkProfile)
      ? benchmarkProfile
      : this.state.settings.defaultBenchmarkProfile || 'quick';

    // Immediately lock if requested so auto-prune never deletes user-requested downloads!
    if (lockOnDownload !== false) {
      this.setModelLock(resolvedId, targetModel, true, { source: 'user_request' });
    }

    // Automatic LAN-first check: if another online machine in the SAME local LAN already has this model,
    // transfer it directly over LAN instead of re-downloading from the Internet!
    let deliveryPlan = { method: 'online_pull', lanDonors: [], internetPeers: [], reason: '' };
    if (!forceOnline) {
      const nodes = await this.getLinkedNodes().catch(() => []);
      const targetNode = nodes.find((n) => n.nodeId === resolvedId);
      if (targetNode) {
        deliveryPlan = this._resolveDeliveryPlan(nodes, targetNode, targetModel);
        if (deliveryPlan.method === 'lan_p2p' && deliveryPlan.donorNodeId) {
          const txRes = await this.startTransferJob({
            sourceNodeId: deliveryPlan.donorNodeId,
            targetNodeId: resolvedId,
            model: deliveryPlan.donorModelName || targetModel,
            targetModelName: targetModel,
            lockOnTarget: lockOnDownload !== false,
            autoBenchmark: Boolean(autoBenchmark),
            benchmarkProfile: profKey,
            trigger: 'auto-lan',
            allowInternetTransfer: false
          });
          return {
            ok: true,
            deliveryMethod: 'lan_p2p',
            sourceNodeId: deliveryPlan.donorNodeId,
            sourceNodeName: deliveryPlan.donorNodeName,
            targetNodeId: resolvedId,
            targetNodeName: resolvedName,
            model: targetModel,
            locked: lockOnDownload !== false,
            autoBenchmark: Boolean(autoBenchmark),
            reason: deliveryPlan.reason,
            transfer: txRes.job || null
          };
        }
      }
    }

    if (resolved.isSelf) {
      const out = await startPullOllamaModelVerified(cfg.ollamaUrl, targetModel, {
        ollamaConfig: cfg.localAiConfig?.ollama || null,
        onComplete: (pullState) => {
          if (pullState?.status === 'success' && autoBenchmark) {
            this.startBenchmarkJob({
              nodeId: resolvedId,
              model: targetModel,
              scope: 'single',
              profile: profKey,
              autoEnforceQuota: false
            }).catch(() => {});
          }
        }
      });
      if (!out.ok) {
        throw new Error(out.error || `Không thể bắt đầu tải model "${targetModel}" trên Ollama.`);
      }
      return {
        ok: true,
        deliveryMethod: 'online_pull',
        internetDonorsSkipped: deliveryPlan.internetPeers || [],
        reason: deliveryPlan.reason || `Tải online "${targetModel}" về ${resolvedName}`,
        targetNodeId: resolvedId,
        targetNodeName: resolvedName,
        model: targetModel,
        locked: lockOnDownload !== false,
        autoBenchmark: Boolean(autoBenchmark),
        pull: out.pull
      };
    }

    if (!resolved.node?.online) {
      throw new Error(`Máy "${resolvedName}" hiện đang offline, không thể tải model.`);
    }

    const res = await this.peerFetch(resolved, '/api/peer-ai/pull-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: targetModel }),
      signal: AbortSignal.timeout(20000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false || data.pull?.status === 'error') {
      throw new Error(data.error || data.pull?.error || `Không gửi được lệnh tải model sang ${resolvedName} (HTTP ${res.status})`);
    }

    if (typeof this.refreshPeers === 'function') {
      this.refreshPeers().catch(() => {});
    }

    if (autoBenchmark) {
      this._watchRemotePullForBenchmark({
        resolved,
        nodeId: resolvedId,
        nodeName: resolvedName,
        model: targetModel,
        profile: profKey
      });
    }

    return {
      ok: true,
      deliveryMethod: 'online_pull',
      internetDonorsSkipped: deliveryPlan.internetPeers || [],
      reason: deliveryPlan.reason || `Tải online "${targetModel}" về ${resolvedName}`,
      targetNodeId: resolvedId,
      targetNodeName: resolvedName,
      model: targetModel,
      locked: lockOnDownload !== false,
      autoBenchmark: Boolean(autoBenchmark),
      pull: data.pull || { model: targetModel, status: 'starting', percent: 0 }
    };
  }

  _watchRemotePullForBenchmark({ resolved, nodeId, nodeName, model, profile }) {
    const watchKey = this._modelKey(nodeId, model);
    if (this.remotePullWatchers.has(watchKey)) return;

    const watcher = {
      nodeId,
      nodeName,
      model,
      status: 'watching',
      startedAt: Date.now()
    };
    this.remotePullWatchers.set(watchKey, watcher);

    const maxWaitMs = 30 * 60 * 1000; // 30 minutes max
    const intervalMs = 8000;

    (async () => {
      try {
        while (Date.now() - watcher.startedAt < maxWaitMs) {
          await new Promise((r) => setTimeout(r, intervalMs));
          try {
            const res = await this.peerFetch(resolved, '/api/node/profile', {
              signal: AbortSignal.timeout(6000)
            });
            if (!res.ok) continue;
            const prof = await res.json().catch(() => null);
            if (!prof?.ollama) continue;

            const activePull = (prof.ollama.pulls || []).find(
              (p) => String(p.model || '').toLowerCase() === model.toLowerCase()
            );
            if (activePull?.status === 'error') {
              watcher.status = 'error';
              return;
            }
            const installed = (prof.ollama.models || []).some((m) => {
              const ml = String(m.name || '').toLowerCase();
              const tl = model.toLowerCase();
              return ml === tl || ml === `${tl}:latest` || `${ml}:latest` === tl;
            });

            if (installed && (!activePull || activePull.status === 'success')) {
              watcher.status = 'benchmarking';
              await this.startBenchmarkJob({
                nodeId,
                model,
                scope: 'single',
                profile,
                autoEnforceQuota: false
              });
              watcher.status = 'done';
              return;
            }
          } catch {}
        }
      } finally {
        this.remotePullWatchers.delete(watchKey);
      }
    })();
  }

  // ---------------------------------------------------------
  // Peer-to-Peer Model Transfer (Local<->Remote & Remote<->Remote)
  // ---------------------------------------------------------
  async startTransferJob({
    sourceNodeId,
    targetNodeId,
    model,
    targetModelName = '',
    lockOnTarget = true,
    autoBenchmark = false,
    autoEnforceQuota = false,
    benchmarkProfile = '',
    trigger = 'manual-lan',
    allowInternetTransfer = false
  } = {}) {
    const cfg = this.getConfig();
    const srcIdInput = String(sourceNodeId || cfg.nodeId || '').trim();
    const dstIdInput = String(targetNodeId || '').trim();
    const srcModel = String(model || '').trim();
    const dstModel = String(targetModelName || srcModel).trim();

    if (!srcModel) throw new Error('Thiếu tên model cần chuyển.');
    if (!dstIdInput) throw new Error('Thiếu máy đích để nhận model.');

    const srcResolved = this.resolveTarget(srcIdInput, null);
    const dstResolved = this.resolveTarget(dstIdInput, null);
    if (!srcResolved) throw new Error(`Không tìm thấy máy nguồn "${srcIdInput}".`);
    if (!dstResolved) throw new Error(`Không tìm thấy máy đích "${dstIdInput}".`);

    const resolvedSrcId = srcResolved.isSelf ? cfg.nodeId : srcResolved.node.nodeId;
    const resolvedSrcName = srcResolved.isSelf ? cfg.nodeName : srcResolved.node.nodeName;
    const resolvedDstId = dstResolved.isSelf ? cfg.nodeId : dstResolved.node.nodeId;
    const resolvedDstName = dstResolved.isSelf ? cfg.nodeName : dstResolved.node.nodeName;

    if (resolvedSrcId === resolvedDstId) {
      throw new Error('Máy nguồn và máy đích phải là hai máy khác nhau.');
    }

    // Strict LAN-first guard: if the two nodes only see each other via Internet/Tunnel/Tailscale,
    // automatically switch to direct Online Pull on target instead of burning upload+download Internet bandwidth!
    const srcProfile = srcResolved.isSelf ? { isSelf: true, nodeId: resolvedSrcId, nodeName: resolvedSrcName, online: true } : srcResolved.node;
    const dstProfile = dstResolved.isSelf ? { isSelf: true, nodeId: resolvedDstId, nodeName: resolvedDstName, online: true } : dstResolved.node;
    const route = evaluateTransferRoute(srcProfile, dstProfile, srcResolved.baseUrl || '', dstResolved.baseUrl || '');

    if (!route.isLan && !allowInternetTransfer) {
      const onlineRes = await this.pullModelOnDemand({
        targetNodeId: resolvedDstId,
        model: dstModel,
        lockOnDownload: Boolean(lockOnTarget),
        autoBenchmark: Boolean(autoBenchmark),
        benchmarkProfile,
        forceOnline: true
      });
      return {
        ok: true,
        deliveryMethod: 'online_pull',
        fallbackToOnline: true,
        reason: route.reason,
        sourceNodeId: resolvedSrcId,
        sourceNodeName: resolvedSrcName,
        targetNodeId: resolvedDstId,
        targetNodeName: resolvedDstName,
        model: dstModel,
        pull: onlineRes.pull
      };
    }

    if (!srcResolved.isSelf && (!srcResolved.node?.online || !/^https?:\/\//i.test(srcResolved.baseUrl || ''))) {
      throw new Error(`Máy nguồn "${resolvedSrcName}" cần online và có địa chỉ HTTP/LAN trực tiếp để stream model P2P.`);
    }
    if (!dstResolved.isSelf && (!dstResolved.node?.online || !/^https?:\/\//i.test(dstResolved.baseUrl || ''))) {
      throw new Error(`Máy đích "${resolvedDstName}" cần online và có địa chỉ HTTP/LAN trực tiếp để nhận model P2P.`);
    }

    const jobId = `xfer-${crypto.randomBytes(4).toString('hex')}`;
    const profKey = VALID_PROFILES.includes(benchmarkProfile)
      ? benchmarkProfile
      : this.state.settings.defaultBenchmarkProfile || 'quick';

    const job = {
      id: jobId,
      status: 'inspecting',
      trigger: String(trigger || 'manual-lan'),
      auto: trigger === 'auto-lan',
      deliveryMethod: 'lan_p2p',
      routeType: route.routeType,
      sourceNodeId: resolvedSrcId,
      sourceNodeName: resolvedSrcName,
      targetNodeId: resolvedDstId,
      targetNodeName: resolvedDstName,
      model: srcModel,
      targetModel: dstModel,
      lockOnTarget: Boolean(lockOnTarget),
      autoBenchmark: Boolean(autoBenchmark),
      autoEnforceQuota: Boolean(autoEnforceQuota),
      totalBytes: 0,
      transferredBytes: 0,
      percent: 0,
      speedMBps: 0,
      totalBlobs: 0,
      completedBlobs: 0,
      skippedBlobs: 0,
      currentBlob: '',
      message: `Đang kiểm tra manifest & blobs của "${srcModel}" trên ${resolvedSrcName}...`,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null
    };
    this.transferJobs.set(jobId, job);
    this._trimJobMap(this.transferJobs);

    const flowId = this.matrix?.beginFlow({
      fromNodeId: resolvedSrcId,
      fromNodeName: resolvedSrcName,
      toNodeId: resolvedDstId,
      toNodeName: resolvedDstName,
      actionType: 'send-file',
      actionLabel: `Chuyển P2P model ${srcModel}`,
      engine: 'model-lab',
      model: dstModel,
      detail: `${resolvedSrcName} → ${resolvedDstName}`
    });

    const completionPromise = (async () => {
      const transferStartAt = Date.now();
      let streamedBytesActual = 0;

      try {
        // 1. Inspect source blobs
        let inspectInfo;
        if (srcResolved.isSelf) {
          inspectInfo = await inspectLocalOllamaModelBlobs(
            cfg.ollamaUrl,
            srcModel,
            this._getExtraModelDirs()
          );
        } else {
          const r = await this.peerFetch(
            srcResolved,
            `/api/peer-ai/model-lab/inspect-model?model=${encodeURIComponent(srcModel)}`,
            { signal: AbortSignal.timeout(30000) }
          );
          const data = await r.json().catch(() => ({}));
          if (!r.ok || !Array.isArray(data.blobs)) {
            throw new Error(data.error || `Không đọc được danh sách blob từ ${resolvedSrcName} (HTTP ${r.status})`);
          }
          inspectInfo = data;
        }

        const blobs = Array.isArray(inspectInfo.blobs) ? inspectInfo.blobs : [];
        if (blobs.length === 0) {
          throw new Error(`Model "${srcModel}" không có file blob khả dụng trên ${resolvedSrcName}.`);
        }

        job.totalBlobs = blobs.length;
        job.totalBytes =
          Number(inspectInfo.totalBytes) || blobs.reduce((sum, b) => sum + (Number(b.size) || 0), 0);
        job.status = 'transferring';

        const filesMap = {};

        // 2. Deduplicate & stream each blob directly without buffering in RAM!
        for (let i = 0; i < blobs.length; i++) {
          const blob = blobs[i];
          const digest = String(blob.digest || '').trim().toLowerCase();
          const blobSize = Number(blob.size) || 0;
          filesMap[blob.fileName] = digest;
          job.currentBlob = `${blob.fileName} (${i + 1}/${blobs.length})`;
          job.message = `Đang kiểm tra blob ${i + 1}/${blobs.length}: ${blob.fileName}...`;

          // Check if target already has this blob digest
          let exists = false;
          if (dstResolved.isSelf) {
            exists = await checkOllamaBlobExists(cfg.ollamaUrl, digest);
          } else {
            const exRes = await this.peerFetch(dstResolved, '/api/peer-ai/model-lab/blob-exists', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ digest }),
              signal: AbortSignal.timeout(15000)
            });
            const exData = await exRes.json().catch(() => ({}));
            exists = Boolean(exRes.ok && exData.exists);
          }

          if (exists) {
            job.skippedBlobs += 1;
            job.completedBlobs += 1;
            job.transferredBytes += blobSize;
            job.percent =
              job.totalBytes > 0
                ? Math.min(99, Math.round((job.transferredBytes / job.totalBytes) * 100))
                : Math.round(((i + 1) / blobs.length) * 95);
            job.message = `Bỏ qua blob đã có sẵn trên máy đích (${blob.fileName})`;
            continue;
          }

          job.message = `Đang truyền trực tiếp ${blob.fileName} (${(blobSize / 1024 / 1024 / 1024).toFixed(2)} GB)...`;

          // Open source stream (file stream if local, HTTP stream if remote)
          let sourceStream;
          let streamLength = blobSize;
          if (srcResolved.isSelf) {
            if (!blob.filePath || !fs.existsSync(blob.filePath)) {
              throw new Error(`Không tìm thấy file blob cục bộ: ${blob.digest}`);
            }
            sourceStream = fs.createReadStream(blob.filePath, { highWaterMark: 256 * 1024 });
          } else {
            const remoteSrc = await openRemoteBlobReadStream(
              srcResolved.baseUrl,
              this.peerAuthHeaders(srcResolved.peer),
              digest
            );
            sourceStream = remoteSrc.stream;
            if (!streamLength && remoteSrc.contentLength > 0) {
              streamLength = remoteSrc.contentLength;
            }
          }

          // Byte-counting passthrough Transform updating progress every ~300ms
          let lastTickAt = Date.now();
          let pendingBytes = 0;
          const flushMetrics = () => {
            if (pendingBytes > 0) {
              job.transferredBytes += pendingBytes;
              streamedBytesActual += pendingBytes;
              pendingBytes = 0;
            }
            if (job.totalBytes > 0) {
              job.percent = Math.min(99, Math.round((job.transferredBytes / job.totalBytes) * 100));
            }
            const elapsedSec = Math.max(0.2, (Date.now() - transferStartAt) / 1000);
            job.speedMBps = Math.round((streamedBytesActual / 1024 / 1024 / elapsedSec) * 10) / 10;
            this.matrix?.updateFlow(flowId, {
              detail: `${job.percent}% • ${job.speedMBps} MB/s (${blob.fileName})`
            });
          };

          const meter = new Transform({
            transform(chunk, _enc, cb) {
              pendingBytes += chunk.length;
              const now = Date.now();
              if (now - lastTickAt >= 300) {
                lastTickAt = now;
                flushMetrics();
              }
              cb(null, chunk);
            },
            flush(cb) {
              flushMetrics();
              cb();
            }
          });

          sourceStream.on('error', (err) => {
            if (!meter.destroyed) meter.destroy(err);
          });
          meter.on('close', () => {
            if (!sourceStream.destroyed) sourceStream.destroy();
          });
          meter.on('error', () => {
            if (!sourceStream.destroyed) sourceStream.destroy();
          });
          sourceStream.pipe(meter);

          try {
            if (dstResolved.isSelf) {
              await pushStreamToOllamaBlob(cfg.ollamaUrl, digest, meter, streamLength);
            } else {
              await pushStreamToRemotePeerBlob(
                dstResolved.baseUrl,
                this.peerAuthHeaders(dstResolved.peer),
                digest,
                meter,
                streamLength
              );
            }
          } finally {
            if (!sourceStream.destroyed) sourceStream.destroy();
          }

          job.completedBlobs += 1;
        }

        // 3. Finalize model registration on target Ollama
        job.status = 'finalizing';
        job.percent = 99;
        job.message = `Đang đăng ký model "${dstModel}" vào Ollama trên ${resolvedDstName}...`;

        const finalizePayload = {
          model: dstModel,
          files: filesMap,
          template: inspectInfo.template || '',
          system: inspectInfo.system || '',
          parameters: inspectInfo.parameters || {},
          license: inspectInfo.license || ''
        };

        if (dstResolved.isSelf) {
          await createOllamaModelFromBlobs(cfg.ollamaUrl, finalizePayload);
        } else {
          const finRes = await this.peerFetch(dstResolved, '/api/peer-ai/model-lab/finalize-model', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(finalizePayload),
            signal: AbortSignal.timeout(300000)
          });
          const finData = await finRes.json().catch(() => ({}));
          if (!finRes.ok || !finData.ok) {
            throw new Error(finData.error || `Đăng ký model trên ${resolvedDstName} thất bại (HTTP ${finRes.status})`);
          }
        }

        // 4. Apply target lock metadata (never silently unlock an already-locked model on target!)
        const existingTargetMeta = this.getModelMeta(resolvedDstId, dstModel);
        const effectiveLock = Boolean(lockOnTarget) || Boolean(existingTargetMeta?.locked);
        this.setModelLock(resolvedDstId, dstModel, effectiveLock, {
          source: existingTargetMeta?.locked ? existingTargetMeta.source : 'p2p_transfer'
        });

        // Refresh remote peer profile so installed models are up to date before benchmark/quota checks
        if (!dstResolved.isSelf && typeof this.refreshPeers === 'function') {
          await this.refreshPeers().catch(() => {});
        }

        // 5. Optional auto-benchmark & quota enforcement
        if (autoBenchmark) {
          job.status = 'benchmarking';
          job.message = `Đã chuyển xong! Đang tự động benchmark "${dstModel}" trên ${resolvedDstName}...`;
          this.startBenchmarkJob({
            nodeId: resolvedDstId,
            model: dstModel,
            scope: 'single',
            profile: profKey,
            autoEnforceQuota: Boolean(autoEnforceQuota)
          }).catch(() => {});
        } else if (autoEnforceQuota) {
          this.enforceQuotaOnNode({ nodeId: resolvedDstId, dryRun: false }).catch(() => {});
        }

        job.status = 'done';
        job.percent = 100;
        job.message = `Đã chuyển thành công "${dstModel}" từ ${resolvedSrcName} sang ${resolvedDstName}${job.skippedBlobs > 0 ? ` (tái sử dụng ${job.skippedBlobs} blob)` : ''}!`;
        job.finishedAt = new Date().toISOString();

        this.matrix?.endFlow(flowId, {
          status: 'done',
          model: dstModel,
          detail: `${(job.totalBytes / 1024 / 1024 / 1024).toFixed(2)} GB @ ${job.speedMBps} MB/s`
        });

        try {
          this.worklog?.addReport({
            nodeId: resolvedDstId,
            nodeName: resolvedDstName,
            agent: 'Model Lab P2P Transfer',
            engine: 'model-lab',
            model: dstModel,
            title: `Chuyển model P2P: ${srcModel} (${resolvedSrcName} → ${resolvedDstName})`,
            report: `${job.message} Tổng ${(job.totalBytes / 1024 / 1024 / 1024).toFixed(2)} GB, tốc độ TB ${job.speedMBps} MB/s.`,
            status: 'done',
            durationMs: Math.max(0, Date.now() - transferStartAt),
            source: 'model-lab'
          });
        } catch {}
      } catch (err) {
        job.status = 'error';
        job.error = err.message || 'Lỗi chuyển model P2P';
        job.message = `Thất bại: ${job.error}`;
        job.finishedAt = new Date().toISOString();
        this.matrix?.endFlow(flowId, { status: 'error', detail: job.error });
      }
    })();

    const result = { ok: true, deliveryMethod: 'lan_p2p', job };
    Object.defineProperty(result, '_completionPromise', {
      value: completionPromise,
      enumerable: false
    });
    return result;
  }

  // ---------------------------------------------------------
  // Dynamic Rotation Recommendation, Apply & Swarm Integration
  // ---------------------------------------------------------
  // ---------------------------------------------------------
  // Trọng số & điểm phù hợp theo chế độ xoay model.
  // Mỗi mode phải dùng tiêu chí riêng, không được để
  // efficiencyScore chung quyết định thắng/thua.
  // ---------------------------------------------------------
  _rotationModeWeights(mode) {
    switch (String(mode || '').trim()) {
      case 'speed_first':
        // Tốc độ là tiêu chí quyết định: speedScore + tok/s áp đảo chất lượng.
        return { speed: 0.55, tokensPerSec: 0.15, quality: 0.1, category: 0.1, resource: 0.1, efficiency: 0 };
      case 'quality_first':
        return { speed: 0.15, tokensPerSec: 0, quality: 0.45, category: 0.25, resource: 0, efficiency: 0.15 };
      case 'resource_saver':
        return { speed: 0.15, tokensPerSec: 0, quality: 0.15, category: 0.1, resource: 0.5, efficiency: 0.1 };
      case 'auto_smart':
        return { speed: 0.2, tokensPerSec: 0.05, quality: 0.2, category: 0.1, resource: 0.1, efficiency: 0.35 };
      default:
        // manual / bandit_adaptive: giữ nguyên hành vi cũ.
        return null;
    }
  }

  _rotationCandidateMetrics(cand = {}) {
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };
    let bench = null;
    try {
      if (typeof this.getBenchmarkRecord === 'function' && cand?.nodeId && cand?.model) {
        bench = this.getBenchmarkRecord(cand.nodeId, cand.model) || null;
      }
    } catch {
      bench = null;
    }
    const src = bench || (cand?.benchmark && typeof cand.benchmark === 'object' ? cand.benchmark : {}) || {};
    const catScores = (src.categoryScores && typeof src.categoryScores === 'object') ? src.categoryScores : {};
    return {
      efficiency: num(src.efficiencyScore ?? cand?.score ?? cand?.finalScore ?? 0),
      quality: num(src.qualityScore ?? cand?.qualityScore ?? 0),
      speed: num(src.speedScore ?? cand?.speedScore ?? 0),
      resource: num(src.resourceScore ?? cand?.resourceScore ?? 0),
      tokensPerSec: num(src.tokensPerSec ?? cand?.tokensPerSec ?? 0),
      categoryScores: catScores
    };
  }

  // Điểm phù hợp theo mode — dùng để chấm điểm/xếp hạng ứng viên xoay model.
  _rotationFitScore(cand, mode, category) {
    const weights = this._rotationModeWeights(mode);
    if (!weights) return 0;
    const m = this._rotationCandidateMetrics(cand);
    const catKey = normalizeTaskCat(category);
    const catScore = (catKey && Number.isFinite(Number(m.categoryScores[catKey])))
      ? Number(m.categoryScores[catKey])
      : m.efficiency;
    const tpsScore = Math.max(0, Math.min(100, m.tokensPerSec));
    const total =
      m.speed * weights.speed +
      tpsScore * weights.tokensPerSec +
      m.quality * weights.quality +
      catScore * weights.category +
      m.resource * weights.resource +
      m.efficiency * weights.efficiency;
    return Math.round(total * 10) / 10;
  }

  // Chỉ speed_first bị xếp hạng lại: đây là mode từng trả nhầm
  // smart-node (efficiency 91, 14 tok/s) thay vì fast-node (98 tok/s).
  // quality_first / resource_saver / auto_smart / manual giữ nguyên kết quả cũ.
  _rerankRotationResult(result, args = {}) {
    if (!result || typeof result !== 'object') return result;
    const mode = String(result.mode || args?.mode || this.state?.rotation?.mode || '').trim();
    if (mode !== 'speed_first') return result;
    const rec = result.recommendation;
    if (!rec || rec.pinned) return result;
    const cands = (Array.isArray(result.candidates) ? result.candidates : [])
      .filter((c) => c && c.nodeId && c.model);
    if (cands.length < 2) return result;
    const cat = result.category || '';
    const scored = cands
      .map((cand) => ({ cand, fit: this._rotationFitScore(cand, mode, cat) }))
      .sort((a, b) => b.fit - a.fit);
    result.candidates = scored.map((x) => x.cand);
    const best = scored[0];
    if (!best || !best.cand) return result;
    if (best.cand.nodeId === rec.nodeId && best.cand.model === rec.model) return result;
    const bestMetrics = this._rotationCandidateMetrics(best.cand);
    result.recommendation = {
      ...rec,
      nodeId: best.cand.nodeId ?? rec.nodeId,
      nodeName: best.cand.nodeName ?? rec.nodeName,
      model: best.cand.model ?? rec.model,
      score: best.fit,
      finalScore: best.fit,
      fitScore: best.fit,
      speedScore: bestMetrics.speed,
      tokensPerSec: bestMetrics.tokensPerSec,
      reason: `Chế độ speed_first: ${best.cand.model} nhanh nhất (${bestMetrics.tokensPerSec} tok/s, điểm tốc độ ${bestMetrics.speed}).`
    };
    return result;
  }

  async recommendRotation(args = {}) {
    const result = await this._recommendRotationCore(args);
    return this._rerankRotationResult(result, args);
  }

  async _recommendRotationCore({ instruction = '', prompt = '', category = '', taskType = '', nodeId = '', mode = '', allowCrossNode = undefined } = {}) {
    const text = String(instruction || prompt || '').trim();
    const catOverride = normalizeTaskCat(category || taskType);
    const nodes = await this.getLinkedNodes();
    const roster = this._buildRosterFromNodes(nodes);
    const effectiveMode = VALID_ROTATION_MODES.includes(mode) ? mode : (this.state.rotation.mode || 'auto_smart');
    const effectiveRotation = {
      ...this.state.rotation,
      mode: effectiveMode,
      allowCrossNode: typeof allowCrossNode === 'boolean' ? allowCrossNode : this.state.rotation.allowCrossNode
    };

    if (nodeId) {
      const node = roster.find((n) => n.nodeId === nodeId || n.nodeName === nodeId);
      if (!node || !node.ollamaAvailable) {
        const finalCat = catOverride || classifyTaskCategory(text);
        return {
          ok: true,
          category: finalCat,
          taskType: toUiTaskType(finalCat),
          mode: effectiveMode,
          recommendation: null,
          candidates: []
        };
      }
      const perNodeBench = new Map();
      for (const m of node.models) {
        const b = this.getBenchmarkRecord(node.nodeId, m);
        if (b) perNodeBench.set(m, b);
      }
      const picked = pickBestModelForTask(text, node.models, node.activeModel, {
        benchmarkMap: perNodeBench,
        rotationMode: effectiveMode,
        categoryOverride: catOverride
      });
      return {
        ok: true,
        category: picked.category,
        taskType: toUiTaskType(picked.category),
        mode: effectiveMode,
        recommendation: {
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          model: picked.recommendedModel,
          currentModel: node.activeModel,
          shouldSwitch: picked.shouldSwitch,
          score: picked.score,
          taskType: toUiTaskType(picked.category),
          reason: picked.reason
        },
        candidates: picked.candidates.map((c) => ({
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          model: c.name,
          score: c.score,
          hasBenchmark: c.hasBenchmark,
          efficiencyScore: c.efficiencyScore,
          tokensPerSec: c.tokensPerSec
        }))
      };
    }

    const res = selectBestLocalModelAcrossMesh({
      instruction: text,
      categoryOverride: catOverride,
      roster,
      benchmarkLookup: (nId, m) => this.getBenchmarkRecord(nId, m),
      rotation: effectiveRotation,
      banditRouter: this.banditRouter
    });

    const uiTaskType = toUiTaskType(res.category);
    return {
      ok: true,
      category: res.category,
      taskType: uiTaskType,
      mode: effectiveMode,
      explorationUsed: Boolean(res.explorationUsed),
      recommendation: res.recommended ? { ...res.recommended, taskType: uiTaskType } : null,
      candidates: res.candidates
    };
  }

  async applyRotation({ instruction = '', prompt = '', category = '', taskType = '', nodeId = '', model = '', mode = '', allowCrossNode = undefined } = {}) {
    const recRes = await this.recommendRotation({ instruction, prompt, category, taskType, nodeId, mode, allowCrossNode });
    const targetNodeId = String(nodeId || recRes.recommendation?.nodeId || '').trim();
    const targetModel = String(model || recRes.recommendation?.model || '').trim();
    const targetNodeName = recRes.recommendation?.nodeName || targetNodeId;
    const fromModel = recRes.recommendation?.currentModel || '';

    if (!targetNodeId || !targetModel) {
      throw new Error('Không tìm thấy máy/model phù hợp để xoay vòng.');
    }
    if (!this.switchNodeModel) {
      throw new Error('Hàm switchNodeModel chưa được cấu hình trong ModelLabManager.');
    }

    const switchResult = await this.switchNodeModel({ targetNodeId, model: targetModel });
    const entry = this.recordRotation({
      category: recRes.category,
      nodeId: targetNodeId,
      nodeName: targetNodeName,
      fromModel,
      toModel: targetModel,
      mode: recRes.mode || this.state.rotation.mode,
      reason: recRes.recommendation?.reason || `Chuyển model thủ công sang ${targetModel}`,
      trigger: model ? 'manual' : 'apply-recommended'
    });

    const appliedObj = {
      nodeId: targetNodeId,
      nodeName: targetNodeName,
      model: targetModel,
      category: recRes.category,
      taskType: toUiTaskType(recRes.category),
      reason: entry.reason
    };

    return {
      ok: true,
      ...appliedObj,
      applied: appliedObj,
      recommendation: recRes.recommendation,
      candidates: recRes.candidates,
      rotationEntry: entry,
      switchResult
    };
  }

  // Synchronous fast selector called directly by SwarmOrchestrator before executing local-ai tasks!
  selectOptimalLocalModelForTask({ instruction = '', roster = [], preferredNodeId = '' } = {}) {
    if (!this.state.rotation.enabled || this.state.rotation.mode === 'manual') {
      return {
        enabled: false,
        mode: this.state.rotation.mode,
        category: classifyTaskCategory(instruction),
        shouldSwitch: false,
        recommended: null,
        candidates: []
      };
    }

    let eligibleRoster = Array.isArray(roster) ? roster : [];
    if (preferredNodeId) {
      const prefNode = eligibleRoster.find((r) => r.nodeId === preferredNodeId && r.ollamaAvailable && (r.models?.length || 0) > 0);
      const prefHasCapableActive = Boolean(
        prefNode && !prefNode.busy && prefNode.activeModel && !/(^|[:\-_])(?:0\.5|1|1\.5|2|3)b\b/i.test(String(prefNode.activeModel))
      );
      if (!this.state.rotation.allowCrossNode || prefHasCapableActive) {
        const onlyPref = eligibleRoster.filter((r) => r.nodeId === preferredNodeId);
        if (onlyPref.length > 0) eligibleRoster = onlyPref;
      }
    }

    const meshPick = selectBestLocalModelAcrossMesh({
      instruction,
      roster: eligibleRoster,
      benchmarkLookup: (nId, m) => this.getBenchmarkRecord(nId, m),
      rotation: this.state.rotation,
      banditRouter: this.banditRouter,
      preferredNodeId
    });

    return {
      enabled: true,
      mode: this.state.rotation.mode,
      category: meshPick.category,
      explorationUsed: Boolean(meshPick.explorationUsed),
      shouldSwitch: Boolean(meshPick.recommended?.shouldSwitch),
      recommended: meshPick.recommended,
      candidates: meshPick.candidates
    };
  }

  // ---------------------------------------------------------
  // Overview, Comparison Matrix & Live Jobs Snapshot
  // ---------------------------------------------------------
  getJobsStatus(allNodes = null) {
    const benchmarks = Array.from(this.benchmarkJobs.values())
      .map((j) => ({
        ...j,
        percent: j.percent ?? j.progressPercent ?? 0,
        completedCount: j.completedCount ?? j.completedTargets ?? 0,
        totalCount: j.totalCount ?? j.totalTargets ?? 0,
        stage: j.currentTarget?.step || j.stage || ''
      }))
      .sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0));

    const transfers = Array.from(this.transferJobs.values())
      .map((j) => ({
        ...j,
        speedMbps: j.speedMBps || 0,
        updatedAt: j.finishedAt || j.startedAt
      }))
      .sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0));

    const cfg = this.getConfig ? this.getConfig() : {};
    const pulls = [];
    const seenPullKeys = new Set();
    for (const p of getPullProgress()) {
      const k = `${cfg.nodeId || 'self'}::${p.model}`;
      seenPullKeys.add(k);
      pulls.push({
        ...p,
        id: `pull-${k}`,
        nodeId: cfg.nodeId || '',
        nodeName: cfg.nodeName || 'Local',
        locked: Boolean(this.getModelMeta(cfg.nodeId, p.model)?.locked),
        stage: p.status || 'pulling'
      });
    }
    if (Array.isArray(allNodes)) {
      for (const n of allNodes) {
        if (!n || n.isSelf) continue;
        for (const p of n.ollama?.pulls || []) {
          const k = `${n.nodeId}::${p.model}`;
          if (seenPullKeys.has(k)) continue;
          seenPullKeys.add(k);
          pulls.push({
            ...p,
            id: `pull-${k}`,
            nodeId: n.nodeId,
            nodeName: n.nodeName,
            locked: Boolean(this.getModelMeta(n.nodeId, p.model)?.locked),
            stage: p.status || 'pulling'
          });
        }
      }
    }

    return {
      ok: true,
      benchmarks,
      transfers,
      pulls
    };
  }

  async getOverview() {
    const allNodes = await this.getLinkedNodes();
    const evaluatedNodes = allNodes.map((n) => {
      const isMobile = n?.deviceType === 'mobile' || n?.platform === 'android';
      if (isMobile) {
        const mobNet = getNodeNetworkInfo(n);
        return {
          nodeId: n.nodeId,
          nodeName: n.nodeName,
          isSelf: Boolean(n.isSelf),
          online: Boolean(n.online),
          routeType: mobNet.routeType,
          isLan: mobNet.isLan,
          connectionLabel: mobNet.connectionLabel,
          platform: n.platform || 'android',
          deviceType: 'mobile',
          ollamaCapable: false,
          ollamaAvailable: false,
          gpu: n.gpu || { name: 'Mobile', vramGb: 0 },
          vramGb: 0,
          ramGb: Number(n.ram?.totalGb) || 0,
          activeModel: '',
          maxModels: this.state.settings.maxModelsPerNode || 3,
          installedCount: 0,
          lockedCount: 0,
          keepCount: 0,
          evictCount: 0,
          overQuota: false,
          warning: '',
          pulls: [],
          models: []
        };
      }
      const ev = this.evaluateNodeQuota(n);
      ev.ollamaCapable = true;
      ev.models = ev.models.map((m) => ({
        ...m,
        benchmark: m.benchmark
          ? {
              ...m.benchmark,
              score: m.benchmark.efficiencyScore,
              loadTimeMs: m.benchmark.loadMs,
              testedAt: m.benchmark.benchmarkedAt,
              vramGb: m.benchmark.modelMeta?.vramGb ?? m.vramGb ?? 0
            }
          : null
      }));
      return ev;
    });

    // Build cross-machine comparison matrix grouped by model name + runtime
    const matrixMap = new Map(); // rowKey (model@runtime) -> entry
    const ensureRow = (modelName, runtime = 'ollama') => {
      const rt = normalizeBenchRuntime(runtime);
      const rowKey = rt === 'ollama' ? modelName : `${modelName} [${rt}]`;
      if (!matrixMap.has(rowKey)) {
        matrixMap.set(rowKey, {
          model: modelName,
          runtime: rt,
          runtimeLabel: getRuntimeMeta(rt).label,
          bestNodeId: '',
          bestNodeName: '',
          bestEfficiencyScore: 0,
          bestTokensPerSec: 0,
          bestGrade: '',
          installedCount: 0,
          benchmarkedCount: 0,
          hasOnlineEntry: false,
          nodes: {},
          entries: []
        });
      }
      return matrixMap.get(rowKey);
    };

    const nodeById = new Map(evaluatedNodes.map((n) => [n.nodeId, n]));
    for (const nodeEval of evaluatedNodes) {
      if (!nodeEval.ollamaCapable) continue;
      for (const m of nodeEval.models) {
        const row = ensureRow(m.name, 'ollama');
        row.installedCount += 1;
        if (nodeEval.online) row.hasOnlineEntry = true;
        const b = m.benchmark;
        const recCfg = m.recommendedConfig || recommendOptimalModelConfig({
          model: m.name,
          modelMeta: m,
          benchmark: b,
          node: nodeEval,
          runtime: 'ollama'
        });
        if (m.benchmarked && b) {
          row.benchmarkedCount += 1;
          if (
            b.efficiencyScore > row.bestEfficiencyScore ||
            (b.efficiencyScore === row.bestEfficiencyScore && (b.tokensPerSec || 0) > row.bestTokensPerSec)
          ) {
            row.bestNodeId = nodeEval.nodeId;
            row.bestNodeName = nodeEval.nodeName;
            row.bestEfficiencyScore = b.efficiencyScore;
            row.bestTokensPerSec = b.tokensPerSec || 0;
            row.bestGrade = b.grade || '';
          }
          const entryObj = {
            nodeId: nodeEval.nodeId,
            nodeName: nodeEval.nodeName,
            online: Boolean(nodeEval.online),
            runtime: 'ollama',
            runtimeLabel: 'Ollama',
            gpuName: nodeEval.gpu?.name || 'CPU',
            vramTotalGb: nodeEval.vramGb || 0,
            installed: true,
            loaded: m.loaded,
            locked: m.locked,
            quotaStatus: m.quotaStatus,
            sizeGb: m.sizeGb,
            vramGb: b.modelMeta?.vramGb ?? m.vramGb ?? 0,
            benchmarked: true,
            score: b.efficiencyScore || 0,
            efficiencyScore: b.efficiencyScore || 0,
            qualityScore: b.qualityScore || 0,
            speedScore: b.speedScore || 0,
            resourceScore: b.resourceScore || 0,
            criteria: b.criteria || null,
            recommendedConfig: b.recommendedConfig || recCfg,
            tokensPerSec: b.tokensPerSec || 0,
            ttftMs: b.ttftMs || 0,
            loadTimeMs: b.loadMs || 0,
            loadMs: b.loadMs || 0,
            grade: b.grade || '',
            vramFitLabel: b.vramFitLabel || '',
            profile: b.profile || '',
            numCtx: Number(b.numCtx) || 0,
            testedAt: b.benchmarkedAt || null,
            benchmarkedAt: b.benchmarkedAt || null,
            tests: Array.isArray(b.tests) ? b.tests : []
          };
          row.nodes[nodeEval.nodeId] = entryObj;
          row.entries.push(entryObj);
        } else {
          row.nodes[nodeEval.nodeId] = {
            nodeId: nodeEval.nodeId,
            nodeName: nodeEval.nodeName,
            online: Boolean(nodeEval.online),
            runtime: 'ollama',
            runtimeLabel: 'Ollama',
            gpuName: nodeEval.gpu?.name || 'CPU',
            vramTotalGb: nodeEval.vramGb || 0,
            installed: true,
            loaded: m.loaded,
            locked: m.locked,
            quotaStatus: m.quotaStatus,
            sizeGb: m.sizeGb,
            vramGb: m.vramGb,
            benchmarked: false,
            recommendedConfig: recCfg,
            efficiencyScore: 0,
            qualityScore: 0,
            speedScore: 0,
            resourceScore: 0,
            tokensPerSec: 0,
            ttftMs: 0,
            grade: '',
            vramFitLabel: '',
            benchmarkedAt: null
          };
        }
      }
    }

    // Include Strata / Basalt (and any extra runtime) benchmark records in comparison matrix
    for (const b of Object.values(this.state.benchmarks || {})) {
      if (!b || !b.model || !b.nodeId) continue;
      const rt = normalizeBenchRuntime(b.runtime || 'ollama');
      if (rt === 'ollama') continue;
      const nodeEval = nodeById.get(b.nodeId);
      const row = ensureRow(b.model, rt);
      if (nodeEval?.online) row.hasOnlineEntry = true;
      row.benchmarkedCount += 1;
      row.installedCount += 1;
      if (
        b.efficiencyScore > row.bestEfficiencyScore ||
        (b.efficiencyScore === row.bestEfficiencyScore && (b.tokensPerSec || 0) > row.bestTokensPerSec)
      ) {
        row.bestNodeId = b.nodeId;
        row.bestNodeName = nodeEval?.nodeName || b.nodeName || b.nodeId;
        row.bestEfficiencyScore = b.efficiencyScore;
        row.bestTokensPerSec = b.tokensPerSec || 0;
        row.bestGrade = b.grade || '';
      }
      const entryObj = {
        nodeId: b.nodeId,
        nodeName: nodeEval?.nodeName || b.nodeName || b.nodeId,
        online: Boolean(nodeEval?.online),
        runtime: rt,
        runtimeLabel: getRuntimeMeta(rt).label,
        gpuName: nodeEval?.gpu?.name || b.telemetry?.gpuName || 'GPU',
        vramTotalGb: nodeEval?.vramGb || b.telemetry?.gpuVramTotalGb || 0,
        installed: true,
        loaded: true,
        locked: false,
        quotaStatus: 'top_keep',
        sizeGb: b.modelMeta?.sizeGb || 0,
        vramGb: b.modelMeta?.vramGb || 0,
        benchmarked: true,
        score: b.efficiencyScore || 0,
        efficiencyScore: b.efficiencyScore || 0,
        qualityScore: b.qualityScore || 0,
        speedScore: b.speedScore || 0,
        resourceScore: b.resourceScore || 0,
        criteria: b.criteria || null,
        recommendedConfig: b.recommendedConfig || null,
        tokensPerSec: b.tokensPerSec || 0,
        ttftMs: b.ttftMs || 0,
        loadTimeMs: b.loadMs || 0,
        loadMs: b.loadMs || 0,
        grade: b.grade || '',
        vramFitLabel: b.vramFitLabel || '',
        profile: b.profile || '',
        numCtx: Number(b.numCtx) || 0,
        testedAt: b.benchmarkedAt || null,
        benchmarkedAt: b.benchmarkedAt || null,
        tests: Array.isArray(b.tests) ? b.tests : []
      };
      row.nodes[b.nodeId] = entryObj;
      row.entries.push(entryObj);
    }

    const comparisonMatrix = Array.from(matrixMap.values()).sort((a, b) => {
      if (b.bestEfficiencyScore !== a.bestEfficiencyScore) {
        return b.bestEfficiencyScore - a.bestEfficiencyScore;
      }
      if (b.installedCount !== a.installedCount) {
        return b.installedCount - a.installedCount;
      }
      return a.model.localeCompare(b.model);
    });

    // Build live task recommendations across all 4 categories (with both fast_chat & chat keys for UI!)
    const roster = this._buildRosterFromNodes(allNodes);
    const taskRecommendations = {};
    const taskMap = {};
    for (const cat of TASK_CATEGORIES) {
      const picked = selectBestLocalModelAcrossMesh({
        categoryOverride: cat,
        roster,
        benchmarkLookup: (nId, m) => this.getBenchmarkRecord(nId, m),
        rotation: this.state.rotation
      });
      const rec = picked.recommended || null;
      taskRecommendations[cat] = rec;
      taskMap[toUiTaskType(cat)] = rec;
      taskMap[cat] = rec;
    }

    const rawRot = this.getRotationConfig();
    const pins = {};
    for (const cat of TASK_CATEGORIES) {
      const val = rawRot.taskOverrides?.[cat] || '';
      pins[toUiTaskType(cat)] = val;
      pins[cat] = val;
    }

    const rotation = {
      ...rawRot,
      pins,
      taskMap,
      history: (rawRot.history || []).map((h) => ({
        ...h,
        taskType: h.taskType || toUiTaskType(h.category),
        toNodeId: h.toNodeId || h.nodeId || '',
        toNodeName: h.toNodeName || h.nodeName || ''
      }))
    };

    return {
      ok: true,
      runtimes: LOCAL_AI_RUNTIMES,
      settings: this.getSettings(),
      rotation,
      taskRecommendations,
      nodes: evaluatedNodes,
      comparison: comparisonMatrix.filter((r) => r.entries.length > 0),
      comparisonMatrix,
      jobs: this.getJobsStatus(allNodes),
      benchmarksHistory: this.state.benchmarksHistory.slice(0, 50)
    };
  }
}
