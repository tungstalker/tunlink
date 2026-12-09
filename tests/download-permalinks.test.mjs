import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('Public /download permalink center and binary installer permalinks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-dl-test-'));
  const port = 49320 + Math.floor(Math.random() * 400);
  const discPort = port + 1;

  fs.writeFileSync(
    path.join(tmpDir, 'tunlink.config.json'),
    JSON.stringify({
      nodeId: 'node-dl-smoke',
      nodeName: 'DL-Smoke',
      defaultNodeName: 'DL-Smoke',
      pairPassword: '123-456',
      controlPin: '123-456',
      controlAclInitialized: true,
      controlAllowedPeers: {},
      httpPort: port,
      discoveryPort: discPort,
      autoUpdate: false,
      autoPush: false,
      enableLanBroadcast: false,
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
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`${baseUrl}/api/health`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Isolated server should start');

    for (const pagePath of ['/download', '/download/', '/1/download']) {
      const res = await fetch(`${baseUrl}${pagePath}`);
      assert.equal(res.status, 200, `${pagePath} should return 200`);
      assert.match(res.headers.get('content-type') || '', /text\/html/i);
      const html = await res.text();
      assert.match(html, /\/download\/windows/);
      assert.match(html, /\/download\/desktop/);
      assert.match(html, /TunLink-Setup\.exe/);
      assert.match(html, /href="\/chat"/);
      assert.match(html, /window\.__onDesktopUpdateResult/);
      const hasApk = fs.existsSync(path.join(ROOT_DIR, 'mobile', 'dist', 'tunlink-agent.apk'));
      if (!hasApk) {
        assert.doesNotMatch(html, /href="\/api\/mobile\/apk"[^>]*download="TunLink-Agent\.apk"/i);
      }
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch, `${pagePath} should include inline script`);
      assert.doesNotThrow(() => new Function(scriptMatch[1]), `${pagePath} inline script must parse without syntax errors`);
      assert.match(scriptMatch[1], /isMobile\s*\|\|\s*isApk/, `${pagePath} inline script should bypass blob download for mobile and APK`);
    }

    if (fs.existsSync(path.join(ROOT_DIR, 'mobile', 'dist', 'tunlink-agent.apk'))) {
      const headApk = await fetch(`${baseUrl}/tunlink-agent.apk`, { method: 'HEAD' });
      assert.equal(headApk.status, 200);
      assert.match(headApk.headers.get('content-type') || '', /application\/vnd\.android\.package-archive/i);
      assert.match(headApk.headers.get('content-disposition') || '', /attachment;\s*filename="tunlink-agent\.apk"/i);
      assert.equal((headApk.headers.get('x-content-type-options') || '').toLowerCase(), 'nosniff');
    }

    const headWin = await fetch(`${baseUrl}/download/windows`, { method: 'HEAD' });
    assert.equal(headWin.status, 200);
    assert.match(headWin.headers.get('content-disposition') || '', /filename="TunLink-Setup\.exe"/);

    const winRes = await fetch(`${baseUrl}/download/windows`);
    assert.equal(winRes.status, 200);
    assert.match(winRes.headers.get('content-disposition') || '', /filename="TunLink-Setup\.exe"/);
    const winBuf = Buffer.from(await winRes.arrayBuffer());
    assert.equal(winBuf.subarray(0, 2).toString('ascii'), 'MZ');

    const deskRes = await fetch(`${baseUrl}/download/desktop`);
    assert.equal(deskRes.status, 200);
    assert.match(deskRes.headers.get('content-disposition') || '', /filename="TunLink-Desktop\.exe"/);
    const deskBuf = Buffer.from(await deskRes.arrayBuffer());
    assert.equal(deskBuf.subarray(0, 2).toString('ascii'), 'MZ');

    const linuxRes = await fetch(`${baseUrl}/download/linux`);
    assert.equal(linuxRes.status, 200);
    assert.match(linuxRes.headers.get('content-type') || '', /text\/plain/i);
    const linuxText = await linuxRes.text();
    assert.ok(linuxText.startsWith('#!/usr/bin/env bash'));
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});
