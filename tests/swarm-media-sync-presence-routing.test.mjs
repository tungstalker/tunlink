import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgentTunnelManager } from '../src/agent-tunnel.mjs';
import { MeshDiscovery } from '../src/discovery.mjs';
import { ActivityMatrix, buildNodeAiServices } from '../src/activity-matrix.mjs';
import { SwarmOrchestrator, buildAiRoster } from '../src/swarm.mjs';
import {
  selectSmartComputeStrategy,
  selectBestLocalModelAcrossMesh
} from '../src/autonomous-router.mjs';
import { shouldEscalatePlanner } from '../src/dev-worktree.mjs';
import { buildProviderMultimodalMessages, extractTextFromMessageContent } from '../src/ai-pool.mjs';
import { syncSwarmKnownPeers, isLocalOriginRestrictedPath } from '../src/control-acl.mjs';
import { inferChatMediaMime, normalizeLocalMediaPath } from '../src/chat-media-utils.mjs';
import { readOsClipboardMedia } from '../src/control.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function buildClientWsFrame(opcode, payloadBuf) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else {
    header = Buffer.alloc(8);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  }
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payloadBuf[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, masked]);
}

function connectRawWsClient(port, nodeId, secret) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const wsKey = crypto.randomBytes(16).toString('base64');
    let settled = false;
    socket.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    socket.once('connect', () => {
      socket.write(
        [
          `GET /api/agent/ws?nodeId=${encodeURIComponent(nodeId)} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${wsKey}`,
          'Sec-WebSocket-Version: 13',
          `x-tunlink-node: ${nodeId}`,
          `Authorization: Bearer ${secret}`,
          '\r\n'
        ].join('\r\n')
      );
    });
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx !== -1 && !settled) {
        settled = true;
        socket.removeListener('data', onData);
        const hdr = buf.slice(0, idx).toString('utf8');
        if (!hdr.includes('101 Switching Protocols')) {
          reject(new Error(`WS handshake failed: ${hdr}`));
          return;
        }
        resolve(socket);
      }
    };
    socket.on('data', onData);
  });
}

// ---------------------------------------------------------------------------
// 1. Offline Node Presence Detection
// ---------------------------------------------------------------------------

test('AgentTunnelManager expires idle proxy session despite continuous RFC6455 PONGs and honors bye', async () => {
  const cfg = {
    nodeId: 'node-host',
    nodeName: 'Host',
    trustedPeers: {
      'node-3080': {
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        sharedSecret: 'secret-3080'
      }
    },
    blockedPeers: []
  };
  const disconnectedEvents = [];
  const mgr = new AgentTunnelManager({
    getConfig: () => cfg,
    getLocalMacInfo: () => ({ macAddress: '00:11:22:33:44:55', macAddresses: ['00:11:22:33:44:55'] }),
    onPeerUpdated: () => {},
    onPeerDisconnected: (nodeId, reason) => disconnectedEvents.push({ nodeId, reason }),
    heartbeatIntervalMs: 80,
    appTimeoutMs: 220
  });

  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => mgr.handleUpgrade(req, socket, head));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  let sock1 = null;
  let sock2 = null;
  try {
    sock1 = await connectRawWsClient(port, 'node-3080', 'secret-3080');
    assert.equal(mgr.hasSession('node-3080'), true);
    const initialRx = mgr.getSessionLastAppRxAt('node-3080');
    assert.ok(initialRx > 0);

    // Send RFC 6455 0xA PONG frames every 40ms for ~320ms without any JSON app data.
    // Proxy hop-by-hop PONGs must NOT refresh lastAppRxAt, so appTimeoutMs (220ms) must fire.
    const pongTimer = setInterval(() => {
      if (!sock1.destroyed) {
        sock1.write(buildClientWsFrame(0xA, Buffer.from('hb')));
      }
    }, 40);

    await new Promise((r) => setTimeout(r, 380));
    clearInterval(pongTimer);

    assert.equal(mgr.hasSession('node-3080'), false, 'proxy session must expire without app frames');
    assert.ok(
      disconnectedEvents.some((e) => e.nodeId === 'node-3080'),
      'onPeerDisconnected must fire when app-level heartbeat times out'
    );

    // Now test explicit { type: 'bye' } graceful shutdown message
    disconnectedEvents.length = 0;
    sock2 = await connectRawWsClient(port, 'node-3080', 'secret-3080');
    assert.equal(mgr.hasSession('node-3080'), true);
    sock2.write(buildClientWsFrame(0x1, Buffer.from(JSON.stringify({ type: 'bye', reason: 'shutdown' }))));
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(mgr.hasSession('node-3080'), false, 'session must close immediately on bye frame');
    assert.ok(
      disconnectedEvents.some((e) => e.nodeId === 'node-3080' && e.reason === 'shutdown'),
      'onPeerDisconnected must be notified with bye reason'
    );
  } finally {
    mgr.stop();
    if (sock1 && !sock1.destroyed) sock1.destroy();
    if (sock2 && !sock2.destroyed) sock2.destroy();
    await new Promise((r) => server.close(r));
  }
});

