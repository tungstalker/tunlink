import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRdpFileContent, detectRustDesk } from '../src/integrations.mjs';
import { getSystemProfile, invalidateSystemProfileCache } from '../src/system.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('buildRdpFileContent generates valid CRLF .rdp payload for any OS client', () => {
  const txt = buildRdpFileContent({ host: '100.64.10.22', port: 3390, username: 'admin' });
  assert.match(txt, /^full address:s:100\.64\.10\.22:3390\r\n/);
  assert.match(txt, /\r\nusername:s:admin\r\n/);
  assert.match(txt, /\r\nredirectclipboard:i:1\r\n/);
  assert.throws(() => buildRdpFileContent({ host: '' }), /Thiếu địa chỉ IP/);
});

test('getSystemProfile caches briefly and respects invalidateSystemProfileCache', async () => {
  invalidateSystemProfileCache();
  const cfg = {
    nodeId: 'node-cache-test',
    nodeName: 'CacheNode-A',
    defaultNodeName: 'CacheNode-A',
    httpPort: 48788,
    ollamaUrl: 'http://127.0.0.1:19999',
    activeModel: 'qwen3:8b',
    defaultModel: 'qwen3:8b',
    projects: []
  };
  const p1 = await getSystemProfile(cfg, { busy: false, currentTask: null });
  assert.equal(p1.nodeName, 'CacheNode-A');
  assert.equal(p1.activeModel, 'qwen3:8b');

  cfg.nodeName = 'CacheNode-B';
  cfg.activeModel = 'deepseek-r1:8b';
  const p2 = await getSystemProfile(cfg, { busy: false, currentTask: null });
  assert.equal(p2.nodeName, 'CacheNode-B');
  assert.equal(p2.activeModel, 'deepseek-r1:8b');

  invalidateSystemProfileCache();
  const p3 = await getSystemProfile(cfg, { busy: false, currentTask: null }, { force: true });
  assert.equal(p3.nodeName, 'CacheNode-B');
});

test('detectRustDesk runs cleanly and exposes installed/id/download metadata', async () => {
  const st = await detectRustDesk({ rustdesk: { id: '555666777', password: '' } }, true);
  assert.equal(typeof st.installed, 'boolean');
  assert.equal(st.id, '555666777');
  assert.match(st.downloadUrl, /github\.com\/rustdesk\/rustdesk/);
});

test('Frontend 1-click model switchers, remote buttons, and visibility throttling contracts exist', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const wldJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'worklog-daily.js'), 'utf8');
  const themeCss = fs.readFileSync(path.join(ROOT_DIR, 'public', 'theme.css'), 'utf8');

  assert.match(indexHtml, /id="home-detail-model-select"/);
  assert.match(indexHtml, /id="btn-rdp-download-file"/);
  assert.match(indexHtml, /id="btn-remote-rustdesk"/);
  assert.match(indexHtml, /id="btn-remote-crossdesk"/);
  assert.match(indexHtml, /id="remote-overlay-actions"/);
  assert.match(indexHtml, /id="pull-model-suggestions"/);
  assert.match(chatHtml, /id="hdr-quick-model"/);

  assert.match(appJs, /hmc-model-row/);
  assert.match(appJs, /hmc-remote-row/);
  assert.match(appJs, /window\.switchNodeModel\s*=\s*async function\s*\(nodeId,\s*explicitModel/);
  assert.match(appJs, /document\.hidden/);
  assert.match(chatJs, /hdr-quick-model/);
  assert.match(chatJs, /document\.hidden/);
  assert.match(wldJs, /document\.hidden/);
  assert.match(themeCss, /\.hmc-model-select/);
  assert.match(themeCss, /\.hdr-model-select/);
});

test('Live HTTP smoke: /api/mesh/nodes, /api/mesh/remote/rdp-file, remote CrossDesk/RustDesk info, and /api/chat/lead', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ux-remote-'));
  const port = 51000 + Math.floor(Math.random() * 7000);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-ux-smoke',
      nodeName: 'UX-Smoke',
      defaultNodeName: 'UX-Smoke',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: {},
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
      rustdesk: { id: '998877665', password: '' },
      crossdesk: { id: '123456789', password: '', directPort: 52888, webUrl: 'https://web.crossdesk.cn/' },
      rdpCredentials: { username: 'smokeuser', password: '', port: 3389 },
      trustedPeers: {},
      blockedPeers: [],
      manualPeers: [],
      projects: []
    }, null, 2),
    'utf8'
  );

  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'src', 'server.mjs')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: tmpDir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discPort)
    },
    stdio: 'ignore'
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server should start cleanly');

    const nodesRes = await fetch(`${baseUrl}/api/mesh/nodes`);
    assert.equal(nodesRes.status, 200);
    const nodesData = await nodesRes.json();
    assert.ok(Array.isArray(nodesData.nodes) && nodesData.nodes.length >= 1);

    const rdpFileRes = await fetch(`${baseUrl}/api/mesh/remote/rdp-file?nodeId=node-ux-smoke`);
    assert.equal(rdpFileRes.status, 200);
    assert.match(rdpFileRes.headers.get('content-type') || '', /application\/x-rdp/i);
    assert.match(rdpFileRes.headers.get('content-disposition') || '', /attachment; filename="tunlink-UX-Smoke\.rdp"/i);
    const rdpBody = await rdpFileRes.text();
    assert.match(rdpBody, /full address:s:[^:]+:3389/);
    assert.match(rdpBody, /username:s:smokeuser/);

    const rdSelfRes = await fetch(`${baseUrl}/api/mesh/remote/rustdesk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: 'node-ux-smoke', clientSideOnly: true })
    });
    assert.equal(rdSelfRes.status, 200);
    const rdSelfData = await rdSelfRes.json();
    assert.equal(rdSelfData.ok, true);
    assert.equal(rdSelfData.targetId, '998877665');
    assert.equal(rdSelfData.uri, 'rustdesk://connection/new/998877665');

    const cdSelfRes = await fetch(`${baseUrl}/api/mesh/remote/crossdesk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: 'node-ux-smoke', mode: 'web' })
    });
    assert.equal(cdSelfRes.status, 200);
    const cdSelfData = await cdSelfRes.json();
    assert.equal(cdSelfData.ok, true);
    assert.equal(cdSelfData.targetId, '123456789');
    assert.equal(cdSelfData.webUrl, 'https://web.crossdesk.cn/');

    const leadRes = await fetch(`${baseUrl}/api/chat/lead`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId: 'node-ux-smoke', engine: 'local-ai', model: 'qwen3:8b' })
    });
    assert.equal(leadRes.status, 200);
    const leadData = await leadRes.json();
    assert.equal(leadData.ok, true);
    assert.equal(leadData.leadAi?.model, 'qwen3:8b');
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
