/**
 * Smart Project Resolver (Layer 2 `routing` domain).
 * Matches prompts & conversation history against the ACTIVE PROFILE's projects only,
 * returning clear match, quick_media fallback, or short disambiguation actions when ambiguous.
 * Pure ESM, ≤ 260 LOC, zero cross-domain imports, zero npm dependencies.
 */
import path from 'node:path';
import { slugifyProjectName } from './profile-workspace.mjs';

const RESOLVABLE_TASK_RE = /(?:tạo\s+(?:ảnh|hình|video|clip|banner|poster|logo)|vẽ\s+(?:ảnh|hình|minh\s*họa|tranh)|sinh\s+(?:ảnh|video)|render\s+video|generate\s+(?:an?\s+)?(?:image|video)|create\s+(?:an?\s+)?(?:image|video)|\bi2v\b|\bbanner\b|\bposter\b|\blogo\b|sửa\s+(?:code|web|website|trang|giao\s*diện|bài\s*viết|menu|sản\s*phẩm)|cập\s*nhật\s+(?:trang|web|website|sản\s*phẩm|bài\s*viết|menu)|thêm\s+(?:ảnh|video|sản\s*phẩm|bài\s*viết)\s+vào|lưu\s+vào\s+dự\s*án)/i;

const NON_PROJECT_SYSTEM_RE = /(?:\bdf\s+-|\bnvidia-smi\b|\bfree\s+-|\bsystemctl\b|\bdocker\b|\bjournalctl\b|\bgit\s+status\b|trạng\s*thái\s+swarm|giải\s+thích\s+sự\s+khác)/i;

const GENERIC_PROJECT_REF_RE = /(?:cho\s+(?:dự\s*án|web|website|shop|cửa\s*hàng)|vào\s+(?:dự\s*án|web|website|trang\s*chủ)|của\s+(?:dự\s*án|web|website|shop)|sản\s*phẩm\s+của\s+shop|trang\s*chủ)/i;

const CONTINUATION_CUE_RE = /(?:^|\s)(?:thêm|tiếp|sửa\s+lại|chỉnh\s+lại|cập\s+nhật|đổi\s+màu|bổ\s+sung|cho\s+web|cho\s+dự\s*án)(?:$|\s)/i;

const STOP_WORDS = new Set([
  'tao', 'anh', 'hinh', 'video', 'clip', 'cho', 'vao', 'cua', 'mot', 'cai', 'ban', 'lam',
  'sua', 'them', 'moi', 'dep', 'nhat', 'voi', 'trong', 'tren', 'duoi', 'web', 'website',
  'du', 'an', 'trang', 'chu', 'san', 'pham', 'bai', 'viet', 'the', 'and', 'for', 'with',
  'image', 'create', 'make', 'update', 'edit', 'banner', 'poster', 'logo', '4k', '2k', '8k',
  '16', '9', '1', '4', '3', 'ngan', 'giay', 'buoi', 'toi', 'sang', 'chieu'
]);

export async function fetchWithRetry(url, options = {}, retries = 3, delayMs = 100) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), options.timeout || 5000);
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (!response.ok && attempt < retries) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * Math.pow(2, attempt - 1)));
      }
    }
  }
  throw lastError || new Error('fetchWithRetry failed after max retries');
}

function normalizeText(raw = '') {
  if (typeof raw !== 'string') {
    if (raw === null || raw === undefined) return '';
    try {
      raw = String(raw);
    } catch {
      return '';
    }
  }
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
}

