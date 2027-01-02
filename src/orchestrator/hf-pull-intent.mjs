import { shouldSkipOllamaPullFastPath } from '../routing/index.mjs';

const KNOWN_CODE_FILE_EXT_RE = /\.(?:mjs|cjs|js|jsx|ts|tsx|json|html|css|md|py|sh|bat|ps1|yml|yaml|toml|rs|swift|java|kt|go|txt)$/i;
const IMPLEMENTATION_SPEC_RE = /(?:triển khai|yêu cầu kỹ thuật|tạo module|tích hợp backend|tích hợp ui|viết test|giai đoạn\s*\d+\s*\/\s*\d+|bump version|node\s+--check|node\s+--test)/i;
const CODE_PATH_PREFIX_RE = /^(?:src|public|tests|test|data|api|docs|desktop|scripts|node_modules|components|routes|utils|models)$/i;
const HF_MODEL_HINT_RE = /(?:gguf|qwen|llama|gemma|deepseek|mistral|phi|yi|internlm|bartowski|unsloth|mradermacher|ista-daslab|kutup|nvfp4|fp8|fp4|mlx|instruct|coder|distill|-\d+b\b|:)/i;
const MODEL_FAMILY_HINT_RE = /\b(?:qwen[\w.-]*|llama[\w.-]*|gemma[\w.-]*|deepseek[\w.-]*|mistral[\w.-]*|phi[\w.-]*|yi[\w.-]*|kimi[\w.-]*|glm[\w.-]*|internlm[\w.-]*|codestral|devstral|starcoder[\w.-]*|minicpm[\w.-]*|llava[\w.-]*|moondream|nomic[\w.-]*|bge[\w.-]*|mimo[\w.-]*|gpt-oss[\w.-]*)\b/i;

export function extractPreferredQuantFromText(text = '') {
  if (text === null || text === undefined || typeof text === 'object') return '';
  if (typeof text === 'function' || typeof text === 'symbol') return '';
  const s = String(text);
  if (!s.trim() || s.length > 5000) return '';
  const patterns = [
    /\b(UD)[-_\s]+(I?Q\d)[-_\s]+(K)[-_\s]+(XL|L|M|S)\b/i,
    /\b(UD)[-_\s]+(I?Q\d)[-_\s]+(NL|XXS|XS|0|1|[SML])\b/i,
    /\b(I?Q\d)[-_\s]+(K)[-_\s]+(XL|L|M|S)\b/i,
    /\b(I?Q\d)[-_\s]+(NL|XXS|XS|[01]|M|S|L)\b/i,
    /\b(MXFP4)[-_\s]*(MOE)\b/i,
    /\b(BF16|F16|F32)\b/i
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const parts = m.slice(1).filter(Boolean).map((p) => p.toUpperCase());
    if (parts[0] === 'UD') {
      if (parts.length === 4) return `UD-${parts[1]}_${parts[2]}_${parts[3]}`;
      return `UD-${parts[1]}_${parts.slice(2).join('_')}`;
    }
    return parts.join('_');
  }
  return '';
}

export const MAX_AUTO_CONTINUATIONS = 3;

