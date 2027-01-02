/**
 * Isolated `custom-modules/` user extension workspace.
 * User prompts/tasks/skills/optimizations live ONLY inside `custom-modules/`
 * and never overwrite core TunLink source files.
 * Source Evolution (mutating TunLink core) requires `owner_dev_mode: true`,
 * while Layer 1 Frozen Kernel files remain blocked unconditionally.
 */
import fs from 'node:fs';
import path from 'node:path';
import { classifyFileTier, normalizeRepoPath } from './tier-policy.mjs';
import { buildContributorAiReviewDirective, CONTRIBUTOR_REVIEW_ENDPOINT } from './contributor-review-queue.mjs';

export const CUSTOM_MODULES_DIR_NAME = 'custom-modules';
export const VALID_CUSTOM_MODULE_KINDS = Object.freeze(['prompt', 'task', 'skill', 'optimization']);

const MODULE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

function makeAccessError(message, code, statusCode = 403) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function isSafeRelativeEntry(entry) {
  const raw = String(entry || '').trim();
  if (!raw) return true;
  if (path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw)) return false;
  const parts = raw.replace(/\\/g, '/').split('/');
  return !parts.some((p) => p === '..' || p === '');
}

export function validateCustomModuleManifest(raw = {}) {
  const errors = [];
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = String(src.id || '').trim();
  const name = String(src.name || '').trim().slice(0, 80);
  const version = String(src.version || '1.0.0').trim().slice(0, 32);
  const kind = String(src.kind || 'prompt').trim().toLowerCase();
  const description = String(src.description || '').trim().slice(0, 400);
  const entry = String(src.entry || '').trim();

  if (!MODULE_ID_RE.test(id)) {
    errors.push('id phải từ 2-40 ký tự (a-z, 0-9, -, _), bắt đầu bằng chữ hoặc số');
  }
  if (!name) errors.push('name không được để trống');
  if (!VALID_CUSTOM_MODULE_KINDS.includes(kind)) {
    errors.push(`kind không hợp lệ (${VALID_CUSTOM_MODULE_KINDS.join('|')})`);
  }
  if (!isSafeRelativeEntry(entry)) {
    errors.push('entry phải là đường dẫn tương đối hợp lệ bên trong module');
  }

  return {
    ok: errors.length === 0,
    manifest: {
      id,
      name,
      version: version || '1.0.0',
      kind,
      enabled: src.enabled === true,
      description,
      ...(entry ? { entry: entry.replace(/\\/g, '/') } : {}),
      ...(src.prompt ? { prompt: String(src.prompt).slice(0, 8000) } : {})
    },
    errors
  };
}

export function assertInsideCustomModulesDir(customModulesDir, targetPath) {
  const baseAbs = path.resolve(String(customModulesDir || CUSTOM_MODULES_DIR_NAME));
  const rawTarget = String(targetPath || '');
  const targetAbs = path.resolve(baseAbs, rawTarget);
  const rel = path.relative(baseAbs, targetAbs);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || (rawTarget.includes('..') && (rel === '' || rel.startsWith('..')))) {
    throw makeAccessError(
      `Từ chối ghi ngoài vùng cách ly ${CUSTOM_MODULES_DIR_NAME}/`,
      'CUSTOM_MODULE_PATH_ESCAPE',
      403
    );
  }
  return targetAbs;
}

export function evaluateEvolutionWriteAccess(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const targetPath = opts.targetPath || '';
  const ownerDevMode = Boolean(opts.ownerDevMode);
  const repoRoot = opts.repoRoot || process.cwd();
  const contributor = opts.contributor || 'contributor';
  const raw = String(targetPath || '').trim();
  const norm = path.isAbsolute(raw)
    ? normalizeRepoPath(path.relative(path.resolve(repoRoot), raw))
    : normalizeRepoPath(raw);

  if (!norm || norm.startsWith('..')) {
    return { allowed: false, code: 'CUSTOM_MODULE_PATH_ESCAPE', statusCode: 403, reason: 'Đường dẫn nằm ngoài repo' };
  }
  if (norm === CUSTOM_MODULES_DIR_NAME || norm.startsWith(`${CUSTOM_MODULES_DIR_NAME}/`)) {
    return { allowed: true, scope: 'custom_module', path: norm };
  }
  const tierInfo = classifyFileTier(norm);
  if (tierInfo && tierInfo.tier === 1) {
    const reason = 'Layer 1 Frozen Kernel bị khóa tuyệt đối với tự tiến hóa (chỉ Chủ sở hữu TungStalker duyệt thủ công)';
    return {
      allowed: false,
      code: 'FROZEN_KERNEL_BLOCKED',
      statusCode: 403,
      reason,
      ...(!ownerDevMode ? {
        requireContributorAiAggregation: true,
        reviewEndpoint: CONTRIBUTOR_REVIEW_ENDPOINT,
        aiReviewDirective: buildContributorAiReviewDirective({ contributor, files: [norm], reason })
      } : {})
    };
  }
  if (!ownerDevMode) {
    const reason = 'Source Evolution cần bật owner_dev_mode: true (chỉ Chủ sở hữu TungStalker mới sửa core; contributor phải giao AI tổng hợp gửi review)';
    return {
      allowed: false,
      code: 'SOURCE_EVOLUTION_OWNER_ONLY',
      statusCode: 403,
      reason,
      requireContributorAiAggregation: true,
      reviewEndpoint: CONTRIBUTOR_REVIEW_ENDPOINT,
      aiReviewDirective: buildContributorAiReviewDirective({ contributor, files: [norm], reason })
    };
  }
  return { allowed: true, scope: 'source_evolution', path: norm };
}

