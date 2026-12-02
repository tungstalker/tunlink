import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
  ROOT_DIR,
  loadConfig,
  saveConfig,
  loadHistory,
  saveHistory,
  loadFilesLog,
  saveFilesLog,
  generatePairPassword
} from './config.mjs';
import { getSystemProfile, getPrimaryLanIp } from './system.mjs';
import { MeshDiscovery } from './discovery.mjs';
import {
  PairingManager,
  verifyPassword,
  verifySecret,
  deriveSharedSecret,
  computeNonceProof,
  normalizeIp
} from './pairing.mjs';
import { executeTaskLocally } from './executor.mjs';
import {
  saveIncomingStream,
  listInboxFiles,
  resolveDownloadableFile,
  deleteInboxFile,
  sanitizeFileName
} from './files.mjs';
import { AutoUpdater } from './updater.mjs';

const APP_VERSION = '2.1.0';
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

let config = loadConfig();
let history = loadHistory();
let filesLog = loadFilesLog();
const busyState = { busy: false, currentTask: null };
const pairing = new PairingManager();

function getLocalBeacon() {
  return {
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    platform: os.platform(),
    arch: os.arch(),
    lanIp: getPrimaryLanIp(),
    httpPort: config.httpPort
  };
}

async function getLocalProfile() {
  return getSystemProfile(config, busyState);
}

const discovery = new MeshDiscovery(
  () => config,
  getLocalBeacon,
  () => saveConfig(config)
);

const updater = new AutoUpdater({
  getConfig: () => config,
  isBusy: () => busyState.busy,
  onBeforeRestart: async () => {
    discovery.stop();
    updater.stop();
    await new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 1000);
    });
  }
});

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TunLink-Node, X-File-Name, X-Target-Node, X-Project-Id, X-Sub-Dir',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 10 * 1024 * 1024) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function isLocalRequest(req) {
  const remote = normalizeIp(req.socket?.remoteAddress || '');
  return remote === '127.0.0.1' || remote === '::1';
}

function isBlocked(nodeId) {
  return (config.blockedPeers || []).some((b) => b.nodeId === nodeId);
}

function addBlockedPeer(nodeId, nodeName) {
  if (!nodeId || nodeId === config.nodeId) return;
  if (!isBlocked(nodeId)) {
    config.blockedPeers.push({
      nodeId,
      nodeName: nodeName || nodeId,
      blockedAt: new Date().toISOString()
    });
  }
}

function authenticatePeer(req) {
  if (isLocalRequest(req)) {
    return { ok: true, isLocal: true, peerNodeId: config.nodeId, peer: null };
  }
  const senderId = String(req.headers['x-tunlink-node'] || '').trim();
  const auth = String(req.headers.authorization || '').trim();
  if (!senderId || !auth.startsWith('Bearer ')) {
    return { ok: false, code: 'UNPAIRED', error: 'Thiếu thông tin xác thực TunLink peer.' };
  }
  if (isBlocked(senderId)) {
    return { ok: false, code: 'UNPAIRED', error: 'Máy này đã bị chặn hoặc gỡ liên kết.' };
  }
  const peer = config.trustedPeers?.[senderId];
  if (!peer || !peer.sharedSecret) {
    return { ok: false, code: 'UNPAIRED', error: 'Hai máy chưa liên kết hoặc đã bị gỡ liên kết.' };
  }
  const token = auth.slice('Bearer '.length).trim();
  if (!verifySecret(token, peer.sharedSecret)) {
    return { ok: false, code: 'UNPAIRED', error: 'Token xác thực không hợp lệ.' };
  }
  return { ok: true, isLocal: false, peerNodeId: senderId, peer };
}

function peerAuthHeaders(peer) {
  return {
    'X-TunLink-Node': config.nodeId,
    Authorization: `Bearer ${peer.sharedSecret}`
  };
}

async function getLinkedNodes() {
  const local = await getLocalProfile();
  const trusted = discovery.getTrustedNodes().map((p) => ({ ...p, isSelf: false }));
  return [{ ...local, isSelf: true, online: true, paired: true, source: 'self' }, ...trusted];
}

async function findBestAiHub() {
  const nodes = await getLinkedNodes();
  const candidates = nodes
    .filter((n) => n.online && n.ollama?.available && (n.ollama.models?.length || 0) > 0)
    .sort((a, b) => (b.aiScore || 0) - (a.aiScore || 0));

  if (candidates.length === 0) return null;
  const best = candidates[0];
  const preferredModel =
    best.ollama.models.find((m) => m.name.startsWith(config.defaultModel))?.name ||
    best.ollama.models[0].name;

  if (best.isSelf) {
    return {
      nodeId: best.nodeId,
      nodeName: best.nodeName,
      isRemote: false,
      model: preferredModel,
      chatUrl: `${config.ollamaUrl}/api/chat`,
      openaiUrl: `${config.ollamaUrl}/v1/chat/completions`,
      authHeaders: null
    };
  }

  const peer = config.trustedPeers[best.nodeId];
  if (!peer) return null;
  return {
    nodeId: best.nodeId,
    nodeName: best.nodeName,
    isRemote: true,
    model: preferredModel,
    chatUrl: `http://${best.lanIp}:${best.httpPort}/api/ai/api/chat`,
    openaiUrl: `http://${best.lanIp}:${best.httpPort}/api/ai/v1/chat/completions`,
    authHeaders: peerAuthHeaders(peer)
  };
}

