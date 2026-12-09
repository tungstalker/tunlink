import fs from 'node:fs';
import path from 'node:path';

const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  'target',
  'vendor',
  'data',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.cache',
  '.idea',
  '.vscode'
]);

const CODE_EXTS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.py',
  '.go',
  '.rs',
  '.json',
  '.md'
]);

const JS_LIKE_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const RESOLVE_EXT_CANDIDATES = ['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.json', '.py'];

function toPosixRel(rootDir, absPath) {
  return path.relative(rootDir, absPath).split(path.sep).join('/');
}

function walkProjectSourceFiles(rootDir, maxFiles = 320, maxFileBytes = 256 * 1024) {
  const results = [];
  const queue = [rootDir];
  while (queue.length > 0 && results.length < maxFiles) {
    const dir = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      if (ent.name.startsWith('.') && IGNORE_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name)) continue;
        queue.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!CODE_EXTS.has(ext)) continue;
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        continue;
      }
      if (size > maxFileBytes) continue;
      results.push({
        absPath: full,
        relPath: toPosixRel(rootDir, full),
        ext,
        size
      });
    }
  }
  return results;
}

function extractRawReferences(content, ext) {
  const refs = [];
  const addRef = (spec, kind) => {
    const clean = String(spec || '').trim().split(/[?#]/)[0].trim();
    if (clean) refs.push({ spec: clean, kind });
  };

  if (JS_LIKE_EXTS.has(ext)) {
    const patterns = [
      /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
      /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
      /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
    ];
    for (const rx of patterns) {
      let m;
      while ((m = rx.exec(content)) !== null) {
        addRef(m[1], 'js');
      }
    }
    return refs;
  }

  if (ext === '.html' || ext === '.htm') {
    const attrRx = /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let m;
    while ((m = attrRx.exec(content)) !== null) {
      addRef(m[1], 'html');
    }
    return refs;
  }

  if (ext === '.css' || ext === '.scss') {
    const cssRx = /@import\s+(?:url\(\s*)?['"]?([^'")\s]+)['"]?\s*\)?/gi;
    let m;
    while ((m = cssRx.exec(content)) !== null) {
      addRef(m[1], 'css');
    }
    return refs;
  }

  if (ext === '.py') {
    const pyFrom = /^\s*from\s+([.A-Za-z0-9_]+)\s+import\b/gm;
    const pyImp = /^\s*import\s+([A-Za-z0-9_.,\s]+)/gm;
    let m;
    while ((m = pyFrom.exec(content)) !== null) {
      addRef(m[1], 'py');
    }
    while ((m = pyImp.exec(content)) !== null) {
      for (const part of m[1].split(',')) {
        const mod = part.trim().split(/\s+as\s+/i)[0]?.trim();
        if (mod) addRef(mod, 'py');
      }
    }
  }

  return refs;
}

function tryResolveCandidate(fileSet, posixCandidate) {
  const clean = path.posix.normalize(posixCandidate).replace(/^\.\//, '');
  if (!clean || clean.startsWith('..')) return '';
  if (fileSet.has(clean)) return clean;
  for (const ext of RESOLVE_EXT_CANDIDATES) {
    if (fileSet.has(`${clean}${ext}`)) return `${clean}${ext}`;
  }
  for (const ext of ['.mjs', '.js', '.ts', '.tsx', '.py']) {
    const idxFile = ext === '.py' ? `${clean}/__init__.py` : `${clean}/index${ext}`;
    if (fileSet.has(idxFile)) return idxFile;
  }
  return '';
}

function resolveRefPath(fromRel, { spec, kind }, fileSet) {
  if (!spec) return { local: '', external: '' };
  if (/^(?:https?:|data:|mailto:|javascript:|#|node:)/i.test(spec)) {
    return { local: '', external: spec.startsWith('node:') ? spec : '' };
  }

  if (kind === 'py') {
    const fromDir = path.posix.dirname(fromRel);
    if (spec.startsWith('.')) {
      const dotMatch = spec.match(/^(\.+)(.*)$/);
      const dots = dotMatch ? dotMatch[1].length : 1;
      const tail = (dotMatch ? dotMatch[2] : '').replace(/\./g, '/');
      let base = fromDir;
      for (let i = 1; i < dots; i++) base = path.posix.dirname(base);
      const joined = tail ? path.posix.join(base === '.' ? '' : base, tail) : base;
      const hit = tryResolveCandidate(fileSet, `${joined}.py`) || tryResolveCandidate(fileSet, joined);
      return { local: hit, external: hit ? '' : spec };
    }
    const asPath = spec.replace(/\./g, '/');
    const hit =
      tryResolveCandidate(fileSet, path.posix.join(fromDir === '.' ? '' : fromDir, `${asPath}.py`)) ||
      tryResolveCandidate(fileSet, `${asPath}.py`) ||
      tryResolveCandidate(fileSet, asPath);
    return { local: hit, external: hit ? '' : spec.split('.')[0] };
  }

  if (spec.startsWith('./') || spec.startsWith('../')) {
    const fromDir = path.posix.dirname(fromRel);
    const joined = path.posix.join(fromDir === '.' ? '' : fromDir, spec);
    const hit = tryResolveCandidate(fileSet, joined);
    return { local: hit, external: '' };
  }

  if ((kind === 'html' || kind === 'css') && spec.startsWith('/')) {
    const trimmed = spec.replace(/^\/+/, '');
    const fromDir = path.posix.dirname(fromRel);
    const hit =
      (fromDir !== '.' ? tryResolveCandidate(fileSet, path.posix.join(fromDir, trimmed)) : '') ||
      tryResolveCandidate(fileSet, path.posix.join('public', trimmed)) ||
      tryResolveCandidate(fileSet, trimmed);
    return { local: hit, external: '' };
  }

  if (kind === 'html' || kind === 'css') {
    const fromDir = path.posix.dirname(fromRel);
    const hit =
      tryResolveCandidate(fileSet, path.posix.join(fromDir === '.' ? '' : fromDir, spec)) ||
      tryResolveCandidate(fileSet, spec);
    if (hit) return { local: hit, external: '' };
  }

  return { local: '', external: spec };
}

/**
 * Scans a project directory and builds a dependency matrix showing file-to-file links.
 * @param {string} rootDir
 * @param {{ maxFiles?: number, maxFileBytes?: number }} options
 */
export function analyzeProjectDependencyMatrix(rootDir, { maxFiles = 320, maxFileBytes = 256 * 1024 } = {}) {
  const absRoot = path.resolve(String(rootDir || '.'));
  if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
    throw new Error(`Thư mục dự án không tồn tại: ${absRoot}`);
  }

  const collected = walkProjectSourceFiles(absRoot, maxFiles, maxFileBytes);
  const fileSet = new Set(collected.map((f) => f.relPath));

  const importsMap = new Map();
  const importedByMap = new Map();
  const extDepsMap = new Map();
  for (const f of collected) {
    importsMap.set(f.relPath, new Set());
    importedByMap.set(f.relPath, new Set());
    extDepsMap.set(f.relPath, new Set());
  }

  const edgeKeys = new Set();
  const edges = [];

  for (const f of collected) {
    let text = '';
    try {
      text = fs.readFileSync(f.absPath, 'utf8');
    } catch {
      continue;
    }
    const rawRefs = extractRawReferences(text, f.ext);
    for (const ref of rawRefs) {
      const { local, external } = resolveRefPath(f.relPath, ref, fileSet);
      if (local && local !== f.relPath) {
        importsMap.get(f.relPath)?.add(local);
        importedByMap.get(local)?.add(f.relPath);
        const ek = `${f.relPath}->${local}`;
        if (!edgeKeys.has(ek)) {
          edgeKeys.add(ek);
          edges.push({ from: f.relPath, to: local });
        }
      } else if (external) {
        extDepsMap.get(f.relPath)?.add(external);
      }
    }
  }

  const files = collected.map((f) => {
    const imports = Array.from(importsMap.get(f.relPath) || []).sort();
    const importedBy = Array.from(importedByMap.get(f.relPath) || []).sort();
    const externalDeps = Array.from(extDepsMap.get(f.relPath) || []).sort();
    const dir = path.posix.dirname(f.relPath);
    return {
      path: f.relPath,
      dir: dir === '.' ? '' : dir,
      ext: f.ext,
      sizeKb: Math.max(0.1, Math.round((f.size / 1024) * 10) / 10),
      imports,
      importedBy,
      externalDeps,
      linkCount: imports.length + importedBy.length
    };
  });

  files.sort((a, b) => (b.linkCount - a.linkCount) || a.path.localeCompare(b.path));

  const hubCount = files.filter((f) => f.linkCount >= 3).length;
  const orphanCount = files.filter((f) => f.linkCount === 0).length;

  const topFiles = files.filter((f) => f.linkCount > 0).slice(0, 14);
  const labels = topFiles.map((f) => f.path);
  const cells = labels.map((rowPath, rIdx) =>
    labels.map((colPath, cIdx) => {
      if (rIdx === cIdx) return -1;
      const rowImportsCol = Boolean(importsMap.get(rowPath)?.has(colPath));
      const colImportsRow = Boolean(importsMap.get(colPath)?.has(rowPath));
      if (rowImportsCol && colImportsRow) return 3;
      if (rowImportsCol) return 1;
      if (colImportsRow) return 2;
      return 0;
    })
  );

  const summary = {
    rootDir: absRoot,
    totalFiles: files.length,
    totalEdges: edges.length,
    hubCount,
    orphanCount,
    scannedAt: new Date().toISOString()
  };

  const summaryLines = [
    `Tổng ${summary.totalFiles} file nguồn, ${summary.totalEdges} liên kết trực tiếp (${summary.hubCount} file trung tâm, ${summary.orphanCount} file độc lập).`
  ];
  for (const f of topFiles.slice(0, 10)) {
    const outPart = f.imports.length > 0 ? `→ gọi [${f.imports.slice(0, 5).join(', ')}${f.imports.length > 5 ? ', ...' : ''}]` : '';
    const inPart = f.importedBy.length > 0 ? `← được gọi bởi [${f.importedBy.slice(0, 4).join(', ')}${f.importedBy.length > 4 ? ', ...' : ''}]` : '';
    summaryLines.push(`- ${f.path} (${f.linkCount} link): ${[outPart, inPart].filter(Boolean).join(' | ')}`);
  }
  const promptSummary = summaryLines.join('\n').slice(0, 1600);

  return {
    summary,
    files,
    edges,
    matrixTop: { labels, cells },
    promptSummary
  };
}
