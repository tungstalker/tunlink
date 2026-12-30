import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/bridge.mjs';
import { DEFAULT_WS_CHANNELS } from '../src/ws-events.mjs';
import { FileBridgeOutbox, handleBridgeSyncRoutes } from '../src/routes/index.mjs';

function makeTmpDir(prefix = 'tunlink-bridge-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    json() { return JSON.parse(this.body); }
  };
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.body = JSON.stringify(data);
}

test('DEFAULT_WS_CHANNELS includes bridge.sync for realtime Notes & Files push', () => {
  assert.ok(DEFAULT_WS_CHANNELS.includes('bridge.sync'));
});

test('Worker -> Hub -> Peer B realtime note sync via SSoT fan-out', async () => {
  const tmp = makeTmpDir();
  try {
    const events = { hub: [], workerA: [], peerB: [] };
    let hub;
    let peerB;

    const peerFetchRouter = async (resolved, apiPath, options = {}) => {
      const targetId = resolved?.node?.nodeId;
      const body = options.body ? JSON.parse(options.body) : null;
      if (targetId === 'hub' && apiPath === '/api/bridge/note' && options.method === 'POST') {
        const out = await hub.receiveBridgeMessage(body, { fromNodeId: 'worker-a', isHub: true });
        return { ok: true, status: 200, json: async () => ({ ok: true, ...out }) };
      }
      if (targetId === 'peer-b' && apiPath === '/api/bridge/note' && options.method === 'POST') {
        const out = await peerB.receiveBridgeMessage(body, { fromNodeId: 'hub', isHub: false });
        return { ok: true, status: 200, json: async () => ({ ok: true, ...out }) };
      }
      if (targetId === 'worker-a' && apiPath === '/api/bridge/note' && options.method === 'POST') {
        // should not be echoed back to sender
        throw new Error('Hub must not echo worker-a note back to worker-a');
      }
      return { ok: false, status: 503, json: async () => ({ ok: false }) };
    };

    hub = new BridgeManager({
      getConfig: () => ({ nodeId: 'hub', nodeName: 'Hub' }),
      getOnlinePeers: () => [
        { node: { nodeId: 'worker-a', nodeName: 'WorkerA' }, peer: { nodeId: 'worker-a' }, baseUrl: 'agent-ws://worker-a' },
        { node: { nodeId: 'peer-b', nodeName: 'PeerB' }, peer: { nodeId: 'peer-b' }, baseUrl: 'agent-ws://peer-b' }
      ],
      peerAuthHeaders: () => ({}),
      peerFetch: peerFetchRouter,
      getSwarmHostProxyTarget: () => null,
      onBridgeEvent: (event, payload) => events.hub.push({ event, payload }),
      notesPath: path.join(tmp, 'hub-notes.json'),
      tombstonesPath: path.join(tmp, 'hub-tombs.json')
    });

    peerB = new BridgeManager({
      getConfig: () => ({ nodeId: 'peer-b', nodeName: 'PeerB' }),
      getOnlinePeers: () => [],
      peerAuthHeaders: () => ({}),
      peerFetch: peerFetchRouter,
      getSwarmHostProxyTarget: () => ({ hostNodeId: 'hub', hostName: 'Hub', target: { node: { nodeId: 'hub' } } }),
      onBridgeEvent: (event, payload) => events.peerB.push({ event, payload }),
      notesPath: path.join(tmp, 'peerb-notes.json'),
      tombstonesPath: path.join(tmp, 'peerb-tombs.json')
    });

    const workerA = new BridgeManager({
      getConfig: () => ({ nodeId: 'worker-a', nodeName: 'WorkerA' }),
      getOnlinePeers: () => [],
      peerAuthHeaders: () => ({}),
      peerFetch: peerFetchRouter,
      getSwarmHostProxyTarget: () => ({ hostNodeId: 'hub', hostName: 'Hub', target: { node: { nodeId: 'hub' } } }),
      onBridgeEvent: (event, payload) => events.workerA.push({ event, payload }),
      notesPath: path.join(tmp, 'workera-notes.json'),
      tombstonesPath: path.join(tmp, 'workera-tombs.json')
    });

    const created = workerA.addLocalNote('Xin chào từ Worker A qua WS tunnel!', 'worker-a', 'WorkerA');
    assert.equal(created.syncStatus, 'syncing');

    const syncRes = await workerA.syncNote(created);
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.status, 'synced');
    assert.equal(workerA.notes[0].syncStatus, 'synced');
    assert.equal(hub.notes.length, 1);
    assert.equal(hub.notes[0].id, created.id);
    assert.equal(hub.notes[0].syncStatus, 'synced');
    assert.equal(peerB.notes.length, 1);
    assert.equal(peerB.notes[0].text, 'Xin chào từ Worker A qua WS tunnel!');
    assert.equal(peerB.notes[0].syncStatus, 'synced');
    assert.ok(events.hub.some((e) => e.event === 'note.upsert'));
    assert.ok(events.peerB.some((e) => e.event === 'note.upsert'));

    // Delete propagates cleanly with tombstone
    await workerA.deleteNoteAndSync(created.id);
    assert.equal(workerA.notes.length, 0);
    assert.equal(hub.notes.length, 0);
    assert.equal(peerB.notes.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Hub offline -> pending_sync outbox -> reconnect auto-flushes & catches up missed Hub note + tombstone', async () => {
  const tmp = makeTmpDir();
  try {
    let hubOnline = false;
    const hub = new BridgeManager({
      getConfig: () => ({ nodeId: 'hub', nodeName: 'Hub' }),
      getOnlinePeers: () => [],
      peerAuthHeaders: () => ({}),
      getSwarmHostProxyTarget: () => null,
      notesPath: path.join(tmp, 'hub-notes.json'),
      tombstonesPath: path.join(tmp, 'hub-tombs.json')
    });

    // Existing note on Hub that will later be deleted while worker is offline
    const oldNote = hub.addLocalNote('Ghi chú cũ sẽ bị xoá', 'hub', 'Hub');
    const hubMissedNote = hub.addLocalNote('Ghi chú tạo trên Hub lúc Worker mất kết nối', 'hub', 'Hub');

    const worker = new BridgeManager({
      getConfig: () => ({ nodeId: 'worker-a', nodeName: 'WorkerA' }),
      getOnlinePeers: () => [],
      peerAuthHeaders: () => ({}),
      peerFetch: async (_target, apiPath, options = {}) => {
        if (!hubOnline) throw new Error('ECONNREFUSED Hub restarting');
        if (options.method === 'GET' && apiPath.startsWith('/api/bridge/note')) {
          return { ok: true, status: 200, json: async () => hub.getSyncSnapshot() };
        }
        if (options.method === 'POST' && apiPath === '/api/bridge/note') {
          const out = await hub.receiveBridgeMessage(JSON.parse(options.body), { fromNodeId: 'worker-a', isHub: true });
          return { ok: true, status: 200, json: async () => ({ ok: true, ...out }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
      getSwarmHostProxyTarget: () => ({ hostNodeId: 'hub', hostName: 'Hub', target: { node: { nodeId: 'hub' } } }),
      notesPath: path.join(tmp, 'worker-notes.json'),
      tombstonesPath: path.join(tmp, 'worker-tombs.json')
    });

    // Worker had oldNote synced earlier, then Hub goes offline
    worker.receiveNote(oldNote);
    assert.equal(worker.notes.length, 1);

    // Worker creates note while Hub is offline -> pending_sync
    const pending = worker.addLocalNote('Ghi chú gửi lúc Hub restart', 'worker-a', 'WorkerA');
    const failRes = await worker.syncNote(pending);
    assert.equal(failRes.ok, false);
    assert.equal(failRes.status, 'pending_sync');
    assert.match(failRes.error, /ECONNREFUSED/);

    // Meanwhile Hub deletes oldNote
    await hub.deleteNoteAndSync(oldNote.id);

    // Hub recovers -> worker reconnect pullSyncFromHub flushes pending & catches up Hub state
    hubOnline = true;
    const pullRes = await worker.pullSyncFromHub();
    assert.equal(pullRes.ok, true);

    assert.equal(hub.notes.some((n) => n.id === pending.id), true);
    assert.equal(worker.notes.find((n) => n.id === pending.id)?.syncStatus, 'synced');
    assert.equal(worker.notes.some((n) => n.id === hubMissedNote.id), true);
    assert.equal(worker.notes.some((n) => n.id === oldNote.id), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('FileBridgeOutbox spools offline file, persists on disk, auto-flushes on recovery & retries failed items', async () => {
  const tmp = makeTmpDir();
  try {
    let targetOnline = false;
    const filesLog = [];
    const notified = [];
    const events = [];
    const metaPath = path.join(tmp, 'file-outbox.json');
    const spoolDir = path.join(tmp, 'file-spool');

    const recordFileTransfer = (entry) => {
      const idx = filesLog.findIndex((f) => f.id === entry.id);
      if (idx >= 0) filesLog[idx] = { ...filesLog[idx], ...entry };
      else filesLog.unshift(entry);
    };

    const makeOutbox = () => new FileBridgeOutbox({
      findLinkedTarget: (nodeId) => ({ node: { nodeId, nodeName: 'Hub', online: targetOnline }, baseUrl: 'http://127.0.0.1:49999' }),
      peerFetch: async (_resolved, apiPath, options) => {
        if (!targetOnline) throw new Error('Target offline');
        assert.equal(apiPath, '/api/files/receive');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            transfer: {
              fileName: decodeURIComponent(options.headers['X-File-Name']),
              savedPath: '/tmp/inbox/demo.txt',
              size: options.body.length,
              sha256: 'abc123',
              destinationName: 'Inbox'
            }
          })
        };
      },
      recordFileTransfer,
      notifyFileTransfer: async (t) => notified.push(t),
      onBridgeEvent: (event, payload) => events.push({ event, payload }),
      metaPath,
      spoolDir,
      diskCheckFn: () => true
    });

    const outbox1 = makeOutbox();
    const queued = outbox1.enqueue({
      id: 'file-test-1',
      targetNodeId: 'hub',
      targetNodeName: 'Hub',
      fromNodeId: 'worker-a',
      fromNodeName: 'WorkerA',
      fileName: 'demo.txt',
      buffer: Buffer.from('hello bridge outbox'),
      error: 'Hub restarting'
    });
    assert.equal(queued.syncStatus, 'pending_sync');
    assert.equal(outbox1.list().length, 1);
    assert.ok(events.some((e) => e.event === 'file.updated'));

    // Simulate restart reload from disk
    const outbox2 = makeOutbox();
    assert.equal(outbox2.list().length, 1);

    // Target comes back online -> auto flush
    targetOnline = true;
    const flushRes = await outbox2.flushPending({ targetNodeId: 'hub' });
    assert.equal(flushRes.flushed, 1);
    assert.equal(outbox2.list().length, 0);
    assert.equal(filesLog.find((f) => f.id === 'file-test-1')?.syncStatus, 'synced');
    assert.equal(notified.length, 1);

    // Manual retryById recovers a failed entry
    targetOnline = false;
    outbox2.enqueue({
      id: 'file-test-2',
      targetNodeId: 'hub',
      targetNodeName: 'Hub',
      fileName: 'retry.txt',
      buffer: Buffer.from('retry me'),
      error: 'temp fail'
    });
    outbox2.items[0].syncStatus = 'failed';
    targetOnline = true;
    const retryRes = await outbox2.retryById('file-test-2');
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.transfer.syncStatus, 'synced');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('handleBridgeSyncRoutes handles GET /api/mesh/bridge/sync and POST /api/mesh/bridge/retry', async () => {
  const tmp = makeTmpDir();
  try {
    let hubOnline = false;
    const hub = new BridgeManager({
      getConfig: () => ({ nodeId: 'hub', nodeName: 'Hub' }),
      getOnlinePeers: () => [],
      peerAuthHeaders: () => ({}),
      getSwarmHostProxyTarget: () => null,
      notesPath: path.join(tmp, 'h.json'),
      tombstonesPath: path.join(tmp, 'ht.json')
    });
    const worker = new BridgeManager({
      getConfig: () => ({ nodeId: 'w', nodeName: 'W' }),
      getOnlinePeers: () => [],
      peerAuthHeaders: () => ({}),
      peerFetch: async (_t, apiPath, options = {}) => {
        if (!hubOnline) throw new Error('offline');
        if (options.method === 'GET') return { ok: true, status: 200, json: async () => hub.getSyncSnapshot() };
        return { ok: true, status: 200, json: async () => hub.receiveBridgeMessage(JSON.parse(options.body), { fromNodeId: 'w', isHub: true }) };
      },
      getSwarmHostProxyTarget: () => ({ hostNodeId: 'hub', hostName: 'Hub', target: { node: { nodeId: 'hub' } } }),
      notesPath: path.join(tmp, 'w.json'),
      tombstonesPath: path.join(tmp, 'wt.json')
    });
    const note = worker.addLocalNote('retry via api', 'w', 'W');
    await worker.syncNote(note);
    assert.equal(worker.notes[0].syncStatus, 'pending_sync');

    hubOnline = true;
    const rRetry = makeRes();
    const handledRetry = await handleBridgeSyncRoutes(
      { method: 'POST' },
      rRetry,
      {
        phase: 'auth',
        pathname: '/api/mesh/bridge/retry',
        sendJson,
        readJsonBody: async () => ({ kind: 'note', id: note.id }),
        bridge: worker
      }
    );
    assert.equal(handledRetry, true);
    assert.equal(rRetry.statusCode, 200);
    assert.equal(rRetry.json().ok, true);
    assert.equal(rRetry.json().note.syncStatus, 'synced');

    const rSync = makeRes();
    const handledSync = await handleBridgeSyncRoutes(
      { method: 'GET' },
      rSync,
      {
        phase: 'auth',
        pathname: '/api/mesh/bridge/sync',
        url: new URL('http://127.0.0.1/api/mesh/bridge/sync'),
        sendJson,
        bridge: worker,
        getFilesLog: () => [],
        listInboxFiles: () => [],
        config: {}
      }
    );
    assert.equal(handledSync, true);
    assert.equal(rSync.statusCode, 200);
    assert.equal(rSync.json().ok, true);
    assert.equal(rSync.json().bridge.notes.length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('public/app.js wires bridge.sync WS channel, visibilitychange catchup, sync badges & retry button', () => {
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(src, /channels:\s*\['access\.requests',\s*'bridge\.sync'\]/);
  assert.match(src, /msg\.channel === 'bridge\.sync'/);
  assert.match(src, /syncBridgeFromServer/);
  assert.match(src, /visibilitychange/);
  assert.match(src, /retryBridgeItem/);
  assert.match(src, /✅ Đã đồng bộ/);
  assert.match(src, /⏳ Đang gửi\.\.\./);
  assert.match(src, /⚠️ Lỗi gửi/);
  assert.match(src, /🔄 Gửi lại/);
  assert.match(src, /n\.syncStatus \|\| 'synced'/);
});
