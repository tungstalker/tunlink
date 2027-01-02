import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fetchTunLinkDevSummary, handleTunLinkDevSummaryRoute, resetDevPeerCache } from '../src/routes/tunlink-dev-summary.mjs';

function mockJsonResponse(body, ok = true, status = 200) {
  return {
    ok,
    status,
    async json() {
      return body;
    }
  };
}

test('fetchTunLinkDevSummary maps status, active runs, workers, sorted nodes, history and stats', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/status')) {
      return mockJsonResponse({
        ok: true,
        version: '0.2.0',
        targetVersion: '5.25.526',
        uptimeSec: 3660,
        pid: 1234,
        memory: { rssMb: 128.4 },
        loop: { enabled: true, running: true },
        githubRelease: { pendingCount: 2, lastVersion: '5.25.525' },
        activeRuns: [
          {
            id: 'evo-1',
            lane: 1,
            stage: 'patch',
            currentRound: 2,
            goal: 'Fix routing bug',
            targetFiles: ['src/routing/a.mjs', 'b.mjs', 'c.mjs', 'd.mjs', 'e.mjs'],
            startedAt: '2027-01-01T00:00:00.000Z'
          }
        ],
        activeWorkers: [
          { runId: 'evo-1', nodeName: 'RTX 3060', model: 'qwen2.5-coder:7b', role: 'CODER', stage: 'patch' }
        ]
      });
    }
    if (url.endsWith('/api/fleet')) {
      return mockJsonResponse({
        nodes: [
          { nodeId: 'n-off', nodeName: 'OldPC', online: false, busy: false, activeTaskCount: 0 },
          { nodeId: 'n-on', nodeName: 'MacMini', online: true, busy: false, activeTaskCount: 0, activeModel: 'qwen4' },
          { nodeId: 'n-busy', nodeName: 'TunU3080', online: true, busy: false, devOwnedBusy: true, activeTaskCount: 2, gpuUtilPercent: 55 }
        ]
      });
    }
    if (url.endsWith('/api/runs')) {
      const completed = Array.from({ length: 12 }, (_, i) => ({
        id: `done-${i}`,
        status: i % 3 === 0 ? 'failed' : 'approved',
        lane: (i % 2) + 1,
        stage: 'test',
        goal: `Goal ${i}`,
        changedFiles: ['a.mjs'],
        durationMs: 10000 + i,
        finishedAt: '2027-01-01T01:00:00.000Z',
        promotion: { commit: `abc${i}` },
        error: i % 3 === 0 ? 'Gate failed' : ''
      }));
      return mockJsonResponse({
        ok: true,
        runs: [{ id: 'evo-1', status: 'running' }, ...completed]
      });
    }
    throw new Error(`Unexpected url: ${url}`);
  };

  const out = await fetchTunLinkDevSummary({ baseUrl: 'http://127.0.0.1:4999', fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.running, true);
  assert.equal(out.targetVersion, '5.25.526');
  assert.equal(out.loopRunning, true);
  assert.equal(out.githubRelease.pendingCount, 2);
  assert.equal(out.activeRuns.length, 1);
  assert.equal(out.activeRuns[0].targetFiles.length, 4);
  assert.equal(out.activeWorkers.length, 1);
  assert.deepEqual(out.activeNodes.map((n) => n.nodeId), ['n-busy', 'n-on', 'n-off']);
  assert.equal(out.history.length, 10);
  assert.deepEqual(out.stats, { approved: 8, failed: 4, total: 12 });
});

test('fetchTunLinkDevSummary returns offline fallback on error', async () => {
  const out = await fetchTunLinkDevSummary({
    baseUrl: 'http://127.0.0.1:4999',
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    }
  });
  assert.equal(out.ok, true);
  assert.equal(out.running, false);
  assert.equal(out.error, 'ECONNREFUSED');
  assert.deepEqual(out.activeRuns, []);
  assert.deepEqual(out.activeNodes, []);
  assert.deepEqual(out.history, []);
  assert.deepEqual(out.stats, { approved: 0, failed: 0, total: 0 });
});

