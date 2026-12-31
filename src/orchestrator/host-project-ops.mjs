import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { listProjectFiles, safeResolve, getGitSnapshot, runShell, validateWorkerPatch } from '../executor.mjs';

const execFileAsync = promisify(execFile);

// Local Host project helpers (called on the machine that actually hosts the project)
export function getHostProjectTree(config, projectId) {
  if (!config || !Array.isArray(config.projects)) {
    throw new Error('Cấu hình dự án không hợp lệ hoặc thiếu danh sách projects.');
  }
  const cleanId = String(projectId || '').trim();
  if (!cleanId) {
    throw new Error('Thiếu định danh dự án cần lấy cây thư mục.');
  }
  const proj = config.projects.find((p) => p && (p.id === cleanId || p.name === cleanId));
  if (!proj) throw new Error(`Không tìm thấy dự án "${cleanId}" trên máy chủ dự án.`);
  try {
    if (!fs.existsSync(proj.path)) throw new Error(`Thư mục dự án không tồn tại: ${proj.path}`);
    return {
      projectId: proj.id,
      projectName: proj.name,
      projectPath: proj.path,
      files: listProjectFiles(proj.path, 150)
    };
  } catch (err) {
    throw new Error(`Lỗi đọc cây thư mục dự án "${proj.name || cleanId}": ${err.message}`);
  }
}

export function readHostProjectFiles(config, projectId, relPaths = []) {
  if (!config || !Array.isArray(config.projects)) {
    throw new Error('Cấu hình dự án không hợp lệ hoặc thiếu danh sách projects.');
  }
  const cleanId = String(projectId || '').trim();
  if (!cleanId) {
    throw new Error('Thiếu định danh dự án cần đọc tệp.');
  }
  const proj = config.projects.find((p) => p && (p.id === cleanId || p.name === cleanId));
  if (!proj) throw new Error(`Không tìm thấy dự án "${cleanId}".`);
  const results = [];
  const pathsArray = Array.isArray(relPaths) ? relPaths : [];
  for (const rel of pathsArray.slice(0, 20)) {
    try {
      const cleanRel = String(rel || '').replace(/\\/g, '/');
      if (!cleanRel) continue;
      const full = safeResolve(proj.path, cleanRel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const buf = fs.readFileSync(full);
        if (buf.length <= 256 * 1024 && !buf.subarray(0, 2048).includes(0)) {
          results.push({ path: cleanRel, content: buf.toString('utf8') });
        }
      }
    } catch {
      // skip unreadable/out-of-root safely
    }
  }
  return { ok: true, files: results };
}

