#!/usr/bin/env node
/**
 * TunLink Architecture Boundary & Coupling Scanner (zero npm runtime deps).
 *
 * Modes:
 *   node scripts/check-boundaries.mjs           Report mode (always exits 0)
 *   node scripts/check-boundaries.mjs --strict  Exits 1 on deep-imports or circular imports
 *   node scripts/check-boundaries.mjs --root <dir>  Scan an alternate root (used by tests)
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROTECTED_DEV_PATH_RE } from '../src/dev-worktree.mjs';

export { PROTECTED_DEV_PATH_RE };

export const FROZEN_KERNEL_FILES = Object.freeze([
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

export const GOD_FILE_LOC_THRESHOLD = 400;
export const SCAN_ROOTS = Object.freeze(['src', 'hub', 'ledger']);

const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'custom-modules']);

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function isExcludedPath(relPosix) {
  return PROTECTED_DEV_PATH_RE.test(relPosix) || PROTECTED_DEV_PATH_RE.test(`${relPosix}/`);
}

function walkMjsFiles(rootDir, scanRoot, out) {
  const absRoot = path.join(rootDir, scanRoot);
  if (!fs.existsSync(absRoot)) return;
  let stat;
  try {
    stat = fs.statSync(absRoot);
  } catch {
    return;
  }
  if (!stat.isDirectory()) return;

  function visit(absDir, relDir) {
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      const rel = `${relDir}/${ent.name}`;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name) || isExcludedPath(`${rel}/`)) continue;
        visit(path.join(absDir, ent.name), rel);
      } else if (ent.isFile() && ent.name.endsWith('.mjs')) {
        if (isExcludedPath(rel)) continue;
        out.push(rel);
      }
    }
  }

  visit(absRoot, toPosix(scanRoot));
}

/**
 * Auto-discover domain roots that expose an `index.mjs` entrypoint:
 * - Top-level domain dirs: `hub/`, `ledger/` (when `<dir>/index.mjs` exists)
 * - Any subdirectory under `src/` containing `index.mjs` (excluding `src/` itself)
 */
export function discoverDomainRoots(rootDir = process.cwd()) {
  const absRoot = path.resolve(rootDir);
  const domains = new Set();

  for (const top of ['hub', 'ledger']) {
    if (fs.existsSync(path.join(absRoot, top, 'index.mjs'))) {
      domains.add(top);
    }
  }

  const srcDir = path.join(absRoot, 'src');
  if (fs.existsSync(srcDir)) {
    function scanSrcSubdirs(absDir, relDir) {
      let entries;
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (!ent.isDirectory() || SKIP_DIRS.has(ent.name)) continue;
        const childRel = `${relDir}/${ent.name}`;
        if (isExcludedPath(`${childRel}/`)) continue;
        const childAbs = path.join(absDir, ent.name);
        if (fs.existsSync(path.join(childAbs, 'index.mjs'))) {
          domains.add(childRel);
        }
        scanSrcSubdirs(childAbs, childRel);
      }
    }
    scanSrcSubdirs(srcDir, 'src');
  }

  return [...domains].sort();
}

/**
 * Strip block comments and line comments without breaking `://` URLs or string literals.
 */
function stripCommentsPreservingStrings(source) {
  let out = '';
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // String or template literal
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const c = source[i];
        out += c;
        if (c === '\\' && i + 1 < len) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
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

/**
 * Extract relative ESM import/export specifiers (starting with `.`).
 */
export function parseRelativeImports(sourceText = '') {
  const cleaned = stripCommentsPreservingStrings(String(sourceText || ''));
  const specs = new Set();
  const re = /(?:^|[\s;])(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const spec = m[1] || m[2];
    if (spec) specs.add(spec);
  }
  return [...specs];
}

function resolveRelativeTarget(fromFile, spec, fileSet) {
  const cleanSpec = spec.split(/[?#]/)[0];
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), cleanSpec));
  if (fileSet.has(base)) return base;
  if (fileSet.has(`${base}.mjs`)) return `${base}.mjs`;
  if (fileSet.has(`${base}/index.mjs`)) return `${base}/index.mjs`;
  return null;
}