test('handleTunLinkDevSummaryRoute matches auth GET /api/tunlink-dev/summary only', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('offline');
  };
  try {
    assert.equal(await handleTunLinkDevSummaryRoute({ method: 'GET' }, {}, { phase: 'public', pathname: '/api/tunlink-dev/summary' }), false);
    assert.equal(await handleTunLinkDevSummaryRoute({ method: 'POST' }, {}, { phase: 'auth', pathname: '/api/tunlink-dev/summary' }), false);
    assert.equal(await handleTunLinkDevSummaryRoute({ method: 'GET' }, {}, { phase: 'auth', pathname: '/api/other' }), false);

    let sent = null;
    const matched = await handleTunLinkDevSummaryRoute(
      { method: 'GET' },
      {},
      {
        phase: 'auth',
        pathname: '/api/tunlink-dev/summary',
        sendJson: (_res, code, body) => { sent = { code, body }; }
      }
    );
    assert.equal(matched, true);
    assert.equal(sent.code, 200);
    assert.equal(sent.body.ok, true);
    assert.equal(sent.body.running, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('server.mjs registers /api/tunlink-dev/summary in auth whitelist and NOT in isEvoHubRoute', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.match(src, /pathname\.startsWith\('\/api\/evolution\/'\)\s*\|\|\s*pathname === '\/api\/tunlink-dev\/summary'/);
  assert.match(src, /authMethod:\s*'mobile-or-peer-dev-summary'/);
  const evoMatch = src.match(/const isEvoHubRoute =[\s\S]*?;/);
  assert.ok(evoMatch, 'isEvoHubRoute block should exist');
  assert.doesNotMatch(evoMatch[0], /\/api\/tunlink-dev\/summary/);
});

test('handleTunLinkDevSummaryRoute falls back to online swarm peers and respects x-tunlink-dev-proxy guard', async () => {
  resetDevPeerCache();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  try {
    let probed = 0;
    let sent = null;
    const ctx = {
      phase: 'auth',
      pathname: '/api/tunlink-dev/summary',
      config: { nodeId: 'node-host', nodeName: 'HostPC' },
      getLinkedNodes: async () => [
        { nodeId: 'node-host', isSelf: true, online: true, platform: 'linux' },
        { nodeId: 'node-phone', isSelf: false, online: true, platform: 'android' },
        { nodeId: 'node-dev', isSelf: false, online: true, platform: 'linux' }
      ],
      findLinkedTarget: (id) => ({ nodeId: id, nodeName: id === 'node-dev' ? 'TunU3080' : id, isSelf: false }),
      peerFetch: async (target, path, opts) => {
        probed += 1;
        assert.equal(target.nodeId, 'node-dev');
        assert.equal(path, '/api/tunlink-dev/summary');
        assert.equal(opts.headers['x-tunlink-dev-proxy'], '1');
        return mockJsonResponse({ ok: true, running: true, targetVersion: '5.25.529', activeRuns: [], activeWorkers: [], activeNodes: [], history: [], stats: { approved: 1, failed: 0, total: 1 } });
      },
      sendJson: (_res, code, body) => { sent = { code, body }; }
    };

    const matched = await handleTunLinkDevSummaryRoute({ method: 'GET', headers: {} }, {}, ctx);
    assert.equal(matched, true);
    assert.equal(probed, 1);
    assert.equal(sent.code, 200);
    assert.equal(sent.body.running, true);
    assert.equal(sent.body.hostNodeId, 'node-dev');
    assert.equal(sent.body.hostNodeName, 'TunU3080');

    // Guard against recursion when x-tunlink-dev-proxy: 1 is set
    let sentProxied = null;
    await handleTunLinkDevSummaryRoute(
      { method: 'GET', headers: { 'x-tunlink-dev-proxy': '1' } },
      {},
      { ...ctx, sendJson: (_res, code, body) => { sentProxied = { code, body }; } }
    );
    assert.equal(probed, 1);
    assert.equal(sentProxied.body.running, false);
  } finally {
    resetDevPeerCache();
    globalThis.fetch = origFetch;
  }
});
