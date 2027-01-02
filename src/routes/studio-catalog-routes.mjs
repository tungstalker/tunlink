/**
 * Modular routes for `/api/studio/{overview,tools-catalog,tool-benchmarks*,guide,evolution-plan,bridge/download,companions*,modules*,routing,folders,files*,upload,export}`.
 */
import fs from 'node:fs';
import path from 'node:path';

export async function handleStudioCatalogRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!pathname.startsWith('/api/studio/')) return false;

  const {
    url, config = {}, sendJson, readJsonBody, readStreamLimited,
    dataDir, rootDir, appVersion, getLinkedNodes, detectLocalStudioApps,
    studioModules, STUDIO_PRODUCTS, studioCompanions, getToolsStatus,
    loadToolBenchmarks, buildStudioToolsCatalog, TOOL_CATEGORIES,
    getBestToolByCategory, LIGHTWEIGHT_ALTERNATIVE_CATALOG, runToolBenchmark,
    runAllInstalledBenchmarks, rateTool, runLightweightPipeline,
    studioStorage, cloudHub, nasHost
  } = ctx;

  if (req.method === 'GET' && pathname === '/api/studio/overview') {
    const [nodes, apps, optionalModules] = await Promise.all([
      getLinkedNodes().catch(() => []),
      detectLocalStudioApps().catch(() => []),
      studioModules.listModules().catch(() => [])
    ]);
    sendJson(res, 200, {
      ok: true, appVersion,
      hubNode: { nodeId: config.nodeId, nodeName: config.nodeName },
      products: STUDIO_PRODUCTS, optionalModules, localApps: apps,
      companions: studioCompanions.listCompanions(),
      recentJobs: studioCompanions.listJobs({ limit: 30 }),
      nodes: nodes.map((n) => ({
        nodeId: n.nodeId, nodeName: n.nodeName, isSelf: Boolean(n.isSelf), online: Boolean(n.online),
        platform: n.platform, gpu: n.gpu?.name || '', vramGb: n.gpu?.vramGb || 0, ramGb: n.ram?.totalGb || 0,
        preferredLocalEngine: n.preferredLocalEngine || 'auto',
        activeEngine: n.basalt?.available ? 'basalt' : (n.magnitude?.available ? 'magnitude' : (n.strata?.available ? 'strata' : (n.ollama?.available ? 'ollama' : 'none')))
      }))
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/tools-catalog') {
    const force = url.searchParams.get('refresh') === '1';
    const [localApps, toolsStatus, optionalModules] = await Promise.all([
      detectLocalStudioApps().catch(() => []),
      getToolsStatus({ force }).catch(() => null),
      studioModules.listModules().catch(() => [])
    ]);
    const tools = buildStudioToolsCatalog({
      localApps, toolsStatus, optionalModules,
      companions: studioCompanions.listCompanions(),
      benchmarks: loadToolBenchmarks(dataDir)
    });
    sendJson(res, 200, { ok: true, categories: TOOL_CATEGORIES, tools, leaderboard: getBestToolByCategory(dataDir) });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/tool-benchmarks') {
    sendJson(res, 200, { ok: true, categories: TOOL_CATEGORIES, catalog: LIGHTWEIGHT_ALTERNATIVE_CATALOG, benchmarks: loadToolBenchmarks(dataDir), leaderboard: getBestToolByCategory(dataDir) });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/tool-benchmarks/run') {
    try {
      const body = await readJsonBody(req);
      const cleanId = String(body?.toolId || '').trim().toLowerCase();
      if (!cleanId) {
        sendJson(res, 400, { ok: false, error: 'Thiếu tham số toolId.' });
        return true;
      }
      const result = await runToolBenchmark(cleanId, { dataDir });
      sendJson(res, 200, { ok: true, result, leaderboard: getBestToolByCategory(dataDir) });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi benchmark công cụ.' });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/tool-benchmarks/rate') {
    try {
      const body = await readJsonBody(req);
      if (!body?.toolId) {
        sendJson(res, 400, { ok: false, error: 'Thiếu tham số toolId.' });
        return true;
      }
      if (body?.rating == null) {
        sendJson(res, 400, { ok: false, error: 'Thiếu tham số rating.' });
        return true;
      }
      const record = rateTool({ toolId: body.toolId, rating: body.rating, note: body?.note || '', dataDir });
      sendJson(res, 200, { ok: true, record, leaderboard: getBestToolByCategory(dataDir) });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi đánh giá công cụ.' });
    }
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/tool-benchmarks/pipeline') {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, await runLightweightPipeline({ pipeline: body?.pipeline, input: body?.input || '', cleanup: body?.cleanup !== false }));
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Lỗi chạy lightweight pipeline.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/guide') {
    const guidePath = path.join(rootDir, 'docs', 'STUDIO_PRODUCTS_SETUP_GUIDE.md');
    const markdown = fs.existsSync(guidePath) ? fs.readFileSync(guidePath, 'utf8') : '# Hướng dẫn cấu hình TunLink Studio Hub\n\nTài liệu đang được cập nhật.';
    sendJson(res, 200, { ok: true, title: 'Hướng dẫn cấu hình TunLink Sản phẩm khác', path: 'docs/STUDIO_PRODUCTS_SETUP_GUIDE.md', markdown });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/evolution-plan') {
    const planPath = path.join(rootDir, 'docs', 'TUNLINK_EVALUATION_AND_EVOLUTION_PLAN.md');
    const markdown = fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf8') : '# Kế hoạch đánh giá & tiến hóa TunLink\n\nĐang cập nhật.';
    sendJson(res, 200, { ok: true, title: 'Đánh giá TunLink & Kế hoạch Tự tiến hóa Swarm', path: 'docs/TUNLINK_EVALUATION_AND_EVOLUTION_PLAN.md', markdown });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/bridge/download') {
    const bridgePath = path.join(rootDir, 'scripts', 'tunlink-studio-bridge.mjs');
    if (!fs.existsSync(bridgePath)) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy file tunlink-studio-bridge.mjs.' }); return true; }
    const raw = fs.readFileSync(bridgePath);
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Disposition': 'attachment; filename="tunlink-studio-bridge.mjs"',
      'Content-Length': raw.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store'
    });
    res.end(raw);
    return true;
  }

  if (pathname === '/api/studio/companions/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    sendJson(res, 200, { ok: true, companion: studioCompanions.registerCompanion(body || {}) });
    return true;
  }
  if (pathname.startsWith('/api/studio/companions/')) {
    const parts = pathname.slice('/api/studio/companions/'.length).split('/').filter(Boolean);
    const companionId = decodeURIComponent(parts[0] || '');
    if (parts[1] === 'heartbeat' && req.method === 'POST') {
      sendJson(res, 200, { ok: true, companion: studioCompanions.heartbeatCompanion(companionId, (await readJsonBody(req)) || {}) });
      return true;
    }
    if (parts[1] === 'jobs' && parts.length === 2 && req.method === 'GET') {
      sendJson(res, 200, { ok: true, jobs: studioCompanions.claimPendingJobs(companionId) });
      return true;
    }
    if (parts[1] === 'jobs' && parts[3] === 'result' && req.method === 'POST') {
      const jobId = decodeURIComponent(parts[2] || '');
      sendJson(res, 200, { ok: true, job: studioCompanions.completeJob(companionId, jobId, (await readJsonBody(req)) || {}) });
      return true;
    }
  }

  if (pathname === '/api/studio/modules' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, modules: await studioModules.listModules().catch(() => []) });
    return true;
  }
  if (pathname.startsWith('/api/studio/modules/')) {
    const parts = pathname.slice('/api/studio/modules/'.length).split('/').filter(Boolean);
    const modId = decodeURIComponent(parts[0] || '');
    const action = parts[1] || 'status';
    try {
      if (action === 'status' && req.method === 'GET') {
        const mod = await studioModules.getModuleStatus(modId);
        if (!mod) sendJson(res, 404, { ok: false, error: `Không tìm thấy module: ${modId}` });
        else sendJson(res, 200, { ok: true, module: mod });
        return true;
      }
      if (action === 'install' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = await studioModules.installModule(modId, { mode: body?.mode, port: body?.port });
        sendJson(res, 202, { ok: true, started: true, mode: result.mode, module: result.module });
        return true;
      }
      if (action === 'start' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, module: await studioModules.startModule(modId, { port: body?.port }) });
        return true;
      }
      if (action === 'stop' && req.method === 'POST') {
        sendJson(res, 200, { ok: true, module: await studioModules.stopModule(modId) });
        return true;
      }
      if (action === 'uninstall' && req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { ok: true, module: await studioModules.uninstallModule(modId, { target: body?.target }) });
        return true;
      }
      sendJson(res, 404, { ok: false, error: 'Endpoint module không hợp lệ.' });
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, error: err?.message || 'Lỗi xử lý module.' });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/studio/routing') {
    const projectId = url.searchParams.get('projectId') || 'default';
    const productId = url.searchParams.get('productId') || 'video';
    sendJson(res, 200, { ok: true, routing: studioStorage.getRouting({ projectId, productId }) });
    return true;
  }
  if (req.method === 'POST' && pathname === '/api/studio/routing') {
    try {
      sendJson(res, 200, { ok: true, routing: studioStorage.setRouting((await readJsonBody(req)) || {}) });
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, code: err?.code || 'ROUTING_ERROR', error: err?.message || 'Lỗi lưu cấu hình thư mục.' });
    }
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/folders') {
    sendJson(res, 200, { ok: true, ...(await studioStorage.listAvailableTargets({ projects: config.projects || [], cloudHub, nasHost })) });
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/files') {
    sendJson(res, 200, {
      ok: true,
      files: studioStorage.listSavedFiles({
        projectId: url.searchParams.get('projectId') || '',
        productId: url.searchParams.get('productId') || '',
        role: url.searchParams.get('role') || '',
        limit: Number(url.searchParams.get('limit') || 50)
      })
    });
    return true;
  }
  if (req.method === 'POST' && (pathname === '/api/studio/upload' || pathname === '/api/studio/export')) {
    const role = pathname === '/api/studio/export' ? 'export' : 'inbox';
    try {
      const ctype = String(req.headers['content-type'] || '').toLowerCase();
      let payload = {};
      if (ctype.includes('application/json')) {
        payload = await readJsonBody(req, 32 * 1024 * 1024);
      } else {
        payload = {
          projectId: url.searchParams.get('projectId') || 'default',
          productId: url.searchParams.get('productId') || 'video',
          filename: decodeURIComponent(String(req.headers['x-filename'] || url.searchParams.get('filename') || 'upload.bin')),
          mimeType: String(req.headers['content-type'] || url.searchParams.get('mimeType') || 'application/octet-stream'),
          prompt: url.searchParams.get('prompt') || '',
          buffer: await readStreamLimited(req, 32 * 1024 * 1024)
        };
      }
      sendJson(res, 200, await studioStorage.saveFile({ ...payload, role, projects: config.projects || [], cloudHub, nasHost }));
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { ok: false, code: err?.code || 'STUDIO_FILE_ERROR', error: err?.message || 'Lỗi lưu file Studio.' });
    }
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/studio/files/preview') {
    const loaded = await studioStorage.readSavedFile(url.searchParams.get('id') || '', { cloudHub }).catch(() => null);
    if (!loaded) { sendJson(res, 404, { ok: false, error: 'Không tìm thấy file Studio.' }); return true; }
    const safeName = String(loaded.entry.filename || 'file').replace(/["\r\n]/g, '_');
    const rawMime = String(loaded.entry.mimeType || 'application/octet-stream').trim().toLowerCase();
    const isActiveMarkup = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml)\b/i.test(rawMime) || /\.(html?|xhtml|svg|xml)$/i.test(safeName);
    const disposition = isActiveMarkup ? 'attachment' : 'inline';
    res.writeHead(200, {
      'Content-Type': loaded.entry.mimeType || 'application/octet-stream',
      'Content-Length': loaded.buffer.length,
      'Content-Disposition': `${disposition}; filename="${safeName}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, max-age=300'
    });
    res.end(loaded.buffer);
    return true;
  }

  return false;
}