function recordHistory(entry) {
  history.unshift(entry);
  if (history.length > 100) history = history.slice(0, 100);
  saveHistory(history);
}

function recordFileTransfer(entry) {
  filesLog.unshift(entry);
  if (filesLog.length > 200) filesLog = filesLog.slice(0, 200);
  saveFilesLog(filesLog);
}

function findLinkedTarget(targetNodeId, projectId) {
  const trustedList = discovery.getTrustedNodes();
  if (targetNodeId) {
    if (targetNodeId === config.nodeId || targetNodeId === config.nodeName) {
      return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
    }
    const found = trustedList.find(
      (n) => n.nodeId === targetNodeId || n.nodeName.toLowerCase() === String(targetNodeId).toLowerCase()
    );
    if (found) {
      const peer = config.trustedPeers[found.nodeId];
      return { isSelf: false, node: found, peer };
    }
    return null;
  }

  if (projectId && projectId !== '__system__') {
    if ((config.projects || []).some((p) => p.id === projectId || p.name.toLowerCase() === projectId.toLowerCase())) {
      return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
    }
    const found = trustedList.find((n) =>
      (n.projects || []).some((p) => p.id === projectId || p.name.toLowerCase() === projectId.toLowerCase())
    );
    if (found) {
      return { isSelf: false, node: found, peer: config.trustedPeers[found.nodeId] };
    }
  }

  return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
}

