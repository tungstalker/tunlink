import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT_DIR, getOsUsername } from './config.mjs';
import {
  findRustDeskBinary,
  installRustDeskOnThisMachine,
  fetchLatestRustDeskAsset,
  findCrossDeskBinary,
  installCrossDeskOnThisMachine,
  fetchLatestCrossDeskAsset,
  findTailscaleBinary
} from './integrations.mjs';
import { detectGlass, installGlassOnThisMachine } from './glass-sidecar.mjs';
import { detectAdminPrivileged, appendAdminAuditLog } from './admin-privilege.mjs';
import { findGitBinary } from './updater.mjs';
import {
  getEnhancedEnv,
  resolveWindowsCmd,
  resolveWindowsPowerShell,
  detectAllAiClis,
  clearCliDetectCache,
  getStrataDetails,
  startLocalStrata,
  getBasaltDetails,
  getBasaltInstallDir,
  ensureBasaltConfigFile,
  findBasaltBinary,
  startLocalBasalt,
  getMagnitudeDetails,
  startLocalMagnitude,
  stopLocalMagnitude,
  getOllamaDetails,
  DEFAULT_MAGNITUDE_URL
} from './ai-models.mjs';
import { clearCachedPythonBinary } from './control.mjs';
import {
  getSavedOsCredentials,
  getSavedOsCredentialsStatus,
  saveOsCredentials,
  clearSavedOsCredentials,
  getEffectiveSudoPassword,
  verifyLinuxSudoPassword,
  runLinuxAdminCommand
} from './machine-credentials.mjs';

const execFileAsync = promisify(execFile);

export function normalizePlatform(rawPlatform) {
  const p = String(rawPlatform || process.platform || '').toLowerCase().trim();
  if (p === 'win32' || p === 'windows') return 'win32';
  if (p === 'darwin' || p === 'macos' || p === 'mac') return 'darwin';
  if (p === 'android') return 'android';
  return 'linux';
}

export function getPlatformDisplayLabel(rawPlatform) {
  const p = normalizePlatform(rawPlatform);
  if (p === 'win32') return 'Windows';
  if (p === 'darwin') return 'macOS';
  if (p === 'android') return 'Android';
  return 'Ubuntu / Linux';
}

export function getAiCliCatalogItems(rawPlatform = process.platform) {
  const platform = normalizePlatform(rawPlatform);
  if (platform === 'android') return [];
  const isWin = platform === 'win32';
  return [
    {
      id: 'cli-agy',
      name: 'Antigravity CLI (agy)',
      icon: '🚀',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'Google Antigravity IDE & CLI (agy) điều phối code đa tác vụ bằng Gemini 4 / Claude.',
      commandHint: isWin ? 'https://antigravity.google/download' : 'https://antigravity.google/download'
    },
    {
      id: 'cli-opencode',
      name: 'OpenCode CLI (opencode)',
      icon: '⚡',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'Agent lập trình mã nguồn mở đa model trên Terminal (npm @opencode/cli hoặc opencode.ai).',
      commandHint: isWin ? 'npm install -g @opencode/cli' : 'curl -fsSL https://opencode.ai/v2/install | bash'
    },
    {
      id: 'cli-claude',
      name: 'Claude Code (claude)',
      icon: '🟠',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'Anthropic Claude Code CLI — lập trình, refactor & debug trực tiếp trên repo.',
      commandHint: 'npm install -g @anthropic-ai/claude-code'
    },
    {
      id: 'cli-codex',
      name: 'Codex CLI (codex)',
      icon: '🟢',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'OpenAI Codex CLI (o3 / o4-mini / GPT-4.1) cho tác vụ code tự động.',
      commandHint: 'npm install -g @openai/codex'
    },
    {
      id: 'cli-gemini',
      name: 'Gemini CLI (gemini)',
      icon: '💎',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'Google Gemini CLI chính chủ hỗ trợ tài khoản Google miễn phí/Pro/Ultra.',
      commandHint: 'npm install -g @google/gemini-cli'
    },
    {
      id: 'cli-openclaw',
      name: 'OpenClaw Agent (openclaw)',
      icon: '🦞',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'OpenClaw Autonomous Agent CLI & Gateway tích hợp thẳng vào AI Swarm.',
      commandHint: 'npm install -g openclaw'
    },
    {
      id: 'cli-hermes',
      name: 'Hermes Agent (hermes)',
      icon: '🪽',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'Nous Research Hermes Agent CLI — agent tự hành suy luận & chạy công cụ.',
      commandHint: isWin ? 'pip install hermes-agent' : 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash'
    },
    {
      id: 'app-nod',
      name: 'NOD AI Desktop (nod)',
      icon: '🧠',
      category: 'ai-cli',
      essential: false,
      requiresAdmin: false,
      description: 'Ứng dụng NOD AI Desktop & cầu nối điều phối Local AI trong hệ sinh thái TunLink.',
      commandHint: isWin ? 'NOD Desktop / Start-NOD-AI.ps1' : '/usr/local/bin/nod'
    }
  ];
}

export function getEssentialSoftwareCatalog(rawPlatform = process.platform) {
  const platform = normalizePlatform(rawPlatform);
  const aiCliItems = getAiCliCatalogItems(platform);

  if (platform === 'win32') {
    return [
      {
        id: 'tunlink-autostart',
        name: 'TunLink Auto-Start & Firewall',
        icon: '🚀',
        category: 'system',
        essential: true,
        requiresAdmin: true,
        description: 'Tự khởi chạy TunLink khi vào Windows + mở cổng Firewall 48788/48787.',
        commandHint: 'Scheduled Task (Highest) + Firewall 48788/TCP & 48787/UDP'
      },
      {
        id: 'python-pillow',
        name: 'Python 3 + Pillow (Remote Web)',
        icon: '🐍',
        category: 'remote',
        essential: true,
        requiresAdmin: false,
        description: 'Bắt buộc để điều khiển màn hình trực tiếp trên trình duyệt Windows.',
        commandHint: 'winget install Python.Python.3.12 && pip install pillow'
      },
      {
        id: 'rustdesk',
        name: 'RustDesk Remote 60fps',
        icon: '🦀',
        category: 'remote',
        essential: true,
        requiresAdmin: true,
        description: 'Điều khiển màn hình 60fps siêu mượt xuyên NAT/Internet 1-chạm.',
        commandHint: 'GitHub Releases .exe (--silent-install)'
      },
      {
        id: 'crossdesk',
        name: 'CrossDesk Remote (kunkundi)',
        icon: '💠',
        category: 'remote',
        essential: false,
        requiresAdmin: true,
        description: 'Kênh điều khiển máy tính mã nguồn mở (MiniRTC), hỗ trợ Web Client & Direct IP :52888.',
        commandHint: 'GitHub Releases kunkundi/crossdesk .exe (/S)'
      },
      {
        id: 'glass',
        name: 'Glass Remote (60–120 FPS Web)',
        icon: '🪟',
        category: 'remote',
        essential: false,
        requiresAdmin: false,
        description: 'Remote Desktop Web 60–120 FPS siêu mượt qua trình duyệt (Ntarasiuk/glass, chạy LAN/Tailscale).',
        commandHint: 'irm glassdesk.dev/install.ps1 | iex'
      },
      {
        id: 'tailscale',
        name: 'Tailscale VPN Mesh',
        icon: '🛡️',
        category: 'network',
        essential: true,
        requiresAdmin: true,
        description: 'Tạo mạng LAN ảo mã hóa giữa mọi máy (hỗ trợ RDP & RustDesk IP trực tiếp).',
        commandHint: 'winget install -e --id Tailscale.Tailscale'
      },
      {
        id: 'git',
        name: 'Git for Windows',
        icon: '📦',
        category: 'system',
        essential: true,
        requiresAdmin: false,
        description: 'Cần thiết để tự cập nhật TunLink từ GitHub và chạy Coding Agents.',
        commandHint: 'winget install -e --id Git.Git'
      },
      {
        id: 'cloudflared',
        name: 'Cloudflare Tunnel (cloudflared)',
        icon: '☁️',
        category: 'network',
        essential: false,
        requiresAdmin: false,
        description: 'Tạo đường dẫn HTTPS cá nhân truy cập mọi máy từ điện thoại & WAN.',
        commandHint: 'winget install -e --id Cloudflare.cloudflared'
      },
      {
        id: 'ollama',
        name: 'Ollama Local AI',
        icon: '🦙',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Chạy AI cục bộ ổn định trên mọi GPU NVIDIA/CPU & ghép đa VGA.',
        commandHint: 'winget install -e --id Ollama.Ollama'
      },
      {
        id: 'strata',
        name: 'Strata AI (:11435)',
        icon: '⚡',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Chạy AI cục bộ MoE cỡ lớn tốc độ cao ở cổng 11435 (--access lan).',
        commandHint: 'irm https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex'
      },
      {
        id: 'basalt',
        name: 'Basalt AI (:11436 • Blackwell)',
        icon: '🪨',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Engine NVFP4 chuyên dụng cho GPU NVIDIA Blackwell (RTX 50-series / GB10 / DGX Spark).',
        commandHint: 'https://github.com/jesdga95/basalt/releases/latest'
      },
      {
        id: 'magnitude',
        name: 'Magnitude AI (:10100 • GPU+RAM+SSD)',
        icon: '🧲',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Engine Rust chạy model lớn chia tải GPU + RAM + SSD, tự tinh chỉnh kernel (API :10100/inference/v1).',
        commandHint: 'irm https://magnitude.dev/install.ps1 | iex'
      },
      {
        id: 'obsidian',
        name: 'Obsidian Knowledge Vault',
        icon: '🟣',
        category: 'productivity',
        essential: false,
        requiresAdmin: false,
        description: 'Kho tri thức & bộ nhớ Markdown/Wikilinks giúp TunLink AI liên kết ngữ cảnh giữa các dự án.',
        commandHint: 'winget install -e --id Obsidian.Obsidian'
      },
      ...aiCliItems
    ];
  }

  if (platform === 'linux') {
    return [
      {
        id: 'tunlink-autostart',
        name: 'TunLink Systemd + Autostart + UFW',
        icon: '🚀',
        category: 'system',
        essential: true,
        requiresAdmin: false,
        description: 'Tự khởi chạy TunLink khi vào Desktop Ubuntu + mở cổng UFW 48788/48787.',
        commandHint: 'systemd --user + ~/.config/autostart/tunlink.desktop + ufw'
      },
      {
        id: 'remote-tools',
        name: 'Remote & Clipboard Tools',
        icon: '🖥️',
        category: 'remote',
        essential: true,
        requiresAdmin: true,
        description: 'Cài scrot, xdotool, xclip, python3-pil, xvfb, gnome-remote-desktop, freerdp3-x11 (hoặc freerdp2-x11), libwinpr3-tools (hoặc winpr-utils) cho Remote Web, Wayland Bridge & RDP 0-prompt.',
        commandHint: 'sudo apt-get install -y scrot xdotool xclip python3-pil xvfb gnome-remote-desktop && (sudo apt-get install -y freerdp3-x11 || sudo apt-get install -y freerdp2-x11) && (sudo apt-get install -y libwinpr3-tools || sudo apt-get install -y winpr-utils)'
      },
      {
        id: 'rustdesk',
        name: 'RustDesk Remote (.deb)',
        icon: '🦀',
        category: 'remote',
        essential: true,
        requiresAdmin: true,
        description: 'Tự tải gói .deb mới nhất từ GitHub và cài RustDesk 60fps cho Ubuntu.',
        commandHint: 'GitHub Releases .deb && sudo apt-get install -y ./rustdesk.deb'
      },
      {
        id: 'crossdesk',
        name: 'CrossDesk Remote (.deb)',
        icon: '💠',
        category: 'remote',
        essential: false,
        requiresAdmin: true,
        description: 'Tự tải gói .deb từ github.com/kunkundi/crossdesk — hỗ trợ GUI, Headless & Web Client.',
        commandHint: 'GitHub Releases .deb && sudo apt-get install -y ./crossdesk.deb'
      },
      {
        id: 'glass',
        name: 'Glass Remote (60–120 FPS Web)',
        icon: '🪟',
        category: 'remote',
        essential: false,
        requiresAdmin: false,
        description: 'Remote Desktop Web 60–120 FPS hỗ trợ Wayland/X11 + NVENC (Ntarasiuk/glass, systemd --user).',
        commandHint: 'curl -fsSL glassdesk.dev | sh (GLASS_ENCODER=nvenc + systemd --user)'
      },
      {
        id: 'tailscale',
        name: 'Tailscale VPN Mesh',
        icon: '🛡️',
        category: 'network',
        essential: true,
        requiresAdmin: true,
        description: 'Mạng LAN ảo xuyên Internet kết nối thẳng Windows ↔ Ubuntu ↔ Mobile.',
        commandHint: 'curl -fsSL https://tailscale.com/install.sh | sh'
      },
      {
        id: 'git',
        name: 'Git & Curl',
        icon: '📦',
        category: 'system',
        essential: true,
        requiresAdmin: true,
        description: 'Cần thiết để tự cập nhật TunLink và chạy các công cụ AI CLI.',
        commandHint: 'sudo apt-get install -y git curl'
      },
      {
        id: 'cloudflared',
        name: 'Cloudflare Tunnel (cloudflared)',
        icon: '☁️',
        category: 'network',
        essential: false,
        requiresAdmin: true,
        description: 'Mở cổng truy cập HTTPS cá nhân qua Cloudflare Tunnel.',
        commandHint: 'GitHub Releases cloudflared .deb'
      },
      {
        id: 'ollama',
        name: 'Ollama Local AI',
        icon: '🦙',
        category: 'local-ai',
        essential: false,
        requiresAdmin: true,
        description: 'Chạy AI cục bộ ổn định trên mọi GPU NVIDIA/CPU & ghép đa VGA Ubuntu.',
        commandHint: 'curl -fsSL https://ollama.com/install.sh | sh'
      },
      {
        id: 'strata',
        name: 'Strata AI (:11435)',
        icon: '⚡',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Chạy AI cục bộ MoE cỡ lớn tốc độ cao ở cổng 11435 (--access lan).',
        commandHint: 'bash scripts/setup-strata.sh'
      },
      {
        id: 'basalt',
        name: 'Basalt AI (:11436 • Blackwell)',
        icon: '🪨',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Engine NVFP4 chuyên dụng cho GPU NVIDIA Blackwell (RTX 50-series / GB10 / DGX Spark).',
        commandHint: 'https://github.com/jesdga95/basalt/releases/latest'
      },
      {
        id: 'magnitude',
        name: 'Magnitude AI (:10100 • GPU+RAM+SSD)',
        icon: '🧲',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Engine Rust chạy model lớn chia tải GPU + RAM + SSD, tự tinh chỉnh kernel (API :10100/inference/v1).',
        commandHint: 'curl -fsSL https://magnitude.dev/install.sh | sh'
      },
      {
        id: 'obsidian',
        name: 'Obsidian Knowledge Vault',
        icon: '🟣',
        category: 'productivity',
        essential: false,
        requiresAdmin: false,
        description: 'Kho tri thức & bộ nhớ Markdown/Wikilinks giúp TunLink AI liên kết ngữ cảnh giữa các dự án.',
        commandHint: 'flatpak install -y flathub md.obsidian.Obsidian'
      },
      ...aiCliItems
    ];
  }

  if (platform === 'darwin') {
    return [
      {
        id: 'tunlink-autostart',
        name: 'TunLink LaunchAgent Auto-Start',
        icon: '🚀',
        category: 'system',
        essential: true,
        requiresAdmin: false,
        description: 'Tạo LaunchAgent tự khởi chạy TunLink ngay khi đăng nhập macOS.',
        commandHint: '~/Library/LaunchAgents/com.tunlink.server.plist'
      },
      {
        id: 'rustdesk',
        name: 'RustDesk Remote 60fps',
        icon: '🦀',
        category: 'remote',
        essential: true,
        requiresAdmin: false,
        description: 'Điều khiển màn hình macOS mượt mà qua Homebrew Cask.',
        commandHint: 'brew install --cask rustdesk'
      },
      {
        id: 'crossdesk',
        name: 'CrossDesk Remote (.pkg)',
        icon: '💠',
        category: 'remote',
        essential: false,
        requiresAdmin: true,
        description: 'Điều khiển màn hình macOS siêu nhẹ (hỗ trợ Web Client & Direct IP).',
        commandHint: 'GitHub Releases kunkundi/crossdesk .pkg'
      },
      {
        id: 'glass',
        name: 'Glass Remote (60–120 FPS Web)',
        icon: '🪟',
        category: 'remote',
        essential: false,
        requiresAdmin: false,
        description: 'Remote Desktop Web 60–120 FPS tăng tốc VideoToolbox trên macOS (Ntarasiuk/glass).',
        commandHint: 'curl -fsSL glassdesk.dev | sh (VideoToolbox)'
      },
      {
        id: 'tailscale',
        name: 'Tailscale VPN Mesh',
        icon: '🛡️',
        category: 'network',
        essential: true,
        requiresAdmin: false,
        description: 'Mạng LAN ảo mã hóa kết nối mọi máy trong cụm.',
        commandHint: 'brew install --cask tailscale'
      },
      {
        id: 'git',
        name: 'Git',
        icon: '📦',
        category: 'system',
        essential: true,
        requiresAdmin: false,
        description: 'Hỗ trợ tự động cập nhật TunLink và AI Coding CLI.',
        commandHint: 'brew install git'
      },
      {
        id: 'cloudflared',
        name: 'Cloudflare Tunnel (cloudflared)',
        icon: '☁️',
        category: 'network',
        essential: false,
        requiresAdmin: false,
        description: 'Mở truy cập web từ xa an toàn qua Cloudflare.',
        commandHint: 'brew install cloudflared'
      },
      {
        id: 'ollama',
        name: 'Ollama Local AI',
        icon: '🦙',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Chạy mô hình AI cục bộ tối ưu Apple Silicon.',
        commandHint: 'brew install --cask ollama'
      },
      {
        id: 'strata',
        name: 'Strata AI (:11435)',
        icon: '⚡',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Chạy AI cục bộ tốc độ cao ở cổng 11435 (--access lan).',
        commandHint: 'bash scripts/setup-strata.sh'
      },
      {
        id: 'basalt',
        name: 'Basalt AI (:11436 • Blackwell)',
        icon: '🪨',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Chỉ hỗ trợ Linux/Windows có GPU NVIDIA Blackwell (trên macOS dùng Ollama).',
        commandHint: 'Cần GPU NVIDIA Blackwell (Linux/Windows)'
      },
      {
        id: 'magnitude',
        name: 'Magnitude AI (:10100 • GPU+RAM+SSD)',
        icon: '🧲',
        category: 'local-ai',
        essential: false,
        requiresAdmin: false,
        description: 'Engine Rust chạy model lớn chia tải GPU + RAM + SSD, tối ưu Apple Silicon & NVIDIA (:10100/inference/v1).',
        commandHint: 'curl -fsSL https://magnitude.dev/install.sh | sh'
      },
      {
        id: 'obsidian',
        name: 'Obsidian Knowledge Vault',
        icon: '🟣',
        category: 'productivity',
        essential: false,
        requiresAdmin: false,
        description: 'Kho tri thức & bộ nhớ Markdown/Wikilinks giúp TunLink AI liên kết ngữ cảnh giữa các dự án.',
        commandHint: 'brew install --cask obsidian'
      },
      ...aiCliItems
    ];
  }

  // Android catalog (opens official download / Play Store URLs on device)
  return [
    {
      id: 'android-tailscale',
      name: 'Tailscale VPN (Android)',
      icon: '🛡️',
      category: 'network',
      essential: true,
      requiresAdmin: false,
      description: 'Mở trang tải Tailscale VPN trên thiết bị Android.',
      commandHint: 'https://play.google.com/store/apps/details?id=com.tailscale.ipn'
    },
    {
      id: 'android-rustdesk',
      name: 'RustDesk Remote (Android)',
      icon: '🦀',
      category: 'remote',
      essential: true,
      requiresAdmin: false,
      description: 'Mở trang tải RustDesk APK chính thức trên thiết bị Android.',
      commandHint: 'https://github.com/rustdesk/rustdesk/releases/latest'
    },
    {
      id: 'android-crossdesk',
      name: 'CrossDesk Remote (Android)',
      icon: '💠',
      category: 'remote',
      essential: false,
      requiresAdmin: false,
      description: 'Mở trang tải CrossDesk APK chính thức (kunkundi/crossdesk) trên thiết bị Android.',
      commandHint: 'https://github.com/kunkundi/crossdesk/releases/latest'
    }
  ];
}