test('MeshDiscovery.markPeerOffline & ActivityMatrix clear stale running/busy state on powered-off node', () => {
  const cfg = {
    nodeId: 'node-host',
    trustedPeers: {
      'node-3080': {
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        platform: 'linux',
        lanIp: '192.168.1.50',
        httpPort: 48788,
        remoteUrl: 'https://3080.example.com'
      }
    }
  };
  const discovery = new MeshDiscovery(
    () => cfg,
    () => ({ nodeId: 'node-host' }),
    () => {},
    null
  );
  discovery.trustedProfiles.set('node-3080', {
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    online: true,
    busy: true,
    currentTask: 'Generating code...',
    telemetry: { cpuPct: 88 },
    ollama: {
      available: true,
      busy: true,
      models: ['qwen4:35b-a3b'],
      loadedModels: ['qwen4:35b-a3b']
    },
    strata: { available: true, starting: true, activeModel: 'qwen4:35b-a3b', models: ['qwen4:35b-a3b'] },
    magnitude: { available: true, starting: false, activeModel: 'qwen4:35b-a3b', models: ['qwen4:35b-a3b'] },
    basalt: { available: true, starting: false, activeModel: 'qwen4:35b-a3b', models: ['qwen4:35b-a3b'] },
    ecosystemSummary: [{ id: 'ecosystem', running: true, gatewayOnline: true, version: '5.24.12' }]
  });

  const ok = discovery.markPeerOffline('node-3080', 'WS_BYE');
  assert.equal(ok, true);

  const [offlineNode] = discovery.getTrustedNodes();
  assert.equal(offlineNode.online, false);
  assert.equal(offlineNode.busy, false);
  assert.equal(offlineNode.currentTask, null);
  assert.equal(offlineNode.telemetry, null);
  assert.equal(offlineNode.ollama.available, false);
  assert.equal(offlineNode.ollama.busy, false);
  assert.deepEqual(offlineNode.ollama.loadedModels, []);
  assert.equal(offlineNode.strata.available, false);
  assert.equal(offlineNode.strata.activeModel, '');
  assert.equal(offlineNode.magnitude.available, false);
  assert.equal(offlineNode.basalt.available, false);
  assert.equal(offlineNode.ecosystemSummary[0].running, false);
  assert.equal(offlineNode.ecosystemSummary[0].gatewayOnline, false);

  // ActivityMatrix must report offline services and cancel running flows for that node
  const matrix = new ActivityMatrix();
  const flow = matrix.beginFlow({
    actionType: 'local-llm',
    fromNodeId: 'node-host',
    fromNodeName: 'Host',
    toNodeId: 'node-3080',
    toNodeName: 'tun-ubun-3080',
    engine: 'local-ai',
    model: 'qwen4:35b-a3b'
  });
  const cancelled = matrix.cancelFlowsForNode('node-3080', 'WS_BYE');
  assert.deepEqual(cancelled, [flow]);

  // Even if caller passes stale dirty flags on an offline node, buildNodeAiServices gates on node.online !== false
  const dirtyOfflineNode = {
    nodeId: 'node-3080',
    nodeName: 'tun-ubun-3080',
    online: false,
    ollama: { available: true, loadedModels: ['qwen4:35b-a3b'], models: ['qwen4:35b-a3b'] },
    strata: { available: true, activeModel: 'qwen4:35b-a3b' }
  };
  const svcs = buildNodeAiServices(dirtyOfflineNode, { activeFlows: matrix.flows });
  assert.ok(svcs.length > 0);
  for (const svc of svcs) {
    assert.equal(svc.active, false, `offline node service ${svc.id} must not report active=true`);
    assert.notEqual(svc.status, 'running');
  }
});

