import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { exec, execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';
import {
  isInvalidModelError,
  parseAvailableModelsFromOutput,
  classifyModelTiers
} from './model-catalog.mjs';
import { openUrlOnMachine, setClipboardText } from './control.mjs';
import { extractNasActionsFromReply } from './nas-webdav.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { assertPathWithinRealRoot } from './files.mjs';
import { getWorkerFileCharBudget, unloadOllamaModelBestEffort } from './routing/index.mjs';
import { validateAiShellCommand, resolveEffectiveShellCwd, isShellEngine, resolvePureShellCommand } from './swarm-stability-guards.mjs';

export { getWorkerFileCharBudget, validateAiShellCommand };
import {
  createIsolatedWorktree,
  collectWorktreeChanges,
  runHarnessVerification,
  buildRepairInstruction
} from './dev-worktree.mjs';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.next', 'dist', 'build', '.cache',
  '__pycache__', '.venv', 'venv', 'OllamaModels', 'Ollama', '.tunlink-staging'
]);

export function safeResolve(projectRoot, relPath) {
  const rootNorm = path.resolve(projectRoot);
  const full = path.resolve(rootNorm, relPath);
  return assertPathWithinRealRoot(rootNorm, full, `Path escapes project root: ${relPath}`);
}

const BOGUS_PATCH_PATH_RE = /^(đường\/dẫn|path\/to\/|example\/)/i;
const BOGUS_PATCH_FILE_RE = /(^|\/)file_bị_lỗi\.js$/i;
const PLACEHOLDER_CONTENT_RE = /^(TOÀN BỘ nội dung file mới|Nội dung mới hoặc đã chỉnh sửa|<mã nguồn hoàn chỉnh>|<full updated)/im;
const MISSING_TOOL_OUTPUT_RE = /không có công cụ đọc\/?ghi|không có quyền đọc trực tiếp|không thể truy cập thực tế|no output produced|run ended with no output|không có kết quả.*được đính kèm|không có dữ liệu kết quả kiểm tra thật/i;
const LAZY_STUB_RE = /(\/\/\s*\.\.\.\s*(rest|phần còn lại|giữ nguyên|tương tự|remaining|unchanged|implement|code cũ)|\/\*\s*\.\.\.\s*(rest|phần còn lại|giữ nguyên|tương tự|remaining|unchanged)|#\s*\.\.\.\s*(rest|phần còn lại|giữ nguyên|tương tự)|\bTODO\s*:\s*(implement|bổ sung|tự làm|add|complete|viết tiếp)|bạn có thể tự làm tiếp|phần còn lại bạn tự|tự thay thế tương tự|left as an exercise|fill in the rest|implement the rest here)/i;
const HOLLOW_FAKE_DONE_RE = /^(✅\s*)?(đã\s+(hoàn\s+thành|xong|cập\s+nhật|thực\s+hiện|làm)(?:\s+(?:xong|rồi|hết|tất\s+cả|mọi|các|yêu\s+cầu|tác\s+vụ|công\s+việc|việc))*|done|completed|finished|all\s+done|xong\s+rồi)[!.\s]*$/i;
const EVASIVE_DODGE_RE = /(tôi chỉ là mô hình ngôn ngữ|as an ai language model|bạn hãy tự kiểm tra|hãy tự mở .* để làm|bạn tự thực hiện theo các bước)/i;

export function hasPlaceholderOrMissingTool(text = '') {
  const s = String(text || '').trim();
  if (!s) return true;
  if (MISSING_TOOL_OUTPUT_RE.test(s)) return true;
  if (LAZY_STUB_RE.test(s)) return true;
  if (/^(TOÀN BỘ nội dung|Nội dung mới hoặc đã chỉnh sửa)/i.test(s)) return true;
  return false;
}

export function isLocalAiFailureOrInadequate(reply = '', err = null, { instruction = '' } = {}) {
  if (err) {
    if (err?.code === 'JOB_CANCELLED') return { inadequate: false, reason: '' };
    return { inadequate: true, reason: err.message || 'Local AI gặp lỗi' };
  }
  const text = String(reply || '').trim();
  if (!text) return { inadequate: true, reason: 'Local AI trả về kết quả rỗng' };
  if (/hết ngữ cảnh\/num_ctx|Local AI bị ngắt giữa chừng|Kết nối tới Local AI bị đứt/i.test(text)) {
    return { inadequate: true, reason: 'Local AI bị ngắt hoặc tràn ngữ cảnh (num_ctx)' };
  }
  if (/^(❌\s*)?(Lỗi|Error)\s*:/i.test(text) && text.length < 280) {
    return { inadequate: true, reason: text.slice(0, 140) };
  }
  if (/(tôi không thể thực hiện tác vụ|vượt quá giới hạn ngữ cảnh|quá phức tạp để tôi xử lý|cannot complete this complex task|context length exceeded|out of memory|cuda out of memory|không đủ khả năng xử lý)/i.test(text) && text.length < 600) {
    return { inadequate: true, reason: 'Local AI báo vượt quá khả năng xử lý' };
  }
  if (LAZY_STUB_RE.test(text)) {
    return { inadequate: true, reason: 'Local AI trả lời qua loa / chứa placeholder bỏ dở' };
  }
  if (((text.match(/```/g) || []).length % 2) === 1) {
    return { inadequate: true, reason: 'Local AI bị cắt cụt giữa khối mã' };
  }
  if (String(instruction || '').trim().length >= 40 && text.length < 95 && !/```/.test(text) && HOLLOW_FAKE_DONE_RE.test(text)) {
    return { inadequate: true, reason: 'Local AI báo xong hình thức nhưng không có kết quả thực tế' };
  }
  if (text.length < 480 && !/```/.test(text) && EVASIVE_DODGE_RE.test(text)) {
    return { inadequate: true, reason: 'Local AI né tránh / đẩy việc ngược lại cho người dùng' };
  }
  return { inadequate: false, reason: '' };
}

export function validateWorkerPatch(relPath, content, existingContent = null) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean) return { ok: false, reason: 'Đường dẫn file trống.' };
  if (BOGUS_PATCH_PATH_RE.test(clean) || BOGUS_PATCH_FILE_RE.test(clean)) {
    return { ok: false, reason: `Từ chối đường dẫn giả/mẫu: ${clean}` };
  }
  if (typeof content !== 'string') {
    return { ok: false, reason: `Nội dung patch không phải chuỗi cho ${clean}` };
  }
  const trimmed = content.trim();
  if (!trimmed && /\.(js|mjs|cjs|ts|json|html|css|md)$/i.test(clean)) {
    return { ok: false, reason: `Từ chối ghi nội dung rỗng vào ${clean}` };
  }
  if (PLACEHOLDER_CONTENT_RE.test(trimmed) || (trimmed.length < 240 && /(TOÀN BỘ nội dung file mới|Nội dung mới hoặc đã chỉnh sửa)/i.test(trimmed))) {
    return { ok: false, reason: `Phát hiện nội dung mẫu/placeholder trong patch cho ${clean}` };
  }
  if (
    typeof existingContent === 'string' &&
    existingContent.length > 250 &&
    trimmed.length < 140 &&
    trimmed.length < existingContent.length * 0.25
  ) {
    return { ok: false, reason: `Patch rút ngắn bất thường file ${clean} (${existingContent.length} → ${trimmed.length} ký tự)` };
  }
  if (/\.json$/i.test(clean)) {
    try {
      JSON.parse(content);
    } catch (err) {
      return { ok: false, reason: `Patch JSON không hợp lệ (${clean}): ${err.message}` };
    }
  }
  if (/\.(mjs|js|cjs)$/i.test(clean)) {
    const looksEsm = /^\s*(import|export)\b/m.test(content) || /\.mjs$/i.test(clean);
    if (!looksEsm) {
      try {
        new vm.Script(content, { filename: clean });
        return { ok: true };
      } catch {
        // Fall through to ESM syntax check below in case .js file uses ESM syntax
      }
    }
    try {
      execFileSync(process.execPath, ['--input-type=module', '--check'], {
        input: content,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 5000,
        windowsHide: true
      });
    } catch (err) {
      const msg = String(err?.stderr || err?.message || 'SyntaxError').split('\n')[0].slice(0, 180);
      return { ok: false, reason: `Patch JS/ESM lỗi cú pháp (${clean}): ${msg}` };
    }
  }
  return { ok: true };
}

export function listProjectFiles(projectRoot, maxFiles = 150) {
  const results = [];
  function walk(dir, depth) {
    if (depth > 4 || results.length >= maxFiles) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(projectRoot, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        results.push(rel + '/');
        walk(full, depth + 1);
      } else {
        results.push(rel);
      }
    }
  }
  walk(projectRoot, 0);
  return results;
}

export async function getGitSnapshot(projectRoot) {
  try {
    const env = getEnhancedEnv();
    const [{ stdout: status }, { stdout: diffStat }, { stdout: branch }] = await Promise.all([
      execFileAsync('git', ['status', '--short'], { cwd: projectRoot, timeout: 5000, windowsHide: true, env }),
      execFileAsync('git', ['diff', '--stat'], { cwd: projectRoot, timeout: 5000, windowsHide: true, env }),
      execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: projectRoot, timeout: 5000, windowsHide: true, env })
    ]);
    return {
      isGit: true,
      branch: branch.trim(),
      status: status.trim(),
      diffStat: diffStat.trim()
    };
  } catch {
    return { isGit: false, branch: null, status: '', diffStat: '' };
  }
}

export function formatProgressBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatEtaSeconds(sec) {
  const s = Math.round(Number(sec));
  if (!Number.isFinite(s) || s < 0) return '';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}p${rem > 0 ? `${rem}s` : ''}`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}p`;
}

export function parseShellDownloadProgress(line = '') {
  const clean = String(line || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
  if (!clean) return null;

  // yt-dlp: [download]  45.2% of ~120.50MiB at  12.34MiB/s ETA 00:05
  const ytdlp = clean.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?([^\s]+)(?:\s+at\s+([^\s]+))?(?:\s+ETA\s+([^\s]+))?/i);
  if (ytdlp) {
    return {
      percent: Math.min(100, Math.max(0, Math.round(parseFloat(ytdlp[1])))),
      speedText: ytdlp[3] || '',
      etaText: ytdlp[4] || '',
      detail: `${ytdlp[1]}% / ${ytdlp[2]}${ytdlp[3] ? ` • ${ytdlp[3]}` : ''}${ytdlp[4] ? ` • ETA ${ytdlp[4]}` : ''}`
    };
  }

  // aria2c: [#abc 12MiB/100MiB(12%) CN:4 DL:5.2MiB ETA:16s]
  const aria = clean.match(/([0-9.]+[KMGTP]i?B\/[0-9.]+[KMGTP]i?B)\((\d+(?:\.\d+)?)%\)/i);
  if (aria) {
    const dlSpeed = clean.match(/\bDL:([^\s\]]+)/i)?.[1] || '';
    const dlEta = clean.match(/\bETA:([^\s\]]+)/i)?.[1] || '';
    return {
      percent: Math.min(100, Math.max(0, Math.round(parseFloat(aria[2])))),
      speedText: dlSpeed,
      etaText: dlEta,
      detail: `${aria[1]} (${aria[2]}%)${dlSpeed ? ` • ${dlSpeed}/s` : ''}${dlEta ? ` • ETA ${dlEta}` : ''}`
    };
  }

  // ollama pull CLI / pulling ... 42% ... 120 MB/s
  const ollamaCli = clean.match(/(?:pulling|verifying|writing)[^\n]*?\b(\d{1,3}(?:\.\d+)?)%/i);
  if (ollamaCli) {
    const pct = Math.min(100, Math.max(0, Math.round(parseFloat(ollamaCli[1]))));
    const sp = clean.match(/(\d+(?:\.\d+)?\s*[KMGT]?B\/s)/i)?.[1] || '';
    const eta = clean.match(/\b((?:\d+m)?\d+s)\s*$/i)?.[1] || '';
    return {
      percent: pct,
      speedText: sp,
      etaText: eta,
      detail: clean.slice(0, 140)
    };
  }

  // curl --progress / default table (e.g., " 45  120M   45 54.0M    0     0  12.3M/s      0  0:00:09  0:00:04  0:00:05 14.2M")
  const curlTbl = clean.match(/^\s*(\d{1,3})\s+(\d+(?:\.\d+)?[kMGT]?)\s+\d{1,3}\s+(\d+(?:\.\d+)?[kMGT]?)(?:\s+[^\s]+){3}\s+([^\s]+)(?:\s+[^\s]+){3}\s+([^\s]+)\s*$/);
  if (curlTbl) {
    return {
      percent: Math.min(100, Math.max(0, Number(curlTbl[1]))),
      speedText: curlTbl[4] || '',
      etaText: curlTbl[5] && curlTbl[5] !== '--:--:--' ? curlTbl[5] : '',
      detail: `${curlTbl[3]} / ${curlTbl[2]} (${curlTbl[1]}%)${curlTbl[4] ? ` • ${curlTbl[4]}/s` : ''}`
    };
  }

  // Generic curl # / wget / pip / git / apt lines with explicit percentage + optional MB/s
  if (/downloading|receiving objects|resolving deltas|get:|fetch|pulling|#|%|\/s\b/i.test(clean)) {
    const pctMatch = clean.match(/\b(\d{1,3}(?:\.\d+)?)%/);
    if (pctMatch) {
      const pct = Math.min(100, Math.max(0, Math.round(parseFloat(pctMatch[1]))));
      const spMatch = clean.match(/(\d+(?:\.\d+)?\s*(?:[KMGT]i?B|[KMGT]B|kB|B)\/s)/i);
      const etaMatch = clean.match(/(?:eta\s*[:=]?\s*|remaining\s+)(\d+[^\s,;]*)/i);
      return {
        percent: pct,
        speedText: spMatch?.[1] || '',
        etaText: etaMatch?.[1] || '',
        detail: clean.slice(0, 140)
      };
    }
  }
  return null;
}

export function looksLikeNaturalLanguageProse(text = '') {
  const s = String(text || '').trim();
  if (!s) return false;
  const hasShellOps = /[|;&`]|&&|\|\||>>|<<|\$\(/.test(s);
  const firstToken = s.split(/\s+/)[0].replace(/^["']/, '').toLowerCase();
  const knownBins = new Set([
    'git', 'npm', 'npx', 'node', 'python', 'python3', 'pip', 'pip3', 'curl', 'wget',
    'ollama', 'strata', 'bash', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd', 'ls', 'dir',
    'cat', 'type', 'mkdir', 'rm', 'cp', 'mv', 'chmod', 'chown', 'docker', 'systemctl',
    'journalctl', 'nvidia-smi', 'ffmpeg', 'ffprobe', 'aria2c', 'yt-dlp', 'apt', 'apt-get',
    'sudo', 'find', 'grep', 'rg', 'df', 'free', 'top', 'ps', 'kill', 'pkill', 'echo', 'cd',
    'tar', 'unzip', 'zip', '7z', 'ssh', 'scp', 'rsync', 'ping', 'ip', 'ss', 'lsof'
  ]);
  if (knownBins.has(firstToken) || /^[./~]|^[A-Za-z]:\\/.test(s)) {
    return false;
  }
  // Has Vietnamese diacritics (outside simple quoted text) or starts with natural-language request verbs
  const unquoted = s.replace(/"[^"]*"|'[^']*'/g, ' ');
  const hasVietnamese = /[\u00C0-\u1EF9]/.test(unquoted);
  const startsProseVerb = /^(hãy|vui lòng|giúp|kiểm tra|xem|tải|download|cài đặt|install|mở|tìm|chạy thử|phân tích|liệt kê|kiểm|check|list|show|get|open|find|tạo|viết)\b/i.test(s);
  if (!hasShellOps && (hasVietnamese || startsProseVerb || s.split(/\s+/).length >= 5)) {
    return true;
  }
  return false;
}

export function isUnsafeLocalAiCommand(cmd = '') {
  const s = String(cmd || '').trim();
  if (!s) return true;
  if (/(^|[;&|\s])rm\s+-[a-z]*rf[a-z]*\s+\/(\s|$|\*)/i.test(s)) return true;
  if (/(^|[;&|\s])(mkfs(?:\.[a-z0-9]+)?|shutdown|reboot|poweroff|halt|format\s+[a-z]:)\b/i.test(s)) return true;
  if (/:\(\)\s*\{\s*:\|\s*:\s*&\s*\}\s*;/.test(s)) return true;
  if (/\bdd\s+[^\n]*\bof=\/dev\/(?:sd[a-z]|nvme|vd[a-z]|hd[a-z])/i.test(s)) return true;
  return false;
}

export function isLongRunningServerCommand(cmd = '') {
  const s = String(cmd || '').trim();
  if (!s) return false;
  const parts = s.split(/(?:&&|\|\||;)+/).map((p) => p.trim()).filter(Boolean);
  return parts.some((seg) => (
    /^(?:npm\s+(?:run\s+)?(?:start|dev|serve)|yarn\s+(?:run\s+)?(?:start|dev|serve)|pnpm\s+(?:run\s+)?(?:start|dev|serve))\b/i.test(seg) ||
    /^node\s+(?:src\/(?:launcher|server)\.mjs)\b/i.test(seg) ||
    /^(?:npx\s+)?(?:nodemon|vite|next\s+dev)\b/i.test(seg)
  ));
}

export async function runShell(command, cwd, timeoutMs = 120000, extraEnv = null) {
  const guard = validateAiShellCommand(command, cwd);
  if (!guard.ok) {
    return { exitCode: 2, blocked: true, blockCode: guard.code, stdout: '', stderr: guard.reason };
  }
  const env = extraEnv ? { ...getEnhancedEnv(), ...extraEnv } : getEnhancedEnv();
  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env
    });
    return { exitCode: 0, stdout: (stdout || '').trim(), stderr: (stderr || '').trim() };
  } catch (err) {
    return {
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: (err.stdout || '').trim(),
      stderr: (err.stderr || err.message || '').trim()
    };
  }
}

export async function runShellWithProgress(
  command,
  cwd,
  timeoutMs = 300000,
  extraEnv = null,
  { onOutput = null, onDownload = null, downloadId = '', downloadLabel = '', nodeName = '', signal = null, skipAiGuard = false } = {}
) {
  const env = extraEnv ? { ...getEnhancedEnv(), ...extraEnv } : getEnhancedEnv();
  const cmdStr = String(command || '').trim();
  if (!cmdStr) return { exitCode: 1, stdout: '', stderr: 'Lệnh shell rỗng.' };
  if (!skipAiGuard) {
    const guard = validateAiShellCommand(cmdStr, cwd);
    if (!guard.ok) {
      return { exitCode: 2, blocked: true, blockCode: guard.code, stdout: '', stderr: guard.reason };
    }
  }
  const dlId = downloadId || `sh-dl-${crypto.randomBytes(4).toString('hex')}`;
  const isDlLikely = /\b(curl|wget|aria2c|yt-dlp|git\s+clone|pip3?\s+install|npm\s+install|ollama\s+pull|apt(?:-get)?\s+install)\b/i.test(cmdStr);
  const effectiveLabel = downloadLabel || (isDlLikely ? cmdStr.slice(0, 72) : '');

  return new Promise((resolve) => {
    const useDetached = process.platform !== 'win32';
    const child = spawn(cmdStr, {
      cwd: cwd || os.homedir(),
      shell: true,
      detached: useDetached,
      windowsHide: true,
      env
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let lastEmitAt = 0;
    let sawDownloadProgress = false;
    let lastDlPct = null;
    let killTimer = null;
    let forceSettleTimer = null;
    const startedAt = Date.now();

    const killTree = (sig) => {
      if (useDetached && child.pid) {
        try { process.kill(-child.pid, sig); } catch {}
      }
      try { child.kill(sig); } catch {}
    };

    const cleanupTimers = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (forceSettleTimer) clearTimeout(forceSettleTimer);
      if (signal) {
        try { signal.removeEventListener('abort', onAbort); } catch {}
      }
    };
    const onAbort = () => {
      killTree('SIGTERM');
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => {
      killTree('SIGTERM');
      killTimer = setTimeout(() => { killTree('SIGKILL'); }, 1500);
      forceSettleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        if ((sawDownloadProgress || isDlLikely) && typeof onDownload === 'function') {
          onDownload({
            id: dlId,
            kind: 'shell-download',
            label: effectiveLabel || 'Tải xuống',
            nodeName,
            percent: lastDlPct,
            status: 'error',
            detail: 'Timeout: tiến trình đã bị dừng',
            updatedAt: new Date().toISOString()
          });
        }
        const errOut = [stderr.trim(), '[Timeout: tiến trình đã bị dừng]'].filter(Boolean).join('\n');
        resolve({ exitCode: 124, stdout: stdout.trim(), stderr: errOut });
      }, 2500);
    }, Math.max(1000, Number(timeoutMs) || 300000));

    const handleChunk = (isErr, buf) => {
      const text = buf.toString('utf8');
      if (isErr) {
        stderr += text;
        if (stderr.length > 256 * 1024) stderr = stderr.slice(-256 * 1024);
      } else {
        stdout += text;
        if (stdout.length > 512 * 1024) stdout = stdout.slice(-512 * 1024);
      }
      const now = Date.now();
      const lines = text.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
      for (const ln of lines) {
        const dl = parseShellDownloadProgress(ln);
        if (dl && typeof onDownload === 'function') {
          sawDownloadProgress = true;
          lastDlPct = dl.percent;
          onDownload({
            id: dlId,
            kind: 'shell-download',
            label: effectiveLabel || 'Đang tải dữ liệu',
            nodeName,
            percent: dl.percent,
            speedText: dl.speedText,
            etaText: dl.etaText,
            status: 'downloading',
            detail: dl.detail,
            updatedAt: new Date().toISOString()
          });
        }
      }
      if (typeof onOutput === 'function' && now - lastEmitAt >= 400) {
        lastEmitAt = now;
        const preview = (lines[lines.length - 1] || '').slice(0, 140);
        try { onOutput({ preview, stdoutLen: stdout.length, stderrLen: stderr.length, elapsedMs: now - startedAt }); } catch {}
      }
    };

    if (isDlLikely && typeof onDownload === 'function') {
      onDownload({
        id: dlId,
        kind: 'shell-download',
        label: effectiveLabel || 'Đang tải dữ liệu',
        nodeName,
        percent: null,
        status: 'downloading',
        detail: 'Đang kết nối tải xuống...',
        updatedAt: new Date().toISOString()
      });
    }

    child.stdout?.on('data', (c) => handleChunk(false, c));
    child.stderr?.on('data', (c) => handleChunk(true, c));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if ((sawDownloadProgress || isDlLikely) && typeof onDownload === 'function') {
        onDownload({
          id: dlId,
          kind: 'shell-download',
          label: effectiveLabel || 'Tải xuống',
          nodeName,
          percent: lastDlPct,
          status: 'error',
          detail: err.message,
          updatedAt: new Date().toISOString()
        });
      }
      resolve({ exitCode: 1, stdout: stdout.trim(), stderr: (stderr || err.message || '').trim() });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      const exitCode = typeof code === 'number' ? code : 1;
      if ((sawDownloadProgress || isDlLikely) && typeof onDownload === 'function') {
        onDownload({
          id: dlId,
          kind: 'shell-download',
          label: effectiveLabel || 'Tải xuống',
          nodeName,
          percent: exitCode === 0 ? 100 : lastDlPct,
          status: exitCode === 0 ? 'done' : 'error',
          detail: exitCode === 0 ? 'Hoàn tất tải xuống' : `Lỗi (exit ${exitCode})`,
          updatedAt: new Date().toISOString()
        });
      }
      resolve({ exitCode, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

export async function downloadFileWithProgress(
  rawUrl,
  destPath = '',
  { label = '', nodeName = '', onDownload = null, signal = null, timeoutMs = 600000 } = {}
) {
  let parsedUrl;
  try {
    parsedUrl = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`URL không hợp lệ: ${rawUrl}`);
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error(`Chỉ hỗ trợ http/https (nhận ${parsedUrl.protocol})`);
  }

  const rawBase = decodeURIComponent(path.basename(parsedUrl.pathname || '') || '').replace(/[^A-Za-z0-9._-]/g, '-');
  const fileName = rawBase && rawBase !== '.' && rawBase !== '..' ? rawBase : 'download.bin';
  const resolvedDest = destPath
    ? path.resolve(String(destPath).startsWith('~') ? path.join(os.homedir(), String(destPath).slice(1)) : String(destPath))
    : path.join(os.homedir(), 'Downloads', fileName);
  fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });

  const dlId = `http-dl-${crypto.randomBytes(4).toString('hex')}`;
  const effectiveLabel = label || fileName;
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const onExtAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onExtAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), Math.max(15000, Number(timeoutMs) || 600000));

  const emit = (payload) => {
    if (typeof onDownload === 'function') {
      try {
        onDownload({
          id: dlId,
          kind: 'http-download',
          label: effectiveLabel,
          nodeName,
          url: parsedUrl.href,
          destPath: resolvedDest,
          updatedAt: new Date().toISOString(),
          ...payload
        });
      } catch {}
    }
  };

  emit({
    percent: null,
    downloadedBytes: 0,
    totalBytes: 0,
    speedBytesPerSec: 0,
    etaSeconds: null,
    status: 'downloading',
    detail: `Đang kết nối ${parsedUrl.hostname}...`
  });

  let ws = null;
  try {
    const res = await fetch(parsedUrl.href, { signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} khi tải ${parsedUrl.href}`);
    }
    const totalBytes = Math.max(0, Number(res.headers.get('content-length')) || 0);
    ws = fs.createWriteStream(resolvedDest);
    let downloadedBytes = 0;
    let lastEmitAt = 0;

    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      downloadedBytes += buf.length;
      if (!ws.write(buf)) {
        await new Promise((r) => ws.once('drain', r));
      }
      const now = Date.now();
      if (now - lastEmitAt >= 300) {
        lastEmitAt = now;
        const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
        const speedBytesPerSec = Math.round(downloadedBytes / elapsedSec);
        const percent = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : null;
        const etaSeconds = totalBytes > 0 && speedBytesPerSec > 0
          ? Math.max(0, Math.round((totalBytes - downloadedBytes) / speedBytesPerSec))
          : null;
        const detail = [
          totalBytes > 0 ? `${formatProgressBytes(downloadedBytes)} / ${formatProgressBytes(totalBytes)}` : formatProgressBytes(downloadedBytes),
          speedBytesPerSec > 0 ? `${formatProgressBytes(speedBytesPerSec)}/s` : '',
          etaSeconds !== null ? `còn ${formatEtaSeconds(etaSeconds)}` : ''
        ].filter(Boolean).join(' • ');
        emit({
          percent,
          downloadedBytes,
          totalBytes,
          speedBytesPerSec,
          etaSeconds,
          status: 'downloading',
          detail
        });
      }
    }

    await new Promise((resolve, reject) => {
      ws.on('finish', resolve);
      ws.on('error', reject);
      ws.end();
    });

    const durationMs = Date.now() - startedAt;
    const speedBytesPerSec = Math.round(downloadedBytes / Math.max(0.1, durationMs / 1000));
    emit({
      percent: 100,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
      speedBytesPerSec,
      etaSeconds: 0,
      status: 'done',
      detail: `Đã tải ${formatProgressBytes(downloadedBytes)} (${(durationMs / 1000).toFixed(1)}s)`
    });

    return {
      ok: true,
      id: dlId,
      path: resolvedDest,
      fileName,
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
      durationMs
    };
  } catch (err) {
    if (ws) {
      try { ws.destroy(); } catch {}
    }
    emit({
      percent: null,
      status: 'error',
      detail: err?.message || 'Lỗi tải file'
    });
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) {
      try { signal.removeEventListener('abort', onExtAbort); } catch {}
    }
  }
}

export async function pullOllamaModelWithProgress(
  ollamaUrl,
  modelName,
  { nodeName = '', headers = null, onDownload = null, signal = null, connectTimeoutMs = 30000, stallTimeoutMs = 120000 } = {}
) {
  const baseUrl = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const cleanModel = String(modelName || '').trim();
  if (!cleanModel) throw new Error('Thiếu tên model Ollama cần tải.');

  const dlId = `ollama-pull-${cleanModel.replace(/[^a-z0-9._:-]/gi, '_')}`;
  const startedAt = Date.now();
  const emit = (payload) => {
    if (typeof onDownload === 'function') {
      try {
        onDownload({
          id: dlId,
          kind: 'ollama-pull',
          label: `Tải model Ollama: ${cleanModel}`,
          nodeName,
          updatedAt: new Date().toISOString(),
          ...payload
        });
      } catch {}
    }
  };

  emit({
    percent: null,
    downloadedBytes: 0,
    totalBytes: 0,
    speedBytesPerSec: 0,
    etaSeconds: null,
    status: 'downloading',
    detail: `Đang kết nối Ollama (${cleanModel})...`
  });

  const ac = new AbortController();
  let timedOutReason = '';
  let connectTimer = null;
  let stallTimer = null;
  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    if (stallTimeoutMs > 0) {
      stallTimer = setTimeout(() => {
        timedOutReason = 'stall';
        try { ac.abort(); } catch {}
      }, stallTimeoutMs);
      stallTimer.unref?.();
    }
  };
  const onExtAbort = () => {
    try { ac.abort(signal?.reason || Object.assign(new Error('Đã dừng tải model.'), { code: 'JOB_CANCELLED' })); } catch {}
  };
  if (signal) {
    if (signal.aborted) onExtAbort();
    else signal.addEventListener('abort', onExtAbort, { once: true });
  }

  try {
    if (connectTimeoutMs > 0) {
      connectTimer = setTimeout(() => {
        timedOutReason = 'connect';
        try { ac.abort(); } catch {}
      }, connectTimeoutMs);
      connectTimer.unref?.();
    }
    const res = await fetch(`${baseUrl}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers || {}) },
      body: JSON.stringify({ name: cleanModel, stream: true }),
      signal: ac.signal
    });
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Ollama pull HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let lastEmitAt = 0;
    let lastStatus = 'pulling';
    let lastCompleted = 0;
    let lastTotal = 0;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let obj;
      try { obj = JSON.parse(trimmed); } catch { return; }
      if (obj?.error) throw new Error(String(obj.error));
      if (obj?.status) lastStatus = String(obj.status);
      if (typeof obj?.completed === 'number') lastCompleted = obj.completed;
      if (typeof obj?.total === 'number') lastTotal = obj.total;

      const now = Date.now();
      if (now - lastEmitAt >= 300 || lastStatus === 'success') {
        lastEmitAt = now;
        const percent = lastTotal > 0 ? Math.min(100, Math.round((lastCompleted / lastTotal) * 100)) : null;
        const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
        const speedBytesPerSec = lastCompleted > 0 ? Math.round(lastCompleted / elapsedSec) : 0;
        const etaSeconds = lastTotal > 0 && speedBytesPerSec > 0
          ? Math.max(0, Math.round((lastTotal - lastCompleted) / speedBytesPerSec))
          : null;
        const detail = [
          lastStatus,
          lastTotal > 0 ? `${formatProgressBytes(lastCompleted)} / ${formatProgressBytes(lastTotal)}` : '',
          speedBytesPerSec > 0 ? `${formatProgressBytes(speedBytesPerSec)}/s` : '',
          etaSeconds !== null ? `còn ${formatEtaSeconds(etaSeconds)}` : ''
        ].filter(Boolean).join(' • ');
        emit({
          percent,
          downloadedBytes: lastCompleted,
          totalBytes: lastTotal,
          speedBytesPerSec,
          etaSeconds,
          status: 'downloading',
          detail
        });
      }
    };

    resetStallTimer();
    for await (const chunk of res.body) {
      resetStallTimer();
      buffer += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer) handleLine(buffer);

    const durationMs = Date.now() - startedAt;
    emit({
      percent: 100,
      downloadedBytes: lastCompleted || lastTotal,
      totalBytes: lastTotal || lastCompleted,
      speedBytesPerSec: 0,
      etaSeconds: 0,
      status: 'done',
      detail: `Đã tải xong ${cleanModel} (${(durationMs / 1000).toFixed(1)}s)`
    });
    return { ok: true, model: cleanModel, status: lastStatus, durationMs };
  } catch (err) {
    let finalErr = err;
    if (timedOutReason === 'connect') {
      finalErr = new Error(`Ollama (${baseUrl}) không phản hồi sau ${Math.round(connectTimeoutMs / 1000)}s.`);
    } else if (timedOutReason === 'stall') {
      finalErr = new Error(`Tải model "${cleanModel}" bị treo (không có dữ liệu mới sau ${Math.round(stallTimeoutMs / 1000)}s).`);
    } else if (signal?.aborted) {
      finalErr = Object.assign(new Error('Đã dừng tải model.'), { code: 'JOB_CANCELLED' });
    }
    emit({
      percent: null,
      status: finalErr?.code === 'JOB_CANCELLED' ? 'cancelled' : 'error',
      error: finalErr.message,
      detail: finalErr?.message || 'Lỗi tải model Ollama'
    });
    throw finalErr;
  } finally {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
    if (signal) {
      try { signal.removeEventListener('abort', onExtAbort); } catch {}
    }
  }
}

