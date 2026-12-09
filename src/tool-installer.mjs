import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR, DATA_DIR } from './config.mjs';
import { getEnhancedEnv, resolveWindowsPowerShell } from './ai-models.mjs';
import { normalizePlatform, getPlatformDisplayLabel } from './machine-setup.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_MANIFEST_PATH = path.join(ROOT_DIR, 'tools_manifest.json');
const STATUS_CACHE_TTL_MS = 15_000;

let statusCache = { key: '', at: 0, data: null };
const activeInstalls = new Map(); // toolId -> { child, startedAt }

export function getToolsRuntimeDir(customToolsDir = '') {
  if (customToolsDir && String(customToolsDir).trim()) {
    return path.resolve(String(customToolsDir).trim());
  }
  if (process.env.TUNLINK_TOOLS_DIR && String(process.env.TUNLINK_TOOLS_DIR).trim()) {
    return path.resolve(String(process.env.TUNLINK_TOOLS_DIR).trim());
  }
  return path.join(DATA_DIR, 'tools');
}

export function buildToolProcessEnv({ toolsDir = '' } = {}) {
  const resolvedToolsDir = getToolsRuntimeDir(toolsDir);
  const env = getEnhancedEnv({
    ...process.env,
    TUNLINK_TOOLS_DIR: resolvedToolsDir,
    PLAYWRIGHT_BROWSERS_PATH: path.join(resolvedToolsDir, 'playwright-browsers')
  });
  env.TUNLINK_TOOLS_DIR = resolvedToolsDir;
  env.TUNLINK_VENV_DIR = path.join(resolvedToolsDir, 'venv');
  env.TUNLINK_NODE_DIR = path.join(resolvedToolsDir, 'node');
  env.PLAYWRIGHT_BROWSERS_PATH = path.join(resolvedToolsDir, 'playwright-browsers');
  return env;
}

export function loadToolsManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
  const resolvedPath = path.resolve(manifestPath || DEFAULT_MANIFEST_PATH);
  const raw = fs.readFileSync(resolvedPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.tools)) {
    throw new Error(`Manifest không hợp lệ tại ${resolvedPath}: thiếu mảng tools.`);
  }
  return {
    version: String(parsed.version || '1.0.0'),
    tools: parsed.tools.map((t) => ({
      id: String(t.id || '').trim(),
      name: String(t.name || t.id || '').trim(),
      icon: String(t.icon || '🧰'),
      category: String(t.category || 'general'),
      optional: Boolean(t.optional),
      requires_gpu: Boolean(t.requires_gpu),
      verify_chromium: Boolean(t.verify_chromium),
      description: String(t.description || ''),
      role_for_ai: String(t.role_for_ai || t.description || ''),
      check_cmd: t.check_cmd || '',
      install_cmds: t.install_cmds && typeof t.install_cmds === 'object' ? { ...t.install_cmds } : {}
    }))
  };
}

export function invalidateToolsStatusCache() {
  statusCache = { key: '', at: 0, data: null };
}

export function isToolInstalling(toolId) {
  return activeInstalls.has(String(toolId || '').trim().toLowerCase());
}

function getShellInvocation(command, platform = process.platform) {
  const norm = normalizePlatform(platform);
  if (norm === 'win32') {
    const ps = typeof resolveWindowsPowerShell === 'function' ? resolveWindowsPowerShell() : 'powershell.exe';
    return {
      file: ps,
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command]
    };
  }
  const bashPath = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash';
  return {
    file: bashPath,
    args: ['-lc', command]
  };
}

function resolvePlatformCommand(cmdSpec, platform = process.platform) {
  if (!cmdSpec) return '';
  if (typeof cmdSpec === 'string') return cmdSpec.trim();
  if (typeof cmdSpec === 'object') {
    const norm = normalizePlatform(platform);
    return String(cmdSpec[norm] || cmdSpec.default || '').trim();
  }
  return '';
}