export class CustomModuleManager {
  constructor({ repoRoot = process.cwd(), customModulesDir = '' } = {}) {
    this.repoRoot = path.resolve(repoRoot || process.cwd());
    this.customModulesDir = customModulesDir
      ? path.resolve(customModulesDir)
      : path.join(this.repoRoot, CUSTOM_MODULES_DIR_NAME);
  }

  _ensureDir() {
    fs.mkdirSync(this.customModulesDir, { recursive: true });
  }

  listModules() {
    this._ensureDir();
    const modules = [];
    const invalid = [];
    let entries = [];
    try {
      entries = fs.readdirSync(this.customModulesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return { dir: this.customModulesDir, modules, invalid };
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const manifestPath = path.join(this.customModulesDir, ent.name, 'module.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const checked = validateCustomModuleManifest({ ...parsed, id: parsed?.id || ent.name });
        if (checked.ok) modules.push(checked.manifest);
        else invalid.push({ id: ent.name, errors: checked.errors });
      } catch (err) {
        invalid.push({ id: ent.name, errors: [err.message || 'JSON không hợp lệ'] });
      }
    }
    return { dir: this.customModulesDir, modules, invalid };
  }

  saveModule(input = {}) {
    this._ensureDir();
    const checked = validateCustomModuleManifest(input);
    if (!checked.ok) {
      throw makeAccessError(checked.errors.join('; '), 'INVALID_MODULE_MANIFEST', 400);
    }
    const modDir = assertInsideCustomModulesDir(this.customModulesDir, checked.manifest.id);
    fs.mkdirSync(modDir, { recursive: true });

    const manifestPath = assertInsideCustomModulesDir(this.customModulesDir, path.join(checked.manifest.id, 'module.json'));
    const entryName = checked.manifest.entry;
    if (entryName && input.content !== undefined) {
      const entryPath = assertInsideCustomModulesDir(modDir, entryName);
      fs.mkdirSync(path.dirname(entryPath), { recursive: true });
      fs.writeFileSync(entryPath, String(input.content), 'utf8');
    }

    const updated = { ...checked.manifest, updated_at: new Date().toISOString() };
    fs.writeFileSync(manifestPath, JSON.stringify(updated, null, 2), 'utf8');
    return { ok: true, module: updated };
  }

  toggleModule(id, enabled) {
    const cleanId = String(id || '').trim();
    if (!cleanId || !MODULE_ID_RE.test(cleanId)) {
      throw makeAccessError('id module không hợp lệ', 'INVALID_MODULE_ID', 400);
    }
    if (typeof enabled !== 'boolean') {
      throw makeAccessError('enabled phải là boolean', 'INVALID_INPUT', 400);
    }
    let manifestPath;
    try {
      manifestPath = assertInsideCustomModulesDir(this.customModulesDir, path.join(cleanId, 'module.json'));
    } catch (err) {
      throw makeAccessError('id module không hợp lệ', 'INVALID_MODULE_ID', 400);
    }
    if (!fs.existsSync(manifestPath)) {
      throw makeAccessError(`Không tìm thấy module ${cleanId}`, 'MODULE_NOT_FOUND', 404);
    }
    const cur = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const next = { ...cur, enabled: Boolean(enabled), updated_at: new Date().toISOString() };
    fs.writeFileSync(manifestPath, JSON.stringify(next, null, 2), 'utf8');
    return { ok: true, module: next };
  }

  deleteModule(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId || !MODULE_ID_RE.test(cleanId)) {
      throw makeAccessError('id module không hợp lệ', 'INVALID_MODULE_ID', 400);
    }
    let modDir;
    try {
      modDir = assertInsideCustomModulesDir(this.customModulesDir, cleanId);
    } catch (err) {
      throw makeAccessError('id module không hợp lệ', 'INVALID_MODULE_ID', 400);
    }
    if (!fs.existsSync(modDir)) {
      throw makeAccessError(`Không tìm thấy module ${cleanId}`, 'MODULE_NOT_FOUND', 404);
    }
    fs.rmSync(modDir, { recursive: true, force: true });
    return { ok: true, id: cleanId };
  }
}
