/**
 * Per-Project Persistent AI Context Brain + Safe Folder Bind / Move / Copy.
 *
 * Ensures every TunLink project keeps a durable context record (goal, stack,
 * architecture, fixed AI rules, locked decisions, active tasks, key files,
 * recent AI runs, and folder history) both in `<dataDir>/project-contexts/`
 * and mirrored inside `<projectPath>/.tunlink/CONTEXT.md` + `project-context.json`.
 *
 * Injected into Direct Chat, Auto/Swarm Planner, and worker subtasks so models
 * never forget project facts or re-ask things already established.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFileSync } from './atomic-fs.mjs';

export const PROJECT_CONTEXT_DIR_NAME = '.tunlink';
export const PROJECT_CONTEXT_JSON_NAME = 'project-context.json';
export const PROJECT_CONTEXT_MD_NAME = 'CONTEXT.md';

const MAX_DECISIONS = 30;
const MAX_TASKS = 30;
const MAX_KEY_FILES = 30;
const MAX_RECENT_RUNS = 15;
const MAX_FOLDER_HISTORY = 20;

const SCAN_SKIP_NAMES = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__',
  'dist', 'build', '.next', '.nuxt', '.cache', 'target', '.turbo', '.tunlink'
]);

const POSIX_CRITICAL_ROOTS = new Set(['/', '/etc', '/usr', '/boot', '/sys', '/proc', '/dev', '/var', '/bin', '/sbin', '/lib', '/lib64']);
const WIN_CRITICAL_DIRS = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'system32']);

const FRAMEWORK_LABELS = [
  ['next', 'Next.js'],
  ['react', 'React'],
  ['vue', 'Vue'],
  ['svelte', 'Svelte'],
  ['express', 'Express'],
  ['fastify', 'Fastify'],
  ['nestjs', 'NestJS'],
  ['@nestjs/core', 'NestJS'],
  ['vite', 'Vite'],
  ['tailwindcss', 'Tailwind CSS'],
  ['typescript', 'TypeScript'],
  ['prisma', 'Prisma'],
  ['electron', 'Electron'],
  ['playwright', 'Playwright']
];

function safeKeyFilename(projectKey) {
  return String(projectKey || 'default').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
}

function makeProjectKey(hostNodeId, projectId) {
  const h = String(hostNodeId || '').trim();
  const p = String(projectId || '').trim();
  return h ? `${h}:${p}` : p;
}

function normalizePathCmp(p) {
  return process.platform === 'win32' ? String(p).toLowerCase() : String(p);
}

function isInsideRoot(targetPath, rootPath) {
  const t = normalizePathCmp(path.resolve(String(targetPath || '')));
  const r = normalizePathCmp(path.resolve(String(rootPath || '')));
  const rSep = r.endsWith(path.sep) ? r : r + path.sep;
  return t === r || t.startsWith(rSep);
}

function isCriticalOsPath(absPath) {
  if (process.platform === 'win32') {
    const low = absPath.toLowerCase().replace(/\/+/g, '\\');
    if (/^[a-z]:\\?$/.test(low)) return true;
    const m = /^[a-z]:\\([^\\]+)/.exec(low);
    if (m && WIN_CRITICAL_DIRS.has(m[1])) return true;
    return false;
  }
  const clean = absPath.replace(/\/+$/, '') || '/';
  if (POSIX_CRITICAL_ROOTS.has(clean)) return true;
  const top = `/${clean.split('/').filter(Boolean)[0] || ''}`;
  if (POSIX_CRITICAL_ROOTS.has(top) && clean === top) return true;
  return false;
}

function makeContextError(message, code = 'PROJECT_CONTEXT_ERROR', statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

function parseStringList(input, maxItems = 30) {
  const arr = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\r\n,]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const s = String(item || '').trim().slice(0, 200);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Compute deterministic sampled/full SHA-256 of a single file (sync).
 * Files <= 10 MB are hashed fully; larger files hash head 1 MB + tail 1 MB + size.
 */
const FULL_HASH_LIMIT_BYTES = 10 * 1024 * 1024;
const SAMPLE_CHUNK_BYTES = 1024 * 1024;

export function hashFileSampledSync(filePath) {
  const st = fs.statSync(filePath);
  const hash = crypto.createHash('sha256');
  hash.update(`size:${st.size}\n`);
  if (st.size <= FULL_HASH_LIMIT_BYTES) {
    hash.update(fs.readFileSync(filePath));
  } else {
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = Buffer.alloc(SAMPLE_CHUNK_BYTES);
      const hr = fs.readSync(fd, head, 0, SAMPLE_CHUNK_BYTES, 0);
      hash.update(head.subarray(0, hr));
      const tailPos = Math.max(0, st.size - SAMPLE_CHUNK_BYTES);
      const tail = Buffer.alloc(SAMPLE_CHUNK_BYTES);
      const tr = fs.readSync(fd, tail, 0, SAMPLE_CHUNK_BYTES, tailPos);
      hash.update(tail.subarray(0, tr));
    } finally {
      fs.closeSync(fd);
    }
  }
  return hash.digest('hex');
}

export async function hashFileSampledAsync(filePath) {
  const st = await fs.promises.stat(filePath);
  const hash = crypto.createHash('sha256');
  hash.update(`size:${st.size}\n`);
  if (st.size <= FULL_HASH_LIMIT_BYTES) {
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(filePath);
      rs.on('data', (chunk) => hash.update(chunk));
      rs.on('error', reject);
      rs.on('end', resolve);
    });
  } else {
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const head = Buffer.alloc(SAMPLE_CHUNK_BYTES);
      const hr = await fh.read(head, 0, SAMPLE_CHUNK_BYTES, 0);
      hash.update(head.subarray(0, hr.bytesRead));
      const tailPos = Math.max(0, st.size - SAMPLE_CHUNK_BYTES);
      const tail = Buffer.alloc(SAMPLE_CHUNK_BYTES);
      const tr = await fh.read(tail, 0, SAMPLE_CHUNK_BYTES, tailPos);
      hash.update(tail.subarray(0, tr.bytesRead));
    } finally {
      await fh.close();
    }
  }
  return hash.digest('hex');
}

