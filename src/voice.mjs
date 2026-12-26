import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getEnhancedEnv } from './ai-models.mjs';

const execFileAsync = promisify(execFile);

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_TTS_CHARS = 4000;
const TTS_CACHE_MAX_ITEMS = 40;
const TTS_CACHE_TTL_MS = 5 * 60 * 1000;
const TTS_CACHE_MAX_BYTES = 512 * 1024;
const TTS_CACHE = new Map();

export class VoiceEngineError extends Error {
  constructor(message, { statusCode = 500, code = 'VOICE_ERROR', details = null } = {}) {
    super(message);
    this.name = 'VoiceEngineError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function normalizeAudioMime(rawMime) {
  const base = String(rawMime || 'audio/webm')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const map = {
    'audio/webm': { mime: 'audio/webm', ext: 'webm' },
    'video/webm': { mime: 'audio/webm', ext: 'webm' },
    'audio/ogg': { mime: 'audio/ogg', ext: 'ogg' },
    'audio/opus': { mime: 'audio/ogg', ext: 'ogg' },
    'audio/mp4': { mime: 'audio/mp4', ext: 'm4a' },
    'audio/x-m4a': { mime: 'audio/mp4', ext: 'm4a' },
    'audio/m4a': { mime: 'audio/mp4', ext: 'm4a' },
    'audio/mpeg': { mime: 'audio/mpeg', ext: 'mp3' },
    'audio/mp3': { mime: 'audio/mpeg', ext: 'mp3' },
    'audio/wav': { mime: 'audio/wav', ext: 'wav' },
    'audio/x-wav': { mime: 'audio/wav', ext: 'wav' },
    'audio/wave': { mime: 'audio/wav', ext: 'wav' },
    'audio/flac': { mime: 'audio/flac', ext: 'flac' }
  };
  return map[base] || { mime: 'audio/webm', ext: 'webm' };
}

export function normalizeVoiceLang(rawLang) {
  const clean = String(rawLang || 'vi-VN').trim();
  if (/^en/i.test(clean)) return { bcp47: 'en-US', iso2: 'en', label: 'English' };
  return { bcp47: 'vi-VN', iso2: 'vi', label: 'Vietnamese' };
}

export function cleanTextForSpeech(raw) {
  let out = String(raw || '');
  if (!out.trim()) return '';

  // Silently omit fenced code blocks so raw code/commands aren't read aloud
  out = out.replace(/```[\s\S]*?```/g, '\n');

  // Silently drop ASCII file/directory trees and standalone shell command lines
  out = out
    .replace(/^\s*(?:[│├└┌┐┘┤┬┴┼─|+\s]*[├└]──|│\s{2,}).*$/gm, '')
    .replace(/^\s*(?:\$\s+)?(?:git|npm|npx|node|curl|wget|sudo|systemctl|docker|docker-compose|python3?|pip3?|bash|sh|chmod|chown|mkdir|rm|cp|mv|ls|cat|grep|rg|sed|awk|tail|head|cd|export|adb|gradle|\.\/gradlew)\s+.*$/gim, '');

  // Preserve alt/link labels from markdown images & links, then drop bare URLs
  out = out
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\b(?:https?|file):\/\/\S+/gi, '');

  // Strip UUIDs and long hex hashes/tokens
  out = out
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\b[0-9a-f]{16,}\b/gi, '');

  // Shorten deep filesystem paths to their leaf filename
  out = out
    .replace(/(?:\/[\w.-]+){3,}\/([\w.-]+)/g, '$1')
    .replace(/(?:[A-Za-z]:)?(?:\\[\w.-]+){3,}\\([\w.-]+)/g, '$1');

  // Remove markdown table separator rows and soften cell pipes
  out = out
    .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-*:?\s*$/gm, '')
    .replace(/\|/g, ', ');

  // Normalize headings and list bullets into punctuated lines for natural pauses
  out = out
    .split(/\r?\n/)
    .map((line) => {
      let trimmed = line.trim();
      if (!trimmed) return '';
      trimmed = trimmed.replace(/^#{1,6}\s+/, '');
      trimmed = trimmed.replace(/^(?:[-*•+]|\d+[.)])\s+/, '');
      trimmed = trimmed.replace(/^>\s+/, '');
      trimmed = trimmed.trim();
      // Drop dangling labels left behind after removing code/command blocks
      if (/^(?:🧪\s*)?(?:kiểm tra|lệnh chạy|command|cấu trúc file|thư mục)\s*:?\s*$/i.test(trimmed)) return '';
      if (!trimmed) return '';
      if (!/[.!?:;。！？…]$/.test(trimmed)) trimmed += '.';
      return trimmed;
    })
    .filter(Boolean)
    .join(' ');

  // Unwrap inline code and markdown emphasis without adding space before punctuation
  out = out
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/[*_~#>]/g, '');

  // Strip emojis and pictographs
  out = out.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');

  // Vietnamese prosody / unit normalization
  out = out
    .replace(/<->|↔/g, ' qua lại ')
    .replace(/=>|->|→/g, ' sang ')
    .replace(/>=/g, ' lớn hơn hoặc bằng ')
    .replace(/<=/g, ' nhỏ hơn hoặc bằng ')
    .replace(/(\d+(?:[.,]\d+)?)\s*%/g, '$1 phần trăm')
    .replace(/(\d+(?:[.,]\d+)?)\s*°\s*C\b/gi, '$1 độ C')
    .replace(/\b24\/7\b/g, '24 trên 7')
    .replace(/\b1[- ]click\b/gi, 'một chạm')
    .replace(/\bv(\d+)\.(\d+)\.(\d+)\b/gi, 'phiên bản $1 chấm $2 chấm $3')
    .replace(/(\d+(?:[.,]\d+)?)\s*ms\b/gi, '$1 mili giây')
    .replace(/(\d+(?:[.,]\d+)?)(KB|MB|GB|TB|Hz|MHz|GHz|fps)\b/gi, '$1 $2');

  // Tidy whitespace and punctuation spacing
  out = out
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/,\s*\./g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/([,.!?;:])\s*\1+/g, '$1')
    .trim();

  return out.slice(0, MAX_TTS_CHARS);
}