/**
 * AI Hub (Go) khai báo ChatRequest.Model là `string`. Nếu client gửi model dạng object
 * (ví dụ { id, name } từ model picker) thì AI Hub trả 400:
 * "json: cannot unmarshal object into Go struct field .ChatRequest.model of type string".
 * Helper này ép mọi biến thể model (object lồng nhau / array / null) về đúng 1 chuỗi id.
 */
export function coerceModelName(value) {
  let cur = value;
  for (let i = 0; i < 5 && cur != null && typeof cur === 'object'; i++) {
    if (Array.isArray(cur)) { cur = cur[0]; continue; }
    cur = cur.id ?? cur.model ?? cur.modelId ?? cur.modelName ?? cur.model_name ?? cur.name ?? cur.slug ?? '';
  }
  if (cur == null) return '';
  return String(cur).trim();
}

/**
 * Local AI (Ollama) đôi khi nhận kết nối nhưng không bao giờ đẩy dòng NDJSON đầu tiên
 * (model đang tải, scheduler kẹt, VRAM tràn) -> client treo đúng `idleTimeoutMs` (300s)
 * rồi swarm worker trả 500. Wrapper này probe nhanh /api/version trước khi gọi và chuẩn hoá
 * lỗi thành code (LOCAL_AI_UNAVAILABLE / LOCAL_AI_TIMEOUT) để tầng điều phối biết đường
 * fallback/escalate thay vì sập cứng.
 */
