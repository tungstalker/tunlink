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
  generatePairPassword,
  generateMobilePin,
  normalizeEndpointUrl,
  isPrivateLanUrl
} from './config.mjs';
import { getSystemProfile, getPrimaryLanIp } from './system.mjs';
import { MeshDiscovery } from './discovery.mjs';
import {
  PairingManager,
  verifyPassword,
  verifySecret,
  deriveSharedSecret,
  deriveSharedSecretLegacy,
  computeNonceProof,
  normalizeIp,
  getClientIp
} from './pairing.mjs';
import { executeTaskLocally } from './executor.mjs';
import {
  saveIncomingStream,
  listInboxFiles,
  resolveDownloadableFile,
  deleteInboxFile,
  sanitizeFileName
} from './files.mjs';
import {
  listDirectory,
  readExplorerTextFile,
  writeExplorerTextFile,
  createExplorerDir,
  renameExplorerEntry,
  deleteExplorerEntry,
  saveStreamToDirectory,
  resolveAbsoluteFile
} from './explorer.mjs';
import { runTerminalCommand } from './terminal.mjs';
import { BridgeManager } from './bridge.mjs';
import { AutoUpdater } from './updater.mjs';
import { TunnelManager } from './tunnel.mjs';
import { sendWakeOnLan, normalizeMac } from './wol.mjs';
import {
  getLiveTelemetry,
  getTopProcesses,
  killProcessById,
  executePowerAction,
  getClipboardText,
  setClipboardText,
  openUrlOnMachine,
  captureScreenJpeg,
  sendRemoteInput,
  stopRemoteWorkers
} from './control.mjs';
import {
  detectRustDesk,
  launchRustDeskConnect,
  installRustDeskOnThisMachine,
  detectTailscale,
  controlTailscale,
  applyLocalRdpCredentials,
  launchRdpWithCredentials
} from './integrations.mjs';
import {
  switchOllamaModel,
  unloadOllamaModel,
  startPullOllamaModel,
  startLocalOllama
} from './ai-models.mjs';
import {
  SwarmOrchestrator,
  buildAiRoster,
  getHostProjectTree,
  readHostProjectFiles,
  applyHostProjectPatches,
  verifyHostProject
} from './swarm.mjs';
import { runIsolatedWorkerSubtask } from './executor.mjs';

const APP_VERSION = '4.0.0';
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
const tunnel = new TunnelManager(() => config);

function getLocalBeacon() {
  return {
    nodeId: config.nodeId,
    nodeName: config.nodeName,
    platform: os.platform(),
    arch: os.arch(),
    lanIp: getPrimaryLanIp(),
    httpPort: config.httpPort,
    publicUrl: tunnel.getActivePublicUrl()
  };
}

async function getLocalProfile() {
  const base = await getSystemProfile(config, busyState);
  const publicUrl = tunnel.getActivePublicUrl();
  return {
    ...base,
    lanUrl: `http://${base.lanIp}:${base.httpPort}`,
    publicUrl,
    remoteUrl: publicUrl
  };
}

const discovery = new MeshDiscovery(
  () => config,
  getLocalBeacon,
  () => saveConfig(config)
);

const bridge = new BridgeManager({
  getConfig: () => config,
  getOnlinePeers: () =>
    discovery
      .getTrustedNodes()
      .filter((n) => n.online && config.trustedPeers?.[n.nodeId])
      .map((n) => {
        const peer = config.trustedPeers[n.nodeId];
        return { node: n, peer, baseUrl: getPeerBaseUrl(n, peer) };
      }),
  peerAuthHeaders
});

const swarm = new SwarmOrchestrator({
  getConfig: () => config,
  getLinkedNodes: () => getLinkedNodes(),
  resolveTarget: (nodeId, projectId) => findLinkedTarget(nodeId, projectId),
  peerAuthHeaders
});

function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function createMobileSessionToken() {
  const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const sig = computeNonceProof(config.mobileSecret, `mobile:${exp}`);
  return `${exp}.${sig}`;
}

function isMobileOrLocalAuthorized(req) {
  if (isLocalRequest(req)) return true;
  const pinHeader = String(req.headers['x-tunlink-pin'] || '').trim();
  if (pinHeader && verifyPassword(pinHeader, config.mobilePin)) return true;
  const cookies = parseCookies(req);
  const tok = cookies.tunlink_mobile_sess || '';
  const [expStr, sig] = tok.split('.');
  const exp = Number(expStr);
  if (!exp || !sig || Date.now() > exp) return false;
  const expected = computeNonceProof(config.mobileSecret, `mobile:${exp}`);
  return verifySecret(sig, expected);
}

const updater = new AutoUpdater({
  getConfig: () => config,
  isBusy: () => busyState.busy,
  onBeforeRestart: async () => {
    discovery.stop();
    updater.stop();
    bridge.stop();
    tunnel.stop();
    stopRemoteWorkers();
    clearInterval(claimPoller);
    await new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 1000);
    });
  }
});

// Poll outgoing NAT pairing requests so a machine behind NAT can complete pairing with a public-domain peer
async function pollOutgoingClaims() {
  const list = pairing.getAllOutgoing();
  for (const outReq of list) {
    if (!outReq.targetUrl) continue;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${outReq.targetUrl}/api/pair/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reqId: outReq.reqId,
          fromNodeId: config.nodeId,
          halfSecretA: outReq.halfSecretA
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = await res.json();
      if (data.status === 'rejected') {
        pairing.deleteOutgoing(outReq.reqId);
        continue;
      }
      if (data.status !== 'approved' || !data.requesterPassword || !data.halfSecretB) continue;

      if (!verifyPassword(data.requesterPassword, config.pairPassword)) {
        // Inform remote peer that password entered for THIS machine was wrong
        fetch(`${outReq.targetUrl}/api/pair/claim-error`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reqId: outReq.reqId,
            fromNodeId: config.nodeId,
            halfSecretA: outReq.halfSecretA,
            error: 'Mật khẩu của máy yêu cầu không đúng! Vui lòng nhập lại.'
          })
        }).catch(() => {});
        continue;
      }

      const sharedSecret = deriveSharedSecretLegacy(outReq.halfSecretA, data.halfSecretB, config.nodeId, outReq.targetNodeId);
      const proof = computeNonceProof(sharedSecret, outReq.reqId);

      const finRes = await fetch(`${outReq.targetUrl}/api/pair/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reqId: outReq.reqId,
          fromNodeId: config.nodeId,
          proof
        })
      });
      if (!finRes.ok) continue;

      const isTargetLan = isPrivateLanUrl(outReq.targetUrl);
      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== outReq.targetNodeId);
      config.trustedPeers[outReq.targetNodeId] = {
        nodeId: outReq.targetNodeId,
        nodeName: data.targetNodeName || outReq.targetNodeName,
        lanIp: isTargetLan ? new URL(outReq.targetUrl).hostname : '',
        httpPort: isTargetLan ? (Number(new URL(outReq.targetUrl).port) || 48788) : 443,
        lanUrl: outReq.targetLanUrl || (isTargetLan ? outReq.targetUrl : ''),
        remoteUrl: outReq.targetRemoteUrl || data.targetPublicUrl || (!isTargetLan ? outReq.targetUrl : ''),
        platform: data.targetPlatform || 'unknown',
        sharedSecret,
        pairedAt: new Date().toISOString()
      };
      saveConfig(config);
      pairing.deleteOutgoing(outReq.reqId);
      discovery.syncAll();
    } catch {
      // transient network error, retry next tick
    }
  }
}

const claimPoller = setInterval(() => {
  pollOutgoingClaims().catch(() => {});
}, 2500);

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TunLink-Node, X-TunLink-Pin, X-File-Name, X-Target-Node, X-Project-Id, X-Sub-Dir',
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

// STRICT reverse-proxy-proof localhost check!
// Requests arriving via Cloudflare Tunnel / Nginx / Caddy / Reverse Proxy have proxy headers or non-localhost Host
// and will NEVER be treated as local dashboard requests even though socket.remoteAddress is 127.0.0.1!
function isLocalRequest(req) {
  const remote = normalizeIp(req.socket?.remoteAddress || '');
  if (remote !== '127.0.0.1' && remote !== '::1') return false;

  const proxyHeaders = [
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
    'cf-connecting-ip',
    'cf-ray',
    'cf-visitor',
    'forwarded',
    'via'
  ];
  for (const h of proxyHeaders) {
    if (req.headers[h]) return false;
  }

  const hostHeader = String(req.headers.host || '').toLowerCase();
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0];

  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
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
  const senderId = String(req.headers['x-tunlink-node'] || '').trim();
  const auth = String(req.headers.authorization || '').trim();
  if (!senderId && !auth && isLocalRequest(req)) {
    return { ok: true, isLocal: true, peerNodeId: config.nodeId, peer: null };
  }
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

function getPeerBaseUrl(node, peer) {
  const url = node?.activeUrl || peer?.remoteUrl || peer?.lanUrl || (peer?.lanIp ? `http://${peer.lanIp}:${peer.httpPort || 48788}` : '');
  return String(url || '').replace(/\/+$/, '');
}

