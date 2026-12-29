#!/usr/bin/env node
/**
 * TunLink live QA sweep.
 *
 * Probes a running TunLink instance (default http://127.0.0.1:48788) and reports
 * PASS/FAIL per endpoint. Read-only GETs only, plus optional HTML page checks.
 * Safe to run against production: it never dispatches jobs or mutates config.
 *
 * Usage:
 *   node scripts/qa-live.mjs                    # sweep + report
 *   node scripts/qa-live.mjs --base http://host:port
 *   node scripts/qa-live.mjs --json /tmp/qa.json
 *   node scripts/qa-live.mjs --pages            # also check HTML pages
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const args = process.argv.slice(2);
const getArg = (name, fallback = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (getArg('--base', process.env.TUNLINK_QA_BASE || 'http://127.0.0.1:48788')).replace(/\/$/, '');
const JSON_OUT = getArg('--json', '');
const CHECK_PAGES = args.includes('--pages');
const TIMEOUT_MS = Number(getArg('--timeout', '8000'));

// Endpoints that trigger real work, network calls or writes. Skipped on purpose.
const SKIP_PATTERNS = [
  /\/sync(\/|$)/i, /\/probe/i, /rotate/i, /pull-/i, /\/start-/i, /\/stop-/i, /toggle/i,
  /\/now$/i, /generate/i, /\/test\b/i, /dispatch/i, /\/join/i, /\/leave/i, /\/create/i,
  /\/delete/i, /\/clear/i, /\/reset/i, /\/run\b/i, /exec/i, /self-test/i, /install/i,
  /\/update\b/i, /apply/i, /scan/i, /reindex/i, /fetch-otp/i, /read-otp/i, /login/i,
  /logout/i, /setup/i, /pair/i, /unlock/i, /\/send/i, /\/import/i, /upload/i, /download/i,
  /\/restore/i, /\/backup/i, /\/kill/i, /shutdown/i, /\/reboot/i, /\/emergency/i,
  /\/ask\b/i, /\/chat\b/i, /\/call\b/i, /\/verify\b/i, /\/settle/i, /\/gossip/i,
  /\/handshake/i, /\/truncate/i, /\/cleanup/i, /\/dedupe/i, /\/rebuild/i
];

export function extractRoutes(srcText = null) {
  let src = '';
  if (typeof srcText === 'string') {
    src = srcText;
  } else {
    const parts = [fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8')];
    const routesDir = path.join(ROOT, 'src', 'routes');
    if (fs.existsSync(routesDir)) {
      for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith('.mjs')).sort()) {
        parts.push(fs.readFileSync(path.join(routesDir, file), 'utf8'));
      }
    }
    src = parts.join('\n');
  }
  const routes = new Set();
  const lines = src.split('\n');
  const routeRe = /pathname\s*===\s*'(\/api\/[^']+)'/g;
  for (let i = 0; i < lines.length; i += 1) {
    const win = `${lines[i - 1] || ''} ${lines[i]}`;
    if (!/req\.method\s*===\s*'GET'/.test(win)) continue;
    if (/req\.method\s*===\s*'(?:POST|PUT|DELETE|PATCH)'/.test(win)) continue;
    let m;
    routeRe.lastIndex = 0;
    while ((m = routeRe.exec(lines[i]))) routes.add(m[1]);
  }
  return Array.from(routes).sort();
}

async function probe(urlPath) {
  const url = `${BASE}${urlPath}`;
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: ctrl.signal
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch {}
    return {
      path: urlPath,
      status: res.status,
      ms: Date.now() - started,
      ok: res.status < 400 && (!body || body.ok !== false),
      code: body && body.code ? String(body.code) : '',
      error: body && body.error ? String(body.error).slice(0, 160) : '',
      bytes: text.length
    };
  } catch (err) {
    return {
      path: urlPath,
      status: 0,
      ms: Date.now() - started,
      ok: false,
      code: err.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: String(err.message || err).slice(0, 160),
      bytes: 0
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probePage(pagePath, expectVersion = '', base = BASE) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${base}${pagePath}`, { signal: ctrl.signal, headers: { accept: 'text/html' } });
    const text = await res.text();
    const hasVersion = expectVersion ? text.includes(expectVersion) : true;
    return {
      path: pagePath,
      status: res.status,
      ms: Date.now() - started,
      ok: res.status === 200 && text.length > 500 && hasVersion,
      code: hasVersion ? '' : 'VERSION_MISMATCH',
      error: hasVersion ? '' : `trang không hiển thị ${expectVersion}`,
      bytes: text.length
    };
  } catch (err) {
    return { path: pagePath, status: 0, ms: Date.now() - started, ok: false, code: 'PAGE_ERROR', error: String(err.message || err).slice(0, 160), bytes: 0 };
  } finally {
    clearTimeout(timer);
  }
}

function classify(routes) {
  const safe = [];
  const skipped = [];
  for (const r of routes) {
    if (SKIP_PATTERNS.some((p) => p.test(r))) skipped.push(r);
    else safe.push(r);
  }
  return { safe, skipped };
}

async function main() {
  const health = await probe('/api/health');
  const { safe, skipped } = classify(extractRoutes());

  const results = [];
  for (const route of safe) {
    // Sequential on purpose: a burst of 200 parallel requests would look like an attack
    // and would distort latency numbers on a laptop-class hub.
    results.push(await probe(route));
  }

  const pages = [];
  if (CHECK_PAGES) {
    let versionToken = '';
    try {
      const res = await fetch(`${BASE}/api/health`);
      const body = await res.json();
      if (body.version) versionToken = `v${body.version}`;
    } catch {}
    for (const p of ['/', '/guide', '/terminal']) {
      pages.push(await probePage(p, versionToken));
    }
    for (const p of ['/hub', '/chat', '/products']) {
      pages.push(await probePage(p, ''));
    }
  }

  const failed = results.filter((r) => !r.ok);
  const slow = results.filter((r) => r.ms > 1500).sort((a, b) => b.ms - a.ms).slice(0, 10);

  console.log(`\n=== TunLink live QA @ ${BASE} ===`);
  console.log(`Probed ${results.length} read-only endpoints (${skipped.length} write/action endpoints skipped).`);
  console.log(`PASS ${results.length - failed.length} / FAIL ${failed.length}`);
  if (slow.length) {
    console.log('\nChậm nhất:');
    for (const s of slow) console.log(`  ${s.ms}ms  ${s.path}`);
  }
  if (failed.length) {
    console.log('\nFAIL:');
    for (const f of failed) {
      console.log(`  [${f.status || 'ERR'}] ${f.path}${f.code ? ` (${f.code})` : ''}${f.error ? ` - ${f.error}` : ''}`);
    }
  }
  if (pages.length) {
    console.log('\nTrang HTML:');
    for (const p of pages) console.log(`  ${p.ok ? 'PASS' : 'FAIL'} ${p.path} [${p.status}] ${p.bytes}B ${p.error || ''}`);
  }

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({ base: BASE, at: new Date().toISOString(), health, results, pages, skipped }, null, 2));
    console.log(`\nJSON: ${JSON_OUT}`);
  }
  process.exit(failed.length > 0 ? 1 : 0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('QA sweep crashed:', err);
    process.exit(2);
  });
}