/**
 * Walk directory tree (without following symlinks) and compute count, bytes, and manifest SHA-256.
 */
export function countAndHashDirectory(dirPath, { maxHashFiles = 500 } = {}) {
  const absRoot = path.resolve(String(dirPath || ''));
  const files = [];
  let dirCount = 0;
  let symlinkCount = 0;
  let totalBytes = 0;

  const walk = (cur) => {
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(absRoot, full).split(path.sep).join('/');
      if (ent.isSymbolicLink()) {
        symlinkCount++;
        const target = fs.readlinkSync(full);
        files.push({ rel, size: 0, isSymlink: true, target });
      } else if (ent.isDirectory()) {
        dirCount++;
        walk(full);
      } else if (ent.isFile()) {
        const st = fs.statSync(full);
        totalBytes += st.size;
        files.push({ rel, size: st.size, isSymlink: false, full });
      }
    }
  };
  walk(absRoot);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const manifest = crypto.createHash('sha256');
  const regularFiles = files.filter((f) => !f.isSymlink);
  const shouldHashContent = regularFiles.length <= maxHashFiles;
  for (const f of files) {
    if (f.isSymlink) {
      manifest.update(`L|${f.rel}|${f.target}\n`);
    } else if (shouldHashContent) {
      manifest.update(`F|${f.rel}|${f.size}|${hashFileSampledSync(f.full)}\n`);
    } else {
      manifest.update(`F|${f.rel}|${f.size}\n`);
    }
  }
  return {
    fileCount: regularFiles.length,
    dirCount,
    symlinkCount,
    totalBytes,
    hashedContent: shouldHashContent,
    manifestHash: manifest.digest('hex'),
    entries: files
  };
}

export async function countAndHashDirectoryAsync(dirPath, { maxHashFiles = 500, onProgress = null } = {}) {
  const absRoot = path.resolve(String(dirPath || ''));
  const files = [];
  let dirCount = 0;
  let symlinkCount = 0;
  let totalBytes = 0;

  const walk = async (cur) => {
    const entries = await fs.promises.readdir(cur, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(absRoot, full).split(path.sep).join('/');
      if (ent.isSymbolicLink()) {
        symlinkCount++;
        const target = await fs.promises.readlink(full);
        files.push({ rel, size: 0, isSymlink: true, target });
      } else if (ent.isDirectory()) {
        dirCount++;
        await walk(full);
      } else if (ent.isFile()) {
        const st = await fs.promises.stat(full);
        totalBytes += st.size;
        files.push({ rel, size: st.size, isSymlink: false, full });
      }
    }
  };
  await walk(absRoot);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const manifest = crypto.createHash('sha256');
  const regularFiles = files.filter((f) => !f.isSymlink);
  const shouldHashContent = regularFiles.length <= maxHashFiles;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (f.isSymlink) {
      manifest.update(`L|${f.rel}|${f.target}\n`);
    } else if (shouldHashContent) {
      manifest.update(`F|${f.rel}|${f.size}|${await hashFileSampledAsync(f.full)}\n`);
    } else {
      manifest.update(`F|${f.rel}|${f.size}\n`);
    }
    if (onProgress && (i % 50 === 0 || i === files.length - 1)) {
      onProgress({ phase: 'verifying', checkedFiles: i + 1, totalFiles: files.length });
    }
  }
  return {
    fileCount: regularFiles.length,
    dirCount,
    symlinkCount,
    totalBytes,
    hashedContent: shouldHashContent,
    manifestHash: manifest.digest('hex'),
    entries: files
  };
}