export function buildUnifiedFileDiff(filePath, beforeText, afterText, { maxDiffBytes = 48 * 1024 } = {}) {
  const cleanPath = String(filePath || '').replace(/\\/g, '/');
  const isNew = beforeText === null || beforeText === undefined;
  const isDeleted = afterText === null || afterText === undefined;
  const splitDiffLines = (txt) => {
    const arr = String(txt).replace(/\r\n/g, '\n').split('\n');
    if (arr.length > 0 && arr[arr.length - 1] === '') arr.pop();
    return arr;
  };
  const oldLines = isNew ? [] : splitDiffLines(beforeText);
  const newLines = isDeleted ? [] : splitDiffLines(afterText);
  const status = isNew ? 'added' : (isDeleted ? 'deleted' : 'modified');

  if (oldLines.join('\n') === newLines.join('\n') && !isNew && !isDeleted) {
    return { path: cleanPath, status: 'unchanged', added: 0, removed: 0, diffText: '' };
  }

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < (oldLines.length - prefix)
    && suffix < (newLines.length - prefix)
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);
  let ops = [];

  if (oldMid.length * newMid.length <= 2_500_000) {
    const n = oldMid.length;
    const m = newMid.length;
    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (oldMid[i] === newMid[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (oldMid[i] === newMid[j]) {
        ops.push({ type: ' ', line: oldMid[i], oldNo: prefix + i + 1, newNo: prefix + j + 1 });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: '-', line: oldMid[i], oldNo: prefix + i + 1, newNo: null });
        i++;
      } else {
        ops.push({ type: '+', line: newMid[j], oldNo: null, newNo: prefix + j + 1 });
        j++;
      }
    }
    while (i < n) {
      ops.push({ type: '-', line: oldMid[i], oldNo: prefix + i + 1, newNo: null });
      i++;
    }
    while (j < m) {
      ops.push({ type: '+', line: newMid[j], oldNo: null, newNo: prefix + j + 1 });
      j++;
    }
  } else {
    ops = [
      ...oldMid.map((line, idx) => ({ type: '-', line, oldNo: prefix + idx + 1, newNo: null })),
      ...newMid.map((line, idx) => ({ type: '+', line, oldNo: null, newNo: prefix + idx + 1 }))
    ];
  }

  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === '+') added++;
    else if (op.type === '-') removed++;
  }

  // Wrap mid ops with up to 3 context lines before & after
  const ctxBeforeStart = Math.max(0, prefix - 3);
  const ctxAfterEnd = Math.min(oldLines.length, oldLines.length - suffix + 3);
  const fullOps = [];
  for (let k = ctxBeforeStart; k < prefix; k++) {
    fullOps.push({ type: ' ', line: oldLines[k], oldNo: k + 1, newNo: k + 1 });
  }
  fullOps.push(...ops);
  const tailOffset = newLines.length - oldLines.length;
  for (let k = oldLines.length - suffix; k < ctxAfterEnd; k++) {
    fullOps.push({ type: ' ', line: oldLines[k], oldNo: k + 1, newNo: k + 1 + tailOffset });
  }

  // Group into cohesive hunks separated by runs of >6 unchanged context lines
  const hunks = [];
  let idx = 0;
  while (idx < fullOps.length) {
    while (idx < fullOps.length && fullOps[idx].type === ' ') idx++;
    if (idx >= fullOps.length) break;
    const start = Math.max(0, idx - 3);
    let end = idx;
    let unchStreak = 0;
    while (end < fullOps.length) {
      if (fullOps[end].type === ' ') unchStreak++;
      else unchStreak = 0;
      if (unchStreak > 6) {
        end -= 3;
        break;
      }
      end++;
    }
    hunks.push(fullOps.slice(start, Math.min(fullOps.length, end)));
    idx = end;
  }

  const headerOld = isNew ? '/dev/null' : `a/${cleanPath}`;
  const headerNew = isDeleted ? '/dev/null' : `b/${cleanPath}`;
  const diffLines = [`--- ${headerOld}`, `+++ ${headerNew}`];
  for (const hunk of hunks) {
    const oldNums = hunk.map((o) => o.oldNo).filter((n) => typeof n === 'number');
    const newNums = hunk.map((o) => o.newNo).filter((n) => typeof n === 'number');
    const oldStart = isNew ? 0 : (oldNums[0] || 1);
    const oldCount = isNew ? 0 : oldNums.length;
    const newStart = isDeleted ? 0 : (newNums[0] || 1);
    const newCount = isDeleted ? 0 : newNums.length;
    diffLines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const o of hunk) {
      diffLines.push(`${o.type}${o.line}`);
    }
  }

  let diffText = diffLines.join('\n');
  if (diffText.length > maxDiffBytes) {
    diffText = `${diffText.slice(0, maxDiffBytes)}\n... (Diff đã được rút gọn do kích thước lớn)`;
  }
  return { path: cleanPath, status, added, removed, diffText };
}