// ---------------------------------------------------------------------------
// 2. AI Routing & qwen4 Protection
// ---------------------------------------------------------------------------

test('selectSmartComputeStrategy protects qwen4 on gpu-heavy node over thin qwen2.5:3b and flags dead magnitude/basalt', () => {
  const thinNode = {
    nodeId: 'node-9888bc6c',
    nodeName: 'tungstalker-ubuntu24',
    online: true,
    vramGb: 0,
    ramGb: 8,
    gpu: { name: 'None', vramGb: 0 },
    ram: { totalGb: 8, freeGb: 4 },
    ollamaAvailable: true,
    ollama: { available: true, models: [{ name: 'qwen2.5:3b' }] },
    models: ['qwen2.5:3b'],
    activeModel: 'qwen2.5:3b',
    clis: [],
    engines: ['local-ai']
  };
  const gpuNode = {
    nodeId: 'node-679f1574',
    nodeName: 'tun-ubun-3080',
    online: true,
    vramGb: 24,
    ramGb: 64,
    gpu: { name: 'RTX 3080', vramGb: 24 },
    ram: { totalGb: 64, freeGb: 48 },
    ollamaAvailable: true,
    ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }] },
    magnitude: { available: false, activeModel: '' },
    basalt: { available: false, activeModel: '' },
    models: ['qwen4:35b-a3b'],
    activeModel: 'qwen4:35b-a3b',
    clis: [],
    engines: ['local-ai']
  };

  const roster = buildAiRoster([thinNode, gpuNode]);

  // Explicit pin to dead magnitude falls back cleanly without crashing
  const magPin = selectSmartComputeStrategy({
    instruction: 'phân tích kiến trúc và sửa lỗi hệ thống',
    roster,
    preferredLead: { nodeId: 'node-679f1574', engine: 'magnitude', model: 'qwen4:35b-a3b' },
    mode: 'auto'
  });
  assert.ok(magPin.leadAi);
  assert.equal(magPin.leadAi.nodeId, 'node-679f1574');

  // Unpinned chat should NOT let 8GB thin node with qwen2.5:3b hijack from 24GB 3080 qwen4
  const unpinned = selectSmartComputeStrategy({
    instruction: 'giải thích đoạn code này giúp anh',
    roster,
    mode: 'auto'
  });
  assert.equal(unpinned.leadAi.nodeId, 'node-679f1574');

  // Both unpinned and preferred selectBestLocalModelAcrossMesh must keep qwen4:35b-a3b over qwen2.5:3b on fast_chat
  const bestLocalUnpinned = selectBestLocalModelAcrossMesh({
    instruction: 'chào bạn',
    categoryOverride: 'fast_chat',
    roster
  });
  assert.equal(bestLocalUnpinned.recommended?.nodeId, 'node-679f1574');
  assert.equal(bestLocalUnpinned.recommended?.model, 'qwen4:35b-a3b');

  const bestLocal = selectBestLocalModelAcrossMesh({
    instruction: 'chào bạn',
    categoryOverride: 'fast_chat',
    roster,
    preferredNodeId: 'node-679f1574'
  });
  assert.equal(bestLocal.recommended?.nodeId, 'node-679f1574');
  assert.equal(bestLocal.recommended?.model, 'qwen4:35b-a3b');

  // Multimodal request (hasMedia + needsVision) selects vision-capable node over non-vision node
  const nonVisionNode = { ...thinNode, nodeId: 'node-no-vision', ollama: { available: true, models: [{ name: 'qwen2.5:7b' }] }, models: ['qwen2.5:7b'], activeModel: 'qwen2.5:7b' };
  const visionNode = { ...gpuNode, ollama: { available: true, models: [{ name: 'qwen4:35b-a3b' }, { name: 'qwen2.5vl:7b' }] }, models: ['qwen4:35b-a3b', 'qwen2.5vl:7b'], activeModel: 'qwen2.5vl:7b' };
  const mediaStrat = selectSmartComputeStrategy({
    instruction: 'Xem giúp anh ảnh chụp màn hình này bị lỗi gì',
    roster: buildAiRoster([nonVisionNode, visionNode]),
    hasMedia: true,
    needsVision: true,
    mode: 'auto'
  });
  assert.ok(mediaStrat.leadAi);
  assert.equal(mediaStrat.leadAi.nodeId, 'node-679f1574');

  // explicitPin local-ai must not escalate planner away from pinned node
  const esc = shouldEscalatePlanner({
    instruction: 'Refactor toàn bộ kiến trúc hệ thống auth và database migration trên nhiều file',
    projectPath: '/tmp/proj',
    projectTree: Array.from({ length: 25 }, (_, i) => `src/f${i}.mjs`),
    explicitPin: true,
    leadAi: { engine: 'local-ai', model: 'qwen4:35b-a3b' },
    hasOnlineApi: true,
    hasCli: true
  });
  assert.equal(esc.escalate, false);
});

