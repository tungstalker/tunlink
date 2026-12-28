import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { getToolsRuntimeDir } from '../tool-installer.mjs';
import { parseHtmlPageSummary } from '../browser-agent.mjs';

const execFileAsync = promisify(execFile);

const FORBIDDEN_FLAGS = ['--allow-private-network', '--storage-dir'];

function findOnPath(binName) {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(cmd, [binName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000
    });
    const first = String(out || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  } catch {}
  return '';
}

function probeObscuraVersion(binPath) {
  if (!binPath) return '';
  try {
    const out = execFileSync(binPath, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 3000
    });
    return String(out || '').trim().split(/\r?\n/)[0] || '';
  } catch {
    return '';
  }
}

export function detectObscuraBinary({ obscuraBin = '', toolsDir = '', probeVersion = false } = {}) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const resolvedToolsDir = getToolsRuntimeDir(toolsDir);
  const candidates = [
    obscuraBin && String(obscuraBin).trim(),
    process.env.TUNLINK_OBSCURA_BIN && String(process.env.TUNLINK_OBSCURA_BIN).trim(),
    path.join(resolvedToolsDir, 'bin', `obscura${ext}`),
    findOnPath('obscura')
  ].filter(Boolean);

  let found = '';
  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        found = c;
        break;
      }
    } catch {}
  }

  if (!found) {
    return {
      available: false,
      binPath: '',
      workerPath: '',
      workerFound: false,
      version: ''
    };
  }

  const workerCandidate = path.join(path.dirname(found), `obscura-worker${ext}`);
  const workerFound = (() => {
    try { return fs.existsSync(workerCandidate) && fs.statSync(workerCandidate).isFile(); } catch { return false; }
  })();

  return {
    available: true,
    binPath: found,
    workerPath: workerFound ? workerCandidate : '',
    workerFound,
    version: probeVersion ? probeObscuraVersion(found) : ''
  };
}

function extractMarkdownLinks(markdown = '', baseUrl = '') {
  const links = [];
  const seen = new Set();
  const re = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g;
  let m;
  while ((m = re.exec(String(markdown || ''))) !== null && links.length < 100) {
    let href = m[2].trim();
    try {
      if (href.startsWith('/') && baseUrl) href = new URL(href, baseUrl).toString();
    } catch {}
    if (!seen.has(href)) {
      seen.add(href);
      links.push({ text: m[1].trim(), href });
    }
  }
  return links;
}

function stripMarkdownToText(markdown = '') {
  return String(markdown || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_>#~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTitleFromMarkdown(markdown = '') {
  const m = String(markdown || '').match(/^\s*#\s+(.+)$/m);
  return m ? m[1].trim().slice(0, 200) : '';
}

function sanitizeObscuraArgs(args = []) {
  const cleaned = [];
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i] ?? '');
    if (FORBIDDEN_FLAGS.some((f) => arg === f || arg.startsWith(`${f}=`))) {
      throw new Error(`Security guardrail violation: forbidden Obscura flag "${arg}"`);
    }
    cleaned.push(arg);
  }
  return cleaned;
}

export class ObscuraAdapter {
  constructor({
    binPath = '',
    toolsDir = '',
    execFileFn = null,
    timeoutMs = 30_000,
    stealth = true
  } = {}) {
    this.explicitBinPath = String(binPath || '').trim();
    this.toolsDir = String(toolsDir || '').trim();
    this.execFileFn = typeof execFileFn === 'function' ? execFileFn : execFileAsync;
    this.timeoutMs = Math.max(2000, Number(timeoutMs) || 30_000);
    this.stealth = stealth !== false;
  }

  resolveBinary() {
    if (this.explicitBinPath && this.execFileFn !== execFileAsync) {
      return { available: true, binPath: this.explicitBinPath, workerPath: '', workerFound: true, version: '' };
    }
    return detectObscuraBinary({ obscuraBin: this.explicitBinPath, toolsDir: this.toolsDir });
  }