export function splitTtsSentences(cleanText, maxChars = 180) {
  const limit = Math.max(40, Number(maxChars) || 180);
  const text = String(cleanText || '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  if (text.length <= limit) return [text];

  const splitAtBoundary = (segment) => {
    const out = [];
    let rest = segment.trim();
    while (rest.length > limit) {
      let cut = -1;
      for (const sep of ['; ', ': ', ', ']) {
        const idx = rest.lastIndexOf(sep, limit);
        if (idx >= Math.floor(limit * 0.35)) {
          cut = idx + 1;
          break;
        }
      }
      if (cut === -1) {
        const sp = rest.lastIndexOf(' ', limit);
        cut = sp >= Math.floor(limit * 0.3) ? sp : limit;
      }
      const head = rest.slice(0, cut).trim();
      if (head) out.push(head);
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  };

  const sentences = text.split(/(?<=[.!?。！？…])\s+/).filter(Boolean);
  const chunks = [];
  let current = '';
  for (const s of sentences) {
    if (s.length > limit) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(...splitAtBoundary(s));
      continue;
    }
    if (!current) {
      current = s;
    } else if (current.length + 1 + s.length <= limit) {
      current = `${current} ${s}`;
    } else {
      chunks.push(current);
      current = s;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

const VI_DIACRITICS_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

const VI_UNACCENTED_WORDS = new Set([
  'anh', 'em', 'ban', 'con', 'cho', 'co', 'da', 'de', 'do', 'la', 'lam', 'len', 'may', 'minh',
  'moi', 'nam', 'nay', 'nen', 'noi', 'no', 'ong', 'qua', 'ra', 'rat', 'roi', 'sau', 'se', 'so',
  'ta', 'tai', 'tam', 'tao', 'tat', 'ten', 'the', 'thi', 'thu', 'ti', 'tim', 'tin', 'to', 'toi',
  'tra', 'tu', 'va', 'van', 'vao', 've', 'vi', 'vo', 'voi', 'xa', 'xem', 'xin', 'xong', 'yeu',
  'hay', 'hai', 'ba', 'bon', 'bay', 'chin', 'muoi', 'ngay', 'dem', 'nha', 'nguoi', 'viec', 'viet',
  'hoi', 'nghe', 'thay', 'biet', 'muon', 'can', 'duoc', 'khong', 'chua', 'dang', 'tung', 'cua',
  'trong', 'ngoai', 'tren', 'duoi', 'truoc', 'giua', 'ben', 'canh', 'gan', 'lon', 'nho', 'cao',
  'thap', 'dai', 'ngan', 'nhanh', 'cham', 'cu', 'tot', 'xau', 'dung', 'sai', 'dep', 'kho',
  'nhieu', 'it', 'ca', 'mot', 'nhung', 'cac', 'kia', 'day', 'gi', 'sao', 'dau', 'nao', 'ai',
  'chao', 'vui', 'buon', 'hon', 'nhat', 'nhu', 'ma', 'cung', 'deu', 'het', 'luon', 'nua'
]);

const EN_KNOWN_WORDS = new Set([
  'code', 'mode', 'node', 'chat', 'voice', 'easy', 'mute', 'save', 'load', 'copy', 'paste',
  'auto', 'menu', 'home', 'page', 'name', 'path', 'type', 'line', 'data', 'time', 'date',
  'rate', 'base', 'core', 'tree', 'view', 'open', 'live', 'hide', 'show', 'done', 'note',
  'repo', 'main', 'push', 'pull', 'port', 'host', 'root', 'user', 'role', 'icon', 'link',
  'card', 'item', 'list', 'form', 'play', 'stop', 'next', 'back', 'edit', 'undo', 'redo',
  'dark', 'more', 'less', 'true', 'null', 'none', 'ping', 'sync', 'pipe', 'step', 'plan',
  'task', 'team', 'tool', 'app', 'web', 'mac', 'ios', 'git', 'npm', 'env', 'log', 'bug',
  'fix', 'tag', 'tab', 'key', 'bot', 'dev', 'ops', 'pro', 'max', 'min', 'new', 'old', 'top',
  'end', 'run', 'set', 'get', 'put', 'add', 'del', 'win', 'hub', 'antigravity', 'tunlink',
  'github', 'android', 'ubuntu', 'linux', 'macos', 'chrome', 'gemini', 'claude', 'openai',
  'ollama', 'python', 'docker', 'react', 'vue', 'vite', 'rust', 'java', 'bash', 'curl',
  'grep', 'sudo', 'audio', 'video', 'image', 'media', 'email', 'gmail', 'drive', 'cloud',
  'local', 'debug', 'error', 'cache', 'token', 'proxy', 'merge', 'patch', 'stage', 'clean',
  'reset', 'clone', 'fetch', 'check', 'watch', 'start', 'pause', 'close', 'clear', 'click',
  'hover', 'focus', 'input', 'label', 'badge', 'popup', 'modal', 'panel', 'theme', 'style',
  'color', 'speed', 'pitch', 'model', 'agent', 'swarm', 'queue', 'retry', 'limit', 'quota',
  'admin', 'login', 'guest', 'share', 'owner', 'group', 'scope', 'state', 'store', 'event',
  'route', 'query', 'param', 'value', 'index', 'array', 'table', 'chart', 'graph', 'frame',
  'layer', 'pixel', 'google', 'apple', 'microsoft', 'samsung', 'nvidia', 'intel', 'edge',
  'piper', 'whisper', 'groq', 'deepseek', 'qwen', 'llama', 'mistral', 'review', 'button',
  'update', 'backup', 'commit', 'branch', 'deploy', 'server', 'client', 'script', 'plugin',
  'layout', 'header', 'footer', 'toggle', 'search', 'filter', 'scroll', 'status', 'reload',
  'reboot', 'screen', 'remote', 'device', 'mobile', 'desktop', 'system', 'domain', 'tunnel',
  'memory', 'thread', 'stream', 'buffer', 'socket', 'format', 'output', 'folder', 'option',
  'action', 'helper', 'worker', 'module', 'import', 'export', 'return', 'string', 'number',
  'object', 'method', 'target', 'source', 'result', 'detail', 'change', 'create', 'delete',
  'remove', 'rename', 'switch', 'select', 'cancel', 'submit', 'accept', 'reject', 'active',
  'online', 'offline', 'prompt', 'answer', 'diff', 'full', 'file', 'files', 'request',
  'advanced', 'dashboard', 'cloudflare', 'tailscale', 'windows', 'browser', 'speech',
  'neural', 'natural', 'fallback', 'upgrade', 'version', 'build', 'release', 'tag',
  'endpoint', 'webhook', 'markdown', 'playlist', 'timeout', 'port', 'localhost', 'apk'
]);

const EN_BRIDGE_WORDS = new Set(['and', 'or', 'of', 'to', 'for', 'in', 'on', 'the', 'a', 'an', 'with', 'by', 'vs']);

function isEnglishWord(rawWord) {
  const core = String(rawWord || '').replace(/^[^A-Za-zÀ-ỹ]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
  if (!core || core.length < 2) return false;
  if (/^\d+$/.test(core)) return false;
  if (VI_DIACRITICS_RE.test(core)) return false;
  // Filename with extension (e.g. voice.mjs, chat.js) -> read as English/code token
  if (/^[a-z0-9_-]+\.(?:mjs|js|ts|tsx|jsx|json|css|html|py|rs|apk|sh|md)$/i.test(String(rawWord || '').trim())) {
    return true;
  }
  const low = core.toLowerCase();
  if (/^[A-Z]{2,6}$/.test(core)) return true; // API, URL, AI, UI, TTS, APK...
  if (VI_UNACCENTED_WORDS.has(low)) return false;
  if (/[A-Z].*[a-z].*[A-Z]|[a-z][A-Z]/.test(core)) return true; // TunLink, GitHub, EasyMode
  if (EN_KNOWN_WORDS.has(low)) return true;
  if (/[fjwz]/i.test(core)) return true;
  if (/[bdfjklqrsvwxz]$/i.test(core) || /[^n]g$/i.test(core)) return true;
  if (/^(?:bl|br|cl|cr|dr|fl|fr|gl|gr|pl|pr|sc|sh|sk|sl|sm|sn|sp|st|str|sw|tw|wr)/i.test(core)) return true;
  return false;
}

export function segmentBilingualTtsText(cleanText, baseLang = 'vi') {
  const text = String(cleanText || '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  const base = String(baseLang || 'vi').toLowerCase().startsWith('en') ? 'en' : 'vi';
  if (base === 'en') return [{ lang: 'en', text }];

  const rawTokens = text.split(/\s+/).filter(Boolean);
  const tokenLangs = rawTokens.map((tok) => {
    const bare = tok.replace(/^[^A-Za-zÀ-ỹ0-9]+|[^A-Za-zÀ-ỹ0-9]+$/g, '');
    if (!bare) return 'neutral';
    if (/^\d+(?:[.,:/-]\d+)*$/.test(bare)) return 'neutral';
    if (isEnglishWord(tok)) return 'en';
    if (EN_BRIDGE_WORDS.has(bare.toLowerCase())) return 'bridge';
    return 'vi';
  });

  // Resolve neutral/bridge tokens by surrounding language context
  for (let i = 0; i < tokenLangs.length; i++) {
    if (tokenLangs[i] === 'bridge') {
      const prevEn = i > 0 && tokenLangs[i - 1] === 'en';
      const nextEn = i + 1 < tokenLangs.length && tokenLangs[i + 1] === 'en';
      tokenLangs[i] = (prevEn && nextEn) ? 'en' : 'vi';
    } else if (tokenLangs[i] === 'neutral') {
      tokenLangs[i] = (i > 0 && tokenLangs[i - 1] === 'en') ? 'en' : 'vi';
    }
  }

  const segments = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    const lang = tokenLangs[i] === 'en' ? 'en' : 'vi';
    const last = segments[segments.length - 1];
    if (last && last.lang === lang) {
      last.text += ` ${tok}`;
    } else {
      segments.push({ lang, text: tok });
    }
  }
  return segments;
}

let cachedLocalVoiceTools = null;
let cachedLocalVoiceAt = 0;

async function commandCheck(bin, args = ['--version'], timeout = 2500, env = getEnhancedEnv()) {
  try {
    await execFileAsync(bin, args, { timeout, windowsHide: true, env });
    return true;
  } catch {
    return false;
  }
}

export function getVoiceVenvEnv(pythonBin = '', baseEnv = null) {
  const env = baseEnv ? { ...baseEnv } : { ...getEnhancedEnv() };
  const candidateRoots = [];
  const cleanPy = String(pythonBin || '').trim();
  if (cleanPy && (cleanPy.includes('/') || cleanPy.includes('\\'))) {
    candidateRoots.push(path.dirname(path.dirname(cleanPy)));
  }
  const defaultVenv = getVoiceVenvPaths().venvDir;
  if (defaultVenv && !candidateRoots.includes(defaultVenv)) {
    candidateRoots.push(defaultVenv);
  }

  const libDirs = [];
  for (const rootDir of candidateRoots) {
    if (!rootDir) continue;
    const libBase = process.platform === 'win32'
      ? path.win32.join(rootDir, 'Lib', 'site-packages', 'nvidia')
      : path.posix.join(rootDir, 'lib');
    if (!fs.existsSync(libBase)) continue;
    if (process.platform === 'win32') {
      for (const pkg of ['cublas', 'cudnn', 'cuda_nvrtc']) {
        const d = path.win32.join(libBase, pkg, 'bin');
        if (fs.existsSync(d) && !libDirs.includes(d)) libDirs.push(d);
      }
      continue;
    }
    let pyDirs = [];
    try {
      pyDirs = fs.readdirSync(libBase).filter((n) => n.startsWith('python'));
    } catch {
      pyDirs = [];
    }
    for (const pyVer of pyDirs) {
      for (const pkg of ['cublas', 'cudnn', 'cuda_nvrtc']) {
        const d = path.posix.join(libBase, pyVer, 'site-packages', 'nvidia', pkg, 'lib');
        if (fs.existsSync(d) && !libDirs.includes(d)) libDirs.push(d);
      }
    }
  }

  if (libDirs.length > 0) {
    const key = process.platform === 'win32' ? 'PATH' : 'LD_LIBRARY_PATH';
    const sep = process.platform === 'win32' ? ';' : ':';
    const existing = String(env[key] || '')
      .split(sep)
      .map((s) => s.trim())
      .filter(Boolean);
    const merged = [...libDirs, ...existing.filter((d) => !libDirs.includes(d))];
    env[key] = merged.join(sep);
  }
  return env;
}

export function getVoiceVenvPaths({
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env
} = {}) {
  const cleanHome = String(homeDir || os.homedir() || '.');
  if (platform === 'win32') {
    const localApp = env?.LOCALAPPDATA || path.win32.join(cleanHome, 'AppData', 'Local');
    const venvDir = path.win32.join(localApp, 'TunLink', 'voice-venv');
    return {
      venvDir,
      pythonCandidates: [
        path.win32.join(venvDir, 'Scripts', 'python.exe'),
        'python',
        'py'
      ],
      edgeTtsCandidates: [
        path.win32.join(venvDir, 'Scripts', 'edge-tts.exe'),
        'edge-tts'
      ]
    };
  }
  const venvDir = path.posix.join(cleanHome, '.local', 'share', 'tunlink-voice', 'venv');
  return {
    venvDir,
    pythonCandidates: [
      path.posix.join(venvDir, 'bin', 'python'),
      path.posix.join(venvDir, 'bin', 'python3'),
      'python3',
      'python'
    ],
    edgeTtsCandidates: [
      path.posix.join(venvDir, 'bin', 'edge-tts'),
      'edge-tts'
    ]
  };
}

export async function detectLocalVoiceTools({ force = false, customPaths = null } = {}) {
  const now = Date.now();
  if (!force && !customPaths && cachedLocalVoiceTools && now - cachedLocalVoiceAt < 60_000) {
    return cachedLocalVoiceTools;
  }
  const paths = customPaths || getVoiceVenvPaths();
  const pyList = Array.isArray(paths.pythonCandidates) ? paths.pythonCandidates : ['python3'];
  const edgeList = Array.isArray(paths.edgeTtsCandidates) ? paths.edgeTtsCandidates : ['edge-tts'];

  let pythonBin = null;
  let hasFasterWhisper = false;
  for (const py of pyList) {
    if (!py) continue;
    // Skip checking non-existent absolute paths to avoid slow spawns
    if (path.isAbsolute(py) && !fs.existsSync(py)) continue;
    if (await commandCheck(py, ['-c', 'import faster_whisper'], 4000)) {
      pythonBin = py;
      hasFasterWhisper = true;
      break;
    }
  }

  let edgeTtsBin = null;
  let edgeTtsUseModule = false;
  let hasEdgeTts = false;
  for (const bin of edgeList) {
    if (!bin) continue;
    if (path.isAbsolute(bin) && !fs.existsSync(bin)) continue;
    if (await commandCheck(bin, ['--version'], 3500)) {
      edgeTtsBin = bin;
      hasEdgeTts = true;
      break;
    }
  }
  if (!hasEdgeTts) {
    const pyCheckList = pythonBin ? [pythonBin, ...pyList.filter((p) => p !== pythonBin)] : pyList;
    for (const py of pyCheckList) {
      if (!py) continue;
      if (path.isAbsolute(py) && !fs.existsSync(py)) continue;
      if (await commandCheck(py, ['-m', 'edge_tts', '--version'], 3500)) {
        pythonBin = pythonBin || py;
        edgeTtsUseModule = true;
        hasEdgeTts = true;
        break;
      }
    }
  }

  const [hasWhisperCli, hasPiper, hasEspeakNg] = await Promise.all([
    commandCheck('whisper', ['--help']),
    commandCheck('piper', ['--help']),
    commandCheck('espeak-ng', ['--version'])
  ]);
  let piperModelPath = null;
  if (hasPiper) {
    const envModel = String(process.env.TUNLINK_PIPER_MODEL || '').trim();
    if (envModel && fs.existsSync(envModel)) {
      piperModelPath = envModel;
    } else {
      const piperDir = path.join(os.homedir(), '.local', 'share', 'tunlink-voice', 'piper');
      try {
        if (fs.existsSync(piperDir)) {
          const models = fs.readdirSync(piperDir).filter((f) => f.endsWith('.onnx'));
          const preferred = models.find((f) => /^vi[_-]?vn/i.test(f)) || models[0];
          if (preferred) piperModelPath = path.join(piperDir, preferred);
        }
      } catch {}
    }
  }
  let hasCuda = false;
  if (hasFasterWhisper && pythonBin) {
    hasCuda = await commandCheck(
      pythonBin,
      ['-c', 'import ctypes, ctranslate2; ctypes.CDLL("libcublas.so.12"); assert ctranslate2.get_cuda_device_count() > 0'],
      4000,
      getVoiceVenvEnv(pythonBin)
    );
  }
  cachedLocalVoiceTools = {
    hasWhisperCli,
    hasFasterWhisper,
    hasCuda,
    hasEdgeTts,
    hasPiper,
    piperModelPath,
    hasEspeakNg,
    pythonBin,
    edgeTtsBin,
    edgeTtsUseModule
  };
  if (!customPaths) cachedLocalVoiceAt = now;
  return cachedLocalVoiceTools;
}

function listAiPoolVoiceProviders(aiPool) {
  if (!aiPool || typeof aiPool.getDecryptedApiProvidersForProbe !== 'function') return [];
  const all = aiPool.getDecryptedApiProvidersForProbe();
  return all.filter((p) => p && p.apiKey);
}

function classifySttProviders(apiProviders, localTools) {
  const stt = [];
  for (const p of apiProviders) {
    const prov = String(p.provider || '').toLowerCase();
    const base = String(p.baseUrl || '').toLowerCase();
    if (prov === 'groq' || base.includes('api.groq.com')) {
      stt.push({
        id: p.id,
        kind: 'openai-transcribe',
        provider: 'groq',
        label: p.label || 'Groq Whisper',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'whisper-large-v3-turbo'
      });
    } else if (prov === 'openai' || base.includes('api.openai.com')) {
      stt.push({
        id: p.id,
        kind: 'openai-transcribe',
        provider: 'openai',
        label: p.label || 'OpenAI Whisper',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'gpt-4o-mini-transcribe'
      });
    } else if (prov === 'gemini' || base.includes('generativelanguage.googleapis.com')) {
      stt.push({
        id: p.id,
        kind: 'gemini-audio',
        provider: 'gemini',
        label: p.label || 'Google Gemini Audio',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: p.model || 'gemini-2.5-flash'
      });
    }
  }
  if (localTools?.hasFasterWhisper) {
    const hasCuda = Boolean(localTools.hasCuda);
    stt.push({
      id: 'local-faster-whisper',
      kind: 'local-faster-whisper',
      provider: 'faster-whisper',
      label: hasCuda ? 'Local Faster-Whisper (GPU Large-v3-Turbo)' : 'Local Faster-Whisper',
      model: process.env.TUNLINK_WHISPER_MODEL || (hasCuda ? 'deepdml/faster-whisper-large-v3-turbo-ct2' : 'base'),
      device: hasCuda ? 'cuda' : 'cpu',
      pythonBin: localTools.pythonBin || 'python3'
    });
  }
  if (localTools?.hasWhisperCli) {
    stt.push({ id: 'local-whisper-cli', kind: 'local-whisper-cli', provider: 'whisper', label: 'Local Whisper CLI', model: 'base' });
  }
  return stt;
}

function classifyTtsProviders(apiProviders, localTools) {
  const tts = [];
  for (const p of apiProviders) {
    const prov = String(p.provider || '').toLowerCase();
    const base = String(p.baseUrl || '').toLowerCase();
    if (prov === 'openai' || base.includes('api.openai.com')) {
      tts.push({
        id: p.id,
        kind: 'openai-tts',
        provider: 'openai',
        label: p.label || 'OpenAI TTS (GPT-4o-mini)',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'gpt-4o-mini-tts',
        natural: true
      });
    } else if (prov === 'gemini' || base.includes('generativelanguage.googleapis.com')) {
      tts.push({
        id: p.id,
        kind: 'gemini-tts',
        provider: 'gemini-tts',
        label: p.label || 'Gemini TTS (Neural)',
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: 'gemini-2.5-flash-preview-tts',
        natural: true
      });
    }
  }
  if (localTools?.hasEdgeTts) {
    tts.push({
      id: 'local-edge-tts',
      kind: 'local-edge-tts',
      provider: 'edge-tts',
      label: 'Edge Neural TTS (Hoài My / Nam Minh)',
      model: 'neural',
      natural: true,
      edgeTtsBin: localTools.edgeTtsBin || 'edge-tts',
      edgeTtsUseModule: Boolean(localTools.edgeTtsUseModule),
      pythonBin: localTools.pythonBin || 'python3'
    });
  }
  if (localTools?.hasPiper && localTools?.piperModelPath) {
    tts.push({
      id: 'local-piper',
      kind: 'local-piper',
      provider: 'piper',
      label: 'Piper Tiếng Việt (Offline Neural)',
      model: path.basename(localTools.piperModelPath),
      piperModelPath: localTools.piperModelPath,
      natural: true
    });
  }
  if (process.env.TUNLINK_DISABLE_GOOGLE_TTS !== '1') {
    tts.push({
      id: 'builtin-google-tts',
      kind: 'google-tts',
      provider: 'google-tts',
      label: 'Google Tiếng Việt (Neural)',
      model: 'translate-neural',
      natural: true
    });
  }
  if (localTools?.hasEspeakNg) {
    tts.push({
      id: 'local-espeak-ng',
      kind: 'local-espeak-ng',
      provider: 'espeak-ng',
      label: 'eSpeak-NG (Offline)',
      model: 'espeak-ng',
      natural: false
    });
  }
  return tts;
}

function buildSelectableTtsVoices(ttsProviders) {
  const voices = [];
  const seen = new Set();
  const pushVoice = (id, label, provider, lang = 'vi-VN') => {
    if (seen.has(id)) return;
    seen.add(id);
    voices.push({ id, label, provider, lang });
  };
  for (const p of ttsProviders) {
    if (p.kind === 'openai-tts') {
      pushVoice('__server__:openai:nova', '✨ OpenAI Nova (GPT-4o-mini TTS — Tự nhiên)', 'openai', 'vi-VN');
      pushVoice('__server__:openai:alloy', '✨ OpenAI Alloy (GPT-4o-mini TTS)', 'openai', 'vi-VN');
    } else if (p.kind === 'gemini-tts') {
      pushVoice('__server__:gemini:Aoede', '✨ Gemini Aoede (Nữ — Tự nhiên)', 'gemini-tts', 'vi-VN');
      pushVoice('__server__:gemini:Puck', '✨ Gemini Puck (Nam — Tự nhiên)', 'gemini-tts', 'vi-VN');
    } else if (p.kind === 'local-edge-tts') {
      pushVoice('__server__:vi-VN-HoaiMyNeural', '🇻🇳 Hoài My — Nữ miền Bắc (Edge Neural)', 'edge-tts', 'vi-VN');
      pushVoice('__server__:vi-VN-NamMinhNeural', '🇻🇳 Nam Minh — Nam miền Bắc (Edge Neural)', 'edge-tts', 'vi-VN');
      pushVoice('__server__:en-US-AriaNeural', '🇺🇸 Aria — Tiếng Anh (Edge Neural)', 'edge-tts', 'en-US');
    } else if (p.kind === 'local-piper') {
      pushVoice('__server__:piper', '💻 Piper Tiếng Việt (Offline Neural)', 'piper', 'vi-VN');
    } else if (p.kind === 'google-tts') {
      pushVoice('__server__:google-vi', '🇻🇳 Tiếng Việt Tự Nhiên (Google Neural)', 'google-tts', 'vi-VN');
    }
  }
  return voices;
}

export async function getVoiceCapabilities({ aiPool, localToolsOverride = null } = {}) {
  const localTools = localToolsOverride || (await detectLocalVoiceTools());
  const apiProviders = listAiPoolVoiceProviders(aiPool);
  const stt = classifySttProviders(apiProviders, localTools);
  const tts = classifyTtsProviders(apiProviders, localTools);
  const highAccuracyStt = stt.some((p) => (
    p.kind === 'openai-transcribe'
    || p.kind === 'gemini-audio'
    || (p.kind === 'local-faster-whisper' && (Boolean(localTools?.hasCuda) || /large|medium|turbo/i.test(String(p.model || ''))))
  ));
  return {
    stt: {
      available: stt.length > 0,
      highAccuracy: highAccuracyStt,
      providers: stt.map(({ id, provider, label, model }) => ({ id, provider, label, model })),
      recommended: stt[0]?.label || null
    },
    tts: {
      available: tts.length > 0,
      hasNaturalVoice: tts.some((p) => Boolean(p.natural)),
      providers: tts.map(({ id, provider, label, model, natural }) => ({ id, provider, label, model, natural: Boolean(natural) })),
      recommended: tts[0]?.label || null,
      voices: buildSelectableTtsVoices(tts)
    },
    localTools
  };
}

async function transcribeWithOpenAiCompat(providerCfg, audioBuffer, audioMeta, langInfo, prompt, fetchImpl) {
  const base = String(providerCfg.baseUrl || '').replace(/\/+$/, '');
  const endpoint = `${base}/audio/transcriptions`;
  const form = new FormData();
  const blob = new Blob([audioBuffer], { type: audioMeta.mime });
  form.append('file', blob, `voice.${audioMeta.ext}`);
  form.append('model', providerCfg.model);
  form.append('language', langInfo.iso2);
  if (prompt) form.append('prompt', String(prompt).slice(0, 400));

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${providerCfg.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(45_000)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    if (providerCfg.provider === 'openai' && providerCfg.model === 'gpt-4o-mini-transcribe' && res.status === 404) {
      return transcribeWithOpenAiCompat({ ...providerCfg, model: 'whisper-1' }, audioBuffer, audioMeta, langInfo, prompt, fetchImpl);
    }
    throw new Error(`${providerCfg.label} HTTP ${res.status}: ${errTxt.slice(0, 180)}`);
  }
  const data = await res.json();
  return String(data?.text || '').trim();
}

async function transcribeWithGemini(providerCfg, audioBuffer, audioMeta, langInfo, prompt, fetchImpl) {
  const cleanModel = String(providerCfg.model || 'gemini-2.5-flash')
    .replace(/^models\//i, '')
    .trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const instruction =
    `Transcribe the user's spoken audio verbatim in ${langInfo.label} (${langInfo.bcp47}). ` +
    `Return ONLY the exact spoken words with natural punctuation, no timestamps, no commentary, no markdown.` +
    (prompt ? ` Context hint: ${String(prompt).slice(0, 240)}` : '');

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': providerCfg.apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: instruction },
            { inlineData: { mimeType: audioMeta.mime, data: audioBuffer.toString('base64') } }
          ]
        }
      ],
      generationConfig: { temperature: 0 }
    }),
    signal: AbortSignal.timeout(45_000)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Gemini Audio HTTP ${res.status}: ${errTxt.slice(0, 180)}`);
  }
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  return parts
    .map((p) => p?.text || '')
    .join(' ')
    .trim();
}

const DEFAULT_VI_WHISPER_PROMPT =
  'TunLink, AI Swarm, GitHub, Cloudflare, Ubuntu, Windows, macOS, Ollama, Remote, Auto Sleep, Auto Shutdown, Voice Chat, Antigravity, SSH key, Docker, máy ảo, giao diện, cài đặt, mật khẩu, kết nối, điều khiển từ xa.';

const VI_GLOSSARY_RULES = [
  [/(?<![\p{L}\p{N}_])(?:tương\s+linh|tân\s+linh|tưng\s+linh|tơn\s+linh|tôn\s+linh|tùn\s+linh|tún\s+linh|tùng\s+linh|tun\s+linh|tăng\s+linh|tu\s+linh|tôn\s+link|tân\s+link|tương\s+link|tun\s+link)(?![\p{L}\p{N}_])/giu, 'TunLink'],
  [/(?<![\p{L}\p{N}_])(?:ăn\s*ti\s*gra\s*vi\s*t[iy]|an\s*ti\s*gra\s*vi\s*t[iy]|anti\s+gravity)(?![\p{L}\p{N}_])/giu, 'Antigravity'],
  [/(?<![\p{L}\p{N}_])(?:gít\s+húp|gít\s+hắp|ghít\s+hắp|ghít\s+húp|git\s+húp|git\s+hắp|git\s+hub)(?![\p{L}\p{N}_])/giu, 'GitHub'],
  [/(?<![\p{L}\p{N}_])(?:clau\s+fle|clao\s+fle|clau\s+phờ\s+le|cloud\s+flare)(?![\p{L}\p{N}_])/giu, 'Cloudflare'],
  [/(?<![\p{L}\p{N}_])(?:ô\s*la\s*ma|ô\s*lam\s*ma|o\s+la\s+ma)(?![\p{L}\p{N}_])/giu, 'Ollama'],
  [/(?<![\p{L}\p{N}_])(?:u\s+bun\s+tu|u\s+bân\s+tu|u\s+băn\s+tu)(?![\p{L}\p{N}_])/giu, 'Ubuntu'],
  [/(?<![\p{L}\p{N}_])(?:win\s+đâu|uyn\s+đâu|uyn\s+đô|win\s+đô)(?![\p{L}\p{N}_])/giu, 'Windows'],
  [/(?<![\p{L}\p{N}_])(?:voi\s+chát|voice\s+chát|voi\s+chat)(?![\p{L}\p{N}_])/giu, 'Voice Chat'],
  [/(?<![\p{L}\p{N}_])(?:ai\s+sờ\s+oam|ây\s+ai\s+sờ\s+oam|ai\s+swarm)(?![\p{L}\p{N}_])/giu, 'AI Swarm'],
  [/(?<![\p{L}\p{N}_])(?:au\s+tô\s+sờ\s+líp|auto\s+slip)(?![\p{L}\p{N}_])/giu, 'Auto Sleep'],
  [/(?<![\p{L}\p{N}_])(?:ét\s+ét\s+hắt\s+ki|ssh\s+key)(?![\p{L}\p{N}_])/giu, 'SSH key'],
  [/(?<![\p{L}\p{N}_])(đoạn|ô|thanh|khung|tin|nút|bên|phòng|voice|quick)\s+chát(?![\p{L}\p{N}_])/giu, '$1 chat']
];

export function applyVietnameseTechGlossary(raw) {
  let out = String(raw || '').trim();
  if (!out) return '';
  for (const [re, rep] of VI_GLOSSARY_RULES) {
    out = out.replace(re, rep);
  }
  out = out
    .replace(/[^\S\r\n]+/g, ' ')
    .replace(/ *([,.?!:;])/g, '$1')
    .replace(/\r?\n[ \t]+/g, '\n')
    .trim();
  return out;
}

const GENERIC_PROJECT_TERMS = new Set([
  'src', 'app', 'apps', 'lib', 'libs', 'bin', 'out', 'tmp', 'temp', 'public', 'private', 'static',
  'dist', 'build', 'coverage', 'node_modules', 'vendor', 'assets', 'styles', 'style', 'css', 'scss',
  'img', 'images', 'fonts', 'icons', 'locales', 'i18n', 'index', 'main', 'entry', 'root', 'base',
  'utils', 'util', 'helper', 'helpers', 'common', 'shared', 'types', 'type', 'test', 'tests', 'spec',
  'mock', 'mocks', 'config', 'configs', 'constants', 'constant', 'readme', 'license', 'changelog',
  'package', 'lock', 'gitignore', 'eslint', 'prettier', 'tsconfig', 'next', 'vite', 'start', 'dev',
  'lint', 'format', 'clean', 'prepare', 'preinstall', 'postinstall', 'components', 'component',
  'pages', 'page', 'layout', 'loading', 'error', 'not-found', 'route', 'routes', 'middleware', 'api',
  'hooks', 'hook', 'context', 'contexts', 'store', 'stores', 'models', 'model', 'schemas', 'schema',
  'services', 'service', 'controllers', 'controller', 'docs', 'doc', 'scripts', 'script', 'data'
]);

const DEP_TERM_MAP = [
  ['next', 'Next.js'],
  ['react', 'React'],
  ['electron', 'Electron'],
  ['prisma', 'Prisma'],
  ['tailwindcss', 'Tailwind CSS'],
  ['typescript', 'TypeScript'],
  ['vite', 'Vite'],
  ['vue', 'Vue'],
  ['@nestjs/core', 'NestJS'],
  ['nestjs', 'NestJS'],
  ['express', 'Express'],
  ['fastify', 'Fastify'],
  ['pg', 'PostgreSQL'],
  ['postgres', 'PostgreSQL'],
  ['postgresql', 'PostgreSQL'],
  ['mongoose', 'MongoDB'],
  ['mongodb', 'MongoDB'],
  ['redis', 'Redis'],
  ['ioredis', 'Redis'],
  ['socket.io', 'Socket.IO'],
  ['tauri', 'Tauri'],
  ['flutter', 'Flutter'],
  ['rust', 'Rust'],
  ['cargo', 'Rust'],
  ['docker', 'Docker'],
  ['android', 'Android']
];

/**
 * Extracts domain and technical vocabulary from a project's metadata and file paths
 * for Whisper initial_prompt and AI Swarm voice refinement.
 */
export function extractProjectVoiceTerms({
  projectName = '',
  files = [],
  packageJson = null,
  readmeText = '',
  maxTerms = 45
} = {}) {
  const limit = Math.max(5, Math.min(80, Number(maxTerms) || 45));
  const cleanProjectName = String(projectName || '').trim();
  const terms = [];
  const seenLower = new Set();

  const addTerm = (raw) => {
    const t = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t || t.length < 2 || t.length > 48) return;
    if (/^\./.test(t) || /^[0-9a-f]{8,}$/i.test(t) || /^\d+$/.test(t)) return;
    if (/secret|token|password|passwd|apikey|api_key|credential|private_key/i.test(t)) return;
    const low = t.toLowerCase();
    if (GENERIC_PROJECT_TERMS.has(low) || seenLower.has(low)) return;
    seenLower.add(low);
    terms.push(t);
  };

  if (cleanProjectName) {
    addTerm(cleanProjectName);
    for (const part of cleanProjectName.split(/[-_/]+/)) {
      if (part.length >= 3) addTerm(part);
    }
  }

  let pkgObj = packageJson;
  if (typeof packageJson === 'string' && packageJson.trim()) {
    try { pkgObj = JSON.parse(packageJson); } catch { pkgObj = null; }
  }

  let summary = '';
  if (pkgObj && typeof pkgObj === 'object') {
    if (pkgObj.name) addTerm(String(pkgObj.name).replace(/^@[^/]+\//, ''));
    if (typeof pkgObj.description === 'string' && pkgObj.description.trim()) {
      summary = pkgObj.description.replace(/\s+/g, ' ').trim().slice(0, 140);
    }
    const allDeps = Object.keys({
      ...(pkgObj.dependencies && typeof pkgObj.dependencies === 'object' ? pkgObj.dependencies : {}),
      ...(pkgObj.devDependencies && typeof pkgObj.devDependencies === 'object' ? pkgObj.devDependencies : {})
    }).map((d) => d.toLowerCase());
    for (const [depKey, label] of DEP_TERM_MAP) {
      if (allDeps.some((d) => d === depKey || d.startsWith(`${depKey}/`) || d.includes(depKey))) {
        addTerm(label);
      }
    }
    if (pkgObj.scripts && typeof pkgObj.scripts === 'object') {
      for (const sName of Object.keys(pkgObj.scripts)) {
        for (const token of sName.split(/[:_-]+/)) {
          if (token.length >= 3) addTerm(token);
        }
      }
    }
  }

  const ignoredPathRe = /(?:^|\/)(?:node_modules|\.next|\.git|dist|build|coverage|\.vscode|\.cache|\.turbo)(?:\/|$)/i;
  for (const relPath of Array.isArray(files) ? files : []) {
    const normPath = String(relPath || '').replace(/\\/g, '/').trim();
    if (!normPath || ignoredPathRe.test(normPath)) continue;
    const segments = normPath.split('/').filter(Boolean);
    if (segments.length === 0) continue;
    if (segments.some((seg) => seg.startsWith('.'))) continue;
    if (segments[0] && segments[0].length >= 3 && !segments[0].includes('.')) {
      addTerm(segments[0]);
    }
    const leaf = segments[segments.length - 1] || '';
    const baseName = leaf.replace(/\.[a-z0-9]{1,8}$/i, '');
    if (baseName.length >= 3 && !/^[0-9a-f]{7,}$/i.test(baseName)) {
      addTerm(baseName);
    }
    if (terms.length >= limit) break;
  }

  const readmeSnippet = String(readmeText || '').slice(0, 8192);
  if (readmeSnippet) {
    const lines = readmeSnippet.split(/\r?\n/);
    for (const ln of lines) {
      const m = ln.match(/^#{1,3}\s+(.+)$/);
      if (!m) continue;
      const cleanHeading = m[1]
        .replace(/[`*_~[\]]/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
        .trim();
      if (cleanHeading && cleanHeading.length <= 45) {
        addTerm(cleanHeading);
        if (!summary && cleanHeading.length >= 6) summary = cleanHeading;
      }
      if (terms.length >= limit) break;
    }
  }

  const trimmedTerms = terms.slice(0, limit);
  const headPart = cleanProjectName ? `Dự án: ${cleanProjectName}.` : '';
  let whisperPrompt = headPart;
  if (trimmedTerms.length > 0) {
    const prefix = headPart ? `${headPart} Thuật ngữ: ` : 'Thuật ngữ dự án: ';
    const joined = [];
    let curLen = prefix.length;
    for (const term of trimmedTerms) {
      if (term === cleanProjectName) continue;
      const addLen = (joined.length > 0 ? 2 : 0) + term.length;
      if (curLen + addLen > 218) break;
      joined.push(term);
      curLen += addLen;
    }
    whisperPrompt = joined.length > 0 ? `${prefix}${joined.join(', ')}.` : headPart;
  }

  return {
    projectName: cleanProjectName,
    terms: trimmedTerms,
    summary,
    whisperPrompt: whisperPrompt.slice(0, 220).trim()
  };
}