test('SwarmOrchestrator.submitChatRequest preserves explicitPin qwen4 in mode=auto and forwards multimodal frames', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-swarm-test-'));
  const chatCalls = [];
  let loadedAttachmentCalls = 0;

  try {
    const nodes = [
      {
        nodeId: 'node-host-thin',
        nodeName: 'tungstalker-ubuntu24',
        isSelf: true,
        online: true,
        ramGb: 8,
        gpu: { vramGb: 0 },
        ollama: { available: true, models: ['qwen2.5:3b'], activeModel: 'qwen2.5:3b' },
        activeModel: 'qwen2.5:3b'
      },
      {
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        isSelf: false,
        online: true,
        ramGb: 64,
        gpu: { name: 'RTX 3080', vramGb: 24 },
        ollama: { available: true, models: ['qwen4:35b-a3b'], activeModel: 'qwen4:35b-a3b' },
        activeModel: 'qwen4:35b-a3b'
      }
    ];

    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      getConfig: () => ({
        nodeId: 'node-host-thin',
        nodeName: 'tungstalker-ubuntu24',
        defaultAiMode: 'auto',
        leadAi: { nodeId: 'node-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' }
      }),
      getLinkedNodes: () => nodes,
      resolveTarget: () => ({ node: nodes[1], url: 'http://127.0.0.1:1', isSelf: false }),
      peerAuthHeaders: () => ({}),
      resolveChatAttachmentImages: async (atts) => {
        loadedAttachmentCalls += 1;
        return [
          {
            attachmentId: atts[0]?.id || 'att-1',
            kind: 'video-frame',
            label: 'demo.mp4 @ 1.0s',
            mimeType: 'image/jpeg',
            base64: 'QUJD'
          }
        ];
      }
    });

    orch._callNodeAiCore = async (args) => {
      chatCalls.push(args);
      return {
        ok: true,
        nodeId: args.targetNodeId,
        nodeName: 'tun-ubun-3080',
        reply: 'Đã đọc khung hình video bằng qwen4.',
        engine: args.engine || 'local-ai',
        model: args.model || 'qwen4:35b-a3b',
        via: 'ollama'
      };
    };

    const res = await orch.submitChatRequest({
      text: '', // Empty prompt with video attachment must succeed
      attachments: [
        {
          id: 'att-video-1',
          kind: 'video',
          name: 'demo.mp4',
          mimeType: 'video/mp4',
          url: '/api/chat/attachments/att-video-1',
          durationSec: 5.0,
          frameCount: 1,
          frameUrls: ['/api/chat/attachments/att-video-1/frame/0']
        }
      ],
      mode: 'auto',
      leadAi: { nodeId: 'node-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' },
      conversationId: 'conv-test-media'
    });

    // submitChatRequest starts the Swarm job asynchronously; wait until background job finishes
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const job = orch.jobs?.find((j) => j.id === (res?.jobId || res?.job?.id));
      if (job && job.status !== 'running' && chatCalls.length >= 1) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(loadedAttachmentCalls, 1);
    assert.ok(chatCalls.length >= 1, '_callNodeAiCore must be invoked');
    assert.equal(chatCalls[0].targetNodeId, 'node-3080', 'mode=auto must respect pinned node-3080');
    assert.equal(chatCalls[0].model, 'qwen4:35b-a3b', 'mode=auto must NOT downgrade qwen4 to qwen2.5:3b');
    assert.deepEqual(chatCalls[0].images, ['QUJD']);
    assert.equal(chatCalls[0].imageParts.length, 1);

    const convId = res?.conversationId || 'conv-default';
    const msgs = orch.getChatHistory(60, convId);
    const userMsg = msgs.find((m) => m.role === 'user');
    assert.ok(userMsg);
    assert.equal(userMsg.attachments?.length, 1);
    assert.equal(userMsg.attachments[0].id, 'att-video-1');

    // Persisted swarm.jobs.json must NOT store raw base64 imageParts
    const jobsRaw = fs.existsSync(path.join(tmpDir, 'swarm.jobs.json'))
      ? fs.readFileSync(path.join(tmpDir, 'swarm.jobs.json'), 'utf8')
      : '';
    assert.equal(jobsRaw.includes('"imageParts"'), false);
    assert.ok(res);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Multimodal Helpers & Cross-Machine Peer Summary Sync
