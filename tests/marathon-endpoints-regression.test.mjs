import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const serverSrc = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('all marathon reliability & evolution API endpoints are registered in server.mjs', () => {
  const routes = [
    '/api/metrics',
    '/api/ai-bus/drain',
    '/api/ai-bus/telemetry',
    '/api/chat/resume',
    '/api/chat/resumable',
    '/api/self-evolve/self-control',
    '/api/self-evolve/roadmap',
    '/api/self-evolve/plan-roadmap',
    '/api/self-evolve/run-cycle',
    '/api/self-evolve/bugs',
    '/api/self-evolve/bugs/scan'
  ];
  for (const r of routes) {
    assert.ok(serverSrc.includes(`'${r}'`), `missing route ${r} in src/server.mjs`);
  }
});

test('all marathon client scripts exist and are wired in public/index.html', () => {
  const scripts = [
    '/tab-lock.js',
    '/workspace-tabs-bar.js',
    '/command-palette.js'
  ];
  for (const s of scripts) {
    assert.ok(indexHtml.includes(`<script src="${s}"></script>`), `missing script tag for ${s}`);
    const filePath = new URL(`../public${s}`, import.meta.url);
    assert.ok(fs.existsSync(filePath), `missing file public${s}`);
  }
  const tlIdx = indexHtml.indexOf('<script src="/tab-lock.js"></script>');
  const appIdx = indexHtml.indexOf('<script src="/app.js"></script>');
  assert.ok(tlIdx > 0 && appIdx > tlIdx, 'tab-lock.js must load before app.js');
});

test('4-way version sync matches across package.json, server.mjs, and index.html', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const srvMatch = serverSrc.match(/(?:const|let)\s+APP_VERSION\s*=\s*'([^']+)';/);
  const loginMatch = indexHtml.match(/<span id="login-version"[^>]*>v([^<]+)<\/span>/);
  const badgeMatch = indexHtml.match(/<span id="badge-version"[^>]*>v([^<]+)<\/span>/);
  assert.ok(srvMatch && loginMatch && badgeMatch);
  assert.equal(srvMatch[1], pkg.version);
  assert.equal(loginMatch[1], pkg.version);
  assert.equal(badgeMatch[1], pkg.version);
});

test('chat.html includes Ctrl+K command palette script and styles', () => {
  const chatHtml = fs.readFileSync(new URL('../public/chat.html', import.meta.url), 'utf8');
  assert.match(chatHtml, /<script src="\/command-palette\.js"><\/script>/);
  const chatCss = fs.readFileSync(new URL('../public/chat.css', import.meta.url), 'utf8');
  assert.match(chatCss, /\.tl-cmd-backdrop/);
});
