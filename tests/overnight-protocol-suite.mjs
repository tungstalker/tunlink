import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

import {
  PowerManager,
  buildInhibitorSpec,
  detectHostEnvironment
} from '../src/power-manager.mjs';
import {
  ResponseCache,
  compressMessages,
  estimateTokens
} from '../src/token-optimizer.mjs';
import {
  classifyRoutingTier,
  selectTieredRoute
} from '../src/autonomous-router.mjs';
import { DynamicSlotQueue } from '../src/slot-manager.mjs';
import { ExternalApiManager } from '../src/external-api.mjs';
import {
  SwarmCrdtLedger,
  calculateFairTaskPrice,
  decomposeMapReducePlan,
  generateWallet,
  sha256Hex
} from '../src/ledger.mjs';
import {
  WsEventHub,
  encodeWsFrame,
  decodeWsFrames
} from '../src/ws-events.mjs';
import { buildAiNodeManifest } from '../src/ai-node-manifest.mjs';
import { handleTunLinkMcpRpc } from '../src/studio-products.mjs';

function makeTmpDir(prefix = 'tunlink-overnight-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(fn, timeoutMs = 2000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

/**
 * Pure Node.js RFC 6455 WebSocket test client for /ws/events.
 */
function connectWsClient(port, wsPath = '/ws/events') {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let headerBuf = Buffer.alloc(0);
    let upgraded = false;
    let frameBuf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];

    const dispatchMsg = (parsed) => {
      if (waiters.length > 0) {
        const w = waiters.shift();
        w(parsed);
      } else {
        messages.push(parsed);
      }
    };

    const onData = (chunk) => {
      if (!upgraded) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const idx = headerBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const headStr = headerBuf.slice(0, idx).toString('utf8');
        if (!headStr.startsWith('HTTP/1.1 101')) {
          socket.destroy();
          reject(new Error(`WS upgrade failed: ${headStr.split('\r\n')[0]}`));
          return;
        }
        upgraded = true;
        const rest = headerBuf.slice(idx + 4);
        if (rest.length > 0) frameBuf = Buffer.concat([frameBuf, rest]);
        resolve(client);
        if (frameBuf.length === 0) return;
      } else {
        frameBuf = Buffer.concat([frameBuf, chunk]);
      }

      const decoded = decodeWsFrames(frameBuf);
      frameBuf = decoded.remainder;
      for (const f of decoded.frames) {
        if (f.opcode === 0x1) {
          try {
            dispatchMsg(JSON.parse(f.payload.toString('utf8')));
          } catch {}
        } else if (f.opcode === 0x9) {
          socket.write(encodeWsFrame(f.payload, 0xA, true));
        }
      }
    };

    const client = {
      sendJson(obj) {
        socket.write(encodeWsFrame(JSON.stringify(obj), 0x1, true));
      },
      nextMessage(predicate = null, timeoutMs = 3000) {
        return new Promise((resMsg, rejMsg) => {
          const timer = setTimeout(() => {
            rejMsg(new Error('WS nextMessage timeout'));
          }, timeoutMs);
          const tryConsume = (msg) => {
            if (!predicate || predicate(msg)) {
              clearTimeout(timer);
              resMsg(msg);
              return true;
            }
            return false;
          };
          for (let i = 0; i < messages.length; i += 1) {
            if (tryConsume(messages[i])) {
              messages.splice(i, 1);
              return;
            }
          }
          const waiter = (msg) => {
            if (!tryConsume(msg)) {
              waiters.push(waiter);
            }
          };
          waiters.push(waiter);
        });
      },
      close() {
        try {
          socket.end(encodeWsFrame(Buffer.from([0x03, 0xe8]), 0x8, true));
        } catch {
          socket.destroy();
        }
      }
    };

    socket.on('data', onData);
    socket.on('error', (err) => {
      if (!upgraded) reject(err);
    });
    socket.on('connect', () => {
      socket.write(
        `GET ${wsPath} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });
  });
}

// =========================================================
// SUITE A: Power & Display Manager
// =========================================================
test('Suite A: PowerManager spawns real systemd-inhibit (--what=sleep only), configures screen-off, and cleans up on exit', async (t) => {
  const dir = makeTmpDir('tunlink-pm-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const execCalls = [];
  const mockExec = async (bin, args) => {
    execCalls.push({ bin, args });
    return { stdout: '', stderr: '' };
  };

  // 1. Cross-platform specs (Linux, Windows, macOS)
  const linSpec = buildInhibitorSpec('linux', true);
  assert.equal(linSpec.bin, 'systemd-inhibit');
  assert.ok(linSpec.args.includes('--what=sleep'));
  assert.ok(!linSpec.args.some((a) => a.includes('idle')), 'Must NOT block display idle/blanking');

  const winSpec = buildInhibitorSpec('win32', true);
  assert.equal(winSpec.backend, 'SetThreadExecutionState');
  const decodedWin = Buffer.from(winSpec.args[winSpec.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.match(decodedWin, /0x80000001/);

  const macSpec = buildInhibitorSpec('darwin', true);
  assert.equal(macSpec.bin, 'caffeinate');
  assert.deepEqual(macSpec.args, ['-i']);

  // 2. Environment detection for Wayland GNOME & X11
  const envWayland = detectHostEnvironment({
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', WAYLAND_DISPLAY: 'wayland-0' },
    whichImpl: (b) => ['systemd-inhibit', 'gsettings', 'gdbus'].includes(b)
  });
  assert.equal(envWayland.sessionType, 'wayland');
  assert.equal(envWayland.displayBackend, 'gnome-gsettings');

  const envX11 = detectHostEnvironment({
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'XFCE', DISPLAY: ':0' },
    whichImpl: (b) => ['systemd-inhibit', 'xset'].includes(b)
  });
  assert.equal(envX11.sessionType, 'x11');
  assert.equal(envX11.displayBackend, 'x11-dpms');

  // 3. Real systemd-inhibit process lifecycle on Linux
  const statePath = path.join(dir, 'power-manager.json');
  const pm = new PowerManager({
    statePath,
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', WAYLAND_DISPLAY: 'wayland-0' },
    spawnImpl: spawn,
    execImpl: mockExec,
    whichImpl: (b) => ['systemd-inhibit', 'gsettings', 'gdbus', 'xset'].includes(b),
    autoRegisterExitHooks: false
  });
  t.after(() => pm.stop());

  const startStatus = await pm.start({ applyDisplay: true });
  assert.equal(startStatus.keepAwake, true);
  assert.equal(startStatus.screenOffSeconds, 300);
  assert.equal(startStatus.inhibitorActive, true);
  assert.ok(startStatus.inhibitorPid > 0);
  assert.equal(isPidAlive(startStatus.inhibitorPid), true);

  // Verify gsettings idle-delay 300 & sleep-inactive-ac-type 'nothing' were invoked
  assert.ok(execCalls.some((c) => c.bin === 'gsettings' && c.args.join(' ') === 'set org.gnome.desktop.session idle-delay 300'));
  assert.ok(execCalls.some((c) => c.bin === 'gsettings' && c.args.join(' ') === 'set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type nothing'));

  // 4. Update screenOffSeconds -> persists & applies cleanly; test turnScreenOffNow via mockExec
  const updated = await pm.updateConfig({ screenOffSeconds: 180, screenOffNow: true });
  assert.equal(updated.screenOffSeconds, 180);
  assert.equal(updated.screenOffResult.ok, true);
  assert.ok(fs.existsSync(statePath));
  const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.equal(saved.screenOffSeconds, 180);
  assert.ok(execCalls.some((c) => c.bin === 'gsettings' && c.args.join(' ') === 'set org.gnome.desktop.session idle-delay 180'));
  assert.ok(execCalls.some((c) => c.bin === 'gdbus' && c.args.includes('org.gnome.ScreenSaver.SetActive')));

  // 5. X11 DPMS path verification
  const x11Execs = [];
  const pmX11 = new PowerManager({
    statePath: path.join(dir, 'pm-x11.json'),
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'XFCE', DISPLAY: ':0' },
    spawnImpl: () => ({ pid: 99999, killed: false, kill() { this.killed = true; }, on() {} }),
    execImpl: async (bin, args) => { x11Execs.push(`${bin} ${args.join(' ')}`); },
    whichImpl: (b) => ['systemd-inhibit', 'xset'].includes(b),
    autoRegisterExitHooks: false
  });
  await pmX11.updateConfig({ screenOffSeconds: 240, screenOffNow: true });
  assert.ok(x11Execs.includes('xset +dpms'));
  assert.ok(x11Execs.includes('xset dpms 240 240 240'));
  assert.ok(x11Execs.includes('xset dpms force off'));
  pmX11.stop();

  // 6. Clean release on exit: real child PID must exit promptly
  const pid = startStatus.inhibitorPid;
  pm.stop();
  const exited = await waitUntil(() => !isPidAlive(pid), 1500, 30);
  assert.equal(exited, true, `systemd-inhibit PID ${pid} should exit cleanly on stop()`);
});

// =========================================================
// SUITE B & C: Multi-Protocol Concurrency + Token Optimization
// =========================================================
test('Suite B & C: Concurrent REST, SSE, WebSocket, MCP, /.well-known/ai-node.json + Cache/Compression/Tiering/Slots', async (t) => {
  const dir = makeTmpDir('tunlink-proto-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let upstreamCalls = 0;
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    upstreamCalls += 1;

    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ id: 's1', choices: [{ index: 0, delta: { content: 'Stream ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 's1', choices: [{ index: 0, delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }

    const userText = String(body?.messages?.[body.messages.length - 1]?.content || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: `chatcmpl-${upstreamCalls}`,
      object: 'chat.completion',
      model: body.model || 'qwen2.5:3b',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: `Reply(${body.model}): ${userText.slice(0, 60)}` },
        finish_reason: 'stop'
      }],
      usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 }
    }));
  });
  await new Promise((r) => mockUpstream.listen(0, '127.0.0.1', r));
  t.after(() => mockUpstream.close());
  const upstreamPort = mockUpstream.address().port;

  const cfg = {
    nodeId: 'node-ubuntu-test',
    nodeName: 'Ubuntu-Test-Node',
    ollamaUrl: `http://127.0.0.1:${upstreamPort}`
  };
  const linkedNodes = [
    {
      nodeId: 'node-ubuntu-test',
      nodeName: 'Ubuntu-Test-Node',
      isSelf: true,
      online: true,
      aiScore: 95,
      gpu: { name: 'GTX 1050', vramGb: 4 },
      ollama: { available: true, models: [{ name: 'qwen2.5:3b' }, { name: 'ling-3.0-tiny:latest' }] }
    }
  ];
  const nodeToSlot = { 'node-ubuntu-test': 1 };

  const extMgr = new ExternalApiManager({ dataDir: dir, getConfig: () => cfg });
  const { secret } = extMgr.createKey({ name: 'Protocol Stress Key', scopeType: 'swarm', allowLocalAi: true });
  const ledger = new SwarmCrdtLedger({ dataDir: dir, nodeId: cfg.nodeId });
  const pm = new PowerManager({
    statePath: path.join(dir, 'pm.json'),
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' },
    spawnImpl: () => ({ pid: 55555, killed: false, kill() { this.killed = true; }, on() {} }),
    execImpl: async () => ({}),
    whichImpl: () => true,
    autoRegisterExitHooks: false
  });
  await pm.start({ applyDisplay: false });
  t.after(() => pm.stop());

  const wsHub = new WsEventHub({
    nodeId: cfg.nodeId,
    getTelemetry: () => ({ nodeId: cfg.nodeId, power: pm.getStatus(), cache: extMgr.responseCache.getStats() })
  });
  t.after(() => wsHub.closeAll());

  const getManifest = () => buildAiNodeManifest({
    config: cfg,
    appVersion: '5.24.99',
    powerManager: pm,
    externalApi: extMgr,
    swarmLedger: ledger,
    hardwareProbe: async () => ({ cpuCores: 4, ramTotalMb: 11264, ramFreeMb: 3600, gpuName: 'GTX 1050', vramTotalMb: 4096, vramFreeMb: 1200, hardwareTier: 'consumer_gpu' }),
    ollamaModels: [{ name: 'qwen2.5:3b', size: 1929912078 }, { name: 'ling-3.0-tiny:latest', size: 3408245874 }]
  });

  const gateway = http.createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && pathname === '/.well-known/ai-node.json') {
      const m = await getManifest();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(m));
    }
    if (req.method === 'GET' && pathname === '/api/v1/system/power') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, ...pm.getStatus() }));
    }
    if (req.method === 'POST' && pathname === '/api/v1/system/power') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const updated = await pm.updateConfig(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, ...updated }));
    }
    if (req.method === 'POST' && pathname === '/v1/mcp') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const rpc = await handleTunLinkMcpRpc({
        body,
        ctx: {
          appVersion: '5.24.99',
          powerManager: pm,
          swarmLedger: ledger,
          getAiNodeManifest: getManifest,
          getLinkedNodes: async () => linkedNodes
        }
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rpc));
    }
    const auth = extMgr.authenticateRequest(req, '127.0.0.1');
    if (!auth.ok) {
      res.writeHead(auth.status, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: auth.error }));
    }
    if (req.method === 'GET' && pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(extMgr.listModelsForKey(auth.key, { config: cfg, linkedNodes, nodeToSlot })));
    }
    if (req.method === 'POST' && pathname === '/v1/chat/completions') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      return extMgr.handleChatCompletions({
        key: auth.key,
        body,
        req,
        res,
        clientIp: '127.0.0.1',
        deps: { config: cfg, linkedNodes, nodeToSlot, matrix: null }
      });
    }
    res.writeHead(404);
    res.end();
  });
  gateway.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/ws/events') {
      wsHub.handleUpgrade(req, socket, head);
    } else {
      socket.destroy();
    }
  });
  await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
  t.after(() => gateway.close());
  const port = gateway.address().port;
  const base = `http://127.0.0.1:${port}`;

  // --- Concurrent Multi-Protocol Burst (REST + SSE + WS + MCP + Manifest + Power API) ---
  const restPromises = Array.from({ length: 10 }, (_, idx) =>
    fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen2.5:3b',
        messages: [{ role: 'user', content: `Concurrent protocol task number ${idx} verify responsiveness` }]
      })
    }).then(async (r) => ({ status: r.status, json: await r.json() }))
  );

  const ssePromises = Array.from({ length: 5 }, (_, idx) =>
    fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'qwen2.5:3b',
        stream: true,
        messages: [{ role: 'user', content: `Stream concurrent query ${idx}` }]
      })
    }).then(async (r) => ({ status: r.status, text: await r.text() }))
  );

  const wsPromise = (async () => {
    const clients = await Promise.all(Array.from({ length: 5 }, () => connectWsClient(port, '/ws/events')));
    for (const c of clients) {
      const welcome = await c.nextMessage((m) => m.type === 'welcome');
      assert.equal(welcome.nodeId, cfg.nodeId);
      c.sendJson({ type: 'subscribe', channels: ['task.bidding', 'telemetry'] });
      await c.nextMessage((m) => m.type === 'subscribed');
    }
    clients[0].sendJson({ type: 'bid', jobId: 'job-ws-1', nodeId: 'edge-1', bidTokens: 12, hardwareTier: 'edge' });
    for (const c of clients) {
      const ev = await c.nextMessage((m) => m.type === 'event' && m.channel === 'task.bidding');
      assert.equal(ev.payload.jobId, 'job-ws-1');
    }
    clients[1].sendJson({ type: 'ping', id: 77 });
    const pong = await clients[1].nextMessage((m) => m.type === 'pong');
    assert.equal(pong.id, 77);
    for (const c of clients) c.close();
    await waitUntil(() => wsHub.getStats().connectedClients === 0, 1500);
    assert.equal(wsHub.getStats().connectedClients, 0);
  })();

  const mcpPromise = (async () => {
    const callMcp = (payload) =>
      fetch(`${base}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...payload })
      }).then((r) => r.json());

    const init = await callMcp({ method: 'initialize' });
    assert.equal(init.result.serverInfo.version, '5.24.99');
    const list = await callMcp({ method: 'tools/list' });
    const names = list.result.tools.map((t) => t.name);
    assert.ok(names.includes('tunlink_system_power'));
    assert.ok(names.includes('tunlink_node_capabilities'));
    assert.ok(names.includes('tunlink_ledger_quote'));

    const cap = await callMcp({ method: 'tools/call', params: { name: 'tunlink_node_capabilities', arguments: {} } });
    assert.equal(cap.result.structuredContent.manifest.hardware.gpuName, 'GTX 1050');

    const quote = await callMcp({
      method: 'tools/call',
      params: { name: 'tunlink_ledger_quote', arguments: { deliverableType: 'reasoning', complexityScore: 90, hardwareTier: 'consumer_gpu', estimatedDurationSec: 20 } }
    });
    assert.ok(quote.result.structuredContent.quote.totalTokens > 50);

    const pwr = await callMcp({ method: 'tools/call', params: { name: 'tunlink_system_power', arguments: { action: 'status' } } });
    assert.equal(pwr.result.structuredContent.keepAwake, true);

    const bad = await callMcp({ method: 'nonexistent/method' });
    assert.equal(bad.error.code, -32601);
  })();

  const manifestPromise = fetch(`${base}/.well-known/ai-node.json`).then((r) => r.json());
  const modelsPromise = fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${secret}` } }).then((r) => r.json());
  const powerApiPromise = (async () => {
    const g = await fetch(`${base}/api/v1/system/power`).then((r) => r.json());
    assert.equal(g.ok, true);
    const p = await fetch(`${base}/api/v1/system/power`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screenOffSeconds: 420 })
    }).then((r) => r.json());
    assert.equal(p.screenOffSeconds, 420);
  })();

  const [restResults, sseResults, , , manifest, models] = await Promise.all([
    Promise.all(restPromises),
    Promise.all(ssePromises),
    wsPromise,
    mcpPromise,
    manifestPromise,
    modelsPromise,
    powerApiPromise
  ]);

  assert.equal(restResults.every((r) => r.status === 200), true);
  assert.equal(sseResults.every((r) => r.status === 200 && r.text.includes('data: [DONE]')), true);
  assert.equal(manifest.schemaVersion, '1.0.0');
  assert.equal(manifest.hardware.vramTotalMb, 4096);
  const manifestAfterPower = await fetch(`${base}/.well-known/ai-node.json`).then((r) => r.json());
  assert.equal(manifestAfterPower.power.screenOffSeconds, 420);
  assert.ok(models.data.some((m) => m.id === 'qwen2.5:3b'));

  // --- Token Optimization Verification ---
  // 1. Exact cache hit = 0 tokens & fast
  const callsBeforeExact = upstreamCalls;
  const t0 = performance.now();
  const cachedExact = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'qwen2.5:3b',
      messages: [{ role: 'user', content: 'Concurrent protocol task number 0 verify responsiveness' }]
    })
  });
  const exactMs = performance.now() - t0;
  const exactJson = await cachedExact.json();
  assert.equal(cachedExact.status, 200);
  assert.equal(cachedExact.headers.get('x-tunlink-cache'), 'HIT-EXACT');
  assert.equal(exactJson.usage.total_tokens, 0);
  assert.equal(upstreamCalls, callsBeforeExact, 'Exact cache hit must not call upstream');
  assert.ok(exactMs < 100, `Exact cache hit should be fast, got ${exactMs}ms`);

  // 2. Semantic cache hit = 0 tokens
  const semSeedPrompt = 'Explain how TunLink Ed25519 swarm ledger prevents double spending across offline nodes';
  await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen2.5:3b', messages: [{ role: 'user', content: semSeedPrompt }] })
  });
  const callsBeforeSem = upstreamCalls;
  const semNearPrompt = 'Please explain how TunLink Ed25519 swarm ledger prevents double spending across offline nodes?';
  const semRes = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'qwen2.5:3b', messages: [{ role: 'user', content: semNearPrompt }] })
  });
  const semJson = await semRes.json();
  assert.equal(semRes.headers.get('x-tunlink-cache'), 'HIT-SEMANTIC');
  assert.equal(semJson.usage.total_tokens, 0);
  assert.equal(upstreamCalls, callsBeforeSem, 'Semantic cache hit must not call upstream');

  // 3. Prompt compression (>30% savings + system prompt dedup + long history compaction)
  const dupSys = 'You are an autonomous systems architect. Follow strict zero-waste guidelines.';
  const verboseMsgs = [
    { role: 'system', content: dupSys },
    { role: 'system', content: dupSys },
    ...Array.from({ length: 12 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${i}:   Check    node-${i}   status   and    telemetry   logs.\n\n\n\nExtra trailing spaces.   `
    })),
    { role: 'user', content: '```js\nfunction  keepIndent() {\n  return   42;\n}\n```' }
  ];
  const comp = compressMessages(verboseMsgs, { maxHistoryChars: 600, keepRecentTurns: 2 });
  assert.equal(comp.summarized, true);
  assert.ok(comp.compressionRatio > 0.30, `Expected >30% token reduction, got ${(comp.compressionRatio * 100).toFixed(1)}%`);
  const lastMsgContent = comp.messages[comp.messages.length - 1].content;
  assert.ok(lastMsgContent.includes('function  keepIndent()'), 'Code block formatting must be preserved');

  // 4. Tiered Routing (Right-Sizing)
  const lightRoute = selectTieredRoute({
    instruction: 'heartbeat status json check',
    availableLocalModels: ['ling-3.0-tiny:latest', 'qwen2.5:3b'],
    cloudAvailable: true,
    localVramGb: 4
  });
  assert.equal(lightRoute.tier, 'light');
  assert.equal(lightRoute.model, 'qwen2.5:3b');
  assert.equal(lightRoute.cloudBypassed, true);

  const heavyRoute = classifyRoutingTier('Perform a deep security audit and full-repo architecture refactor across 80 files', {
    projectFilesCount: 80,
    contextLength: 18000
  });
  assert.equal(heavyRoute.tier, 'heavy');

  // 5. DynamicSlotQueue: heavy cap=1 under low VRAM + model affinity + zero leaked leases
  let fakeFreeVram = 900; // < 1500 MiB threshold
  const dq = new DynamicSlotQueue({
    limit: 3,
    lowVramThresholdMb: 1500,
    getResourcePressure: () => ({ freeRamMb: 4096, freeVramMb: fakeFreeVram }),
    autoStartCleaner: false
  });
  let maxConcurrentHeavy = 0;
  let activeHeavy = 0;
  const heavyJobs = [0, 1, 2].map((i) =>
    dq.run(async () => {
      activeHeavy += 1;
      maxConcurrentHeavy = Math.max(maxConcurrentHeavy, activeHeavy);
      await new Promise((r) => setTimeout(r, 25));
      activeHeavy -= 1;
      return i;
    }, { tier: 'heavy', model: 'ling-3.0-tiny:latest' })
  );
  // While heavy is running, a light job on another slot must still succeed without deadlock
  const lightDone = await dq.run(async () => 'light-ok', { tier: 'light', model: 'qwen2.5:3b' });
  assert.equal(lightDone, 'light-ok');
  await Promise.all(heavyJobs);
  assert.equal(maxConcurrentHeavy, 1, 'Low VRAM must cap concurrent heavy jobs at 1');
  assert.equal(dq.activeCount, 0, 'Zero leaked leases');
  dq.closeAll();
});

// =========================================================
// SUITE D: Fair AI Economy & Map-Reduce Escrow
// =========================================================
test('Suite D: Outcome-to-Cost Pricing + Ed25519 Map-Reduce Escrow Split', () => {
  const edgeLight = calculateFairTaskPrice({
    deliverableType: 'classification',
    complexityScore: 15,
    hardwareTier: 'edge',
    estimatedDurationSec: 2
  });
  assert.ok(edgeLight.physicalCostFloor >= 1);
  assert.ok(edgeLight.marginPct >= 0.35, 'Edge node must earn healthy margin on light task');

  const heavyGpu = calculateFairTaskPrice({
    deliverableType: 'reasoning',
    complexityScore: 95,
    hardwareTier: 'workstation_gpu',
    estimatedDurationSec: 45
  });
  assert.ok(heavyGpu.totalTokens > edgeLight.totalTokens * 5);
  assert.ok(heavyGpu.totalTokens >= heavyGpu.physicalCostFloor);

  const ledger = new SwarmCrdtLedger({ nodeId: 'economy-hub', feeBps: 100 });
  const requester = generateWallet();
  const edgeWorker = generateWallet();
  const gpuWorker = generateWallet();
  const verifier = generateWallet();
  const authority = generateWallet();

  ledger.mintGenesis({ wallet: requester, amount: 1000 });
  const plan = decomposeMapReducePlan({ jobId: 'job-mr-1', totalBudget: 200 });
  assert.equal(plan.stages.length, 3);

  ledger.lockEscrow({ requesterWallet: requester, jobId: 'job-mr-1', amount: 200, stages: plan.stages });
  assert.equal(ledger.getBalance(requester.walletAddress), 800);

  ledger.recordSubtaskContribution({
    workerWallet: edgeWorker,
    jobId: 'job-mr-1',
    stageId: 'edge_filter',
    outputHash: sha256Hex('filtered-chunks'),
    weight: 0.20
  });
  ledger.recordSubtaskContribution({
    workerWallet: gpuWorker,
    jobId: 'job-mr-1',
    stageId: 'gpu_synthesis',
    outputHash: sha256Hex('synthesized-report'),
    weight: 0.60
  });
  ledger.recordSubtaskContribution({
    workerWallet: verifier,
    jobId: 'job-mr-1',
    stageId: 'peer_verification',
    outputHash: sha256Hex('verified-pass'),
    weight: 0.20
  });

  const settleEntry = ledger.settleMapReduceEscrow({ authorityWallet: authority, jobId: 'job-mr-1' });
  assert.equal(ledger.verifyEntry(settleEntry).ok, true);

  const esc = ledger.getEscrow('job-mr-1');
  assert.equal(esc.status, 'settled');
  const edgePay = ledger.getBalance(edgeWorker.walletAddress);
  const gpuPay = ledger.getBalance(gpuWorker.walletAddress);
  const verPay = ledger.getBalance(verifier.walletAddress);
  const fee = ledger.state.treasuryBalance;
  assert.equal(edgePay + gpuPay + verPay + fee, 200, 'Token conservation must be exact');
  assert.ok(gpuPay > edgePay && Math.abs(edgePay - verPay) <= 1);

  // Tampered entry signature must be rejected
  const tampered = { ...settleEntry, payload: { ...settleEntry.payload, networkFee: 99999 } };
  assert.equal(ledger.verifyEntry(tampered).ok, false);
});

// =========================================================
// SUITE E: Chaos / Partition / CRDT Resilience
// =========================================================
test('Suite E: Offline Node Drop, Forged Entry Rejection, Double-Spend Guard & Commutative CRDT Merge', () => {
  const dirA = makeTmpDir('tunlink-crdt-a-');
  const dirB = makeTmpDir('tunlink-crdt-b-');
  try {
    let clockA = 1_700_000_000_000;
    let clockB = 1_700_000_000_010;
    const nodeA = new SwarmCrdtLedger({ dataDir: dirA, nodeId: 'node-A', now: () => ++clockA });
    const nodeB = new SwarmCrdtLedger({ dataDir: dirB, nodeId: 'node-B', now: () => ++clockB });

    const alice = generateWallet();
    const bob = generateWallet();
    const carol = generateWallet();
    const authorityA = generateWallet();
    const authorityB = generateWallet();

    // Shared genesis before partition
    nodeA.mintGenesis({ wallet: alice, amount: 500 });
    nodeA.mintGenesis({ wallet: bob, amount: 300 });
    nodeB.merge(nodeA.exportSnapshot());
    assert.equal(nodeA.state.stateHash, nodeB.state.stateHash);

    // --- Simulate network drop (offline partition) ---
    // Node A locks escrow and settles to Bob
    nodeA.lockEscrow({ requesterWallet: alice, jobId: 'job-part-1', amount: 100 });
    nodeA.recordSubtaskContribution({ workerWallet: bob, jobId: 'job-part-1', stageId: 'work', outputHash: sha256Hex('ok-a'), weight: 1 });
    nodeA.settleMapReduceEscrow({ authorityWallet: authorityA, jobId: 'job-part-1' });

    // Concurrently offline on Node B: Bob transfers 50 to Carol, AND a conflicting duplicate escrow lock is attempted on same jobId
    nodeB.transfer({ fromWallet: bob, toAddress: carol.walletAddress, amount: 50 });
    nodeB.lockEscrow({ requesterWallet: alice, jobId: 'job-part-1', amount: 100 });
    nodeB.recordSubtaskContribution({ workerWallet: carol, jobId: 'job-part-1', stageId: 'work', outputHash: sha256Hex('ok-b'), weight: 1 });
    nodeB.settleMapReduceEscrow({ authorityWallet: authorityB, jobId: 'job-part-1' });

    // Attempt forged entry injection into merge payload
    const legitSnap = nodeB.exportSnapshot();
    const forgedEntry = {
      ...legitSnap.entries[0],
      entryId: sha256Hex('forged'),
      payload: { toAddress: carol.walletAddress, amount: 999999 }
    };
    const mergeWithForgery = nodeA.merge({
      ...legitSnap,
      entries: [...legitSnap.entries, forgedEntry]
    });
    assert.equal(mergeWithForgery.rejected.length, 1);

    // Bidirectional CRDT merge after reconnect
    nodeB.merge(nodeA.exportSnapshot());
    assert.equal(nodeA.state.stateHash, nodeB.state.stateHash, 'CRDT merge must be commutative and converge identically');

    // Idempotency: merging again produces zero changes and identical stateHash
    const idem = nodeA.merge(nodeB.exportSnapshot());
    assert.equal(idem.accepted, 0);
    assert.equal(nodeA.state.stateHash, nodeB.state.stateHash);

    // Zero double-spend: Node A's earlier escrow (clockA 3..5) settles to Bob (+99);
    // Node B's later conflicting lock/settle on same jobId (clockB 12..14) is ignored after merge.
    // Alice: 500 - 100 = 400; Bob: 300 + 99 - 50 = 349; Carol: 50.
    assert.equal(nodeA.getBalance(alice.walletAddress), 400);
    assert.equal(nodeA.getBalance(bob.walletAddress), 349);
    assert.equal(nodeA.getBalance(carol.walletAddress), 50);
    assert.equal(nodeA.state.treasuryBalance, 1);

    // Persistence reload check
    const reloadedA = new SwarmCrdtLedger({ dataDir: dirA, nodeId: 'node-A' });
    assert.equal(reloadedA.state.stateHash, nodeA.state.stateHash);
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});