// ---------------------------------------------------------------------------

test('buildProviderMultimodalMessages & extractTextFromMessageContent handle text, arrays, OpenAI & Anthropic formats', () => {
  assert.equal(extractTextFromMessageContent('hello'), 'hello');
  assert.equal(
    extractTextFromMessageContent([
      { type: 'text', text: 'dong 1' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
      { type: 'text', text: 'dong 2' }
    ]),
    'dong 1\ndong 2'
  );

  const baseMsgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Hãy mô tả ảnh này' }
  ];
  const parts = [{ mimeType: 'image/png', base64: 'QUJDRA==' }];

  const openAiRes = buildProviderMultimodalMessages(baseMsgs, parts, 'openai');
  assert.ok(Array.isArray(openAiRes.messages[1].content));
  assert.equal(openAiRes.messages[1].content[0].type, 'text');
  assert.equal(openAiRes.messages[1].content[1].type, 'image_url');
  assert.equal(openAiRes.messages[1].content[1].image_url.url, 'data:image/png;base64,QUJDRA==');
  assert.equal(typeof baseMsgs[1].content, 'string', 'input array must not be mutated');

  const anthropicRes = buildProviderMultimodalMessages(baseMsgs, parts, 'anthropic');
  assert.equal(anthropicRes.system, 'sys');
  assert.ok(Array.isArray(anthropicRes.messages[0].content));
  assert.equal(anthropicRes.messages[0].content[0].type, 'text');
  assert.equal(anthropicRes.messages[0].content[1].type, 'image');
  assert.equal(anthropicRes.messages[0].content[1].source.media_type, 'image/png');
  assert.equal(anthropicRes.messages[0].content[1].source.data, 'QUJDRA==');
});

test('syncSwarmKnownPeers preserves sibling projects, activeModel, ollamaAvailable and vramGb', () => {
  const cfg = {
    trustedPeers: {
      'peer-a': { nodeId: 'peer-a', nodeName: 'Máy A' }
    }
  };
  const updated = syncSwarmKnownPeers(cfg, 'peer-a', {
    swarmMembers: [
      {
        nodeId: 'peer-b',
        nodeName: 'tun-ubun-3080',
        activeModel: 'qwen4:35b-a3b',
        ollamaAvailable: true,
        vramGb: 24,
        projects: [{ id: 'proj-1', name: 'TunLink', path: '/home/tun/TunLink' }]
      }
    ]
  });
  assert.equal(updated, true);
  const synced = cfg.trustedPeers['peer-a'].knownPeers['peer-b'];
  assert.ok(synced);
  assert.equal(synced.activeModel, 'qwen4:35b-a3b');
  assert.equal(synced.ollamaAvailable, true);
  assert.equal(synced.vramGb, 24);
  assert.equal(synced.projects?.[0]?.name, 'TunLink');
});

// ---------------------------------------------------------------------------
// 4. Regression Contract Checks in server.mjs, swarm.mjs & executor.mjs
// ---------------------------------------------------------------------------