function probeTcpPort(port, host = '127.0.0.1', timeoutMs = 350) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const done = (ok) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

async function commandExists(bin, args = ['--version'], timeout = 3000) {
  try {
    const env = getEnhancedEnv();
    await execFileAsync(bin, args, { timeout, windowsHide: true, env });
    return true;
  } catch {
    return false;
  }
}

function isWindowsStorePythonStub(exePath) {
  return process.platform === 'win32' && /\\Microsoft\\WindowsApps\\python/i.test(String(exePath || ''));
}

function getWindowsPythonCandidates() {
  const candidates = [];
  const seen = new Set();
  const add = (bin, prefix = []) => {
    const clean = String(bin || '').trim();
    if (!clean || isWindowsStorePythonStub(clean)) return;
    const key = `${clean.toLowerCase()}|${prefix.join(' ')}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ bin: clean, prefix });
  };

  const scanPythonRoot = (root) => {
    if (!root || !fs.existsSync(root)) return;
    try {
      const dirs = fs.readdirSync(root)
        .filter((d) => /^Python3\d+$/i.test(d))
        .sort()
        .reverse();
      for (const d of dirs) {
        const exe = path.join(root, d, 'python.exe');
        if (fs.existsSync(exe)) add(exe, []);
      }
    } catch {}
  };

  scanPythonRoot(path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python'));
  scanPythonRoot(process.env.ProgramFiles || 'C:\\Program Files');
  scanPythonRoot(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)');
  scanPythonRoot('C:\\');

  const launcherLocal = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Launcher', 'py.exe');
  if (fs.existsSync(launcherLocal)) add(launcherLocal, ['-3']);
  const launcherWin = path.join(process.env.SystemRoot || 'C:\\Windows', 'py.exe');
  if (fs.existsSync(launcherWin)) add(launcherWin, ['-3']);

  add('python', []);
  add('py', ['-3']);
  return candidates;
}

async function findPythonWithPillow() {
  const env = getEnhancedEnv();
  const candidates = process.platform === 'win32'
    ? getWindowsPythonCandidates()
    : [{ bin: 'python3', prefix: [] }, { bin: 'python', prefix: [] }];

  let firstPython = null;
  for (const { bin, prefix } of candidates) {
    try {
      const { stdout } = await execFileAsync(
        bin,
        [...prefix, '-c', 'import sys, PIL.Image; print(sys.executable)'],
        { timeout: 5000, windowsHide: true, env }
      );
      const exePath = String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || bin;
      if (isWindowsStorePythonStub(exePath)) continue;
      return {
        installed: true,
        bin: [bin, ...prefix].join(' '),
        exePath,
        prefixArgs: prefix,
        hasPillow: true,
        hasPython: true
      };
    } catch {
      if (!firstPython) {
        try {
          const { stdout } = await execFileAsync(
            bin,
            [...prefix, '-c', 'import sys; print(sys.executable)'],
            { timeout: 4000, windowsHide: true, env }
          );
          const exePath = String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || '';
          if (exePath && !isWindowsStorePythonStub(exePath)) {
            firstPython = {
              installed: false,
              bin: [bin, ...prefix].join(' '),
              exePath,
              prefixArgs: prefix,
              hasPillow: false,
              hasPython: true
            };
          }
        } catch {}
      }
    }
  }
  return firstPython || { installed: false, bin: '', exePath: '', prefixArgs: [], hasPillow: false, hasPython: false };
}

async function detectCloudflared() {
  const localCandidates = [
    path.join(ROOT_DIR, 'data', 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'),
    path.join(ROOT_DIR, '.cloudflared', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
  ];
  if (process.platform === 'win32') {
    localCandidates.push(
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe'
    );
  }
  for (const p of localCandidates) {
    if (fs.existsSync(p)) return { installed: true, detail: p };
  }
  if (await commandExists('cloudflared', ['--version'])) {
    return { installed: true, detail: 'cloudflared' };
  }
  return { installed: false, detail: '' };
}

async function detectTunLinkAutoStart() {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', "$t = Get-ScheduledTask -TaskName 'TunLink' -ErrorAction SilentlyContinue; if ($t) { 'TASK' }"],
        { timeout: 4000, windowsHide: true }
      );
      if (String(stdout || '').includes('TASK')) {
        return { installed: true, detail: 'Scheduled Task (TunLink)' };
      }
    } catch {}
    try {
      const { stdout } = await execFileAsync(
        'reg.exe',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'TunLink'],
        { timeout: 3000, windowsHide: true }
      );
      if (String(stdout || '').includes('TunLink')) {
        return { installed: true, detail: 'Startup Registry' };
      }
    } catch {}
    return { installed: false, detail: '' };
  }

  if (process.platform === 'darwin') {
    const serverPlist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.tunlink.server.plist');
    const legacyPlist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.tunlink.agent.plist');
    if (fs.existsSync(serverPlist)) return { installed: true, detail: serverPlist };
    if (fs.existsSync(legacyPlist)) return { installed: true, detail: legacyPlist };
    return { installed: false, detail: '' };
  }

  const desktopFile = path.join(os.homedir(), '.config', 'autostart', 'tunlink.desktop');
  const serviceFile = path.join(os.homedir(), '.config', 'systemd', 'user', 'tunlink.service');
  const hasDesktop = fs.existsSync(desktopFile);
  const hasService = fs.existsSync(serviceFile);
  return {
    installed: hasDesktop || hasService,
    detail: [hasService ? 'systemd --user' : '', hasDesktop ? 'desktop autostart' : ''].filter(Boolean).join(' + ')
  };
}

async function detectLinuxRemoteTools() {
  const bins = ['scrot', 'xdotool', 'xclip', 'grdctl'];
  const missing = [];
  for (const b of bins) {
    const ok = await commandExists('which', [b], 2000);
    if (!ok) missing.push(b === 'grdctl' ? 'gnome-remote-desktop' : b);
  }
  const hasFreeRdp = (await commandExists('which', ['xfreerdp3'], 2000)) || (await commandExists('which', ['xfreerdp'], 2000));
  if (!hasFreeRdp) missing.push('freerdp3-x11');
  const hasXvfb = await commandExists('which', ['Xvfb'], 2000);
  if (!hasXvfb) missing.push('xvfb');
  const hasWinpr = (await commandExists('which', ['winpr-makecert'], 2000)) || (await commandExists('which', ['winpr-makecert3'], 2000));
  if (!hasWinpr) missing.push('winpr-utils');
  return {
    installed: missing.length === 0,
    missing,
    detail: missing.length === 0 ? 'scrot, xdotool, xclip, FreeRDP, Xvfb, GRD, WinPR' : `Thiếu: ${missing.join(', ')}`
  };
}

let ubuntuRemoteHealInFlight = null;

export async function ensureUbuntuRemotePrerequisites({
  onlyFreeRdp = false,
  reason = 'startup',
  platform = process.platform,
  detectAdminFn = detectAdminPrivileged,
  commandExistsFn = commandExists,
  runAdminFn = runLinuxAdminShell,
  auditFn = appendAdminAuditLog
} = {}) {
  if (platform !== 'linux') {
    return { ok: true, skipped: true, reason: 'non-linux', missing: [], installedNow: [] };
  }
  const runOnce = async () => {
    const hasFreeRdp = (await commandExistsFn('which', ['xfreerdp3'], 2000)) || (await commandExistsFn('which', ['xfreerdp'], 2000));
    const missing = [];
    if (!hasFreeRdp) missing.push('freerdp3-x11');
    if (!onlyFreeRdp) {
      if (!(await commandExistsFn('which', ['Xvfb'], 2000))) missing.push('xvfb');
      if (!(await commandExistsFn('which', ['grdctl'], 2000))) missing.push('gnome-remote-desktop');
      const hasWinpr = (await commandExistsFn('which', ['winpr-makecert'], 2000)) || (await commandExistsFn('which', ['winpr-makecert3'], 2000));
      if (!hasWinpr) missing.push('winpr-utils');
      if (!(await commandExistsFn('which', ['scrot'], 2000))) missing.push('scrot');
      if (!(await commandExistsFn('which', ['xdotool'], 2000))) missing.push('xdotool');
    }
    if (missing.length === 0) {
      return { ok: true, alreadyReady: true, missing: [], installedNow: [] };
    }

    const installCmdParts = [];
    const directPkgs = missing.filter((p) => !['freerdp3-x11', 'winpr-utils'].includes(p));
    if (directPkgs.length > 0) {
      installCmdParts.push(`DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 ${directPkgs.join(' ')}`);
    }
    if (missing.includes('freerdp3-x11')) {
      installCmdParts.push('(DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 freerdp3-x11 || DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 freerdp2-x11)');
    }
    if (missing.includes('winpr-utils')) {
      installCmdParts.push('(DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 winpr3-utils || DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 libwinpr3-tools || DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 winpr-utils)');
    }
    const installCommand = `sudo apt-get update && ${installCmdParts.join(' && ')}`;

    const adm = await detectAdminFn().catch(() => ({ admin_privileged: false }));
    if (!adm?.admin_privileged) {
      return {
        ok: false,
        admin_privileged: false,
        needsAdminBootstrap: true,
        missing,
        installedNow: [],
        installCommand
      };
    }

    const shellCmd = `DEBIAN_FRONTEND=noninteractive apt-get update -qq && ${installCmdParts.join(' && ')}`;
    const r = await runAdminFn(shellCmd, '', 180000);
    auditFn({
      action: 'self-heal-remote-deps',
      detail: `reason=${reason} missing=${missing.join(',')} ok=${Boolean(r?.ok)}`,
      exitCode: r?.ok ? 0 : 1,
      ok: Boolean(r?.ok)
    });
    if (!r?.ok) {
      return {
        ok: false,
        admin_privileged: true,
        missing,
        installedNow: [],
        installCommand,
        error: r?.error || 'Không thể tự cài các gói remote trên Ubuntu.'
      };
    }
    return { ok: true, autoInstalled: true, admin_privileged: true, missing, installedNow: missing };
  };

  if (ubuntuRemoteHealInFlight) {
    return ubuntuRemoteHealInFlight;
  }
  ubuntuRemoteHealInFlight = runOnce().finally(() => {
    ubuntuRemoteHealInFlight = null;
  });
  return ubuntuRemoteHealInFlight;
}

function detectNodInstallation() {
  const localApp = process.env.LOCALAPPDATA || '';
  const parentWorkspace = path.resolve(ROOT_DIR, '..');
  const candidates = process.platform === 'win32'
    ? [
        path.join(localApp, 'Programs', 'nod', 'nod.exe'),
        path.join(localApp, 'nod', 'nod.exe'),
        'C:\\Program Files\\nod\\nod.exe',
        path.join(parentWorkspace, 'Start-NOD-AI.ps1')
      ]
    : process.platform === 'darwin'
    ? ['/Applications/NOD.app/Contents/MacOS/NOD', '/Applications/nod.app/Contents/MacOS/nod', '/usr/local/bin/nod']
    : ['/usr/bin/nod', '/usr/local/bin/nod', path.join(os.homedir(), '.local', 'bin', 'nod')];

  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return { installed: true, detail: p };
    } catch {}
  }
  const env = getEnhancedEnv();
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of String(env.PATH || '').split(sep).filter(Boolean)) {
    for (const ext of process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']) {
      const fp = path.join(dir, `nod${ext}`);
      try {
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) return { installed: true, detail: fp };
      } catch {}
    }
  }
  return { installed: false, detail: '' };
}

export function extractVersionString(raw = '') {
  const s = String(raw || '').trim();
  if (!s || /^(installed|unknown|n\/a|none)$/i.test(s)) return '';
  const m3 = s.match(/v?(\d{1,4}\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/);
  if (m3) return m3[1];
  const m2 = s.match(/v?(\d{1,4}\.\d+(?:-[A-Za-z0-9.]+)?)/);
  if (m2) return m2[1];
  return '';
}

function parseVersionTuple(raw = '') {
  const clean = extractVersionString(raw);
  if (!clean) return null;
  const dashIdx = clean.indexOf('-');
  const core = dashIdx >= 0 ? clean.slice(0, dashIdx) : clean;
  const pre = dashIdx >= 0 ? clean.slice(dashIdx + 1).toLowerCase() : '';
  const nums = core.split('.').map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return { nums, pre, clean };
}

export function compareSoftwareVersions(currentVer = '', latestVer = '') {
  const a = parseVersionTuple(currentVer);
  const b = parseVersionTuple(latestVer);
  if (!a || !b) return null;
  const maxLen = Math.max(a.nums.length, b.nums.length);
  for (let i = 0; i < maxLen; i++) {
    const av = a.nums[i] ?? 0;
    const bv = b.nums[i] ?? 0;
    if (av < bv) return -1;
    if (av > bv) return 1;
  }
  if (a.pre === b.pre) return 0;
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  return a.pre.localeCompare(b.pre) < 0 ? -1 : 1;
}

async function execVersionCmd(bin, args = ['--version'], timeout = 2500) {
  if (!bin) return '';
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout,
      windowsHide: true,
      env: getEnhancedEnv()
    });
    return extractVersionString(`${stdout || ''}\n${stderr || ''}`);
  } catch {
    return '';
  }
}

async function getDpkgOrWindowsFileVersion(pkgName, exePath = '') {
  if (process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('dpkg-query', ['-W', '-f=${Version}', pkgName], { timeout: 2000 });
      const v = extractVersionString(stdout);
      if (v) return v;
    } catch {}
  } else if (process.platform === 'win32' && exePath && fs.existsSync(exePath)) {
    try {
      const esc = exePath.replace(/'/g, "''");
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', `$vi = (Get-Item -LiteralPath '${esc}').VersionInfo; if ($vi.ProductVersion) { $vi.ProductVersion } else { $vi.FileVersion }`],
        { timeout: 2500, windowsHide: true }
      );
      const v = extractVersionString(stdout);
      if (v) return v;
    } catch {}
  } else if (process.platform === 'darwin' && exePath) {
    const m = String(exePath).match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/i);
    if (m) {
      const plistPath = path.join(m[1], 'Contents', 'Info.plist');
      if (fs.existsSync(plistPath)) {
        try {
          const { stdout } = await execFileAsync('defaults', ['read', plistPath, 'CFBundleShortVersionString'], { timeout: 2000 });
          const v = extractVersionString(stdout);
          if (v) return v;
        } catch {}
      }
    }
  }
  return '';
}

async function detectOllamaVersion() {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/version', { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const v = extractVersionString(data?.version || '');
      if (v) return v;
    }
  } catch {}
  return execVersionCmd('ollama', ['--version'], 2200);
}

async function detectStrataVersion() {
  const fromCli = await execVersionCmd('strata', ['--version'], 2200);
  if (fromCli) return fromCli;
  const candidates = [
    path.join(os.homedir(), '.strata', '.strata-version'),
    path.join(os.homedir(), '.local', 'share', 'tunlink-strata', '.strata-version')
  ];
  for (const vf of candidates) {
    try {
      if (fs.existsSync(vf)) {
        const v = extractVersionString(fs.readFileSync(vf, 'utf8'));
        if (v) return v;
      }
    } catch {}
  }
  return '';
}

async function detectPythonPillowVersion(pyExe = '') {
  const bins = pyExe ? [pyExe] : (process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']);
  for (const bin of bins) {
    try {
      const args = bin === 'py' ? ['-3', '-c', 'import PIL; print(PIL.__version__)'] : ['-c', 'import PIL; print(PIL.__version__)'];
      const { stdout } = await execFileAsync(bin, args, { timeout: 2500, windowsHide: true, env: getEnhancedEnv() });
      const v = extractVersionString(stdout);
      if (v) return v;
    } catch {}
  }
  return '';
}

async function detectObsidianInstallation() {
  const plat = normalizePlatform(process.platform);
  if (plat === 'win32') {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'obsidian', 'Obsidian.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Obsidian', 'Obsidian.exe'),
      'C:\\Program Files\\Obsidian\\Obsidian.exe'
    ].filter(Boolean);
    const exe = candidates.find((p) => fs.existsSync(p));
    if (!exe) return { installed: false, version: '', detail: '' };
    const ver = await getDpkgOrWindowsFileVersion('obsidian', exe).catch(() => '');
    return { installed: true, version: ver, detail: exe };
  }
  if (plat === 'darwin') {
    const appPath = '/Applications/Obsidian.app';
    if (!fs.existsSync(appPath)) return { installed: false, version: '', detail: '' };
    const ver = await getDpkgOrWindowsFileVersion('obsidian', `${appPath}/Contents/MacOS/Obsidian`).catch(() => '');
    return { installed: true, version: ver, detail: appPath };
  }
  if (plat === 'linux') {
    try {
      const { stdout } = await execFileAsync('which', ['obsidian'], { timeout: 2000, env: getEnhancedEnv() });
      const bin = String(stdout || '').trim();
      if (bin) {
        const ver = await getDpkgOrWindowsFileVersion('obsidian', bin).catch(() => '');
        return { installed: true, version: ver, detail: bin };
      }
    } catch {}
    try {
      const { stdout } = await execFileAsync('flatpak', ['info', 'md.obsidian.Obsidian'], { timeout: 2500, env: getEnhancedEnv() });
      const m = String(stdout || '').match(/Version:\s*([^\s]+)/i);
      return { installed: true, version: extractVersionString(m?.[1] || ''), detail: 'Flatpak (md.obsidian.Obsidian)' };
    } catch {}
    if (fs.existsSync('/snap/bin/obsidian')) return { installed: true, version: '', detail: '/snap/bin/obsidian' };
    if (fs.existsSync('/opt/Obsidian/obsidian')) return { installed: true, version: '', detail: '/opt/Obsidian/obsidian' };
  }
  return { installed: false, version: '', detail: '' };
}

export async function detectMachineSoftwareStatus() {
  const platform = normalizePlatform(process.platform);
  const catalog = getEssentialSoftwareCatalog(platform);

  const [rustdeskBin, crossdeskBin, glassInfo, tailscaleBin, gitBin, ollamaPort, ollamaCmd, strataInfo, basaltInfo, magnitudeInfo, cf, autoStart, pyInfo, linuxTools, aiClis, obsidianInfo] = await Promise.all([
    findRustDeskBinary(true).catch(() => null),
    findCrossDeskBinary(true).catch(() => null),
    detectGlass({ force: false }).catch(() => ({ installed: false, online: false, binPath: '', port: 8080, url: '', encoder: '' })),
    findTailscaleBinary(true).catch(() => null),
    findGitBinary().catch(() => null),
    probeTcpPort(11434),
    commandExists('ollama', ['--version']),
    getStrataDetails().catch(() => ({ available: false, installed: false, models: [] })),
    getBasaltDetails().catch(() => ({ available: false, installed: false, models: [] })),
    getMagnitudeDetails().catch(() => ({ available: false, installed: false, models: [] })),
    detectCloudflared(),
    detectTunLinkAutoStart(),
    platform === 'win32' ? findPythonWithPillow() : Promise.resolve(null),
    platform === 'linux' ? detectLinuxRemoteTools() : Promise.resolve(null),
    detectAllAiClis(true).catch(() => ({})),
    detectObsidianInstallation().catch(() => ({ installed: false, version: '', detail: '' }))
  ]);

  const nodInfo = detectNodInstallation();
  const [
    rustdeskVer,
    crossdeskVer,
    tailscaleVer,
    gitVer,
    ollamaVer,
    strataVer,
    cfVer,
    pillowVer,
    nodVer
  ] = await Promise.all([
    rustdeskBin ? getDpkgOrWindowsFileVersion('rustdesk', rustdeskBin).then((v) => v || execVersionCmd(rustdeskBin, ['--version'])) : Promise.resolve(''),
    crossdeskBin ? getDpkgOrWindowsFileVersion('crossdesk', crossdeskBin) : Promise.resolve(''),
    tailscaleBin ? execVersionCmd(tailscaleBin, ['version']).then((v) => v || getDpkgOrWindowsFileVersion('tailscale', tailscaleBin)) : Promise.resolve(''),
    gitBin ? execVersionCmd(gitBin, ['--version']) : Promise.resolve(''),
    (ollamaPort || ollamaCmd) ? detectOllamaVersion() : Promise.resolve(''),
    (strataInfo?.installed || strataInfo?.available) ? detectStrataVersion() : Promise.resolve(''),
    cf?.installed ? execVersionCmd(cf.detail || 'cloudflared', ['--version']) : Promise.resolve(''),
    (platform === 'win32' && pyInfo?.installed) ? detectPythonPillowVersion(pyInfo.exePath) : Promise.resolve(''),
    (nodInfo?.installed && nodInfo.detail) ? getDpkgOrWindowsFileVersion('nod', nodInfo.detail) : Promise.resolve('')
  ]);

  const cliStatus = (id) => {
    const info = aiClis?.[id];
    if (!info?.available) return { installed: false, version: '', detail: '' };
    const ver = extractVersionString(info.version || '');
    const parts = [ver ? `v${ver}` : '', info.path || ''].filter(Boolean);
    return { installed: true, version: ver, detail: parts.join(' • ') || 'Đã cài' };
  };

  const statusMap = {
    rustdesk: { installed: Boolean(rustdeskBin), version: rustdeskVer, detail: rustdeskBin || '' },
    crossdesk: { installed: Boolean(crossdeskBin), version: crossdeskVer, detail: crossdeskBin || '' },
    glass: {
      installed: Boolean(glassInfo?.installed),
      version: glassInfo?.online ? 'running' : '',
      detail: glassInfo?.online
        ? `Đang chạy (:${glassInfo.port || 8080} • ${glassInfo.encoder || 'auto'})`
        : (glassInfo?.binPath || '')
    },
    tailscale: { installed: Boolean(tailscaleBin), version: tailscaleVer, detail: tailscaleBin || '' },
    git: { installed: Boolean(gitBin), version: gitVer, detail: gitBin || '' },
    ollama: {
      installed: Boolean(ollamaPort || ollamaCmd),
      version: ollamaVer,
      detail: ollamaPort ? 'Đang chạy (:11434)' : ollamaCmd ? 'Đã cài' : ''
    },
    strata: {
      installed: Boolean(strataInfo?.installed || strataInfo?.available),
      version: strataVer,
      detail: strataInfo?.available
        ? `Đang chạy tại ${strataInfo.baseUrl} (${(strataInfo.models || []).length} model)`
        : (strataInfo?.installed ? 'Đã cài (chưa chạy ở :11435)' : '')
    },
    basalt: {
      installed: Boolean(basaltInfo?.installed || basaltInfo?.available),
      version: extractVersionString(basaltInfo?.version || ''),
      detail: basaltInfo?.available
        ? `Đang chạy tại ${basaltInfo.baseUrl} (${(basaltInfo.models || []).length} model)`
        : (basaltInfo?.installed ? `Đã cài (${basaltInfo.binPath || ':11436'})` : '')
    },
    magnitude: {
      installed: Boolean(magnitudeInfo?.installed || magnitudeInfo?.available),
      version: extractVersionString(magnitudeInfo?.version || ''),
      detail: magnitudeInfo?.available
        ? `Đang chạy tại ${magnitudeInfo.baseUrl} (${(magnitudeInfo.models || []).length} model)`
        : (magnitudeInfo?.installed ? `Đã cài (${magnitudeInfo.binPath || ':10100'})` : '')
    },
    cloudflared: { ...cf, version: cfVer },
    'tunlink-autostart': { ...autoStart, version: '' },
    'python-pillow': pyInfo
      ? {
          installed: pyInfo.installed,
          version: pillowVer,
          detail: pyInfo.installed ? `${pyInfo.bin} + Pillow` : pyInfo.hasPython ? 'Có Python, thiếu Pillow' : ''
        }
      : { installed: false, version: '', detail: '' },
    'remote-tools': { ...(linuxTools || { installed: false, detail: '' }), version: '' },
    'cli-agy': cliStatus('agy'),
    'cli-opencode': cliStatus('opencode'),
    'cli-claude': cliStatus('claude'),
    'cli-codex': cliStatus('codex'),
    'cli-gemini': cliStatus('gemini'),
    'cli-openclaw': cliStatus('openclaw'),
    'cli-hermes': cliStatus('hermes'),
    'app-nod': { ...nodInfo, version: nodVer },
    obsidian: {
      installed: Boolean(obsidianInfo?.installed),
      version: obsidianInfo?.version || '',
      detail: obsidianInfo?.detail || ''
    }
  };

  const items = catalog.map((item) => {
    const st = statusMap[item.id] || { installed: false, version: '', detail: '' };
    return {
      ...item,
      installed: Boolean(st.installed),
      version: st.version || '',
      detail: st.detail || ''
    };
  });

  return {
    ok: true,
    platform,
    osLabel: getPlatformDisplayLabel(platform),
    arch: os.arch(),
    hostname: os.hostname(),
    osUser: getOsUsername() || '',
    isAdmin: await checkIsElevated(),
    items
  };
}

async function checkIsElevated() {
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-Command', '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'],
        { timeout: 3000, windowsHide: true }
      );
      return String(stdout || '').trim().toLowerCase() === 'true';
    } catch {
      return false;
    }
  }
  return typeof process.getuid === 'function' ? process.getuid() === 0 : false;
}

// __APT_DPKG_LOCK_HELPERS_START__
// unattended-upgrade / snapd / một lệnh apt-get khác có thể giữ /var/lib/apt/lists/lock và
// /var/lib/dpkg/lock-frontend. Mọi lệnh apt-get của TunLink phải đi qua helper chung này:
//   1) chờ lock nhả (probe bằng flock/fuser) trước khi chạy apt
//   2) thêm -o DPkg::Lock::Timeout=60 để apt/dpkg tự chờ thay vì fail ngay
//   3) nếu vẫn bận -> ném lỗi thân thiện (code APT_LOCK_BUSY, HTTP 409) thay vì lỗi thô.
export const APT_LOCK_TIMEOUT_SECONDS = 60;
export const APT_LOCK_WAIT_TIMEOUT_MS = 90000;
const APT_LOCK_PROBE_TIMEOUT_MS = 2500;
const APT_LOCK_POLL_INTERVAL_MS = 1500;
export const APT_LOCK_FILES = [
  '/var/lib/apt/lists/lock',
  '/var/lib/dpkg/lock-frontend',
  '/var/lib/dpkg/lock'
];
const APT_LOCK_BUSY_PATTERNS = [
  /Could not get lock/i,
  /Could not open lock file/i,
  /Unable to lock directory/i,
  /Unable to acquire the dpkg frontend lock/i,
  /frontend is locked/i,
  /is held by process/i,
  /dpkg frontends? running/i,
  /another install process/i,
  /Waiting for cache lock/i,
  /\/var\/lib\/(?:apt|dpkg)\/[^\s]*lock/i
];

export function isAptLockBusyText(text) {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  return APT_LOCK_BUSY_PATTERNS.some((re) => re.test(raw));
}

export function isAptLockBusyError(err) {
  if (!err) return false;
  if (err.code === 'APT_LOCK_BUSY' || err.aptLockBusy === true) return true;
  return isAptLockBusyText(`${err.message || ''} ${err.stderr || ''} ${err.stdout || ''}`);
}

export function friendlyAptLockMessage(detail = '') {
  const base = 'Máy đang có tiến trình apt/dpkg khác chạy (thường là unattended-upgrade hoặc một lệnh apt-get khác) nên chưa cài được phần mềm ngay lúc này.';
  const hint = `TunLink đã tự chờ lock nhả tối đa ${Math.round(APT_LOCK_WAIT_TIMEOUT_MS / 1000)}s và thêm -o DPkg::Lock::Timeout=${APT_LOCK_TIMEOUT_SECONDS} cho apt-get. Nếu vẫn báo lỗi, hãy đợi cập nhật nền hoàn tất rồi bấm "Cài đặt" lại.`;
  const extra = String(detail || '').trim().replace(/\s+/g, ' ');
  return extra ? `${base} ${hint} Chi tiết: ${extra.slice(0, 200)}` : `${base} ${hint}`;
}

export function createAptLockBusyError(detail = '') {
  const err = new Error(friendlyAptLockMessage(detail));
  err.code = 'APT_LOCK_BUSY';
  err.status = 409;
  err.retryable = true;
  err.aptLockBusy = true;
  err.detail = String(detail || '').slice(0, 500);
  return err;
}

export function isAptPackageCommand(command) {
  return /(?:^|[\s;&|(])(?:sudo\s+(?:-S\s+)?|pkexec\s+|doas\s+)?(?:apt-get|apt|aptitude|dpkg)(?:\s|$)/.test(String(command || ''));
}

export function withAptLockTimeoutOptions(command) {
  const raw = String(command || '');
  if (!raw || raw.includes('DPkg::Lock::Timeout')) return raw;
  const opt = `-o DPkg::Lock::Timeout=${APT_LOCK_TIMEOUT_SECONDS}`;
  return raw.replace(
    /\b(apt-get|apt)(\s+(?:-y\b|-[A-Za-z]|install|update|upgrade|full-upgrade|dist-upgrade|remove|purge|autoremove|clean))/g,
    (_m, bin, rest) => `${bin} ${opt}${rest}`
  );
}

export function buildAptLockProbeCommand(lockFile) {
  const safe = String(lockFile);
  return [
    'if command -v flock >/dev/null 2>&1; then',
    `if flock -n "${safe}" -c true >/dev/null 2>&1; then echo ""; else echo "held"; fi;`,
    'elif command -v fuser >/dev/null 2>&1; then',
    `fuser "${safe}" 2>/dev/null || true;`,
    'else echo ""; fi'
  ].join(' ');
}

export async function waitForAptLocks({
  timeoutMs = APT_LOCK_WAIT_TIMEOUT_MS,
  lockFiles = APT_LOCK_FILES,
  execImpl = execFileAsync,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  platform = process.platform
} = {}) {
  const info = { waited: false, waitedMs: 0, heldBy: '', locked: false, probes: 0 };
  if (normalizePlatform(platform) !== 'linux') return info;
  const files = Array.isArray(lockFiles) && lockFiles.length ? lockFiles : APT_LOCK_FILES;
  const budget = Math.max(0, Number(timeoutMs) || 0);
  const started = Date.now();
  for (;;) {
    let heldBy = '';
    for (const lockFile of files) {
      info.probes += 1;
      let stdout = '';
      try {
        const res = await execImpl('/bin/sh', ['-c', buildAptLockProbeCommand(lockFile)], { timeout: APT_LOCK_PROBE_TIMEOUT_MS });
        stdout = res?.stdout ?? '';
      } catch {
        // Không probe được (thiếu flock/fuser, sandbox...) -> để apt tự xử lý lock.
        break;
      }
      const holder = String(stdout || '').trim().replace(/\s+/g, ' ');
      if (holder) {
        heldBy = `${lockFile} ${holder}`.trim();
        break;
      }
    }
    if (!heldBy) {
      info.locked = false;
      info.waitedMs = Date.now() - started;
      return info;
    }
    info.waited = true;
    info.heldBy = heldBy;
    const remain = started + budget - Date.now();
    if (remain <= 0) return info;
    await sleepImpl(Math.min(APT_LOCK_POLL_INTERVAL_MS, remain));
  }
}

export function toSoftwareInstallHttpResponse(result = {}) {
  const res = result && typeof result === 'object' ? result : {};
  if (res.aptLockBusy === true || res.code === 'APT_LOCK_BUSY') {
    const message = String(res.message || res.error || friendlyAptLockMessage(res.detail));
    return { status: 409, body: { ...res, ok: false, aptLockBusy: true, retryable: true, error: message, message } };
  }
  if (res.needsSudoPassword || res.ok === false) {
    const message = String(res.error || res.message || 'Cài đặt phần mềm thất bại trên máy đích.');
    return { status: 400, body: { ...res, ok: false, error: message, message } };
  }
  return { status: 200, body: res };
}
// __APT_DPKG_LOCK_HELPERS_END__

async function runLinuxAdminShell(command, sudoPassword = '', timeoutMs = 180000, options = {}) {
  const raw = String(command || '');
  const opts = options && typeof options === 'object' ? options : {};
  const isApt = isAptPackageCommand(raw);
  if (isApt) {
    try {
      const lockInfo = await waitForAptLocks({
        timeoutMs: opts.lockWaitMs ?? APT_LOCK_WAIT_TIMEOUT_MS,
        lockFiles: opts.lockFiles,
        execImpl: opts.execImpl,
        sleepImpl: opts.sleepImpl
      });
      if (lockInfo?.waited) {
        console.log(`[machine-setup] apt/dpkg lock đang bị giữ (${lockInfo.heldBy}) — đã chờ ${lockInfo.waitedMs}ms trước khi chạy lệnh apt.`);
      }
    } catch {}
  }
  const finalCommand = isApt ? withAptLockTimeoutOptions(raw) : raw;
  let result;
  try {
    result = await runLinuxAdminCommand(finalCommand, sudoPassword, timeoutMs);
  } catch (err) {
    if (isAptLockBusyError(err)) throw createAptLockBusyError(err?.stderr || err?.message || err);
    throw err;
  }
  if (isApt && result && typeof result === 'object' && result.ok === false && isAptLockBusyText(`${result.stderr || ''} ${result.stdout || ''}`)) {
    throw createAptLockBusyError(result.stderr || result.stdout || result.error || '');
  }
  return result;
}

function getLinuxGuiSessionEnv() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  return {
    ...process.env,
    DISPLAY: process.env.DISPLAY || ':0',
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=/run/user/${uid}/bus`
  };
}