export async function callOllamaChatGuarded(aiEndpoint, authHeaders, rawModel, messages, options = {}) {
  const opts = (options && typeof options === 'object') ? { ...options } : {};
  const base = String(aiEndpoint || '').replace(/\/api\/chat\/?$/, '');
  const probeTimeoutMs = Math.max(1000, Number(opts.probeTimeoutMs) || 5000);
  if (opts.skipHealthProbe !== true && base) {
    try {
      const probe = await fetch(`${base}/api/version`, { signal: AbortSignal.timeout(probeTimeoutMs) });
      if (!probe.ok) {
        const pe = new Error(`Local AI (${base}) trả về HTTP ${probe.status} khi kiểm tra kết nối.`);
        pe.code = 'LOCAL_AI_UNAVAILABLE';
        throw pe;
      }
    } catch (probeErr) {
      if (probeErr && probeErr.code === 'LOCAL_AI_UNAVAILABLE') throw probeErr;
      const pe = new Error(
        (probeErr && probeErr.name === 'AbortError')
          ? `Local AI (${base}) không phản hồi sau ${Math.round(probeTimeoutMs / 1000)}s (server treo hoặc đang bận xử lý request khác).`
          : `Không kết nối được Local AI (${base}): ${(probeErr && probeErr.message) || probeErr}`
      );
      pe.code = 'LOCAL_AI_UNAVAILABLE';
      throw pe;
    }
  }
  try {
    return await callOllamaChat(aiEndpoint, authHeaders, rawModel, messages, opts);
  } catch (err) {
    const msg = String((err && err.message) || '');
    const cancelled = /user-cancelled|Đã dừng Local AI/i.test(msg) || (err && err.code === 'JOB_CANCELLED');
    if (!cancelled && /thời gian chờ|quá thời gian|timeout|idle|ECONNREFUSED|ECONNRESET|fetch failed|socket hang up/i.test(msg)) {
      const te = new Error(`Local AI (${base}) không trả về dữ liệu trong thời gian cho phép — model có thể đang tải hoặc server bị kẹt.`);
      te.code = 'LOCAL_AI_TIMEOUT';
      te.cause = err;
      throw te;
    }
    throw err;
  }
}

const THINKING_OLLAMA_MODEL_RE = /(?:^|[/:_-])(qwen3(?:\.\d+)?|qwen4|deepseek-r1|qwq|magistral|gpt-oss|thinking)(?:[:/_-]|$)/i;

export function isThinkingCapableOllamaModel(modelName = '') {
  return THINKING_OLLAMA_MODEL_RE.test(String(modelName || '').trim());
}

export async function callOllamaChat(aiEndpoint, authHeaders, rawModel, messages, options = {}) {
  const model = coerceModelName(rawModel);
  const headers = { 'Content-Type': 'application/json', ...(authHeaders || {}) };
  const modelOpts = {
    temperature: typeof options.temperature === 'number' ? options.temperature : 0.2
  };
  // Always transmit explicit options.num_ctx when calling Ollama (unless explicitly omitted),
  // preventing silent fallback to Ollama's low server default.
  const reqCtx = Number(options.numCtx);
  if (options.omitNumCtx !== true) {
    const envCtx = Number(process.env.OLLAMA_CONTEXT_LENGTH) || 0;
    modelOpts.num_ctx = Number.isFinite(reqCtx) && reqCtx >= 1024
      ? Math.round(reqCtx)
      : Math.max(8192, Math.round(envCtx || 8192));
  }

  // Streaming mode (NDJSON): avoids undici's fixed 300s headersTimeout/bodyTimeout that silently
  // killed long Local AI generations ("chạy 1 chút rồi ngưng"). Timeout is now IDLE-based: it only
  // fires when Ollama sends nothing for `idleTimeoutMs` (model loading / stuck), plus a generous hard cap.
  const controller = new AbortController();
  const useFetch = typeof options.fetchFn === 'function' ? options.fetchFn : fetch;
  const baseOllamaUrl = String(aiEndpoint || '').replace(/\/api\/chat\/?$/i, '').replace(/\/+$/, '');
  const isHeavyLocalModel = /(?:3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]|1[0-9]{2})b|qwen4/i.test(String(model || ''));
  const defaultIdleMs = isHeavyLocalModel ? 480000 : 300000;
  const minIdleMs = options._allowShortTimeout === true ? 20 : 15000;
  const idleTimeoutMs = Math.max(minIdleMs, Number(options.idleTimeoutMs) || Number(options.timeoutMs) || defaultIdleMs);
  const totalTimeoutMs = Math.max(idleTimeoutMs, Number(options.totalTimeoutMs) || 30 * 60 * 1000);
  let abortReason = '';
  let idleTimer = null;
  const externalSignal = options.signal || null;
  const onExternalAbort = () => {
    abortReason = 'user-cancelled';
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      const ce = new Error('Đã dừng Local AI theo yêu cầu người dùng.');
      ce.code = 'JOB_CANCELLED';
      throw ce;
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { abortReason = 'idle'; controller.abort(); }, idleTimeoutMs);
  };
  const totalTimer = setTimeout(() => { abortReason = 'total'; controller.abort(); }, totalTimeoutMs);
  const cleanup = () => {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
    if (externalSignal) {
      try { externalSignal.removeEventListener('abort', onExternalAbort); } catch {}
    }
  };
  const makeCancelledError = () => {
    const ce = new Error('Đã dừng Local AI theo yêu cầu người dùng.');
    ce.code = 'JOB_CANCELLED';
    return ce;
  };
  const timeoutLabel = () => (abortReason === 'total'
    ? `Vượt giới hạn tổng ${Math.round(totalTimeoutMs / 60000)} phút`
    : `Không nhận được dữ liệu trong ${Math.round(idleTimeoutMs / 1000)}s`);
  armIdle();

  const payload = {
    model,
    messages,
    stream: true,
    options: modelOpts
  };
  const rawKeep = String(options.keepAlive ?? '').trim();
  if (/^(-1|0|\d+[smhd])$/i.test(rawKeep)) {
    payload.keep_alive = rawKeep === '-1' ? -1 : (rawKeep === '0' ? 0 : rawKeep);
  }
  if (typeof options.think === 'boolean' && isThinkingCapableOllamaModel(model)) {
    payload.think = options.think;
  }

  const triggerUnloadOnTimeout = () => {
    if (abortReason === 'idle' || abortReason === 'total' || options.unloadOnAbort === true) {
      unloadOllamaModelBestEffort({
        ollamaUrl: baseOllamaUrl,
        model,
        authHeaders: headers,
        fetchFn: useFetch
      }).catch(() => {});
    }
  };

  const doOllamaFetch = async () => {
    try {
      return await useFetch(aiEndpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify(payload)
      });
    } catch (err) {
      cleanup();
      if (abortReason === 'user-cancelled' || externalSignal?.aborted) {
        if (options.unloadOnAbort === true) triggerUnloadOnTimeout();
        throw makeCancelledError();
      }
      if (err?.name === 'AbortError' || abortReason === 'idle' || abortReason === 'total') {
        triggerUnloadOnTimeout();
      }
      const detail = err?.name === 'AbortError'
        ? `Quá thời gian chờ (${timeoutLabel()})`
        : (err?.cause?.code || err?.cause?.message || err?.message || 'fetch failed');
      throw new Error(`Không kết nối được AI (${aiEndpoint}): ${detail}`);
    }
  };

  let res = await doOllamaFetch();

  if (!res.ok) {
    let text = await res.text().catch(() => '');
    if (res.status === 400 && payload.think !== undefined && /think/i.test(text)) {
      delete payload.think;
      armIdle();
      res = await doOllamaFetch();
      if (!res.ok) {
        cleanup();
        text = await res.text().catch(() => '');
        throw new Error(`AI Hub error (${res.status}): ${text.slice(0, 300)}`);
      }
    } else {
      cleanup();
      throw new Error(`AI Hub error (${res.status}): ${text.slice(0, 300)}`);
    }
  }

  const ct = String(res.headers.get('content-type') || '');
  const onMetricsFn = typeof options.onMetrics === 'function' ? options.onMetrics : null;
  const emitOllamaMetrics = (obj) => {
    const evalCount = Number(obj?.eval_count);
    const evalDuration = Number(obj?.eval_duration);
    if (Number.isFinite(evalCount) && evalCount > 0 && Number.isFinite(evalDuration) && evalDuration > 0) {
      const tok_per_sec = Number((evalCount / (evalDuration / 1e9)).toFixed(1));
      if (onMetricsFn) {
        try { onMetricsFn({ tok_per_sec, eval_count: evalCount, eval_duration: evalDuration }); } catch {}
      }
      return tok_per_sec;
    }
    return null;
  };
  // Some proxies/peers may still answer with a single JSON body (non-stream) → handle gracefully.
  if (!res.body || (ct.includes('application/json') && !ct.includes('ndjson'))) {
    try {
      const data = await res.json();
      emitOllamaMetrics(data);
      return finalizeOllamaReply(
        data.message?.content || data.choices?.[0]?.message?.content || '',
        data.message?.thinking || '',
        data.done_reason || ''
      );
    } finally {
      cleanup();
    }
  }

  let content = '';
  let thinking = '';
  let doneReason = '';
  let buffer = '';
  let lastDeltaAt = 0;
  let lastDeltaLen = 0;
  const onDeltaFn = typeof options.onDelta === 'function' ? options.onDelta : null;
  const emitDelta = (force = false) => {
    if (!onDeltaFn) return;
    const now = Date.now();
    const totalLen = content.length + thinking.length;
    if (!force && (totalLen <= lastDeltaLen || now - lastDeltaAt < 350)) return;
    if (force && totalLen === 0) return;
    lastDeltaAt = now;
    lastDeltaLen = totalLen;
    try { onDeltaFn({ content, thinking }); } catch {}
  };
  const decoder = new TextDecoder();
  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj;
    try { obj = JSON.parse(trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed); } catch { return; }
    if (obj?.error) throw new Error(`AI Hub error: ${String(obj.error).slice(0, 300)}`);
    if (obj?.message?.content) content += obj.message.content;
    if (obj?.message?.thinking) thinking += obj.message.thinking;
    if (obj?.done) {
      doneReason = obj.done_reason || doneReason || 'stop';
      emitOllamaMetrics(obj);
    }
    emitDelta(false);
  };
  try {
    for await (const chunk of res.body) {
      armIdle();
      buffer += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer) handleLine(buffer);
    emitDelta(true);
  } catch (err) {
    cleanup();
    if (abortReason === 'user-cancelled' || externalSignal?.aborted) {
      throw makeCancelledError();
    }
    if (err?.name === 'AbortError' || abortReason) {
      triggerUnloadOnTimeout();
      // Keep partial answer instead of throwing it away.
      if (content.trim()) {
        return `${content.trim()}\n\n⚠️ *(Local AI bị ngắt giữa chừng: ${timeoutLabel()} — câu trả lời có thể chưa đầy đủ)*`;
      }
      throw new Error(`Không kết nối được AI (${aiEndpoint}): Quá thời gian chờ (${timeoutLabel()})`);
    }
    if (content.trim() && !String(err?.message || '').startsWith('AI Hub error')) {
      return `${content.trim()}\n\n⚠️ *(Kết nối tới Local AI bị đứt giữa chừng: ${err?.cause?.code || err?.message || 'stream error'})*`;
    }
    throw err;
  }
  cleanup();
  return finalizeOllamaReply(content, thinking, doneReason);
}