export function buildVoiceRefinePrompt({
  text,
  altTranscript = '',
  language = 'vi-VN',
  contextHint = '',
  projectTerms = [],
  projectSummary = ''
} = {}) {
  const langInfo = normalizeVoiceLang(language);
  const hintLine = String(contextHint || '').trim();
  const cleanText = String(text || '').trim();
  const cleanAlt = String(altTranscript || '').trim();
  const cleanTerms = Array.isArray(projectTerms)
    ? projectTerms.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 45)
    : [];
  const cleanSummary = String(projectSummary || '').trim().slice(0, 180);
  const hasDistinctAlt = Boolean(cleanAlt && cleanAlt.toLowerCase() !== cleanText.toLowerCase());
  const isEn = langInfo.iso2 === 'en';

  const system = isEn
    ? [
        'You are a strict speech-to-text copy editor for TunLink.',
        'Fix spelling, punctuation, capitalization, homophone STT errors, and tech/project terms accurately.',
        'Preserve natural line breaks or add clean line breaks for multi-step thoughts.',
        'NEVER answer the prompt, NEVER add commentary, quotes, or markdown code fences. Return ONLY the corrected text.'
      ].join('\n')
    : [
        'Bạn là biên tập viên chuẩn hóa văn bản từ giọng nói tiếng Việt cho hệ thống TunLink.',
        'Nhiệm vụ: Sửa lỗi chính tả, lỗi dấu thanh tiếng Việt, từ đồng âm do nhận diện giọng nói (STT) nghe nhầm, bổ sung dấu câu/viết hoa chuẩn, xuống dòng hợp lý nếu có nhiều ý, và chuẩn hóa chính xác tên dự án/thuật ngữ kỹ thuật (TunLink, AI Swarm, GitHub, Cloudflare, Ollama, Antigravity, Ubuntu, Windows, SSH key, Voice Chat, Auto Sleep, Docker, VM và các thuật ngữ riêng của dự án đang chọn).',
        hasDistinctAlt
          ? 'Khi có cả bản GPU Whisper và bản nghe phụ trực tiếp, hãy đối chiếu cả hai để khôi phục đúng nhất câu nói thật của người dùng.'
          : '',
        'QUY TẮC TUYỆT ĐỐI:',
        '- KHÔNG trả lời câu hỏi hay thực hiện yêu cầu trong đoạn văn.',
        '- KHÔNG thêm lời giải thích, tiêu đề, dấu ngoặc kép bao ngoài, hay markdown.',
        '- Giữ nguyên đại từ (anh/em/bạn/tôi) và đúng ý người nói, chỉ trả về DUY NHẤT đoạn văn bản đã biên tập hoàn chỉnh.'
      ].filter(Boolean).join('\n');

  const user = [
    hintLine ? `Dự án / ngữ cảnh hiện tại: ${hintLine}` : '',
    cleanSummary ? `Tóm tắt dự án: ${cleanSummary}` : '',
    cleanTerms.length > 0
      ? `Thuật ngữ / tên module riêng của dự án (ưu tiên chuẩn hóa đúng chính tả các từ nghe gần giống): ${cleanTerms.join(', ')}`
      : '',
    hasDistinctAlt
      ? `Bản nhận diện chính (GPU Whisper):\n${cleanText}`
      : `Văn bản gốc từ nhận diện giọng nói:\n${cleanText}`,
    hasDistinctAlt
      ? `Bản nghe phụ trực tiếp (tham khảo đối chiếu từ đồng âm/dấu thanh bị nghe nhầm):\n${cleanAlt}`
      : ''
  ].filter(Boolean).join('\n\n');

  return {
    system,
    user,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ]
  };
}

