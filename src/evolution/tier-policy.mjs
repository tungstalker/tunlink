export const LAYER1_FROZEN_KERNEL = Object.freeze([
  'src/auth.mjs',
  'src/brain-vault.mjs',
  'src/control-acl.mjs',
  'src/config.mjs',
  'src/atomic-fs.mjs',
  'src/dev-worktree.mjs',
  'src/host-first-updater.mjs',
  'src/arch-link.mjs',
  'src/help-requests.mjs'
]);

export const LAYER1_SECURITY_FILES = Object.freeze([
  'src/secret-guard.mjs',
  'src/owner-sovereignty.mjs',
  'src/tunlink-rules.mjs'
]);

// Must stay strictly synced with PROTECTED_DEV_PATH_RE in src/dev-worktree.mjs
// (defined here instead of importing dev-worktree.mjs to prevent a circular dep:
// dev-worktree.mjs -> verification-harness.mjs -> evolution/index.mjs).
export const PROTECTED_DEV_PATH_RE = /(^|\/)(\.git\/|node_modules\/|data\/|\.env(\.|$)|.*\.vault\.json$|.*\.key$|.*\.pem$)/i;

export const MODULAR_DOMAIN_DIRS = Object.freeze([
  'src/routing/',
  'src/routes/',
  'src/orchestrator/',
  'src/evolution/'
]);

const LAYER1_SET = new Set([...LAYER1_FROZEN_KERNEL, ...LAYER1_SECURITY_FILES]);
const CODE_PATH_RE = /^(?:src|hub|ledger|scripts)\/.+\.(?:mjs|js|cjs)$/i;

export function normalizeRepoPath(filePath = '') {
  if (typeof filePath !== 'string' && typeof filePath !== 'number') return '';
  const str = String(filePath).trim();
  if (!str) return '';
  return str
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

export function isDomainModulePath(filePath = '') {
  const rel = normalizeRepoPath(filePath);
  if (!rel || typeof rel !== 'string' || !/\.mjs$/i.test(rel)) return false;
  return MODULAR_DOMAIN_DIRS.some((dir) => rel.startsWith(dir));
}

export function classifyFileTier(filePath = '') {
  const rel = normalizeRepoPath(filePath);
  if (!rel) {
    return { path: '', tier: 3, category: 'empty', reason: 'Empty path treated as non-code.' };
  }
  if (LAYER1_SET.has(rel)) {
    return {
      path: rel,
      tier: 1,
      category: LAYER1_FROZEN_KERNEL.includes(rel) ? 'frozen-kernel' : 'security-guard',
      reason: `Layer 1 protected file (${rel}): forbidden for Local AI self-modification.`
    };
  }
  if (PROTECTED_DEV_PATH_RE.test(rel) || PROTECTED_DEV_PATH_RE.test(`${rel}/`)) {
    return {
      path: rel,
      tier: 1,
      category: 'protected-path',
      reason: `Matches PROTECTED_DEV_PATH_RE (${rel}): secrets/data/git paths are blocked.`
    };
  }
  if (CODE_PATH_RE.test(rel) || rel === 'package.json') {
    return {
      path: rel,
      tier: 2,
      category: isDomainModulePath(rel) ? 'modular-domain-code' : 'core-or-script-code',
      reason: `Layer 2 code file (${rel}): requires approval before promoting.`
    };
  }
  return {
    path: rel,
    tier: 3,
    category: 'hot-evolvable',
    reason: `Layer 3 hot-evolvable asset (${rel}): eligible for auto-promote after gates pass.`
  };
}

export function classifyEvolutionTier(filePath = '') {
  return classifyFileTier(filePath);
}

export function evaluateChangedFilesPolicy(changedFiles = [], { actor = 'local-ai' } = {}) {
  const normActor = String(actor || 'local-ai').trim().toLowerCase();
  const isLocalAi = normActor === 'local-ai' || normActor === 'autonomous' || normActor === 'bot';
  const rawFiles = Array.isArray(changedFiles) ? changedFiles : (changedFiles ? [changedFiles] : []);
  const files = rawFiles
    .map((f) => normalizeRepoPath(f))
    .filter((f) => f && typeof f === 'string');
  if (files.length === 0) {
    return {
      allowed: true,
      tier: 3,
      decision: 'AUTO_PROMOTE',
      reason: 'No changed files provided or empty input.',
      blockedFiles: [],
      layer1Files: [],
      layer2Files: [],
      classifications: []
    };
  }
  const classifications = files.map((f) => classifyFileTier(f));

  const layer1Items = classifications.filter((c) => c.tier === 1);
  const layer2Items = classifications.filter((c) => c.tier === 2);

  if (layer1Items.length > 0) {
    const layer1Files = layer1Items.map((c) => c.path);
    if (isLocalAi) {
      return {
        allowed: false,
        tier: 1,
        decision: 'BLOCK_LAYER1',
        reason: `Blocked Layer 1 protected files for actor "${normActor}": ${layer1Files.join(', ')}`,
        blockedFiles: layer1Files,
        layer1Files,
        layer2Files: layer2Items.map((c) => c.path),
        classifications
      };
    }
    return {
      allowed: true,
      tier: 1,
      decision: 'REQUIRE_APPROVAL',
      reason: `Layer 1 files require explicit owner approval: ${layer1Files.join(', ')}`,
      blockedFiles: [],
      layer1Files,
      layer2Files: layer2Items.map((c) => c.path),
      classifications
    };
  }

  if (layer2Items.length > 0) {
    const layer2Files = layer2Items.map((c) => c.path);
    return {
      allowed: true,
      tier: 2,
      decision: 'REQUIRE_APPROVAL',
      reason: `Layer 2 code changes require approval before promotion: ${layer2Files.join(', ')}`,
      blockedFiles: [],
      layer1Files: [],
      layer2Files,
      classifications
    };
  }

  return {
    allowed: true,
    tier: 3,
    decision: 'AUTO_PROMOTE',
    reason: 'All changes stay within Layer 3 hot-evolvable assets.',
    blockedFiles: [],
    layer1Files: [],
    layer2Files: [],
    classifications
  };
}
