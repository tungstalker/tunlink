import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkTextForSecrets } from '../src/secret-guard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

function makeTmpDir(prefix = 'tunlink-guide-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForReady(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/guide`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Guide test server did not become ready within ${timeoutMs}ms`);
}

test('secret-guard checkTextForSecrets: rejects leaked secrets and allows normal Vietnamese docs', () => {
  const cleanMd = '# Hướng dẫn TunLink\n\nKhởi chạy trên cổng `48788` và bấm nút **Chat AI**.';
  assert.equal(checkTextForSecrets(cleanMd).ok, true);

  const fakeOpenAi = 'sk-' + 'a'.repeat(30);
  const res1 = checkTextForSecrets(`API Key của tôi là ${fakeOpenAi}`);
  assert.equal(res1.ok, false);
  assert.ok(res1.secretName);

  const fakeGh = 'ghp_' + 'B'.repeat(35);
  const res2 = checkTextForSecrets(`Token GitHub: ${fakeGh}`);
  assert.equal(res2.ok, false);
});

test('HTTP API: /api/guide serves, saves, persists, blocks secrets, and serves UI assets', async (t) => {
  const dir = makeTmpDir();
  const guideFile = path.join(dir, 'docs', 'USER_GUIDE.md');
  fs.mkdirSync(path.dirname(guideFile), { recursive: true });
  fs.writeFileSync(guideFile, '# TunLink Guide Placeholder\n\nSẵn sàng để AI viết.', 'utf8');

  const port = 49100 + Math.floor(Math.random() * 400);
  const discoveryPort = port - 1;
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: path.join(dir, 'data'),
      TUNLINK_GUIDE_PATH: guideFile,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discoveryPort),
      TUNLINK_DISABLE_LAN_DISCOVERY: '1',
      TUNLINK_DISABLE_AUTOUPDATE: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  t.after(async () => {
    try { child.kill('SIGTERM'); } catch {}
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode) return resolve();
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  });

  await waitForReady(baseUrl, 15000);

  // 1. Static HTML, CSS, JS checks
  const [htmlRes, cssRes, jsRes] = await Promise.all([
    fetch(`${baseUrl}/`),
    fetch(`${baseUrl}/guide.css`),
    fetch(`${baseUrl}/guide.js`)
  ]);
  assert.equal(htmlRes.status, 200);
  assert.equal(cssRes.status, 200);
  assert.equal(jsRes.status, 200);
  const html = await htmlRes.text();
  assert.ok(html.includes('id="btn-header-guide"'));
  assert.ok(html.includes('data-tab="tab-guide"'));
  assert.ok(html.includes('id="guide-root"'));
  assert.ok(html.includes('/guide.js'));

  // 2. GET /api/guide returns placeholder content
  const get1 = await fetch(`${baseUrl}/api/guide`);
  assert.equal(get1.status, 200);
  const j1 = await get1.json();
  assert.equal(j1.ok, true);
  assert.equal(j1.exists, true);
  assert.ok(j1.content.includes('TunLink Guide Placeholder'));

  // 3. PUT /api/guide saves new Markdown and persists across GET
  const updatedMd = '# 📖 Hướng dẫn TunLink\n\n## 1. Trang chủ\n- Xem bản đồ Live Topology.\n';
  const putRes = await fetch(`${baseUrl}/api/guide`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: updatedMd })
  });
  assert.equal(putRes.status, 200);
  const putJson = await putRes.json();
  assert.equal(putJson.ok, true);
  assert.equal(putJson.content, updatedMd);

  const get2 = await (await fetch(`${baseUrl}/api/guide`)).json();
  assert.equal(get2.content, updatedMd);
  assert.equal(fs.readFileSync(guideFile, 'utf8'), updatedMd);

  // 4. Reject saving doc containing a leaked token with 400 SECRET_DETECTED
  const fakeSecret = 'sk-' + 'z'.repeat(30);
  const badRes = await fetch(`${baseUrl}/api/guide`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: `# Guide\nKey: ${fakeSecret}` })
  });
  assert.equal(badRes.status, 400);
  const badJson = await badRes.json();
  assert.equal(badJson.code, 'SECRET_DETECTED');
});