function detectCircularImports(edges) {
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  const seen = new Set();
  const cycles = [];

  const nodes = [...edges.keys()].sort();

  function dfs(u) {
    color.set(u, 1);
    stack.push(u);
    const deps = edges.get(u) || [];
    for (const v of deps) {
      const st = color.get(v) || 0;
      if (st === 1) {
        const idx = stack.indexOf(v);
        if (idx >= 0) {
          const cycle = stack.slice(idx);
          let minIdx = 0;
          for (let i = 1; i < cycle.length; i += 1) {
            if (cycle[i] < cycle[minIdx]) minIdx = i;
          }
          const canonical = [...cycle.slice(minIdx), ...cycle.slice(0, minIdx)];
          const key = canonical.join(' -> ');
          if (!seen.has(key)) {
            seen.add(key);
            cycles.push([...canonical, canonical[0]]);
          }
        }
      } else if (st === 0) {
        dfs(v);
      }
    }
    stack.pop();
    color.set(u, 2);
  }

  for (const node of nodes) {
    if ((color.get(node) || 0) === 0) dfs(node);
  }
  cycles.sort((a, b) => a.join(' -> ').localeCompare(b.join(' -> ')));
  return cycles;
}

export function analyzeArchitecture({
  rootDir = process.cwd(),
  godFileThreshold = GOD_FILE_LOC_THRESHOLD,
  protectedFiles = null,
  skipProtectedContent = false
} = {}) {
  const absRoot = path.resolve(rootDir);
  const protectedSet = protectedFiles instanceof Set
    ? protectedFiles
    : (Array.isArray(protectedFiles) ? new Set(protectedFiles) : new Set());

  const allFiles = [];
  for (const root of SCAN_ROOTS) {
    walkMjsFiles(absRoot, root, allFiles);
  }
  allFiles.sort();

  const fileSet = new Set(allFiles);
  const domainRoots = discoverDomainRoots(absRoot);
  const edges = new Map();
  const inCount = new Map();
  const files = [];
  let totalLoc = 0;

  for (const f of allFiles) {
    edges.set(f, []);
    inCount.set(f, 0);
  }

  for (const rel of allFiles) {
    const dir = rel.split('/')[0];
    if (skipProtectedContent && protectedSet.has(rel)) {
      files.push({ path: rel, dir, loc: null, protected: true });
      continue;
    }

    let content = '';
    try {
      content = fs.readFileSync(path.join(absRoot, rel), 'utf8');
    } catch {
      files.push({ path: rel, dir, loc: 0, protected: false });
      continue;
    }

    const loc = content.length === 0 ? 0 : content.split(/\r?\n/).length;
    totalLoc += loc;
    files.push({ path: rel, dir, loc, protected: protectedSet.has(rel) });

    const targets = new Set();
    for (const spec of parseRelativeImports(content)) {
      const target = resolveRelativeTarget(rel, spec, fileSet);
      if (target && target !== rel) targets.add(target);
    }
    const sortedTargets = [...targets].sort();
    edges.set(rel, sortedTargets);
    for (const t of sortedTargets) {
      inCount.set(t, (inCount.get(t) || 0) + 1);
    }
  }

  const largestFiles = files
    .filter((f) => typeof f.loc === 'number')
    .sort((a, b) => (b.loc - a.loc) || a.path.localeCompare(b.path));

  const godFiles = largestFiles.filter((f) => f.loc > godFileThreshold);

  const deepImports = [];
  for (const from of allFiles) {
    for (const to of edges.get(from) || []) {
      for (const domain of domainRoots) {
        if (
          to.startsWith(`${domain}/`) &&
          to !== `${domain}/index.mjs` &&
          !from.startsWith(`${domain}/`)
        ) {
          deepImports.push({
            from,
            to,
            domain,
            entrypoint: `${domain}/index.mjs`
          });
        }
      }
    }
  }
  deepImports.sort((a, b) => (a.from.localeCompare(b.from) || a.to.localeCompare(b.to)));

  const circularImports = detectCircularImports(edges);

  const fanIn = allFiles
    .map((file) => ({ file, count: inCount.get(file) || 0 }))
    .sort((a, b) => (b.count - a.count) || a.file.localeCompare(b.file));

  const fanOut = allFiles
    .map((file) => ({ file, count: (edges.get(file) || []).length }))
    .sort((a, b) => (b.count - a.count) || a.file.localeCompare(b.file));

  const existing = FROZEN_KERNEL_FILES.filter((f) => fs.existsSync(path.join(absRoot, f)));
  const missing = FROZEN_KERNEL_FILES.filter((f) => !fs.existsSync(path.join(absRoot, f)));

  return {
    rootDir: absRoot,
    totalFiles: files.length,
    totalLoc,
    godFileThreshold,
    files,
    largestFiles,
    godFiles,
    domainRoots,
    deepImports,
    circularImports,
    fanIn,
    fanOut,
    edges,
    frozenKernel: {
      defined: [...FROZEN_KERNEL_FILES],
      existing,
      missing
    },
    protectedPatternSynced: PROTECTED_DEV_PATH_RE instanceof RegExp
  };
}