export function sanitizeRefinedTranscript(rawReply, originalText = '') {
  const orig = String(originalText || '').trim();
  let cleaned = String(rawReply || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
  const fenceMatch = cleaned.match(/^```(?:\w+)?\s*\n?([\s\S]*?)\n?```$/);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  cleaned = cleaned
    .replace(/^(?:kết quả|đoạn văn(?:\s+đã\s+sửa)?|văn bản(?:\s+(?:chuẩn hóa|đã\s+chỉnh\s+sửa|đã\s+sửa))?|bản\s+sửa|edited|output|transcript)\s*:\s*/iu, '')
    .trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith('“') && cleaned.endsWith('”')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return applyVietnameseTechGlossary(orig);
  const maxAllowed = Math.max(orig.length * 2.8 + 140, 650);
  if (orig && cleaned.length > maxAllowed) {
    return applyVietnameseTechGlossary(orig);
  }
  return applyVietnameseTechGlossary(cleaned);
}

const WHISPER_WORKER_SCRIPT = `
import ctypes, json, os, sys
import numpy as np
from faster_whisper import WhisperModel, decode_audio

def _cuda_ready():
    mode = (os.environ.get("TUNLINK_WHISPER_DEVICE", "auto") or "auto").lower()
    if mode == "cpu":
        return False
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() <= 0:
            return False
        ctypes.CDLL("libcublas.so.12")
        return True
    except Exception:
        return False

def _condition_audio(audio_path):
    audio = decode_audio(audio_path, sampling_rate=16000)
    if len(audio) == 0:
        return audio
    audio = audio.astype(np.float32, copy=False)
    audio = audio - float(np.mean(audio))
    rms = float(np.sqrt(np.mean(audio * audio)))
    peak = float(np.max(np.abs(audio)))
    if rms > 0.0008 and peak > 0.0 and peak < 0.30:
        gain = min(6.0, 0.08 / rms, 0.85 / peak)
        if gain > 1.0:
            audio = (audio * gain).astype(np.float32, copy=False)
    elif peak > 0.99:
        audio = (audio * (0.95 / peak)).astype(np.float32, copy=False)
    return np.ascontiguousarray(audio, dtype=np.float32)

has_cuda = _cuda_ready()
model_name = os.environ.get("TUNLINK_WHISPER_MODEL", "") or ("deepdml/faster-whisper-large-v3-turbo-ct2" if has_cuda else "base")
threads = max(1, min(8, int(os.environ.get("TUNLINK_WHISPER_THREADS", "4") or "4")))
try:
    if has_cuda:
        model = WhisperModel(model_name, device="cuda", compute_type="int8")
    else:
        model = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=threads)
except Exception:
    fallback_model = os.environ.get("TUNLINK_WHISPER_MODEL", "") or "base"
    model = WhisperModel(fallback_model, device="cpu", compute_type="int8", cpu_threads=threads)

sys.stdout.write(json.dumps({"ready": True}) + "\\n")
sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req_id = None
    try:
        req = json.loads(line)
        req_id = req.get("id")
        audio_input = _condition_audio(req["path"])
        lang = req.get("language") or "vi"
        init_prompt = (req.get("initial_prompt") or "").strip() or None
        mode = (req.get("mode") or "final").lower()
        if mode == "preview":
            segs, _ = model.transcribe(
                audio_input,
                language=lang,
                beam_size=1,
                temperature=0.0,
                initial_prompt=init_prompt,
                vad_filter=True,
                vad_parameters={"threshold": 0.35, "min_silence_duration_ms": 400, "speech_pad_ms": 250},
                condition_on_previous_text=False
            )
            text = " ".join(s.text.strip() for s in segs).strip()
        else:
            segs, _ = model.transcribe(
                audio_input,
                language=lang,
                beam_size=5,
                best_of=5,
                temperature=[0.0, 0.2, 0.4],
                initial_prompt=init_prompt,
                vad_filter=True,
                vad_parameters={"threshold": 0.35, "min_silence_duration_ms": 500, "speech_pad_ms": 400},
                condition_on_previous_text=False
            )
            text = " ".join(s.text.strip() for s in segs).strip()
            if not text:
                segs2, _ = model.transcribe(
                    audio_input,
                    language=lang,
                    beam_size=5,
                    best_of=5,
                    temperature=[0.0, 0.2, 0.4],
                    initial_prompt=init_prompt,
                    vad_filter=False,
                    condition_on_previous_text=False
                )
                text = " ".join(s.text.strip() for s in segs2).strip()
        sys.stdout.write(json.dumps({"id": req_id, "ok": True, "text": text}) + "\\n")
    except Exception as exc:
        sys.stdout.write(json.dumps({"id": req_id, "ok": False, "error": str(exc)}) + "\\n")
    sys.stdout.flush()
`.trim();

class LocalWhisperWorker {
  constructor() {
    this.proc = null;
    this.pythonBin = null;
    this.readyPromise = null;
    this.pending = new Map();
    this.buffer = '';
    this.nextId = 1;
    this.idleTimer = null;
    this.queue = Promise.resolve();
  }

  _bumpIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), 10 * 60 * 1000);
    this.idleTimer.unref?.();
  }

  stop() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const proc = this.proc;
    this.proc = null;
    this.readyPromise = null;
    this.buffer = '';
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Local Whisper worker stopped'));
    }
    this.pending.clear();
    if (proc) {
      try { proc.kill('SIGTERM'); } catch {}
    }
  }

  _ensureStarted(pythonBin) {
    if (this.proc && this.readyPromise && this.pythonBin === pythonBin) {
      return this.readyPromise;
    }
    this.stop();
    this.pythonBin = pythonBin;
    this.readyPromise = new Promise((resolve, reject) => {
      const proc = spawn(pythonBin, ['-u', '-c', WHISPER_WORKER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: getVoiceVenvEnv(pythonBin)
      });
      this.proc = proc;
      proc.stdin?.on('error', () => {});
      proc.unref?.();
      let readySettled = false;
      const readyTimer = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          this.stop();
          reject(new Error('Local Faster-Whisper worker startup timed out'));
        }
      }, 90_000);
      readyTimer.unref?.();

      let stderrTail = '';
      proc.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
      });

      proc.stdout?.on('data', (chunk) => {
        this.buffer += chunk.toString('utf8');
        let idx;
        while ((idx = this.buffer.indexOf('\n')) !== -1) {
          const rawLine = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!rawLine) continue;
          let msg;
          try {
            msg = JSON.parse(rawLine);
          } catch {
            continue;
          }
          if (msg.ready && !readySettled) {
            readySettled = true;
            clearTimeout(readyTimer);
            resolve();
            continue;
          }
          if (msg.id != null && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.ok) p.resolve(String(msg.text || '').trim());
            else p.reject(new Error(msg.error || 'Whisper transcribe error'));
          }
        }
      });

      proc.on('error', (err) => {
        clearTimeout(readyTimer);
        if (!readySettled) {
          readySettled = true;
          reject(err);
        }
        this.stop();
      });

      proc.on('exit', (code) => {
        clearTimeout(readyTimer);
        if (!readySettled) {
          readySettled = true;
          reject(new Error(`Faster-Whisper worker exited (${code}): ${stderrTail}`));
        }
        if (this.proc === proc) this.stop();
      });
    });
    return this.readyPromise;
  }

  transcribe(pythonBin, audioPath, language, initialPrompt = '', { mode = 'final' } = {}) {
    const cleanMode = mode === 'preview' ? 'preview' : 'final';
    const run = async () => {
      await this._ensureStarted(pythonBin);
      this._bumpIdle();
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        if (!this.proc || !this.proc.stdin?.writable) {
          return reject(new Error('Faster-Whisper worker stdin unavailable'));
        }
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error('Faster-Whisper transcription timed out'));
        }, 45_000);
        timer.unref?.();
        this.pending.set(id, { resolve, reject, timer });
        try {
          this.proc.stdin.write(JSON.stringify({ id, path: audioPath, language, initial_prompt: initialPrompt, mode: cleanMode }) + '\n');
        } catch (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(new Error(`Faster-Whisper worker write failed: ${err?.message || err}`));
        }
      });
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }
}

