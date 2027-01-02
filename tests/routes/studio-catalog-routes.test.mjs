import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioCatalogRoutes } from '../../src/routes/studio-catalog-routes.mjs';

function createMockContext(overrides = {}) {
  let sentStatus = 200;
  let sentBody = null;
  let responseHeaders = null;
  let responseEnded = false;

  const res = {
    writeHead(status, headers) {
      sentStatus = status;
      responseHeaders = headers;
    },
    end(payload) {
      responseEnded = true;
      sentBody = payload;
    }
  };

  const ctx = {
    phase: 'auth',
    pathname: '/api/studio/overview',
    url: new URL('http://localhost/api/studio/overview'),
    config: { nodeId: 'test-node', nodeName: 'Test Hub' },
    appVersion: '1.0.0',
    STUDIO_PRODUCTS: [{ id: 'video', name: 'Video Studio' }],
    TOOL_CATEGORIES: ['AI', 'Video'],
    getLinkedNodes: async () => [{ nodeId: 'n1', nodeName: 'Node 1', online: true, isSelf: true }],
    detectLocalStudioApps: async () => [{ id: 'app1', name: 'App 1' }],
    studioModules: {
      listModules: async () => [{ id: 'mod1', name: 'Module 1' }],
      getModuleStatus: async (id) => id === 'mod1' ? { id: 'mod1', status: 'running' } : null,
      installModule: async (id, opts) => ({ mode: opts.mode || 'local', module: { id } }),
      startModule: async (id) => ({ id, status: 'running' }),
      stopModule: async (id) => ({ id, status: 'stopped' }),
      uninstallModule: async (id) => ({ id, status: 'uninstalled' })
    },
    studioCompanions: {
      listCompanions: () => [{ id: 'comp1' }],
      listJobs: () => [{ id: 'job1' }],
      registerCompanion: (b) => ({ id: b.id || 'comp-new', ...b }),
      heartbeatCompanion: (id, b) => ({ id, status: 'active', ...b }),
      claimPendingJobs: () => [{ id: 'job-pending' }],
      completeJob: (compId, jobId, b) => ({ jobId, status: 'completed', ...b })
    },
    getToolsStatus: async () => ({ status: 'ok' }),
    loadToolBenchmarks: () => ({ 'tool-1': { score: 95 } }),
    buildStudioToolsCatalog: () => [{ id: 'tool-1', name: 'Tool 1' }],
    getBestToolByCategory: () => ({ AI: 'tool-1' }),
    runToolBenchmark: async (id) => ({ toolId: id, score: 90 }),
    runAllInstalledBenchmarks: async () => ({ ok: true, benchmarks: {} }),
    rateTool: (rec) => ({ ...rec, rated: true }),
    runLightweightPipeline: async (opts) => ({ ok: true, output: 'result-' + (opts.input || '') }),
    studioStorage: {
      getRouting: () => ({ projectId: 'default', productId: 'video' }),
      setRouting: (b) => b,
      listAvailableTargets: async () => ({ targets: [] }),
      listSavedFiles: () => [{ id: 'file-1' }],
      saveFile: async (payload) => ({ ok: true, saved: payload }),
      readSavedFile: async (id) => id === 'file-1' ? { entry: { filename: 'test.txt', mimeType: 'text/plain' }, buffer: Buffer.from('hello') } : null
    },
    rootDir: process.cwd(),
    dataDir: process.cwd(),
    cloudHub: null,
    nasHost: null,
    sendJson: (resObj, code, data) => {
      sentStatus = code;
      sentBody = data;
    },
    readJsonBody: async () => ({ toolId: 'tool-1', rating: 5 }),
    readStreamLimited: async () => Buffer.from('stream-data'),
    ...overrides
  };

  return { req: { method: 'GET', headers: {} }, res, ctx, getResult: () => ({ status: sentStatus, body: sentBody, headers: responseHeaders, ended: responseEnded }) };
}

