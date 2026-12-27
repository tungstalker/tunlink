import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STUDIO_PRODUCTS } from '../src/studio-products.mjs';
import { StudioEasyAutopilot, StudioWebSiteHost } from '../src/studio-autopilot.mjs';

function makeTmpDir(prefix = 'tunlink-studio-auto-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('STUDIO_PRODUCTS includes design and web alongside video, game, admin, and bridge', () => {
  const ids = STUDIO_PRODUCTS.map((p) => p.id);
  for (const required of ['video', 'game', 'admin', 'bridge', 'design', 'web']) {
    assert.equal(ids.includes(required), true, `Missing product ${required}`);
  }
});

test('StudioEasyAutopilot design mode auto-installs missing tools, outputs SVG deliverable, and blocks unsafe prompts', async () => {
  const tmpDir = makeTmpDir();
  const installed = [];
  try {
    const auto = new StudioEasyAutopilot({
      dataDir: tmpDir,
      detectAppsFn: async () => [{ id: 'svgo', installed: false }, { id: 'resvg', installed: true }],
      installToolFn: async (toolId) => { installed.push(toolId); return { ok: true }; },
      callAiFn: async () => ({
        ok: true,
        engine: 'local-ai',
        model: 'qwen2.5-coder:7b',
        reply: '```svg\n<svg xmlns="http://www.w3.org/2000/svg" width="1050" height="600"><rect width="1050" height="600" fill="#111"/><text x="50" y="100" fill="#fff">TunLink Namecard</text></svg>\n```'
      })
    });

    const out = await auto.run({
      productId: 'design',
      prompt: 'Thiết kế namecard TunLink hiện đại',
      mode: 'easy'
    });
    assert.equal(out.ok, true);
    assert.equal(installed.includes('svgo'), true);
    assert.equal(out.artifacts.length >= 1, true);
    assert.equal(out.artifacts[0].name.endsWith('.svg'), true);
    assert.equal(fs.existsSync(path.join(auto.outputsDir, out.artifacts[0].relPath)), true);

    // Safety guard blocks destructive prompt
    const blocked = await auto.run({
      productId: 'design',
      prompt: 'Run rm -rf /media/tun/HDD/data',
      mode: 'easy'
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SAFETY_BLOCKED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('StudioEasyAutopilot web mode writes HTML/CSS/JS, boots live HTTP server returning 200, and stops cleanly', async () => {
  const tmpDir = makeTmpDir();
  const host = new StudioWebSiteHost({ portStart: 49200, portEnd: 49250, getLanIpFn: () => '127.0.0.1' });
  try {
    const auto = new StudioEasyAutopilot({
      dataDir: tmpDir,
      webHost: host,
      callAiFn: async () => ({
        ok: true,
        engine: 'local-ai',
        model: 'qwen2.5-coder:7b',
        reply: '```json\n{"title":"Demo Coffee","files":{"index.html":"<!doctype html><html><body><h1>Demo Coffee Live</h1></body></html>","styles.css":"body{background:#111;color:#fff}","app.js":"console.log(1);"}}\n```'
      })
    });

    const out = await auto.run({
      productId: 'web',
      prompt: 'Làm website giới thiệu quán cà phê Demo Coffee',
      mode: 'easy',
      enableFreeDomain: false
    });
    assert.equal(out.ok, true);
    assert.ok(out.site?.localUrl);
    assert.equal(out.artifacts.length, 3);

    const res = await fetch(`${out.site.localUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.equal(html.includes('Demo Coffee Live'), true);

    const stop = await host.stopSite(out.site.siteId);
    assert.equal(stop.ok, true);
    assert.equal(host.listSites().length, 0);
  } finally {
    await host.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