const localWhisperWorker = new LocalWhisperWorker();

export function stopLocalVoiceWorker() {
  localWhisperWorker.stop();
}

async function transcribeWithLocalWhisper(providerCfg, audioBuffer, audioMeta, langInfo, prompt = '', { mode = 'final' } = {}) {
  const tmpId = crypto.randomBytes(6).toString('hex');
  const tmpDir = path.join(os.tmpdir(), `tunlink-stt-${tmpId}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const audioPath = path.join(tmpDir, `input.${audioMeta.ext}`);
  fs.writeFileSync(audioPath, audioBuffer);
  const pyBin = providerCfg.pythonBin || 'python3';
  const env = providerCfg.kind === 'local-faster-whisper' ? getVoiceVenvEnv(pyBin) : getEnhancedEnv();
  const cleanPrompt = String(prompt || '').trim();
  const initialPrompt = langInfo.iso2 === 'vi'
    ? (cleanPrompt ? `${cleanPrompt.slice(0, 260)} ${DEFAULT_VI_WHISPER_PROMPT}`.slice(0, 380) : DEFAULT_VI_WHISPER_PROMPT)
    : cleanPrompt.slice(0, 240);
  const cleanMode = mode === 'preview' ? 'preview' : 'final';
  try {
    if (providerCfg.kind === 'local-faster-whisper') {
      try {
        return await localWhisperWorker.transcribe(pyBin, audioPath, langInfo.iso2, initialPrompt, { mode: cleanMode });
      } catch {
        const beam = cleanMode === 'preview' ? 1 : 5;
        const pyScript = [
          'import os, sys, numpy as np',
          'from faster_whisper import WhisperModel, decode_audio',
          'dev = "cuda" if ("' + (providerCfg.device || 'cpu') + '" == "cuda") else "cpu"',
          'm = os.environ.get("TUNLINK_WHISPER_MODEL", "") or ("deepdml/faster-whisper-large-v3-turbo-ct2" if dev == "cuda" else "base")',
          'ip = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None',
          'try:',
          '    model = WhisperModel(m, device=dev, compute_type="int8")',
          'except Exception:',
          '    model = WhisperModel(os.environ.get("TUNLINK_WHISPER_MODEL", "") or "base", device="cpu", compute_type="int8")',
          'a = decode_audio(sys.argv[1], sampling_rate=16000).astype(np.float32, copy=False)',
          'if len(a):',
          '    a = a - float(np.mean(a))',
          '    rms = float(np.sqrt(np.mean(a * a)))',
          '    pk = float(np.max(np.abs(a)))',
          '    if rms > 0.0008 and 0.0 < pk < 0.30:',
          '        g = min(6.0, 0.08 / rms, 0.85 / pk)',
          '        if g > 1.0: a = (a * g).astype(np.float32, copy=False)',
          '    elif pk > 0.99: a = (a * (0.95 / pk)).astype(np.float32, copy=False)',
          `segs, _ = model.transcribe(a, language=sys.argv[2], beam_size=${beam}, initial_prompt=ip, vad_filter=True, vad_parameters={"threshold": 0.35, "min_silence_duration_ms": 500, "speech_pad_ms": 400}, condition_on_previous_text=False)`,
          'txt = " ".join(s.text.strip() for s in segs).strip()',
          'if not txt:',
          `    segs2, _ = model.transcribe(a, language=sys.argv[2], beam_size=${beam}, initial_prompt=ip, vad_filter=False, condition_on_previous_text=False)`,
          '    txt = " ".join(s.text.strip() for s in segs2).strip()',
          'print(txt)'
        ].join('\n');
        const { stdout } = await execFileAsync(pyBin, ['-c', pyScript, audioPath, langInfo.iso2, initialPrompt], {
          timeout: 90_000,
          windowsHide: true,
          env
        });
        return String(stdout || '').trim();
      }
    }
    await execFileAsync(
      'whisper',
      [audioPath, '--model', 'base', '--language', langInfo.iso2, '--output_format', 'txt', '--output_dir', tmpDir],
      { timeout: 90_000, windowsHide: true, env }
    );
    const outTxt = path.join(tmpDir, 'input.txt');
    return fs.existsSync(outTxt) ? fs.readFileSync(outTxt, 'utf8').trim() : '';
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

export async function transcribeAudio({
  audioBuffer,
  mimeType = 'audio/webm',
  language = 'vi-VN',
  prompt = '',
  mode = 'final',
  aiPool = null,
  fetchImpl = fetch,
  localToolsOverride = null
} = {}) {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw new VoiceEngineError('Không có dữ liệu âm thanh để nhận diện.', { statusCode: 400, code: 'EMPTY_AUDIO' });
  }
  if (audioBuffer.length > MAX_AUDIO_BYTES) {
    throw new VoiceEngineError('Đoạn ghi âm vượt quá giới hạn 15 MB.', { statusCode: 413, code: 'AUDIO_TOO_LARGE' });
  }

  const audioMeta = normalizeAudioMime(mimeType);
  const langInfo = normalizeVoiceLang(language);
  const localTools = localToolsOverride || (await detectLocalVoiceTools());
  const candidates = classifySttProviders(listAiPoolVoiceProviders(aiPool), localTools);

  if (candidates.length === 0) {
    throw new VoiceEngineError(
      'Chưa có bộ nhận diện giọng nói trên máy chủ (cần thêm Groq / Gemini / OpenAI API Key trong Kho AI Pool hoặc cài faster-whisper cục bộ).',
      { statusCode: 501, code: 'NO_STT_PROVIDER', details: { needsSttEngine: true } }
    );
  }

  const errors = [];
  const startedAt = Date.now();
  for (const cand of candidates) {
    try {
      let text = '';
      if (cand.kind === 'openai-transcribe') {
        text = await transcribeWithOpenAiCompat(cand, audioBuffer, audioMeta, langInfo, prompt, fetchImpl);
      } else if (cand.kind === 'gemini-audio') {
        text = await transcribeWithGemini(cand, audioBuffer, audioMeta, langInfo, prompt, fetchImpl);
      } else {
        text = await transcribeWithLocalWhisper(cand, audioBuffer, audioMeta, langInfo, prompt, { mode });
      }
      const cleanText = langInfo.iso2 === 'vi'
        ? applyVietnameseTechGlossary(text)
        : String(text || '').trim();
      return {
        ok: true,
        text: cleanText,
        provider: cand.provider,
        label: cand.label,
        model: cand.model,
        language: langInfo.bcp47,
        durationMs: Date.now() - startedAt
      };
    } catch (err) {
      errors.push(`${cand.label}: ${err.message}`);
    }
  }

  throw new VoiceEngineError(`Nhận diện giọng nói thất bại (${errors.join(' | ')})`, {
    statusCode: 502,
    code: 'STT_FAILED',
    details: { errors }
  });
}

function pcm16ToWavBuffer(pcmBuf, sampleRate = 24000, channels = 1) {
  const dataLen = pcmBuf.length;
  const header = Buffer.alloc(44);
  const blockAlign = channels * 2;
  const byteRate = sampleRate * blockAlign;
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM linear
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(dataLen, 40);
  return Buffer.concat([header, pcmBuf]);
}

function runPiperCli(modelPath, lengthScale, wavPath, text, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'piper',
      ['--model', modelPath, '--length_scale', String(lengthScale), '--output_file', wavPath],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env }
    );
    let errText = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error('Piper TTS timeout'));
    }, 30_000);
    child.stderr?.on('data', (d) => {
      if (errText.length < 512) errText += d.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Piper exit ${code}: ${errText.slice(0, 160)}`));
    });
    child.stdin.end(String(text || ''));
  });
}