export function countDiffStats(diffText) {
  let added = 0;
  let removed = 0;
  for (const line of String(diffText || '').split('\n')) {
    if (line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}

export async function applyHostProjectPatches(config, projectId, patches = []) {
  const proj = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
  if (!proj) {
    return { ok: false, error: `Không tìm thấy dự án "${projectId}".` };
  }
  const applied = [];
  const rejected = [];
  const fileChanges = [];
  const fileDiffs = [];
  const backupFiles = new Map();

  try {
    for (const p of patches || []) {
      if (!p?.path || typeof p.content !== 'string') continue;
      const cleanRel = String(p.path).replace(/\\/g, '/').replace(/^\/+/, '');
      const full = safeResolve(proj.path, cleanRel);
      const existingContent = fs.existsSync(full) && fs.statSync(full).isFile()
        ? fs.readFileSync(full, 'utf8')
        : null;
      const check = validateWorkerPatch(cleanRel, p.content, existingContent);
      if (!check.ok) {
        rejected.push({ path: cleanRel, reason: check.reason });
        continue;
      }
      if (!backupFiles.has(cleanRel)) {
        backupFiles.set(cleanRel, { exists: existingContent !== null, content: existingContent });
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, p.content, 'utf8');
      applied.push(cleanRel);
      const diffObj = buildUnifiedFileDiff(cleanRel, existingContent, p.content);
      fileChanges.push({
        path: diffObj.path,
        status: diffObj.status,
        added: diffObj.added,
        removed: diffObj.removed
      });
      fileDiffs.push(diffObj);
    }
    const git = await getGitSnapshot(proj.path);
    return { ok: true, applied, rejected, fileChanges, fileDiffs, git };
  } catch (err) {
    // Rollback partially written files in case of unexpected runtime failure
    for (const [relPath, backup] of backupFiles.entries()) {
      try {
        const full = safeResolve(proj.path, relPath);
        if (backup.exists) {
          fs.writeFileSync(full, backup.content, 'utf8');
        } else if (fs.existsSync(full)) {
          fs.unlinkSync(full);
        }
      } catch {
        // ignore rollback cleanup errors
      }
    }
    return {
      ok: false,
      error: `Lỗi áp dụng bản vá dự án: ${err.message}`,
      applied: [],
      rejected
    };
  }
}

export async function getHostProjectFileDiff(config, projectId, relPath) {
  const proj = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
  if (!proj) throw new Error(`Không tìm thấy dự án "${projectId}".`);
  const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleanRel) throw new Error('Thiếu đường dẫn tệp cần xem.');
  const full = safeResolve(proj.path, cleanRel);

  let content = null;
  let existsOnDisk = false;
  if (fs.existsSync(full) && fs.statSync(full).isFile()) {
    existsOnDisk = true;
    const buf = fs.readFileSync(full);
    if (buf.subarray(0, 2048).includes(0)) {
      return {
        ok: true,
        path: cleanRel,
        projectId: proj.id,
        projectName: proj.name,
        status: 'binary',
        added: 0,
        removed: 0,
        diffText: '',
        content: '// Tệp nhị phân — không thể hiển thị dạng văn bản.',
        isBinary: true,
        isGitRepo: false,
        source: 'binary'
      };
    }
    content = buf.toString('utf8').slice(0, 256 * 1024);
  }

  let isGitRepo = false;
  let diffText = '';
  let status = existsOnDisk ? 'modified' : 'deleted';
  let source = 'disk';

  try {
    await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: proj.path, timeout: 4000, windowsHide: true });
    isGitRepo = true;
  } catch {
    isGitRepo = false;
  }

  if (isGitRepo) {
    try {
      const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain', '--', cleanRel], {
        cwd: proj.path,
        timeout: 5000,
        windowsHide: true
      });
      const stCode = statusOut.slice(0, 2);
      if (stCode.includes('?')) {
        status = 'added';
        const gen = buildUnifiedFileDiff(cleanRel, null, content || '');
        diffText = gen.diffText;
        source = 'untracked';
      } else {
        const { stdout: wtDiff } = await execFileAsync('git', ['diff', 'HEAD', '--', cleanRel], {
          cwd: proj.path,
          timeout: 6000,
          maxBuffer: 2 * 1024 * 1024,
          windowsHide: true
        });
        if (wtDiff.trim()) {
          diffText = wtDiff.trim();
          source = 'git-working';
          if (stCode.includes('A')) status = 'added';
          else if (stCode.includes('D')) status = 'deleted';
          else status = 'modified';
        } else {
          const { stdout: headDiff } = await execFileAsync('git', ['show', '--format=', '--patch', 'HEAD', '--', cleanRel], {
            cwd: proj.path,
            timeout: 6000,
            maxBuffer: 2 * 1024 * 1024,
            windowsHide: true
          });
          if (headDiff.trim()) {
            diffText = headDiff.trim();
            source = 'git-head';
            if (/^new file mode/m.test(diffText)) status = 'added';
            else if (/^deleted file mode/m.test(diffText)) status = 'deleted';
            else status = 'modified';
          }
        }
      }
    } catch {
      // ignore git diff error and fall back gracefully
    }
  }

  if (!existsOnDisk && !diffText) {
    return {
      ok: false,
      error: `Không tìm thấy tệp "${cleanRel}" trong dự án "${proj.name}".`
    };
  }

  const stats = countDiffStats(diffText);
  return {
    ok: true,
    path: cleanRel,
    projectId: proj.id,
    projectName: proj.name,
    status,
    added: stats.added,
    removed: stats.removed,
    diffText,
    content: content ?? '',
    isGitRepo,
    source
  };
}

export async function verifyHostProject(config, projectId, verifyCommand = '') {
  const proj = (config.projects || []).find((p) => p.id === projectId || p.name === projectId);
  if (!proj) throw new Error(`Không tìm thấy dự án "${projectId}".`);
  let verifyResult = null;
  if (verifyCommand && verifyCommand.trim() && !/\bgit\s+push\b/i.test(verifyCommand)) {
    verifyResult = await runShell(verifyCommand.trim(), proj.path, 90000);
  }
  const git = await getGitSnapshot(proj.path);
  return { ok: true, verifyResult, git };
}