test('studio catalog routes ignores non-matching phase or pathname', async () => {
  const { req, res, ctx, getResult } = createMockContext({ phase: 'other', pathname: '/api/studio/overview' });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, false);

  ctx.phase = 'auth';
  ctx.pathname = '/api/other/path';
  const handled2 = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled2, false);
});

test('GET /api/studio/overview returns overview payload successfully', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/overview'
  });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 200);
  assert.equal(resData.body.ok, true);
  assert.equal(resData.body.appVersion, '1.0.0');
  assert.ok(Array.isArray(resData.body.nodes));
});

test('GET /api/studio/tools-catalog returns tools catalog and categories', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tools-catalog',
    url: new URL('http://localhost/api/studio/tools-catalog?refresh=1')
  });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 200);
  assert.equal(resData.body.ok, true);
  assert.ok(Array.isArray(resData.body.categories));
  assert.ok(Array.isArray(resData.body.tools));
});

test('POST /api/studio/tool-benchmarks/run executes benchmark successfully', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/run'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => ({ toolId: 'tool-1' });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 200);
  assert.equal(resData.body.ok, true);
  assert.equal(resData.body.result.toolId, 'tool-1');
});

test('POST /api/studio/tool-benchmarks/run returns 400 when readJsonBody throws', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/run'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => { throw new Error('Invalid JSON body'); };
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 400);
  assert.equal(resData.body.ok, false);
  assert.equal(resData.body.error, 'Invalid JSON body');
});

test('POST /api/studio/tool-benchmarks/run returns 400 when toolId is missing', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/run'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => ({});
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 400);
  assert.equal(resData.body.ok, false);
  assert.equal(resData.body.error, 'Thiếu tham số toolId.');
});

test('POST /api/studio/tool-benchmarks/rate returns 400 when toolId is missing', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/rate'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => ({ rating: 5 });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 400);
  assert.equal(resData.body.ok, false);
  assert.equal(resData.body.error, 'Thiếu tham số toolId.');
});

test('POST /api/studio/tool-benchmarks/rate returns 400 when rating is missing', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/rate'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => ({ toolId: 'tool-1' });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 400);
  assert.equal(resData.body.ok, false);
  assert.equal(resData.body.error, 'Thiếu tham số rating.');
});

test('POST /api/studio/tool-benchmarks/rate returns 400 when readJsonBody throws', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/rate'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => { throw new Error('Parse error'); };
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 400);
  assert.equal(resData.body.ok, false);
  assert.equal(resData.body.error, 'Parse error');
});

test('POST /api/studio/tool-benchmarks/pipeline returns 400 when readJsonBody throws', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/pipeline'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => { throw new Error('Bad request'); };
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 400);
  assert.equal(resData.body.ok, false);
  assert.equal(resData.body.error, 'Bad request');
});

test('POST /api/studio/tool-benchmarks/pipeline executes successfully', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/pipeline'
  });
  req.method = 'POST';
  ctx.readJsonBody = async () => ({ pipeline: 'default', input: 'test-input' });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 200);
  assert.equal(resData.body.ok, true);
  assert.equal(resData.body.output, 'result-test-input');
});

test('POST /api/studio/tool-benchmarks/rate rates tool successfully', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/tool-benchmarks/rate'
  });
  req.method = 'POST';
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 200);
  assert.equal(resData.body.ok, true);
  assert.equal(resData.body.record.rating, 5);
});

test('GET /api/studio/files/preview returns 404 when file not found', async () => {
  const { req, res, ctx, getResult } = createMockContext({
    pathname: '/api/studio/files/preview',
    url: new URL('http://localhost/api/studio/files/preview?id=nonexistent')
  });
  const handled = await handleStudioCatalogRoutes(req, res, ctx);
  assert.equal(handled, true);
  const resData = getResult();
  assert.equal(resData.status, 404);
  assert.equal(resData.body.ok, false);
});