async function synthesizeWithOpenAi(providerCfg, cleanText, langInfo, voice, rate, fetchImpl) {
  const base = String(providerCfg.baseUrl || '').replace(/\/+$/, '');
  const rawVoice = String(voice || '').replace(/^openai:/i, '');
  const chosenVoice = rawVoice && /^(alloy|ash|ballad|coral|echo|fable|nova|onyx|sage|shimmer)$/i.test(rawVoice)
    ? rawVoice.toLowerCase()
    : (langInfo.iso2 === 'vi' ? 'nova' : 'alloy');
  const speed = Math.max(0.25, Math.min(4.0, Number(rate) || 1.0));
  const preferredModel = providerCfg.model || 'gpt-4o-mini-tts';

  const callOpenAiSpeech = async (modelName, includeInstructions) => {
    const payload = {
      model: modelName,
      input: cleanText,
      voice: chosenVoice,
      speed,
      response_format: 'mp3'
    };
    if (includeInstructions && modelName === 'gpt-4o-mini-tts' && langInfo.iso2 === 'vi') {
      payload.instructions = 'Đọc tiếng Việt tự nhiên, trôi chảy, ngắt nghỉ đúng dấu câu; đặc biệt phát âm chuẩn tiếng Anh bản xứ cho các từ và cụm từ tiếng Anh xen kẽ.';
    }
    return fetchImpl(`${base}/audio/speech`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${providerCfg.apiKey}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000)
    });
  };

  let res = await callOpenAiSpeech(preferredModel, true);
  if (!res.ok && preferredModel === 'gpt-4o-mini-tts' && (res.status === 400 || res.status === 404)) {
    res = await callOpenAiSpeech('tts-1', false);
  }
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`OpenAI TTS HTTP ${res.status}: ${errTxt.slice(0, 160)}`);
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length === 0) throw new Error('OpenAI TTS returned empty audio');
  return { buffer: buf, contentType: 'audio/mpeg', provider: 'openai', rateApplied: true };
}