function findNearestExistingStat(targetPath) {
  let cur = path.resolve(String(targetPath || ''));
  while (true) {
    try {
      return fs.statSync(cur);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  }
}

export function isCrossDeviceMove(srcPath, destPath) {
  try {
    const srcStat = fs.statSync(path.resolve(String(srcPath || '')));
    const dstStat = findNearestExistingStat(destPath);
    if (!dstStat) return true;
    return srcStat.dev !== dstStat.dev;
  } catch {
    return true;
  }
}

/**
 * Copy directory tree atomically across devices (ext4 <-> NTFS/exFAT safe) and verify
 * file count, total bytes, and sampled/full SHA-256 checksums before returning.
 */
export async function copyDirectoryAtomicVerified(srcDir, destDir, { allowMerge = false, maxHashFiles = 500, onProgress = null } = {}) {
  const absSrc = path.resolve(String(srcDir || ''));
  const absDest = path.resolve(String(destDir || ''));
  if (onProgress) onProgress({ phase: 'scanning', percent: 5, message: 'Đang quét danh sách file nguồn...' });

  const dirsToCreate = [absDest];
  const filesToCopy = [];
  const symlinksToCopy = [];
  let totalBytes = 0;

  const walkSrc = async (cur) => {
    const entries = await fs.promises.readdir(cur, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      const rel = path.relative(absSrc, full);
      if (ent.isSymbolicLink()) {
        const target = await fs.promises.readlink(full);
        symlinksToCopy.push({ rel, target });
      } else if (ent.isDirectory()) {
        dirsToCreate.push(path.join(absDest, rel));
        await walkSrc(full);
      } else if (ent.isFile()) {
        const st = await fs.promises.stat(full);
        totalBytes += st.size;
        filesToCopy.push({ rel, full, dest: path.join(absDest, rel), size: st.size, mode: st.mode, atime: st.atime, mtime: st.mtime });
      }
    }
  };
  await walkSrc(absSrc);

  for (const d of dirsToCreate) {
    await fs.promises.mkdir(d, { recursive: true });
  }

  let copiedFiles = 0;
  let copiedBytes = 0;
  const totalFiles = filesToCopy.length;
  for (const f of filesToCopy) {
    await fs.promises.mkdir(path.dirname(f.dest), { recursive: true });
    if (!allowMerge && fs.existsSync(f.dest)) {
      throw makeContextError(`File đích đã tồn tại: ${f.dest}`, 'PROJECT_FOLDER_TARGET_NOT_EMPTY', 409);
    }
    await fs.promises.copyFile(f.full, f.dest);
    try { await fs.promises.chmod(f.dest, f.mode & 0o777); } catch {}
    try { await fs.promises.utimes(f.dest, f.atime, f.mtime); } catch {}
    copiedFiles++;
    copiedBytes += f.size;
    if (onProgress && (copiedFiles % 10 === 0 || copiedFiles === totalFiles)) {
      const ratio = totalBytes > 0 ? copiedBytes / totalBytes : (totalFiles > 0 ? copiedFiles / totalFiles : 1);
      onProgress({
        phase: 'copying',
        percent: Math.min(82, Math.round(10 + ratio * 72)),
        copiedFiles,
        totalFiles,
        copiedBytes,
        totalBytes,
        message: `Đang sao chép ${copiedFiles}/${totalFiles} file (${(copiedBytes / (1024 * 1024)).toFixed(1)} MB)...`
      });
    }
  }

  for (const s of symlinksToCopy) {
    const destLink = path.join(absDest, s.rel);
    await fs.promises.mkdir(path.dirname(destLink), { recursive: true });
    try {
      if (allowMerge && fs.existsSync(destLink)) await fs.promises.rm(destLink, { force: true });
      await fs.promises.symlink(s.target, destLink);
    } catch {
      // NTFS/exFAT may not support POSIX symlinks; continue safely
    }
  }

  if (onProgress) onProgress({ phase: 'verifying', percent: 86, message: 'Đang kiểm tra toàn vẹn (số file, dung lượng & SHA-256)...' });

  const shouldHashContent = filesToCopy.length <= maxHashFiles;
  let verifiedBytes = 0;
  for (let i = 0; i < filesToCopy.length; i++) {
    const f = filesToCopy[i];
    if (!fs.existsSync(f.dest)) {
      throw makeContextError(`Kiểm tra thất bại — thiếu file ở đích: ${f.rel}. Đã giữ nguyên thư mục gốc.`, 'PROJECT_FOLDER_VERIFY_FAILED', 500);
    }
    const dstStat = await fs.promises.stat(f.dest);
    if (dstStat.size !== f.size) {
      throw makeContextError(`Kiểm tra thất bại — lệch kích thước file ${f.rel} (${dstStat.size} != ${f.size}). Đã giữ nguyên thư mục gốc.`, 'PROJECT_FOLDER_VERIFY_FAILED', 500);
    }
    if (shouldHashContent) {
      const [srcHash, dstHash] = await Promise.all([hashFileSampledAsync(f.full), hashFileSampledAsync(f.dest)]);
      if (srcHash !== dstHash) {
        throw makeContextError(`Kiểm tra thất bại — lệch SHA-256 file ${f.rel}. Đã giữ nguyên thư mục gốc.`, 'PROJECT_FOLDER_VERIFY_FAILED', 500);
      }
    }
    verifiedBytes += dstStat.size;
  }

  let destSummary = null;
  if (!allowMerge) {
    destSummary = await countAndHashDirectoryAsync(absDest, { maxHashFiles });
    if (destSummary.fileCount !== filesToCopy.length || destSummary.totalBytes !== totalBytes) {
      throw makeContextError(
        `Kiểm tra toàn vẹn thất bại (nguồn: ${filesToCopy.length} file / ${totalBytes}B, đích: ${destSummary.fileCount} file / ${destSummary.totalBytes}B). Đã giữ nguyên thư mục gốc.`,
        'PROJECT_FOLDER_VERIFY_FAILED',
        500
      );
    }
  }

  return {
    verified: true,
    fileCount: filesToCopy.length,
    totalBytes: verifiedBytes,
    hashedContent: shouldHashContent,
    manifestHash: destSummary?.manifestHash || ''
  };
}

/**
 * Validate target/source paths for bind, move, or copy operations.
 */
export function validateRelocatePaths({ oldPath = '', targetPath = '', mode = 'bind', allowMerge = false } = {}) {
  const cleanMode = String(mode || 'bind').trim().toLowerCase();
  if (!['bind', 'move', 'copy'].includes(cleanMode)) {
    throw makeContextError(`Chế độ thao tác thư mục không hợp lệ: "${cleanMode}".`, 'PROJECT_FOLDER_INVALID_MODE', 400);
  }
  const rawTarget = String(targetPath || '').trim();
  if (!rawTarget) {
    throw makeContextError('Thiếu đường dẫn thư mục đích (targetPath).', 'PROJECT_FOLDER_INVALID_TARGET', 400);
  }
  const absTarget = path.resolve(rawTarget);
  if (isCriticalOsPath(absTarget)) {
    throw makeContextError(`Từ chối thao tác trực tiếp trên thư mục gốc hệ điều hành: ${absTarget}`, 'PROJECT_FOLDER_INVALID_TARGET', 400);
  }

  const rawOld = String(oldPath || '').trim();
  const absOld = rawOld ? path.resolve(rawOld) : '';

  if (cleanMode === 'move' || cleanMode === 'copy') {
    if (!absOld) {
      throw makeContextError('Dự án chưa có thư mục cũ để di dời hoặc sao chép.', 'PROJECT_FOLDER_NO_SOURCE', 400);
    }
    if (!fs.existsSync(absOld) || !fs.statSync(absOld).isDirectory()) {
      throw makeContextError(`Thư mục nguồn không tồn tại: ${absOld}`, 'PROJECT_FOLDER_SOURCE_MISSING', 404);
    }
    if (normalizePathCmp(absOld) === normalizePathCmp(absTarget)) {
      throw makeContextError('Thư mục đích trùng với thư mục hiện tại.', 'PROJECT_FOLDER_INVALID_TARGET', 400);
    }
    if (isInsideRoot(absTarget, absOld)) {
      throw makeContextError('Không thể di dời/sao chép thư mục vào chính nó hoặc thư mục con của nó.', 'PROJECT_FOLDER_INVALID_TARGET', 400);
    }
    if (fs.existsSync(absTarget)) {
      if (!fs.statSync(absTarget).isDirectory()) {
        throw makeContextError(`Đường dẫn đích đã tồn tại nhưng không phải thư mục: ${absTarget}`, 'PROJECT_FOLDER_INVALID_TARGET', 400);
      }
      const entries = fs.readdirSync(absTarget);
      if (entries.length > 0 && !allowMerge) {
        throw makeContextError(
          `Thư mục đích "${absTarget}" không rỗng. Chọn thư mục trống hoặc bật cho phép gộp (allowMerge).`,
          'PROJECT_FOLDER_TARGET_NOT_EMPTY',
          409
        );
      }
    }
  }

  return { mode: cleanMode, absOld, absTarget };
}

/**
 * Auto-detect project tech stack, key files, architecture hints, and README summary.
 */
export function scanFolderContextHints(dirPath) {
  const abs = dirPath ? path.resolve(String(dirPath)) : '';
  if (!abs || !fs.existsSync(abs)) {
    return { exists: false, isDir: false, stack: '', architecture: '', key_files: [], readmeSnippet: '', detectedName: '' };
  }
  let st;
  try { st = fs.statSync(abs); } catch {
    return { exists: false, isDir: false, stack: '', architecture: '', key_files: [], readmeSnippet: '', detectedName: '' };
  }
  if (!st.isDirectory()) {
    return { exists: true, isDir: false, stack: '', architecture: '', key_files: [], readmeSnippet: '', detectedName: '' };
  }

  const stackTags = new Set();
  const archHints = [];
  let detectedName = '';
  let readmeSnippet = '';
  const keyFiles = [];

  try {
    const entries = fs.readdirSync(abs, { withFileTypes: true })
      .filter((e) => !SCAN_SKIP_NAMES.has(e.name))
      .sort((a, b) => (a.isDirectory() !== b.isDirectory() ? (a.isDirectory() ? -1 : 1) : a.name.localeCompare(b.name)));
    for (const ent of entries.slice(0, 20)) {
      keyFiles.push(ent.isDirectory() ? `${ent.name}/` : ent.name);
    }
    const dirs = entries.filter((e) => e.isDirectory()).slice(0, 8).map((e) => e.name);
    if (dirs.length > 0) archHints.push(`Thư mục chính: ${dirs.join(', ')}`);
  } catch {}

  // Node.js / package.json
  const pkgPath = path.join(abs, 'package.json');
  if (fs.existsSync(pkgPath)) {
    stackTags.add('Node.js');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg?.name) detectedName = String(pkg.name);
      const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
      for (const [depKey, label] of FRAMEWORK_LABELS) {
        if (deps[depKey]) stackTags.add(label);
      }
      const scripts = Object.keys(pkg?.scripts || {}).slice(0, 6);
      if (scripts.length > 0) archHints.push(`Scripts: ${scripts.join(', ')}`);
    } catch {}
  }

  // Python
  if (fs.existsSync(path.join(abs, 'pyproject.toml')) || fs.existsSync(path.join(abs, 'requirements.txt'))) {
    stackTags.add('Python');
    try {
      const reqText = [
        fs.existsSync(path.join(abs, 'pyproject.toml')) ? fs.readFileSync(path.join(abs, 'pyproject.toml'), 'utf8') : '',
        fs.existsSync(path.join(abs, 'requirements.txt')) ? fs.readFileSync(path.join(abs, 'requirements.txt'), 'utf8') : ''
      ].join('\n').toLowerCase();
      if (reqText.includes('fastapi')) stackTags.add('FastAPI');
      if (reqText.includes('django')) stackTags.add('Django');
      if (reqText.includes('flask')) stackTags.add('Flask');
      if (reqText.includes('torch')) stackTags.add('PyTorch');
    } catch {}
  }

  // Rust / Go / Docker
  if (fs.existsSync(path.join(abs, 'Cargo.toml'))) stackTags.add('Rust');
  if (fs.existsSync(path.join(abs, 'go.mod'))) stackTags.add('Go');
  if (fs.existsSync(path.join(abs, 'Dockerfile')) || fs.existsSync(path.join(abs, 'docker-compose.yml'))) {
    stackTags.add('Docker');
  }

  // README snippet
  for (const name of ['README.md', 'readme.md', 'README.txt']) {
    const rp = path.join(abs, name);
    if (fs.existsSync(rp)) {
      try {
        const raw = fs.readFileSync(rp, 'utf8').replace(/\s+/g, ' ').trim();
        readmeSnippet = raw.slice(0, 420);
        break;
      } catch {}
    }
  }

  return {
    exists: true,
    isDir: true,
    stack: [...stackTags].join(', '),
    architecture: archHints.join(' • '),
    key_files: keyFiles,
    readmeSnippet,
    detectedName
  };
}

