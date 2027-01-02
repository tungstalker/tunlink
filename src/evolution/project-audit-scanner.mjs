/**
 * Generic Project-Agnostic Audit Scanner (Layer 2 `evolution` domain).
 * Inspects ANY repository (Node / Web / HTML / JS / CSS / Windows scripts)
 * without hardcoding TunLink paths or assumptions.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set(['.git', 'node_modules', 'data', 'dist', 'build', 'coverage', '.next', '.cache', 'venv', '__pycache__']);
const PRIO_RANK = { P0: 0, P1: 1, P2: 2 };
const LINUX_ONLY_RE = /(?:2>\s*\/dev\/null|\|\s*head\b|\|\s*tail\b|\|\s*grep\b)/i;
const WIN_CTX_RE = /\b(?:win32|powershell|cmd\.exe|tasklist|Get-PSDrive|Get-CimInstance)\b/i;

const toPosix = (p) => String(p || '').replace(/\\/g, '/');

function walkFiles(projectPath, maxFiles = 600) {
  const rootAbs = path.resolve(String(projectPath || ''));
  const files = [];
  const walk = (absDir) => {
    if (files.length >= maxFiles || !fs.existsSync(absDir)) return;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (files.length >= maxFiles) return;
      const nextAbs = path.join(absDir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(nextAbs);
      } else {
        files.push(toPosix(path.relative(rootAbs, nextAbs)));
      }
    }
  };
  walk(rootAbs);
  return files;
}

function lineOfIndex(text, idx) {
  return String(text || '').slice(0, Math.max(0, idx)).split(/\r?\n/).length;
}

function readSafe(projectPath, rel) {
  try { return fs.readFileSync(path.join(projectPath, rel), 'utf8'); } catch { return ''; }
}

function sortIssues(issues) {
  return issues.sort((a, b) => (PRIO_RANK[a.priority] ?? 9) - (PRIO_RANK[b.priority] ?? 9) || String(a.file).localeCompare(String(b.file)) || (a.line - b.line));
}

export function computeIssueFingerprint(issue) {
  const safeIssue = issue && typeof issue === 'object' ? issue : {};
  const category = String(safeIssue.category || 'unknown').trim().toLowerCase();
  const file = toPosix(String(safeIssue.file || '').trim());
  const symbol = String(safeIssue.symbol || '').trim();
  const normalizedMsg = String(safeIssue.message || '').replace(/\d+\b/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
  return crypto.createHash('sha1').update(`${category}|${file}|${symbol}|${normalizedMsg}`).digest('hex').slice(0, 16);
}

function attachFingerprint(issue) {
  return { ...issue, fingerprint: issue.fingerprint || computeIssueFingerprint(issue) };
}

function hasJsRef(jsSources, token) {
  if (!token) return false;
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`).test(jsSources);
}

export function scanStaticUiIssues(projectPath, { files = null } = {}) {
  const rootAbs = path.resolve(String(projectPath || ''));
  const list = Array.isArray(files) ? files : walkFiles(rootAbs);
  const htmlFiles = list.filter((f) => /\.html?$/i.test(f));
  const jsFiles = list.filter((f) => /\.(?:js|mjs|cjs)$/i.test(f) && !/(?:^|\/)tests?\//i.test(f) && !/\.test\./i.test(f));
  const cssFiles = list.filter((f) => /\.css$/i.test(f));
  const issues = [];

  const htmlIds = new Set();
  const declaredFns = new Set(['alert', 'confirm', 'prompt', 'history', 'location', 'console', 'window', 'document', 'event', 'return', 'if', 'switchWorkspaceTab']);
  const onclickCalls = [];

  for (const rel of htmlFiles) {
    const src = readSafe(rootAbs, rel);
    for (const m of src.matchAll(/\bid\s*=\s*["']([^"'${}\s]+)["']/gi)) htmlIds.add(m[1]);
    for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) declaredFns.add(m[1]);
    for (const m of src.matchAll(/\bonclick\s*=\s*["']([^"']+)["']/gi)) {
      const expr = m[1].trim();
      const callMatch = expr.match(/^(?:window\.)?([A-Za-z_$][\w$]*)\s*\(/);
      if (callMatch) onclickCalls.push({ file: rel, line: lineOfIndex(src, m.index), symbol: callMatch[1] });
    }
  }

  const getByIdCalls = [];
  const jsChunks = [];
  for (const rel of jsFiles) {
    const src = readSafe(rootAbs, rel);
    jsChunks.push(src);
    for (const m of src.matchAll(/\bid\s*=\s*\\?["']([^"'${}\s\\]+)\\?["']/gi)) htmlIds.add(m[1]);
    for (const m of src.matchAll(/\.id\s*=\s*["']([^"'${}\s]+)["']/g)) htmlIds.add(m[1]);
    for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) declaredFns.add(m[1]);
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)) declaredFns.add(m[1]);
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\b/g)) declaredFns.add(m[1]);
    for (const m of src.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) declaredFns.add(m[1]);
    for (const m of src.matchAll(/document\.getElementById\(\s*["']([^"'${}\s]+)["']\s*\)/g)) {
      getByIdCalls.push({ file: rel, line: lineOfIndex(src, m.index), symbol: m[1] });
    }
  }
  const jsSources = jsChunks.join('\n');

  if (htmlFiles.length > 0) {
    for (const call of getByIdCalls) {
      if (!htmlIds.has(call.symbol)) {
        issues.push({ priority: 'P1', category: 'ui_static', file: call.file, line: call.line, symbol: call.symbol, message: `document.getElementById('${call.symbol}') targets missing ID in HTML` });
      }
    }
    for (const call of onclickCalls) {
      if (!declaredFns.has(call.symbol)) {
        issues.push({ priority: 'P1', category: 'ui_static', file: call.file, line: call.line, symbol: call.symbol, message: `onclick calls undeclared function '${call.symbol}'` });
      }
    }
    for (const rel of htmlFiles) {
      const src = readSafe(rootAbs, rel);
      for (const m of src.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
        const attrs = m[1] || '';
        const body = m[2] || '';
        const idMatch = attrs.match(/\bid\s*=\s*["']([^"'${}\s]+)["']/i);
        if (!idMatch || /<option\b/i.test(body) || /\bonchange\s*=/i.test(attrs)) continue;
        const selId = idMatch[1];
        if (!hasJsRef(jsSources, selId)) {
          issues.push({ priority: 'P1', category: 'ui_static', file: rel, line: lineOfIndex(src, m.index), symbol: selId, message: `Empty <select id='${selId}'> has no <option> and no JS handler/populator` });
        }
      }
      for (const m of src.matchAll(/<button\b([^>]*)>/gi)) {
        const attrs = m[1] || '';
        if (/\bonclick\s*=/i.test(attrs) || /\btype\s*=\s*["']submit["']/i.test(attrs)) continue;
        const actionMatch = attrs.match(/\bdata-action\s*=\s*["']([^"'${}\s]+)["']/i);
        if (actionMatch) {
          const act = actionMatch[1];
          if (!hasJsRef(jsSources, act)) {
            issues.push({ priority: 'P2', category: 'ui_static', file: rel, line: lineOfIndex(src, m.index), symbol: act, message: `Button data-action='${act}' has no matching JS listener` });
          }
          continue;
        }
        const idMatch = attrs.match(/\bid\s*=\s*["']([^"'${}\s]+)["']/i);
        if (idMatch) {
          const btnId = idMatch[1];
          if (!hasJsRef(jsSources, btnId)) {
            issues.push({ priority: 'P2', category: 'ui_static', file: rel, line: lineOfIndex(src, m.index), symbol: btnId, message: `Button id='${btnId}' has no matching JS listener or onclick handler` });
          }
        }
      }
    }
  }

  for (const rel of cssFiles) {
    const src = readSafe(rootAbs, rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(["'])(?:\\.|(?!\1).)*\1/g, '');
    let depth = 0;
    let badLine = 1;
    for (let i = 0; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth < 0) { badLine = lineOfIndex(src, i); break; }
      }
    }
    if (depth !== 0) {
      issues.push({ priority: 'P1', category: 'css_syntax', file: rel, line: badLine, message: `Unbalanced CSS braces (depth=${depth})` });
    }
  }

  return sortIssues(issues.map(attachFingerprint));
}

export function scanWindowsShellBugs(projectPath, { files = null } = {}) {
  const rootAbs = path.resolve(String(projectPath || ''));
  const list = Array.isArray(files) ? files : walkFiles(rootAbs);
  const issues = [];

  for (const rel of list) {
    const isWinScript = /\.(?:bat|cmd|ps1)$/i.test(rel);
    const isCodeFile = /\.(?:js|mjs|cjs)$/i.test(rel) && !/(?:^|\/)tests?\//i.test(rel);
    if (!isWinScript && !isCodeFile) continue;
    const lines = readSafe(rootAbs, rel).split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!LINUX_ONLY_RE.test(line)) continue;
      if (isWinScript || WIN_CTX_RE.test(line)) {
        issues.push({
          priority: 'P1',
          category: 'windows_shell_syntax',
          file: rel,
          line: i + 1,
          message: `Linux shell syntax inside Windows command: ${line.trim().slice(0, 120)}`
        });
      }
    }
  }
  return sortIssues(issues.map(attachFingerprint));
}

export function pickTopReliableIssue(issues = []) {
  if (!Array.isArray(issues) || issues.length === 0) return null;
  const sorted = sortIssues(issues.filter((i) => i && typeof i.file === 'string' && i.file.trim()));
  return sorted[0] || null;
}

export function auditProject(projectPath, { runTests = true, timeoutMs = 45_000 } = {}) {
  const rootAbs = path.resolve(String(projectPath || ''));
  const files = walkFiles(rootAbs);
  const pkgPath = path.join(rootAbs, 'package.json');
  const boundariesPath = path.join(rootAbs, 'scripts', 'check-boundaries.mjs');
  const smokePath = path.join(rootAbs, 'tests', 'smoke-architecture.test.mjs');
  const testFiles = files.filter((f) => /^tests\/[\w./-]+\.test\.mjs$/.test(f));
  const jsFiles = files.filter((f) => /\.(?:js|mjs|cjs)$/i.test(f));
  const features = {
    hasPackageJson: fs.existsSync(pkgPath),
    hasBoundariesScript: fs.existsSync(boundariesPath),
    hasSmokeTest: fs.existsSync(smokePath),
    hasTestFiles: testFiles.length > 0,
    hasWebFiles: files.some((f) => /\.(?:html?|css)$/i.test(f))
  };

  const issues = [];
  // (a) JS/MJS syntax check
  for (const rel of jsFiles.slice(0, 150)) {
    try {
      execFileSync('node', ['--check', path.join(rootAbs, rel)], { cwd: rootAbs, stdio: 'pipe', timeout: Math.min(timeoutMs, 10_000) });
    } catch (err) {
      const msg = String(err.stderr || err.stdout || err.message || 'SyntaxError').trim().split('\n').slice(0, 4).join(' | ');
      const lineMatch = msg.match(/:(\d+)\b/);
      issues.push({ priority: 'P0', category: 'js_syntax', file: rel, line: lineMatch ? Number(lineMatch[1]) : 1, message: msg.slice(0, 260) });
    }
  }

  // (b) Optional boundaries script + test suite (only if present in target project)
  if (runTests && features.hasBoundariesScript) {
    try {
      execFileSync('node', ['scripts/check-boundaries.mjs', '--strict'], { cwd: rootAbs, stdio: 'pipe', timeout: timeoutMs });
    } catch (err) {
      issues.push({ priority: 'P0', category: 'boundaries', file: 'scripts/check-boundaries.mjs', line: 1, message: String(err.stdout || err.stderr || err.message).slice(0, 260) });
    }
  }
  if (runTests) {
    let ranTests = false;
    if (features.hasTestFiles) {
      ranTests = true;
      try {
        execFileSync('node', ['--test', ...testFiles.slice(0, 30)], { cwd: rootAbs, stdio: 'pipe', timeout: timeoutMs });
      } catch (err) {
        issues.push({ priority: 'P0', category: 'test_failure', file: testFiles[0], line: 1, message: String(err.stdout || err.stderr || err.message).slice(0, 260) });
      }
    }
    if (!ranTests && features.hasPackageJson) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const testScript = String(pkg?.scripts?.test || '');
        if (testScript && !/no test specified/i.test(testScript)) {
          execFileSync('npm', ['test'], { cwd: rootAbs, stdio: 'pipe', timeout: timeoutMs });
        }
      } catch (err) {
        issues.push({ priority: 'P0', category: 'test_failure', file: 'package.json', line: 1, message: String(err.stdout || err.stderr || err.message).slice(0, 260) });
      }
    }
  }

  // (c) Static UI checks + (d) Windows shell checks
  issues.push(...scanStaticUiIssues(rootAbs, { files }));
  issues.push(...scanWindowsShellBugs(rootAbs, { files }));

  const fingerprinted = sortIssues(issues.map(attachFingerprint));
  const summary = {
    total: fingerprinted.length,
    p0: fingerprinted.filter((i) => i.priority === 'P0').length,
    p1: fingerprinted.filter((i) => i.priority === 'P1').length,
    p2: fingerprinted.filter((i) => i.priority === 'P2').length
  };
  return { ok: summary.total === 0, projectPath: rootAbs, features, issues: fingerprinted, summary };
}

export async function auditProjectAsync(projectPath, { runTests = true, changedFiles = null, timeoutMs = 45_000 } = {}) {
  const rootAbs = path.resolve(String(projectPath || ''));
  const files = walkFiles(rootAbs);
  const pkgPath = path.join(rootAbs, 'package.json');
  const boundariesPath = path.join(rootAbs, 'scripts', 'check-boundaries.mjs');
  const smokePath = path.join(rootAbs, 'tests', 'smoke-architecture.test.mjs');
  const testFiles = files.filter((f) => /^tests\/[\w./-]+\.test\.mjs$/.test(f));
  const jsFiles = Array.isArray(changedFiles) && changedFiles.length > 0
    ? changedFiles.map(toPosix).filter((f) => /\.(?:js|mjs|cjs)$/i.test(f) && fs.existsSync(path.join(rootAbs, f)))
    : files.filter((f) => /\.(?:js|mjs|cjs)$/i.test(f)).slice(0, 150);
  const features = {
    hasPackageJson: fs.existsSync(pkgPath),
    hasBoundariesScript: fs.existsSync(boundariesPath),
    hasSmokeTest: fs.existsSync(smokePath),
    hasTestFiles: testFiles.length > 0,
    hasWebFiles: files.some((f) => /\.(?:html?|css)$/i.test(f))
  };
  const issues = [];
  for (const rel of jsFiles) {
    try {
      await execFileAsync('node', ['--check', path.join(rootAbs, rel)], { cwd: rootAbs, timeout: Math.min(timeoutMs, 10_000) });
    } catch (err) {
      const msg = String(err.stderr || err.stdout || err.message || 'SyntaxError').trim().split('\n').slice(0, 4).join(' | ');
      const lineMatch = msg.match(/:(\d+)\b/);
      issues.push({ priority: 'P0', category: 'js_syntax', file: rel, line: lineMatch ? Number(lineMatch[1]) : 1, message: msg.slice(0, 260) });
    }
  }
  if (runTests && features.hasBoundariesScript) {
    try {
      await execFileAsync('node', ['scripts/check-boundaries.mjs', '--strict'], { cwd: rootAbs, timeout: timeoutMs });
    } catch (err) {
      issues.push({ priority: 'P0', category: 'boundaries', file: 'scripts/check-boundaries.mjs', line: 1, message: String(err.stdout || err.stderr || err.message).slice(0, 260) });
    }
  }
  if (runTests) {
    const targetedTests = Array.isArray(changedFiles) && changedFiles.length > 0 && features.hasSmokeTest
      ? ['tests/smoke-architecture.test.mjs']
      : testFiles.slice(0, 12);
    if (targetedTests.length > 0) {
      try {
        await execFileAsync('node', ['--test', ...targetedTests], { cwd: rootAbs, timeout: timeoutMs });
      } catch (err) {
        issues.push({ priority: 'P0', category: 'test_failure', file: targetedTests[0], line: 1, message: String(err.stdout || err.stderr || err.message).slice(0, 260) });
      }
    } else if (features.hasPackageJson) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const testScript = String(pkg?.scripts?.test || '');
        if (testScript && !/no test specified/i.test(testScript)) {
          await execFileAsync('npm', ['test'], { cwd: rootAbs, timeout: timeoutMs });
        }
      } catch (err) {
        issues.push({ priority: 'P0', category: 'test_failure', file: 'package.json', line: 1, message: String(err.stdout || err.stderr || err.message).slice(0, 260) });
      }
    }
  }
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    issues.push(...scanStaticUiIssues(rootAbs, { files }));
    issues.push(...scanWindowsShellBugs(rootAbs, { files }));
  }
  const fingerprinted = sortIssues(issues.map(attachFingerprint));
  const summary = {
    total: fingerprinted.length,
    p0: fingerprinted.filter((i) => i.priority === 'P0').length,
    p1: fingerprinted.filter((i) => i.priority === 'P1').length,
    p2: fingerprinted.filter((i) => i.priority === 'P2').length
  };
  return { ok: summary.total === 0, projectPath: rootAbs, features, issues: fingerprinted, summary };
}