async function synthesizeWithGeminiTts(providerCfg, cleanText, langInfo, voice, fetchImpl) {
  const cleanModel = String(providerCfg.model || 'gemini-2.5-flash-preview-tts')
    .replace(/^models\//i, '')
    .trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const rawVoice = String(voice || '').replace(/^gemini:/i, '').trim();
  const voiceName = /^(Aoede|Kore|Puck|Charon|Fenrir)$/i.test(rawVoice)
    ? rawVoice[0].toUpperCase() + rawVoice.slice(1).toLowerCase()
    : 'Aoede';
  const promptText = langInfo.iso2 === 'vi'
    ? `Hãy đọc nguyên văn đoạn văn bản sau với giọng tiếng Việt tự nhiên, truyền cảm, ngắt nghỉ đúng dấu câu; phát âm chuẩn tiếng Anh bản xứ đối với các từ hoặc cụm từ tiếng Anh xen kẽ, không thêm bớt lời:\n${cleanText}`
    : `Read verbatim cleanly and naturally:\n${cleanText}`;

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': providerCfg.apiKey
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName }
          }
        }
      }
    }),
    signal: AbortSignal.timeout(45_000)
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Gemini TTS HTTP ${res.status}: ${errTxt.slice(0, 160)}`);
  }
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const audioPart = parts.find((p) => p?.inlineData?.data);
  if (!audioPart) throw new Error('Gemini TTS returned no inline audio data');
  const rawBuf = Buffer.from(audioPart.inlineData.data, 'base64');
  if (rawBuf.length === 0) throw new Error('Gemini TTS returned empty audio');
  const mime = String(audioPart.inlineData.mimeType || '').toLowerCase();
  if (mime.includes('wav')) {
    return { buffer: rawBuf, contentType: 'audio/wav', provider: 'gemini-tts', rateApplied: false };
  }
  if (mime.includes('mpeg') || mime.includes('mp3')) {
    return { buffer: rawBuf, contentType: 'audio/mpeg', provider: 'gemini-tts', rateApplied: false };
  }
  const rateMatch = mime.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  return {
    buffer: pcm16ToWavBuffer(rawBuf, sampleRate, 1),
    contentType: 'audio/wav',
    provider: 'gemini-tts',
    rateApplied: false
  };
}

async function synthesizeWithGoogleTts(cleanText, langInfo, fetchImpl) {
  const segments = segmentBilingualTtsText(cleanText, langInfo.iso2 || 'vi');
  const chunks = [];
  for (const seg of segments) {
    const subChunks = splitTtsSentences(seg.text, 180);
    for (const c of subChunks) {
      if (c.trim()) chunks.push({ lang: seg.lang, text: c });
    }
  }
  if (chunks.length === 0) throw new Error('Empty text for Google TTS');

  const parts = new Array(chunks.length);
  const concurrency = Math.min(3, chunks.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < chunks.length) {
      const idx = cursor++;
      const chunk = chunks[idx];
      const tl = encodeURIComponent(chunk.lang || langInfo.iso2 || 'vi');
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${tl}&ttsspeed=1&q=${encodeURIComponent(chunk.text)}`;
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(15_000)
      });
      if (!res.ok) {
        throw new Error(`Google TTS HTTP ${res.status}`);
      }
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      if (buf.length === 0) {
        throw new Error('Google TTS returned empty MP3 chunk');
      }
      parts[idx] = buf;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return {
    buffer: Buffer.concat(parts),
    contentType: 'audio/mpeg',
    provider: 'google-tts',
    rateApplied: false
  };
}

