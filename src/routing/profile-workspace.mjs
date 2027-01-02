/**
 * Profile Identity & Isolated Single-Root Workspace helpers (Layer 2 `routing` domain).
 * Pure ESM, ≤ 320 LOC, zero cross-domain imports, zero npm dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_PROFILE_IDENTITY = Object.freeze({
  displayName: '',
  role: '',
  preferences: ''
});

const PROFILE_SAFE_RE = /[^a-z0-9._-]/g;

export function sanitizeProfileIdForPath(profileId = 'default') {
  return String(profileId || 'default').trim().toLowerCase().replace(PROFILE_SAFE_RE, '').slice(0, 48) || 'default';
}

export function slugifyProjectName(raw = '') {
  const s = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return s || 'project';
}

export function diagnosePeerHealerHealth({ status = 'ok', latencyMs = 0, error = null } = {}) {
  const lat = Number(latencyMs) || 0;
  const errMsg = error ? String(error.message || error) : '';
  const isPeerNotFound = errMsg.includes('peer_not_found');

  if (isPeerNotFound) {
    return {
      healthy: true,
      code: 'OK',
      message: 'Peer not found (graceful)',
      timestamp: new Date().toISOString()
    };
  }

  if (status === 'HEALTH_MONITOR_FAIL' || lat > 5000 || (error && errMsg && errMsg !== 'Network interruption')) {
    return {
      healthy: false,
      code: 'HEALTH_MONITOR_FAIL',
      message: error ? String(error) : `Peer healer health monitor failed with latency ${lat}ms`,
      timestamp: new Date().toISOString()
    };
  }
  return {
    healthy: true,
    code: 'OK',
    message: 'Peer healer status normal',
    timestamp: new Date().toISOString()
  };
}

export function defaultWorkspaceRootForProfile(profileId = 'default', dataDir = '') {
  if (profileId === null || profileId === undefined || (typeof profileId !== 'string' && typeof profileId !== 'number')) {
    return path.resolve(dataDir ? String(dataDir) : path.resolve(process.cwd(), 'data'), 'profiles', 'default', 'projects');
  }
  const rawIdStr = String(profileId || '').trim();
  if (rawIdStr.includes('..') || rawIdStr.includes('/') || rawIdStr.includes('\\')) {
    throw new Error('Path traversal detected in profileId');
  }
  const safeId = sanitizeProfileIdForPath(rawIdStr);
  const baseData = dataDir ? path.resolve(String(dataDir)) : path.resolve(process.cwd(), 'data');
  const resolvedRoot = path.join(baseData, 'profiles', safeId, 'projects');
  const resolvedBase = path.resolve(baseData);
  const rel = path.relative(resolvedBase, resolvedRoot);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Workspace path traversal violation');
  }
  return resolvedRoot;
}

export function normalizeProfileIdentity(raw = {}, fallback = DEFAULT_PROFILE_IDENTITY) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_PROFILE_IDENTITY;
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    displayName: src.displayName !== undefined ? String(src.displayName || '').trim().slice(0, 80) : String(base.displayName || '').trim(),
    role: src.role !== undefined ? String(src.role || '').trim().slice(0, 80) : String(base.role || '').trim(),
    preferences: src.preferences !== undefined ? String(src.preferences || '').trim().slice(0, 400) : String(base.preferences || '').trim()
  };
}

function normalizeRecentProjects(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const slug = slugifyProjectName(item.slug || item.id || item.name || '');
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({
      slug,
      name: String(item.name || slug).trim().slice(0, 120),
      path: String(item.path || '').trim(),
      updatedAt: item.updatedAt ? String(item.updatedAt) : new Date().toISOString()
    });
    if (out.length >= 20) break;
  }
  return out;
}

export function normalizeProfileWorkspace(raw = {}, { profileId = 'default', dataDir = '', fallback = null } = {}) {
  if (!profileId || (typeof profileId !== 'string' && typeof profileId !== 'number')) {
    return {
      error: 'Invalid or missing profile ID',
      workspaceRoot: null,
      activeProjectSlug: null,
      recentProjects: []
    };
  }
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  const rawRoot = src.workspaceRoot !== undefined
    ? String(src.workspaceRoot || '').trim()
    : String(fb.workspaceRoot || '').trim();
  if (rawRoot.includes('..') || rawRoot.includes('\u0000')) {
    throw new Error('Path traversal or invalid characters in workspaceRoot');
  }
  const workspaceRoot = rawRoot
    ? path.resolve(rawRoot)
    : defaultWorkspaceRootForProfile(profileId, dataDir);
  const rawActive = src.activeProjectSlug !== undefined
    ? String(src.activeProjectSlug || '').trim()
    : String(fb.activeProjectSlug || '').trim();
  const activeProjectSlug = rawActive ? slugifyProjectName(rawActive) : '';
  const recentProjects = normalizeRecentProjects(
    src.recentProjects !== undefined ? src.recentProjects : fb.recentProjects
  );
  return {
    workspaceRoot,
    activeProjectSlug,
    recentProjects
  };
}

export function ensureProfileWorkspaceDirs(workspaceRoot) {
  const root = path.resolve(String(workspaceRoot || ''));
  const quickMediaDir = path.join(root, '_quick-media');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(quickMediaDir, { recursive: true });
  return { workspaceRoot: root, quickMediaDir };
}

export function ensureProfileProjectScaffold({
  workspaceRoot,
  slug,
  name = '',
  summary = '',
  keywords = [],
  type = 'general',
  ownerProfileId = 'default'
} = {}) {
  const root = path.resolve(String(workspaceRoot || ''));
  const cleanSlug = slugifyProjectName(slug || name || 'project');
  const projectDir = path.join(root, cleanSlug);
  const imagesDir = path.join(projectDir, 'assets', 'images');
  const videosDir = path.join(projectDir, 'assets', 'videos');
  const srcDir = path.join(projectDir, 'src');
  const dataDir = path.join(projectDir, 'data');

  fs.mkdirSync(imagesDir, { recursive: true });
  fs.mkdirSync(videosDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const metaPath = path.join(projectDir, '.tunlink-project.json');
  let existing = {};
  try {
    if (fs.existsSync(metaPath)) {
      existing = JSON.parse(fs.readFileSync(metaPath, 'utf8') || '{}') || {};
    }
  } catch {}

  const cleanKeywords = Array.isArray(keywords)
    ? [...new Set(keywords.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean))].slice(0, 20)
    : (Array.isArray(existing.keywords) ? existing.keywords : []);

  const meta = {
    name: String(name || existing.name || cleanSlug).trim().slice(0, 120),
    slug: cleanSlug,
    summary: String(summary || existing.summary || '').trim().slice(0, 400),
    keywords: cleanKeywords,
    type: String(type || existing.type || 'general').trim().toLowerCase().slice(0, 40),
    ownerProfileId: sanitizeProfileIdForPath(ownerProfileId || existing.ownerProfileId || 'default'),
    updatedAt: new Date().toISOString()
  };

  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  return {
    ...meta,
    path: projectDir,
    projectDir,
    imagesDir,
    videosDir,
    srcDir,
    dataDir,
    metaPath
  };
}

export function scanProfileProjects(workspaceRoot, { ownerProfileId = 'default', fsMod = fs } = {}) {
  const root = String(workspaceRoot || '').trim();
  if (!root || !fsMod.existsSync(root)) return [];
  const safeOwner = sanitizeProfileIdForPath(ownerProfileId);
  let entries = [];
  try {
    entries = fsMod.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }

  const projects = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const dirName = ent.name;
    if (dirName.startsWith('.') || dirName === '_quick-media') continue;
    const projectDir = path.join(root, dirName);
    const metaPath = path.join(projectDir, '.tunlink-project.json');
    const manifestPath = path.join(projectDir, 'project-manifest.json');
    let meta = null;
    try {
      if (fsMod.existsSync(metaPath)) {
        meta = JSON.parse(fsMod.readFileSync(metaPath, 'utf8') || '{}');
      } else if (fsMod.existsSync(manifestPath)) {
        const man = JSON.parse(fsMod.readFileSync(manifestPath, 'utf8') || '{}');
        meta = {
          name: man.projectName || man.name || dirName,
          slug: slugifyProjectName(man.projectId || dirName),
          summary: man.summary || '',
          keywords: Array.isArray(man.keywords) ? man.keywords : [],
          type: man.type || 'general',
          ownerProfileId: man.ownerProfileId || safeOwner,
          updatedAt: man.updatedAt || null
        };
      }
    } catch {}

    if (meta?.ownerProfileId && sanitizeProfileIdForPath(meta.ownerProfileId) !== safeOwner) {
      continue;
    }

    let mtimeIso = null;
    try {
      mtimeIso = fsMod.statSync(projectDir).mtime.toISOString();
    } catch {}

    projects.push({
      slug: slugifyProjectName(meta?.slug || dirName),
      name: String(meta?.name || dirName).trim(),
      summary: String(meta?.summary || '').trim(),
      keywords: Array.isArray(meta?.keywords) ? meta.keywords : [],
      type: String(meta?.type || 'general').trim(),
      ownerProfileId: safeOwner,
      path: projectDir,
      updatedAt: meta?.updatedAt || mtimeIso || new Date().toISOString()
    });
  }

  return projects.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
}

export function resolveProfileMediaOutputDir({
  workspaceRoot,
  projectSlug = '',
  mediaKind = 'image',
  quickMedia = false
} = {}) {
  const root = path.resolve(String(workspaceRoot || ''));
  if (quickMedia || !projectSlug || projectSlug === '_quick-media' || projectSlug === '__quick_media__') {
    const quickDir = path.join(root, '_quick-media');
    fs.mkdirSync(quickDir, { recursive: true });
    return quickDir;
  }
  const cleanSlug = slugifyProjectName(projectSlug);
  const sub = String(mediaKind || 'image').toLowerCase() === 'video' ? 'videos' : 'images';
  const dir = path.join(root, cleanSlug, 'assets', sub);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function buildActiveProfileContextBlock({
  profileId = 'default',
  identity = {},
  workspace = {},
  projects = []
} = {}) {
  const safeId = sanitizeProfileIdForPath(profileId);
  const lines = [`profile_id: ${safeId}`];
  if (identity?.displayName) lines.push(`display_name: ${identity.displayName}`);
  if (identity?.role) lines.push(`role: ${identity.role}`);
  if (identity?.preferences) lines.push(`preferences: ${identity.preferences}`);
  if (workspace?.workspaceRoot) lines.push(`workspace_root: ${workspace.workspaceRoot}`);
  if (workspace?.activeProjectSlug) lines.push(`active_project: ${workspace.activeProjectSlug}`);
  const projList = (Array.isArray(projects) ? projects : []).slice(0, 12);
  if (projList.length > 0) {
    lines.push('profile_projects:');
    for (const p of projList) {
      const desc = p.summary ? ` — ${p.summary.slice(0, 80)}` : '';
      lines.push(`  - ${p.slug} (${p.name})${desc}`);
    }
  } else {
    lines.push('profile_projects: []');
  }
  return [
    '<active_profile_context>',
    ...lines,
    'Chỉ thao tác và lưu file trong workspace_root của đúng profile_id này. TUYỆT ĐỐI không đọc/trộn dự án của profile khác.',
    '</active_profile_context>'
  ].join('\n');
}