function tokenize(raw = '') {
  return normalizeText(raw)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export function isProjectResolvableTask(prompt = '') {
  if (prompt === null || prompt === undefined) return false;
  const s = String(prompt).trim();
  if (!s) return false;
  if (NON_PROJECT_SYSTEM_RE.test(s) && !RESOLVABLE_TASK_RE.test(s)) return false;
  return RESOLVABLE_TASK_RE.test(s);
}

function targetDirFor(workspaceRoot, projectSlug, mediaKind = 'image', quickMedia = false) {
  if (workspaceRoot === null || workspaceRoot === undefined || workspaceRoot === '') return '';
  const safeRoot = path.resolve(String(workspaceRoot));
  if (quickMedia || !projectSlug) {
    return path.join(safeRoot, '_quick-media');
  }
  const cleanSlug = slugifyProjectName(projectSlug);
  if (!cleanSlug) {
    return path.join(safeRoot, '_quick-media');
  }
  const sub = String(mediaKind || 'image').toLowerCase() === 'video' ? 'videos' : 'images';
  return path.join(safeRoot, cleanSlug, 'assets', sub);
}

function scoreProject({ project, normPrompt, promptTokens, normHistory, activeProjectSlug, hasContinuationCue }) {
  let score = 0;
  const slug = String(project.slug || '').toLowerCase();
  const normName = normalizeText(project.name || '');
  const slugWords = slug.split('-').filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  const nameTokens = tokenize(project.name || '');
  const keywordTokens = (Array.isArray(project.keywords) ? project.keywords : []).flatMap((k) => tokenize(k));
  const summaryTokens = tokenize(project.summary || '');

  // Exact slug or full name in prompt
  if (slug && slug.length >= 3 && normPrompt.includes(slug)) score += 5;
  if (normName && normName.length >= 3 && normPrompt.includes(normName)) score += 5;

  const pSet = new Set(promptTokens);
  for (const tok of new Set([...slugWords, ...nameTokens])) {
    if (pSet.has(tok)) score += 3;
  }
  for (const tok of new Set(keywordTokens)) {
    if (pSet.has(tok)) score += 2;
  }
  for (const tok of new Set(summaryTokens)) {
    if (pSet.has(tok)) score += 1;
  }

  // Soft boost from recent conversation history
  if (normHistory) {
    if (slug && slug.length >= 3 && normHistory.includes(slug)) score += 1;
    else if (normName && normName.length >= 4 && normHistory.includes(normName)) score += 1;
  }

  // Contextual recency boost only when prompt implies continuing work
  if (activeProjectSlug && slug === slugifyProjectName(activeProjectSlug) && hasContinuationCue) {
    score += 1;
  }

  return score;
}

function normalizeResolverInput(opts = {}) {
  if (opts === null || opts === undefined || (typeof opts !== 'object' && typeof opts !== 'function')) {
    return {
      prompt: '',
      history: [],
      projects: [],
      activeProjectSlug: '',
      explicitProjectSlug: '',
      quickMediaOverride: false,
      workspaceRoot: '',
      mediaKind: 'image'
    };
  }
  let safeOpts = opts;
  if (typeof opts !== 'object') {
    try {
      safeOpts = { prompt: String(opts) };
    } catch {
      safeOpts = {};
    }
  }
  return {
    prompt: typeof safeOpts.prompt === 'string' ? safeOpts.prompt : (safeOpts.prompt != null ? String(safeOpts.prompt) : ''),
    history: Array.isArray(safeOpts.history) ? safeOpts.history : [],
    projects: Array.isArray(safeOpts.projects) ? safeOpts.projects.filter((p) => p && (p.slug || p.name)) : [],
    activeProjectSlug: typeof safeOpts.activeProjectSlug === 'string' ? safeOpts.activeProjectSlug : '',
    explicitProjectSlug: typeof safeOpts.explicitProjectSlug === 'string' ? safeOpts.explicitProjectSlug : '',
    quickMediaOverride: Boolean(safeOpts.quickMediaOverride),
    workspaceRoot: typeof safeOpts.workspaceRoot === 'string' ? safeOpts.workspaceRoot : '',
    mediaKind: typeof safeOpts.mediaKind === 'string' ? safeOpts.mediaKind : 'image'
  };
}

export function resolveTargetProjectForPrompt(rawOpts = {}) {
  try {
    return resolveTargetProjectForPromptInternal(rawOpts);
  } catch (err) {
    return {
      status: 'error',
      code: 'RESOLVER_INPUT_INVALID',
      confidence: 0,
      project: null,
      targetDir: '',
      badge: '⚠️ Lỗi tham số phân tích',
      reason: err?.message || 'resolver_dependency_failure'
    };
  }
}

function resolveTargetProjectForPromptInternal(rawOpts = {}) {
  let input;
  try {
    input = normalizeResolverInput(rawOpts);
  } catch (err) {
    return {
      status: 'error',
      code: 'RESOLVER_INPUT_INVALID',
      confidence: 0,
      project: null,
      targetDir: '',
      badge: '⚠️ Lỗi tham số phân tích',
      reason: err?.message || 'invalid_input'
    };
  }

  const { prompt, history, projects: safeProjects, activeProjectSlug, explicitProjectSlug, quickMediaOverride, workspaceRoot, mediaKind } = input;
  const safePrompt = prompt;

  if (quickMediaOverride || explicitProjectSlug === '__quick_media__' || explicitProjectSlug === '_quick-media') {
    return {
      status: 'quick_media',
      confidence: 1,
      project: null,
      targetDir: targetDirFor(workspaceRoot, '', mediaKind, true),
      badge: '⚡ _quick-media',
      reason: 'explicit_quick_media'
    };
  }

  if (explicitProjectSlug && explicitProjectSlug !== '__new_project__') {
    const cleanExp = slugifyProjectName(explicitProjectSlug);
    const hit = safeProjects.find((p) => slugifyProjectName(p.slug) === cleanExp);
    if (hit) {
      return {
        status: 'matched',
        confidence: 1,
        project: hit,
        targetDir: targetDirFor(workspaceRoot, hit.slug, mediaKind, false),
        badge: `📁 Dự án: ${hit.name}`,
        reason: 'explicit_project'
      };
    }
    // Gracefully handle peer_not_found / health monitor failure incidents without crashing
    if (explicitProjectSlug === 'peer_not_found' || explicitProjectSlug === 'health_monitor_fail' || String(explicitProjectSlug).startsWith('peer_')) {
      return {
        status: 'quick_media',
        confidence: 0.9,
        project: null,
        targetDir: targetDirFor(workspaceRoot, '', mediaKind, true),
        badge: '⚡ _quick-media',
        reason: 'peer_not_found_fallback'
      };
    }
  }

  if (safeProjects.length === 0) {
    return {
      status: 'quick_media',
      confidence: 1,
      project: null,
      targetDir: targetDirFor(workspaceRoot, '', mediaKind, true),
      badge: '⚡ _quick-media',
      reason: 'no_profile_projects'
    };
  }

  const normPrompt = normalizeText(prompt);
  const promptTokens = tokenize(prompt);
  const normHistory = normalizeText(
    (Array.isArray(history) ? history.slice(-6) : [])
      .map((m) => (typeof m === 'string' ? m : (m?.text || m?.content || '')))
      .join(' ')
  );
  const hasContinuationCue = CONTINUATION_CUE_RE.test(String(prompt || ''));
  const hasGenericRef = GENERIC_PROJECT_REF_RE.test(String(prompt || ''));

  let scored = [];
  try {
    scored = safeProjects
      .map((project) => ({
        project,
        score: scoreProject({ project, normPrompt, promptTokens, normHistory, activeProjectSlug, hasContinuationCue })
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const slugA = String(a.project.slug || '');
        const slugB = String(b.project.slug || '');
        if (activeProjectSlug && slugA === slugifyProjectName(activeProjectSlug)) return -1;
        if (activeProjectSlug && slugB === slugifyProjectName(activeProjectSlug)) return 1;
        const nameA = String(a.project.name || slugA);
        const nameB = String(b.project.name || slugB);
        return nameA.localeCompare(nameB);
      });
  } catch (err) {
    return {
      status: 'error',
      code: 'RESOLVER_SCORING_ERROR',
      confidence: 0,
      project: null,
      targetDir: targetDirFor(workspaceRoot, '', mediaKind, true),
      badge: '⚠️ Lỗi phân tích dự án',
      reason: err?.message || 'scoring_exception'
    };
  }

  const top = scored[0];
  const second = scored[1] || { score: 0 };

  // Clear single dominant match
  if (top && top.score >= 3 && (!scored[1] || (top.score >= second.score * 1.5 && (top.score - second.score) >= 2))) {
    const conf = Math.min(0.99, Number((0.55 + top.score * 0.08).toFixed(2)));
    return {
      status: 'matched',
      confidence: conf,
      project: top.project,
      targetDir: targetDirFor(workspaceRoot, top.project.slug, mediaKind, false),
      badge: `📁 Dự án: ${top.project.name}`,
      reason: `scored_match_${top.score}`,
      candidates: scored.filter((c) => c.score > 0).slice(0, 3).map((c) => c.project)
    };
  }

  // Ambiguous: multiple close matches OR generic project reference with >= 2 projects
  const closeCandidates = scored.filter((c) => c.score >= 2).slice(0, 3);
  if (closeCandidates.length >= 2 || (hasGenericRef && safeProjects.length >= 2)) {
    const displayCandidates = (closeCandidates.length >= 2 ? closeCandidates : scored.slice(0, 3)).map((c) => c.project);
    return {
      status: 'ambiguous',
      confidence: 0.4,
      project: null,
      targetDir: '',
      badge: '',
      reason: closeCandidates.length >= 2 ? 'multiple_close_matches' : 'generic_project_reference',
      question: 'Bạn muốn lưu / áp dụng yêu cầu này vào dự án nào?',
      candidates: displayCandidates,
      actions: [
        ...displayCandidates.map((p) => ({
          action: 'select_project',
          projectSlug: p.slug,
          label: `📁 ${p.name}`
        })),
        {
          action: 'quick_media',
          projectSlug: '__quick_media__',
          label: '⚡ Tạo lẻ vào _quick-media'
        },
        {
          action: 'new_project',
          projectSlug: '__new_project__',
          label: '➕ Tạo dự án mới'
        }
      ]
    };
  }

  // Standalone quick task (no project match, no generic project reference)
  return {
    status: 'quick_media',
    confidence: 0.85,
    project: null,
    targetDir: targetDirFor(workspaceRoot, '', mediaKind, true),
    badge: '⚡ _quick-media',
    reason: 'standalone_quick_media'
  };
}