/**
 * Render human- & AI-friendly `.tunlink/CONTEXT.md` inside the project directory.
 */
export function renderContextMarkdown(ctx = {}) {
  const lines = [
    `# ${ctx.project_name || ctx.project_id || 'TunLink Project'} — AI Project Context`,
    '',
    `- **Project ID:** \`${ctx.project_id || ''}\``,
    `- **Host Node:** \`${ctx.host_node_id || ''}\``,
    `- **Folder:** \`${ctx.project_path || '(chưa gán thư mục)'}\``,
    `- **Updated:** ${ctx.updated_at || new Date().toISOString()}`,
    ''
  ];
  if (ctx.goal) lines.push('## Mục tiêu dự án', ctx.goal, '');
  if (ctx.stack) lines.push('## Tech Stack', ctx.stack, '');
  if (ctx.architecture) lines.push('## Kiến trúc / Cấu trúc', ctx.architecture, '');
  if (ctx.rules) lines.push('## Quy tắc cố định cho AI', ctx.rules, '');
  if (Array.isArray(ctx.key_files) && ctx.key_files.length > 0) {
    lines.push('## File / Thư mục trọng yếu', ...ctx.key_files.map((f) => `- \`${f}\``), '');
  }
  if (Array.isArray(ctx.decisions) && ctx.decisions.length > 0) {
    lines.push('## Quyết định đã chốt', ...ctx.decisions.map((d) => `- ${d.text}`), '');
  }
  if (Array.isArray(ctx.active_tasks) && ctx.active_tasks.length > 0) {
    lines.push(
      '## Danh sách công việc',
      ...ctx.active_tasks.map((t) => `- [${t.status === 'done' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.title}`),
      ''
    );
  }
  if (Array.isArray(ctx.recent_runs) && ctx.recent_runs.length > 0) {
    lines.push(
      '## Lịch sử AI chạy gần đây',
      ...ctx.recent_runs.slice(0, 10).map((r) => `- (${r.finished_at || ''}) [${r.status}] ${String(r.instruction || '').replace(/\s+/g, ' ').slice(0, 120)}${r.summary ? ` → ${String(r.summary).replace(/\s+/g, ' ').slice(0, 160)}` : ''}`),
      ''
    );
  }
  if (Array.isArray(ctx.folder_history) && ctx.folder_history.length > 0) {
    lines.push(
      '## Lịch sử gán / di dời thư mục',
      ...ctx.folder_history.slice(0, 10).map((h) => `- (${h.moved_at || ''}) [${h.mode}] \`${h.from_path || '(trống)'}\` → \`${h.to_path}\``),
      ''
    );
  }
  return lines.join('\n');
}