function finalizeOllamaReply(content, thinking, doneReason) {
  let out = String(content || '');
  // Thinking models (qwen3, deepseek-r1...) may spend the whole budget on <think> → empty content.
  if (!out.trim() && String(thinking || '').trim()) {
    out = String(thinking).trim();
  }
  if (doneReason === 'length') {
    out = `${out.trimEnd()}\n\n⚠️ *(Local AI dừng vì hết ngữ cảnh/num_ctx — hãy tăng "num_ctx" trong cài đặt Chat hoặc giảm số tin nhắn nhớ ngữ cảnh)*`;
  }
  return out;
}

export function extractJsonObject(text) {
  const str = String(text || '');
  const fenced = str.match(/```json\s*([\s\S]*?)```/i) || str.match(/```\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : str;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

const CLI_MODEL_FLAG_ERROR_RE = /unknown option|unrecognized (option|argument)|unexpected argument.*(--model|-m)|invalid option/i;
const CLI_RATE_LIMIT_RE = /(429|rate[ _-]?limit|too[ _-]?many[ _-]?requests|resource[ _-]?exhausted|quota(?:[ _-]?(?:exceeded|limit|reached|exhausted|depleted|full))?|out of quota|usage[ _-]?limit|credit balance|insufficient[ _-]?quota|limit reached|hit your limit|reached (?:your |the )?limit|(?:daily|weekly|hourly|5-hour|session|window|message|usage|spend|monthly)[ _-]?(?:limit|cap|quota)|resets? (?:in|at)\b|at capacity|capacity[ _-]?exhausted|service[ _-]?unavailable|overloaded|exhausted|billing|try again in|token limit|out of credits|exceeded your current quota|hết quota|hết hạn mức|chạm giới hạn|đang cooldown|không có phần mềm cli|thất bại hoặc hết hạn mức)/i;

export function isCliQuotaError(text) {
  return CLI_RATE_LIMIT_RE.test(String(text || ''));
}

export function escapeWinCmdQuoted(value) {
  return String(value ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1')
    .replace(/%/g, '%%');
}

// Run ANY external AI Coding CLI: agy | claude | opencode | codex | gemini
// Supports optional `customEnv` for multi-account isolated profiles & `model` for automatic CLI model rotation!
export async function runCliAgent({
  engine,
  instruction,
  cwd,
  continueLast = false,
  timeoutMs = 300000,
  customEnv = null,
  model = '',
  onInvalidModel = null
}) {
  const initialModel = String(model || '').trim();
  const isWin = process.platform === 'win32';

  const buildCommand = (overrideModel) => {
    const useModel = String(overrideModel || '').trim();
    const withModel = Boolean(useModel);
    let bin = engine;
    let args = [];
    if (engine === 'agy') {
      bin = isWin ? 'agy.cmd' : 'agy';
      args = ['-p', instruction, '--mode', 'accept-edits', '--output-format', 'text'];
      if (withModel) args.push('--model', useModel);
      if (continueLast) args.unshift('-c');
    } else if (engine === 'claude') {
      bin = isWin ? 'claude.cmd' : 'claude';
      args = ['-p', instruction, '--dangerously-skip-permissions'];
      if (withModel) args.push('--model', useModel);
      if (continueLast) args.unshift('--continue');
    } else if (engine === 'opencode') {
      bin = isWin ? 'opencode.cmd' : 'opencode';
      args = withModel ? ['run', '-m', useModel, instruction] : ['run', instruction];
    } else if (engine === 'codex') {
      bin = isWin ? 'codex.cmd' : 'codex';
      args = withModel ? ['exec', '-m', useModel, instruction] : ['exec', instruction];
    } else if (engine === 'gemini') {
      bin = isWin ? 'gemini.cmd' : 'gemini';
      args = withModel ? ['-m', useModel, '-p', instruction, '--yolo'] : ['-p', instruction, '--yolo'];
    } else if (engine === 'openclaw') {
      bin = isWin ? 'openclaw.cmd' : 'openclaw';
      args = ['agent', '--message', instruction];
    } else if (engine === 'hermes') {
      bin = isWin ? 'hermes.exe' : 'hermes';
      args = ['chat', '-q', instruction];
    } else {
      throw new Error(`Engine CLI không hỗ trợ: ${engine}`);
    }
    return { bin, args, useModel, withModel };
  };

  const execOnce = async (overrideModel) => {
    const { bin, args, useModel, withModel } = buildCommand(overrideModel);
    const enhEnv = getEnhancedEnv();
    const runEnv = customEnv ? { ...enhEnv, ...customEnv } : { ...enhEnv };
    if (customEnv?.PATH && enhEnv.PATH && customEnv.PATH !== enhEnv.PATH) {
      runEnv.PATH = `${customEnv.PATH}${path.delimiter}${enhEnv.PATH}`;
    }
    if (useModel) {
      runEnv.TUNLINK_CLI_MODEL = useModel;
      if (engine === 'agy') runEnv.AGY_MODEL = useModel;
    } else {
      delete runEnv.TUNLINK_CLI_MODEL;
      if (engine === 'agy') delete runEnv.AGY_MODEL;
    }
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        env: runEnv
      });
      return {
        exitCode: 0,
        usedModel: useModel,
        output: (stdout || '').trim() || (stderr || '').trim() || `${engine} đã hoàn thành tác vụ.`,
        logs: stderr ? [stderr.trim()] : []
      };
    } catch (err) {
      // Fallback on Windows when .cmd isn't resolved directly
      if (isWin && err.code === 'ENOENT') {
        const safeInstr = escapeWinCmdQuoted(instruction);
        const safeModel = escapeWinCmdQuoted(useModel);
        let fullCmd = `${engine} "${safeInstr}"`;
        if (engine === 'agy') {
          fullCmd = `agy ${continueLast ? '-c ' : ''}-p "${safeInstr}" --mode accept-edits --output-format text${withModel ? ` --model "${safeModel}"` : ''}`;
        } else if (engine === 'claude') {
          fullCmd = `claude ${continueLast ? '--continue ' : ''}-p "${safeInstr}" --dangerously-skip-permissions${withModel ? ` --model "${safeModel}"` : ''}`;
        } else if (engine === 'opencode') {
          fullCmd = withModel ? `opencode run -m "${safeModel}" "${safeInstr}"` : `opencode run "${safeInstr}"`;
        } else if (engine === 'codex') {
          fullCmd = withModel ? `codex exec -m "${safeModel}" "${safeInstr}"` : `codex exec "${safeInstr}"`;
        } else if (engine === 'gemini') {
          fullCmd = withModel ? `gemini -m "${safeModel}" -p "${safeInstr}" --yolo` : `gemini -p "${safeInstr}" --yolo`;
        }
        try {
          const { stdout, stderr } = await execAsync(fullCmd, {
            cwd,
            timeout: Math.max(1000, Number(timeoutMs) || 180000),
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
            env: runEnv
          });
          return {
            exitCode: 0,
            usedModel: useModel,
            output: (stdout || stderr || `${engine} đã hoàn thành.`).trim(),
            logs: stderr ? [stderr.trim()] : []
          };
        } catch (shErr) {
          const shNotFound = shErr.code === 'ENOENT' || /not recognized|command not found/i.test(`${shErr.stderr || ''} ${shErr.message || ''}`);
          return {
            exitCode: typeof shErr.code === 'number' ? shErr.code : 1,
            notInstalled: shNotFound,
            usedModel: useModel,
            output: shNotFound
              ? `${engine} chưa được cài đặt trên máy này (không tìm thấy lệnh "${bin}").`
              : (shErr.stdout || shErr.stderr || shErr.message || `Lỗi chạy ${engine}`).trim(),
            logs: shErr.stderr && !shNotFound ? [shErr.stderr.trim()] : []
          };
        }
      }
      if (err.code === 'ENOENT') {
        return {
          exitCode: 1,
          notInstalled: true,
          usedModel: useModel,
          output: `${engine} chưa được cài đặt trên máy này (không tìm thấy lệnh "${bin}").`,
          logs: []
        };
      }
      return {
        exitCode: typeof err.code === 'number' ? err.code : 1,
        usedModel: useModel,
        output: (err.stdout || err.stderr || err.message || `Lỗi chạy ${engine}`).trim(),
        logs: err.stderr ? [err.stderr.trim()] : []
      };
    }
  };

  const firstRes = await execOnce(initialModel);
  if (initialModel && firstRes.exitCode !== 0) {
    const combined = `${firstRes.output || ''}\n${(firstRes.logs || []).join('\n')}`;

    // Case A: CLI rejected an obsolete / invalid / retired model (e.g. agy "invalid model selection ... Available models: ...")
    if (isInvalidModelError(combined)) {
      const discovered = parseAvailableModelsFromOutput(combined);
      const tiers = classifyModelTiers(discovered);
      let replacement = '';
      if (typeof onInvalidModel === 'function') {
        try {
          const healed = onInvalidModel({
            engine,
            failedModel: initialModel,
            discoveredModels: discovered,
            tiers,
            errorOutput: combined
          });
          if (healed?.replacementModel) replacement = healed.replacementModel;
        } catch {}
      }
      if (!replacement && discovered.length > 0) {
        replacement = [tiers.coding, tiers.fast, discovered[0]].find((m) => m && m !== initialModel) || '';
      }

      // Retry with freshly discovered valid model, or fall back to CLI's built-in default (no --model flag)
      const retryRes = await execOnce(replacement);
      if (retryRes.exitCode === 0 || !replacement) {
        return {
          ...retryRes,
          logs: [
            `🔧 Model "${initialModel}" đã lỗi thời/không hợp lệ trên ${engine}${discovered.length ? ` (phát hiện ${discovered.length} model sống)` : ''} → tự động chuyển sang ${replacement ? `"${replacement}"` : 'model mặc định của CLI'}`,
            ...(retryRes.logs || [])
          ]
        };
      }
      // If discovered replacement also failed, final safety retry with no --model flag
      const defRes = await execOnce('');
      return {
        ...defRes,
        logs: [
          `🔧 Model "${initialModel}" & "${replacement}" không hợp lệ → chạy lại với model mặc định của ${engine}`,
          ...(defRes.logs || [])
        ]
      };
    }

    // Case B: CLI version does not accept --model / -m flag syntax
    if (CLI_MODEL_FLAG_ERROR_RE.test(combined)) {
      const retryRes = await execOnce('');
      return {
        ...retryRes,
        logs: [
          `ℹ️ ${engine} phiên bản hiện tại không nhận cờ model "${initialModel}" → tự động chạy lại với cấu hình mặc định`,
          ...(retryRes.logs || [])
        ]
      };
    }
  }
  return firstRes;
}

/**
 * Run CLI agent with automatic multi-account, per-worker dedicated CLI, & CLI model rotation + rate-limit failover!
 */
export async function runCliWithRotation({
  requestedEngine = 'auto-rotate',
  instruction,
  cwd,
  continueLast = false,
  timeoutMs = 300000,
  aiPool = null,
  availableClis = [],
  nodeId = '',
  allowCrossCliFailover = true,
  _runCliAgent = null
}) {
  const logs = [];
  const execCli = typeof _runCliAgent === 'function' ? _runCliAgent : runCliAgent;

  if (!aiPool) {
    const reqEng = String(requestedEngine || 'auto-rotate').trim().toLowerCase();
    const candidates = reqEng === 'auto-rotate'
      ? (Array.isArray(availableClis) && availableClis.length > 0 ? availableClis : ['gemini', 'claude', 'codex'])
      : (allowCrossCliFailover !== false && Array.isArray(availableClis) && availableClis.length > 0
          ? [reqEng, ...availableClis.filter((c) => c !== reqEng)]
          : [reqEng]);
    let lastNoPoolRes = null;
    let anyQuotaNoPool = false;
    const attemptedSteps = [];
    for (const eng of candidates) {
      logs.push(`🔄 Thử CLI: ${eng}`);
      const res = await execCli({ engine: eng, instruction, cwd, continueLast, timeoutMs });
      const combinedText = `${res.output || ''}\n${(res.logs || []).join('\n')}`;
      const rateLimited = CLI_RATE_LIMIT_RE.test(combinedText);
      const silentQuota = res.exitCode === 0 && rateLimited && String(res.output || '').trim().length < 900;
      const ok = res.exitCode === 0 && !silentQuota && !/not recognized|command not found|ENOENT/i.test(combinedText);
      if (rateLimited) anyQuotaNoPool = true;
      attemptedSteps.push({ engine: eng, ok, rateLimited });
      lastNoPoolRes = res;
      if (ok) {
        return {
          ...res,
          logs: [...logs, ...(res.logs || [])],
          usedEngine: eng,
          usedAccount: null,
          model: '',
          rotationNote: `${eng} [mặc định]`,
          quotaExhausted: false,
          attemptedSteps
        };
      }
      logs.push(rateLimited ? `⏳ ${eng} chạm giới hạn quota → chuyển CLI kế tiếp` : `⚠️ ${eng} lỗi → chuyển CLI kế tiếp`);
    }
    return {
      exitCode: lastNoPoolRes?.exitCode || 1,
      output: lastNoPoolRes?.output || 'Tất cả CLI đều thất bại hoặc hết quota.',
      logs,
      usedEngine: requestedEngine,
      usedAccount: null,
      model: '',
      rotationNote: `${requestedEngine} [thất bại]`,
      quotaExhausted: anyQuotaNoPool || CLI_RATE_LIMIT_RE.test(lastNoPoolRes?.output || ''),
      attemptedSteps
    };
  }

  const plan = aiPool.buildCliRotationPlan({ requestedEngine, availableClis, nodeId, instruction, allowCrossCliFailover });
  if (plan.length === 0) {
    return {
      exitCode: 1,
      output: 'Tất cả CLI trên máy này đều đang hết quota/cooldown hoặc chưa cài đặt.',
      logs: ['Không có CLI khả dụng trong hàng xoay vòng (đang cooldown hoặc chưa cài đặt).'],
      usedEngine: requestedEngine,
      usedAccount: null,
      model: '',
      rotationNote: `${requestedEngine} [hết quota/cooldown]`,
      quotaExhausted: true,
      attemptedSteps: []
    };
  }

  let lastRes = null;
  let anyQuotaHit = false;
  const attemptedSteps = [];
  for (const step of plan) {
    const accountTag = step.account ? (step.account.accountEmail || step.account.label) : 'mặc định';
    const baseLabel = `${step.engine} [${accountTag}]`;
    const candidateModels = step.model
      ? [step.model, ...(Array.isArray(step.fallbackModels) ? step.fallbackModels.slice(0, 2) : [])]
      : [''];
    const customEnv = step.account ? aiPool.buildAccountEnv(step.account) : null;

    let stepSucceeded = false;
    let finalCombinedText = '';
    let finalDur = 0;

    for (let mIdx = 0; mIdx < candidateModels.length; mIdx++) {
      const tryModel = candidateModels[mIdx] || '';
      const label = tryModel ? `${baseLabel} [${tryModel}]` : baseLabel;
      logs.push(`🔄 Xoay vòng thử: ${label}`);
      const t0 = Date.now();
      const res = await execCli({
        engine: step.engine,
        instruction,
        cwd,
        continueLast: continueLast && !step.account,
        timeoutMs,
        customEnv,
        model: tryModel,
        onInvalidModel: ({ failedModel, discoveredModels, tiers, errorOutput }) => {
          const accKey = step.account?.accountEmail || step.account?.id || 'default';
          const accLabel = step.account?.label || accKey;
          const accEmail = step.account?.accountEmail || '';
          const cat = aiPool?.modelCatalog;
          if (cat && typeof cat.recordRuntimeModelError === 'function') {
            return cat.recordRuntimeModelError({
              nodeId: nodeId || '',
              app: step.engine,
              accountKey: accKey,
              accountLabel: accLabel,
              accountEmail: accEmail,
              failedModel,
              errorOutput
            });
          }
          if (aiPool && typeof aiPool.applyDiscoveredCliModels === 'function') {
            aiPool.applyDiscoveredCliModels({
              engine: step.engine,
              models: discoveredModels,
              tiers,
              deprecated: failedModel ? [failedModel] : [],
              nodeId: nodeId || '',
              accountKey: accKey,
              accountEmail: accEmail
            });
          }
          return { replacementModel: tiers?.coding || tiers?.fast || discoveredModels[0] || '' };
        }
      });
      const dur = Date.now() - t0;
      const combinedText = `${res.output || ''}\n${(res.logs || []).join('\n')}`;
      const rateLimited = CLI_RATE_LIMIT_RE.test(combinedText);
      const silentQuotaFailure = res.exitCode === 0 && rateLimited && String(res.output || '').trim().length < 900;
      const ok = res.exitCode === 0 && !silentQuotaFailure && !/not recognized|command not found|ENOENT/i.test(combinedText);
      finalCombinedText = combinedText;
      finalDur = dur;
      lastRes = silentQuotaFailure ? { ...res, exitCode: 1 } : res;
      if (rateLimited) anyQuotaHit = true;

      if (ok) {
        aiPool.reportCliResult({
          engine: step.engine,
          accountId: step.account?.id || null,
          ok: true,
          output: combinedText,
          durationMs: dur
        });
        const rotationNote = tryModel ? `${baseLabel} [${tryModel}]` : baseLabel;
        logs.push(`✅ Thành công với ${rotationNote} (${(dur / 1000).toFixed(1)}s)`);
        stepSucceeded = true;
        attemptedSteps.push({ engine: step.engine, accountId: step.account?.id || null, model: tryModel, ok: true });
        return {
          exitCode: 0,
          output: res.output,
          logs: [...logs, ...(res.logs || [])],
          usedEngine: step.engine,
          usedAccount: step.account?.label || null,
          model: tryModel,
          rotationNote,
          quotaExhausted: false,
          attemptedSteps
        };
      }

      const nextModel = candidateModels[mIdx + 1];
      if (rateLimited && nextModel) {
        logs.push(`⏳ ${label} chạm giới hạn model → xoay sang model dự phòng [${nextModel}] trước khi đổi tài khoản`);
        continue;
      }
      // Non-rate-limit error or no fallback model left on this step -> break to report failure on step
      break;
    }

    if (!stepSucceeded) {
      const missingBinary = Boolean(lastRes?.notInstalled) || /spawn\s+\S+\s+ENOENT|\bENOENT\b|command not found|not recognized|chưa được cài đặt trên máy này/i.test(finalCombinedText);
      const { hitLimit } = aiPool.reportCliResult({
        engine: step.engine,
        accountId: step.account?.id || null,
        ok: false,
        missingBinary,
        output: finalCombinedText,
        durationMs: finalDur
      });
      if (hitLimit) anyQuotaHit = true;
      attemptedSteps.push({ engine: step.engine, accountId: step.account?.id || null, ok: false, rateLimited: Boolean(hitLimit), missingBinary });
      logs.push(
        missingBinary
          ? `ℹ️ ${step.engine} chưa được cài đặt trên máy này → bỏ qua & chuyển mục kế tiếp`
          : hitLimit
          ? `⏳ ${baseLabel} chạm giới hạn token/quota → đưa vào cooldown & chuyển sang mục kế tiếp`
          : `⚠️ ${baseLabel} lỗi (exit=${lastRes?.exitCode ?? 1}) → thử phương án kế tiếp`
      );
    }
  }

  return {
    exitCode: lastRes?.exitCode || 1,
    output: lastRes?.output || 'Tất cả CLI/tài khoản trong vòng xoay đều thất bại hoặc hết hạn mức.',
    logs,
    usedEngine: requestedEngine,
    usedAccount: null,
    model: '',
    rotationNote: `${requestedEngine} [thất bại]`,
    quotaExhausted: anyQuotaHit || CLI_RATE_LIMIT_RE.test(lastRes?.output || ''),
    attemptedSteps
  };
}

async function runLocalAiAgent({ projectRoot, instruction, aiEndpoint, authHeaders, model }) {
  const files = listProjectFiles(projectRoot, 120);
  const logs = [];
  const modifiedFiles = [];

  const systemPrompt = [
    'Bạn là TunLink Local Coding Agent đang làm việc trực tiếp trên dự án phần mềm.',
    'Luôn trả về DUY NHẤT một đối tượng JSON hợp lệ (không thêm văn bản ngoài JSON) theo một trong 4 hành động sau:',
    '1) Đọc file: {"action":"read_file","path":"đường/dẫn/tương/đối"}',
    '2) Ghi/tạo file: {"action":"write_file","path":"đường/dẫn/tương/đối","content":"toàn bộ nội dung mới"}',
    '3) Chạy lệnh kiểm tra (build/test/git): {"action":"run_cmd","command":"lệnh ngắn"}',
    '4) Hoàn thành và báo cáo: {"action":"done","summary":"tóm tắt ngắn gọn bằng tiếng Việt những gì đã làm"}',
    'Quy tắc an toàn: Không chạy git push, không xóa thư mục gốc, chỉ sửa đúng yêu cầu.'
  ].join('\n');

  const messages = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `Yêu cầu từ người dùng:\n${instruction}\n\nCấu trúc file hiện có trong dự án:\n${files.join('\n')}`
    }
  ];

  const maxSteps = 8;
  let finalSummary = '';

  for (let step = 1; step <= maxSteps; step++) {
    const reply = await callOllamaChat(aiEndpoint, authHeaders, model, messages);
    messages.push({ role: 'assistant', content: reply });
    const actionObj = extractJsonObject(reply);

    if (!actionObj || !actionObj.action) {
      finalSummary = reply.trim();
      logs.push(`[Step ${step}] Trả lời trực tiếp từ Local AI.`);
      break;
    }

    if (actionObj.action === 'done') {
      finalSummary = actionObj.summary || 'Đã hoàn thành tác vụ.';
      logs.push(`[Step ${step}] Hoàn thành: ${finalSummary}`);
      break;
    }

    if (actionObj.action === 'read_file' && actionObj.path) {
      try {
        const target = safeResolve(projectRoot, actionObj.path);
        const content = fs.readFileSync(target, 'utf8').slice(0, 16000);
        logs.push(`[Step ${step}] Đọc file: ${actionObj.path}`);
        messages.push({ role: 'user', content: `Nội dung file ${actionObj.path}:\n\`\`\`\n${content}\n\`\`\`` });
      } catch (err) {
        logs.push(`[Step ${step}] Lỗi đọc ${actionObj.path}: ${err.message}`);
        messages.push({ role: 'user', content: `Không đọc được file ${actionObj.path}: ${err.message}` });
      }
      continue;
    }

    if (actionObj.action === 'write_file' && actionObj.path && typeof actionObj.content === 'string') {
      try {
        const target = safeResolve(projectRoot, actionObj.path);
        const existingContent = fs.existsSync(target) && fs.statSync(target).isFile()
          ? fs.readFileSync(target, 'utf8')
          : null;
        const check = validateWorkerPatch(actionObj.path, actionObj.content, existingContent);
        if (!check.ok) {
          logs.push(`[Step ${step}] 🛡️ Chặn ghi file ${actionObj.path}: ${check.reason}`);
          messages.push({ role: 'user', content: `Từ chối ghi file ${actionObj.path}: ${check.reason}. Hãy trả lại mã nguồn hoàn chỉnh, hợp lệ hoặc bỏ qua.` });
          continue;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        atomicWriteFileSync(target, actionObj.content, 'utf8');
        if (!modifiedFiles.includes(actionObj.path)) modifiedFiles.push(actionObj.path);
        logs.push(`[Step ${step}] Đã ghi file: ${actionObj.path}`);
        messages.push({ role: 'user', content: `Đã ghi thành công file ${actionObj.path}. Tiếp tục hoặc trả về action "done".` });
      } catch (err) {
        logs.push(`[Step ${step}] Lỗi ghi ${actionObj.path}: ${err.message}`);
        messages.push({ role: 'user', content: `Lỗi ghi file ${actionObj.path}: ${err.message}` });
      }
      continue;
    }

    if (actionObj.action === 'run_cmd' && actionObj.command) {
      if (/\bgit\s+push\b/i.test(actionObj.command)) {
        logs.push(`[Step ${step}] Chặn lệnh bị cấm: ${actionObj.command}`);
        messages.push({ role: 'user', content: 'Lệnh git push bị chặn vì lý do an toàn. Hãy trả về action "done".' });
        continue;
      }
      const shGuard = validateAiShellCommand(actionObj.command, projectRoot);
      if (!shGuard.ok) {
        logs.push(`[Step ${step}] ${shGuard.reason}`);
        messages.push({ role: 'user', content: `${shGuard.reason} Hãy sửa lệnh cho đúng rồi thử lại.` });
        continue;
      }
      logs.push(`[Step ${step}] Chạy lệnh: ${actionObj.command}`);
      const res = await runShell(actionObj.command, projectRoot, 60000);
      const rawOut = `exit=${res.exitCode}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`;
      const compacted = compactToolOutput({ text: rawOut, kind: 'run-cmd', maxChars: 6000 });
      messages.push({ role: 'user', content: `Kết quả lệnh:\n${compacted.text}` });
      continue;
    }

    finalSummary = reply.trim();
    break;
  }

  return {
    output: finalSummary || logs.join('\n'),
    logs,
    modifiedFiles
  };
}

