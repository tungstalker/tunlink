import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('public/chat.html places Swarm Auto-Escalate & Evolve Strip inside #composer-extras-wrap', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const extrasStart = html.indexOf('id="composer-extras-wrap"');
  const queueStart = html.indexOf('id="chat-live-downloads-bar"');
  assert.ok(extrasStart !== -1 && queueStart > extrasStart);
  const extrasBlock = html.slice(extrasStart, queueStart);

  for (const id of [
    'chat-evolve-strip',
    'chk-chat-auto-escalate',
    'btn-chat-ask-gemini-web',
    'btn-chat-ask-chatgpt-web',
    'btn-chat-run-evolve',
    'lnk-chat-open-products',
    'chat-evolve-strip-status'
  ]) {
    assert.match(extrasBlock, new RegExp(`id="${id}"`), `Missing #${id} inside #composer-extras-wrap`);
  }
});

test('public/chat.js wires initChatSwarmEvolveStrip using safeReadJson and projectId propagation', () => {
  const js = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  assert.match(js, /function initChatSwarmEvolveStrip\(/);
  assert.match(js, /initChatSwarmEvolveStrip\(\);/);
  assert.match(js, /\/api\/swarm\/escalate\/status/);
  assert.match(js, /\/api\/swarm\/escalate\/policy/);
  assert.match(js, /\/api\/studio\/web-ai\/ask/);
  assert.match(js, /\/api\/evolve\/workflows\/run/);
  assert.match(js, /\/products\?projectId=/);
  assert.match(js, /safeReadJson\(res\)/);
  assert.match(js, /LOGIN_REQUIRED/);
  assert.match(js, /CHALLENGE_DETECTED/);
});

test('public/chat.css defines responsive .chat-evolve-strip styles', () => {
  const css = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.css'), 'utf8');
  assert.match(css, /\.chat-evolve-strip\s*\{/);
  assert.match(css, /\.chat-evolve-toggle\s*\{/);
  assert.match(css, /\.chat-evolve-status\s*\{/);
});

test('public/products.js honors ?projectId= query parameter without altering refreshOverview', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');
  assert.match(src, /URLSearchParams\(window\.location\.search\)\.get\('projectId'\)/);
});