function createEmptyContext({ projectId, hostNodeId = '', project = null, nowIso }) {
  return {
    project_key: makeProjectKey(hostNodeId, projectId),
    project_id: String(projectId || '').trim(),
    host_node_id: String(hostNodeId || '').trim(),
    project_name: String(project?.name || projectId || '').trim(),
    project_path: String(project?.path || '').trim(),
    goal: String(project?.description || '').trim(),
    stack: '',
    architecture: '',
    rules: '',
    decisions: [],
    active_tasks: [],
    key_files: [],
    recent_runs: [],
    folder_history: [],
    created_at: nowIso,
    updated_at: nowIso
  };
}

export class ProjectContextManager {
  constructor({ dataDir = '', getConfig = () => ({}), saveConfig = () => {}, nowFn = () => Date.now() } = {}) {
    this.dataDir = String(dataDir || '').trim();
    this.storeDir = this.dataDir ? path.join(this.dataDir, 'project-contexts') : '';
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.nowFn = nowFn;
  }

  _contextFilePath(projectKey) {
    if (!this.storeDir) return '';
    return path.join(this.storeDir, `${safeKeyFilename(projectKey)}.json`);
  }

  _findProject(projectId) {
    const cfg = this.getConfig ? (this.getConfig() || {}) : {};
    const list = Array.isArray(cfg.projects) ? cfg.projects : [];
    return { cfg, project: list.find((p) => p && (p.id === projectId || p.name === projectId)) || null };
  }

  _loadRaw(projectKey, projectPath = '') {
    const fp = this._contextFilePath(projectKey);
    if (fp && fs.existsSync(fp)) {
      try {
        return JSON.parse(fs.readFileSync(fp, 'utf8'));
      } catch {}
    }
    if (projectPath) {
      const mirrorPath = path.join(projectPath, PROJECT_CONTEXT_DIR_NAME, PROJECT_CONTEXT_JSON_NAME);
      if (fs.existsSync(mirrorPath)) {
        try {
          return JSON.parse(fs.readFileSync(mirrorPath, 'utf8'));
        } catch {}
      }
    }
    return null;
  }

  _persist(ctx) {
    ctx.updated_at = new Date(this.nowFn()).toISOString();
    const fp = this._contextFilePath(ctx.project_key);
    if (fp) {
      try {
        atomicWriteFileSync(fp, JSON.stringify(ctx, null, 2), 'utf8');
      } catch {}
    }
    // Mirror `.tunlink/project-context.json` and `.tunlink/CONTEXT.md` inside project folder (best-effort)
    if (ctx.project_path && fs.existsSync(ctx.project_path)) {
      try {
        const st = fs.statSync(ctx.project_path);
        if (st.isDirectory()) {
          const dir = path.join(ctx.project_path, PROJECT_CONTEXT_DIR_NAME);
          atomicWriteFileSync(path.join(dir, PROJECT_CONTEXT_JSON_NAME), JSON.stringify(ctx, null, 2), 'utf8');
          atomicWriteFileSync(path.join(dir, PROJECT_CONTEXT_MD_NAME), renderContextMarkdown(ctx), 'utf8');
        }
      } catch {}
    }
    return ctx;
  }

  _attachFolderHealth(ctx) {
    const p = String(ctx.project_path || '').trim();
    const exists = Boolean(p && fs.existsSync(p));
    let isDir = false;
    let hasContextFile = false;
    if (exists) {
      try {
        isDir = fs.statSync(p).isDirectory();
        hasContextFile = isDir && fs.existsSync(path.join(p, PROJECT_CONTEXT_DIR_NAME, PROJECT_CONTEXT_MD_NAME));
      } catch {}
    }
    return {
      ...ctx,
      folder_health: {
        bound: Boolean(p),
        exists,
        isDir,
        missingFolder: Boolean(p && (!exists || !isDir)),
        hasContextFile
      }
    };
  }

  getContext(projectId, { hostNodeId = '', project = null, autoScan = true } = {}) {
    const cfg = this.getConfig ? (this.getConfig() || {}) : {};
    const resolvedHost = String(hostNodeId || cfg.nodeId || '').trim();
    const proj = project || (resolvedHost === cfg.nodeId || !hostNodeId ? this._findProject(projectId).project : null);
    const key = makeProjectKey(resolvedHost, proj?.id || projectId);
    const nowIso = new Date(this.nowFn()).toISOString();

    let ctx = this._loadRaw(key, proj?.path || '');
    let dirty = false;

    if (!ctx) {
      ctx = createEmptyContext({
        projectId: proj?.id || projectId,
        hostNodeId: resolvedHost,
        project: proj,
        nowIso
      });
      dirty = true;
    } else {
      ctx = {
        ...createEmptyContext({
          projectId: proj?.id || ctx.project_id || projectId,
          hostNodeId: resolvedHost || ctx.host_node_id,
          project: proj,
          nowIso: ctx.created_at || nowIso
        }),
        ...ctx,
        project_key: key,
        project_id: proj?.id || ctx.project_id || projectId,
        host_node_id: resolvedHost || ctx.host_node_id,
        project_name: proj?.name || ctx.project_name || projectId,
        project_path: proj?.path !== undefined ? String(proj.path || '') : String(ctx.project_path || '')
      };
    }

    if (autoScan && ctx.project_path && !ctx.stack && (!Array.isArray(ctx.key_files) || ctx.key_files.length === 0)) {
      const scan = scanFolderContextHints(ctx.project_path);
      if (scan.exists && scan.isDir) {
        if (!ctx.stack && scan.stack) { ctx.stack = scan.stack; dirty = true; }
        if (!ctx.architecture && scan.architecture) { ctx.architecture = scan.architecture; dirty = true; }
        if ((!ctx.key_files || ctx.key_files.length === 0) && scan.key_files.length > 0) {
          ctx.key_files = scan.key_files;
          dirty = true;
        }
        if (!ctx.goal && scan.readmeSnippet) {
          ctx.goal = scan.readmeSnippet;
          dirty = true;
        }
      }
    }

    if (dirty) {
      this._persist(ctx);
    }
    return this._attachFolderHealth(ctx);
  }

