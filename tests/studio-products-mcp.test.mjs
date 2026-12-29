import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STUDIO_PRODUCTS,
  STUDIO_TOOL_CATALOG,
  buildStudioToolsCatalog,
  invalidateLocalStudioAppsCache,
  detectLocalStudioApps,
  StudioCompanionManager,
  TUNLINK_MCP_TOOLS,
  handleTunLinkMcpRpc,
  isDestructiveCommand
} from '../src/studio-products.mjs';
import { isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('STUDIO_PRODUCTS defines video, game, admin, bridge, design, and web standalone apps', () => {
  const ids = STUDIO_PRODUCTS.map((p) => p.id);
  assert.deepEqual(ids, ['video', 'game', 'admin', 'bridge', 'design', 'web']);
  for (const p of STUDIO_PRODUCTS) {
    assert.ok(p.path.startsWith('/products/'));
    assert.ok(Array.isArray(p.mcpTools) && p.mcpTools.length > 0);
  }
});

test('detectLocalStudioApps caches results and invalidateLocalStudioAppsCache clears cache', async () => {
  invalidateLocalStudioAppsCache();
  const a1 = await detectLocalStudioApps({ force: true });
  const a2 = await detectLocalStudioApps();
  assert.strictEqual(a2, a1);
  invalidateLocalStudioAppsCache();
  const a3 = await detectLocalStudioApps();
  assert.notStrictEqual(a3, a1);
});

test('StudioCompanionManager handles register, heartbeat, enqueue, claim, and complete lifecycle', () => {
  const cm = new StudioCompanionManager({ maxJobs: 10 });
  const comp = cm.registerCompanion({
    id: 'bridge-render-01',
    name: 'Render Farm #1',
    platform: 'linux',
    gpu: 'RTX 5090 (32GB)',
    apps: [{ id: 'blender', name: 'Blender 3D', installed: true }]
  });
  assert.equal(comp.online, true);
  assert.equal(cm.listCompanions().length, 1);

  const job = cm.enqueueJob({
    companionId: comp.id,
    product: 'game',
    app: 'blender',
    action: 'run_python',
    args: { script: 'import bpy\nprint("ok")' }
  });
  assert.equal(job.status, 'queued');

  const claimed = cm.claimPendingJobs(comp.id);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].status, 'running');

  const done = cm.completeJob(comp.id, job.id, {
    ok: true,
    stdout: 'BLENDER_MCP_OK',
    output: { frames: 1 }
  });
  assert.equal(done.status, 'done');
  assert.equal(done.ok, true);
  assert.equal(cm.getJob(job.id).stdout, 'BLENDER_MCP_OK');
});

test('handleTunLinkMcpRpc handles initialize, tools/list, resources, tool execution & destructive command guard', async () => {
  const cm = new StudioCompanionManager();
  cm.registerCompanion({
    id: 'bridge-local',
    name: 'Local Blender Bridge',
    apps: [{ id: 'blender', name: 'Blender 3D', installed: true }]
  });

  const ctx = {
    appVersion: '5.18.82',
    companionManager: cm,
    getLinkedNodes: async () => [
      { nodeId: 'n1', nodeName: 'Ubuntu-Studio', isSelf: true, online: true, platform: 'linux', gpu: { name: 'RTX 3080', vramGb: 10 }, ram: { totalGb: 64 }, ollama: { available: true, activeModel: 'qwen3:8b' } }
    ],
    detectStudioApps: async () => [{ id: 'blender', name: 'Blender 3D', installed: true }],
    callAi: async ({ systemPrompt, prompt }) => ({ ok: true, engine: 'ollama', model: 'qwen3:8b', reply: `SYS(${systemPrompt}): ${prompt}` }),
    runNodeCommand: async ({ command }) => ({ ok: true, stdout: `RAN:${command}` })
  };

  const init = await handleTunLinkMcpRpc({ body: { jsonrpc: '2.0', id: 1, method: 'initialize' }, ctx });
  assert.equal(init.result.serverInfo.name, 'tunlink-mcp-server');

  const list = await handleTunLinkMcpRpc({ body: { jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx });
  assert.equal(list.result.tools.length, TUNLINK_MCP_TOOLS.length);

  const resRead = await handleTunLinkMcpRpc({
    body: { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'tunlink://studio/products' } },
    ctx
  });
  assert.match(resRead.result.contents[0].text, /TunLink Video Studio/);

  const aiCall = await handleTunLinkMcpRpc({
    body: {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'tunlink_ai_generate', arguments: { product: 'video', systemPrompt: 'Director mode', prompt: 'Hello' } }
    },
    ctx
  });
  assert.equal(aiCall.result.structuredContent.ok, true);
  assert.match(aiCall.result.structuredContent.reply, /Director mode/);

  const dispatch = await handleTunLinkMcpRpc({
    body: {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'tunlink_companion_dispatch', arguments: { product: 'game', app: 'blender', action: 'version' } }
    },
    ctx
  });
  assert.equal(dispatch.result.structuredContent.mode, 'bridge-queued');
  assert.equal(dispatch.result.structuredContent.job.app, 'blender');

  // Destructive commands must be blocked
  assert.equal(isDestructiveCommand('rm -rf /'), true);
  assert.equal(isDestructiveCommand('df -h'), false);
  const blocked = await handleTunLinkMcpRpc({
    body: {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'tunlink_run_command', arguments: { command: 'rm -rf /' } }
    },
    ctx
  });
  assert.equal(blocked.result.isError, true);
  assert.equal(blocked.result.structuredContent.blocked, true);
});

