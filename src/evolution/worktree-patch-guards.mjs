import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateChangedFilesPolicy,
  isDomainModulePath,
  normalizeRepoPath
} from './tier-policy.mjs';
import { validateNewModuleFilePolicy } from './evolve-quality-guards.mjs';

const EXTENSION_FALLBACKS = ['.mjs', '.js', '.cjs', '/index.mjs', '/index.js'];

function stripCommentsPreservingStrings(source = '') {
  const text = String(source || '');
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = text[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += text[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && text[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

export function scanRelativeImportSpecifiers(sourceText = '') {
  const cleaned = stripCommentsPreservingStrings(sourceText);
  const specs = new Set();
  const patterns = [
    /(?:^|[\s;])(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/g,
    /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g
  ];
  for (const rx of patterns) {
    let m;
    while ((m = rx.exec(cleaned)) !== null) {
      const cleanSpec = String(m[1] || '').split(/[?#]/)[0].trim();
      if (cleanSpec) specs.add(cleanSpec);
    }
  }
  return [...specs];
}

function resolveCandidateExists(baseAbs, spec) {
  const rawTarget = path.resolve(baseAbs, spec);
  if (fs.existsSync(rawTarget)) {
    try {
      if (fs.statSync(rawTarget).isFile()) return true;
    } catch {}
  }
  const hasExt = path.extname(spec).length > 0;
  if (!hasExt) {
    for (const ext of EXTENSION_FALLBACKS) {
      const cand = `${rawTarget}${ext}`;
      if (fs.existsSync(cand)) {
        try {
          if (fs.statSync(cand).isFile()) return true;
        } catch {}
      }
    }
  }
  return false;
}

export function precheckTestRelativeImports({
  worktreeDir = process.cwd(),
  testRelPath = '',
  sourceText = null
} = {}) {
  const root = path.resolve(worktreeDir || process.cwd());
  const rel = normalizeRepoPath(testRelPath);
  const fullPath = path.resolve(root, rel);
  let text = sourceText;
  if (text === null || text === undefined) {
    if (!fs.existsSync(fullPath)) {
      const errMsg = `Pre-check import FAIL: không tìm thấy file "${rel}" trong worktree.`;
      return {
        ok: false,
        testRelPath: rel,
        checkedCount: 0,
        missing: [{ specifier: rel, resolvedRelPath: rel, resolvedAbsPath: fullPath }],
        error: errMsg
      };
    }
    text = fs.readFileSync(fullPath, 'utf8');
  }

  const specs = scanRelativeImportSpecifiers(String(text || ''));
  const baseDir = path.dirname(fullPath);
  const missing = [];

  for (const spec of specs) {
    if (!resolveCandidateExists(baseDir, spec)) {
      const resolvedAbsPath = path.resolve(baseDir, spec);
      const resolvedRelPath = path.relative(root, resolvedAbsPath).replace(/\\/g, '/');
      missing.push({ specifier: spec, resolvedRelPath, resolvedAbsPath });
    }
  }

  if (missing.length === 0) {
    return {
      ok: true,
      testRelPath: rel,
      checkedCount: specs.length,
      missing: [],
      error: ''
    };
  }

  const detail = missing
    .map((m) => `${m.specifier} (-> ${m.resolvedRelPath})`)
    .join(', ');
  const error = `Pre-check import FAIL (${rel}): import file không tồn tại trong worktree: ${detail}. Hãy tạo module đích bằng newFiles hoặc sửa lại đường dẫn import trước khi chạy node --test.`;

  return {
    ok: false,
    testRelPath: rel,
    checkedCount: specs.length,
    missing,
    error
  };
}

function getDomainRootForPath(cleanRel) {
  const parts = String(cleanRel || '').split('/');
  if (parts.length < 2) return '';
  if (parts[0] === 'hub' || parts[0] === 'ledger') return parts[0];
  if (parts[0] === 'src' && parts.length >= 3) return `src/${parts[1]}`;
  return '';
}

function detectDeepImportsInContent(root, cleanRel, content) {
  const sourceDomain = getDomainRootForPath(cleanRel);
  const baseDir = path.dirname(path.resolve(root, cleanRel));
  const violations = [];
  for (const spec of scanRelativeImportSpecifiers(content)) {
    const absTarget = path.resolve(baseDir, spec);
    const relTarget = normalizeRepoPath(path.relative(root, absTarget));
    if (!relTarget || relTarget.startsWith('..')) continue;
    const targetDomain = getDomainRootForPath(relTarget);
    if (!targetDomain || targetDomain === sourceDomain) continue;
    const barrelRel = `${targetDomain}/index.mjs`;
    if (fs.existsSync(path.join(root, barrelRel))) {
      const bare = relTarget.replace(/\.mjs$/i, '');
      if (relTarget !== barrelRel && `${bare}/index.mjs` !== barrelRel) {
        violations.push(`${spec} -> ${relTarget} (dùng ${barrelRel})`);
      }
    }
  }
  return violations;
}

export function validateNewWorktreeFile({
  worktreeDir = process.cwd(),
  relPath = '',
  content = '',
  maxLoc = 400,
  actor = 'local-ai'
} = {}) {
  const root = path.resolve(worktreeDir || process.cwd());
  const raw = String(relPath || '').replace(/\\/g, '/').trim();
  if (!raw || raw.includes('..')) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      reason: `Đường dẫn file mới không hợp lệ: ${relPath}`
    };
  }
  const clean = normalizeRepoPath(raw);
  if (!clean || clean.includes('..')) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      reason: `Đường dẫn file mới không hợp lệ: ${relPath}`
    };
  }

  const policy = evaluateChangedFilesPolicy([clean], { actor });
  if (!policy.allowed || policy.decision === 'BLOCK_LAYER1') {
    return {
      ok: false,
      code: 'BLOCKED_LAYER1',
      tier: policy.tier,
      reason: `File được bảo vệ (Layer 1), AI tự sửa không được phép tạo/ghi đè: ${clean} (${policy.reason})`
    };
  }

  const baseCheck = validateNewModuleFilePolicy(clean, content, { maxLoc });
  if (!baseCheck.ok) {
    return {
      ok: false,
      code: /400 LOC|giới hạn/i.test(baseCheck.reason) ? 'LOC_LIMIT' : 'TIER_POLICY',
      reason: baseCheck.reason
    };
  }

  const fullPath = path.resolve(root, clean);
  if (!fullPath.startsWith(root + path.sep)) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      reason: `Đường dẫn vượt ngoài worktree: ${clean}`
    };
  }
  if (fs.existsSync(fullPath)) {
    return {
      ok: false,
      code: 'FILE_EXISTS',
      reason: `File đã tồn tại, hãy dùng edits (find/replace) thay vì newFiles: ${clean}`
    };
  }

  let barrelPath = '';
  const hasBoundaryScript = fs.existsSync(path.join(root, 'scripts', 'check-boundaries.mjs'));
  if (isDomainModulePath(clean) && hasBoundaryScript) {
    const domainRoot = getDomainRootForPath(clean);
    if (domainRoot) {
      barrelPath = `${domainRoot}/index.mjs`;
      if (clean !== barrelPath && !fs.existsSync(path.join(root, barrelPath))) {
        return {
          ok: false,
          code: 'BARREL_OR_DEEP_IMPORT',
          reason: `Thiếu barrel entrypoint "${barrelPath}" cho module domain mới: ${clean}`
        };
      }
    }
    const deep = detectDeepImportsInContent(root, clean, content);
    if (deep.length > 0) {
      return {
        ok: false,
        code: 'BARREL_OR_DEEP_IMPORT',
        reason: `File mới vi phạm ranh giới deep-import: ${deep.join(', ')}`
      };
    }
  }

  return {
    ok: true,
    clean,
    lines: baseCheck.lines,
    tier: policy.tier,
    barrelPath
  };
}

export function classifyPatchFailureReason({
  stage = 'edit',
  path: filePath = '',
  error = '',
  reason = '',
  code = ''
} = {}) {
  const detail = String(error || reason || '').trim() || 'Không rõ nguyên nhân.';
  const codeUp = String(code || '').trim().toUpperCase();
  let category = 'OTHER';

  if (
    codeUp === 'BLOCKED_LAYER1'
    || codeUp === 'LOC_LIMIT'
    || codeUp === 'TIER_POLICY'
    || codeUp === 'BARREL_OR_DEEP_IMPORT'
    || /(bảo vệ|layer 1|layer 2\/3|400 loc|deep-import|barrel|protected|policy)/i.test(detail)
  ) {
    category = 'LAYER1_OR_GUARD_BLOCKED';
  } else if (
    /(pre-check import|import file không tồn tại|err_module_not_found|cannot find module)/i.test(detail)
  ) {
    category = 'MISSING_IMPORT_MODULE';
  } else if (
    /(không tìm thấy đoạn mã gốc|không khớp chính xác|anchor)/i.test(detail)
  ) {
    category = 'ANCHOR_MISMATCH';
  } else if (
    /(không tìm thấy file|enoent|file không tồn tại)/i.test(detail)
  ) {
    category = 'MISSING_TARGET_FILE';
  } else if (
    codeUp === 'INVALID_PATH'
    || codeUp === 'FILE_EXISTS'
    || /(thiếu trường find|thiếu nội dung|đã tồn tại|đường dẫn.*không hợp lệ|invalid)/i.test(detail)
  ) {
    category = 'INVALID_EDIT_SCHEMA';
  }

  return {
    stage: String(stage || 'edit'),
    path: String(filePath || '').trim(),
    category,
    detail
  };
}

const CATEGORY_LABELS_VI = Object.freeze({
  ANCHOR_MISMATCH: 'lệch anchor',
  LAYER1_OR_GUARD_BLOCKED: 'bị guard/tier chặn',
  MISSING_IMPORT_MODULE: 'thiếu module import',
  MISSING_TARGET_FILE: 'thiếu file đích',
  INVALID_EDIT_SCHEMA: 'schema edit không hợp lệ',
  OTHER: 'lỗi khác'
});

export function formatZeroAppliedEditsReport(failures = []) {
  const list = Array.isArray(failures) ? failures.filter(Boolean) : [];
  if (list.length === 0) {
    return {
      error: 'Không áp dụng được đoạn edit nào (AI không trả về thao tác tạo/sửa hợp lệ nào).',
      logs: ['⚠️ Không có edit/newFile/regressionTest hợp lệ nào được áp dụng.'],
      summaryByCategory: {}
    };
  }

  const summaryByCategory = {};
  const logs = [];
  for (const raw of list) {
    const item = raw?.category
      ? raw
      : classifyPatchFailureReason(raw);
    summaryByCategory[item.category] = (summaryByCategory[item.category] || 0) + 1;
    const where = item.path ? `${item.stage} (${item.path})` : item.stage;
    const label = CATEGORY_LABELS_VI[item.category] || CATEGORY_LABELS_VI.OTHER;
    logs.push(`- [${label}] ${where}: ${item.detail}`);
  }

  const summaryParts = Object.entries(summaryByCategory).map(
    ([cat, count]) => `${CATEGORY_LABELS_VI[cat] || cat}: ${count}`
  );
  const error = `Không áp dụng được đoạn edit nào — ${summaryParts.join(', ')}.`;
  return { error, logs, summaryByCategory };
}