function extractCompactVersion(stdout = '', stderr = '') {
  const combined = `${stdout || ''}\n${stderr || ''}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (combined.length === 0) return '';
  return combined[0].slice(0, 140);
}

export async function detectNvidiaGpu({ execFn = execFileAsync } = {}) {
  try {
    const env = getEnhancedEnv(process.env);
    const { stdout } = await execFn(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader'],
      { timeout: 4000, env, windowsHide: true }
    );
    const lines = String(stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      return {
        available: false,
        gpus: [],
        summary: 'Không phát hiện NVIDIA GPU (nvidia-smi không trả về thiết bị)'
      };
    }
    const gpus = lines.map((line) => {
      const parts = line.split(',').map((p) => p.trim());
      return {
        name: parts[0] || 'NVIDIA GPU',
        memoryTotal: parts[1] || '',
        driverVersion: parts[2] || ''
      };
    });
    const summary = gpus
      .map((g) => (g.memoryTotal ? `${g.name} (${g.memoryTotal})` : g.name))
      .join(', ');
    return {
      available: true,
      gpus,
      summary
    };
  } catch {
    return {
      available: false,
      gpus: [],
      summary: 'Không phát hiện NVIDIA GPU (nvidia-smi không khả dụng)'
    };
  }
}

export async function checkChromiumInstalled(env = buildToolProcessEnv(), platform = process.platform) {
  const norm = normalizePlatform(platform);
  const candidateDirs = [
    env.PLAYWRIGHT_BROWSERS_PATH,
    norm === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
      : norm === 'win32'
        ? path.join(env.LOCALAPPDATA || process.env.LOCALAPPDATA || '', 'ms-playwright')
        : path.join(os.homedir(), '.cache', 'ms-playwright')
  ].filter(Boolean);

  for (const dir of candidateDirs) {
    try {
      if (!fs.existsSync(dir)) continue;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const chromiumDirs = entries
        .filter((e) => e.isDirectory() && /^(chromium|chromium_headless_shell)-/i.test(e.name))
        .map((e) => path.join(dir, e.name));
      for (const cDir of chromiumDirs) {
        const possibleBins = norm === 'win32'
          ? [
              path.join(cDir, 'chrome-win', 'chrome.exe'),
              path.join(cDir, 'chrome-win64', 'chrome.exe'),
              path.join(cDir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
            ]
          : norm === 'darwin'
            ? [
                path.join(cDir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
                path.join(cDir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
                path.join(cDir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell')
              ]
            : [
                path.join(cDir, 'chrome-linux', 'chrome'),
                path.join(cDir, 'chrome-linux64', 'chrome'),
                path.join(cDir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
              ];
        if (possibleBins.some((b) => fs.existsSync(b))) {
          return { ok: true, detail: `Chromium sẵn sàng (${path.basename(cDir)})` };
        }
        // Fallback: non-empty browser folder
        const subFiles = fs.readdirSync(cDir);
        if (subFiles.length > 0 && !subFiles.every((f) => f === 'DEPENDENCIES_VALIDATED')) {
          return { ok: true, detail: `Chromium sẵn sàng (${path.basename(cDir)})` };
        }
      }
    } catch {
      // ignore unreadable cache dir
    }
  }

  // Fallback check via venv python playwright API if available
  const venvPy = norm === 'win32'
    ? path.join(env.TUNLINK_VENV_DIR || '', 'Scripts', 'python.exe')
    : path.join(env.TUNLINK_VENV_DIR || '', 'bin', 'python');
  if (venvPy && fs.existsSync(venvPy)) {
    try {
      const { stdout } = await execFileAsync(
        venvPy,
        ['-c', 'import os; from playwright.sync_api import sync_playwright; p = sync_playwright().start(); exe = p.chromium.executable_path; p.stop(); print(exe if exe and os.path.exists(exe) else "")'],
        { timeout: 6000, env, windowsHide: true }
      );
      const exePath = String(stdout || '').trim();
      if (exePath && fs.existsSync(exePath)) {
        return { ok: true, detail: `Chromium sẵn sàng (${path.basename(path.dirname(exePath))})` };
      }
    } catch {
      // fall through
    }
  }

  return { ok: false, detail: 'Đã có Playwright CLI nhưng chưa tải Chromium browser' };
}

export async function checkToolInstalled(
  tool,
  { platform = process.platform, env = buildToolProcessEnv(), gpuAvailable = false } = {}
) {
  const norm = normalizePlatform(platform);
  const checkCmd = resolvePlatformCommand(tool.check_cmd, norm);
  const installCmd = resolvePlatformCommand(tool.install_cmds, norm);
  const installing = isToolInstalling(tool.id);

  let installed = false;
  let version = '';
  let detail = '';

  if (checkCmd) {
    const inv = getShellInvocation(checkCmd, norm);
    try {
      const { stdout, stderr } = await execFileAsync(inv.file, inv.args, {
        timeout: 6000,
        env,
        windowsHide: true,
        maxBuffer: 512 * 1024
      });
      version = extractCompactVersion(stdout, stderr);
      installed = true;
      detail = version || 'Đã cài đặt';
    } catch {
      installed = false;
      detail = 'Chưa cài đặt';
    }
  }

  if (installed && tool.verify_chromium) {
    const chromiumCheck = await checkChromiumInstalled(env, norm);
    if (!chromiumCheck.ok) {
      installed = false;
      detail = chromiumCheck.detail;
    } else {
      detail = version ? `${version} • ${chromiumCheck.detail}` : chromiumCheck.detail;
    }
  }

  const gpuSupported = tool.requires_gpu ? Boolean(gpuAvailable) : true;
  const installable = Boolean(installCmd) && (!tool.requires_gpu || norm !== 'darwin');

  return {
    id: tool.id,
    name: tool.name,
    icon: tool.icon,
    category: tool.category,
    description: tool.description,
    role_for_ai: tool.role_for_ai,
    optional: Boolean(tool.optional),
    requires_gpu: Boolean(tool.requires_gpu),
    installed,
    installing,
    version,
    detail,
    gpu_supported: gpuSupported,
    installable,
    checked_at: Date.now()
  };
}

export async function getToolsStatus({
  force = false,
  manifestPath = DEFAULT_MANIFEST_PATH,
  toolsDir = '',
  platform = process.platform
} = {}) {
  const resolvedManifestPath = path.resolve(manifestPath || DEFAULT_MANIFEST_PATH);
  const resolvedToolsDir = getToolsRuntimeDir(toolsDir);
  const norm = normalizePlatform(platform);
  const cacheKey = `${resolvedManifestPath}::${resolvedToolsDir}::${norm}`;

  if (
    !force &&
    statusCache.data &&
    statusCache.key === cacheKey &&
    Date.now() - statusCache.at < STATUS_CACHE_TTL_MS &&
    activeInstalls.size === 0
  ) {
    return statusCache.data;
  }

  const manifest = loadToolsManifest(resolvedManifestPath);
  const env = buildToolProcessEnv({ toolsDir: resolvedToolsDir });
  const gpu = await detectNvidiaGpu();

  const tools = await Promise.all(
    manifest.tools.map((tool) =>
      checkToolInstalled(tool, {
        platform: norm,
        env,
        gpuAvailable: gpu.available
      })
    )
  );

  const result = {
    ok: true,
    manifestVersion: manifest.version,
    platform: norm,
    osLabel: getPlatformDisplayLabel(norm),
    toolsDir: resolvedToolsDir,
    gpu,
    tools,
    installedIds: tools.filter((t) => t.installed).map((t) => t.id),
    missingIds: tools.filter((t) => !t.installed).map((t) => t.id),
    activeInstalls: Array.from(activeInstalls.keys()),
    checkedAt: Date.now()
  };

  statusCache = { key: cacheKey, at: Date.now(), data: result };
  return result;
}

function createLineEmitter(onLine) {
  let buffer = '';
  return {
    push(chunk) {
      buffer += String(chunk || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const parts = buffer.split('\n');
      buffer = parts.pop() || '';
      for (const line of parts) {
        onLine(line);
      }
    },
    flush() {
      if (buffer.length > 0) {
        onLine(buffer);
        buffer = '';
      }
    }
  };
}

export function streamToolInstall(
  toolId,
  {
    onEvent = () => {},
    manifestPath = DEFAULT_MANIFEST_PATH,
    toolsDir = '',
    platform = process.platform
  } = {}
) {
  const cleanId = String(toolId || '').trim().toLowerCase();
  const resolvedManifestPath = path.resolve(manifestPath || DEFAULT_MANIFEST_PATH);
  const manifest = loadToolsManifest(resolvedManifestPath);
  const tool = manifest.tools.find((t) => t.id.toLowerCase() === cleanId);

  if (!tool) {
    return {
      ok: false,
      statusCode: 404,
      error: `Không tìm thấy công cụ "${cleanId}" trong tools_manifest.json.`
    };
  }
  if (activeInstalls.has(tool.id)) {
    return {
      ok: false,
      statusCode: 409,
      error: `Công cụ "${tool.name}" đang được cài đặt.`
    };
  }

  const norm = normalizePlatform(platform);
  const installCmd = resolvePlatformCommand(tool.install_cmds, norm);
  if (!installCmd) {
    return {
      ok: false,
      statusCode: 400,
      error: `Chưa hỗ trợ lệnh cài đặt cho hệ điều hành ${getPlatformDisplayLabel(norm)}.`
    };
  }

  const resolvedToolsDir = getToolsRuntimeDir(toolsDir);
  fs.mkdirSync(resolvedToolsDir, { recursive: true });
  const env = buildToolProcessEnv({ toolsDir: resolvedToolsDir });
  const inv = getShellInvocation(installCmd, norm);

  const child = spawn(inv.file, inv.args, {
    cwd: ROOT_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  activeInstalls.set(tool.id, { child, startedAt: Date.now() });

  const emit = (evt) => {
    try {
      onEvent(evt);
    } catch {
      // Ignore callback errors (e.g. disconnected SSE consumer)
    }
  };

  emit({
    type: 'start',
    toolId: tool.id,
    name: tool.name,
    platform: norm,
    toolsDir: resolvedToolsDir,
    command: installCmd.split('\n')[0].slice(0, 120),
    timestamp: Date.now()
  });

  const stdoutEmitter = createLineEmitter((line) => {
    emit({ type: 'log', toolId: tool.id, stream: 'stdout', line, timestamp: Date.now() });
  });
  const stderrEmitter = createLineEmitter((line) => {
    emit({ type: 'log', toolId: tool.id, stream: 'stderr', line, timestamp: Date.now() });
  });

  child.stdout?.on('data', (chunk) => stdoutEmitter.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk) => stderrEmitter.push(chunk.toString('utf8')));

  const promise = new Promise((resolve) => {
    let settled = false;
    const finalize = async (exitCode, spawnErr = null) => {
      if (settled) return;
      settled = true;
      stdoutEmitter.flush();
      stderrEmitter.flush();
      activeInstalls.delete(tool.id);
      invalidateToolsStatusCache();

      if (spawnErr) {
        emit({
          type: 'error',
          toolId: tool.id,
          message: spawnErr.message || 'Không thể khởi chạy tiến trình cài đặt.',
          timestamp: Date.now()
        });
        resolve({ ok: false, exitCode: 1, error: spawnErr.message });
        return;
      }

      const gpu = await detectNvidiaGpu().catch(() => ({ available: false }));
      const refreshed = await checkToolInstalled(tool, {
        platform: norm,
        env,
        gpuAvailable: gpu.available
      }).catch(() => ({
        id: tool.id,
        name: tool.name,
        installed: false,
        detail: 'Không kiểm tra lại được trạng thái sau khi cài.'
      }));

      const ok = exitCode === 0 && Boolean(refreshed.installed);
      const donePayload = {
        type: 'done',
        toolId: tool.id,
        exitCode,
        ok,
        installed: Boolean(refreshed.installed),
        tool: refreshed,
        timestamp: Date.now()
      };
      emit(donePayload);
      resolve(donePayload);
    };

    child.on('error', (err) => {
      finalize(1, err);
    });
    child.on('close', (code) => {
      finalize(typeof code === 'number' ? code : 1, null);
    });
  });

  return { ok: true, child, promise };
}

export function buildInstalledToolsPromptBlock(status) {
  if (!status || !Array.isArray(status.tools) || status.tools.length === 0) {
    return '';
  }
  const gpuLine = status.gpu?.available
    ? `Phần cứng GPU: NVIDIA GPU sẵn sàng (${status.gpu.summary})`
    : 'Phần cứng GPU: Không có NVIDIA GPU (chỉ dùng tác vụ CPU/Web hoặc ComfyUI không khả dụng local)';

  const installedTools = status.tools.filter((t) => t.installed);
  const missingTools = status.tools.filter((t) => !t.installed);

  const lines = [
    '[CÔNG CỤ TẠO VIDEO & MEDIA CỤC BỘ (1-Click Tool Installer)]',
    gpuLine
  ];

  if (installedTools.length > 0) {
    lines.push('Công cụ ĐÃ CÀI ĐẶT (installed: true — có thể dùng ngay qua engine="shell" hoặc script):');
    for (const t of installedTools) {
      lines.push(`- ${t.id} (${t.name}${t.version ? ` • ${t.version}` : ''}): ${t.role_for_ai || t.description}`);
    }
  } else {
    lines.push('Công cụ ĐÃ CÀI ĐẶT: (Chưa có công cụ video/media nào được cài sẵn)');
  }

  if (missingTools.length > 0) {
    lines.push('Công cụ CHƯA CÀI ĐẶT (installed: false):');
    for (const t of missingTools) {
      const gpuNote = t.requires_gpu ? ' [Tùy chọn, yêu cầu NVIDIA GPU]' : '';
      lines.push(`- ${t.id} (${t.name})${gpuNote}: ${t.description}`);
    }
  }

  lines.push(
    'Hướng dẫn cho AI Planner khi lập kế hoạch tạo/dựng video, giọng đọc TTS, phụ đề, motion graphics hoặc tự động hóa trình duyệt:',
    '- Ưu tiên sử dụng các công cụ nằm trong danh sách ĐÃ CÀI ĐẶT (đã được thêm sẵn vào PATH của TunLink khi chạy lệnh shell/script).',
    '- Nếu tác vụ yêu cầu công cụ đang nằm trong danh sách CHƯA CÀI ĐẶT, hãy thông báo rõ tên công cụ còn thiếu và nhắc người dùng mở Tab ⚙️ Cài đặt & Bảo mật (/tools hoặc /security) → mục "🧰 1-Click Tool Installer" để bấm nút "Cài đặt" ngay trên giao diện.'
  );

  return lines.join('\n');
}