test('Server, Dashboard/Chat menus, standalone Products UI & Bridge script are properly wired', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');
  const bridgeJs = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'tunlink-studio-bridge.mjs'), 'utf8');

  const studioCatalogRoutesJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'studio-catalog-routes.mjs'), 'utf8');
  assert.match(serverJs, /\/api\/mcp/);
  assert.match(serverJs, /\/v1\/mcp/);
  assert.match(studioCatalogRoutesJs, /\/api\/studio\/overview/);
  assert.match(studioCatalogRoutesJs, /\/api\/studio\/bridge\/download/);
  assert.match(serverJs, /'products\.html'/);
  assert.match(serverJs, /(?:const\s+)?webCtx\s*=\s*isLocalCompanionRoute/);
  assert.match(serverJs, /login-version\|badge-version/);

  assert.match(indexHtml, /href="\/products"[^>]*>.*Sản phẩm khác/s);
  assert.match(chatHtml, /href="\/products"[^>]*>.*Sản phẩm khác/s);

  assert.match(prodHtml, /id="view-video"/);
  assert.match(prodHtml, /id="view-game"/);
  assert.match(prodHtml, /id="view-admin"/);
  assert.match(prodHtml, /id="view-bridge"/);
  assert.match(prodJs, /fetch\('\/api\/mcp'/);
  assert.match(bridgeJs, /runBridgeAdapter/);
});

test('Sản phẩm khác navigation, mobile drawer href & /slot MCP proxy routes are enabled', () => {
  const appJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');

  assert.equal(isAllowedPortalSlotApiPath('/api/mcp'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/mcp/manifest'), true);
  assert.equal(isAllowedPortalSlotApiPath('/api/studio/overview'), true);

  assert.match(appJs, /#btn-sidebar-products/);
  assert.match(appJs, /resolveProductsTargetUrl/);
  assert.match(appJs, /href === '\/products' \|\| href\.startsWith\('\/products\/'\)/);
  assert.match(chatJs, /#btn-menu-products/);
  assert.match(chatJs, /a\[href="\/products"\]/);
});

test('STUDIO_TOOL_CATALOG and buildStudioToolsCatalog merge live tool, app, bridge & module statuses', () => {
  assert.ok(STUDIO_TOOL_CATALOG.length >= 10);
  const catalog = buildStudioToolsCatalog({
    localApps: [{ id: 'blender', installed: true, version: 'Blender 4.2.0' }],
    toolsStatus: {
      tools: [
        { id: 'ffmpeg', installed: true, version: 'ffmpeg 7.0', installing: false },
        { id: 'edge-tts', installed: false, version: '', installing: true }
      ]
    },
    optionalModules: [
      { id: 'openmotion', localInstalled: true, skillInstalled: false, state: 'installed', installedMb: 120, busy: false }
    ],
    companions: [
      { id: 'br-1', name: 'Render-PC', online: true }
    ]
  });

  const byId = new Map(catalog.map((t) => [t.id, t]));
  assert.equal(byId.get('ffmpeg').installed, true);
  assert.equal(byId.get('ffmpeg').version, 'ffmpeg 7.0');
  assert.equal(byId.get('edge-tts').installing, true);
  assert.equal(byId.get('blender').installed, true);
  assert.equal(byId.get('blender').version, 'Blender 4.2.0');
  assert.equal(byId.get('openmotion').installed, true);
  assert.equal(byId.get('studio-bridge').installed, true);
  assert.match(byId.get('studio-bridge').note, /Render-PC/);
});

test('Studio tools-catalog, guide route, UI hooks & setup guide doc are wired', () => {
  const studioCatalogRoutesJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'routes', 'studio-catalog-routes.mjs'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');
  const guidePath = path.join(ROOT_DIR, 'docs', 'STUDIO_PRODUCTS_SETUP_GUIDE.md');

  assert.match(studioCatalogRoutesJs, /\/api\/studio\/tools-catalog/);
  assert.match(studioCatalogRoutesJs, /\/api\/studio\/guide/);
  assert.match(prodHtml, /id="launcher-tools-grid"/);
  assert.match(prodHtml, /id="studio-guide-modal"/);
  assert.match(prodHtml, /id="video-tools-bar"/);
  assert.match(prodJs, /\/api\/studio\/tools-catalog/);
  assert.match(prodJs, /\/api\/studio\/guide/);
  assert.match(prodHtml, /id="lnk-products-marketplace"/);
  assert.match(prodHtml, /id="btn-launcher-open-marketplace"/);
  assert.match(prodHtml, /\/alliance#alliance-marketplace-panel/);
  assert.match(prodJs, /refreshProductsEconomyBadge/);
  assert.equal(fs.existsSync(guidePath), true, 'Missing docs/STUDIO_PRODUCTS_SETUP_GUIDE.md');
});