export function detectTruncatedReply(text = '', meta = {}) {
  if (text === null || text === undefined || typeof text === 'object') return false;
  if (typeof text === 'function' || typeof text === 'symbol') return false;
  const raw = String(text);
  if (raw.length > 500000) return false;
  const trimmed = raw.trimEnd();
  if (!trimmed) return false;
  const doneReason = String(meta?.doneReason || meta?.done_reason || meta?.finishReason || meta?.finish_reason || meta?.stopReason || meta?.stop_reason || '').toLowerCase();
  if (doneReason === 'length' || doneReason === 'max_tokens' || doneReason === 'truncated') {
    return true;
  }
  const fenceMatches = trimmed.match(/```/g) || [];
  if (fenceMatches.length % 2 === 1) {
    return true;
  }
  if (/(?:^|\n)\s*(?:[-*•]|\d+[.)])\s*$/.test(trimmed)) {
    return true;
  }
  if (trimmed.length >= 120 && /(?:[:,;]|\.\.\.|…|->|=>|\\)$/.test(trimmed)) {
    return true;
  }
  return false;
}

export function stitchContinuationText(base = '', extra = '') {
  if (typeof base === 'function' || typeof base === 'symbol' || typeof extra === 'function' || typeof extra === 'symbol') return '';
  const left = base === null || base === undefined || typeof base === 'object' ? '' : String(base);
  const right = extra === null || extra === undefined || typeof extra === 'object' ? '' : String(extra);
  if (!right.trim()) return left;
  if (!left) return right;
  const cleanRight = right.replace(/^\s*(?:\.\.\.|…)\s*/, '');
  const maxOverlap = Math.min(120, left.length, cleanRight.length);
  for (let len = maxOverlap; len >= 16; len -= 1) {
    if (left.endsWith(cleanRight.slice(0, len))) {
      return left + cleanRight.slice(len);
    }
  }
  const needsGap = !/\s$/.test(left) && !/^[\s,.;:!?)\]}]/.test(cleanRight);
  return `${left}${needsGap ? '\n' : ''}${cleanRight}`;
}

export function parseDirectOllamaPullIntent(text = '') {
  if (text === null || text === undefined) return null;
  if (typeof text !== 'string' && typeof text !== 'number' && typeof text !== 'boolean') return null;
  const s = String(text || '').trim();
  if (!s) return null;
  try {
    if (shouldSkipOllamaPullFastPath(s)) return null;
  const preferredQuant = extractPreferredQuantFromText(s);
  const hasPullVerb = /(tải|download|pull|kéo|nạp|cài(?:\s+đặt)?|install|thêm)/i.test(s);
  const hasModelContext = Boolean(
    /(ollama|hf\.co\/|huggingface\.co\/|\.gguf\b|mô hình|model(?:\s+ai)?)/i.test(s) || preferredQuant
  );
  const hasExplicitOllamaPull = /\bollama\s+pull\s+/i.test(s);
  const hasExplicitHfUrl = /https?:\/\/(?:www\.)?huggingface\.co\/|\bhf\.co\//i.test(s);
  if (!hasExplicitOllamaPull && !(hasPullVerb && hasModelContext)) {
    return null;
  }
  // Never hijack multi-step coding/feature specifications unless the user explicitly passed a pull command or HF URL
  if (IMPLEMENTATION_SPEC_RE.test(s) && !hasExplicitHfUrl && !hasExplicitOllamaPull) {
    return null;
  }
  if (s.length > 360 && !hasExplicitHfUrl && !hasExplicitOllamaPull) {
    return null;
  }

  let rawRef = '';
  let isHuggingFace = false;
  let explicitTag = '';

  const hfUrlMatch = s.match(/https?:\/\/(?:www\.)?huggingface\.co\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)(?:\/(?:blob|tree|resolve)\/[^/\s]+\/([^\s?#]+)|[^\s?#]*)?(?:\?[^\s#]*)?(?:#[^\s]*)?/i);
  if (hfUrlMatch) {
    const repo = hfUrlMatch[1].replace(/\.git$/i, '');
    const subFile = hfUrlMatch[2] || '';
    const fileTag = subFile.match(/[-.]((?:UD-)?(?:I?Q\d[A-Za-z0-9_]*|MXFP4[A-Za-z0-9_]*))\.gguf$/i)?.[1] || '';
    const colonTag = s.match(/huggingface\.co\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+:([A-Za-z0-9._-]+)/i)?.[1] || '';
    explicitTag = fileTag || colonTag || preferredQuant;
    rawRef = explicitTag ? `hf.co/${repo}:${explicitTag}` : `hf.co/${repo}`;
    isHuggingFace = true;
  }

  if (!rawRef) {
    const hfShortMatch = s.match(/\bhf\.co\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)(?::([A-Za-z0-9._-]+))?/i);
    if (hfShortMatch) {
      explicitTag = hfShortMatch[2] || preferredQuant;
      rawRef = explicitTag ? `hf.co/${hfShortMatch[1]}:${explicitTag}` : `hf.co/${hfShortMatch[1]}`;
      isHuggingFace = true;
    }
  }

  if (!rawRef) {
    const repoRe = /(?:^|[\s(`"'])([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?::[A-Za-z0-9._-]+)?)/g;
    let m;
    while ((m = repoRe.exec(s)) !== null) {
      const cand = m[1];
      const prefixChar = s[m.index];
      if (prefixChar === '/' || cand.startsWith('.')) continue;
      if (KNOWN_CODE_FILE_EXT_RE.test(cand.split(':')[0])) continue;
      const [repoPart, tagPart = ''] = cand.split(':');
      if (/^\d+\/\d+$/.test(repoPart)) continue;
      const [ownerSeg, nameSeg] = repoPart.split('/');
      if (CODE_PATH_PREFIX_RE.test(ownerSeg) || CODE_PATH_PREFIX_RE.test(nameSeg)) continue;
      if (!HF_MODEL_HINT_RE.test(cand)) continue;
      explicitTag = tagPart || preferredQuant;
      rawRef = explicitTag && !tagPart ? `${repoPart}:${explicitTag}` : cand;
      isHuggingFace = true;
      break;
    }
  }

  if (!rawRef) {
    const cliMatch = s.match(/(?:ollama\s+pull|tải\s+model(?:\s+ollama)?|pull\s+model|tải\s+mô hình)\s+([a-z0-9][a-z0-9._:-]{1,90})/i);
    if (cliMatch) {
      const tok = cliMatch[1];
      if (!/^(này|đó|nào|về|giúp|cho|vào|ollama|với|trên|máy)$/i.test(tok) && /[:/_-]|^\w+\d/i.test(tok)) {
        rawRef = tok;
        isHuggingFace = /^hf\.co\//i.test(tok) || tok.includes('/');
        if (tok.includes(':')) explicitTag = tok.split(':').slice(1).join(':');
      }
    }
  }

  if (!rawRef && !/\b(?:dataset|modelfile|jsonl)\b/i.test(s)) {
    let clean = s
      .replace(/(?:UD[-_\s]+)?(?:I?Q\d[-_\s]+(?:K[-_\s]+)?(?:XL|L|M|S|NL|XXS|XS|0|1))|(?:MXFP4[-_\s]*MOE)|\b(?:BF16|F16|F32)\b/gi, ' ')
      .replace(/(?:cài(?:\s+đặt)?|install|tải(?:\s+về)?|download|pull|kéo|nạp|thêm)/gi, ' ')
      .replace(/(?:mô\s+hình\s+ai|model\s+ai|mô\s+hình|model|ollama|local\s+ai|gguf|\bai\b)/gi, ' ')
      .replace(/\b(?:hãy|giúp|giùm|anh|em|tôi|bạn|cho|vào|về|lên|trên|máy|của|bằng|phần|chat|khung|nhé|nha|đi|với|này|đó|nào|thử|xem|giờ|hộ|nhờ)\b/gi, ' ')
      .replace(/[^\p{L}\p{N}.:_-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean && (MODEL_FAMILY_HINT_RE.test(clean) || (preferredQuant && clean.length >= 2))) {
      return {
        matched: true,
        rawRef: preferredQuant ? `${clean} (${preferredQuant})` : clean,
        isHuggingFace: Boolean(preferredQuant || /\bgguf|unsloth|bartowski\b/i.test(s)),
        explicitTag: preferredQuant,
        needsSearch: true,
        searchQuery: clean,
        preferredQuant
      };
    }
  }

    if (!rawRef) return null;
    return { matched: true, rawRef, isHuggingFace, explicitTag };
  } catch (err) {
    return null;
  }
}