// =========================================================
// Distributed Swarm Worker (Runs on ANY remote machine & returns file patches back to Host!)
// =========================================================

export function compactToolOutput({ text = '', kind = 'tool', jobId = '', maxChars = 6000, tempDir = '' } = {}) {
  const raw = String(text ?? '');
  const limit = Math.max(512, Math.round(Number(maxChars) || 6000));
  if (raw.length <= limit) {
    return { text: raw, truncated: false, spilledPath: '' };
  }
  const safeJob = String(jobId || 'job').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'job';
  const safeKind = String(kind || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'tool';
  const outDir = tempDir ? path.resolve(tempDir) : path.join(os.tmpdir(), 'tunlink-job-outputs');
  let spilledPath = '';
  try {
    fs.mkdirSync(outDir, { recursive: true });
    spilledPath = path.join(outDir, `${safeJob}-${safeKind}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.log`);
    fs.writeFileSync(spilledPath, raw, 'utf8');
  } catch {
    spilledPath = '';
  }
  const half = Math.max(200, Math.floor((limit - 220) / 2));
  const head = raw.slice(0, half);
  const tail = raw.slice(-half);
  const omitted = Math.max(0, raw.length - head.length - tail.length);
  const marker = spilledPath
    ? `\n... [truncated ${omitted} chars — full output saved to ${spilledPath}] ...\n`
    : `\n... [truncated ${omitted} chars] ...\n`;
  return {
    text: `${head}${marker}${tail}`,
    truncated: true,
    spilledPath
  };
}

function snapshotDirHashes(rootDir) {
  const map = new Map();
  function walk(dir, depth) {
    if (depth > 5) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (IGNORE_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        try {
          const buf = fs.readFileSync(full);
          if (buf.length <= 2 * 1024 * 1024) {
            const rel = path.relative(rootDir, full).replace(/\\/g, '/');
            const hash = crypto.createHash('sha256').update(buf).digest('hex');
            map.set(rel, { hash, full });
          }
        } catch {}
      }
    }
  }
  walk(rootDir, 0);
  return map;
}