async function disableLinuxScreenAutoLock() {
  if (normalizePlatform(process.platform) !== 'linux') return false;
  const env = getLinuxGuiSessionEnv();
  const cmd = [
    'gsettings set org.gnome.desktop.screensaver lock-enabled false 2>/dev/null || true',
    'gsettings set org.gnome.desktop.screensaver ubuntu-lock-on-suspend false 2>/dev/null || true',
    'gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null || true'
  ].join('; ');
  try {
    await execFileAsync('/bin/bash', ['-c', cmd], { env, timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function detectLinuxAutoLoginExtras(username = '') {
  const user = String(username || getOsUsername() || '').trim();
  let lingerEnabled = false;
  let screenLockDisabled = false;
  if (user) {
    try {
      const { stdout } = await execFileAsync('loginctl', ['show-user', user, '-p', 'Linger'], { timeout: 3000 });
      lingerEnabled = /Linger=yes/i.test(String(stdout || ''));
    } catch {}
  }
  try {
    const env = getLinuxGuiSessionEnv();
    const { stdout } = await execFileAsync('gsettings', ['get', 'org.gnome.desktop.screensaver', 'lock-enabled'], { env, timeout: 3000 });
    screenLockDisabled = String(stdout || '').trim() === 'false';
  } catch {}
  return { lingerEnabled, screenLockDisabled };
}

async function runWindowsPowerShell(scriptContent, { requireAdmin = false, timeoutMs = 180000, secretPayload = null } = {}) {
  const token = crypto.randomBytes(6).toString('hex');
  const scriptPath = path.join(os.tmpdir(), `tunlink-setup-${token}.ps1`);
  const resultPath = path.join(os.tmpdir(), `tunlink-res-${token}.txt`);
  const secretPath = secretPayload ? path.join(os.tmpdir(), `tunlink-sec-${token}.json`) : '';

  const wrapped = [
    '$ErrorActionPreference = "Stop"',
    `$__ResFile = '${resultPath.replace(/'/g, "''")}'`,
    secretPath ? `$__SecFile = '${secretPath.replace(/'/g, "''")}'` : '',
    'try {',
    scriptContent,
    '  Set-Content -Path $__ResFile -Value "OK" -Encoding UTF8',
    '} catch {',
    '  Set-Content -Path $__ResFile -Value ("ERR:" + $_.Exception.Message) -Encoding UTF8',
    '  exit 1',
    '} finally {',
    secretPath ? '  if (Test-Path $__SecFile) { Remove-Item -Path $__SecFile -Force -ErrorAction SilentlyContinue }' : '',
    '}'
  ].filter(Boolean).join('\r\n');

  fs.writeFileSync(scriptPath, wrapped, 'utf8');
  if (secretPayload && secretPath) {
    fs.writeFileSync(secretPath, JSON.stringify(secretPayload), { encoding: 'utf8', mode: 0o600 });
  }

  try {
    const elevated = await checkIsElevated();
    if (requireAdmin && !elevated) {
      const escapedScript = scriptPath.replace(/'/g, "''");
      const launchCmd = `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File','${escapedScript}') -Verb RunAs -PassThru -Wait; exit $p.ExitCode`;
      await execFileAsync('powershell.exe', ['-NoProfile', '-Command', launchCmd], {
        timeout: timeoutMs,
        windowsHide: true
      });
    } else {
      await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
        timeout: timeoutMs,
        windowsHide: true
      });
    }

    const resText = fs.existsSync(resultPath) ? fs.readFileSync(resultPath, 'utf8').trim() : 'OK';
    if (resText.startsWith('ERR:')) {
      throw new Error(resText.slice(4).trim());
    }
    return { ok: true, elevated: requireAdmin || elevated };
  } catch (err) {
    const msg = String(err.stderr || err.message || '');
    if (/canceled by the user|The operation was canceled/i.test(msg)) {
      throw new Error('Người dùng đã hủy hộp thoại cấp quyền Administrator (UAC) trên máy đích.');
    }
    throw new Error(msg.trim().slice(0, 400) || 'Thực thi PowerShell thất bại.');
  } finally {
    try { if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath); } catch {}
    try { if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath); } catch {}
    try { if (secretPath && fs.existsSync(secretPath)) fs.unlinkSync(secretPath); } catch {}
  }
}

async function setupTunLinkAutoStartLocally({ sudoPassword = '' } = {}) {
  if (process.platform === 'win32') {
    const vbsPath = path.join(ROOT_DIR, 'Start-TunLink-Silent.vbs').replace(/'/g, "''");
    const rootEsc = ROOT_DIR.replace(/'/g, "''");
    const ps = `
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '"${vbsPath}"' -WorkingDirectory '${rootEsc}'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName 'TunLink' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
New-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'TunLink' -Value ('wscript.exe "${vbsPath}"') -PropertyType String -Force | Out-Null
netsh advfirewall firewall delete rule name="TunLink HTTP (LAN)" 2>$null | Out-Null
netsh advfirewall firewall delete rule name="TunLink Discovery (LAN)" 2>$null | Out-Null
netsh advfirewall firewall add rule name="TunLink HTTP (LAN)" dir=in action=allow protocol=TCP localport=48788 profile=private,public | Out-Null
netsh advfirewall firewall add rule name="TunLink Discovery (LAN)" dir=in action=allow protocol=UDP localport=48787 profile=private,public | Out-Null
`;
    await runWindowsPowerShell(ps, { requireAdmin: true, timeoutMs: 45000 });
    return {
      ok: true,
      message: 'Đã bật Tự khởi chạy TunLink (Scheduled Task quyền Admin) và mở Firewall cổng 48788/48787!'
    };
  }

  if (process.platform === 'darwin') {
    const nodeBin = process.execPath;
    const nodeDir = path.dirname(nodeBin);
    const homeDir = os.homedir();
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const agentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
    const logsDir = path.join(homeDir, 'Library', 'Logs', 'TunLink');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });

    const legacyPlistPath = path.join(agentsDir, 'com.tunlink.agent.plist');
    if (fs.existsSync(legacyPlistPath)) {
      if (uid !== '') {
        await execFileAsync('launchctl', ['bootout', `gui/${uid}/com.tunlink.agent`], { timeout: 5000 }).catch(() => {});
      }
      await execFileAsync('launchctl', ['unload', legacyPlistPath], { timeout: 5000 }).catch(() => {});
      try { fs.unlinkSync(legacyPlistPath); } catch {}
    }

    const launchPath = [
      nodeDir,
      '/opt/homebrew/bin',
      '/opt/homebrew/opt/node@20/bin',
      '/usr/local/bin',
      '/usr/local/opt/node@20/bin',
      path.join(homeDir, '.tunlink', 'node', 'bin'),
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin'
    ].filter((v, i, arr) => v && arr.indexOf(v) === i).join(':');

    const plistPath = path.join(agentsDir, 'com.tunlink.server.plist');
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.tunlink.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${path.join(ROOT_DIR, 'src', 'launcher.mjs')}</string>
  </array>
  <key>WorkingDirectory</key><string>${ROOT_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${launchPath}</string>
    <key>HOME</key><string>${homeDir}</string>
    <key>TUNLINK_NODE_BIN</key><string>${nodeBin}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>3</integer>
  <key>StandardOutPath</key><string>${path.join(logsDir, 'server.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(logsDir, 'server.err.log')}</string>
</dict>
</plist>
`;
    fs.writeFileSync(plistPath, plist, 'utf8');
    if (uid !== '') {
      await execFileAsync('launchctl', ['bootout', `gui/${uid}/com.tunlink.server`], { timeout: 5000 }).catch(() => {});
      const booted = await execFileAsync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      if (!booted) {
        await execFileAsync('launchctl', ['load', '-w', plistPath], { timeout: 5000 }).catch(() => {});
      }
      await execFileAsync('launchctl', ['kickstart', '-k', `gui/${uid}/com.tunlink.server`], { timeout: 5000 }).catch(() => {});
    } else {
      await execFileAsync('launchctl', ['unload', plistPath], { timeout: 5000 }).catch(() => {});
      await execFileAsync('launchctl', ['load', '-w', plistPath], { timeout: 5000 }).catch(() => {});
    }
    return { ok: true, message: 'Đã cài macOS LaunchAgent (com.tunlink.server) tự khởi chạy TunLink khi đăng nhập!' };
  }

  // Linux / Ubuntu: install BOTH systemd --user AND XDG Desktop Autostart (for GUI remote control)
  const nodeBin = process.execPath;
  const launcherPath = path.join(ROOT_DIR, 'src', 'launcher.mjs');
  const serviceDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  const autostartDir = path.join(os.homedir(), '.config', 'autostart');
  fs.mkdirSync(serviceDir, { recursive: true });
  fs.mkdirSync(autostartDir, { recursive: true });

  const serviceContent = `[Unit]
Description=TunLink Multi-Machine AI Swarm & Remote Portal
After=network-online.target graphical-session.target
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${ROOT_DIR}
ExecStart=${nodeBin} ${launcherPath}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
`;
  fs.writeFileSync(path.join(serviceDir, 'tunlink.service'), serviceContent, 'utf8');

  const desktopContent = `[Desktop Entry]
Type=Application
Name=TunLink
Comment=TunLink Multi-Machine Remote & AI Swarm
Exec=${nodeBin} ${launcherPath}
Path=${ROOT_DIR}
Hidden=false
NoDisplay=false
X-GNOME-Autostart-enabled=true
`;
  fs.writeFileSync(path.join(autostartDir, 'tunlink.desktop'), desktopContent, 'utf8');

  await execFileAsync('systemctl', ['--user', 'daemon-reload'], { timeout: 5000 }).catch(() => {});
  await execFileAsync('systemctl', ['--user', 'enable', 'tunlink.service'], { timeout: 5000 }).catch(() => {});

  const currentUser = getOsUsername() || '';
  if (currentUser) {
    let lingerOk = false;
    try {
      await execFileAsync('loginctl', ['enable-linger', currentUser], { timeout: 5000 });
      lingerOk = true;
    } catch {}
    if (!lingerOk && (sudoPassword || getEffectiveSudoPassword('').password || (typeof process.getuid === 'function' && process.getuid() === 0))) {
      const safeUser = currentUser.replace(/[^a-zA-Z0-9._-]/g, '');
      if (safeUser) {
        await runLinuxAdminShell(`loginctl enable-linger "${safeUser}"`, sudoPassword, 10000).catch(() => {});
      }
    }
  }

  // Best-effort open UFW ports if admin/sudo available
  if (sudoPassword || getEffectiveSudoPassword('').password || (typeof process.getuid === 'function' && process.getuid() === 0)) {
    await runLinuxAdminShell(
      'if command -v ufw >/dev/null 2>&1 && ufw status | grep -qi "Status: active"; then ufw allow 48788/tcp comment "TunLink HTTP" && ufw allow 48787/udp comment "TunLink LAN Discovery"; fi',
      sudoPassword,
      15000
    ).catch(() => {});
  }

  return {
    ok: true,
    message: 'Đã cài đặt TunLink tự khởi chạy trên Ubuntu (systemd --user + Desktop Autostart)!'
  };
}

async function runNpmGlobalInstall(pkgNames = [], sudoPassword = '', { latest = false } = {}) {
  const env = getEnhancedEnv();
  const list = Array.isArray(pkgNames) ? pkgNames : [pkgNames];
  const errors = [];

  for (const pkg of list) {
    if (!pkg) continue;
    const specPkg = latest && !/@\d|@latest$/.test(pkg) ? `${pkg}@latest` : pkg;
    try {
      if (process.platform === 'win32') {
        await execFileAsync(resolveWindowsCmd(), ['/d', '/s', '/c', 'npm', 'install', '-g', specPkg], {
          timeout: 240000,
          windowsHide: true,
          env
        });
      } else {
        await execFileAsync('npm', ['install', '-g', specPkg], {
          timeout: 240000,
          env
        });
      }
      return { ok: true, pkg: specPkg };
    } catch (err) {
      const msg = `${err.stderr || ''}\n${err.message || ''}`;
      if (process.platform === 'linux' && /EACCES|permission denied/i.test(msg)) {
        const adm = await runLinuxAdminShell(`npm install -g "${specPkg}"`, sudoPassword, 240000).catch((e) => ({ ok: false, error: e.message }));
        if (adm.ok || adm.needsSudoPassword) return { ...adm, pkg: specPkg };
        errors.push(adm.error || msg.slice(0, 180));
      } else {
        errors.push(`${specPkg}: ${msg.trim().slice(0, 180)}`);
      }
    }
  }
  return { ok: false, error: errors.join(' | ') || 'Không cài được qua npm.' };
}

async function runShellInstallScript(cmd, timeoutMs = 240000) {
  const env = getEnhancedEnv();
  if (process.platform === 'win32') {
    await execFileAsync(resolveWindowsPowerShell(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
      timeout: timeoutMs,
      windowsHide: true,
      env
    });
  } else {
    await execFileAsync('/bin/bash', ['-lc', cmd], {
      timeout: timeoutMs,
      env
    });
  }
}

export async function installAiCliOnThisMachine(pkgId, { sudoPassword = '', forceUpdate = false } = {}) {
  const cliMap = {
    'cli-claude': { cliId: 'claude', label: 'Claude Code CLI', npm: ['@anthropic-ai/claude-code'], winPs: 'irm https://claude.ai/install.ps1 | iex', unixSh: 'curl -fsSL https://claude.ai/install.sh | bash' },
    'cli-opencode': { cliId: 'opencode', label: 'OpenCode CLI', npm: ['@opencode/cli', 'opencode-ai'], unixSh: 'curl -fsSL https://opencode.ai/v2/install | bash' },
    'cli-codex': { cliId: 'codex', label: 'Codex CLI', npm: ['@openai/codex'] },
    'cli-gemini': { cliId: 'gemini', label: 'Gemini CLI', npm: ['@google/gemini-cli'] },
    'cli-openclaw': { cliId: 'openclaw', label: 'OpenClaw Agent', npm: ['openclaw'] },
    'cli-hermes': { cliId: 'hermes', label: 'Hermes Agent', pip: 'hermes-agent', winPs: 'iex (irm https://hermes-agent.nousresearch.com/install.ps1)', unixSh: 'curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash' },
    'cli-agy': { cliId: 'agy', label: 'Antigravity CLI' },
    'app-nod': { cliId: 'nod', label: 'NOD AI Desktop' }
  };

  const spec = cliMap[pkgId];
  if (!spec) throw new Error(`Không hỗ trợ cài AI CLI "${pkgId}".`);

  // Check if already installed first (skip when forceUpdate is true)
  if (pkgId === 'app-nod') {
    const nod = detectNodInstallation();
    if (nod.installed) {
      return { ok: true, alreadyInstalled: true, detail: nod.detail, message: `NOD AI đã có sẵn (${nod.detail})!` };
    }
    return {
      ok: false,
      error: 'Chưa phát hiện NOD AI Desktop (nod) trong PATH hoặc thư mục workspace. Hãy cài NOD AI Desktop hoặc đặt Start-NOD-AI.ps1 cạnh thư mục TunLink.'
    };
  }

  clearCliDetectCache();
  if (!forceUpdate) {
    const existing = await detectAllAiClis(true).catch(() => ({}));
    if (existing?.[spec.cliId]?.available) {
      return {
        ok: true,
        alreadyInstalled: true,
        detail: existing[spec.cliId].path || '',
        message: `${spec.label} đã được cài sẵn (${existing[spec.cliId].version || 'installed'})!`
      };
    }
  }

  if (pkgId === 'cli-agy') {
    if (process.platform === 'win32') {
      try {
        await execFileAsync(resolveWindowsPowerShell(), [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          'if (Get-Command winget -ErrorAction SilentlyContinue) { winget install -e --id Google.Antigravity --accept-package-agreements --accept-source-agreements --silent --disable-interactivity | Out-Null; exit $LASTEXITCODE } else { exit 127 }'
        ], { timeout: 240000, windowsHide: true, env: getEnhancedEnv() });
        clearCliDetectCache();
        const after = await detectAllAiClis(true).catch(() => ({}));
        if (after?.agy?.available) {
          return { ok: true, message: `Đã cài xong Antigravity CLI (${after.agy.version || 'installed'})!` };
        }
      } catch {}
    }
    return {
      ok: false,
      downloadUrl: 'https://antigravity.google/download',
      error: 'Antigravity (agy) cần cài bộ cài đặt chính thức từ https://antigravity.google/download trên máy đích (mở trình duyệt hoặc tải bản phù hợp OS rồi bấm Quét lại).'
    };
  }

  // Hermes Agent: official install script -> pip fallback
  if (pkgId === 'cli-hermes') {
    const errs = [];
    if (process.platform !== 'win32' && spec.unixSh) {
      try {
        await runShellInstallScript(spec.unixSh, 240000);
      } catch (e) {
        errs.push((e.stderr || e.message || '').trim().slice(0, 180));
      }
    } else if (process.platform === 'win32') {
      try {
        await execFileAsync('python', ['-m', 'pip', 'install', '--upgrade', 'hermes-agent'], { timeout: 240000, windowsHide: true, env: getEnhancedEnv() });
      } catch (e) {
        errs.push((e.stderr || e.message || '').trim().slice(0, 180));
        try {
          await runShellInstallScript(spec.winPs, 240000);
        } catch (e2) {
          errs.push((e2.stderr || e2.message || '').trim().slice(0, 180));
        }
      }
    }
    clearCliDetectCache();
    const afterHermes = await detectAllAiClis(true).catch(() => ({}));
    if (afterHermes?.hermes?.available) {
      return { ok: true, message: `Đã cài xong Hermes Agent (${afterHermes.hermes.version || 'installed'})!` };
    }
    if (process.platform !== 'win32') {
      try {
        await execFileAsync('python3', ['-m', 'pip', 'install', '--user', '--upgrade', 'hermes-agent'], { timeout: 240000, env: getEnhancedEnv() });
      } catch (e3) {
        errs.push((e3.stderr || e3.message || '').trim().slice(0, 180));
      }
      clearCliDetectCache();
      const afterPip = await detectAllAiClis(true).catch(() => ({}));
      if (afterPip?.hermes?.available) {
        return { ok: true, message: `Đã cài xong Hermes Agent (${afterPip.hermes.version || 'installed'})!` };
      }
    }
    return { ok: false, error: `Cài Hermes Agent thất bại: ${errs.filter(Boolean).join(' | ') || 'Kiểm tra Python/pip hoặc curl trên máy đích.'}` };
  }

  // Unix official script first for OpenCode if available, else npm global install
  if (pkgId === 'cli-opencode' && process.platform !== 'win32' && spec.unixSh) {
    try {
      await runShellInstallScript(spec.unixSh, 240000);
      clearCliDetectCache();
      const afterSh = await detectAllAiClis(true).catch(() => ({}));
      if (afterSh?.opencode?.available) {
        return { ok: true, message: `Đã cài xong OpenCode CLI (${afterSh.opencode.version || 'installed'})!` };
      }
    } catch {}
  }

  const npmRes = await runNpmGlobalInstall(spec.npm || [], sudoPassword, { latest: forceUpdate });
  if (npmRes.needsSudoPassword) return npmRes;
  if (!npmRes.ok) {
    // Fallback to official script for Claude Code if npm failed
    if (pkgId === 'cli-claude') {
      try {
        await runShellInstallScript(process.platform === 'win32' ? spec.winPs : spec.unixSh, 240000);
        clearCliDetectCache();
        const afterSh = await detectAllAiClis(true).catch(() => ({}));
        if (afterSh?.claude?.available) {
          return { ok: true, message: `Đã cài xong Claude Code CLI (${afterSh.claude.version || 'installed'})!` };
        }
      } catch {}
    }
    return {
      ok: false,
      error: `Cài ${spec.label} thất bại: ${npmRes.error}. Đảm bảo máy đích đã cài Node.js/npm.`
    };
  }

  clearCliDetectCache();
  const verified = await detectAllAiClis(true).catch(() => ({}));
  const cliOut = verified?.[spec.cliId];
  return {
    ok: true,
    message: cliOut?.available
      ? `Đã cài xong ${spec.label} (${cliOut.version || 'installed'})!`
      : `Đã chạy cài đặt ${spec.label} (${npmRes.pkg}) thành công! Bấm 🔄 Quét lại nếu chưa thấy phiên bản.`
  };
}

function findFileRecursive(rootDir, targetNames, maxDepth = 4) {
  const namesSet = new Set(targetNames.map((n) => n.toLowerCase()));
  const queue = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isFile() && namesSet.has(ent.name.toLowerCase())) {
        return full;
      }
      if (ent.isDirectory() && depth < maxDepth) {
        queue.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return '';
}

export async function installBasaltOnThisMachine({ forceUpdate = false } = {}) {
  if (process.platform === 'darwin') {
    return {
      ok: false,
      error: 'Basalt AI chỉ hỗ trợ Linux/Windows có GPU NVIDIA Blackwell (RTX 50-series / GB10 / DGX Spark). Trên macOS hãy dùng Ollama.'
    };
  }
  if (!forceUpdate) {
    const cur = findBasaltBinary();
    if (cur) {
      const details = await getBasaltDetails().catch(() => ({ installed: true, binPath: cur }));
      return {
        ok: true,
        alreadyInstalled: true,
        basalt: details,
        version: details.version || '',
        message: `Basalt AI đã được cài sẵn (${details.version ? `v${details.version} • ` : ''}${cur})!`
      };
    }
  }

  let releaseTag = 'v0.7.2';
  let assets = [];
  try {
    const relRes = await fetch('https://api.github.com/repos/jesdga95/basalt/releases/latest', {
      headers: { 'User-Agent': 'TunLink-Installer', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(10000)
    });
    if (relRes.ok) {
      const rel = await relRes.json();
      if (rel?.tag_name) releaseTag = String(rel.tag_name).trim();
      if (Array.isArray(rel?.assets)) assets = rel.assets;
    }
  } catch {}

  const osKey = process.platform === 'win32' ? 'windows' : 'linux';
  const archKey = process.arch === 'arm64' ? 'arm64' : 'x64';
  const ext = process.platform === 'win32' ? '.zip' : '.tar.gz';
  const expectedName = `basalt-${releaseTag}-${osKey}-${archKey}${ext}`;
  const matchedAsset = assets.find((a) => String(a?.name || '').toLowerCase() === expectedName.toLowerCase())
    || assets.find((a) => {
      const n = String(a?.name || '').toLowerCase();
      return n.includes(osKey) && n.includes(archKey) && n.endsWith(ext);
    });
  const dlUrl = matchedAsset?.browser_download_url
    || `https://github.com/jesdga95/basalt/releases/download/${encodeURIComponent(releaseTag)}/${expectedName}`;

  const installDir = getBasaltInstallDir();
  fs.mkdirSync(installDir, { recursive: true });
  const archivePath = path.join(os.tmpdir(), `tunlink-${expectedName.replace(/[^a-zA-Z0-9._-]/g, '')}`);

  const dlRes = await fetch(dlUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': 'TunLink-Installer' },
    signal: AbortSignal.timeout(180000)
  });
  if (!dlRes.ok) {
    throw new Error(`Tải Basalt ${releaseTag} (${expectedName}) thất bại (HTTP ${dlRes.status}).`);
  }
  const buf = Buffer.from(await dlRes.arrayBuffer());
  if (buf.length < 1024 * 1024) {
    throw new Error(`Gói tải Basalt không hợp lệ (${(buf.length / 1024).toFixed(0)} KB).`);
  }
  fs.writeFileSync(archivePath, buf);

  try {
    if (process.platform === 'win32') {
      const escArc = archivePath.replace(/'/g, "''");
      const escDir = installDir.replace(/'/g, "''");
      await execFileAsync(
        resolveWindowsPowerShell(),
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -LiteralPath '${escArc}' -DestinationPath '${escDir}' -Force`],
        { timeout: 120000, windowsHide: true }
      );
    } else {
      await execFileAsync('tar', ['-xzf', archivePath, '-C', installDir], { timeout: 120000 });
    }
  } finally {
    try { fs.unlinkSync(archivePath); } catch {}
  }

  const exeName = process.platform === 'win32' ? 'basalt.exe' : 'basalt';
  const foundExe = findFileRecursive(installDir, [exeName], 4);
  if (!foundExe) {
    throw new Error(`Đã giải nén Basalt nhưng không tìm thấy file thực thi "${exeName}" trong ${installDir}.`);
  }
  if (process.platform !== 'win32') {
    try { fs.chmodSync(foundExe, 0o755); } catch {}
    const localBinDir = path.join(os.homedir(), '.local', 'bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const linkPath = path.join(localBinDir, 'basalt');
    try {
      if (fs.existsSync(linkPath) || fs.lstatSync(linkPath)) fs.unlinkSync(linkPath);
    } catch {}
    try {
      fs.symlinkSync(foundExe, linkPath);
    } catch {
      fs.copyFileSync(foundExe, linkPath);
      fs.chmodSync(linkPath, 0o755);
    }
  }

  const cleanVer = extractVersionString(releaseTag) || releaseTag.replace(/^v/i, '');
  fs.writeFileSync(path.join(installDir, '.basalt-version'), cleanVer, 'utf8');
  ensureBasaltConfigFile({ port: 11436, access: 'lan', kvCache: 'bf16' });

  const basalt = await getBasaltDetails().catch(() => ({ installed: true, available: false, version: cleanVer, models: [] }));
  return {
    ok: true,
    version: cleanVer,
    basalt,
    message: `Đã ${forceUpdate ? 'cập nhật' : 'cài đặt'} xong Basalt AI v${cleanVer} (cổng 11436 — nhớ chuyển sang Basalt khi máy có RTX 50 Blackwell)!`
  };
}

export async function installMagnitudeOnThisMachine({ forceUpdate = false } = {}) {
  const env = getEnhancedEnv();
  const before = await getMagnitudeDetails().catch(() => ({ installed: false, available: false }));
  if (before.installed && !forceUpdate) {
    return {
      ok: true,
      alreadyInstalled: true,
      version: before.version || '',
      magnitude: before,
      message: `Magnitude AI đã có sẵn trên máy${before.version ? ` (v${before.version})` : ''}!`
    };
  }

  if (process.platform === 'win32') {
    await runWindowsPowerShell('irm https://magnitude.dev/install.ps1 | iex', { requireAdmin: false, timeoutMs: 240000 });
  } else {
    await execFileAsync('bash', ['-lc', 'curl -fsSL https://magnitude.dev/install.sh | sh'], {
      timeout: 240000,
      env
    });
  }

  const [ol, st, ba] = await Promise.all([
    getOllamaDetails().catch(() => ({ available: false })),
    getStrataDetails().catch(() => ({ available: false, starting: false })),
    getBasaltDetails().catch(() => ({ available: false, starting: false }))
  ]);
  if (ol?.available || st?.available || st?.starting || ba?.available || ba?.starting) {
    await stopLocalMagnitude(DEFAULT_MAGNITUDE_URL, { disableAutostart: true }).catch(() => null);
  }
  const magnitude = await getMagnitudeDetails().catch(() => ({ installed: false, available: false, models: [] }));
  return {
    ok: Boolean(magnitude.installed || magnitude.available),
    version: magnitude.version || '',
    magnitude,
    message: magnitude.available
      ? `Đã cài đặt & sẵn sàng Magnitude AI tại ${magnitude.baseUrl} (API /inference/v1)!`
      : magnitude.installed
        ? `Đã cài đặt xong Magnitude AI${magnitude.version ? ` v${magnitude.version}` : ''} (cổng 10100 — bấm "🧲 Magnitude (:10100)" để tắt Ollama & chuyển sang Magnitude)!`
        : 'Chưa nhận diện được lệnh magnitude sau khi chạy bộ cài.'
  };
}

const installProgressMap = new Map();

export function reportMachineSoftwareProgress(pkgId, patch = {}) {
  const key = String(pkgId || '').trim().toLowerCase();
  if (!key) return null;
  const prev = installProgressMap.get(key) || {
    id: key,
    status: 'idle',
    percent: 0,
    stage: '',
    message: '',
    updatedAt: 0
  };
  const next = {
    ...prev,
    ...(patch && typeof patch === 'object' ? patch : {}),
    id: key,
    percent: Math.max(0, Math.min(100, Number(patch?.percent ?? prev.percent) || 0)),
    updatedAt: Date.now()
  };
  installProgressMap.set(key, next);
  return { ...next };
}

export function getMachineSoftwareInstallProgress(pkgId = '') {
  const key = String(pkgId || '').trim().toLowerCase();
  if (key) {
    return installProgressMap.get(key) || null;
  }
  const items = {};
  for (const [k, v] of installProgressMap.entries()) {
    items[k] = { ...v };
  }
  return { items };
}

export async function installMachineSoftware(options = {}) {
  const pkgId = String(options?.id || '').trim().toLowerCase();
  if (pkgId) {
    reportMachineSoftwareProgress(pkgId, {
      status: 'installing',
      percent: 10,
      stage: 'Đang chuẩn bị cài đặt...',
      message: ''
    });
  }
  try {
    if (pkgId) {
      reportMachineSoftwareProgress(pkgId, {
        status: 'installing',
        percent: 35,
        stage: 'Đang tải gói cài đặt...'
      });
    }
    const result = await installMachineSoftwareInternal(options);
    if (
      result && typeof result === 'object' && result.ok === false && !result.aptLockBusy &&
      isAptLockBusyText(`${result.error || ''} ${result.message || ''} ${result.detail || ''}`)
    ) {
      const message = friendlyAptLockMessage(result.error || result.detail || '');
      if (pkgId) {
        reportMachineSoftwareProgress(pkgId, {
          status: 'error',
          percent: 100,
          stage: 'apt/dpkg đang bận',
          message
        });
      }
      return { ...result, ok: false, aptLockBusy: true, retryable: true, status: 409, code: 'APT_LOCK_BUSY', error: message, message };
    }
    if (pkgId) {
      if (result?.needsSudoPassword) {
        reportMachineSoftwareProgress(pkgId, {
          status: 'idle',
          percent: 0,
          stage: 'Cần mật khẩu sudo',
          message: result.error || ''
        });
      } else if (result?.ok === false) {
        reportMachineSoftwareProgress(pkgId, {
          status: 'error',
          percent: 100,
          stage: 'Cài đặt lỗi',
          message: result.error || result.message || 'Cài đặt thất bại'
        });
      } else {
        reportMachineSoftwareProgress(pkgId, {
          status: 'done',
          percent: 100,
          stage: 'Hoàn tất cài đặt!',
          message: result?.message || 'Đã cài đặt xong!'
        });
      }
    }
    return result;
  } catch (err) {
    // apt/dpkg lock (unattended-upgrade) là lỗi TẠM THỜI -> trả 409 + thông báo thân thiện,
    // không để route trả 500 với lỗi thô "Could not get lock /var/lib/dpkg/lock-frontend".
    if (isAptLockBusyError(err)) {
      const message = friendlyAptLockMessage(err?.detail || err?.stderr || err?.message || '');
      if (pkgId) {
        reportMachineSoftwareProgress(pkgId, {
          status: 'error',
          percent: 100,
          stage: 'apt/dpkg đang bận',
          message
        });
      }
      return { ok: false, aptLockBusy: true, retryable: true, status: 409, code: 'APT_LOCK_BUSY', error: message, message };
    }
    if (pkgId) {
      reportMachineSoftwareProgress(pkgId, {
        status: 'error',
        percent: 100,
        stage: 'Cài đặt lỗi',
        message: err?.message || 'Cài đặt thất bại'
      });
    }
    throw err;
  }
}

async function installMachineSoftwareInternal({ id, sudoPassword = '', forceUpdate = false } = {}) {
  const pkgId = String(id || '').trim().toLowerCase();
  if (!pkgId) throw new Error('Thiếu mã phần mềm cần cài đặt.');

  if (pkgId === 'all-essentials') {
    const status = await detectMachineSoftwareStatus();
    const missing = status.items.filter((i) => i.essential && !i.installed);
    if (missing.length === 0) {
      return { ok: true, alreadyInstalled: true, message: 'Tất cả phần mềm thiết yếu đã được cài đặt sẵn trên máy này!', results: [] };
    }
    const results = [];
    for (let idx = 0; idx < missing.length; idx += 1) {
      const item = missing[idx];
      reportMachineSoftwareProgress('all-essentials', {
        status: 'installing',
        percent: Math.min(95, Math.round(10 + (idx / missing.length) * 80)),
        stage: `Đang cài ${item.name} (${idx + 1}/${missing.length})...`
      });
      try {
        const r = await installMachineSoftware({ id: item.id, sudoPassword });
        results.push({ id: item.id, name: item.name, ok: Boolean(r.ok), message: r.message || r.error || '' });
        if (r.needsSudoPassword) {
          return { ok: false, needsSudoPassword: true, error: r.error, results };
        }
      } catch (err) {
        results.push({ id: item.id, name: item.name, ok: false, message: err.message });
      }
    }
    const okCount = results.filter((r) => r.ok).length;
    return {
      ok: okCount > 0,
      message: `Đã cài xong ${okCount}/${results.length} phần mềm thiết yếu trên ${status.osLabel}!`,
      results
    };
  }

  if (pkgId === 'tunlink-autostart') {
    return setupTunLinkAutoStartLocally({ sudoPassword });
  }

  // Cross-Platform AI CLI & Agent Installers (Windows / Linux / macOS)
  if (pkgId.startsWith('cli-') || pkgId === 'app-nod') {
    return installAiCliOnThisMachine(pkgId, { sudoPassword, forceUpdate });
  }

  // Cross-Platform Basalt AI (:11436 • NVIDIA Blackwell NVFP4)
  if (pkgId === 'basalt') {
    return installBasaltOnThisMachine({ forceUpdate });
  }

  // Cross-Platform Magnitude AI (:10100 • GPU + RAM + SSD)
  if (pkgId === 'magnitude') {
    return installMagnitudeOnThisMachine({ forceUpdate });
  }

  // Cross-Platform Strata AI (:11435) Installer + Background LAN Service
  if (pkgId === 'strata') {
    const env = getEnhancedEnv();
    if (process.platform === 'win32') {
      await runWindowsPowerShell(
        'irm https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex',
        { requireAdmin: false, timeoutMs: 240000 }
      );
      await startLocalStrata().catch(() => null);
    } else {
      const setupScript = path.join(ROOT_DIR, 'scripts', 'setup-strata.sh');
      if (fs.existsSync(setupScript)) {
        await execFileAsync('bash', [setupScript], { timeout: 240000, env });
      } else {
        await execFileAsync('bash', ['-lc', 'curl -fsSL https://github.com/Niko1221/Strata/releases/latest/download/install.sh | sh'], {
          timeout: 240000,
          env
        });
        await startLocalStrata().catch(() => null);
      }
    }
    const strata = await getStrataDetails().catch(() => ({ available: false, installed: false, models: [] }));
    return {
      ok: Boolean(strata.installed || strata.available),
      strata,
      message: strata.available
        ? 'Đã cài đặt & khởi chạy Strata AI tại :11435 (--access lan)!'
        : (strata.installed
          ? 'Đã cài xong Strata AI! Bấm "▶️ Bật Strata" nếu dịch vụ chưa tự khởi động.'
          : 'Đã chạy trình cài đặt Strata AI.')
    };
  }

  // Cross-Platform Obsidian Knowledge Vault Installer
  if (pkgId === 'obsidian') {
    const env = getEnhancedEnv();
    if (process.platform === 'win32') {
      await runWingetInstall('Obsidian.Obsidian', { interactive: false });
      const obsidian = await detectObsidianInstallation().catch(() => ({ installed: true }));
      return { ok: true, obsidian, message: 'Đã cài đặt Obsidian bằng winget!' };
    }
    if (process.platform === 'darwin') {
      await execFileAsync('brew', ['install', '--cask', 'obsidian'], { timeout: 240000, env });
      const obsidian = await detectObsidianInstallation().catch(() => ({ installed: true }));
      return { ok: true, obsidian, message: 'Đã cài đặt Obsidian qua Homebrew Cask!' };
    }
    const flatpakOk = await commandExists('flatpak', ['--version']).catch(() => false);
    if (flatpakOk) {
      await execFileAsync('bash', ['-lc', 'flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo 2>/dev/null || true; flatpak install -y --user flathub md.obsidian.Obsidian || flatpak install -y flathub md.obsidian.Obsidian'], {
        timeout: 300000,
        env
      });
      const obsidian = await detectObsidianInstallation().catch(() => ({ installed: true }));
      return { ok: Boolean(obsidian.installed), obsidian, message: 'Đã cài đặt Obsidian qua Flatpak!' };
    }
    const relRes = await fetch('https://api.github.com/repos/obsidianmd/obsidian-releases/releases/latest', {
      headers: { 'User-Agent': 'TunLink-Installer', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000)
    });
    const rel = relRes.ok ? await relRes.json().catch(() => null) : null;
    const archKey = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const debAsset = (rel?.assets || []).find((a) => new RegExp(`_${archKey}\\.deb$`, 'i').test(a?.name || ''))
      || (rel?.assets || []).find((a) => /\.deb$/i.test(a?.name || ''));
    if (!debAsset?.browser_download_url) {
      throw new Error('Không tìm thấy gói cài đặt Obsidian (.deb) hoặc Flatpak trên Linux.');
    }
    const tmpDeb = path.join(os.tmpdir(), debAsset.name);
    await downloadFileTo(debAsset.browser_download_url, tmpDeb);
    await runSudoShell(`dpkg -i "${tmpDeb}" || apt-get install -f -y`, sudoPassword, 180000);
    try { fs.rmSync(tmpDeb, { force: true }); } catch {}
    const obsidian = await detectObsidianInstallation().catch(() => ({ installed: true }));
    return { ok: Boolean(obsidian.installed), obsidian, message: `Đã cài đặt ${debAsset.name}!` };
  }

  // WINDOWS INSTALLERS
  if (process.platform === 'win32') {
    if (pkgId === 'rustdesk') {
      return installRustDeskOnThisMachine();
    }
    if (pkgId === 'crossdesk') {
      return installCrossDeskOnThisMachine();
    }
    if (pkgId === 'glass') {
      return installGlassOnThisMachine({ hasNvidiaGpu: false });
    }

    const wingetMap = {
      tailscale: { wingetId: 'Tailscale.Tailscale', label: 'Tailscale VPN', admin: true },
      git: { wingetId: 'Git.Git', label: 'Git for Windows', admin: false },
      ollama: { wingetId: 'Ollama.Ollama', label: 'Ollama Local AI', admin: false },
      cloudflared: { wingetId: 'Cloudflare.cloudflared', label: 'Cloudflare Tunnel (cloudflared)', admin: false }
    };

    if (pkgId === 'python-pillow') {
      let py = await findPythonWithPillow();
      if (py.installed && !forceUpdate) {
        clearCachedPythonBinary();
        return { ok: true, alreadyInstalled: true, message: `Python + Pillow đã cài sẵn (${py.exePath || py.bin})!` };
      }

      const installErrors = [];
      if (!py.hasPython) {
        // 1. Try winget first if available
        try {
          const wingetPs = [
            'if (Get-Command winget -ErrorAction SilentlyContinue) {',
            '  winget install -e --id Python.Python.3.12 --source winget --accept-package-agreements --accept-source-agreements --silent --disable-interactivity | Out-Null;',
            '  exit $LASTEXITCODE',
            '} else { exit 127 }'
          ].join(' ');
          await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', wingetPs], {
            timeout: 240000,
            windowsHide: true
          });
        } catch (wErr) {
          installErrors.push(`winget: ${(wErr.stderr || wErr.message || '').trim().slice(0, 160)}`);
        }
        py = await findPythonWithPillow();
      }

      // 2. Direct fallback from python.org if winget missing or failed
      if (!py.hasPython) {
        const pyArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
        const dlDir = path.join(os.tmpdir(), 'tunlink-installers');
        fs.mkdirSync(dlDir, { recursive: true });
        let pyInstallerPath = '';
        try {
          for (const ver of ['3.12.10', '3.12.9', '3.12.8']) {
            const url = `https://www.python.org/ftp/python/${ver}/python-${ver}-${pyArch}.exe`;
            try {
              const dlRes = await fetch(url, {
                redirect: 'follow',
                headers: { 'User-Agent': 'TunLink-Installer' },
                signal: AbortSignal.timeout(120000)
              });
              if (!dlRes.ok) continue;
              const buf = Buffer.from(await dlRes.arrayBuffer());
              if (buf.length < 10 * 1024 * 1024) continue;
              pyInstallerPath = path.join(dlDir, `python-${ver}-${pyArch}.exe`);
              fs.writeFileSync(pyInstallerPath, buf);
              break;
            } catch (dlErr) {
              installErrors.push(`python.org ${ver}: ${dlErr.message}`);
            }
          }
          if (!pyInstallerPath) {
            throw new Error(`Không tải được bộ cài Python 3.12 từ python.org (${installErrors.join(' | ') || 'lỗi mạng'}).`);
          }
          await execFileAsync(
            pyInstallerPath,
            ['/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_pip=1', 'Include_test=0', 'Shortcuts=0'],
            { timeout: 240000, windowsHide: true }
          );
        } finally {
          if (pyInstallerPath) {
            try { if (fs.existsSync(pyInstallerPath)) fs.unlinkSync(pyInstallerPath); } catch {}
          }
        }
        py = await findPythonWithPillow();
      }

      if (!py.hasPython || !py.exePath) {
        throw new Error(
          `Không cài được Python 3 trên Windows${installErrors.length ? ` (${installErrors.join(' | ')})` : ''}. Hãy tải Python 3.12 tại https://www.python.org/downloads/ (tích "Add Python to PATH").`
        );
      }

      // 3. Ensure pip & install Pillow using the exact real python executable path
      const env = getEnhancedEnv();
      const runPy = (args, timeout = 180000) =>
        execFileAsync(py.exePath, args, { timeout, windowsHide: true, env, maxBuffer: 4 * 1024 * 1024 });

      try {
        await runPy(['-m', 'pip', '--version'], 15000);
      } catch {
        await runPy(['-m', 'ensurepip', '--upgrade'], 90000).catch(() => {});
      }

      try {
        await runPy(['-m', 'pip', 'install', '--upgrade', '--no-input', 'pillow'], 180000);
      } catch (pipErr) {
        const msg = `${pipErr.stderr || ''}\n${pipErr.message || ''}`;
        if (/Access is denied|PermissionError|WinError 5/i.test(msg)) {
          await runPy(['-m', 'pip', 'install', '--user', '--upgrade', '--no-input', 'pillow'], 180000);
        } else {
          throw new Error(`Cài thư viện Pillow thất bại: ${msg.trim().slice(0, 320)}`);
        }
      }

      const verify = await findPythonWithPillow();
      if (!verify.installed) {
        throw new Error('Đã cài Python nhưng kiểm tra `import PIL` vẫn lỗi. Hãy thử bấm Cài lại hoặc khởi động lại TunLink.');
      }
      clearCachedPythonBinary();
      return {
        ok: true,
        message: `Đã cài đặt Python 3 + Pillow thành công (${verify.exePath})! Remote Web Windows đã sẵn sàng.`
      };
    }

    if (wingetMap[pkgId]) {
      const target = wingetMap[pkgId];
      const wingetCmd = forceUpdate
        ? `winget upgrade -e --id ${target.wingetId} --accept-package-agreements --accept-source-agreements; if ($LASTEXITCODE -ne 0) { winget install -e --id ${target.wingetId} --accept-package-agreements --accept-source-agreements }`
        : `winget install -e --id ${target.wingetId} --accept-package-agreements --accept-source-agreements`;
      const ps = `
if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  throw "Máy Windows chưa có winget (App Installer). Vui lòng cài App Installer từ Microsoft Store."
}
${wingetCmd}
`;
      await runWindowsPowerShell(ps, { requireAdmin: target.admin, timeoutMs: 240000 });
      return { ok: true, message: `Đã hoàn tất ${forceUpdate ? 'cập nhật' : 'cài đặt'} ${target.label} trên Windows!` };
    }

    throw new Error(`Không hỗ trợ mã phần mềm "${pkgId}" trên Windows.`);
  }

  // LINUX / UBUNTU INSTALLERS
  if (process.platform === 'linux') {
    if (pkgId === 'remote-tools') {
      const r = await runLinuxAdminShell(
        'DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 scrot xdotool xclip python3-pil xvfb gnome-remote-desktop && (DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 freerdp3-x11 || DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 freerdp2-x11) && (DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 libwinpr3-tools || DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=60 winpr-utils)',
        sudoPassword,
        180000
      );
      if (!r.ok) return r;
      return { ok: true, message: 'Đã cài xong bộ công cụ Remote & Wayland Bridge Ubuntu (scrot, xdotool, xclip, python3-pil, xvfb, gnome-remote-desktop, FreeRDP, WinPR)!' };
    }

    if (pkgId === 'git') {
      const r = await runLinuxAdminShell(
        'DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y git curl',
        sudoPassword,
        120000
      );
      if (!r.ok) return r;
      return { ok: true, message: 'Đã cài xong Git & Curl trên Ubuntu!' };
    }

    if (pkgId === 'tailscale') {
      const r = await runLinuxAdminShell('curl -fsSL https://tailscale.com/install.sh | sh', sudoPassword, 180000);
      if (!r.ok) return r;
      return { ok: true, message: 'Đã cài xong Tailscale VPN trên Ubuntu! Chạy `sudo tailscale up` để đăng nhập.' };
    }

    if (pkgId === 'ollama') {
      const r = await runLinuxAdminShell('curl -fsSL https://ollama.com/install.sh | sh', sudoPassword, 240000);
      if (!r.ok) return r;
      return { ok: true, message: 'Đã cài xong Ollama Local AI trên Ubuntu!' };
    }

    if (pkgId === 'rustdesk') {
      const asset = await fetchLatestRustDeskAsset('linux');
      const debPath = path.join(os.tmpdir(), `tunlink-${asset.name.replace(/[^a-zA-Z0-9._-]/g, '')}`);
      const dlRes = await fetch(asset.url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'TunLink-Installer' },
        signal: AbortSignal.timeout(120000)
      });
      if (!dlRes.ok) throw new Error(`Tải RustDesk .deb thất bại (HTTP ${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (buf.length < 5 * 1024 * 1024) {
        throw new Error(`File RustDesk .deb không hợp lệ (${(buf.length / 1024).toFixed(0)} KB).`);
      }
      fs.writeFileSync(debPath, buf);
      try {
        const r = await runLinuxAdminShell(
          `DEBIAN_FRONTEND=noninteractive apt-get install -y "${debPath}" || (DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y "${debPath}")`,
          sudoPassword,
          180000
        );
        if (!r.ok) return r;
        return { ok: true, message: `Đã tải và cài xong RustDesk ${asset.tag || ''} trên Ubuntu!` };
      } finally {
        try { fs.unlinkSync(debPath); } catch {}
      }
    }

    if (pkgId === 'glass') {
      let hasNvidia = false;
      try {
        const { stdout } = await execFileAsync('nvidia-smi', ['-L'], { timeout: 2500 });
        hasNvidia = /GPU\s+\d+:/i.test(String(stdout || ''));
      } catch {}
      return installGlassOnThisMachine({ hasNvidiaGpu: hasNvidia });
    }

    if (pkgId === 'crossdesk') {
      const existing = await findCrossDeskBinary(true);
      if (existing && !forceUpdate) {
        return { ok: true, alreadyInstalled: true, binPath: existing, message: `CrossDesk đã được cài sẵn tại ${existing}!` };
      }
      const asset = await fetchLatestCrossDeskAsset('linux');
      const debPath = path.join(os.tmpdir(), `tunlink-${asset.name.replace(/[^a-zA-Z0-9._-]/g, '')}`);
      const dlRes = await fetch(asset.url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'TunLink-Installer' },
        signal: AbortSignal.timeout(120000)
      });
      if (!dlRes.ok) throw new Error(`Tải CrossDesk .deb thất bại (HTTP ${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (buf.length < 5 * 1024 * 1024) {
        throw new Error(`File CrossDesk .deb không hợp lệ (${(buf.length / 1024).toFixed(0)} KB).`);
      }
      fs.writeFileSync(debPath, buf);
      try {
        const r = await runLinuxAdminShell(
          `DEBIAN_FRONTEND=noninteractive apt-get install -y "${debPath}" || (DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y "${debPath}")`,
          sudoPassword,
          180000
        );
        if (!r.ok) return r;
        return { ok: true, version: asset.tag, message: `Đã tải và cài xong CrossDesk ${asset.tag || ''} trên Ubuntu!` };
      } finally {
        try { fs.unlinkSync(debPath); } catch {}
      }
    }

    if (pkgId === 'cloudflared') {
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
      const debUrl = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}.deb`;
      const debPath = path.join(os.tmpdir(), `tunlink-cloudflared-${arch}.deb`);
      const dlRes = await fetch(debUrl, { headers: { 'User-Agent': 'TunLink-Installer' } });
      if (!dlRes.ok) throw new Error(`Tải cloudflared thất bại (HTTP ${dlRes.status}).`);
      fs.writeFileSync(debPath, Buffer.from(await dlRes.arrayBuffer()));
      try {
        const r = await runLinuxAdminShell(`dpkg -i "${debPath}" || apt-get install -f -y`, sudoPassword, 120000);
        if (!r.ok) return r;
        return { ok: true, message: 'Đã cài xong Cloudflare Tunnel (cloudflared) trên Ubuntu!' };
      } finally {
        try { fs.unlinkSync(debPath); } catch {}
      }
    }

    throw new Error(`Không hỗ trợ mã phần mềm "${pkgId}" trên Linux.`);
  }

  // MACOS INSTALLERS
  if (process.platform === 'darwin') {
    if (pkgId === 'glass') {
      return installGlassOnThisMachine({ hasNvidiaGpu: false });
    }
    if (pkgId === 'crossdesk') {
      const existing = await findCrossDeskBinary(true);
      if (existing && !forceUpdate) {
        return { ok: true, alreadyInstalled: true, binPath: existing, message: `CrossDesk đã được cài sẵn tại ${existing}!` };
      }
      const asset = await fetchLatestCrossDeskAsset('darwin');
      const pkgPath = path.join(os.tmpdir(), `tunlink-${asset.name.replace(/[^a-zA-Z0-9._-]/g, '')}`);
      const dlRes = await fetch(asset.url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'TunLink-Installer' },
        signal: AbortSignal.timeout(120000)
      });
      if (!dlRes.ok) throw new Error(`Tải CrossDesk .pkg thất bại (HTTP ${dlRes.status}).`);
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (buf.length < 5 * 1024 * 1024) {
        throw new Error(`File CrossDesk .pkg không hợp lệ (${(buf.length / 1024).toFixed(0)} KB).`);
      }
      fs.writeFileSync(pkgPath, buf);
      spawn('open', [pkgPath], { detached: true, stdio: 'ignore' }).unref();
      return {
        ok: true,
        version: asset.tag,
        message: `Đã tải CrossDesk ${asset.tag} và mở trình cài đặt macOS (.pkg). Hãy bấm Tiếp tục trong cửa sổ cài đặt!`
      };
    }

    const brewMap = {
      rustdesk: [forceUpdate ? 'upgrade' : 'install', '--cask', 'rustdesk'],
      tailscale: [forceUpdate ? 'upgrade' : 'install', '--cask', 'tailscale'],
      ollama: [forceUpdate ? 'upgrade' : 'install', '--cask', 'ollama'],
      cloudflared: [forceUpdate ? 'upgrade' : 'install', 'cloudflared'],
      git: [forceUpdate ? 'upgrade' : 'install', 'git']
    };
    if (brewMap[pkgId]) {
      const hasBrew = await commandExists('brew', ['--version']);
      if (!hasBrew) {
        throw new Error('Máy macOS chưa cài Homebrew. Cài nhanh tại https://brew.sh rồi thử lại.');
      }
      await execFileAsync('brew', brewMap[pkgId], { timeout: 240000, env: getEnhancedEnv() });
      return { ok: true, message: `Đã ${forceUpdate ? 'cập nhật' : 'cài'} xong ${pkgId} bằng Homebrew trên macOS!` };
    }
    throw new Error(`Không hỗ trợ mã phần mềm "${pkgId}" trên macOS.`);
  }

  throw new Error(`Hệ điều hành ${process.platform} chưa hỗ trợ tự động cài phần mềm "${pkgId}".`);
}

// =========================================================
// Remote Software Version Check & One-Click Update Engine
// =========================================================
const LATEST_VERSION_CACHE_TTL_MS = 5 * 60 * 1000;
const latestSoftwareVersionCache = new Map(); // id -> { at, latestVersion, releaseUrl, source }

const UPSTREAM_SOFTWARE_SOURCES = {
  ollama: { type: 'github', repo: 'ollama/ollama' },
  strata: { type: 'github', repo: 'Niko1221/Strata' },
  basalt: { type: 'github', repo: 'jesdga95/basalt' },
  magnitude: { type: 'github', repo: 'magnitudedev/magnitude' },
  obsidian: { type: 'github', repo: 'obsidianmd/obsidian-releases' },
  rustdesk: { type: 'github', repo: 'rustdesk/rustdesk' },
  crossdesk: { type: 'github', repo: 'kunkundi/crossdesk' },
  glass: { type: 'github', repo: 'Ntarasiuk/glass' },
  cloudflared: { type: 'github', repo: 'cloudflare/cloudflared' },
  tailscale: { type: 'github', repo: 'tailscale/tailscale' },
  git: { type: 'github', repo: 'git-for-windows/git', unixRepo: 'git/git' },
  'cli-claude': { type: 'npm', pkg: '@anthropic-ai/claude-code' },
  'cli-codex': { type: 'npm', pkg: '@openai/codex' },
  'cli-gemini': { type: 'npm', pkg: '@google/gemini-cli' },
  'cli-opencode': { type: 'npm', pkg: 'opencode-ai', fallbackPkg: '@opencode/cli' },
  'cli-openclaw': { type: 'npm', pkg: 'openclaw' },
  'cli-hermes': { type: 'pypi', pkg: 'hermes-agent' },
  'python-pillow': { type: 'pypi', pkg: 'pillow' }
};

const NON_AUTO_UPDATE_IDS = new Set(['cli-agy', 'app-nod', 'tunlink-autostart']);

async function fetchGithubLatestTag(repo) {
  const headers = { 'User-Agent': 'TunLink-UpdateChecker', Accept: 'application/vnd.github+json' };
  const relRes = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers,
    signal: AbortSignal.timeout(5500)
  });
  if (relRes.ok) {
    const data = await relRes.json().catch(() => null);
    const ver = extractVersionString(data?.tag_name || data?.name || '');
    if (ver) {
      return { latestVersion: ver, releaseUrl: data?.html_url || `https://github.com/${repo}/releases/latest` };
    }
  }
  const tagRes = await fetch(`https://api.github.com/repos/${repo}/tags?per_page=8`, {
    headers,
    signal: AbortSignal.timeout(5500)
  });
  if (tagRes.ok) {
    const tags = await tagRes.json().catch(() => []);
    if (Array.isArray(tags)) {
      for (const t of tags) {
        const tagName = String(t?.name || '');
        if (/(rc|alpha|beta|dev|nightly)/i.test(tagName)) continue;
        const ver = extractVersionString(tagName);
        if (ver) {
          return { latestVersion: ver, releaseUrl: `https://github.com/${repo}/releases` };
        }
      }
      for (const t of tags) {
        const ver = extractVersionString(t?.name || '');
        if (ver) {
          return { latestVersion: ver, releaseUrl: `https://github.com/${repo}/releases` };
        }
      }
    }
  }
  return null;
}

async function fetchNpmLatestVersion(pkg) {
  const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`, {
    headers: { 'User-Agent': 'TunLink-UpdateChecker' },
    signal: AbortSignal.timeout(5000)
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const ver = extractVersionString(data?.version || '');
  if (!ver) return null;
  return { latestVersion: ver, releaseUrl: `https://www.npmjs.com/package/${pkg}` };
}

async function fetchPypiLatestVersion(pkg) {
  const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`, {
    headers: { 'User-Agent': 'TunLink-UpdateChecker' },
    signal: AbortSignal.timeout(5000)
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const ver = extractVersionString(data?.info?.version || '');
  if (!ver) return null;
  return { latestVersion: ver, releaseUrl: `https://pypi.org/project/${pkg}/` };
}

async function fetchLatestUpstreamInfo(id, { force = false } = {}) {
  const spec = UPSTREAM_SOFTWARE_SOURCES[id];
  if (!spec) return null;
  const now = Date.now();
  const cached = latestSoftwareVersionCache.get(id);
  if (!force && cached && now - cached.at < LATEST_VERSION_CACHE_TTL_MS) {
    return cached;
  }

  let info = null;
  try {
    if (spec.type === 'github') {
      const repo = (process.platform !== 'win32' && spec.unixRepo) ? spec.unixRepo : spec.repo;
      info = await fetchGithubLatestTag(repo);
    } else if (spec.type === 'npm') {
      info = await fetchNpmLatestVersion(spec.pkg);
      if (!info && spec.fallbackPkg) {
        info = await fetchNpmLatestVersion(spec.fallbackPkg);
      }
    } else if (spec.type === 'pypi') {
      info = await fetchPypiLatestVersion(spec.pkg);
    }
  } catch {}

  if (info?.latestVersion) {
    const entry = {
      at: now,
      latestVersion: info.latestVersion,
      releaseUrl: info.releaseUrl || '',
      source: spec.type
    };
    latestSoftwareVersionCache.set(id, entry);
    return entry;
  }
  return cached || null;
}

export async function checkMachineSoftwareUpdates({ force = false } = {}) {
  const status = await detectMachineSoftwareStatus();
  const items = Array.isArray(status.items) ? status.items : [];

  const targetIds = Array.from(
    new Set(items.filter((i) => i.installed || i.id === 'basalt' || i.id === 'strata' || i.id === 'ollama' || i.id === 'magnitude').map((i) => i.id))
  );
  const upstreamEntries = await Promise.all(
    targetIds.map(async (id) => [id, await fetchLatestUpstreamInfo(id, { force }).catch(() => null)])
  );
  const upstreamMap = new Map(upstreamEntries);

  let updatableCount = 0;
  let checkedCount = 0;

  const annotated = items.map((item) => {
    const up = upstreamMap.get(item.id) || null;
    const latestVersion = up?.latestVersion || '';
    const installed = Boolean(item.installed);
    const curVersion = item.version || '';
    const canAutoUpdate = !NON_AUTO_UPDATE_IDS.has(item.id) && !item.id.startsWith('android-');
    let updateAvailable = false;
    let updateStatus = installed ? 'unknown' : 'not-installed';

    if (installed && latestVersion) {
      checkedCount += 1;
      if (curVersion) {
        const cmp = compareSoftwareVersions(curVersion, latestVersion);
        if (cmp !== null && cmp < 0) {
          updateAvailable = true;
          updateStatus = 'update-available';
          updatableCount += 1;
        } else if (cmp !== null) {
          updateStatus = 'up-to-date';
        }
      }
    }

    return {
      ...item,
      latestVersion,
      releaseUrl: up?.releaseUrl || '',
      updateAvailable,
      updateStatus,
      canAutoUpdate
    };
  });

  return {
    ...status,
    ok: true,
    checkedAt: new Date().toISOString(),
    checkedCount,
    updatableCount,
    items: annotated
  };
}

export async function updateMachineSoftware({ id = 'all-updates', sudoPassword = '', updateAllInstalled = false } = {}) {
  const pkgId = String(id || 'all-updates').trim().toLowerCase();
  if (pkgId === 'all-updates') {
    const check = await checkMachineSoftwareUpdates({ force: true });
    const targets = (check.items || []).filter(
      (i) => i.installed && i.canAutoUpdate && (i.updateAvailable || (updateAllInstalled && UPSTREAM_SOFTWARE_SOURCES[i.id]))
    );
    if (targets.length === 0) {
      return {
        ok: true,
        updated: [],
        failed: [],
        status: check,
        message: 'Tất cả phần mềm đã cài trên máy đều đang ở phiên bản mới nhất!'
      };
    }

    const updated = [];
    const failed = [];
    for (const item of targets) {
      latestSoftwareVersionCache.delete(item.id);
      try {
        const out = await installMachineSoftware({ id: item.id, sudoPassword, forceUpdate: true });
        if (out?.needsSudoPassword) {
          return { ok: false, needsSudoPassword: true, error: out.error, updated, failed };
        }
        if (out?.ok === false) {
          failed.push({ id: item.id, name: item.name, error: out.error || out.message || 'Cập nhật thất bại' });
        } else {
          updated.push({
            id: item.id,
            name: item.name,
            fromVersion: item.version || '',
            toVersion: out?.version || item.latestVersion || '',
            message: out?.message || 'Đã cập nhật'
          });
        }
      } catch (err) {
        failed.push({ id: item.id, name: item.name, error: err.message });
      }
    }

    const afterStatus = await checkMachineSoftwareUpdates({ force: true }).catch(() => check);
    const okCount = updated.length;
    const summary = failed.length === 0
      ? `Đã cập nhật xong ${okCount}/${targets.length} phần mềm lên bản mới nhất!`
      : `Đã cập nhật ${okCount}/${targets.length} phần mềm (${failed.length} lỗi: ${failed.map((f) => f.name).join(', ')}).`;
    return {
      ok: failed.length === 0 || okCount > 0,
      updated,
      failed,
      status: afterStatus,
      message: summary
    };
  }

  latestSoftwareVersionCache.delete(pkgId);
  reportMachineSoftwareProgress(pkgId, {
    status: 'installing',
    percent: 15,
    stage: 'Đang cập nhật phần mềm...'
  });
  const out = await installMachineSoftware({ id: pkgId, sudoPassword, forceUpdate: true });
  if (out?.needsSudoPassword || out?.ok === false) {
    return out;
  }
  reportMachineSoftwareProgress(pkgId, {
    status: 'installing',
    percent: 85,
    stage: 'Đang kiểm tra phiên bản sau cập nhật...'
  });
  const afterStatus = await checkMachineSoftwareUpdates({ force: true }).catch(() => null);
  const refreshedItem = afterStatus?.items?.find((i) => i.id === pkgId) || null;
  reportMachineSoftwareProgress(pkgId, {
    status: 'done',
    percent: 100,
    stage: 'Hoàn tất cập nhật!',
    message: out?.message || `Đã cập nhật ${pkgId} thành công!`
  });
  return {
    ...out,
    ok: true,
    id: pkgId,
    version: refreshedItem?.version || out?.version || '',
    status: afterStatus,
    message: out?.message || `Đã cập nhật ${pkgId} thành công!`
  };
}

// =========================================================
// Auto-Login on Boot + Auto-Start TunLink
// =========================================================
function detectLinuxDisplayManager() {
  if (fs.existsSync('/etc/gdm3/custom.conf')) return { name: 'gdm3', path: '/etc/gdm3/custom.conf' };
  if (fs.existsSync('/etc/gdm/custom.conf')) return { name: 'gdm', path: '/etc/gdm/custom.conf' };
  if (fs.existsSync('/etc/lightdm')) return { name: 'lightdm', path: '/etc/lightdm/lightdm.conf.d/50-tunlink-autologin.conf' };
  if (fs.existsSync('/etc/sddm.conf') || fs.existsSync('/etc/sddm.conf.d')) {
    return { name: 'sddm', path: '/etc/sddm.conf.d/tunlink-autologin.conf' };
  }
  return { name: 'unknown', path: '' };
}

export function buildGdmAutologinConfig(existingContent, { enabled, username }) {
  const lines = String(existingContent || '').split(/\r?\n/);
  const out = [];
  let inDaemon = false;
  let sawDaemon = false;
  let wroteEnable = false;
  let wroteUser = false;

  const flushKeys = () => {
    if (!wroteEnable) {
      out.push(`AutomaticLoginEnable=${enabled ? 'true' : 'false'}`);
      wroteEnable = true;
    }
    if (enabled && username && !wroteUser) {
      out.push(`AutomaticLogin=${username}`);
      wroteUser = true;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.+\]$/.test(trimmed)) {
      if (inDaemon) flushKeys();
      inDaemon = trimmed.toLowerCase() === '[daemon]';
      if (inDaemon) sawDaemon = true;
      out.push(line);
      continue;
    }
    if (inDaemon) {
      if (/^#?\s*AutomaticLoginEnable\s*=/i.test(trimmed)) {
        if (!wroteEnable) {
          out.push(`AutomaticLoginEnable=${enabled ? 'true' : 'false'}`);
          wroteEnable = true;
        }
        continue;
      }
      if (/^#?\s*AutomaticLogin\s*=/i.test(trimmed)) {
        if (enabled && username && !wroteUser) {
          out.push(`AutomaticLogin=${username}`);
          wroteUser = true;
        }
        continue;
      }
    }
    out.push(line);
  }

  if (inDaemon) flushKeys();
  if (!sawDaemon) {
    if (out.length && out[out.length - 1] !== '') out.push('');
    out.push('[daemon]');
    out.push(`AutomaticLoginEnable=${enabled ? 'true' : 'false'}`);
    if (enabled && username) out.push(`AutomaticLogin=${username}`);
  }
  return out.join('\n').replace(/\n*$/, '\n');
}

export async function getAutoLoginStatus() {
  const platform = normalizePlatform(process.platform);
  const autoStart = await detectTunLinkAutoStart();
  const currentUser = getOsUsername() || '';
  const savedCred = getSavedOsCredentialsStatus();

  if (platform === 'win32') {
    let enabled = false;
    let username = currentUser || savedCred.username || '';
    let domain = savedCred.domain || os.hostname();
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          "$k = Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon' -ErrorAction SilentlyContinue; @{ auto = [string]$k.AutoAdminLogon; user = [string]$k.DefaultUserName; domain = [string]$k.DefaultDomainName } | ConvertTo-Json -Compress"
        ],
        { timeout: 4000, windowsHide: true }
      );
      const parsed = JSON.parse(String(stdout || '{}').trim() || '{}');
      enabled = parsed.auto === '1';
      if (parsed.user) username = parsed.user;
      if (parsed.domain) domain = parsed.domain;
    } catch {}

    return {
      ok: true,
      supported: true,
      platform,
      osLabel: 'Windows',
      enabled,
      username,
      domain,
      currentUser,
      tunlinkAutoStart: autoStart.installed,
      autoStartDetail: autoStart.detail,
      hasSavedPassword: savedCred.hasSavedPassword,
      savedUsername: savedCred.username,
      savedAt: savedCred.savedAt
    };
  }

  if (platform === 'linux') {
    const dm = detectLinuxDisplayManager();
    let enabled = false;
    let username = currentUser || savedCred.username || '';
    try {
      if ((dm.name === 'gdm3' || dm.name === 'gdm') && fs.existsSync(dm.path)) {
        const raw = fs.readFileSync(dm.path, 'utf8');
        const enMatch = raw.match(/^\s*AutomaticLoginEnable\s*=\s*(true|1)/im);
        const userMatch = raw.match(/^\s*AutomaticLogin\s*=\s*([^\s#]+)/im);
        enabled = Boolean(enMatch && userMatch);
        if (userMatch) username = userMatch[1].trim();
      } else if (dm.name === 'lightdm') {
        const paths = [dm.path, '/etc/lightdm/lightdm.conf'];
        for (const p of paths) {
          if (!fs.existsSync(p)) continue;
          const raw = fs.readFileSync(p, 'utf8');
          const m = raw.match(/^\s*autologin-user\s*=\s*([^\s#]+)/im);
          if (m && m[1]) {
            enabled = true;
            username = m[1].trim();
            break;
          }
        }
      } else if (dm.name === 'sddm' && fs.existsSync(dm.path)) {
        const raw = fs.readFileSync(dm.path, 'utf8');
        const m = raw.match(/^\s*User\s*=\s*([^\s#]+)/im);
        if (m && m[1]) {
          enabled = true;
          username = m[1].trim();
        }
      }
    } catch {}

    const extras = await detectLinuxAutoLoginExtras(username || currentUser);

    return {
      ok: true,
      supported: dm.name !== 'unknown',
      platform,
      osLabel: 'Ubuntu / Linux',
      displayManager: dm.name,
      enabled,
      username,
      currentUser,
      tunlinkAutoStart: autoStart.installed,
      autoStartDetail: autoStart.detail,
      lingerEnabled: extras.lingerEnabled,
      screenLockDisabled: extras.screenLockDisabled,
      hasSavedPassword: savedCred.hasSavedPassword,
      savedUsername: savedCred.username,
      savedAt: savedCred.savedAt
    };
  }

  return {
    ok: true,
    supported: false,
    platform,
    osLabel: getPlatformDisplayLabel(platform),
    enabled: false,
    username: currentUser || savedCred.username || '',
    currentUser,
    tunlinkAutoStart: autoStart.installed,
    autoStartDetail: autoStart.detail,
    hasSavedPassword: savedCred.hasSavedPassword,
    savedUsername: savedCred.username,
    savedAt: savedCred.savedAt,
    note: platform === 'darwin'
      ? 'Trên macOS, bật Tự động đăng nhập trong System Settings → Users & Groups (yêu cầu tắt FileVault). TunLink vẫn có thể bật LaunchAgent Auto-Start.'
      : 'Thiết bị này không hỗ trợ cấu hình Auto-Login Desktop.'
  };
}

function sanitizeOsUsername(raw) {
  const u = String(raw || '').trim();
  if (!u || /[\r\n\0"'`$;|&<>]/.test(u) || u.length > 128) {
    throw new Error('Tên đăng nhập hệ điều hành (Username) không hợp lệ.');
  }
  return u;
}

export async function configureAutoLogin({ enabled = true, username = '', password = '', domain = '', sudoPassword = '', savePassword = true } = {}) {
  const enableFlag = Boolean(enabled);
  const platform = normalizePlatform(process.platform);
  const savedCred = getSavedOsCredentials();
  const effectivePass = String(password ?? '') || (savedCred?.password || '');
  const effectiveSudo = String(sudoPassword || password || '') || getEffectiveSudoPassword('').password;
  const effectiveUser = String(username || '').trim() || savedCred?.username || getOsUsername() || '';
  const effectiveDomain = String(domain || '').trim() || savedCred?.domain || '';

  if (platform === 'win32') {
    if (enableFlag) {
      const cleanUser = sanitizeOsUsername(effectiveUser);
      const cleanPass = String(effectivePass ?? '');
      if (!cleanPass) {
        throw new Error('Vui lòng nhập mật khẩu đăng nhập Windows của máy đích để thiết lập Tự động đăng nhập.');
      }
      const cleanDomain = String(effectiveDomain || os.hostname() || '').trim().replace(/[\r\n\0]/g, '');
      const vbsPath = path.join(ROOT_DIR, 'Start-TunLink-Silent.vbs').replace(/'/g, "''");
      const rootEsc = ROOT_DIR.replace(/'/g, "''");

      const ps = `
$sec = Get-Content -Path $__SecFile -Raw -Encoding UTF8 | ConvertFrom-Json
$wl = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon'
Set-ItemProperty -Path $wl -Name 'AutoAdminLogon' -Value '1' -Type String
Set-ItemProperty -Path $wl -Name 'DefaultUserName' -Value ([string]$sec.username) -Type String
Set-ItemProperty -Path $wl -Name 'DefaultPassword' -Value ([string]$sec.password) -Type String
if ($sec.domain) {
  Set-ItemProperty -Path $wl -Name 'DefaultDomainName' -Value ([string]$sec.domain) -Type String
}
Remove-ItemProperty -Path $wl -Name 'AutoLogonCount' -ErrorAction SilentlyContinue
$pl = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\PasswordLess\\Device'
if (Test-Path $pl) {
  Set-ItemProperty -Path $pl -Name 'DevicePasswordLessBuildVersion' -Value 0 -Type DWord -ErrorAction SilentlyContinue
}
$taskUser = if ($sec.username -match '\\\\|@') { $env:USERNAME } else { [string]$sec.username }
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '"${vbsPath}"' -WorkingDirectory '${rootEsc}'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $taskUser
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType Interactive -RunLevel Highest
try {
  Register-ScheduledTask -TaskName 'TunLink' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
} catch {
  $principalFallback = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
  $triggerFallback = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  Register-ScheduledTask -TaskName 'TunLink' -Action $action -Trigger $triggerFallback -Settings $settings -Principal $principalFallback -Force | Out-Null
}
New-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name 'TunLink' -Value ('wscript.exe "${vbsPath}"') -PropertyType String -Force | Out-Null
netsh advfirewall firewall delete rule name="TunLink HTTP (LAN)" 2>$null | Out-Null
netsh advfirewall firewall delete rule name="TunLink Discovery (LAN)" 2>$null | Out-Null
netsh advfirewall firewall add rule name="TunLink HTTP (LAN)" dir=in action=allow protocol=TCP localport=48788 profile=private,public | Out-Null
netsh advfirewall firewall add rule name="TunLink Discovery (LAN)" dir=in action=allow protocol=UDP localport=48787 profile=private,public | Out-Null
`;
      await runWindowsPowerShell(ps, {
        requireAdmin: true,
        timeoutMs: 60000,
        secretPayload: { username: cleanUser, password: cleanPass, domain: cleanDomain }
      });

      if (savePassword !== false && cleanPass) {
        saveOsCredentials({ username: cleanUser, password: cleanPass, domain: cleanDomain });
      }

      const status = await getAutoLoginStatus();
      return {
        ok: true,
        status,
        message: `Đã bật Tự động đăng nhập Windows (${cleanUser}) + Tự khởi chạy TunLink${savePassword !== false ? ' + Lưu mật khẩu điều khiển mã hóa' : ''}! Khi khởi động lại, máy sẽ tự vào thẳng màn hình Desktop và chạy TunLink.`
      };
    } else {
      const ps = `
$wl = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon'
Set-ItemProperty -Path $wl -Name 'AutoAdminLogon' -Value '0' -Type String
Remove-ItemProperty -Path $wl -Name 'DefaultPassword' -ErrorAction SilentlyContinue
`;
      await runWindowsPowerShell(ps, { requireAdmin: true, timeoutMs: 45000 });
      const status = await getAutoLoginStatus();
      return {
        ok: true,
        status,
        message: 'Đã tắt Tự động đăng nhập Windows và xóa mật khẩu lưu trong Winlogon!'
      };
    }
  }

  if (platform === 'linux') {
    const dm = detectLinuxDisplayManager();
    if (dm.name === 'unknown') {
      throw new Error('Không tìm thấy Display Manager hỗ trợ (GDM3 / LightDM / SDDM) trên máy Linux này.');
    }
    const cleanUser = enableFlag ? sanitizeOsUsername(effectiveUser) : '';
    const adminPass = effectiveSudo;

    if (dm.name === 'gdm3' || dm.name === 'gdm') {
      const existing = fs.existsSync(dm.path) ? fs.readFileSync(dm.path, 'utf8') : '';
      const updated = buildGdmAutologinConfig(existing, { enabled: enableFlag, username: cleanUser });
      const tmpConf = path.join(os.tmpdir(), `tunlink-gdm-${crypto.randomBytes(4).toString('hex')}.conf`);
      fs.writeFileSync(tmpConf, updated, 'utf8');
      try {
        const cmd = `if [ ! -f "${dm.path}.tunlink.bak" ] && [ -f "${dm.path}" ]; then cp "${dm.path}" "${dm.path}.tunlink.bak"; fi && cp "${tmpConf}" "${dm.path}" && chmod 644 "${dm.path}"`;
        const r = await runLinuxAdminShell(cmd, adminPass, 30000);
        if (!r.ok) return r;
      } finally {
        try { fs.unlinkSync(tmpConf); } catch {}
      }
    } else if (dm.name === 'lightdm') {
      if (enableFlag) {
        const tmpConf = path.join(os.tmpdir(), `tunlink-ldm-${crypto.randomBytes(4).toString('hex')}.conf`);
        fs.writeFileSync(tmpConf, `[Seat:*]\nautologin-user=${cleanUser}\nautologin-user-timeout=0\n`, 'utf8');
        try {
          const r = await runLinuxAdminShell(`mkdir -p /etc/lightdm/lightdm.conf.d && cp "${tmpConf}" "${dm.path}" && chmod 644 "${dm.path}"`, adminPass, 30000);
          if (!r.ok) return r;
        } finally {
          try { fs.unlinkSync(tmpConf); } catch {}
        }
      } else {
        const r = await runLinuxAdminShell(`rm -f "${dm.path}"`, adminPass, 20000);
        if (!r.ok) return r;
      }
    } else if (dm.name === 'sddm') {
      if (enableFlag) {
        const tmpConf = path.join(os.tmpdir(), `tunlink-sddm-${crypto.randomBytes(4).toString('hex')}.conf`);
        fs.writeFileSync(tmpConf, `[Autologin]\nUser=${cleanUser}\n`, 'utf8');
        try {
          const r = await runLinuxAdminShell(`mkdir -p /etc/sddm.conf.d && cp "${tmpConf}" "${dm.path}" && chmod 644 "${dm.path}"`, adminPass, 30000);
          if (!r.ok) return r;
        } finally {
          try { fs.unlinkSync(tmpConf); } catch {}
        }
      } else {
        const r = await runLinuxAdminShell(`rm -f "${dm.path}"`, adminPass, 20000);
        if (!r.ok) return r;
      }
    }

    if (enableFlag) {
      await setupTunLinkAutoStartLocally({ sudoPassword: adminPass });
      await disableLinuxScreenAutoLock().catch(() => {});
      if (savePassword !== false && effectivePass) {
        saveOsCredentials({ username: cleanUser, password: effectivePass, domain: '' });
      }
    }
    const status = await getAutoLoginStatus();
    return {
      ok: true,
      status,
      message: enableFlag
        ? `Đã bật Tự động đăng nhập Ubuntu (${dm.name}, user: ${cleanUser}) + Tự khởi chạy TunLink + Tắt tự khóa màn hình${savePassword !== false && effectivePass ? ' + Lưu mật khẩu Sudo mã hóa' : ''}!`
        : `Đã tắt Tự động đăng nhập trên Ubuntu (${dm.name})!`
    };
  }

  if (platform === 'darwin') {
    await setupTunLinkAutoStartLocally();
    if (enableFlag && savePassword !== false && effectivePass) {
      saveOsCredentials({ username: sanitizeOsUsername(effectiveUser), password: effectivePass, domain: '' });
    }
    const status = await getAutoLoginStatus();
    return {
      ok: true,
      status,
      message: 'Đã cài đặt TunLink tự khởi chạy (LaunchAgent). Trên macOS, vui lòng bật thêm Automatic Login trong System Settings → Users & Groups.'
    };
  }

  throw new Error(`Hệ điều hành ${platform} không hỗ trợ cấu hình Auto-Login Desktop.`);
}

/**
 * Save, validate, or clear encrypted OS/Admin credentials on this machine.
 */
export async function configureSavedOsCredentials({
  action = 'save',
  username = '',
  password = '',
  domain = '',
  enableAutoLogin = false,
  disableScreenLock = true
} = {}) {
  const act = String(action || 'save').toLowerCase().trim();
  const platform = normalizePlatform(process.platform);

  if (act === 'clear') {
    clearSavedOsCredentials();
    return {
      ok: true,
      status: await getAutoLoginStatus(),
      message: 'Đã xóa mật khẩu điều khiển đã lưu trên máy này.'
    };
  }

  const cleanPass = String(password ?? '');
  if (!cleanPass) {
    return {
      ok: false,
      error: 'Vui lòng nhập mật khẩu hệ điều hành để lưu.'
    };
  }
  const cleanUser = sanitizeOsUsername(username || getOsUsername() || '');

  if (platform === 'linux') {
    const check = await verifyLinuxSudoPassword(cleanPass);
    if (!check.ok) {
      return check;
    }
  }

  saveOsCredentials({
    username: cleanUser,
    password: cleanPass,
    domain: String(domain || '').trim()
  });

  if (platform === 'linux') {
    await setupTunLinkAutoStartLocally({ sudoPassword: cleanPass }).catch(() => {});
    if (disableScreenLock !== false) {
      await disableLinuxScreenAutoLock().catch(() => {});
    }
  }

  if (enableAutoLogin) {
    return configureAutoLogin({
      enabled: true,
      username: cleanUser,
      password: cleanPass,
      domain,
      sudoPassword: cleanPass,
      savePassword: true
    });
  }

  return {
    ok: true,
    status: await getAutoLoginStatus(),
    message: platform === 'linux'
      ? `Đã xác thực & lưu mật khẩu điều khiển (Admin/Sudo) mã hóa cho ${cleanUser}, bật Auto-Start/Linger và tắt tự khóa màn hình!`
      : `Đã lưu mật khẩu điều khiển mã hóa cho ${cleanUser} trên máy này!`
  };
}

export async function getSwarmReadinessReport() {
  const swStatus = await detectMachineSoftwareStatus().catch(() => ({ platform: normalizePlatform(process.platform), items: [] }));
  const platform = swStatus.platform || normalizePlatform(process.platform);
  const byId = new Map((swStatus.items || []).map((i) => [i.id, i]));

  const nodeVer = process.version || '';
  const items = [];

  items.push({
    id: 'nodejs',
    name: 'Node.js Runtime (20+)',
    category: 'required',
    installed: Boolean(nodeVer),
    detail: nodeVer ? `Đang chạy ${nodeVer}` : 'Chưa phát hiện Node.js'
  });

  if (platform === 'win32') {
    const pyPil = byId.get('python-pillow');
    const hasNativeFallback = true; // TunLink có fallback PowerShell .NET built-in trên Windows
    items.push({
      id: 'remote-screen',
      name: 'Remote Desktop Engine (Python + Pillow / .NET)',
      category: 'required',
      installed: Boolean(pyPil?.installed || hasNativeFallback),
      detail: pyPil?.installed
        ? 'Python 3 + Pillow tốc độ cao (60fps worker)'
        : 'Đang dùng Windows .NET fallback (khuyên cài thêm Python + Pillow để mượt hơn)',
      recommendedInstallId: pyPil?.installed ? '' : 'python-pillow'
    });
  } else if (platform === 'linux') {
    const tools = byId.get('remote-tools');
    items.push({
      id: 'remote-screen',
      name: 'Remote Desktop (scrot + xdotool)',
      category: 'required',
      installed: Boolean(tools?.installed),
      detail: tools?.installed ? 'Đã cài scrot / xdotool / python3-pil' : (tools?.detail || 'Thiếu scrot / xdotool cho Remote Web'),
      recommendedInstallId: tools?.installed ? '' : 'remote-tools'
    });
  } else {
    items.push({
      id: 'remote-screen',
      name: 'Remote Desktop Engine',
      category: 'required',
      installed: true,
      detail: 'Sẵn sàng'
    });
  }

  for (const recId of ['git', 'cloudflared', 'ollama', 'rustdesk', 'tailscale']) {
    const found = byId.get(recId);
    if (!found) continue;
    items.push({
      id: found.id,
      name: found.name,
      category: 'recommended',
      installed: Boolean(found.installed),
      detail: found.detail || (found.installed ? 'Đã cài đặt' : 'Chưa cài'),
      recommendedInstallId: found.installed ? '' : found.id
    });
  }

  const requiredItems = items.filter((i) => i.category === 'required');
  const recommendedItems = items.filter((i) => i.category === 'recommended');
  const missingRequired = requiredItems.filter((i) => !i.installed).map((i) => i.id);
  const missingRecommended = recommendedItems.filter((i) => !i.installed).map((i) => i.id);

  return {
    ok: true,
    platform,
    ready: missingRequired.length === 0,
    requiredInstalled: requiredItems.length - missingRequired.length,
    requiredTotal: requiredItems.length,
    recommendedInstalled: recommendedItems.length - missingRecommended.length,
    recommendedTotal: recommendedItems.length,
    missingRequired,
    missingRecommended,
    items,
    checkedAt: new Date().toISOString()
  };
}