async function getLinkedNodes() {
  const local = await getLocalProfile();
  const trusted = discovery.getTrustedNodes().map((p) => ({ ...p, isSelf: false }));
  return [{ ...local, isSelf: true, online: true, paired: true, routeType: 'self', source: 'self' }, ...trusted];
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
  const baseUrl = getPeerBaseUrl(best, peer);
  if (!peer || !baseUrl) return null;
  return {
    nodeId: best.nodeId,
    nodeName: best.nodeName,
    isRemote: true,
    model: preferredModel,
    chatUrl: `${baseUrl}/api/ai/api/chat`,
    openaiUrl: `${baseUrl}/api/ai/v1/chat/completions`,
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

async function handleLocalControlAction(body) {
  const act = String(body.action || '').toLowerCase();
  if (['lock', 'sleep', 'restart', 'shutdown', 'cancel_shutdown'].includes(act)) {
    return executePowerAction(act);
  }
  if (act === 'clipboard_get') return getClipboardText();
  if (act === 'clipboard_set') return setClipboardText(body.value || '');
  if (act === 'open_url') return openUrlOnMachine(body.value || '');
  if (act === 'kill_process') return killProcessById(body.pid);
  if (['volume_up', 'volume_down', 'volume_mute'].includes(act)) {
    await sendRemoteInput({ cmd: 'key', key: act });
    return { ok: true, message: `Đã gửi lệnh ${act}` };
  }
  throw new Error(`Hành động điều khiển không hợp lệ: ${act}`);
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
      return { isSelf: false, node: found, peer, baseUrl: getPeerBaseUrl(found, peer) };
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
      const peer = config.trustedPeers[found.nodeId];
      return { isSelf: false, node: found, peer, baseUrl: getPeerBaseUrl(found, peer) };
    }
  }

  return { isSelf: true, nodeId: config.nodeId, nodeName: config.nodeName };
}