async function synthesizeWithLocalCli(providerCfg, cleanText, langInfo, voice, rate) {
  const tmpFile = path.join(os.tmpdir(), `tunlink-tts-${crypto.randomBytes(6).toString('hex')}`);
  const env = getEnhancedEnv();
  try {
    if (providerCfg.kind === 'local-edge-tts') {
      const mp3Path = `${tmpFile}.mp3`;
      const edgeVoice = voice && /Neural$/i.test(voice)
        ? voice
        : (langInfo.iso2 === 'vi' ? 'vi-VN-HoaiMyNeural' : 'en-US-AriaNeural');
      const fallbackVoice = langInfo.iso2 === 'vi' ? 'vi-VN-NamMinhNeural' : 'en-US-GuyNeural';
      const voiceAttempts = edgeVoice === fallbackVoice ? [edgeVoice, edgeVoice] : [edgeVoice, fallbackVoice];
      const pct = Math.round(((Math.max(0.7, Math.min(1.6, Number(rate) || 1.0)) - 1) * 100));
      const rateFlag = `${pct >= 0 ? '+' : ''}${pct}%`;
      let lastErr = null;
      for (const tryVoice of voiceAttempts) {
        try {
          if (providerCfg.edgeTtsUseModule && providerCfg.pythonBin) {
            await execFileAsync(
              providerCfg.pythonBin,
              ['-m', 'edge_tts', '--voice', tryVoice, `--rate=${rateFlag}`, '--text', cleanText, '--write-media', mp3Path],
              { timeout: 30_000, windowsHide: true, env }
            );
          } else {
            await execFileAsync(
              providerCfg.edgeTtsBin || 'edge-tts',
              ['--voice', tryVoice, `--rate=${rateFlag}`, '--text', cleanText, '--write-media', mp3Path],
              { timeout: 30_000, windowsHide: true, env }
            );
          }
          const buf = fs.readFileSync(mp3Path);
          if (buf.length > 0) {
            return { buffer: buf, contentType: 'audio/mpeg', provider: 'edge-tts', rateApplied: true };
          }
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('Edge Neural TTS failed after retry');
    }
    if (providerCfg.kind === 'local-piper') {
      const wavPath = `${tmpFile}.wav`;
      const clampedRate = Math.max(0.7, Math.min(1.6, Number(rate) || 1.0));
      const lengthScale = Number((1 / clampedRate).toFixed(2));
      await runPiperCli(providerCfg.piperModelPath, lengthScale, wavPath, cleanText, env);
      const buf = fs.readFileSync(wavPath);
      if (buf.length === 0) throw new Error('Piper TTS returned empty WAV');
      return { buffer: buf, contentType: 'audio/wav', provider: 'piper', rateApplied: true };
    }
    const wavPath = `${tmpFile}.wav`;
    const wpm = Math.round(165 * Math.max(0.7, Math.min(1.6, Number(rate) || 1.0)));
    await execFileAsync('espeak-ng', ['-v', langInfo.iso2 === 'vi' ? 'vi' : 'en-us', '-s', String(wpm), '-w', wavPath, cleanText], {
      timeout: 20_000,
      windowsHide: true,
      env
    });
    const buf = fs.readFileSync(wavPath);
    return { buffer: buf, contentType: 'audio/wav', provider: 'espeak-ng', rateApplied: true };
  } finally {
    try { fs.unlinkSync(`${tmpFile}.mp3`); } catch {}
    try { fs.unlinkSync(`${tmpFile}.wav`); } catch {}
  }
}

function orderTtsCandidatesByVoice(candidates, voiceHint) {
  const hint = String(voiceHint || '').replace(/^__server__:/, '').trim();
  if (!hint || hint === '__auto__' || hint === '__server__') return candidates;
  let preferredKind = null;
  if (/^google-/i.test(hint)) preferredKind = 'google-tts';
  else if (/^openai:/i.test(hint)) preferredKind = 'openai-tts';
  else if (/^gemini:/i.test(hint)) preferredKind = 'gemini-tts';
  else if (/Neural$/i.test(hint)) preferredKind = 'local-edge-tts';
  else if (/^piper$/i.test(hint)) preferredKind = 'local-piper';
  if (!preferredKind) return candidates;
  const matched = candidates.filter((c) => c.kind === preferredKind);
  if (matched.length === 0) return candidates;
  const rest = candidates.filter((c) => c.kind !== preferredKind);
  return [...matched, ...rest];
}

export async function synthesizeSpeech({
  text,
  language = 'vi-VN',
  voice = '',
  rate = 1.0,
  aiPool = null,
  fetchImpl = fetch,
  localToolsOverride = null
} = {}) {
  const cleanText = cleanTextForSpeech(text);
  if (!cleanText) {
    throw new VoiceEngineError('Không có nội dung để đọc giọng nói.', { statusCode: 400, code: 'EMPTY_TEXT' });
  }
  const langInfo = normalizeVoiceLang(language);
  const cleanVoice = String(voice || '').replace(/^__server__:/, '').trim();
  const clampedRate = Math.max(0.7, Math.min(1.6, Number(rate) || 1.0));
  const useCache = fetchImpl === fetch && !localToolsOverride;
  const cacheKey = `${langInfo.bcp47}|${cleanVoice}|${clampedRate.toFixed(2)}|${cleanText}`;

  if (useCache) {
    const cached = TTS_CACHE.get(cacheKey);
    if (cached && Date.now() - cached.createdAt < TTS_CACHE_TTL_MS) {
      TTS_CACHE.delete(cacheKey);
      TTS_CACHE.set(cacheKey, cached);
      return cached.result;
    }
    if (cached) TTS_CACHE.delete(cacheKey);
  }

  const localTools = localToolsOverride || (await detectLocalVoiceTools());
  const candidates = orderTtsCandidatesByVoice(
    classifyTtsProviders(listAiPoolVoiceProviders(aiPool), localTools),
    cleanVoice
  );

  if (candidates.length === 0) {
    throw new VoiceEngineError(
      'Máy chủ chưa có bộ đọc giọng nói AI (OpenAI TTS / edge-tts / espeak-ng); trình duyệt sẽ dùng giọng đọc nội bộ.',
      { statusCode: 501, code: 'NO_TTS_PROVIDER', details: { needsTtsEngine: true } }
    );
  }

  const errors = [];
  for (const cand of candidates) {
    try {
      let result;
      if (cand.kind === 'openai-tts') {
        result = await synthesizeWithOpenAi(cand, cleanText, langInfo, cleanVoice, clampedRate, fetchImpl);
      } else if (cand.kind === 'gemini-tts') {
        result = await synthesizeWithGeminiTts(cand, cleanText, langInfo, cleanVoice, fetchImpl);
      } else if (cand.kind === 'google-tts') {
        result = await synthesizeWithGoogleTts(cleanText, langInfo, fetchImpl);
      } else {
        result = await synthesizeWithLocalCli(cand, cleanText, langInfo, cleanVoice, clampedRate);
      }
      if (useCache && result?.buffer?.length > 0 && result.buffer.length <= TTS_CACHE_MAX_BYTES) {
        if (TTS_CACHE.size >= TTS_CACHE_MAX_ITEMS) {
          const oldestKey = TTS_CACHE.keys().next().value;
          if (oldestKey !== undefined) TTS_CACHE.delete(oldestKey);
        }
        TTS_CACHE.set(cacheKey, { result, createdAt: Date.now() });
      }
      return result;
    } catch (err) {
      errors.push(`${cand.label}: ${err.message}`);
    }
  }

  throw new VoiceEngineError(`Tạo giọng đọc thất bại (${errors.join(' | ')})`, {
    statusCode: 502,
    code: 'TTS_FAILED',
    details: { errors }
  });
}