  isAvailable() {
    return this.resolveBinary().available;
  }

  buildFetchArgs(url, { renderJs = true } = {}) {
    const args = ['fetch'];
    if (this.stealth) args.push('--stealth');
    args.push('--dump', renderJs ? 'markdown' : 'original');
    args.push(String(url));
    return sanitizeObscuraArgs(args);
  }

  async read(url, { renderJs = true, timeoutMs = undefined, maxChars = 24_000 } = {}) {
    const started = Date.now();
    const info = this.resolveBinary();
    if (!info.available || !info.binPath) {
      return {
        ok: false,
        engine: 'obscura',
        url: String(url || ''),
        code: 'OBSCURA_NOT_INSTALLED',
        error: 'Obscura binary not installed. Run: node scripts/browser-bootstrap.mjs --install-obscura',
        durationMs: Date.now() - started
      };
    }

    const args = this.buildFetchArgs(url, { renderJs });
    const limitMs = Math.max(2000, Number(timeoutMs) || this.timeoutMs);

    try {
      const res = await this.execFileFn(info.binPath, args, {
        timeout: limitMs,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true
      });
      const stdout = String(res?.stdout ?? '');
      const rawLength = stdout.length;
      const cap = Math.max(500, Number(maxChars) || 24_000);

      if (!renderJs) {
        const parsed = parseHtmlPageSummary(stdout, url, { maxChars: cap, maxElements: 60 });
        const text = String(parsed?.text || '').slice(0, cap);
        const links = (Array.isArray(parsed?.elements) ? parsed.elements : [])
          .filter((el) => el?.href)
          .map((el) => ({ text: String(el.text || '').slice(0, 120), href: el.href }));
        return {
          ok: true,
          engine: 'obscura',
          url: String(url),
          title: String(parsed?.title || ''),
          markdown: text,
          text,
          links,
          rawHtml: stdout.slice(0, 4000),
          statusCode: 200,
          rawLength,
          durationMs: Date.now() - started,
          error: null
        };
      }

      const markdown = stdout.trim().slice(0, cap);
      const text = stripMarkdownToText(markdown).slice(0, cap);
      const title = extractTitleFromMarkdown(markdown);
      const links = extractMarkdownLinks(markdown, url);
      return {
        ok: true,
        engine: 'obscura',
        url: String(url),
        title,
        markdown,
        text,
        links,
        statusCode: 200,
        rawLength,
        durationMs: Date.now() - started,
        error: null
      };
    } catch (err) {
      const stderr = String(err?.stderr || '').trim();
      const message = stderr || err?.message || String(err);
      const statusMatch = message.match(/\bHTTP\s*(\d{3})\b/i);
      return {
        ok: false,
        engine: 'obscura',
        url: String(url || ''),
        title: '',
        markdown: '',
        text: '',
        links: [],
        statusCode: statusMatch ? Number(statusMatch[1]) : 0,
        rawLength: 0,
        durationMs: Date.now() - started,
        code: err?.killed ? 'TIMEOUT' : 'OBSCURA_FETCH_FAILED',
        error: message.slice(0, 500)
      };
    }
  }

  async scrape(urls = [], { concurrency = 4, renderJs = true, timeoutMs = undefined } = {}) {
    const list = Array.isArray(urls) ? urls : [];
    const limit = Math.max(1, Math.min(12, Math.floor(Number(concurrency) || 4)));
    const results = new Array(list.length);
    let cursor = 0;

    const worker = async () => {
      while (cursor < list.length) {
        const idx = cursor++;
        results[idx] = await this.read(list[idx], { renderJs, timeoutMs });
      }
    };

    const workers = [];
    for (let i = 0; i < Math.min(limit, list.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    const succeeded = results.filter((r) => r?.ok).length;
    return {
      ok: true,
      engine: 'obscura',
      total: list.length,
      succeeded,
      failed: list.length - succeeded,
      results
    };
  }
}