export async function runIsolatedWorkerSubtask({
  command = '',
  instruction,
  projectTree = [],
  filesContext = [],
  targetFiles = [],
  seedPatches = [],
  engine = 'local-ai',
  model = '',
  config,
  aiPool = null,
  cloudHub = null,
  nasTaskDir = '',
  availableClis = [],
  callExternalApiFn = null,
  nodeId = '',
  projectPath = '',
  useGitWorktree = true,
  harness = null,
  verifyCommand = '',
  maxRepairRounds = 2,
  onProgress = null,
  onDownload = null,
  onDelta = null,
  localMemory = null,
  memoryContext = '',
  images = [],
  imageParts = [],
  numCtx = 0,
  deferLocalFallback = false,
  _cliRunner = null,
  temperature = 0.1
}) {
  const toolTemperature = (typeof temperature === 'number' && Number.isFinite(temperature)) ? temperature : 0.1;
  // Chuẩn hoá model về STRING trước khi gửi AI Hub/Ollama (AI Hub Go chỉ nhận string, không nhận object).
  model = coerceModelName(model);

  const isShellTask = isShellEngine(engine);
  let effectiveMemoryContext = isShellTask ? '' : String(memoryContext || '').trim();
  if (!isShellTask && !effectiveMemoryContext && localMemory && typeof localMemory.buildPromptContext === 'function') {
    try {
      const memRes = await localMemory.buildPromptContext(instruction, { topK: 3, maxTokens: 1500, projectKey: projectPath });
      effectiveMemoryContext = memRes?.context || '';
    } catch {}
  }
  const baseInstruction = String(instruction || '');
  if (!isShellTask && effectiveMemoryContext && !baseInstruction.includes('[BỘ NHỚ DÀI HẠN LIÊN QUAN')) {
    instruction = `${effectiveMemoryContext}\n\n${baseInstruction}`;
  }
  const startedAt = Date.now();
  const effectiveNodeId = String(nodeId || config?.nodeId || '').trim();
  const isCliEngine = engine === 'auto-rotate' || ['agy', 'claude', 'opencode', 'codex', 'gemini', 'openclaw', 'hermes'].includes(engine);
  const effectiveUseWorktree = isShellTask ? false : (useGitWorktree !== false && harness?.worktreeIsolation !== false);
  const canUseWorktree = Boolean(
    effectiveUseWorktree &&
      projectPath &&
      fs.existsSync(projectPath) &&
      fs.statSync(projectPath).isDirectory() &&
      (isCliEngine || engine === 'local-ai' || engine === 'external-api')
  );

  let wtHandle = null;
  let stageDir = '';
  let workDir = '';
  let worktreeMode = 'stage-dir';

  if (canUseWorktree) {
    wtHandle = await createIsolatedWorktree(projectPath, { label: engine, copyDirtyFiles: true, seedPatches });
    workDir = wtHandle.worktreeDir;
    worktreeMode = wtHandle.mode;
  } else {
    stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-worker-'));
    workDir = stageDir;
    if (Array.isArray(seedPatches) && seedPatches.length > 0) {
      for (const sp of seedPatches) {
        if (!sp?.path || typeof sp.content !== 'string') continue;
        try {
          const dst = safeResolve(workDir, sp.path);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          atomicWriteFileSync(dst, sp.content, 'utf8');
        } catch {}
      }
    }
  }

  try {
    // Materialize context files (on active worktree, only fill missing files such as NAS inputs)
    for (const f of filesContext) {
      if (!f?.path || typeof f.content !== 'string') continue;
      const dst = safeResolve(workDir, f.path);
      if (wtHandle && fs.existsSync(dst)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      atomicWriteFileSync(dst, f.content, 'utf8');
    }

    const before = wtHandle ? null : snapshotDirHashes(workDir);
    let output = '';
    let stdoutText = '';
    let stderrText = '';
    let exitCode = 0;
    let resolvedModel = model;
    let usedFallbackApi = false;
    const logs = [];
    if (wtHandle) {
      logs.push(`🌿 Mở ${wtHandle.mode === 'git-worktree' ? 'Git Worktree cô lập' : 'Bản sao dự án đầy đủ'} (AI nhìn thấy 100% mã nguồn)`);
      try {
        onProgress?.(`🌿 Đang chạy trong ${wtHandle.mode === 'git-worktree' ? 'Git Worktree cô lập' : 'Bản sao dự án đầy đủ'}...`);
      } catch {}
    }

    const contextByPath = new Map(
      (filesContext || []).filter((f) => f?.path).map((f) => [String(f.path).replace(/\\/g, '/'), String(f.content || '')])
    );
    let rejectedPatches = 0;
    let handoffNote = '';
    const downloads = [];
    const commandOutputs = [];
    const nodeDisplayName = config?.nodeName || os.hostname();

    const runApiWorkerPrompt = async (chatFn, labelModel, nasHint = '') => {
      const workerNumCtx = Number(numCtx) || Number(config?.ollamaNumCtx) || (engine === 'local-ai' ? 16384 : 32768);
      const fileCharBudget = getWorkerFileCharBudget(workerNumCtx);
      const contextBlock = filesContext
        .map((f) => `--- FILE: ${f.path} ---\n${String(f.content || '').slice(0, fileCharBudget)}`)
        .join('\n\n');

      const systemPrompt = [
        'Bạn là AI Worker trong mạng lưới TunLink Swarm đang thực thi một bước công việc THẬT trên máy tính này.',
        'Hãy trả về DUY NHẤT một đối tượng JSON hợp lệ theo đúng cấu trúc sau:',
        '{',
        '  "summary": "Báo cáo ngắn gọn tiếng Việt kết quả đã thực hiện (kèm dữ liệu/trạng thái thật nếu chỉ phân tích)",',
        '  "handoffNote": "Ghi chú bàn giao súc tích để AI ở bước tiếp theo hiểu ngữ cảnh/đường dẫn file/kết quả",',
        '  "files": [',
        '    { "path": "src/example.mjs", "content": "<full valid file source code>" }',
        '  ],',
        '  "commands": ["<tùy chọn: lệnh shell cần chạy THẬT trên máy này để kiểm tra/cài đặt/thực thi>"],',
        '  "downloads": [{ "url": "https://...", "dest": "", "label": "Tên hiển thị trên thanh tiến trình" }],',
        '  "ollamaPull": "<tùy chọn: tên model Ollama cần tải về máy này với thanh tiến trình>"',
        nasHint ? '  ,"nasActions": [{ "op": "write|read|append|list|mkdir|delete", "area": "private|shared", "path": "workspace/note.md", "content": "..." }]' : '',
        '}',
        'Quy tắc BẮT BUỘC:',
        '- KHÔNG BAO GIỜ ghi mô tả mẫu hay chuỗi placeholder vào trường "content".',
        '- Nếu chỉ trả lời/phân tích, đặt "files": [] và viết câu trả lời đầy đủ trong "summary".',
        '- Nếu cần chạy lệnh trên máy (kiểm tra hệ thống, GPU, tiến trình, git, test...), đặt lệnh cụ thể theo đúng hệ điều hành vào mảng "commands".',
        '- Nếu cần tải file/URL từ Internet, đặt vào "downloads" (hệ thống sẽ tải thật và tự hiện thanh tiến trình).'
      ].filter(Boolean).join('\n');

      const userPrompt = [
        `Hệ điều hành máy đang chạy: ${process.platform} (${nodeDisplayName})`,
        `Nhiệm vụ được giao:\n${instruction}`,
        targetFiles.length > 0 ? `File mục tiêu cần tạo/sửa:\n${targetFiles.join('\n')}` : '',
        projectTree.length > 0 ? `Cấu trúc thư mục dự án host:\n${projectTree.slice(0, 120).join('\n')}` : '',
        nasTaskDir ? `Thư mục dữ liệu NAS đã tải sẵn cục bộ: ${nasTaskDir}` : '',
        contextBlock ? `Nội dung các file liên quan:\n${contextBlock}` : '',
        nasHint ? nasHint : ''
      ].filter(Boolean).join('\n\n');

      const validImages = (Array.isArray(images) && images.length > 0
        ? images
        : (Array.isArray(imageParts) ? imageParts.map((p) => p?.base64) : []))
        .filter((img) => typeof img === 'string' && img.length > 0);
      const userMsgObj = {
        role: 'user',
        content: userPrompt,
        ...(validImages.length > 0 ? { images: validImages } : {})
      };
      const reply = await chatFn([
        { role: 'system', content: systemPrompt },
        userMsgObj
      ]);

      const parsed = extractJsonObject(reply);
      if (parsed && typeof parsed === 'object') {
        output = String(parsed.summary || '').trim() || 'Đã hoàn thành bước xử lý.';
        if (parsed.handoffNote) handoffNote = String(parsed.handoffNote).trim().slice(0, 1200);
        if (Array.isArray(parsed.files)) {
          for (const f of parsed.files) {
            if (!f?.path || typeof f.content !== 'string') continue;
            const cleanPath = String(f.path).replace(/\\/g, '/').replace(/^\.\//, '').trim();
            const check = validateWorkerPatch(cleanPath, f.content, contextByPath.get(cleanPath) ?? null);
            if (!check.ok) {
              rejectedPatches += 1;
              logs.push(`🛡️ Chặn patch không an toàn: ${check.reason}`);
              continue;
            }
            const dst = safeResolve(workDir, cleanPath);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            atomicWriteFileSync(dst, f.content, 'utf8');
            logs.push(`Tạo/cập nhật: ${cleanPath}`);
          }
        }

        // Execute optional ollamaPull directly with live progress
        if (typeof parsed.ollamaPull === 'string' && parsed.ollamaPull.trim() && config?.ollamaUrl) {
          const pullName = parsed.ollamaPull.trim();
          try {
            onProgress?.(`📦 Đang tải model Ollama: ${pullName}...`);
          } catch {}
          try {
            const pRes = await pullOllamaModelWithProgress(config.ollamaUrl, pullName, {
              nodeName: nodeDisplayName,
              onDownload
            });
            downloads.push({ id: `ollama-${pullName}`, label: `Ollama: ${pullName}`, path: pullName, status: 'done' });
            logs.push(`📦 Đã tải xong model Ollama ${pullName} (${(pRes.durationMs / 1000).toFixed(1)}s)`);
            output += `\n\n📦 **Đã tải xong model Ollama \`${pullName}\`** (${(pRes.durationMs / 1000).toFixed(1)}s).`;
          } catch (pErr) {
            downloads.push({ id: `ollama-${pullName}`, label: `Ollama: ${pullName}`, status: 'error', error: pErr.message });
            output += `\n\n❌ **Lỗi tải model \`${pullName}\`:** ${pErr.message}`;
          }
        }

        // Execute optional HTTP downloads with live progress bar
        if (Array.isArray(parsed.downloads) && parsed.downloads.length > 0) {
          for (const dl of parsed.downloads.slice(0, 3)) {
            const dlUrl = typeof dl === 'string' ? dl.trim() : String(dl?.url || '').trim();
            if (!dlUrl) continue;
            const dlDest = typeof dl === 'object' ? String(dl.dest || '').trim() : '';
            const dlLabel = typeof dl === 'object' ? String(dl.label || '').trim() : '';
            try {
              onProgress?.(`⬇️ Đang tải ${dlLabel || dlUrl}...`);
            } catch {}
            try {
              const dlRes = await downloadFileWithProgress(dlUrl, dlDest, {
                label: dlLabel,
                nodeName: nodeDisplayName,
                onDownload
              });
              downloads.push({ id: dlRes.id, label: dlLabel || dlRes.fileName, path: dlRes.path, status: 'done', bytes: dlRes.downloadedBytes });
              logs.push(`⬇️ Đã tải xong ${dlRes.fileName} (${formatProgressBytes(dlRes.downloadedBytes)}) → ${dlRes.path}`);
              output += `\n\n⬇️ **Đã tải xong:** \`${dlRes.fileName}\` (${formatProgressBytes(dlRes.downloadedBytes)}) → \`${dlRes.path}\``;
            } catch (dlErr) {
              downloads.push({ label: dlLabel || dlUrl, status: 'error', error: dlErr.message });
              output += `\n\n❌ **Lỗi tải ${dlLabel || dlUrl}:** ${dlErr.message}`;
            }
          }
        }

        // Execute optional safe shell commands on this machine with live output & download progress
        if (Array.isArray(parsed.commands) && parsed.commands.length > 0) {
          const cmdCwd = wtHandle ? workDir : (projectPath && fs.existsSync(projectPath) ? projectPath : workDir);
          const execReports = [];
          for (const rawCmd of parsed.commands.slice(0, 4)) {
            const cmdText = String(rawCmd || '').trim();
            if (!cmdText) continue;
            if (isUnsafeLocalAiCommand(cmdText)) {
              logs.push(`🛡️ Đã chặn lệnh nguy hiểm từ AI: ${cmdText}`);
              execReports.push(`🛡️ Đã chặn lệnh nguy hiểm: \`${cmdText}\``);
              continue;
            }
            const effCwd = resolveEffectiveShellCwd(cmdText, cmdCwd, [projectPath, workDir, process.cwd()]).cwd;
            const shGuard = validateAiShellCommand(cmdText, effCwd);
            if (!shGuard.ok) {
              logs.push(shGuard.reason);
              execReports.push(shGuard.reason);
              commandOutputs.push({ command: cmdText, exitCode: 2, blocked: true, blockCode: shGuard.code, output: shGuard.reason });
              continue;
            }
            if (isLongRunningServerCommand(cmdText)) {
              const skipMsg = `⏭️ Bỏ qua lệnh khởi chạy server thường trực (${cmdText}) trong worker — hãy dùng node --check <file> hoặc node --test <file>`;
              logs.push(skipMsg);
              execReports.push(skipMsg);
              continue;
            }
            try {
              onProgress?.(`💻 Đang chạy: ${cmdText.slice(0, 80)}`);
            } catch {}
            const sh = await runShellWithProgress(
              cmdText,
              effCwd,
              180000,
              nasTaskDir ? { TUNLINK_NAS_TASK_DIR: nasTaskDir } : null,
              {
                nodeName: nodeDisplayName,
                downloadLabel: cmdText.slice(0, 72),
                onDownload,
                onOutput: (info) => {
                  if (info?.preview) {
                    try { onProgress?.(`💻 ${cmdText.slice(0, 40)}: ${info.preview}`); } catch {}
                  }
                }
              }
            );
            const combined = [sh.stdout, sh.stderr].filter(Boolean).join('\n').trim();
            const compactedCmd = compactToolOutput({ text: combined, kind: 'shell', maxChars: 6000 });
            commandOutputs.push({
              command: cmdText,
              exitCode: sh.exitCode,
              output: compactedCmd.text,
              ...(compactedCmd.spilledPath ? { spilledPath: compactedCmd.spilledPath } : {})
            });
            logs.push(`💻 ${cmdText} (exit ${sh.exitCode})`);
            execReports.push(
              `**Lệnh:** \`${cmdText}\` *(exit ${sh.exitCode})*\n\`\`\`\n${(combined || '(Không có output)').slice(0, 2200)}\n\`\`\``
            );
          }
          if (execReports.length > 0) {
            output = `${output}\n\n${execReports.join('\n\n')}`;
            if (!handoffNote) {
              handoffNote = commandOutputs.map((c) => `$ ${c.command} -> exit ${c.exitCode}: ${c.output.slice(0, 260)}`).join('\n');
            }
          }
        }
      } else {
        output = String(reply || '').trim();
      }

      if (cloudHub && engine === 'local-ai') {
        const rawActions = [];
        if (parsed && Array.isArray(parsed.nasActions)) {
          for (const item of parsed.nasActions.slice(0, 5)) {
            if (item && typeof item === 'object' && item.op) rawActions.push(item);
          }
        }
        if (rawActions.length === 0) {
          rawActions.push(...extractNasActionsFromReply(reply, 5));
        }
        if (rawActions.length > 0) {
          try {
            const activeModelName = labelModel || model || config?.activeModel || config?.defaultModel || '';
            const ensured = cloudHub.ensureLocalAiSpace({
              nodeId: effectiveNodeId,
              nodeName: config?.nodeName || os.hostname(),
              engine: 'local-ai',
              model: activeModelName,
              createFoldersOnNas: false
            });
            for (const act of rawActions) {
              try {
                const res = await cloudHub.executeScopedAiNasOp({ space: ensured.space, drive: ensured.drive }, act.op, act);
                logs.push(`🗄️ NAS [${ensured.space.agentLabel}]: ${act.op} ${act.area || 'private'}:${act.path || '/'} (${res.size !== undefined ? `${res.size}B` : 'ok'})`);
              } catch (nasErr) {
                logs.push(`⚠️ NAS [${ensured.space.agentLabel}] chặn/lỗi (${act.op} ${act.path || ''}): ${nasErr.message}`);
              }
            }
          } catch {}
        }
      }

      if (labelModel) resolvedModel = labelModel;
    };

    if (engine === 'external-api') {
      if (!callExternalApiFn && !aiPool) {
        throw new Error('Chưa cấu hình External API Pool.');
      }
      await runApiWorkerPrompt(async (msgs) => {
        const r = callExternalApiFn
          ? await callExternalApiFn({ messages: msgs, imageParts, model, workerNodeId: effectiveNodeId, temperature: toolTemperature })
          : await aiPool.callExternalApi({ messages: msgs, imageParts, model, workerNodeId: effectiveNodeId, temperature: toolTemperature });
        resolvedModel = `${r.providerName || r.provider}: ${r.model}`;
        logs.push(`☁️ External API: ${resolvedModel} (~${r.estTokens || 0} tok)`);
        return r.reply;
      });
    } else if (engine === 'web-ai') {
      if (!aiPool || typeof aiPool.callWebAiChannel !== 'function') {
        throw new Error('Web AI chưa sẵn sàng.');
      }
      const wRes = await aiPool.callWebAiChannel({
        prompt: instruction,
        channelId: model || '',
        workerNodeId: effectiveNodeId,
        openUrlFn: openUrlOnMachine,
        setClipboardFn: setClipboardText
      });
      resolvedModel = `Web AI: ${wRes.channelName}`;
      output = wRes.reply;
      logs.push(`🌐 ${resolvedModel} (${wRes.mode})`);
    } else if (engine === 'local-ai') {
      let useModel = coerceModelName(model) || coerceModelName(config?.activeModel) || coerceModelName(config?.defaultModel) || '';
      const getNasHintForModel = (modName) =>
        cloudHub && typeof cloudHub.getNasPromptHint === 'function'
          ? cloudHub.getNasPromptHint({
              nodeId: effectiveNodeId,
              nodeName: config?.nodeName || os.hostname(),
              engine: 'local-ai',
              model: modName
            })
          : '';
      let localErr = null;
      const forwardLocalDelta = (d) => {
        try {
          onDelta?.(d);
          const n = d?.content?.length || 0;
          if (n > 0) onProgress?.(`🧠 ${useModel} đang suy luận & tạo kết quả (${n} ký tự)...`);
        } catch {}
      };
      try {
        await runApiWorkerPrompt(
          (msgs) => callOllamaChatGuarded(`${config.ollamaUrl}/api/chat`, null, useModel, msgs, { numCtx: config?.ollamaNumCtx || 0, temperature: toolTemperature, onDelta: forwardLocalDelta, probeTimeoutMs: 5000 }),
          useModel,
          getNasHintForModel(useModel)
        );
      } catch (err) {
        const errText = String(err?.message || '');
        const isLocalAiStall = err?.code === 'LOCAL_AI_TIMEOUT' || err?.code === 'LOCAL_AI_UNAVAILABLE'
          || /thời gian chờ|quá thời gian|timeout|ECONNREFUSED|ECONNRESET|fetch failed/i.test(errText);
        if (isLocalAiStall) {
          // Ollama kẹt/treo: thử lại 1 lần với model nhẹ + không ép num_ctx (tránh reload model)
          // thay vì để lỗi thô đi lên swarm worker thành 500.
          let retryModel = '';
          try {
            const tRes = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
            const tJson = (tRes && tRes.ok) ? await tRes.json().catch(() => null) : null;
            const names = (tJson?.models || []).map((m) => m?.name).filter(Boolean);
            retryModel = names.find((n) => n !== useModel && /1b|3b|4b|7b|8b|9b/i.test(n)) || names.find((n) => n !== useModel) || '';
          } catch {}
          if (retryModel) {
            logs.push(`🔄 Local AI không phản hồi (${errText.slice(0, 90)}) → thử lại với model nhẹ "${retryModel}".`);
            try { onProgress?.(`⏳ Local AI treo → tự thử lại với model nhẹ (${retryModel})...`); } catch {}
            await runApiWorkerPrompt(
              (msgs) => callOllamaChatGuarded(`${config.ollamaUrl}/api/chat`, null, retryModel, msgs, { numCtx: 0, temperature: toolTemperature, onDelta: forwardLocalDelta }),
              retryModel,
              getNasHintForModel(retryModel)
            );
            useModel = retryModel;
          } else {
            localErr = err;
          }
        } else if (/404|not found/i.test(errText) && config?.ollamaUrl) {
          const tagsRes = await fetch(`${config.ollamaUrl}/api/tags`).catch(() => null);
          const tagsJson = tagsRes && tagsRes.ok ? await tagsRes.json().catch(() => null) : null;
          const liveModels = (tagsJson?.models || []).map((m) => m?.name).filter(Boolean);
          const pickBestFallback = () => {
            const cands = liveModels.filter((m) => m !== useModel);
            if (cands.length === 0) return '';
            if (config.activeModel && cands.includes(config.activeModel)) return config.activeModel;
            cands.sort((a, b) => {
              const rank = (s) => (/qwen4|35b/i.test(s) ? 40 : /14b|24b|27b|32b/i.test(s) ? 30 : /7b|8b|9b/i.test(s) ? 20 : 10);
              return rank(b) - rank(a);
            });
            return cands[0];
          };
          const fbModel = pickBestFallback();
          if (fbModel) {
            logs.push(`🔄 Model "${useModel}" không tồn tại trên Ollama → tự chuyển sang "${fbModel}"`);
            useModel = fbModel;
            try {
              await runApiWorkerPrompt(
                (msgs) => callOllamaChat(`${config.ollamaUrl}/api/chat`, null, fbModel, msgs, { numCtx: config?.ollamaNumCtx || 0, temperature: toolTemperature, onDelta: forwardLocalDelta }),
                fbModel,
                getNasHintForModel(fbModel)
              );
            } catch (err2) {
              localErr = err2;
            }
          } else {
            localErr = err;
          }
        } else {
          localErr = err;
        }
      }

      const adequacy = isLocalAiFailureOrInadequate(output, localErr, { instruction });
      const canEscalate = Boolean(aiPool?.vault?.rotation?.autoEscalateLocalToApi !== false);
      if (adequacy.inadequate) {
        let escalated = false;
        if (canEscalate && (callExternalApiFn || aiPool?.getPublicState?.().activeApiCount > 0)) {
          try {
            logs.push(`⚡ Local AI không xử lý được (${adequacy.reason}) → Tự động đẩy sang External API...`);
            await runApiWorkerPrompt(async (msgs) => {
              const r = callExternalApiFn
                ? await callExternalApiFn({ messages: msgs, model: '', workerNodeId: effectiveNodeId, temperature: toolTemperature })
                : await aiPool.callExternalApi({ messages: msgs, model: '', workerNodeId: effectiveNodeId, temperature: toolTemperature });
              resolvedModel = `Escalated API: ${r.providerName || r.provider} (${r.model})`;
              logs.push(`☁️ External API giải quyết xong: ${resolvedModel}`);
              return r.reply;
            });
            escalated = true;
            exitCode = 0;
          } catch (escErr) {
            logs.push(`⚠️ Đẩy sang External API thất bại: ${escErr.message}`);
          }
        }
        if (!escalated && canEscalate && Array.isArray(availableClis) && availableClis.length > 0 && aiPool) {
          try {
            logs.push(`🔄 Tiếp tục xoay vòng sang CLI (${availableClis.join(', ')})...`);
            const cliEsc = await (typeof _cliRunner === 'function' ? _cliRunner : runCliWithRotation)({
              requestedEngine: 'auto-rotate',
              instruction,
              cwd: workDir,
              timeoutMs: 300000,
              aiPool,
              availableClis,
              nodeId: effectiveNodeId
            });
            if (cliEsc.exitCode === 0) {
              escalated = true;
              exitCode = 0;
              output = cliEsc.output;
              resolvedModel = `Escalated CLI: ${cliEsc.rotationNote || cliEsc.usedEngine}`;
              logs.push(...(cliEsc.logs || []));
            }
          } catch {}
        }
        if (!escalated && localErr) {
          throw localErr;
        }
      }
    } else if (isCliEngine) {
      const wtHint = wtHandle
        ? `\nMôi trường thực thi: Bạn đang ở trong ${wtHandle.mode === 'git-worktree' ? 'Git Worktree cô lập' : 'thư mục bản sao đầy đủ'} chứa 100% mã nguồn dự án (${workDir}). Bạn có thể tự tìm kiếm/đọc mọi file liên quan, sửa trực tiếp và tự chạy kiểm tra ngay tại thư mục hiện tại.`
        : '';
      const fullPrompt = [
        instruction,
        wtHint,
        targetFiles.length > 0 ? `\nFile mục tiêu: ${targetFiles.join(', ')}` : '',
        nasTaskDir ? `\nThư mục file NAS đã tải sẵn cục bộ (có thể đọc/xử lý trực tiếp): ${nasTaskDir}` : '',
        projectTree.length > 0 ? `\nCấu trúc tổng thể dự án host:\n${projectTree.slice(0, 80).join('\n')}` : ''
      ].join('\n');
      const cliExecutor = typeof _cliRunner === 'function' ? _cliRunner : runCliWithRotation;
      let lastUsedCliEngine = engine;
      const cliRes = await cliExecutor({
        requestedEngine: engine,
        instruction: fullPrompt,
        cwd: workDir,
        timeoutMs: 300000,
        aiPool,
        availableClis,
        nodeId: effectiveNodeId,
        allowCrossCliFailover: true
      });
      if (cliRes.usedEngine) lastUsedCliEngine = cliRes.usedEngine;
      var cliQuotaExhaustedFlag = Boolean(cliRes.quotaExhausted || (cliRes.exitCode !== 0 && isCliQuotaError(cliRes.output)));
      exitCode = cliRes.exitCode;
      output = cliRes.output;
      logs.push(...(cliRes.logs || []));
      resolvedModel = cliRes.rotationNote
        || (cliRes.usedAccount
          ? `${cliRes.usedEngine} (${cliRes.usedAccount})${cliRes.model ? ` [${cliRes.model}]` : ''}`
          : `${cliRes.usedEngine || engine}${cliRes.model ? ` [${cliRes.model}]` : ''}`);

      const hasPrivateMedia = (Array.isArray(images) && images.length > 0) || (Array.isArray(imageParts) && imageParts.length > 0);
      const blockCloudForMedia = hasPrivateMedia && config?.mediaStorage?.blockMediaToCloudApi !== false;

      // Seamless fallback to External API if all CLIs hit quota/unavailable and fallback is enabled!
      if (exitCode !== 0 && !blockCloudForMedia && aiPool?.vault?.rotation?.fallbackToExternalApi && (callExternalApiFn || aiPool.getPublicState().activeApiCount > 0)) {
        try {
          logs.push('☁️ Tất cả CLI bận/hết quota → tự động chuyển sang External API Pool...');
          await runApiWorkerPrompt(async (msgs) => {
            const r = callExternalApiFn
              ? await callExternalApiFn({ messages: msgs, model, workerNodeId: effectiveNodeId, temperature: toolTemperature })
              : await aiPool.callExternalApi({ messages: msgs, model, workerNodeId: effectiveNodeId, temperature: toolTemperature });
            resolvedModel = `Fallback API: ${r.providerName || r.provider} (${r.model})`;
            usedFallbackApi = true;
            return r.reply;
          });
          exitCode = 0;
        } catch (fbErr) {
          logs.push(`⚠️ Fallback External API thất bại: ${fbErr.message}`);
        }
      }

      // Automatic fallback to Local AI (Ollama) right on this worker if all CLIs are exhausted
      if (exitCode !== 0 && !deferLocalFallback && aiPool?.vault?.rotation?.fallbackToLocalAi !== false && config?.ollamaUrl) {
        try {
          let localModel = String(config.activeModel || config.defaultModel || '').trim();
          if (!localModel) {
            try {
              const tRes = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
              if (tRes.ok) {
                const tJson = await tRes.json().catch(() => null);
                const names = (tJson?.models || []).map((m) => m?.name).filter(Boolean);
                localModel = names.find((n) => /qwen4|35b|32b|27b|24b/i.test(n)) || names[0] || '';
              }
            } catch {}
          }
          if (localModel) {
            logs.push(`🦙 Tất cả CLI hết quota/lỗi → tự động điều phối sang Local AI (${localModel})...`);
            try { onProgress?.(`🦙 CLI hết quota → tự chuyển sang Local AI (${localModel})...`); } catch {}
            await runApiWorkerPrompt(async (msgs) => {
              const reply = await callOllamaChatGuarded(
                `${config.ollamaUrl}/api/chat`,
                null,
                localModel,
                msgs,
                { numCtx: Number(config?.ollamaNumCtx) || 0, temperature: toolTemperature, onDelta }
              );
              resolvedModel = `Fallback Local AI: ${localModel}`;
              return reply;
            }, localModel);
            exitCode = 0;
          }
        } catch (fbLocalErr) {
          logs.push(`⚠️ Fallback Local AI cục bộ thất bại: ${fbLocalErr.message}`);
        }
      }

      // Store lastUsedCliEngine cleanly on outer scope for repair loop if needed
      if (lastUsedCliEngine && lastUsedCliEngine !== engine) {
        logs.push(`⚙️ CLI đã dùng: ${lastUsedCliEngine}`);
      }
    } else {
      const shCwd = projectPath && fs.existsSync(projectPath) ? projectPath : workDir;
      const shellCheck = resolvePureShellCommand({ command, instruction });
      if (!shellCheck.ok) {
        exitCode = 2;
        stdoutText = '';
        stderrText = shellCheck.error;
        output = shellCheck.error;
        commandOutputs.push({
          command: String(command || '').trim(),
          exitCode: 2,
          stdout: '',
          stderr: shellCheck.error,
          blocked: true,
          blockCode: shellCheck.code,
          output: shellCheck.error
        });
      } else {
        const cmdText = shellCheck.command;
        if (isUnsafeLocalAiCommand(cmdText)) {
          exitCode = 1;
          stderrText = `🛡️ Đã chặn lệnh nguy hiểm: \`${cmdText}\``;
          output = stderrText;
          commandOutputs.push({ command: cmdText, exitCode: 1, stdout: '', stderr: stderrText, blocked: true, output: stderrText });
        } else {
          const effCwd = resolveEffectiveShellCwd(cmdText, shCwd, [projectPath, workDir, process.cwd()]).cwd;
          const shGuard = validateAiShellCommand(cmdText, effCwd);
          if (!shGuard.ok) {
            exitCode = 2;
            stderrText = shGuard.reason;
            output = shGuard.reason;
            commandOutputs.push({ command: cmdText, exitCode: 2, stdout: '', stderr: shGuard.reason, blocked: true, blockCode: shGuard.code, output: shGuard.reason });
          } else if (isLongRunningServerCommand(cmdText)) {
            output = `⏭️ Bỏ qua lệnh khởi chạy server thường trực (${cmdText}) trong worker — hãy dùng node --check <file> hoặc node --test <file>`;
            stdoutText = output;
          } else {
            onProgress?.(`💻 Đang chạy: ${cmdText.slice(0, 80)}`);
            const shRes = await runShellWithProgress(
              cmdText,
              effCwd,
              300000,
              nasTaskDir ? { TUNLINK_NAS_TASK_DIR: nasTaskDir } : null,
              {
                nodeName: nodeDisplayName,
                downloadLabel: cmdText.slice(0, 72),
                onDownload,
                onOutput: (info) => {
                  if (info?.preview) {
                    try { onProgress?.(`💻 ${info.preview}`); } catch {}
                  }
                }
              }
            );
            exitCode = shRes.exitCode;
            stdoutText = shRes.stdout || '';
            stderrText = shRes.stderr || '';
            const body = [stdoutText, stderrText].filter(Boolean).join('\n--- STDERR ---\n') || '(Không có output)';
            commandOutputs.push({ command: cmdText, exitCode: shRes.exitCode, stdout: stdoutText.slice(0, 4000), stderr: stderrText.slice(0, 4000), output: body.slice(0, 4000) });
            output = body;
          }
        }
      }
    }

    // Collect every created or changed file in workDir to sync back to Host project!
    let patches = [];
    let blockedPatches = [];
    let gitDiff = '';
    const collectCurrentPatches = async () => {
      if (wtHandle) {
        const delta = await collectWorktreeChanges(wtHandle);
        patches = delta.patches;
        blockedPatches = delta.blockedFiles || [];
        gitDiff = delta.gitDiff || '';
        for (const blk of blockedPatches) {
          logs.push(`🛡️ Chặn file nhạy cảm trong worktree: ${blk.path} (${blk.reason})`);
        }
        return delta;
      }
      const after = snapshotDirHashes(workDir);
      const nextPatches = [];
      for (const [rel, info] of after.entries()) {
        const prev = before.get(rel);
        if (!prev || prev.hash !== info.hash) {
          try {
            const buf = fs.readFileSync(info.full);
            if (!buf.subarray(0, 2048).includes(0)) {
              nextPatches.push({ path: rel, content: buf.toString('utf8') });
            }
          } catch {}
        }
      }
      patches = nextPatches;
      return { patches, blockedFiles: [], gitDiff: '' };
    };

    await collectCurrentPatches();

    // Mandatory Harness Verify & CLI Self-Repair Loop inside isolated worktree!
    let verification = null;
    if (wtHandle && patches.length > 0 && harness?.autoVerify !== false) {
      const configuredRepairs = harness?.maxRepairRounds !== undefined ? Number(harness.maxRepairRounds) : Number(maxRepairRounds ?? 2);
      const clampedMaxRepairs = Math.max(0, Math.min(5, Number.isFinite(configuredRepairs) ? configuredRepairs : 2));
      try {
        onProgress?.(`🧪 Đang chạy Harness kiểm chứng trên ${patches.length} file...`);
      } catch {}
      let verifyRes = await runHarnessVerification(workDir, {
        changedFiles: patches.map((p) => p.path),
        configuredHarness: harness,
        explicitVerifyCmd: verifyCommand
      });

      let repairRounds = 0;
      const cliExecutor = typeof _cliRunner === 'function' ? _cliRunner : runCliWithRotation;
      while (!verifyRes.ok && repairRounds < clampedMaxRepairs && isCliEngine) {
        repairRounds += 1;
        logs.push(`🔧 Harness báo lỗi — tự gửi traceback cho CLI sửa (vòng ${repairRounds}/${clampedMaxRepairs})...`);
        try {
          onProgress?.(`🔧 Lỗi kiểm chứng → Tự yêu cầu CLI sửa (vòng ${repairRounds}/${clampedMaxRepairs})...`);
        } catch {}

        const repairPrompt = buildRepairInstruction({
          originalInstruction: instruction,
          round: repairRounds,
          maxRounds: clampedMaxRepairs,
          changedFiles: patches.map((p) => p.path),
          failureSummary: verifyRes.failureSummary
        });

        const repairRes = await cliExecutor({
          requestedEngine: engine,
          instruction: repairPrompt,
          cwd: workDir,
          timeoutMs: 300000,
          aiPool,
          availableClis,
          nodeId: effectiveNodeId
        });
        if (repairRes?.output) {
          output = `${output ? `${output}\n\n` : ''}--- 🔧 Tự sửa vòng ${repairRounds} ---\n${repairRes.output}`;
        }
        if (Array.isArray(repairRes?.logs)) {
          logs.push(...repairRes.logs);
        }

        await collectCurrentPatches();
        verifyRes = await runHarnessVerification(workDir, {
          changedFiles: patches.map((p) => p.path),
          configuredHarness: harness,
          explicitVerifyCmd: verifyCommand
        });
      }

      verification = {
        ...verifyRes,
        repairRounds,
        maxRepairRounds: clampedMaxRepairs
      };
      if (verifyRes.ok) {
        logs.push(`✅ Harness kiểm chứng PASS 100%${repairRounds > 0 ? ` (sau ${repairRounds} vòng tự sửa)` : ''}`);
      } else {
        exitCode = exitCode === 0 ? 1 : exitCode;
        logs.push(`❌ Harness FAIL sau ${repairRounds} vòng tự sửa — chặn ghi đè lên nhánh chính!`);
      }
    }

    const verifyFailed = Boolean(verification && verification.ok === false);
    const warningFlag = Boolean(
      !verifyFailed && exitCode === 0 && (rejectedPatches > 0 || blockedPatches.length > 0 || hasPlaceholderOrMissingTool(output))
    );
    if (rejectedPatches > 0 && patches.length === 0) {
      output = `${output ? `${output}\n\n` : ''}${logs.filter((l) => l.startsWith('🛡️')).join('\n')}`;
    }
    if (verifyFailed && verification?.failureSummary) {
      output = `${output ? `${output}\n\n` : ''}🛡️ **Verify Gate đã chặn ghi đè code lỗi:**\n${verification.failureSummary}`;
    }

    return {
      ok: exitCode === 0 && !verifyFailed,
      warning: warningFlag,
      exitCode,
      quotaExhausted: exitCode !== 0 && Boolean(typeof cliQuotaExhaustedFlag !== 'undefined' ? cliQuotaExhaustedFlag : false),
      engine,
      model: resolvedModel || (engine === 'local-ai' ? (model || config.activeModel || config.defaultModel) : engine),
      usedFallbackApi,
      output,
      stdout: stdoutText,
      stderr: stderrText,
      error: exitCode !== 0 ? (stderrText || output) : '',
      handoffNote,
      downloads,
      commandOutputs,
      logs,
      patches,
      blockedPatches,
      gitDiff,
      worktreeMode,
      verification,
      rejectedPatches,
      durationMs: Date.now() - startedAt
    };
  } finally {
    if (wtHandle && typeof wtHandle.cleanup === 'function') {
      try { await wtHandle.cleanup(); } catch {}
    }
    if (stageDir) {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
    }
  }
}

export async function executeTaskLocally({
  project,
  engine,
  model,
  command = '',
  instruction,
  continueLast,
  aiHub,
  config,
  aiPool = null,
  availableClis = [],
  callExternalApiFn = null,
  nodeId = '',
  localMemory = null,
  memoryContext = ''
}) {
  const projectRoot = project?.path || os.homedir();
  if (!fs.existsSync(projectRoot)) {
    throw new Error(`Thư mục không tồn tại: ${projectRoot}`);
  }

  const isShellTask = isShellEngine(engine);
  let effectiveMemoryContext = isShellTask ? '' : String(memoryContext || '').trim();
  if (!isShellTask && !effectiveMemoryContext && localMemory && typeof localMemory.buildPromptContext === 'function') {
    try {
      const memRes = await localMemory.buildPromptContext(instruction, { topK: 3, maxTokens: 1500, projectKey: projectRoot });
      effectiveMemoryContext = memRes?.context || '';
    } catch {}
  }
  if (!isShellTask && effectiveMemoryContext && !String(instruction || '').includes('[BỘ NHỚ DÀI HẠN LIÊN QUAN')) {
    instruction = `${effectiveMemoryContext}\n\n${instruction}`;
  }

  const effectiveNodeId = String(nodeId || config?.nodeId || '').trim();
  const startedAt = Date.now();
  let result = { output: '', logs: [], modifiedFiles: [], exitCode: 0 };

  if (engine === 'external-api') {
    const r = callExternalApiFn
      ? await callExternalApiFn({ prompt: instruction, model, workerNodeId: effectiveNodeId })
      : await aiPool.callExternalApi({ prompt: instruction, model, workerNodeId: effectiveNodeId });
    result.output = r.reply;
    result.model = `${r.providerName || r.provider}: ${r.model}`;
    result.logs = [`☁️ External API: ${r.providerName || r.provider} (${r.model}) • ~${r.estTokens || 0} tok`];
  } else if (engine === 'web-ai') {
    const wRes = await aiPool.callWebAiChannel({
      prompt: instruction,
      channelId: model || '',
      workerNodeId: effectiveNodeId,
      openUrlFn: openUrlOnMachine,
      setClipboardFn: setClipboardText
    });
    result.output = wRes.reply;
    result.model = `Web AI: ${wRes.channelName}`;
    result.logs = [`🌐 ${wRes.channelName} (${wRes.mode})`];
  } else if (engine === 'auto-rotate' || ['agy', 'claude', 'opencode', 'codex', 'gemini'].includes(engine)) {
    const cliRes = await runCliWithRotation({
      requestedEngine: engine,
      instruction,
      cwd: projectRoot,
      continueLast,
      aiPool,
      availableClis,
      nodeId: effectiveNodeId
    });
    result.exitCode = cliRes.exitCode;
    result.output = cliRes.output;
    result.logs = cliRes.logs;
    result.model = cliRes.model || '';
    result.rotationNote = cliRes.rotationNote || '';

    if (result.exitCode !== 0 && aiPool?.vault?.rotation?.fallbackToExternalApi && (callExternalApiFn || aiPool.getPublicState().activeApiCount > 0)) {
      try {
        const r = callExternalApiFn
          ? await callExternalApiFn({ prompt: instruction, model, workerNodeId: effectiveNodeId })
          : await aiPool.callExternalApi({ prompt: instruction, model, workerNodeId: effectiveNodeId });
        result.exitCode = 0;
        result.output = r.reply;
        result.model = `Fallback API: ${r.providerName || r.provider} (${r.model})`;
        result.usedFallbackApi = true;
        result.logs.push(`☁️ Đã tự động chuyển sang External API: ${r.providerName || r.provider} (${r.model})`);
      } catch {}
    }
  } else if (engine === 'shell') {
    const shellCheck = resolvePureShellCommand({ command, instruction });
    if (!shellCheck.ok) {
      result.exitCode = 2;
      result.stdout = '';
      result.stderr = shellCheck.error;
      result.error = shellCheck.error;
      result.output = shellCheck.error;
    } else {
      const shRes = await runShell(shellCheck.command, projectRoot, 120000);
      result.exitCode = shRes.exitCode;
      result.stdout = shRes.stdout || '';
      result.stderr = shRes.stderr || '';
      result.error = shRes.exitCode !== 0 ? (shRes.stderr || shRes.stdout || `exit ${shRes.exitCode}`) : '';
      result.output = [shRes.stdout, shRes.stderr].filter(Boolean).join('\n--- STDERR ---\n') || '(Không có output)';
    }
  } else {
    let localErr = null;
    if (!aiHub) {
      localErr = new Error('Chưa tìm thấy máy nào đã liên kết đang chạy Ollama Local AI.');
    } else {
      const useModel = model || aiHub.model || config.activeModel || config.defaultModel || '';
      try {
        const aiRes = await runLocalAiAgent({
          projectRoot,
          instruction,
          aiEndpoint: aiHub.chatUrl,
          authHeaders: aiHub.isRemote ? aiHub.authHeaders : null,
          model: useModel
        });
        result.output = aiRes.output;
        result.logs = aiRes.logs;
        result.modifiedFiles = aiRes.modifiedFiles;
      } catch (err) {
        localErr = err;
      }
    }

    const adequacy = isLocalAiFailureOrInadequate(result.output, localErr, { instruction });
    const canEscalate = Boolean(aiPool?.vault?.rotation?.autoEscalateLocalToApi !== false);
    if (adequacy.inadequate) {
      let escalated = false;
      if (canEscalate && (callExternalApiFn || aiPool?.getPublicState?.().activeApiCount > 0)) {
        try {
          const r = callExternalApiFn
            ? await callExternalApiFn({ prompt: instruction, model: '', workerNodeId: effectiveNodeId })
            : await aiPool.callExternalApi({ prompt: instruction, model: '', workerNodeId: effectiveNodeId });
          result.exitCode = 0;
          result.output = r.reply;
          result.model = `Escalated API: ${r.providerName || r.provider} (${r.model})`;
          result.logs.push(`⚡ Local AI không xử lý được (${adequacy.reason}) → Tự chuyển sang External API: ${r.providerName || r.provider} (${r.model})`);
          escalated = true;
        } catch {}
      }
      if (!escalated && canEscalate && Array.isArray(availableClis) && availableClis.length > 0 && aiPool) {
        try {
          const cliRes = await runCliWithRotation({
            requestedEngine: 'auto-rotate',
            instruction,
            cwd: projectRoot,
            continueLast,
            aiPool,
            availableClis,
            nodeId: effectiveNodeId
          });
          if (cliRes.exitCode === 0) {
            result.exitCode = 0;
            result.output = cliRes.output;
            result.model = `Escalated CLI: ${cliRes.rotationNote || cliRes.usedEngine}`;
            result.logs.push(`⚡ Local AI không xử lý được → Tự chuyển sang CLI (${cliRes.usedEngine})`, ...(cliRes.logs || []));
            escalated = true;
          }
        } catch {}
      }
      if (!escalated && localErr) {
        throw localErr;
      }
    }
  }

  const git = project?.id === '__system__' ? { isGit: false, branch: null, status: '', diffStat: '' } : await getGitSnapshot(projectRoot);
  return {
    ...result,
    git,
    durationMs: Date.now() - startedAt
  };
}