  updateContext(projectId, patch = {}, { hostNodeId = '', project = null } = {}) {
    const base = this.getContext(projectId, { hostNodeId, project, autoScan: false });
    const ctx = { ...base };
    delete ctx.folder_health;
    const nowIso = new Date(this.nowFn()).toISOString();

    if (patch.goal !== undefined) ctx.goal = String(patch.goal || '').trim().slice(0, 2000);
    if (patch.stack !== undefined) ctx.stack = String(patch.stack || '').trim().slice(0, 500);
    if (patch.architecture !== undefined) ctx.architecture = String(patch.architecture || '').trim().slice(0, 2000);
    if (patch.rules !== undefined) ctx.rules = String(patch.rules || '').trim().slice(0, 4000);
    if (patch.key_files !== undefined) ctx.key_files = parseStringList(patch.key_files, MAX_KEY_FILES);

    if (Array.isArray(patch.decisions)) {
      ctx.decisions = patch.decisions
        .map((d) => {
          if (typeof d === 'string') {
            const txt = d.trim().slice(0, 400);
            return txt ? { id: `dec-${crypto.randomBytes(3).toString('hex')}`, text: txt, created_at: nowIso } : null;
          }
          if (!d || !d.text) return null;
          return {
            id: String(d.id || `dec-${crypto.randomBytes(3).toString('hex')}`),
            text: String(d.text).trim().slice(0, 400),
            created_at: d.created_at || nowIso
          };
        })
        .filter(Boolean)
        .slice(0, MAX_DECISIONS);
    } else if (typeof patch.addDecision === 'string' && patch.addDecision.trim()) {
      ctx.decisions = [
        { id: `dec-${crypto.randomBytes(3).toString('hex')}`, text: patch.addDecision.trim().slice(0, 400), created_at: nowIso },
        ...(ctx.decisions || [])
      ].slice(0, MAX_DECISIONS);
    }

    if (Array.isArray(patch.active_tasks)) {
      ctx.active_tasks = patch.active_tasks
        .map((t) => {
          if (typeof t === 'string') {
            const title = t.trim().slice(0, 300);
            return title ? { id: `tsk-${crypto.randomBytes(3).toString('hex')}`, title, status: 'open', updated_at: nowIso } : null;
          }
          if (!t || !t.title) return null;
          const status = ['open', 'in_progress', 'done'].includes(t.status) ? t.status : 'open';
          return {
            id: String(t.id || `tsk-${crypto.randomBytes(3).toString('hex')}`),
            title: String(t.title).trim().slice(0, 300),
            status,
            updated_at: t.updated_at || nowIso
          };
        })
        .filter(Boolean)
        .slice(0, MAX_TASKS);
    } else if (patch.addTask) {
      const title = typeof patch.addTask === 'string' ? patch.addTask.trim() : String(patch.addTask.title || '').trim();
      if (title) {
        ctx.active_tasks = [
          {
            id: `tsk-${crypto.randomBytes(3).toString('hex')}`,
            title: title.slice(0, 300),
            status: ['open', 'in_progress', 'done'].includes(patch.addTask?.status) ? patch.addTask.status : 'open',
            updated_at: nowIso
          },
          ...(ctx.active_tasks || [])
        ].slice(0, MAX_TASKS);
      }
    }

    if (patch.rescanFolder === true && ctx.project_path) {
      const scan = scanFolderContextHints(ctx.project_path);
      if (scan.exists && scan.isDir) {
        if (scan.stack) ctx.stack = scan.stack;
        if (scan.architecture) ctx.architecture = scan.architecture;
        if (scan.key_files.length > 0) ctx.key_files = scan.key_files;
        if (!ctx.goal && scan.readmeSnippet) ctx.goal = scan.readmeSnippet;
      }
    }

    this._persist(ctx);
    return this._attachFolderHealth(ctx);
  }

  recordRunOutcome({
    projectId,
    hostNodeId = '',
    project = null,
    jobId = '',
    instruction = '',
    status = 'done',
    summary = '',
    files = [],
    engine = '',
    model = '',
    nodeName = ''
  } = {}) {
    if (!projectId) return null;
    const base = this.getContext(projectId, { hostNodeId, project, autoScan: false });
    const ctx = { ...base };
    delete ctx.folder_health;
    const nowIso = new Date(this.nowFn()).toISOString();

    const entry = {
      job_id: String(jobId || '').trim(),
      instruction: String(instruction || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      status: String(status || 'done'),
      summary: String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 320),
      files: Array.isArray(files) ? files.slice(0, 10).map((f) => String(f || '').slice(0, 120)) : [],
      engine: String(engine || ''),
      model: String(model || ''),
      node_name: String(nodeName || ''),
      finished_at: nowIso
    };

    const existing = (ctx.recent_runs || []).filter((r) => !(entry.job_id && r.job_id === entry.job_id));
    ctx.recent_runs = [entry, ...existing].slice(0, MAX_RECENT_RUNS);
    this._persist(ctx);
    return this._attachFolderHealth(ctx);
  }