test('Contract checks: no qwen3.6 default, no ReferenceError in swarm.mjs, Host chat proxy & media routes exist', () => {
  const swarmSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'swarm.mjs'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const executorSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'executor.mjs'), 'utf8');

  assert.equal(swarmSrc.includes("'qwen3.6'"), false, 'swarm.mjs must not fall back to qwen3.6');
  assert.equal(executorSrc.includes("'qwen3.6'"), false, 'executor.mjs must not fall back to qwen3.6');

  // Verify local Strata branch defines chatMessages before if (!resolved.isSelf)
  const strataMatch = swarmSrc.match(/if\s*\(\s*engine\s*===\s*'strata'\s*\)\s*\{[\s\S]{0,2200}/);
  assert.ok(strataMatch);
  assert.ok(
    strataMatch[0].indexOf('chatMessages') !== -1 &&
      strataMatch[0].indexOf('chatMessages') < strataMatch[0].indexOf('if (!resolved.isSelf)'),
    'chatMessages must be initialized before if (!resolved.isSelf) in Strata branch'
  );

  // Verify catch (err) block in worker execution uses err.message rather than bare workerRes
  const workerCatchIdx = swarmSrc.indexOf('} catch (err) {\n              if (workerFlow)');
  assert.ok(workerCatchIdx !== -1, 'worker catch block should exist');
  const catchSnippet = swarmSrc.slice(workerCatchIdx, workerCatchIdx + 1600);
  assert.equal(catchSnippet.includes('workerRes'), false, 'worker catch block must not reference TDZ workerRes');

  // Verify server.mjs exposes Host proxy, summary param, Range 206, and media upload/frames endpoints
  assert.ok(serverSrc.includes('isSwarmPeerAuthorized'));
  assert.ok(serverSrc.includes('x-tunlink-chat-proxy'));
  assert.ok(serverSrc.includes('chatSource'));
  assert.ok(serverSrc.includes('/api/chat/attachments/upload'));
  assert.ok(serverSrc.includes("pathname.endsWith('/frames')"));
  assert.ok(serverSrc.includes('206'));
  assert.ok(serverSrc.includes('reconcileLeadAiWithRoster'));
});

test('inferChatMediaMime & normalizeLocalMediaPath detect magic bytes, extensions, and local media URIs', () => {
  const pngHdr = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const jpgHdr = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const gifHdr = Buffer.from('GIF89a000000', 'ascii');
  const webpHdr = Buffer.from('RIFF0000WEBP', 'ascii');

  assert.equal(inferChatMediaMime('application/octet-stream', 'blob', pngHdr), 'image/png');
  assert.equal(inferChatMediaMime('', 'clipboard-image', jpgHdr), 'image/jpeg');
  assert.equal(inferChatMediaMime('', '', gifHdr), 'image/gif');
  assert.equal(inferChatMediaMime('', '', webpHdr), 'image/webp');
  assert.equal(inferChatMediaMime('', 'clip.mov', Buffer.from('0000')), 'video/quicktime');
  assert.equal(inferChatMediaMime('image/x-png', 'shot', null), 'image/png');

  assert.equal(normalizeLocalMediaPath('file:///home/tun/Pictures/shot.png'), '/home/tun/Pictures/shot.png');
  assert.equal(normalizeLocalMediaPath('"/home/tun/Pictures/clip.mp4"'), '/home/tun/Pictures/clip.mp4');
  assert.equal(normalizeLocalMediaPath('C:\\Users\\tun\\screen.jpg'), 'C:\\Users\\tun\\screen.jpg');
  assert.equal(normalizeLocalMediaPath('/home/tun/notes.txt'), '');
  assert.equal(normalizeLocalMediaPath('hello world'), '');
});

