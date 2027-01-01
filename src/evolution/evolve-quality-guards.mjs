const FILLER_WORDS = new Set([
  'implement', 'resilient', 'robust', 'improved', 'improve', 'enhance',
  'add', 'fix', 'update', 'refactor', 'ensure', 'with', 'and', 'for',
  'the', 'into', 'from', 'that', 'this', 'missing',
  'khắc', 'phục', 'lỗi', 'cải', 'tiến', 'tối', 'cho', 'của', 'các',
  'trong', 'với', 'khi', 'tại', 'cần'
]);

const JS_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await',
  'new', 'function', 'class', 'import', 'export', 'delete', 'void',
  'throw', 'case', 'try', 'else', 'super', 'this', 'yield', 'async',
  'do', 'of', 'in', 'instanceof', 'default', 'get', 'set'
]);

const JS_GLOBALS = new Set([
  'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'Promise', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'URL', 'URLSearchParams', 'AbortController', 'AbortSignal',
  'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number', 'Boolean',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'RegExp', 'Symbol', 'BigInt', 'Buffer',
  'console', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'atob', 'btoa', 'structuredClone', 'queueMicrotask',
  'requestAnimationFrame', 'cancelAnimationFrame',
  'alert', 'confirm', 'prompt', 'document', 'window', 'navigator', 'location',
  'localStorage', 'sessionStorage', 'FormData', 'Headers', 'Request', 'Response',
  'Blob', 'File', 'FileReader', 'WebSocket', 'EventSource', 'CustomEvent', 'Event',
  'Intl', 'Reflect', 'Proxy', 'Uint8Array', 'Int32Array', 'Float64Array',
  'TextEncoder', 'TextDecoder', 'crypto', 'performance', 'require', 'process',
  'describe', 'it', 'test', 'before', 'after', 'beforeEach', 'afterEach', 'assert'
]);

const NEW_MODULE_ALLOWED_RE = /^(?:src\/(?:evolution|routing|runtime|routes|orchestrator|engines)\/[a-z0-9._/-]+\.mjs|public\/[a-z0-9._/-]+\.js)$/i;

export function normalizeProposalTitle(title) {
  return String(title || '')
    .replace(/^(?:Khắc phục lỗi:\s*)+/i, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function extractTopicTokens(title) {
  const norm = normalizeProposalTitle(title);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter((tok) => tok.length >= 3 && !FILLER_WORDS.has(tok));
}

export function isSemanticallyDuplicateProposal(candidateTitle, settledTitles = []) {
  const candNorm = normalizeProposalTitle(candidateTitle);
  if (!candNorm) return false;
  const candTokens = new Set(extractTopicTokens(candidateTitle));

  for (const settled of settledTitles) {
    const settledNorm = normalizeProposalTitle(settled);
    if (!settledNorm) continue;
    if (candNorm === settledNorm) return true;
    const sTokens = new Set(extractTopicTokens(settled));
    if (candTokens.size >= 2 && sTokens.size >= 2) {
      let inter = 0;
      for (const tok of candTokens) {
        if (sTokens.has(tok)) inter += 1;
      }
      if (inter / Math.max(candTokens.size, sTokens.size) >= 0.5 || (candTokens.size >= 2 && inter >= Math.min(2, candTokens.size))) return true;
    }
  }
  return false;
}

export function filterAndDedupRoadmapProposals(candidates = [], settledProposals = []) {
  const settledTitles = (Array.isArray(settledProposals) ? settledProposals : [])
    .filter((e) => e?.status === 'done' || e?.status === 'failed')
    .map((e) => String(e.title || ''))
    .filter(Boolean);
  const seenTitles = [...settledTitles];
  const accepted = [];
  const rejected = [];

  for (const p of (Array.isArray(candidates) ? candidates : [])) {
    if (!p?.title || isSemanticallyDuplicateProposal(p.title, seenTitles)) {
      rejected.push(p);
      continue;
    }
    accepted.push(p);
    seenTitles.push(p.title);
  }
  return { accepted, rejected };
}

function stripCommentsAndStrings(src) {
  const text = String(src || '');
  // Replace comments and quoted literals with spaces so line structure stays clean.
  return text.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g,
    (match) => (match.startsWith('//') ? '' : '""')
  );
}

function collectBareCalls(cleanedSrc) {
  const calls = new Set();
  const re = /(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(cleanedSrc)) !== null) {
    const name = m[2];
    if (JS_KEYWORDS.has(name) || JS_GLOBALS.has(name)) continue;
    calls.add(name);
  }
  return calls;
}

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isIdentifierDeclared(name, declSource) {
  const esc = escapeRegExp(name);
  const patterns = [
    new RegExp(`\\bfunction\\s+${esc}\\s*\\(`),
    new RegExp(`\\b(?:const|let|var)\\s+${esc}\\b`),
    new RegExp(`\\b(?:const|let|var)\\s*\\{[^}]*\\b${esc}\\b[^}]*\\}`),
    new RegExp(`\\bclass\\s+${esc}\\b`),
    new RegExp(`\\bimport\\b[^;\\n]*\\b${esc}\\b`),
    new RegExp(`\\b(?:window|globalThis|self)\\.${esc}\\s*=`),
    new RegExp(`(?:^|[,{\\s])${esc}\\s*(?:\\([^)]*\\)\\s*\\{|:\\s*(?:async\\s+)?function)`),
    new RegExp(`\\b${esc}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>`),
    new RegExp(`\\([^)\\n]*\\b${esc}\\b[^)\\n]*\\)\\s*(?:=>|\\{)`)
  ];
  return patterns.some((rx) => rx.test(declSource));
}

export function findUndefinedAddedCallsInDiff(beforeSource = '', afterSource = '', { siblingSources = [] } = {}) {
  const cleanBefore = stripCommentsAndStrings(beforeSource);
  const cleanAfter = stripCommentsAndStrings(afterSource);
  const beforeCalls = collectBareCalls(cleanBefore);
  const afterCalls = collectBareCalls(cleanAfter);
  const combinedDeclSource = [cleanAfter, ...siblingSources.map((s) => stripCommentsAndStrings(s))].join('\n');

  const missing = [];
  for (const name of afterCalls) {
    if (beforeCalls.has(name)) continue;
    if (isIdentifierDeclared(name, combinedDeclSource)) continue;
    missing.push(name);
  }
  return missing.sort();
}

export function validateNewModuleFilePolicy(relPath, content, { maxLoc = 400 } = {}) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean || clean.includes('..')) {
    return { ok: false, reason: `Đường dẫn file mới không hợp lệ: ${relPath}` };
  }
  if (!NEW_MODULE_ALLOWED_RE.test(clean)) {
    return { ok: false, reason: `Chỉ cho phép tạo file mới ở Layer 2/3 (src/{evolution,routing,runtime,routes,orchestrator,engines}/*.mjs hoặc public/*.js): ${clean}` };
  }
  const text = String(content || '');
  if (text.trim().length < 10) {
    return { ok: false, reason: `Nội dung file mới quá ngắn hoặc trống: ${clean}` };
  }
  const lines = text.split('\n').length;
  if (lines > maxLoc) {
    return { ok: false, reason: `File mới vượt quá giới hạn ${maxLoc} LOC (${lines} dòng): ${clean}` };
  }
  return { ok: true, clean, lines };
}