  buildPromptBlock(projectId, { hostNodeId = '', project = null, maxChars = 3200 } = {}) {
    if (!projectId) return '';
    const ctx = this.getContext(projectId, { hostNodeId, project, autoScan: true });
    const lines = [
      `[BỘ NHỚ NGỮ CẢNH DỰ ÁN — BẮT BUỘC ĐỌC & TUÂN THỦ]`,
      `- Dự án: ${ctx.project_name || ctx.project_id} (id: ${ctx.project_id})`,
      ctx.project_path
        ? `- Thư mục gốc: ${ctx.project_path}${ctx.folder_health.missingFolder ? ' (⚠️ hiện không tồn tại / chưa gắn ổ!)' : ''}`
        : '- Thư mục gốc: CHƯA GÁN (hãy nhắc ngắn gọn nếu cần đọc/sửa file cục bộ).'
    ];
    if (ctx.goal) lines.push(`- Mục tiêu: ${ctx.goal}`);
    if (ctx.stack) lines.push(`- Tech Stack: ${ctx.stack}`);
    if (ctx.architecture) lines.push(`- Kiến trúc: ${ctx.architecture}`);
    if (ctx.key_files?.length) lines.push(`- File/thư mục chính: ${ctx.key_files.slice(0, 16).join(', ')}`);
    if (ctx.rules) lines.push(`- Quy tắc bắt buộc: ${ctx.rules}`);
    if (ctx.decisions?.length) {
      lines.push(`- Quyết định đã chốt:\n${ctx.decisions.slice(0, 10).map((d) => `  • ${d.text}`).join('\n')}`);
    }
    const openTasks = (ctx.active_tasks || []).filter((t) => t.status !== 'done');
    if (openTasks.length) {
      lines.push(`- Việc đang làm:\n${openTasks.slice(0, 10).map((t) => `  • [${t.status}] ${t.title}`).join('\n')}`);
    }
    if (ctx.recent_runs?.length) {
      lines.push(
        `- Kết quả các lần AI chạy gần nhất:\n${ctx.recent_runs.slice(0, 5).map((r) => `  • ${r.instruction}${r.summary ? ` → ${r.summary.slice(0, 140)}` : ''}`).join('\n')}`
      );
    }
    lines.push(
      'CHỈ THỊ: KHÔNG hỏi lại người dùng những thông tin đã có ở trên (mục tiêu, tech stack, đường dẫn, quyết định đã chốt). Hãy chủ động dựa vào ngữ cảnh này, kiểm tra file thực tế trong thư mục dự án và thực thi thẳng.'
    );
    const full = lines.join('\n');
    return full.length > maxChars ? `${full.slice(0, maxChars - 3)}...` : full;
  }

  _finalizeRelocateRecord(project, cfg, { oldPath, absTarget, cleanMode, hostNodeId }) {
    project.path = absTarget;
    if (project.storage?.primary && typeof project.storage.primary === 'object') {
      project.storage.primary.path = absTarget;
    }
    if (this.saveConfig) this.saveConfig(cfg);

    const resolvedHost = String(hostNodeId || cfg.nodeId || '').trim();
    const base = this.getContext(project.id, { hostNodeId: resolvedHost, project, autoScan: false });
    const ctx = { ...base };
    delete ctx.folder_health;
    ctx.project_path = absTarget;
    const nowIso = new Date(this.nowFn()).toISOString();
    ctx.folder_history = [
      { from_path: oldPath, to_path: absTarget, mode: cleanMode, moved_at: nowIso },
      ...(ctx.folder_history || [])
    ].slice(0, MAX_FOLDER_HISTORY);

    if (!ctx.stack || !Array.isArray(ctx.key_files) || ctx.key_files.length === 0) {
      const scan = scanFolderContextHints(absTarget);
      if (scan.exists && scan.isDir) {
        if (!ctx.stack && scan.stack) ctx.stack = scan.stack;
        if (!ctx.architecture && scan.architecture) ctx.architecture = scan.architecture;
        if ((!ctx.key_files || ctx.key_files.length === 0) && scan.key_files.length > 0) ctx.key_files = scan.key_files;
        if (!ctx.goal && scan.readmeSnippet) ctx.goal = scan.readmeSnippet;
      }
    }

    this._persist(ctx);
    return ctx;
  }