async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TunLink-Node, X-File-Name, X-Target-Node, X-Project-Id, X-Sub-Dir',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const remoteIp = normalizeIp(req.socket?.remoteAddress || '');

  try {
    // =========================================================
    // 1. PUBLIC ENDPOINTS (Minimal info + Mutual Pairing Handshake)
    // =========================================================
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        app: 'TunLink',
        version: APP_VERSION,
        status: 'ok',
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        platform: os.platform()
      });
    }

    if (req.method === 'GET' && pathname === '/api/pair/info') {
      return sendJson(res, 200, getLocalBeacon());
    }

    // Step 1 (on Machine B): Receive pairing request from Machine A with B's password
    if (req.method === 'POST' && pathname === '/api/pair/request') {
      const rate = pairing.checkRateLimit(remoteIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }

      const body = await readJsonBody(req);
      const { reqId, fromNodeId, fromNodeName, fromPlatform, fromPort, targetPassword, halfSecretA } = body;
      if (!reqId || !fromNodeId || !targetPassword || !halfSecretA) {
        return sendJson(res, 400, { error: 'Thiếu dữ liệu yêu cầu kết nối.' });
      }
      if (fromNodeId === config.nodeId) {
        return sendJson(res, 400, { error: 'Không thể tự liên kết với chính mình.' });
      }
      if (isBlocked(fromNodeId)) {
        return sendJson(res, 403, { error: 'Máy này đã bị chặn liên kết trên máy đích.' });
      }
      if (!verifyPassword(targetPassword, config.pairPassword)) {
        pairing.recordFailure(remoteIp);
        return sendJson(res, 401, { error: 'Mật khẩu của máy đích không đúng!' });
      }

      pairing.clearFailures(remoteIp);
      const effectiveIp = remoteIp === '::1' ? '127.0.0.1' : (remoteIp || body.fromIp);
      pairing.addIncoming({
        reqId,
        fromNodeId,
        fromNodeName: fromNodeName || fromNodeId,
        fromPlatform: fromPlatform || 'unknown',
        fromIp: effectiveIp,
        fromPort: Number(fromPort) || 48788,
        halfSecretA
      });

      return sendJson(res, 200, {
        ok: true,
        status: 'pending_peer_approval',
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        message: `Mật khẩu đúng! Hãy sang máy "${config.nodeName}" nhập mật khẩu của máy bạn để hoàn tất liên kết.`
      });
    }

    // Step 2 (on Machine A): Machine B sends A's password + halfSecretB to complete mutual trust
    if (req.method === 'POST' && pathname === '/api/pair/complete') {
      const rate = pairing.checkRateLimit(remoteIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }

      const body = await readJsonBody(req);
      const { reqId, fromNodeId, fromNodeName, fromPlatform, fromPort, requesterPassword, halfSecretB } = body;
      if (!reqId || !fromNodeId || !requesterPassword || !halfSecretB) {
        return sendJson(res, 400, { error: 'Thiếu dữ liệu xác nhận liên kết.' });
      }

      const pending = pairing.getOutgoing(reqId);
      if (!pending || pending.targetNodeId !== fromNodeId) {
        return sendJson(res, 404, { error: 'Yêu cầu liên kết không tồn tại hoặc đã hết hạn.' });
      }
      if (!verifyPassword(requesterPassword, config.pairPassword)) {
        pairing.recordFailure(remoteIp);
        return sendJson(res, 401, { error: 'Mật khẩu của máy yêu cầu không đúng!' });
      }

      pairing.clearFailures(remoteIp);
      const sharedSecret = deriveSharedSecret(pending.halfSecretA, halfSecretB, config.nodeId, fromNodeId);
      const effectiveIp = pending.targetIp || (remoteIp === '::1' ? '127.0.0.1' : remoteIp);

      // Remove from blocked list if previously blocked
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== fromNodeId);
      config.trustedPeers[fromNodeId] = {
        nodeId: fromNodeId,
        nodeName: fromNodeName || pending.targetNodeName || fromNodeId,
        lanIp: effectiveIp,
        httpPort: Number(fromPort) || pending.targetPort || 48788,
        platform: fromPlatform || 'unknown',
        sharedSecret,
        pairedAt: new Date().toISOString()
      };
      saveConfig(config);
      pairing.deleteOutgoing(reqId);
      discovery.syncAll();

      return sendJson(res, 200, {
        ok: true,
        paired: true,
        nodeId: config.nodeId,
        nodeName: config.nodeName
      });
    }

    // Remote rejection notification (deletes matching outgoing request)
    if (req.method === 'POST' && pathname === '/api/pair/reject-notify') {
      const body = await readJsonBody(req);
      const pending = pairing.getOutgoing(body.reqId);
      if (pending && pending.targetNodeId === body.fromNodeId) {
        pairing.deleteOutgoing(body.reqId);
      }
      return sendJson(res, 200, { ok: true });
    }

    // =========================================================
    // 2. LOCAL-ONLY DASHBOARD & ORCHESTRATOR ENDPOINTS
    // =========================================================
    const localOnlyRoutes = new Set([
      '/api/mesh/nodes',
      '/api/mesh/dispatch',
      '/api/mesh/files/upload',
      '/api/mesh/files/send-path',
      '/api/mesh/files/pull',
      '/api/mesh/files/list',
      '/api/pair/regenerate',
      '/api/pair/initiate',
      '/api/pair/approve',
      '/api/pair/reject',
      '/api/pair/cancel',
      '/api/pair/remove',
      '/api/pair/block',
      '/api/pair/unblock',
      '/api/config',
      '/api/projects',
      '/api/peers/probe',
      '/api/update/check'
    ]);

    if (
      localOnlyRoutes.has(pathname) ||
      pathname.startsWith('/api/projects/') ||
      pathname.startsWith('/api/files/download/') ||
      (req.method === 'DELETE' && pathname.startsWith('/api/files/'))
    ) {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: 'Endpoint chỉ dành cho bảng điều khiển cục bộ (localhost).' });
      }

      // Full cluster overview for local dashboard & NOD
      if (req.method === 'GET' && pathname === '/api/mesh/nodes') {
        const nodes = await getLinkedNodes();
        const aiHub = await findBestAiHub();
        return sendJson(res, 200, {
          version: APP_VERSION,
          selfNodeId: config.nodeId,
          pairPassword: config.pairPassword,
          inboxDir: config.inboxDir,
          aiHub: aiHub ? { nodeId: aiHub.nodeId, nodeName: aiHub.nodeName, model: aiHub.model, isRemote: aiHub.isRemote } : null,
          nodes,
          discovered: discovery.getDiscoveredUnpaired(),
          pending: pairing.getPublicPending(),
          blockedPeers: config.blockedPeers || [],
          inboxFiles: listInboxFiles(config),
          filesHistory: filesLog.slice(0, 40),
          history: history.slice(0, 30),
          updater: updater.getState()
        });
      }

      // Check & apply GitHub auto-update immediately
      if (req.method === 'POST' && pathname === '/api/update/check') {
        const body = await readJsonBody(req);
        const result = await updater.checkAndMaybeUpdate({
          forceApply: Boolean(body.apply),
          trigger: 'manual'
        });
        return sendJson(res, 200, result);
      }

      // Regenerate or set custom pairing password
      if (req.method === 'POST' && pathname === '/api/pair/regenerate') {
        const body = await readJsonBody(req);
        if (body.customPassword && String(body.customPassword).trim()) {
          const clean = String(body.customPassword).trim();
          if (clean.length < 4) {
            return sendJson(res, 400, { error: 'Mật khẩu tự đặt cần tối thiểu 4 ký tự.' });
          }
          config.pairPassword = clean;
        } else {
          config.pairPassword = generatePairPassword();
        }
        saveConfig(config);
        return sendJson(res, 200, { ok: true, pairPassword: config.pairPassword });
      }

      // Local UI initiates Step 1 pairing to another machine
      if (req.method === 'POST' && pathname === '/api/pair/initiate') {
        const body = await readJsonBody(req);
        const { targetNodeId, targetNodeName, targetIp, targetPort = 48788, targetPassword } = body;
        if (!targetIp || !targetPassword) {
          return sendJson(res, 400, { error: 'Vui lòng nhập mật khẩu của máy đích.' });
        }

        // Probe target first if nodeId is not known
        let resolvedNodeId = targetNodeId;
        let resolvedNodeName = targetNodeName;
        if (!resolvedNodeId) {
          const probed = await discovery.probeManualUrl(`http://${targetIp}:${targetPort}`);
          if (!probed) return sendJson(res, 502, { error: `Không kết nối được tới http://${targetIp}:${targetPort}` });
          resolvedNodeId = probed.nodeId;
          resolvedNodeName = probed.nodeName;
        }

        if (config.trustedPeers[resolvedNodeId]) {
          return sendJson(res, 409, { error: 'Hai máy này đã liên kết với nhau rồi.' });
        }

        // Unblock if previously blocked locally
        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== resolvedNodeId);
        saveConfig(config);

        const outReq = pairing.createOutgoing({
          targetNodeId: resolvedNodeId,
          targetNodeName: resolvedNodeName || resolvedNodeId,
          targetIp,
          targetPort
        });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const remoteRes = await fetch(`http://${targetIp}:${targetPort}/api/pair/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reqId: outReq.reqId,
              fromNodeId: config.nodeId,
              fromNodeName: config.nodeName,
              fromPlatform: os.platform(),
              fromIp: getPrimaryLanIp(),
              fromPort: config.httpPort,
              targetPassword,
              halfSecretA: outReq.halfSecretA
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          const data = await remoteRes.json();
          if (!remoteRes.ok) {
            pairing.deleteOutgoing(outReq.reqId);
            return sendJson(res, remoteRes.status, { error: data.error || 'Máy đích từ chối yêu cầu.' });
          }
          return sendJson(res, 200, {
            ok: true,
            reqId: outReq.reqId,
            message: data.message
          });
        } catch (err) {
          clearTimeout(timer);
          pairing.deleteOutgoing(outReq.reqId);
          return sendJson(res, 502, { error: `Không gọi được tới máy đích (${targetIp}:${targetPort}): ${err.message}` });
        }
      }

      // Local UI approves Step 2 incoming request by entering requester's password
      if (req.method === 'POST' && pathname === '/api/pair/approve') {
        const body = await readJsonBody(req);
        const { reqId, requesterPassword } = body;
        if (!reqId || !requesterPassword) {
          return sendJson(res, 400, { error: 'Vui lòng nhập mật khẩu của máy gửi yêu cầu.' });
        }

        const inc = pairing.getIncoming(reqId);
        if (!inc) {
          return sendJson(res, 404, { error: 'Yêu cầu liên kết không còn tồn tại hoặc đã hết hạn.' });
        }

        const halfSecretB = crypto.randomBytes(32).toString('hex');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const remoteRes = await fetch(`http://${inc.fromIp}:${inc.fromPort}/api/pair/complete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reqId: inc.reqId,
              fromNodeId: config.nodeId,
              fromNodeName: config.nodeName,
              fromPlatform: os.platform(),
              fromPort: config.httpPort,
              requesterPassword,
              halfSecretB
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          const data = await remoteRes.json();
          if (!remoteRes.ok) {
            return sendJson(res, remoteRes.status, { error: data.error || 'Xác nhận mật khẩu thất bại.' });
          }

          const sharedSecret = deriveSharedSecret(inc.halfSecretA, halfSecretB, inc.fromNodeId, config.nodeId);
          config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== inc.fromNodeId);
          config.trustedPeers[inc.fromNodeId] = {
            nodeId: inc.fromNodeId,
            nodeName: inc.fromNodeName,
            lanIp: inc.fromIp,
            httpPort: inc.fromPort,
            platform: inc.fromPlatform,
            sharedSecret,
            pairedAt: new Date().toISOString()
          };
          saveConfig(config);
          pairing.deleteIncoming(reqId);
          await discovery.syncAll();

          return sendJson(res, 200, {
            ok: true,
            paired: true,
            peer: { nodeId: inc.fromNodeId, nodeName: inc.fromNodeName }
          });
        } catch (err) {
          clearTimeout(timer);
          return sendJson(res, 502, { error: `Không kết nối được lại với ${inc.fromNodeName}: ${err.message}` });
        }
      }

      // Reject incoming pairing request
      if (req.method === 'POST' && pathname === '/api/pair/reject') {
        const body = await readJsonBody(req);
        const inc = pairing.getIncoming(body.reqId);
        if (inc) {
          pairing.deleteIncoming(body.reqId);
          // Best-effort notify requester
          fetch(`http://${inc.fromIp}:${inc.fromPort}/api/pair/reject-notify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reqId: inc.reqId, fromNodeId: config.nodeId })
          }).catch(() => {});
        }
        return sendJson(res, 200, { ok: true });
      }

      // Cancel outgoing pairing request
      if (req.method === 'POST' && pathname === '/api/pair/cancel') {
        const body = await readJsonBody(req);
        pairing.deleteOutgoing(body.reqId);
        return sendJson(res, 200, { ok: true });
      }

      // Remove/Unlink a trusted peer (and optionally hide mutually so they don't see each other)
      if (req.method === 'POST' && pathname === '/api/pair/remove') {
        const body = await readJsonBody(req);
        const { nodeId, hide = false, hideMutual = false } = body;
        if (!nodeId) return sendJson(res, 400, { error: 'Thiếu nodeId.' });

        const peer = config.trustedPeers?.[nodeId];
        if (peer) {
          // Notify remote peer immediately (best-effort; if offline, 401 UNPAIRED auto-cleans later)
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          try {
            await fetch(`http://${peer.lanIp}:${peer.httpPort}/api/pair/unpair`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
              body: JSON.stringify({ hideMutual: Boolean(hideMutual) }),
              signal: controller.signal
            });
          } catch {
            // Peer may be offline — local removal still succeeds
          } finally {
            clearTimeout(timer);
          }
          delete config.trustedPeers[nodeId];
        }

        if (hide || hideMutual) {
          addBlockedPeer(nodeId, peer?.nodeName || body.nodeName || nodeId);
        }
        pairing.clearNodeRequests(nodeId);
        discovery.removeNode(nodeId);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, removed: nodeId, hidden: Boolean(hide || hideMutual) });
      }

      // Hide/Block an unpaired discovered peer
      if (req.method === 'POST' && pathname === '/api/pair/block') {
        const body = await readJsonBody(req);
        if (!body.nodeId) return sendJson(res, 400, { error: 'Thiếu nodeId.' });
        addBlockedPeer(body.nodeId, body.nodeName || body.nodeId);
        pairing.clearNodeRequests(body.nodeId);
        discovery.removeNode(body.nodeId);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, blockedPeers: config.blockedPeers });
      }

      // Unhide/Unblock a previously hidden peer
      if (req.method === 'POST' && pathname === '/api/pair/unblock') {
        const body = await readJsonBody(req);
        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== body.nodeId);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, blockedPeers: config.blockedPeers });
      }

      // Update local config
      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await readJsonBody(req);
        if (body.nodeName && body.nodeName.trim()) config.nodeName = body.nodeName.trim();
        if (body.defaultModel && body.defaultModel.trim()) config.defaultModel = body.defaultModel.trim();
        if (body.ollamaUrl && body.ollamaUrl.trim()) config.ollamaUrl = body.ollamaUrl.trim();
        if (body.inboxDir && body.inboxDir.trim()) config.inboxDir = body.inboxDir.trim();
        if (typeof body.autoUpdate === 'boolean') config.autoUpdate = body.autoUpdate;
        if (body.autoUpdateIntervalMin && Number(body.autoUpdateIntervalMin) >= 1) {
          config.autoUpdateIntervalMin = Math.min(1440, Math.round(Number(body.autoUpdateIntervalMin)));
        }
        saveConfig(config);
        discovery.broadcastOnce();
        updater.scheduleLoop();
        return sendJson(res, 200, {
          ok: true,
          config: {
            nodeName: config.nodeName,
            defaultModel: config.defaultModel,
            inboxDir: config.inboxDir,
            autoUpdate: config.autoUpdate,
            autoUpdateIntervalMin: config.autoUpdateIntervalMin
          }
        });
      }

      // Projects CRUD on this node
      if (req.method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        if (!body.name || !body.path) {
          return sendJson(res, 400, { error: 'Thiếu name hoặc path của dự án.' });
        }
        const id = body.id || body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `proj-${Date.now()}`;
        const existingIdx = config.projects.findIndex((p) => p.id === id);
        const item = {
          id,
          name: body.name.trim(),
          path: body.path.trim(),
          description: (body.description || '').trim()
        };
        if (existingIdx >= 0) config.projects[existingIdx] = item;
        else config.projects.push(item);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, project: item, projects: config.projects });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/projects/')) {
        const id = decodeURIComponent(pathname.slice('/api/projects/'.length));
        config.projects = config.projects.filter((p) => p.id !== id);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, projects: config.projects });
      }

      // Manual peer probe (e.g. Tailscale / cross-subnet IP)
      if (req.method === 'POST' && pathname === '/api/peers/probe') {
        const body = await readJsonBody(req);
        if (!body.url) return sendJson(res, 400, { error: 'Thiếu URL máy đích (vd: http://192.168.1.50:48788)' });
        let cleanUrl = body.url.trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(cleanUrl)) cleanUrl = `http://${cleanUrl}`;
        if (!/:\d+$/.test(cleanUrl)) cleanUrl = `${cleanUrl}:48788`;

        const probed = await discovery.probeManualUrl(cleanUrl);
        if (!probed) {
          return sendJson(res, 502, { error: `Không tìm thấy máy TunLink đang chạy tại ${cleanUrl}` });
        }
        if (!config.manualPeers.includes(cleanUrl)) {
          config.manualPeers.push(cleanUrl);
          saveConfig(config);
        }
        return sendJson(res, 200, { ok: true, peer: probed });
      }

      // Smart Mesh Dispatch (Local or Linked Peer)
      if (req.method === 'POST' && pathname === '/api/mesh/dispatch') {
        const body = await readJsonBody(req);
        const { targetNodeId, projectId, engine = 'local-ai', instruction, continueLast = false } = body;
        if (!instruction || !instruction.trim()) {
          return sendJson(res, 400, { error: 'Thiếu nội dung yêu cầu (instruction).' });
        }

        const resolved = findLinkedTarget(targetNodeId, projectId);
        if (!resolved) {
          return sendJson(res, 404, { error: `Không tìm thấy máy đã liên kết: ${targetNodeId}` });
        }

        if (resolved.isSelf) {
          const localRes = await fetch(`http://127.0.0.1:${config.httpPort}/api/task`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId, engine, instruction, continueLast })
          });
          const data = await localRes.json();
          return sendJson(res, localRes.status, data);
        }

        const { node, peer } = resolved;
        if (!node.online) {
          return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });
        }
        const remoteRes = await fetch(`http://${node.lanIp}:${node.httpPort}/api/task`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
          body: JSON.stringify({ projectId, engine, instruction, continueLast })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) recordHistory(data);
        return sendJson(res, remoteRes.status, data);
      }

      // File Bridge: Browser streams upload to a linked peer (or self)
      if (req.method === 'POST' && pathname === '/api/mesh/files/upload') {
        const targetNodeId = decodeURIComponent(String(req.headers['x-target-node'] || '').trim());
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        const projectId = decodeURIComponent(String(req.headers['x-project-id'] || '__inbox__'));
        const subDir = decodeURIComponent(String(req.headers['x-sub-dir'] || ''));

        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Máy đích chưa liên kết hoặc không tồn tại.' });

        if (resolved.isSelf) {
          const saved = await saveIncomingStream({ stream: req, config, fileName, projectId, subDir });
          const entry = {
            id: `file-${crypto.randomBytes(4).toString('hex')}`,
            direction: 'received',
            fromNodeName: config.nodeName,
            toNodeName: config.nodeName,
            ...saved,
            createdAt: new Date().toISOString()
          };
          recordFileTransfer(entry);
          return sendJson(res, 200, { ok: true, transfer: entry });
        }

        const { node, peer } = resolved;
        if (!node.online) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const remoteRes = await fetch(`http://${node.lanIp}:${node.httpPort}/api/files/receive`, {
          method: 'POST',
          headers: {
            ...peerAuthHeaders(peer),
            'X-File-Name': encodeURIComponent(fileName),
            'X-Project-Id': encodeURIComponent(projectId),
            'X-Sub-Dir': encodeURIComponent(subDir)
          },
          body: Readable.toWeb(req),
          duplex: 'half'
        });
        const data = await remoteRes.json();
        if (!remoteRes.ok) return sendJson(res, remoteRes.status, data);

        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'sent',
          fromNodeName: config.nodeName,
          toNodeName: node.nodeName,
          fileName: data.transfer.fileName,
          savedPath: data.transfer.savedPath,
          size: data.transfer.size,
          sha256: data.transfer.sha256,
          destinationName: data.transfer.destinationName,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // File Bridge (for NOD / CLI): Send a local file path directly to a linked peer
      if (req.method === 'POST' && pathname === '/api/mesh/files/send-path') {
        const body = await readJsonBody(req);
        const { targetNodeId, localPath, projectId = '__inbox__', subDir = '' } = body;
        if (!targetNodeId || !localPath) {
          return sendJson(res, 400, { error: 'Thiếu targetNodeId hoặc localPath.' });
        }
        if (!fs.existsSync(localPath) || !fs.statSync(localPath).isFile()) {
          return sendJson(res, 404, { error: `File nguồn không tồn tại: ${localPath}` });
        }
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy đích đã liên kết.' });
        }
        const { node, peer } = resolved;
        if (!node.online) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const fileName = path.basename(localPath);
        const fileStream = fs.createReadStream(localPath);
        const remoteRes = await fetch(`http://${node.lanIp}:${node.httpPort}/api/files/receive`, {
          method: 'POST',
          headers: {
            ...peerAuthHeaders(peer),
            'X-File-Name': encodeURIComponent(fileName),
            'X-Project-Id': encodeURIComponent(projectId),
            'X-Sub-Dir': encodeURIComponent(subDir)
          },
          body: Readable.toWeb(fileStream),
          duplex: 'half'
        });
        const data = await remoteRes.json();
        if (!remoteRes.ok) return sendJson(res, remoteRes.status, data);

        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'sent',
          fromNodeName: config.nodeName,
          toNodeName: node.nodeName,
          fileName: data.transfer.fileName,
          savedPath: data.transfer.savedPath,
          size: data.transfer.size,
          sha256: data.transfer.sha256,
          destinationName: data.transfer.destinationName,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // File Bridge (for NOD / UI): Pull a file from a linked peer into local inbox/project
      if (req.method === 'POST' && pathname === '/api/mesh/files/pull') {
        const body = await readJsonBody(req);
        const { sourceNodeId, fileName, sourceProjectId = '__inbox__', relPath = '', localProjectId = '__inbox__', localSubDir = '' } = body;
        if (!sourceNodeId || (!fileName && !relPath)) {
          return sendJson(res, 400, { error: 'Thiếu sourceNodeId hoặc tên file cần lấy.' });
        }
        const resolved = findLinkedTarget(sourceNodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 404, { error: 'Không tìm thấy máy nguồn đã liên kết.' });
        }
        const { node, peer } = resolved;
        if (!node.online) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const qs = new URLSearchParams({
          fileName: fileName || '',
          projectId: sourceProjectId,
          relPath
        });
        const remoteRes = await fetch(`http://${node.lanIp}:${node.httpPort}/api/files/raw?${qs.toString()}`, {
          headers: peerAuthHeaders(peer)
        });
        if (!remoteRes.ok) {
          let errData = {};
          try { errData = await remoteRes.json(); } catch {}
          return sendJson(res, remoteRes.status, { error: errData.error || 'Không thể tải file từ máy nguồn.' });
        }
        const remoteName = decodeURIComponent(remoteRes.headers.get('x-file-name') || fileName || path.basename(relPath));
        const nodeStream = Readable.fromWeb(remoteRes.body);
        const saved = await saveIncomingStream({
          stream: nodeStream,
          config,
          fileName: remoteName,
          projectId: localProjectId,
          subDir: localSubDir
        });
        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'received',
          fromNodeName: node.nodeName,
          toNodeName: config.nodeName,
          ...saved,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // List files on self or a linked peer
      if (req.method === 'GET' && pathname === '/api/mesh/files/list') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, { nodeId: config.nodeId, nodeName: config.nodeName, inboxDir: config.inboxDir, files: listInboxFiles(config) });
        }
        const { node, peer } = resolved;
        const remoteRes = await fetch(`http://${node.lanIp}:${node.httpPort}/api/files/list`, {
          headers: peerAuthHeaders(peer)
        });
        const data = await remoteRes.json();
        return sendJson(res, remoteRes.status, data);
      }

      // Download local inbox file from browser
      if (req.method === 'GET' && pathname.startsWith('/api/files/download/')) {
        const name = decodeURIComponent(pathname.slice('/api/files/download/'.length));
        const file = resolveDownloadableFile(config, { fileName: name });
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': file.size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`
        });
        return fs.createReadStream(file.fullPath).pipe(res);
      }

      // Delete local inbox file
      if (req.method === 'DELETE' && pathname.startsWith('/api/files/')) {
        const name = decodeURIComponent(pathname.slice('/api/files/'.length));
        return sendJson(res, 200, deleteInboxFile(config, name));
      }
    }

    // =========================================================
    // 3. PEER-AUTHENTICATED API ENDPOINTS (Local OR Trusted Peer)
    // =========================================================
    if (pathname.startsWith('/api/')) {
      const auth = authenticatePeer(req);
      if (!auth.ok) {
        return sendJson(res, 401, { error: auth.error, code: auth.code });
      }

      // Authenticated Node Profile (with HMAC nonce proof against IP spoofing)
      if (req.method === 'GET' && pathname === '/api/node/profile') {
        const profile = await getLocalProfile();
        const extra = {};
        const nonce = url.searchParams.get('nonce');
        if (nonce && auth.peer?.sharedSecret) {
          extra['X-TunLink-Proof'] = computeNonceProof(auth.peer.sharedSecret, nonce);
        }
        return sendJson(res, 200, profile, extra);
      }

      // Remote Peer Unpair Notification
      if (req.method === 'POST' && pathname === '/api/pair/unpair') {
        const body = await readJsonBody(req);
        if (!auth.isLocal && auth.peerNodeId) {
          const peerName = auth.peer?.nodeName || auth.peerNodeId;
          delete config.trustedPeers[auth.peerNodeId];
          if (body.hideMutual) {
            addBlockedPeer(auth.peerNodeId, peerName);
          }
          pairing.clearNodeRequests(auth.peerNodeId);
          discovery.removeNode(auth.peerNodeId);
          saveConfig(config);
        }
        return sendJson(res, 200, { ok: true });
      }

      // Receive File from Trusted Peer
      if (req.method === 'POST' && pathname === '/api/files/receive') {
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        const projectId = decodeURIComponent(String(req.headers['x-project-id'] || '__inbox__'));
        const subDir = decodeURIComponent(String(req.headers['x-sub-dir'] || ''));

        const saved = await saveIncomingStream({ stream: req, config, fileName, projectId, subDir });
        const fromName = auth.isLocal ? config.nodeName : (auth.peer?.nodeName || auth.peerNodeId);
        const entry = {
          id: `file-${crypto.randomBytes(4).toString('hex')}`,
          direction: 'received',
          fromNodeName: fromName,
          toNodeName: config.nodeName,
          ...saved,
          createdAt: new Date().toISOString()
        };
        recordFileTransfer(entry);
        return sendJson(res, 200, { ok: true, transfer: entry });
      }

      // List Inbox Files for Trusted Peer
      if (req.method === 'GET' && pathname === '/api/files/list') {
        return sendJson(res, 200, {
          nodeId: config.nodeId,
          nodeName: config.nodeName,
          inboxDir: config.inboxDir,
          files: listInboxFiles(config)
        });
      }

      // Stream Raw File to Trusted Peer (for Pull)
      if (req.method === 'GET' && pathname === '/api/files/raw') {
        const fileName = url.searchParams.get('fileName') || '';
        const projectId = url.searchParams.get('projectId') || '__inbox__';
        const relPath = url.searchParams.get('relPath') || '';
        const file = resolveDownloadableFile(config, { fileName, projectId, relPath });
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': file.size,
          'X-File-Name': encodeURIComponent(sanitizeFileName(file.name))
        });
        return fs.createReadStream(file.fullPath).pipe(res);
      }

      // Execute Task on THIS Node (supports project OR __system__ shell!)
      if (req.method === 'POST' && pathname === '/api/task') {
        if (busyState.busy) {
          return sendJson(res, 409, {
            error: 'Máy này đang xử lý một tác vụ khác, vui lòng đợi xong.',
            currentTask: busyState.currentTask
          });
        }
        const body = await readJsonBody(req);
        const { projectId, engine = 'local-ai', instruction, continueLast = false } = body;
        if (!instruction || !instruction.trim()) {
          return sendJson(res, 400, { error: 'Thiếu nội dung yêu cầu (instruction).' });
        }

        let project = null;
        if (projectId === '__system__' || (engine === 'shell' && !projectId)) {
          project = { id: '__system__', name: 'Hệ thống (Home)', path: os.homedir() };
        } else {
          project =
            config.projects.find((p) => p.id === projectId || p.name === projectId) ||
            config.projects[0];
        }

        if (!project) {
          if (engine === 'shell') {
            project = { id: '__system__', name: 'Hệ thống (Home)', path: os.homedir() };
          } else {
            return sendJson(res, 400, { error: 'Máy này chưa khai báo thư mục dự án nào.' });
          }
        }

        const taskId = `task-${crypto.randomBytes(4).toString('hex')}`;
        busyState.busy = true;
        busyState.currentTask = { taskId, project: project.name, engine, instruction: instruction.slice(0, 120) };

        try {
          const aiHub = engine === 'local-ai' ? await findBestAiHub() : null;
          const execRes = await executeTaskLocally({
            project,
            engine,
            instruction: instruction.trim(),
            continueLast: Boolean(continueLast),
            aiHub,
            config
          });

          const entry = {
            taskId,
            nodeId: config.nodeId,
            nodeName: config.nodeName,
            projectId: project.id,
            projectName: project.name,
            engine,
            aiHubName: aiHub?.nodeName || null,
            aiModel: aiHub?.model || null,
            instruction: instruction.trim(),
            status: execRes.exitCode === 0 ? 'success' : 'error',
            output: execRes.output,
            logs: execRes.logs,
            modifiedFiles: execRes.modifiedFiles,
            git: execRes.git,
            durationMs: execRes.durationMs,
            createdAt: new Date().toISOString()
          };
          recordHistory(entry);
          return sendJson(res, 200, entry);
        } finally {
          busyState.busy = false;
          busyState.currentTask = null;
          updater.onTaskFinished();
        }
      }

      // Shared Local AI Proxy (exposes local Ollama ONLY to trusted linked peers)
      if (pathname.startsWith('/api/ai/')) {
        const subPath = pathname.slice('/api/ai'.length);
        const targetUrl = `${config.ollamaUrl}${subPath}`;
        const rawBody = req.method === 'POST' ? JSON.stringify(await readJsonBody(req)) : undefined;
        const upstream = await fetch(targetUrl, {
          method: req.method,
          headers: { 'Content-Type': 'application/json' },
          body: rawBody
        });
        const text = await upstream.text();
        res.writeHead(upstream.status, {
          'Content-Type': upstream.headers.get('content-type') || 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        return res.end(text);
      }

      return sendJson(res, 404, { error: 'API endpoint not found' });
    }

    // =========================================================
    // 4. STATIC WEB DASHBOARD (Local-only protection!)
    // =========================================================
    if (!isLocalRequest(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('TunLink Dashboard chi truy cap duoc tu localhost (127.0.0.1).');
    }

    const filePath = pathname === '/' ? path.join(PUBLIC_DIR, 'index.html') : path.join(PUBLIC_DIR, pathname);
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(resolved);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(resolved).pipe(res);
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
}

const server = http.createServer(handleRequest);

server.listen(config.httpPort, '0.0.0.0', async () => {
  discovery.start();
  if (process.env.TUNLINK_DISABLE_AUTOUPDATE !== '1') {
    updater.start();
  }
  const profile = await getLocalProfile();
  const linkedCount = Object.keys(config.trustedPeers || {}).length;
  console.log('======================================================');
  console.log(`  TunLink v${APP_VERSION} đang chạy!`);
  console.log(`  Tên máy    : ${profile.nodeName} (${profile.nodeId})`);
  console.log(`  Dashboard  : http://localhost:${config.httpPort}`);
  console.log(`  LAN URL    : http://${profile.lanIp}:${config.httpPort}`);
  console.log(`  Mật khẩu   : ${config.pairPassword}  (dùng để máy khác ghép đôi)`);
  console.log(`  Đã liên kết: ${linkedCount} máy`);
  console.log(`  Auto-Update: ${config.autoUpdate !== false ? `Bật (mỗi ${config.autoUpdateIntervalMin || 10} phút)` : 'Tắt'}`);
  console.log(`  Inbox File : ${config.inboxDir}`);
  console.log(`  GPU / RAM  : ${profile.gpu.name} (${profile.gpu.vramGb} GB VRAM) • ${profile.ram.totalGb} GB RAM`);
  console.log(`  Ollama     : ${profile.ollama.available ? profile.ollama.models.map((m) => m.name).join(', ') : 'Chưa chạy'}`);
  console.log('======================================================');
});