export function formatBoundaryReport(analysis, { strict = false } = {}) {
  const lines = [
    '=== TunLink Architecture Boundary Report ===',
    `Mode: ${strict ? 'strict' : 'report'}`,
    `Total .mjs files: ${analysis.totalFiles} | Total LOC: ${analysis.totalLoc}`,
    `Protected pattern synced: ${analysis.protectedPatternSynced ? 'PROTECTED_DEV_PATH_RE (src/dev-worktree.mjs)' : 'missing'}`,
    `Layer 1 Frozen Kernel: ${analysis.frozenKernel.existing.length}/${analysis.frozenKernel.defined.length} present${analysis.frozenKernel.missing.length ? ` (missing: ${analysis.frozenKernel.missing.join(', ')})` : ''}`,
    `Domain Entrypoints (index.mjs): ${analysis.domainRoots.length ? analysis.domainRoots.map((d) => `${d}/index.mjs`).join(', ') : 'none'}`,
    '',
    `God Files (> ${analysis.godFileThreshold} LOC): ${analysis.godFiles.length}`
  ];

  for (const g of analysis.godFiles) {
    lines.push(`  - ${g.path} (${g.loc})`);
  }

  lines.push('', `Deep-Import Violations: ${analysis.deepImports.length}`);
  if (analysis.deepImports.length === 0) {
    lines.push('  - None');
  } else {
    for (const v of analysis.deepImports) {
      lines.push(`  - ${v.from} -> ${v.to} (use ${v.entrypoint})`);
    }
  }

  lines.push('', `Circular Imports: ${analysis.circularImports.length}`);
  if (analysis.circularImports.length === 0) {
    lines.push('  - None');
  } else {
    for (const cyc of analysis.circularImports) {
      lines.push(`  - ${cyc.join(' -> ')}`);
    }
  }

  const strictFailed = strict && (analysis.deepImports.length > 0 || analysis.circularImports.length > 0);
  lines.push('', 'Custom Modules Isolation: custom-modules/ (user extensions; Source Evolution requires owner_dev_mode)');
  lines.push('', `Result: ${strictFailed ? 'FAIL (strict violations found)' : 'OK'}`);
  return lines.join('\n');
}

function parseCliArgs(argv) {
  let strict = false;
  let rootDir = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--root' && argv[i + 1]) {
      rootDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      rootDir = path.resolve(arg.slice('--root='.length));
    }
  }
  return { strict, rootDir };
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const { strict, rootDir } = parseCliArgs(process.argv.slice(2));
  const analysis = analyzeArchitecture({ rootDir });
  console.log(formatBoundaryReport(analysis, { strict }));
  if (strict && (analysis.deepImports.length > 0 || analysis.circularImports.length > 0)) {
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
}