  bindOrRelocateFolder(projectId, { targetPath, mode = 'bind', createIfMissing = true, allowMerge = false, hostNodeId = '' } = {}) {
    const { cfg, project } = this._findProject(projectId);
    if (!project) {
      throw makeContextError(`Không tìm thấy dự án "${projectId}".`, 'PROJECT_NOT_FOUND', 404);
    }

    const oldPath = String(project.path || '').trim();
    const { mode: cleanMode, absOld, absTarget } = validateRelocatePaths({ oldPath, targetPath, mode, allowMerge });
    let crossDevice = false;
    let verified = false;
    let stats = null;

    if (cleanMode === 'bind') {
      if (!fs.existsSync(absTarget)) {
        if (createIfMissing) fs.mkdirSync(absTarget, { recursive: true });
        else throw makeContextError(`Thư mục không tồn tại: ${absTarget}`, 'PROJECT_FOLDER_TARGET_MISSING', 404);
      }
      if (!fs.statSync(absTarget).isDirectory()) {
        throw makeContextError(`Đường dẫn không phải thư mục: ${absTarget}`, 'PROJECT_FOLDER_INVALID_TARGET', 400);
      }
    } else if (cleanMode === 'move') {
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });
      crossDevice = isCrossDeviceMove(absOld, absTarget);
      let renamed = false;
      if (!crossDevice && !allowMerge && !fs.existsSync(absTarget)) {
        try {
          fs.renameSync(absOld, absTarget);
          renamed = true;
        } catch (err) {
          if (err.code !== 'EXDEV' && err.code !== 'EEXIST' && err.code !== 'EPERM') {
            throw err;
          }
          crossDevice = true;
        }
      }
      if (!renamed) {
        const srcSum = countAndHashDirectory(absOld);
        fs.cpSync(absOld, absTarget, { recursive: true, force: allowMerge, errorOnExist: !allowMerge });
        if (!fs.existsSync(absTarget)) {
          throw makeContextError('Sao chép sang ổ đĩa mới thất bại, đã giữ nguyên thư mục cũ.', 'PROJECT_FOLDER_MOVE_FAILED', 500);
        }
        const dstSum = countAndHashDirectory(absTarget);
        if (!allowMerge && (dstSum.fileCount !== srcSum.fileCount || dstSum.totalBytes !== srcSum.totalBytes || (srcSum.hashedContent && dstSum.manifestHash !== srcSum.manifestHash))) {
          throw makeContextError(
            `Kiểm tra toàn vẹn sau khi sao chép thất bại (nguồn ${srcSum.fileCount} file / ${srcSum.totalBytes}B != đích ${dstSum.fileCount} file / ${dstSum.totalBytes}B). Đã giữ nguyên thư mục cũ.`,
            'PROJECT_FOLDER_VERIFY_FAILED',
            500
          );
        }
        verified = true;
        stats = { fileCount: srcSum.fileCount, totalBytes: srcSum.totalBytes, manifestHash: srcSum.manifestHash };
        const ctx = this._finalizeRelocateRecord(project, cfg, { oldPath, absTarget, cleanMode, hostNodeId });
        fs.rmSync(absOld, { recursive: true, force: true });
        return { ok: true, mode: cleanMode, oldPath, newPath: absTarget, crossDevice, verified, stats, project, context: this._attachFolderHealth(ctx) };
      }
    } else if (cleanMode === 'copy') {
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });
      const srcSum = countAndHashDirectory(absOld);
      fs.cpSync(absOld, absTarget, { recursive: true, force: allowMerge, errorOnExist: !allowMerge });
      const dstSum = countAndHashDirectory(absTarget);
      if (!allowMerge && (dstSum.fileCount !== srcSum.fileCount || dstSum.totalBytes !== srcSum.totalBytes)) {
        throw makeContextError('Kiểm tra bản sao thất bại, số file hoặc dung lượng không khớp.', 'PROJECT_FOLDER_VERIFY_FAILED', 500);
      }
      verified = true;
      stats = { fileCount: srcSum.fileCount, totalBytes: srcSum.totalBytes, manifestHash: srcSum.manifestHash };
    }

    const ctx = this._finalizeRelocateRecord(project, cfg, { oldPath, absTarget, cleanMode, hostNodeId });
    return {
      ok: true,
      mode: cleanMode,
      oldPath,
      newPath: absTarget,
      crossDevice,
      verified,
      stats,
      project,
      context: this._attachFolderHealth(ctx)
    };
  }

  async bindOrRelocateFolderAsync(projectId, { targetPath, mode = 'bind', createIfMissing = true, allowMerge = false, hostNodeId = '', onProgress = null } = {}) {
    const { cfg, project } = this._findProject(projectId);
    if (!project) {
      throw makeContextError(`Không tìm thấy dự án "${projectId}".`, 'PROJECT_NOT_FOUND', 404);
    }

    const oldPath = String(project.path || '').trim();
    const { mode: cleanMode, absOld, absTarget } = validateRelocatePaths({ oldPath, targetPath, mode, allowMerge });
    let crossDevice = false;
    let verified = false;
    let stats = null;

    if (cleanMode === 'bind') {
      if (onProgress) onProgress({ phase: 'binding', percent: 50, message: 'Đang kiểm tra & gán thư mục...' });
      if (!fs.existsSync(absTarget)) {
        if (createIfMissing) await fs.promises.mkdir(absTarget, { recursive: true });
        else throw makeContextError(`Thư mục không tồn tại: ${absTarget}`, 'PROJECT_FOLDER_TARGET_MISSING', 404);
      }
      if (!(await fs.promises.stat(absTarget)).isDirectory()) {
        throw makeContextError(`Đường dẫn không phải thư mục: ${absTarget}`, 'PROJECT_FOLDER_INVALID_TARGET', 400);
      }
    } else if (cleanMode === 'move') {
      await fs.promises.mkdir(path.dirname(absTarget), { recursive: true });
      crossDevice = isCrossDeviceMove(absOld, absTarget);
      let renamed = false;
      if (!crossDevice && !allowMerge && !fs.existsSync(absTarget)) {
        try {
          if (onProgress) onProgress({ phase: 'moving', percent: 60, message: 'Đang di dời trên cùng ổ đĩa...' });
          await fs.promises.rename(absOld, absTarget);
          renamed = true;
        } catch (err) {
          if (err.code !== 'EXDEV' && err.code !== 'EEXIST' && err.code !== 'EPERM') {
            throw err;
          }
          crossDevice = true;
        }
      }
      if (!renamed) {
        stats = await copyDirectoryAtomicVerified(absOld, absTarget, { allowMerge, onProgress });
        verified = true;
        if (onProgress) onProgress({ phase: 'updating', percent: 92, message: 'Đã xác minh SHA-256! Đang cập nhật cấu hình dự án...' });
        const ctx = this._finalizeRelocateRecord(project, cfg, { oldPath, absTarget, cleanMode, hostNodeId });
        if (onProgress) onProgress({ phase: 'cleaning', percent: 96, message: 'Đang dọn thư mục cũ sau khi xác minh...' });
        await fs.promises.rm(absOld, { recursive: true, force: true });
        if (onProgress) onProgress({ phase: 'done', percent: 100, message: 'Hoàn tất di dời & kiểm tra toàn vẹn!' });
        return { ok: true, mode: cleanMode, oldPath, newPath: absTarget, crossDevice, verified, stats, project, context: this._attachFolderHealth(ctx) };
      }
    } else if (cleanMode === 'copy') {
      await fs.promises.mkdir(path.dirname(absTarget), { recursive: true });
      stats = await copyDirectoryAtomicVerified(absOld, absTarget, { allowMerge, onProgress });
      verified = true;
    }

    if (onProgress) onProgress({ phase: 'updating', percent: 95, message: 'Đang cập nhật cấu hình dự án...' });
    const ctx = this._finalizeRelocateRecord(project, cfg, { oldPath, absTarget, cleanMode, hostNodeId });
    if (onProgress) onProgress({ phase: 'done', percent: 100, message: 'Hoàn tất!' });
    return {
      ok: true,
      mode: cleanMode,
      oldPath,
      newPath: absTarget,
      crossDevice,
      verified,
      stats,
      project,
      context: this._attachFolderHealth(ctx)
    };
  }
}