test('SwarmOrchestrator tracks remaining context and clearConversationContext resets AI memory while keeping history', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-ctx-test-'));
  try {
    const orch = new SwarmOrchestrator({
      dataDir: tmpDir,
      getConfig: () => ({
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        ollamaNumCtx: 8192,
        chatContextMessages: 16,
        leadAi: { nodeId: 'node-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' }
      }),
      getLinkedNodes: () => []
    });

    const conv = orch.createConversation({ title: 'Test Context Flow' });
    const roster = [
      {
        nodeId: 'node-3080',
        nodeName: 'tun-ubun-3080',
        activeModel: 'qwen4:35b-a3b',
        models: ['qwen4:35b-a3b'],
        loadedModels: [{ name: 'qwen4:35b-a3b', contextLength: 8192 }]
      }
    ];
    const leadAi = { nodeId: 'node-3080', nodeName: 'tun-ubun-3080', engine: 'local-ai', model: 'qwen4:35b-a3b' };

    const u0 = orch.getConversationContextUsage({ conversationId: conv.id, leadAi, roster });
    assert.equal(u0.maxTokens, 8192);
    assert.equal(u0.activeMessageCount, 0);
    assert.ok(u0.remainingPct > 85);

    const longText = 'Phân tích kiến trúc hệ thống TunLink Swarm '.repeat(120);
    const oldTime = new Date(Date.now() - 5000).toISOString();
    const m1 = orch.appendChat({
      conversationId: conv.id,
      role: 'user',
      sender: 'Bạn',
      text: longText,
      attachments: [{ id: 'att-1', kind: 'image', name: 'shot.png', url: '/api/chat/attachments/att-1' }]
    });
    m1.createdAt = oldTime;
    const m2 = orch.appendChat({
      conversationId: conv.id,
      role: 'assistant',
      sender: 'qwen4',
      text: longText
    });
    m2.createdAt = oldTime;

    const u1 = orch.getConversationContextUsage({ conversationId: conv.id, leadAi, roster });
    assert.equal(u1.activeMessageCount, 2);
    assert.ok(u1.usedTokens > u0.usedTokens);
    assert.ok(u1.remainingPct < u0.remainingPct);
    assert.ok(u1.breakdown.mediaTokens >= 350);

    const cleared = orch.clearConversationContext(conv.id);
    assert.equal(cleared.conversationId, conv.id);
    assert.equal(cleared.contextResetCount, 1);

    const u2 = orch.getConversationContextUsage({ conversationId: conv.id, leadAi, roster });
    assert.equal(u2.activeMessageCount, 0);
    assert.equal(u2.usedTokens, u0.usedTokens);
    assert.equal(u2.remainingPct, u0.remainingPct);

    // UI still keeps visible history + context-reset divider while AI active memory starts fresh
    const fullHistory = orch.getChatHistory(60, conv.id);
    assert.equal(fullHistory.length, 3);
    assert.equal(fullHistory[2].meta?.kind, 'context-reset');
    assert.equal(orch.getActiveContextMessages(conv.id).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Contract checks: Antigravity-style paste proxy fix, local-path endpoint, and context/clear hooks exist', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const chatJsSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.js'), 'utf8');
  const chatHtmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  const appJsSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'app.js'), 'utf8');
  const indexHtmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  const gtkPySrc = fs.readFileSync(path.join(ROOT_DIR, 'desktop', 'linux', 'tunlink-desktop-gtk.py'), 'utf8');

  assert.equal(isLocalOriginRestrictedPath('/api/chat/attachments/from-clipboard'), true);
  assert.equal(isLocalOriginRestrictedPath('/api/chat/attachments/from-local-path'), true);
  assert.ok(serverSrc.includes('preReadBodyBuf'));
  assert.ok(serverSrc.includes('/api/chat/attachments/from-local-path'));
  assert.ok(serverSrc.includes('/api/chat/attachments/from-clipboard'));
  assert.ok(serverSrc.includes('returnBase64'));
  assert.ok(serverSrc.includes('parsed.isLocal = isLocalRequest(req)'));
  assert.ok(serverSrc.includes('/api/chat/context/clear'));
  assert.ok(serverSrc.includes('inferChatMediaMime'));
  assert.equal(typeof readOsClipboardMedia, 'function');

  assert.ok(gtkPySrc.includes('readClipboardMedia'));
  assert.ok(gtkPySrc.includes('read_clipboard_media'));

  assert.ok(chatHtmlSrc.includes('btn-chat-ctx-gauge'));
  assert.ok(chatHtmlSrc.includes('btn-clear-context'));
  assert.ok(chatHtmlSrc.includes('btn-paste-clipboard'));
  assert.ok(chatJsSrc.includes('extractClipboardMedia'));
  assert.ok(chatJsSrc.includes('uploadOsClipboardMediaForChat'));
  assert.ok(chatJsSrc.includes('127.0.0.1:48788/api/chat/attachments/from-clipboard'));
  assert.ok(chatJsSrc.includes("document.addEventListener('keydown'"));
  assert.ok(chatJsSrc.includes('renderChatContextMeter'));
  assert.ok(chatJsSrc.includes('/api/chat/context/clear'));
  assert.ok(chatJsSrc.includes("document.addEventListener('paste'"));

  assert.ok(indexHtmlSrc.includes('qchat-ctx-bar'));
  assert.ok(indexHtmlSrc.includes('btn-qchat-clear-ctx'));
  assert.ok(indexHtmlSrc.includes('btn-qchat-paste'));
  assert.ok(appJsSrc.includes('handleQchatPasteEvent'));
  assert.ok(appJsSrc.includes('uploadQchatOsClipboardMedia'));
  assert.ok(appJsSrc.includes('127.0.0.1:48788/api/chat/attachments/from-clipboard'));
  assert.ok(appJsSrc.includes("document.addEventListener('keydown'"));
  assert.ok(appJsSrc.includes('renderQuickChatContextMeter'));
  assert.ok(appJsSrc.includes('/api/chat/context/clear'));
});