async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-TunLink-Node, X-TunLink-Pin, X-File-Name, X-Target-Node, X-Project-Id, X-Sub-Dir',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const clientIp = getClientIp(req);
  const directRemoteIp = normalizeIp(req.socket?.remoteAddress || '');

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
        platform: os.platform(),
        remoteReady: Boolean(tunnel.getActivePublicUrl())
      });
    }

    if (req.method === 'GET' && pathname === '/api/pair/info') {
      const b = getLocalBeacon();
      return sendJson(res, 200, {
        nodeId: b.nodeId,
        nodeName: b.nodeName,
        platform: b.platform,
        arch: b.arch,
        httpPort: b.httpPort,
        publicUrl: b.publicUrl
      });
    }

    // Step 1 (on Machine B): Receive pairing request from Machine A with B's password
    if (req.method === 'POST' && pathname === '/api/pair/request') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }

      const body = await readJsonBody(req);
      const { reqId, fromNodeId, fromNodeName, fromPlatform, fromPort, fromPublicUrl, fromLanUrl, targetPassword, halfSecretA } = body;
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
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mật khẩu của máy đích không đúng!' });
      }

      pairing.clearFailures(clientIp);
      const cameViaProxy = Boolean(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray']);
      const observedLanUrl = !cameViaProxy && directRemoteIp && directRemoteIp !== '::1'
        ? `http://${directRemoteIp}:${Number(fromPort) || 48788}`
        : (fromLanUrl || '');
      const cleanRemote = fromPublicUrl ? normalizeEndpointUrl(fromPublicUrl) : '';
      const bestCallbackUrl = cleanRemote || observedLanUrl;

      // CROSSING AUTO-PAIR: If THIS machine already initiated a pairing request to `fromNodeId`,
      // both machines have now verified each other's password — complete pairing immediately!
      const crossingOut = pairing.findOutgoingByTarget(fromNodeId);
      if (crossingOut) {
        const sharedSecret = deriveSharedSecret(crossingOut.halfSecretA, halfSecretA, config.nodeId, fromNodeId);
        let lanIp = '';
        let httpPort = Number(fromPort) || 48788;
        if (observedLanUrl) {
          try {
            const u = new URL(observedLanUrl);
            lanIp = u.hostname;
            httpPort = Number(u.port) || 48788;
          } catch {}
        }
        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== fromNodeId);
        config.trustedPeers[fromNodeId] = {
          nodeId: fromNodeId,
          nodeName: fromNodeName || crossingOut.targetNodeName || fromNodeId,
          lanIp,
          httpPort,
          lanUrl: observedLanUrl,
          remoteUrl: cleanRemote || crossingOut.targetRemoteUrl || '',
          platform: fromPlatform || 'unknown',
          sharedSecret,
          pairedAt: new Date().toISOString()
        };
        saveConfig(config);
        pairing.clearNodeRequests(fromNodeId);
        setTimeout(() => discovery.syncAll(), 1200);

        return sendJson(res, 200, {
          ok: true,
          paired: true,
          autoCompleted: true,
          halfSecretB: crossingOut.halfSecretA,
          targetNodeId: config.nodeId,
          targetNodeName: config.nodeName,
          targetPlatform: os.platform(),
          targetPublicUrl: tunnel.getActivePublicUrl(),
          message: `🎉 Hai máy đã xác nhận mật khẩu của nhau — Đã tự động liên kết với "${config.nodeName}"!`
        });
      }

      pairing.addIncoming({
        reqId,
        fromNodeId,
        fromNodeName: fromNodeName || fromNodeId,
        fromPlatform: fromPlatform || 'unknown',
        fromUrl: bestCallbackUrl,
        fromLanUrl: observedLanUrl,
        fromRemoteUrl: cleanRemote,
        halfSecretA
      });

      return sendJson(res, 200, {
        ok: true,
        status: 'pending_peer_approval',
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        targetPublicUrl: tunnel.getActivePublicUrl(),
        message: `Mật khẩu đúng! Hãy sang máy "${config.nodeName}" nhập mật khẩu của máy bạn để hoàn tất liên kết.`
      });
    }

    // Step 2 Direct (on Machine A): Machine B calls directly when A is reachable over LAN or A's Domain
    if (req.method === 'POST' && pathname === '/api/pair/complete') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, {
          error: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retrySec} giây.`
        });
      }

      const body = await readJsonBody(req);
      const { reqId, fromNodeId, fromNodeName, fromPlatform, fromPort, fromPublicUrl, requesterPassword, halfSecretB } = body;
      if (!reqId || !fromNodeId || !requesterPassword || !halfSecretB) {
        return sendJson(res, 400, { error: 'Thiếu dữ liệu xác nhận liên kết.' });
      }

      const pending = pairing.getOutgoing(reqId);
      if (!pending || pending.targetNodeId !== fromNodeId) {
        return sendJson(res, 404, { error: 'Yêu cầu liên kết không tồn tại hoặc đã hết hạn.' });
      }
      if (!verifyPassword(requesterPassword, config.pairPassword)) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mật khẩu của máy yêu cầu không đúng!' });
      }

      pairing.clearFailures(clientIp);
      const sharedSecret = deriveSharedSecretLegacy(pending.halfSecretA, halfSecretB, config.nodeId, fromNodeId);
      const targetIsLan = isPrivateLanUrl(pending.targetUrl);
      const cleanRemote = fromPublicUrl ? normalizeEndpointUrl(fromPublicUrl) : (pending.targetRemoteUrl || (!targetIsLan ? pending.targetUrl : ''));
      const cleanLan = pending.targetLanUrl || (targetIsLan ? pending.targetUrl : '');

      let lanIp = '';
      let httpPort = Number(fromPort) || 48788;
      if (cleanLan) {
        try {
          const u = new URL(cleanLan);
          lanIp = u.hostname;
          httpPort = Number(u.port) || 48788;
        } catch {}
      }

      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== fromNodeId);
      config.trustedPeers[fromNodeId] = {
        nodeId: fromNodeId,
        nodeName: fromNodeName || pending.targetNodeName || fromNodeId,
        lanIp,
        httpPort,
        lanUrl: cleanLan,
        remoteUrl: cleanRemote,
        platform: fromPlatform || 'unknown',
        sharedSecret,
        pairedAt: new Date().toISOString()
      };
      saveConfig(config);
      pairing.deleteOutgoing(reqId);
      setTimeout(() => discovery.syncAll(), 1200);

      return sendJson(res, 200, {
        ok: true,
        paired: true,
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        publicUrl: tunnel.getActivePublicUrl()
      });
    }

    // Step 2 NAT Fallback (on Machine B): Machine A (behind NAT) polls to claim approval
    if (req.method === 'POST' && pathname === '/api/pair/claim') {
      const body = await readJsonBody(req);
      const { reqId, fromNodeId, halfSecretA } = body;
      const inc = pairing.getIncoming(reqId);
      if (!inc || inc.fromNodeId !== fromNodeId || !verifySecret(halfSecretA, inc.halfSecretA)) {
        return sendJson(res, 200, { status: 'not_found' });
      }
      if (!inc.approval) {
        return sendJson(res, 200, { status: 'pending' });
      }
      return sendJson(res, 200, {
        status: 'approved',
        requesterPassword: inc.approval.requesterPassword,
        halfSecretB: inc.approval.halfSecretB,
        targetNodeId: config.nodeId,
        targetNodeName: config.nodeName,
        targetPlatform: os.platform(),
        targetPublicUrl: tunnel.getActivePublicUrl()
      });
    }

    // Step 2 NAT Fallback Error (on Machine B): Machine A reports wrong password entered on B
    if (req.method === 'POST' && pathname === '/api/pair/claim-error') {
      const body = await readJsonBody(req);
      const inc = pairing.getIncoming(body.reqId);
      if (inc && inc.fromNodeId === body.fromNodeId && verifySecret(body.halfSecretA, inc.halfSecretA)) {
        inc.approval = null;
        inc.lastError = body.error || 'Mật khẩu của máy yêu cầu không đúng!';
      }
      return sendJson(res, 200, { ok: true });
    }

    // Step 2 NAT Fallback Finalize (on Machine B): Machine A proves it derived sharedSecret
    if (req.method === 'POST' && pathname === '/api/pair/finalize') {
      const body = await readJsonBody(req);
      const { reqId, fromNodeId, proof } = body;
      const inc = pairing.getIncoming(reqId);
      if (!inc || !inc.approval || inc.fromNodeId !== fromNodeId) {
        return sendJson(res, 404, { error: 'Yêu cầu xác nhận không hợp lệ.' });
      }
      const sharedSecret = deriveSharedSecretLegacy(inc.halfSecretA, inc.approval.halfSecretB, inc.fromNodeId, config.nodeId);
      const expectedProof = computeNonceProof(sharedSecret, reqId);
      if (!verifySecret(proof, expectedProof)) {
        return sendJson(res, 401, { error: 'Xác thực khóa thất bại.' });
      }

      let lanIp = '';
      let httpPort = 48788;
      if (inc.fromLanUrl) {
        try {
          const u = new URL(inc.fromLanUrl);
          lanIp = u.hostname;
          httpPort = Number(u.port) || 48788;
        } catch {}
      }

      config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== inc.fromNodeId);
      config.trustedPeers[inc.fromNodeId] = {
        nodeId: inc.fromNodeId,
        nodeName: inc.fromNodeName,
        lanIp,
        httpPort,
        lanUrl: inc.fromLanUrl || '',
        remoteUrl: inc.fromRemoteUrl || '',
        platform: inc.fromPlatform,
        sharedSecret,
        pairedAt: new Date().toISOString()
      };
      saveConfig(config);
      pairing.deleteIncoming(reqId);
      setTimeout(() => discovery.syncAll(), 1200);
      return sendJson(res, 200, { ok: true, paired: true });
    }

    // Remote rejection notification
    if (req.method === 'POST' && pathname === '/api/pair/reject-notify') {
      const body = await readJsonBody(req);
      const pending = pairing.getOutgoing(body.reqId);
      if (pending && pending.targetNodeId === body.fromNodeId) {
        pairing.deleteOutgoing(body.reqId);
      }
      return sendJson(res, 200, { ok: true });
    }

    // =========================================================
    // 1B. MOBILE CHAT PWA AUTH & CHAT/SWARM ENDPOINTS (Phone + Desktop!)
    // =========================================================
    if (req.method === 'GET' && pathname === '/api/chat/session') {
      return sendJson(res, 200, {
        authenticated: isMobileOrLocalAuthorized(req),
        isLocal: isLocalRequest(req),
        nodeName: config.nodeName,
        version: APP_VERSION
      });
    }

    if (req.method === 'POST' && pathname === '/api/chat/login') {
      const rate = pairing.checkRateLimit(clientIp);
      if (!rate.allowed) {
        return sendJson(res, 429, { error: `Nhập sai PIN quá nhiều lần. Thử lại sau ${rate.retrySec}s.` });
      }
      const body = await readJsonBody(req);
      if (!verifyPassword(body.pin, config.mobilePin)) {
        pairing.recordFailure(clientIp);
        return sendJson(res, 401, { error: 'Mã PIN điện thoại không đúng!' });
      }
      pairing.clearFailures(clientIp);
      const token = createMobileSessionToken();
      return sendJson(
        res,
        200,
        { ok: true, authenticated: true, nodeName: config.nodeName },
        { 'Set-Cookie': `tunlink_mobile_sess=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000` }
      );
    }

    if (req.method === 'POST' && pathname === '/api/chat/logout') {
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': 'tunlink_mobile_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
      );
    }

    if (pathname.startsWith('/api/chat/') && pathname !== '/api/chat/pin') {
      if (!isMobileOrLocalAuthorized(req)) {
        return sendJson(res, 401, { error: 'Vui lòng nhập mã PIN điện thoại để sử dụng Mobile Chat.' });
      }

      if (req.method === 'GET' && pathname === '/api/chat/state') {
        const nodes = await getLinkedNodes();
        return sendJson(res, 200, {
          version: APP_VERSION,
          selfNodeId: config.nodeId,
          nodeName: config.nodeName,
          leadAi: config.leadAi,
          roster: buildAiRoster(nodes),
          messages: swarm.getChatHistory(80),
          jobs: swarm.getJobs(25),
          busMessages: swarm.getBusMessages(30)
        });
      }

      if (req.method === 'POST' && pathname === '/api/chat/send') {
        const body = await readJsonBody(req);
        const result = await swarm.submitChatRequest({
          text: body.text,
          mode: body.mode || 'swarm',
          leadAi: body.leadAi || config.leadAi,
          hostNodeId: body.hostNodeId || '',
          projectId: body.projectId || '',
          sender: body.sender || (isLocalRequest(req) ? 'Bạn (PC)' : 'Bạn (Điện thoại)')
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/chat/clear') {
        swarm.clearChatHistory();
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/chat/lead') {
        const body = await readJsonBody(req);
        config.leadAi = {
          nodeId: body.nodeId || config.nodeId,
          engine: body.engine || 'local-ai',
          model: body.model || ''
        };
        saveConfig(config);
        return sendJson(res, 200, { ok: true, leadAi: config.leadAi });
      }

      if (req.method === 'POST' && pathname === '/api/chat/switch-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const out = await switchOllamaModel(config.ollamaUrl, {
            model: body.model,
            preload: body.preload !== false,
            unloadOthers: body.unloadOthers !== false
          });
          config.activeModel = body.model;
          config.defaultModel = body.model;
          saveConfig(config);
          return sendJson(res, 200, out);
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/switch-model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify(body)
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/chat/start-ollama') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, await startLocalOllama(config.ollamaUrl));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/start-ollama`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: '{}'
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }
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
      '/api/peers/update-remote',
      '/api/peers/update-mac',
      '/api/update/check',
      '/api/remote/config',
      '/api/remote/quick-tunnel',
      '/api/remote/test',
      '/api/mesh/wol',
      '/api/mesh/telemetry',
      '/api/mesh/processes',
      '/api/mesh/control',
      '/api/mesh/remote/screen',
      '/api/mesh/remote/input',
      '/api/mesh/remote/rdp',
      '/api/mesh/remote/rustdesk',
      '/api/integrations/rdp-creds',
      '/api/integrations/rustdesk',
      '/api/integrations/tailscale',
      '/api/mesh/sync',
      '/api/mesh/fs/list',
      '/api/mesh/fs/read',
      '/api/mesh/fs/write',
      '/api/mesh/fs/mkdir',
      '/api/mesh/fs/rename',
      '/api/mesh/fs/delete',
      '/api/mesh/fs/download',
      '/api/mesh/fs/upload',
      '/api/mesh/terminal/exec',
      '/api/mesh/bridge/note',
      '/api/mesh/bridge/clipboard-sync',
      '/api/chat/pin',
      '/api/ai-control/switch-model',
      '/api/ai-control/unload-model',
      '/api/ai-control/pull-model',
      '/api/ai-control/start-ollama',
      '/api/ai-control/set-role',
      '/api/ai-bus/roster',
      '/api/ai-bus/ask',
      '/api/ai-bus/swarm',
      '/api/ai-bus/jobs',
      '/api/ai-bus/messages'
    ]);

    if (
      localOnlyRoutes.has(pathname) ||
      pathname.startsWith('/api/projects/') ||
      pathname.startsWith('/api/files/download/') ||
      pathname.startsWith('/api/mesh/bridge/note/') ||
      (req.method === 'DELETE' && pathname.startsWith('/api/files/'))
    ) {
      if (!isLocalRequest(req)) {
        return sendJson(res, 403, { error: 'Endpoint chỉ dành cho bảng điều khiển cục bộ (localhost).' });
      }

      // Full cluster overview for local dashboard & NOD
      if (req.method === 'GET' && pathname === '/api/mesh/nodes') {
        const [nodes, aiHub, localRustDesk, localTailscale] = await Promise.all([
          getLinkedNodes(),
          findBestAiHub(),
          detectRustDesk(config),
          detectTailscale()
        ]);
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
          updater: updater.getState(),
          remote: tunnel.getState(),
          bridge: bridge.getState(),
          mobileChat: {
            pin: config.mobilePin,
            lanUrl: `http://${getPrimaryLanIp()}:${config.httpPort}/chat`,
            remoteUrl: tunnel.getActivePublicUrl() ? `${tunnel.getActivePublicUrl()}/chat` : '',
            tailscaleUrl: localTailscale?.selfIp ? `http://${localTailscale.selfIp}:${config.httpPort}/chat` : ''
          },
          swarm: {
            leadAi: config.leadAi,
            roster: buildAiRoster(nodes),
            jobs: swarm.getJobs(20),
            busMessages: swarm.getBusMessages(30)
          },
          integrations: {
            rdpCredentials: {
              username: config.rdpCredentials?.username || os.userInfo().username || '',
              hasPassword: Boolean(config.rdpCredentials?.password),
              port: config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389)
            },
            rustdesk: localRustDesk,
            tailscale: localTailscale
          }
        });
      }

      // Force immediate LAN discovery + trusted peer sync
      if (req.method === 'POST' && pathname === '/api/mesh/sync') {
        discovery.broadcastOnce();
        await discovery.syncAll();
        return sendJson(res, 200, { ok: true, nodes: await getLinkedNodes(), discovered: discovery.getDiscoveredUnpaired() });
      }

      // Configure Custom Domain / Cloudflare Tunnel Token
      if (req.method === 'POST' && pathname === '/api/remote/config') {
        const body = await readJsonBody(req);
        if (typeof body.publicUrl === 'string') {
          config.publicUrl = body.publicUrl.trim() ? normalizeEndpointUrl(body.publicUrl.trim()) : '';
        }
        if (typeof body.tunnelMode === 'string' && ['manual', 'named', 'quick'].includes(body.tunnelMode)) {
          config.tunnelMode = body.tunnelMode;
        }
        if (typeof body.cfTunnelToken === 'string') {
          if (body.cfTunnelToken.trim() === '__CLEAR__') config.cfTunnelToken = '';
          else if (body.cfTunnelToken.trim()) config.cfTunnelToken = body.cfTunnelToken.trim();
        }
        saveConfig(config);

        if (config.tunnelMode === 'named' && config.cfTunnelToken) {
          await tunnel.startNamedTunnel(config.cfTunnelToken);
        } else if (config.tunnelMode === 'quick') {
          await tunnel.startQuickTunnel();
        } else {
          tunnel.stop();
        }
        discovery.broadcastOnce();
        return sendJson(res, 200, { ok: true, remote: tunnel.getState() });
      }

      // 1-Click Quick Tunnel start/stop
      if (req.method === 'POST' && pathname === '/api/remote/quick-tunnel') {
        const body = await readJsonBody(req);
        if (body.action === 'stop') {
          config.tunnelMode = 'manual';
          saveConfig(config);
          tunnel.stop();
          return sendJson(res, 200, { ok: true, remote: tunnel.getState() });
        }
        const state = await tunnel.startQuickTunnel();
        if (state.status === 'running') {
          config.tunnelMode = 'quick';
          saveConfig(config);
          discovery.broadcastOnce();
        }
        return sendJson(res, 200, { ok: state.status === 'running', remote: state });
      }

      // Test public custom domain / tunnel reachability + verify Dashboard is protected (403)
      if (req.method === 'POST' && pathname === '/api/remote/test') {
        const body = await readJsonBody(req);
        const targetRaw = body.url || tunnel.getActivePublicUrl();
        if (!targetRaw) return sendJson(res, 400, { error: 'Chưa cấu hình Domain hoặc Tunnel.' });
        const testUrl = normalizeEndpointUrl(targetRaw);

        let health = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 6000);
          try {
            const healthRes = await fetch(`${testUrl}/api/health`, { signal: controller.signal });
            clearTimeout(timer);
            if (!healthRes.ok) {
              lastErr = `Domain phản hồi mã HTTP ${healthRes.status}.`;
            } else {
              health = await healthRes.json();
              break;
            }
          } catch (err) {
            clearTimeout(timer);
            lastErr = err.message;
          }
          if (attempt < 3) await new Promise((r) => setTimeout(r, 2000));
        }

        if (!health) {
          return sendJson(res, 502, { error: `Không truy cập được ${testUrl} (${lastErr || 'DNS chưa kịp cập nhật, hãy thử lại sau vài giây'}).` });
        }
        if (health.nodeId !== config.nodeId) {
          return sendJson(res, 400, { error: `Domain này đang trỏ tới máy khác (${health.nodeName || health.nodeId}), không phải máy này.` });
        }

        let dashboardProtected = false;
        try {
          const rootRes = await fetch(`${testUrl}/`, { redirect: 'manual' });
          dashboardProtected = rootRes.status === 403;
        } catch {}

        return sendJson(res, 200, {
          ok: true,
          url: testUrl,
          nodeName: health.nodeName,
          version: health.version,
          dashboardProtected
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

      // Local UI initiates Step 1 pairing to another machine (LAN IP OR Internet Custom Domain!)
      if (req.method === 'POST' && pathname === '/api/pair/initiate') {
        const body = await readJsonBody(req);
        const { targetNodeId, targetNodeName, targetUrl: rawTargetUrl, targetIp, targetPort = 48788, targetPassword } = body;
        const targetUrl = rawTargetUrl
          ? normalizeEndpointUrl(rawTargetUrl)
          : (targetIp ? normalizeEndpointUrl(`${targetIp}:${targetPort}`) : '');

        if (!targetUrl || !targetPassword) {
          return sendJson(res, 400, { error: 'Vui lòng nhập địa chỉ máy đích và mật khẩu.' });
        }

        let resolvedNodeId = targetNodeId;
        let resolvedNodeName = targetNodeName;
        let discoveredPublicUrl = '';
        if (!resolvedNodeId) {
          const probed = await discovery.probeManualUrl(targetUrl);
          if (!probed) return sendJson(res, 502, { error: `Không kết nối được tới ${targetUrl}` });
          resolvedNodeId = probed.nodeId;
          resolvedNodeName = probed.nodeName;
          discoveredPublicUrl = probed.publicUrl || '';
        }

        if (config.trustedPeers[resolvedNodeId]) {
          return sendJson(res, 409, { error: 'Hai máy này đã liên kết với nhau rồi.' });
        }

        // If the target machine ALREADY sent us an incoming pairing request, entering its password here
        // automatically completes the approval instead of creating a duplicate crossing request!
        const existingInc = pairing.findIncomingBySender(resolvedNodeId);
        if (existingInc) {
          const approveRes = await fetch(`http://127.0.0.1:${config.httpPort}/api/pair/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reqId: existingInc.reqId, requesterPassword: targetPassword })
          });
          const approveData = await approveRes.json();
          return sendJson(res, approveRes.status, approveData);
        }

        config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== resolvedNodeId);
        saveConfig(config);

        const targetIsLan = isPrivateLanUrl(targetUrl);
        const outReq = pairing.createOutgoing({
          targetNodeId: resolvedNodeId,
          targetNodeName: resolvedNodeName || resolvedNodeId,
          targetUrl,
          targetLanUrl: targetIsLan ? targetUrl : '',
          targetRemoteUrl: !targetIsLan ? targetUrl : discoveredPublicUrl
        });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        try {
          const localLanUrl = `http://${getPrimaryLanIp()}:${config.httpPort}`;
          const remoteRes = await fetch(`${targetUrl}/api/pair/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              reqId: outReq.reqId,
              fromNodeId: config.nodeId,
              fromNodeName: config.nodeName,
              fromPlatform: os.platform(),
              fromPort: config.httpPort,
              fromLanUrl: localLanUrl,
              fromPublicUrl: tunnel.getActivePublicUrl(),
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
          if (data.paired && data.autoCompleted && data.halfSecretB) {
            // Crossing auto-pair succeeded immediately on BOTH sides!
            const sharedSecret = deriveSharedSecret(outReq.halfSecretA, data.halfSecretB, config.nodeId, resolvedNodeId);
            const cleanLan = targetIsLan ? targetUrl : '';
            const cleanRemote = data.targetPublicUrl
              ? normalizeEndpointUrl(data.targetPublicUrl)
              : (!targetIsLan ? targetUrl : discoveredPublicUrl);
            let lanIp = '';
            let httpPort = 48788;
            if (cleanLan) {
              try {
                const u = new URL(cleanLan);
                lanIp = u.hostname;
                httpPort = Number(u.port) || 48788;
              } catch {}
            }
            config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== resolvedNodeId);
            config.trustedPeers[resolvedNodeId] = {
              nodeId: resolvedNodeId,
              nodeName: data.targetNodeName || resolvedNodeName || resolvedNodeId,
              lanIp,
              httpPort,
              lanUrl: cleanLan,
              remoteUrl: cleanRemote,
              platform: data.targetPlatform || 'unknown',
              sharedSecret,
              pairedAt: new Date().toISOString()
            };
            saveConfig(config);
            pairing.clearNodeRequests(resolvedNodeId);
            await discovery.syncAll();
            return sendJson(res, 200, {
              ok: true,
              paired: true,
              message: data.message || `🎉 Đã tự động liên kết thành công với ${data.targetNodeName || resolvedNodeName}!`
            });
          }
          if (data.targetPublicUrl) outReq.targetRemoteUrl = normalizeEndpointUrl(data.targetPublicUrl);
          return sendJson(res, 200, {
            ok: true,
            reqId: outReq.reqId,
            message: data.message
          });
        } catch (err) {
          clearTimeout(timer);
          pairing.deleteOutgoing(outReq.reqId);
          return sendJson(res, 502, { error: `Không gọi được tới máy đích (${targetUrl}): ${err.message}` });
        }
      }

      // Local UI approves Step 2 incoming request (tries direct callback first, falls back to NAT Claim!)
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
        const tryUrls = [inc.fromRemoteUrl, inc.fromLanUrl, inc.fromUrl].filter(Boolean);
        const uniqueUrls = Array.from(new Set(tryUrls));

        let directError = null;
        for (const cbUrl of uniqueUrls) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4500);
          try {
            const remoteRes = await fetch(`${cbUrl}/api/pair/complete`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                reqId: inc.reqId,
                fromNodeId: config.nodeId,
                fromNodeName: config.nodeName,
                fromPlatform: os.platform(),
                fromPort: config.httpPort,
                fromPublicUrl: tunnel.getActivePublicUrl(),
                requesterPassword,
                halfSecretB
              }),
              signal: controller.signal
            });
            clearTimeout(timer);
            const data = await remoteRes.json();
            if (remoteRes.status === 401 || remoteRes.status === 429) {
              return sendJson(res, remoteRes.status, { error: data.error || 'Mật khẩu của máy yêu cầu không đúng!' });
            }
            if (remoteRes.ok && data.paired) {
              const sharedSecret = deriveSharedSecretLegacy(inc.halfSecretA, halfSecretB, inc.fromNodeId, config.nodeId);
              const peerLanUrl = inc.fromLanUrl || (isPrivateLanUrl(cbUrl) ? cbUrl : '');
              const peerRemoteUrl = data.publicUrl
                ? normalizeEndpointUrl(data.publicUrl)
                : (inc.fromRemoteUrl || (!isPrivateLanUrl(cbUrl) ? cbUrl : ''));

              let lanIp = '';
              let httpPort = 48788;
              if (peerLanUrl) {
                try {
                  const u = new URL(peerLanUrl);
                  lanIp = u.hostname;
                  httpPort = Number(u.port) || 48788;
                } catch {}
              }

              config.blockedPeers = (config.blockedPeers || []).filter((b) => b.nodeId !== inc.fromNodeId);
              config.trustedPeers[inc.fromNodeId] = {
                nodeId: inc.fromNodeId,
                nodeName: inc.fromNodeName,
                lanIp,
                httpPort,
                lanUrl: peerLanUrl,
                remoteUrl: peerRemoteUrl,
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
            }
          } catch (err) {
            clearTimeout(timer);
            directError = err.message;
          }
        }

        // Direct callback unreachable (requester is behind NAT without its own domain) -> Queue for NAT Claim!
        inc.approval = { requesterPassword, halfSecretB, createdAt: Date.now() };
        inc.lastError = null;
        return sendJson(res, 200, {
          ok: true,
          paired: false,
          waitingClaim: true,
          message: `Đã lưu xác nhận! Đang đợi máy "${inc.fromNodeName}" (sau NAT) tự nhận khóa trong vài giây...${directError ? '' : ''}`
        });
      }

      // Reject incoming pairing request
      if (req.method === 'POST' && pathname === '/api/pair/reject') {
        const body = await readJsonBody(req);
        const inc = pairing.getIncoming(body.reqId);
        if (inc) {
          pairing.deleteIncoming(body.reqId);
          const cbUrl = inc.fromRemoteUrl || inc.fromLanUrl || inc.fromUrl;
          if (cbUrl) {
            fetch(`${cbUrl}/api/pair/reject-notify`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ reqId: inc.reqId, fromNodeId: config.nodeId })
            }).catch(() => {});
          }
        }
        return sendJson(res, 200, { ok: true });
      }

      // Cancel outgoing pairing request
      if (req.method === 'POST' && pathname === '/api/pair/cancel') {
        const body = await readJsonBody(req);
        pairing.deleteOutgoing(body.reqId);
        return sendJson(res, 200, { ok: true });
      }

      // Remove/Unlink a trusted peer
      if (req.method === 'POST' && pathname === '/api/pair/remove') {
        const body = await readJsonBody(req);
        const { nodeId, hide = false, hideMutual = false } = body;
        if (!nodeId) return sendJson(res, 400, { error: 'Thiếu nodeId.' });

        const peer = config.trustedPeers?.[nodeId];
        if (peer) {
          const cached = discovery.getTrustedNodes().find((n) => n.nodeId === nodeId);
          const targetUrl = getPeerBaseUrl(cached, peer);
          if (targetUrl) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 3500);
            try {
              await fetch(`${targetUrl}/api/pair/unpair`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
                body: JSON.stringify({ hideMutual: Boolean(hideMutual) }),
                signal: controller.signal
              });
            } catch {
              // Peer may be offline
            } finally {
              clearTimeout(timer);
            }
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

      // Update custom remote domain for an already-linked peer
      if (req.method === 'POST' && pathname === '/api/peers/update-remote') {
        const body = await readJsonBody(req);
        const peer = config.trustedPeers?.[body.nodeId];
        if (!peer) return sendJson(res, 404, { error: 'Không tìm thấy máy đã liên kết.' });
        peer.remoteUrl = body.remoteUrl && body.remoteUrl.trim() ? normalizeEndpointUrl(body.remoteUrl.trim()) : '';
        saveConfig(config);
        await discovery.pollTrustedPeers();
        return sendJson(res, 200, { ok: true, remoteUrl: peer.remoteUrl });
      }

      // Update MAC address for Wake-on-LAN
      if (req.method === 'POST' && pathname === '/api/peers/update-mac') {
        const body = await readJsonBody(req);
        const peer = config.trustedPeers?.[body.nodeId];
        if (!peer) return sendJson(res, 404, { error: 'Không tìm thấy máy đã liên kết.' });
        const norm = body.macAddress && body.macAddress.trim() ? normalizeMac(body.macAddress) : '';
        if (body.macAddress && body.macAddress.trim() && !norm) {
          return sendJson(res, 400, { error: 'Địa chỉ MAC không hợp lệ (vd: AA:BB:CC:DD:EE:FF).' });
        }
        peer.macAddress = norm;
        saveConfig(config);
        return sendJson(res, 200, { ok: true, macAddress: peer.macAddress });
      }

      // Wake-on-LAN (direct from this machine OR relayed via another online peer on target LAN!)
      if (req.method === 'POST' && pathname === '/api/mesh/wol') {
        const body = await readJsonBody(req);
        let mac = body.macAddress || '';
        let broadcastIp = body.broadcastIp || '';
        let targetName = mac;

        if (body.targetNodeId) {
          const peer = config.trustedPeers?.[body.targetNodeId];
          if (peer) {
            mac = mac || peer.macAddress || '';
            broadcastIp = broadcastIp || peer.broadcastIp || '';
            targetName = peer.nodeName || body.targetNodeId;
          }
        }
        if (!mac) {
          return sendJson(res, 400, { error: `Máy "${targetName}" chưa có địa chỉ MAC để đánh thức. Hãy bấm gán MAC hoặc đợi máy online 1 lần để tự nhận.` });
        }

        if (body.relayNodeId && body.relayNodeId !== config.nodeId) {
          const relay = findLinkedTarget(body.relayNodeId, null);
          if (!relay || relay.isSelf || !relay.node?.online || !relay.baseUrl) {
            return sendJson(res, 503, { error: 'Máy trung gian (Relay) đang offline.' });
          }
          const remoteRes = await fetch(`${relay.baseUrl}/api/wol/relay`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(relay.peer) },
            body: JSON.stringify({ macAddress: mac, broadcastIp })
          });
          const data = await remoteRes.json();
          return sendJson(res, remoteRes.status, { ...data, relayedBy: relay.node.nodeName, targetName });
        }

        const wolRes = await sendWakeOnLan(mac, broadcastIp);
        return sendJson(res, 200, { ...wolRes, targetName });
      }

      // Live Telemetry (CPU/RAM/GPU/Battery)
      if (req.method === 'GET' && pathname === '/api/mesh/telemetry') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await getLiveTelemetry());
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/control/telemetry`, {
          headers: peerAuthHeaders(resolved.peer)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // Top Processes list
      if (req.method === 'GET' && pathname === '/api/mesh/processes') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, { processes: await getTopProcesses(15) });
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/control/processes`, {
          headers: peerAuthHeaders(resolved.peer)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // Execute System Control Action (Power / Clipboard / Volume / Open URL / Kill Process)
      if (req.method === 'POST' && pathname === '/api/mesh/control') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          const result = await handleLocalControlAction(body);
          return sendJson(res, 200, result);
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/control/exec`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify(body)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // Live Remote Desktop Screen Frame (JPEG)
      if (req.method === 'GET' && pathname === '/api/mesh/remote/screen') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const quality = url.searchParams.get('quality') || '60';
        const maxWidth = url.searchParams.get('maxWidth') || '1280';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });

        if (resolved.isSelf) {
          const frame = await captureScreenJpeg({ quality, maxWidth });
          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': frame.buffer.length,
            'Cache-Control': 'no-store',
            'X-Screen-Width': String(frame.width),
            'X-Screen-Height': String(frame.height)
          });
          return res.end(frame.buffer);
        }

        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(
          `${resolved.baseUrl}/api/remote/screen?quality=${encodeURIComponent(quality)}&maxWidth=${encodeURIComponent(maxWidth)}`,
          { headers: peerAuthHeaders(resolved.peer) }
        );
        if (!remoteRes.ok) {
          let err = {};
          try { err = await remoteRes.json(); } catch {}
          return sendJson(res, remoteRes.status, { error: err.error || 'Không chụp được màn hình máy đích.' });
        }
        const buf = Buffer.from(await remoteRes.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
          'X-Screen-Width': remoteRes.headers.get('x-screen-width') || '1920',
          'X-Screen-Height': remoteRes.headers.get('x-screen-height') || '1080'
        });
        return res.end(buf);
      }

      // Live Remote Desktop Input (Mouse / Keyboard)
      if (req.method === 'POST' && pathname === '/api/mesh/remote/input') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await sendRemoteInput(body));
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/remote/input`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify(body)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // Launch native 60 FPS RDP / Screen Sharing with auto-login credentials (Windows / Ubuntu / macOS!)
      if (req.method === 'POST' && pathname === '/api/mesh/remote/rdp') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 400, { error: 'Hãy chọn một máy đã liên kết khác để mở RDP.' });
        }
        const { node, peer, baseUrl } = resolved;
        const targetPlatform = node?.platform || peer?.platform || '';

        // Prefer LAN IP when on LAN, otherwise Tailscale VPN IP!
        const defaultHost =
          node?.routeType === 'tailscale' && (node.tailscaleIp || peer?.tailscaleIp)
            ? (node.tailscaleIp || peer.tailscaleIp)
            : (node?.lanIp || peer?.lanIp || node?.tailscaleIp || peer?.tailscaleIp || '');
        const host = (body.host && String(body.host).trim()) || defaultHost;
        let port = Number(body.port) || node?.rdp?.port || (targetPlatform === 'darwin' ? 5900 : 3389);
        let username = typeof body.username === 'string' ? body.username.trim() : '';
        let password = typeof body.password === 'string' ? body.password : '';

        // Option A: Provision/apply new RDP username & password directly on the remote target machine (e.g. Ubuntu grdctl!)
        let provisionedMsg = '';
        if (body.applyOnTarget && username && password && baseUrl) {
          try {
            const provRes = await fetch(`${baseUrl}/api/integrations/peer-rdp-creds`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
              body: JSON.stringify({ username, password, port })
            });
            const provData = await provRes.json();
            if (provRes.ok && provData.message) provisionedMsg = provData.message;
          } catch {}
        }

        // Option B: If user didn't type credentials, fetch saved credentials from peer (or local saved override)
        if (!username || !password) {
          if (peer?.savedRdp?.username) username = username || peer.savedRdp.username;
          if (peer?.savedRdp?.password) password = password || peer.savedRdp.password;
          if ((!username || !password) && baseUrl && node?.online) {
            try {
              const credRes = await fetch(`${baseUrl}/api/integrations/peer-creds`, {
                headers: peerAuthHeaders(peer)
              });
              if (credRes.ok) {
                const creds = await credRes.json();
                if (!username && creds.rdp?.username) username = creds.rdp.username;
                if (!password && creds.rdp?.password) password = creds.rdp.password;
                if (!body.port && creds.rdp?.port) port = creds.rdp.port;
              }
            } catch {}
          }
        }

        if (body.saveForPeer && peer && (username || password)) {
          peer.savedRdp = { username, password, port };
          saveConfig(config);
        }

        const result = await launchRdpWithCredentials({ host, port, username, password, targetPlatform });
        return sendJson(res, 200, {
          ...result,
          nodeName: node?.nodeName || peer?.nodeName,
          username,
          provisionedMsg
        });
      }

      // Configure RDP credentials on THIS machine (or on a linked peer!)
      if (req.method === 'POST' && pathname === '/api/integrations/rdp-creds') {
        const body = await readJsonBody(req);
        const targetNodeId = body.targetNodeId || config.nodeId;
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });

        if (resolved.isSelf) {
          const username = String(body.username || config.rdpCredentials?.username || os.userInfo().username || '').trim();
          const password = typeof body.password === 'string' && body.password !== '' ? body.password : (config.rdpCredentials?.password || '');
          const port = Number(body.port) || config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389);
          config.rdpCredentials = { username, password, port };
          saveConfig(config);
          const applied = await applyLocalRdpCredentials({ username, password, port });
          return sendJson(res, 200, applied);
        }

        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/integrations/peer-rdp-creds`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ username: body.username, password: body.password, port: body.port })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok && body.username && body.password) {
          resolved.peer.savedRdp = { username: body.username, password: body.password, port: Number(body.port) || 3389 };
          saveConfig(config);
        }
        return sendJson(res, remoteRes.status, data);
      }

      // RustDesk: save ID/password OR install
      if (req.method === 'POST' && pathname === '/api/integrations/rustdesk') {
        const body = await readJsonBody(req);
        if (body.action === 'install') {
          return sendJson(res, 200, await installRustDeskOnThisMachine());
        }
        if (typeof body.id === 'string') config.rustdesk.id = body.id.trim();
        if (typeof body.password === 'string') {
          if (body.password === '__CLEAR__') config.rustdesk.password = '';
          else if (body.password) config.rustdesk.password = body.password;
        }
        saveConfig(config);
        return sendJson(res, 200, { ok: true, rustdesk: await detectRustDesk(config, true) });
      }

      // Launch RustDesk connecting to a linked peer
      if (req.method === 'POST' && pathname === '/api/mesh/remote/rustdesk') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId, null);
        if (!resolved || resolved.isSelf) {
          return sendJson(res, 400, { error: 'Hãy chọn một máy đã liên kết khác để kết nối RustDesk.' });
        }
        const { node, peer, baseUrl } = resolved;
        let targetId = (body.targetId && String(body.targetId).trim()) || node?.rustdesk?.id || peer?.rustdeskId || '';
        let password = typeof body.password === 'string' ? body.password : (peer?.savedRustDeskPassword || '');
        const directHost = node?.lanIp || peer?.lanIp || node?.tailscaleIp || peer?.tailscaleIp || '';

        if ((!targetId || !password) && baseUrl && node?.online) {
          try {
            const credRes = await fetch(`${baseUrl}/api/integrations/peer-creds`, { headers: peerAuthHeaders(peer) });
            if (credRes.ok) {
              const creds = await credRes.json();
              if (!targetId && creds.rustdesk?.id) targetId = creds.rustdesk.id;
              if (!password && creds.rustdesk?.password) password = creds.rustdesk.password;
            }
          } catch {}
        }

        if (body.saveForPeer && peer) {
          if (targetId) peer.rustdeskId = targetId;
          if (password) peer.savedRustDeskPassword = password;
          saveConfig(config);
        }

        const result = await launchRustDeskConnect({ targetId, directHost, password });
        return sendJson(res, 200, { ...result, nodeName: node?.nodeName || peer?.nodeName });
      }

      // Tailscale control (up / down / install / scan tailnet for TunLink peers!)
      if (req.method === 'POST' && pathname === '/api/integrations/tailscale') {
        const body = await readJsonBody(req);
        if (body.action === 'scan') {
          const ts = await detectTailscale(true);
          if (!ts.running) {
            return sendJson(res, 400, { error: 'Tailscale chưa bật trên máy này.' });
          }
          const onlineTsPeers = (ts.peers || []).filter((p) => p.online && p.ip);
          const found = [];
          await Promise.all(
            onlineTsPeers.map(async (p) => {
              const probed = await discovery.probeManualUrl(`http://${p.ip}:48788`);
              if (probed) found.push(probed);
            })
          );
          return sendJson(res, 200, { ok: true, scanned: onlineTsPeers.length, found, tailscale: ts });
        }
        const resTs = await controlTailscale(body.action);
        discovery.broadcastOnce();
        return sendJson(res, 200, resTs);
      }

      // === FULL REMOTE FILE EXPLORER (Local or Any Linked Peer) ===
      if (req.method === 'GET' && pathname === '/api/mesh/fs/list') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const dirPath = url.searchParams.get('path') || '';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, listDirectory(dirPath));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/list?path=${encodeURIComponent(dirPath)}`, {
          headers: peerAuthHeaders(resolved.peer)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'GET' && pathname === '/api/mesh/fs/read') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const filePath = url.searchParams.get('path') || '';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, readExplorerTextFile(filePath));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/read?path=${encodeURIComponent(filePath)}`, {
          headers: peerAuthHeaders(resolved.peer)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/write') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, writeExplorerTextFile(body.path, body.content));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/write`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ path: body.path, content: body.content })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/mkdir') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, createExplorerDir(body.parentPath, body.name));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/mkdir`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ parentPath: body.parentPath, name: body.name })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/rename') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, renameExplorerEntry(body.oldPath, body.newName));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/rename`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ oldPath: body.oldPath, newName: body.newName })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/delete') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, deleteExplorerEntry(body.path));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ path: body.path })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'GET' && pathname === '/api/mesh/fs/download') {
        const nodeId = url.searchParams.get('nodeId') || config.nodeId;
        const filePath = url.searchParams.get('path') || '';
        const resolved = findLinkedTarget(nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const f = resolveAbsoluteFile(filePath);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': f.size,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`
          });
          return fs.createReadStream(f.fullPath).pipe(res);
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/download?path=${encodeURIComponent(filePath)}`, {
          headers: peerAuthHeaders(resolved.peer)
        });
        if (!remoteRes.ok) return sendJson(res, remoteRes.status, await remoteRes.json().catch(() => ({ error: 'Không tải được file' })));
        const fName = decodeURIComponent(remoteRes.headers.get('x-file-name') || path.basename(filePath));
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fName)}`
        });
        return Readable.fromWeb(remoteRes.body).pipe(res);
      }

      if (req.method === 'POST' && pathname === '/api/mesh/fs/upload') {
        const targetNodeId = decodeURIComponent(String(req.headers['x-target-node'] || config.nodeId));
        const targetDir = decodeURIComponent(String(req.headers['x-target-dir'] || ''));
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        const resolved = findLinkedTarget(targetNodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy đích.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await saveStreamToDirectory(req, targetDir, fileName));
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/fs/upload`, {
          method: 'POST',
          headers: {
            ...peerAuthHeaders(resolved.peer),
            'X-Target-Dir': encodeURIComponent(targetDir),
            'X-File-Name': encodeURIComponent(fileName)
          },
          body: Readable.toWeb(req),
          duplex: 'half'
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // === INTERACTIVE STATEFUL TERMINAL ===
      if (req.method === 'POST' && pathname === '/api/mesh/terminal/exec') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          return sendJson(res, 200, await runTerminalCommand(body));
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/terminal/exec`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ sessionId: body.sessionId, command: body.command, cwd: body.cwd })
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      // === SHARED NOTES & AUTO CLIPBOARD SYNC ===
      if (req.method === 'POST' && pathname === '/api/mesh/bridge/note') {
        const body = await readJsonBody(req);
        const entry = bridge.addLocalNote(body.text, config.nodeId, config.nodeName);
        bridge.broadcastNote(entry).catch(() => {});
        return sendJson(res, 200, { ok: true, note: entry });
      }

      if (req.method === 'DELETE' && pathname.startsWith('/api/mesh/bridge/note/')) {
        const id = decodeURIComponent(pathname.slice('/api/mesh/bridge/note/'.length));
        bridge.deleteNote(id);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/mesh/bridge/clipboard-sync') {
        const body = await readJsonBody(req);
        config.clipboardSync = Boolean(body.enabled);
        saveConfig(config);
        return sendJson(res, 200, { ok: true, clipboardSync: config.clipboardSync });
      }

      // === MOBILE CHAT PIN MANAGEMENT ===
      if (req.method === 'POST' && pathname === '/api/chat/pin') {
        const body = await readJsonBody(req);
        if (body.customPin && String(body.customPin).trim()) {
          const clean = String(body.customPin).trim();
          if (clean.length < 4) return sendJson(res, 400, { error: 'Mã PIN điện thoại tối thiểu 4 ký tự.' });
          config.mobilePin = clean;
        } else {
          config.mobilePin = generateMobilePin();
        }
        if (body.revokeSessions) {
          config.mobileSecret = crypto.randomBytes(32).toString('hex');
        }
        saveConfig(config);
        return sendJson(res, 200, { ok: true, mobilePin: config.mobilePin });
      }

      // === PER-MACHINE AI MODEL SWITCHER & ROLE CONTROL ===
      if (req.method === 'POST' && pathname === '/api/ai-control/switch-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          const out = await switchOllamaModel(config.ollamaUrl, {
            model: body.model,
            preload: body.preload !== false,
            unloadOthers: body.unloadOthers !== false
          });
          config.activeModel = body.model;
          config.defaultModel = body.model;
          saveConfig(config);
          return sendJson(res, 200, out);
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/switch-model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify(body)
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/unload-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, await unloadOllamaModel(config.ollamaUrl, body.model));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/unload-model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify(body)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/pull-model') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, startPullOllamaModel(config.ollamaUrl, body.model));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/pull-model`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify(body)
        });
        return sendJson(res, remoteRes.status, await remoteRes.json());
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/start-ollama') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) return sendJson(res, 200, await startLocalOllama(config.ollamaUrl));
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/start-ollama`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: '{}'
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }

      if (req.method === 'POST' && pathname === '/api/ai-control/set-role') {
        const body = await readJsonBody(req);
        const resolved = findLinkedTarget(body.targetNodeId || config.nodeId, null);
        if (!resolved) return sendJson(res, 404, { error: 'Không tìm thấy máy.' });
        if (resolved.isSelf) {
          config.aiRole = String(body.aiRole || 'auto').trim();
          saveConfig(config);
          return sendJson(res, 200, { ok: true, aiRole: config.aiRole });
        }
        if (!resolved.node.online || !resolved.baseUrl) return sendJson(res, 503, { error: 'Máy đích đang offline.' });
        const remoteRes = await fetch(`${resolved.baseUrl}/api/peer-ai/set-role`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(resolved.peer) },
          body: JSON.stringify({ aiRole: body.aiRole })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) await discovery.pollTrustedPeers().catch(() => {});
        return sendJson(res, remoteRes.status, data);
      }

      // === UNRESTRICTED INTER-AI COLLABORATION BUS (For Antigravity, Claude, OpenCode, NOD, Codex, Gemini!) ===
      if (req.method === 'GET' && pathname === '/api/ai-bus/roster') {
        const nodes = await getLinkedNodes();
        return sendJson(res, 200, {
          leadAi: config.leadAi,
          roster: buildAiRoster(nodes)
        });
      }

      if (req.method === 'POST' && pathname === '/api/ai-bus/ask') {
        const body = await readJsonBody(req);
        const result = await swarm.callNodeAi({
          targetNodeId: body.targetNodeId || config.nodeId,
          engine: body.engine || 'local-ai',
          model: body.model || '',
          messages: Array.isArray(body.messages) ? body.messages : [],
          prompt: body.prompt || body.instruction || ''
        });
        swarm.postBusMessage({
          from: body.from || 'external-ai',
          to: `${result.nodeName} (${result.model})`,
          channel: 'direct',
          content: String(body.prompt || body.instruction || '').slice(0, 300)
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/ai-bus/swarm') {
        const body = await readJsonBody(req);
        const result = await swarm.submitChatRequest({
          text: body.instruction || body.text || body.prompt,
          mode: 'swarm',
          leadAi: body.leadAi || config.leadAi,
          hostNodeId: body.hostNodeId || '',
          projectId: body.projectId || '',
          sender: body.from || 'AI Agent'
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/ai-bus/jobs') {
        const jobId = url.searchParams.get('jobId');
        if (jobId) {
          const job = swarm.getJob(jobId);
          return job ? sendJson(res, 200, job) : sendJson(res, 404, { error: 'Không tìm thấy swarm job.' });
        }
        return sendJson(res, 200, { jobs: swarm.getJobs(30) });
      }

      if (req.method === 'GET' && pathname === '/api/ai-bus/messages') {
        return sendJson(res, 200, { messages: swarm.getBusMessages(60) });
      }

      if (req.method === 'POST' && pathname === '/api/ai-bus/messages') {
        const body = await readJsonBody(req);
        const msg = swarm.postBusMessage(body);
        return sendJson(res, 200, { ok: true, message: msg });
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

      // Probe a remote Domain or Manual IP (e.g., https://nitro5.ksna.site or 192.168.1.50)
      if (req.method === 'POST' && pathname === '/api/peers/probe') {
        const body = await readJsonBody(req);
        if (!body.url) return sendJson(res, 400, { error: 'Thiếu Domain hoặc IP máy đích (vd: pc.ksna.site hoặc 192.168.1.50)' });
        let cleanUrl;
        try {
          cleanUrl = normalizeEndpointUrl(body.url);
        } catch {
          return sendJson(res, 400, { error: 'Địa chỉ Domain/IP không hợp lệ.' });
        }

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

      // Smart Mesh Dispatch (Local or Linked Peer over LAN / Internet Domain!)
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

        const { node, peer, baseUrl } = resolved;
        if (!node.online || !baseUrl) {
          return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });
        }
        const remoteRes = await fetch(`${baseUrl}/api/task`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...peerAuthHeaders(peer) },
          body: JSON.stringify({ projectId, engine, instruction, continueLast })
        });
        const data = await remoteRes.json();
        if (remoteRes.ok) recordHistory(data);
        return sendJson(res, remoteRes.status, data);
      }

      // File Bridge: Browser streams upload to a linked peer (LAN or Remote Domain)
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

        const { node, peer, baseUrl } = resolved;
        if (!node.online || !baseUrl) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const remoteRes = await fetch(`${baseUrl}/api/files/receive`, {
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
        const { node, peer, baseUrl } = resolved;
        if (!node.online || !baseUrl) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const fileName = path.basename(localPath);
        const fileStream = fs.createReadStream(localPath);
        const remoteRes = await fetch(`${baseUrl}/api/files/receive`, {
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

      // File Bridge: Pull a file from a linked peer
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
        const { node, peer, baseUrl } = resolved;
        if (!node.online || !baseUrl) return sendJson(res, 503, { error: `Máy "${node.nodeName}" hiện đang offline.` });

        const qs = new URLSearchParams({
          fileName: fileName || '',
          projectId: sourceProjectId,
          relPath
        });
        const remoteRes = await fetch(`${baseUrl}/api/files/raw?${qs.toString()}`, {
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
        const { peer, baseUrl } = resolved;
        const remoteRes = await fetch(`${baseUrl}/api/files/list`, {
          headers: peerAuthHeaders(peer)
        });
        const data = await remoteRes.json();
        return sendJson(res, remoteRes.status, data);
      }

      // Download local inbox file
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

      // Authenticated Node Profile (with HMAC nonce proof against spoofing)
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

      // Stream Raw File to Trusted Peer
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

      // Execute Task on THIS Node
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

      // Wake-on-LAN Relay (allows waking a sleeping LAN machine via an online peer)
      if (req.method === 'POST' && pathname === '/api/wol/relay') {
        const body = await readJsonBody(req);
        const wolRes = await sendWakeOnLan(body.macAddress, body.broadcastIp);
        return sendJson(res, 200, wolRes);
      }

      // System Telemetry, Processes & Control on THIS machine
      if (req.method === 'GET' && pathname === '/api/control/telemetry') {
        return sendJson(res, 200, await getLiveTelemetry());
      }

      if (req.method === 'GET' && pathname === '/api/control/processes') {
        return sendJson(res, 200, { processes: await getTopProcesses(15) });
      }

      if (req.method === 'POST' && pathname === '/api/control/exec') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await handleLocalControlAction(body));
      }

      // Remote Desktop Screen Capture & Input on THIS machine
      if (req.method === 'GET' && pathname === '/api/remote/screen') {
        const quality = url.searchParams.get('quality') || '60';
        const maxWidth = url.searchParams.get('maxWidth') || '1280';
        const frame = await captureScreenJpeg({ quality, maxWidth });
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': frame.buffer.length,
          'Cache-Control': 'no-store',
          'X-Screen-Width': String(frame.width),
          'X-Screen-Height': String(frame.height)
        });
        return res.end(frame.buffer);
      }

      if (req.method === 'POST' && pathname === '/api/remote/input') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await sendRemoteInput(body));
      }

      // Remote File Explorer on THIS machine (authenticated peers only)
      if (req.method === 'GET' && pathname === '/api/fs/list') {
        return sendJson(res, 200, listDirectory(url.searchParams.get('path') || ''));
      }
      if (req.method === 'GET' && pathname === '/api/fs/read') {
        return sendJson(res, 200, readExplorerTextFile(url.searchParams.get('path') || ''));
      }
      if (req.method === 'POST' && pathname === '/api/fs/write') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, writeExplorerTextFile(body.path, body.content));
      }
      if (req.method === 'POST' && pathname === '/api/fs/mkdir') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, createExplorerDir(body.parentPath, body.name));
      }
      if (req.method === 'POST' && pathname === '/api/fs/rename') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, renameExplorerEntry(body.oldPath, body.newName));
      }
      if (req.method === 'POST' && pathname === '/api/fs/delete') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, deleteExplorerEntry(body.path));
      }
      if (req.method === 'GET' && pathname === '/api/fs/download') {
        const f = resolveAbsoluteFile(url.searchParams.get('path') || '');
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': f.size,
          'X-File-Name': encodeURIComponent(sanitizeFileName(f.name))
        });
        return fs.createReadStream(f.fullPath).pipe(res);
      }
      if (req.method === 'POST' && pathname === '/api/fs/upload') {
        const targetDir = decodeURIComponent(String(req.headers['x-target-dir'] || ''));
        const fileName = decodeURIComponent(String(req.headers['x-file-name'] || 'file.bin'));
        return sendJson(res, 200, await saveStreamToDirectory(req, targetDir, fileName));
      }

      // Interactive Stateful Terminal on THIS machine
      if (req.method === 'POST' && pathname === '/api/terminal/exec') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await runTerminalCommand(body));
      }

      // Shared Notes & Auto Clipboard Sync receiver
      if (req.method === 'POST' && pathname === '/api/bridge/note') {
        const body = await readJsonBody(req);
        bridge.receiveNote(body);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && pathname === '/api/bridge/clipboard') {
        const body = await readJsonBody(req);
        const fromName = auth.peer?.nodeName || auth.peerNodeId || 'Peer';
        return sendJson(res, 200, await bridge.receiveClipboard(body.text, fromName));
      }

      // Trusted Peer Credentials Exchange (for 1-click Auto-Login RDP & RustDesk!)
      if (req.method === 'GET' && pathname === '/api/integrations/peer-creds') {
        const rd = await detectRustDesk(config);
        return sendJson(res, 200, {
          rdp: config.rdpCredentials || { username: os.userInfo().username || '', password: '', port: os.platform() === 'darwin' ? 5900 : 3389 },
          rustdesk: { id: config.rustdesk?.id || rd.id || '', password: config.rustdesk?.password || '' }
        });
      }

      if (req.method === 'POST' && pathname === '/api/integrations/peer-rdp-creds') {
        const body = await readJsonBody(req);
        const username = String(body.username || config.rdpCredentials?.username || os.userInfo().username || '').trim();
        const password = typeof body.password === 'string' && body.password !== '' ? body.password : (config.rdpCredentials?.password || '');
        const port = Number(body.port) || config.rdpCredentials?.port || (os.platform() === 'darwin' ? 5900 : 3389);
        config.rdpCredentials = { username, password, port };
        saveConfig(config);
        return sendJson(res, 200, await applyLocalRdpCredentials({ username, password, port }));
      }

      // === PEER-AUTHENTICATED AI MODEL CONTROL & SWARM WORKER/HOST ENDPOINTS ===
      if (req.method === 'POST' && pathname === '/api/peer-ai/switch-model') {
        const body = await readJsonBody(req);
        const out = await switchOllamaModel(config.ollamaUrl, {
          model: body.model,
          preload: body.preload !== false,
          unloadOthers: body.unloadOthers !== false
        });
        config.activeModel = body.model;
        config.defaultModel = body.model;
        saveConfig(config);
        return sendJson(res, 200, out);
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/unload-model') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await unloadOllamaModel(config.ollamaUrl, body.model));
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/pull-model') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, startPullOllamaModel(config.ollamaUrl, body.model));
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/start-ollama') {
        return sendJson(res, 200, await startLocalOllama(config.ollamaUrl));
      }

      if (req.method === 'POST' && pathname === '/api/peer-ai/set-role') {
        const body = await readJsonBody(req);
        config.aiRole = String(body.aiRole || 'auto').trim();
        saveConfig(config);
        return sendJson(res, 200, { ok: true, aiRole: config.aiRole });
      }

      if (req.method === 'GET' && pathname === '/api/swarm/project-tree') {
        const projectId = url.searchParams.get('projectId') || '';
        return sendJson(res, 200, getHostProjectTree(config, projectId));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/read-files') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, readHostProjectFiles(config, body.projectId, body.paths));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/apply-patches') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await applyHostProjectPatches(config, body.projectId, body.patches));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/verify') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await verifyHostProject(config, body.projectId, body.verifyCommand));
      }

      if (req.method === 'POST' && pathname === '/api/swarm/worker-run') {
        const body = await readJsonBody(req);
        const result = await runIsolatedWorkerSubtask({
          instruction: body.instruction,
          projectTree: body.projectTree || [],
          filesContext: body.filesContext || [],
          targetFiles: body.targetFiles || [],
          engine: body.engine || 'local-ai',
          model: body.model || '',
          config
        });
        return sendJson(res, 200, result);
      }

      // Shared Local AI Proxy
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
    // 4. MOBILE CHAT PWA STATIC ASSETS (/chat — PIN-Protected over LAN/Tailscale/Domain!)
    // =========================================================
    const mobilePublicAssets = new Map([
      ['/chat', 'chat.html'],
      ['/chat/', 'chat.html'],
      ['/chat.html', 'chat.html'],
      ['/chat.js', 'chat.js'],
      ['/chat.css', 'chat.css'],
      ['/manifest.json', 'manifest.json']
    ]);
    if (req.method === 'GET' && mobilePublicAssets.has(pathname)) {
      const targetFile = path.join(PUBLIC_DIR, mobilePublicAssets.get(pathname));
      if (fs.existsSync(targetFile)) {
        const ext = path.extname(targetFile);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        return fs.createReadStream(targetFile).pipe(res);
      }
    }

    // =========================================================
    // 5. MAIN PC WEB DASHBOARD (Strictly localhost-only, proxy-proof!)
    // =========================================================
    if (!isLocalRequest(req)) {
      const wantsHtml = String(req.headers.accept || '').includes('text/html');
      if (wantsHtml) {
        const safeName = String(config.nodeName || 'TunLink Node').replace(/[<>&"]/g, '');
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>TunLink Remote Endpoint</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f19;color:#e6edf7;font-family:system-ui,sans-serif;padding:20px}.box{max-width:520px;background:#121826;border:1px solid rgba(16,185,129,.35);border-radius:16px;padding:26px 28px;box-shadow:0 20px 50px rgba(0,0,0,.45)}h1{margin:0 0 10px;font-size:1.25rem;color:#6ee7b7}p{color:#94a3b8;line-height:1.6;font-size:.92rem;margin:8px 0}code{background:#182134;color:#93c5fd;padding:2px 7px;border-radius:6px}.btn{display:inline-block;margin-top:12px;background:#3b82f6;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600}</style></head><body><div class="box"><h1>✅ TunLink Remote Endpoint đang hoạt động!</h1><p>Máy chủ: <strong>${safeName}</strong> • Phiên bản <code>v${APP_VERSION}</code></p><p>🔒 Dashboard quản trị PC được khóa cục bộ tại <code>localhost:48788</code>. Để giao việc cho cụm AI từ điện thoại (có bảo vệ mã PIN):</p><a class="btn" href="/chat">📱 Mở Mobile AI Chat (/chat)</a></div></body></html>`);
      }
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('TunLink Remote Mesh Endpoint — Protected. Dashboard is only accessible via localhost (127.0.0.1). Open /chat for PIN-protected Mobile AI Chat.');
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
  bridge.start();
  tunnel.init().catch(() => {});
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
  if (profile.publicUrl) {
    console.log(`  Remote URL : ${profile.publicUrl}`);
  }
  console.log(`  Mật khẩu   : ${config.pairPassword}  (dùng để máy khác ghép đôi)`);
  console.log(`  Mobile Chat: http://${profile.lanIp}:${config.httpPort}/chat  (PIN: ${config.mobilePin})`);
  console.log(`  Đã liên kết: ${linkedCount} máy`);
  console.log(`  Auto-Update: ${config.autoUpdate !== false ? `Bật (mỗi ${config.autoUpdateIntervalMin || 10} phút)` : 'Tắt'}`);
  console.log(`  Inbox File : ${config.inboxDir}`);
  console.log(`  GPU / RAM  : ${profile.gpu.name} (${profile.gpu.vramGb} GB VRAM) • ${profile.ram.totalGb} GB RAM`);
  console.log(`  Ollama     : ${profile.ollama.available ? profile.ollama.models.map((m) => m.name).join(', ') : 'Chưa chạy'}`);
  console.log('======================================================');
});
