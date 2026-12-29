/**
 * Modular routes & WS-to-TCP bridge for Native macOS Remote (Screen Sharing RFB :5900 + SSH :22).
 * Zero npm runtime dependencies; enforces TunLink peer/ACL control checks on all actions & upgrades.
 */
import {
  buildMacNativeRemoteCommands,
  detectMacNativeRemote,
  enableMacNativeRemote
} from '../macos-node.mjs';
import {
  findTailscalePeerIp,
  detectLocalTailscaleIfaceIp,
  selectMacRemoteHost,
  buildMacRemoteUris
} from '../macos-remote-endpoints.mjs';
import { probeTcpPort, handleTcpTunnelUpgrade } from '../tcp-tunnel.mjs';

function rejectUpgrade(socket, code, reason, body = reason) {
  if (!socket || socket.destroyed) return;
  try {
    const text = String(body || reason || 'Forbidden');
    socket.write(
      `HTTP/1.1 ${code} ${reason}\r\nContent-Type: text/plain; charset=utf-8\r\n` +
      `Content-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`
    );
  } catch {}
  try { socket.destroy(); } catch {}
}

function clampPort(raw, fallback) {
  return Math.max(1, Math.min(65535, Number(raw) || fallback));
}

function buildPayload({
  nodeId, nodeName, platform, host, tailscaleIp, lanIp,
  tailscaleOnline = false, preferredTransport = '',
  nativeRemote, sshUser, rustdeskAvailable, rustdeskId
}) {
  const vncPort = clampPort(nativeRemote?.vncPort, 5900);
  const sshPort = clampPort(nativeRemote?.sshPort, 22);
  const cleanTs = String(tailscaleIp || '').trim();
  const cleanLan = String(lanIp || '').trim();
  const selected = selectMacRemoteHost({
    tailscaleIp: cleanTs,
    lanIp: cleanLan,
    fallbackHost: String(host || '').trim(),
    prefer: 'tailscale'
  });
  const finalHost = selected.host;
  const transport = preferredTransport || selected.transport;
  const cleanUser = String(sshUser || '').trim().replace(/[^a-zA-Z0-9._-]/g, '');
  const uris = buildMacRemoteUris({
    nodeId,
    host: finalHost,
    vncPort,
    sshPort,
    sshUser: cleanUser,
    transport: transport === 'lan' ? 'tailscale' : transport
  });
  return {
    ok: true,
    nodeId,
    nodeName,
    platform,
    host: finalHost,
    tailscaleIp: cleanTs,
    lanIp: cleanLan,
    tailscaleOnline: Boolean(tailscaleOnline),
    preferredTransport: transport,
    nativeRemote: {
      supported: platform === 'darwin',
      vncAvailable: Boolean(nativeRemote?.vncAvailable),
      vncPort,
      sshAvailable: Boolean(nativeRemote?.sshAvailable),
      sshPort,
      ardRunning: Boolean(nativeRemote?.ardRunning)
    },
    vncUri: uris.vncUri,
    wsBridgePath: uris.wsBridgePath,
    sshUser: cleanUser,
    sshCommand: uris.sshCommand,
    moonlightUri: uris.moonlightUri,
    rustdeskAvailable: Boolean(rustdeskAvailable),
    rustdeskId: String(rustdeskId || '').trim(),
    commands: buildMacNativeRemoteCommands()
  };
}

async function resolvePeerTailscaleBestEffort(nodeName, rawTsIp, detectTailscaleFn) {
  let tailscaleIp = String(rawTsIp || '').trim();
  let tailscaleOnline = false;
  if (typeof detectTailscaleFn !== 'function') {
    return { tailscaleIp, tailscaleOnline };
  }
  try {
    const ts = await detectTailscaleFn();
    const peers = Array.isArray(ts?.peers) ? ts.peers : [];
    const match = findTailscalePeerIp(nodeName, peers);
    if (!tailscaleIp && match.ip) {
      tailscaleIp = match.ip;
      tailscaleOnline = match.online;
    } else if (tailscaleIp) {
      const direct = peers.find((p) => String(p?.ip || '').trim() === tailscaleIp);
      if (direct) tailscaleOnline = Boolean(direct.online ?? direct.Online);
      else if (match.ip === tailscaleIp) tailscaleOnline = match.online;
    }
  } catch {}
  return { tailscaleIp, tailscaleOnline };
}

const ROUTES = new Set([
  '/api/macos/native-remote',
  '/api/mesh/macos/native-remote',
  '/api/macos/native-remote/enable',
  '/api/mesh/macos/native-remote/enable'
]);

export async function handleMacosRemoteRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = ctx.pathname ?? '';
  if (!ROUTES.has(pathname)) return false;

  const {
    url, config = {}, sendJson, readJsonBody, findLinkedTarget, peerFetch,
    isLocalRequest, authenticatePeer, checkRequestControlPermission,
    getPrimaryLanIp, getLocalTailscaleIpBestEffort, detectTailscale, getOsUsername
  } = ctx;

  if (req.method === 'GET' && pathname.endsWith('/native-remote')) {
    const isMesh = pathname === '/api/mesh/macos/native-remote';
    const targetNodeId = isMesh ? String(url?.searchParams?.get('nodeId') || config.nodeId).trim() : config.nodeId;
    const resolved = findLinkedTarget(targetNodeId, null);
    if (!resolved) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy đích.' });
      return true;
    }

    if (resolved.isSelf) {
      const [det, tsIpRaw] = await Promise.all([
        detectMacNativeRemote({ platform: process.platform }),
        typeof getLocalTailscaleIpBestEffort === 'function' ? getLocalTailscaleIpBestEffort().catch(() => '') : Promise.resolve('')
      ]);
      const tsIp = String(tsIpRaw || '').trim() || detectLocalTailscaleIfaceIp();
      const lanIp = typeof getPrimaryLanIp === 'function' ? (getPrimaryLanIp() || '') : '';
      const selected = selectMacRemoteHost({ tailscaleIp: tsIp, lanIp, fallbackHost: '127.0.0.1', prefer: 'tailscale' });
      const rdId = String(config.rustdesk?.id || '').trim();
      sendJson(res, 200, buildPayload({
        nodeId: config.nodeId,
        nodeName: config.nodeName,
        platform: process.platform,
        host: selected.host,
        tailscaleIp: tsIp,
        lanIp,
        tailscaleOnline: Boolean(tsIp),
        preferredTransport: selected.transport,
        nativeRemote: det,
        sshUser: typeof getOsUsername === 'function' ? (getOsUsername() || '') : '',
        rustdeskAvailable: Boolean(rdId && config.rustdesk?.password),
        rustdeskId: rdId
      }));
      return true;
    }

    if (!resolved.node?.online) {
      sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
      return true;
    }

    const peerNode = resolved.node || {};
    const peerCfg = resolved.peer || {};
    const peerDisplayName = peerNode.nodeName || peerCfg.nodeName || targetNodeId;
    const rawTsIp = String(peerNode.tailscaleIp || peerNode.tailscale?.selfIp || peerCfg.tailscaleIp || '').trim();
    const tsResolved = await resolvePeerTailscaleBestEffort(peerDisplayName, rawTsIp, detectTailscale);
    const tsIp = tsResolved.tailscaleIp;
    const lanIp = String(peerNode.lanIp || peerCfg.lanIp || '').trim();
    const selected = selectMacRemoteHost({ tailscaleIp: tsIp, lanIp, prefer: 'tailscale' });
    const host = selected.host;
    const vncPort = clampPort(peerNode.nativeRemote?.vncPort || peerNode.rdp?.port, 5900);
    const sshPort = clampPort(peerNode.nativeRemote?.sshPort, 22);
    const sshUser = String(peerNode.osUser || peerNode.rdp?.username || peerCfg.sshUser || '').trim();
    const rdId = String(peerNode.rustdesk?.id || peerCfg.rustdeskId || '').trim();
    const rdOk = Boolean(rdId && (peerNode.rustdesk?.hasPassword || peerCfg.savedRustDeskPassword));

    try {
      const rr = await peerFetch(resolved, '/api/macos/native-remote', { timeoutMs: 8000 });
      if (rr.ok) {
        const live = await rr.json().catch(() => null);
        if (live?.ok && live.nativeRemote) {
          const liveTsRaw = tsIp || String(live.tailscaleIp || '').trim();
          const liveTs = liveTsRaw
            ? { tailscaleIp: liveTsRaw, tailscaleOnline: tsResolved.tailscaleOnline || Boolean(live.tailscaleOnline) }
            : await resolvePeerTailscaleBestEffort(peerNode.nodeName || live.nodeName || targetNodeId, '', detectTailscale);
          const mergedLan = lanIp || String(live.lanIp || '').trim();
          const liveSel = selectMacRemoteHost({
            tailscaleIp: liveTs.tailscaleIp,
            lanIp: mergedLan,
            fallbackHost: String(live.host || '').trim(),
            prefer: 'tailscale'
          });
          sendJson(res, 200, buildPayload({
            nodeId: peerNode.nodeId || targetNodeId,
            nodeName: peerNode.nodeName || live.nodeName || targetNodeId,
            platform: peerNode.platform || live.platform || 'darwin',
            host: liveSel.host,
            tailscaleIp: liveTs.tailscaleIp,
            lanIp: mergedLan,
            tailscaleOnline: liveTs.tailscaleOnline,
            preferredTransport: liveSel.transport,
            nativeRemote: live.nativeRemote,
            sshUser: sshUser || live.sshUser || '',
            rustdeskAvailable: rdOk || Boolean(live.rustdeskAvailable),
            rustdeskId: rdId || live.rustdeskId || ''
          }));
          return true;
        }
      }
    } catch {}

    const [vncProbe, sshProbe] = await Promise.all([
      peerNode.nativeRemote?.vncAvailable === true || peerNode.rdp?.vnc5900 === true
        ? Promise.resolve(true)
        : (host ? probeTcpPort(host, vncPort, 600).catch(() => false) : Promise.resolve(false)),
      peerNode.nativeRemote?.sshAvailable === true
        ? Promise.resolve(true)
        : (host ? probeTcpPort(host, sshPort, 500).catch(() => false) : Promise.resolve(false))
    ]);

    sendJson(res, 200, buildPayload({
      nodeId: peerNode.nodeId || targetNodeId,
      nodeName: peerDisplayName,
      platform: peerNode.platform || 'darwin',
      host,
      tailscaleIp: tsIp,
      lanIp,
      tailscaleOnline: tsResolved.tailscaleOnline,
      preferredTransport: selected.transport,
      nativeRemote: {
        vncAvailable: Boolean(vncProbe),
        vncPort,
        sshAvailable: Boolean(sshProbe),
        sshPort,
        ardRunning: Boolean(peerNode.nativeRemote?.ardRunning)
      },
      sshUser,
      rustdeskAvailable: rdOk,
      rustdeskId: rdId
    }));
    return true;
  }

  if (req.method === 'POST' && pathname.endsWith('/native-remote/enable')) {
    const auth = typeof isLocalRequest === 'function' && isLocalRequest(req)
      ? { isLocal: true, peerNodeId: '' }
      : (typeof authenticatePeer === 'function' ? authenticatePeer(req) : { isLocal: false, peerNodeId: '' });

    if (pathname === '/api/macos/native-remote/enable') {
      const perm = typeof checkRequestControlPermission === 'function'
        ? checkRequestControlPermission(config, req, auth)
        : { allowed: Boolean(auth?.isLocal) };
      if (!perm.allowed) {
        sendJson(res, 403, {
          ok: false,
          code: 'CONTROL_PERMISSION_REQUIRED',
          targetNodeId: config.nodeId,
          targetNodeName: config.nodeName,
          error: 'Chưa có quyền điều khiển để bật Screen Sharing / SSH trên máy macOS này.'
        });
        return true;
      }
    }

    const body = await readJsonBody(req).catch(() => ({}));
    const targetNodeId = pathname === '/api/mesh/macos/native-remote/enable'
      ? String(body.targetNodeId || config.nodeId).trim()
      : config.nodeId;
    const enableTarget = String(body.target || 'all').trim().toLowerCase();
    const resolved = findLinkedTarget(targetNodeId, null);
    if (!resolved) {
      sendJson(res, 404, { ok: false, error: 'Không tìm thấy máy đích.' });
      return true;
    }

    if (resolved.isSelf) {
      const out = await enableMacNativeRemote({ target: enableTarget, platform: process.platform });
      sendJson(res, out.ok ? 200 : (out.code === 'OS_PERMISSION_MISSING' ? 412 : 400), out);
      return true;
    }

    if (!resolved.node?.online) {
      sendJson(res, 503, { ok: false, error: 'Máy đích đang offline.' });
      return true;
    }

    const rr = await peerFetch(resolved, '/api/macos/native-remote/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: enableTarget }),
      timeoutMs: 20000
    });
    sendJson(res, rr.status, await rr.json().catch(() => ({ ok: false, error: 'Phản hồi không hợp lệ.' })));
    return true;
  }

  return false;
}

/**
 * Authenticated WebSocket <-> TCP bridge upgrade handler for `/ws/macos-vnc-bridge`.
 * Enforces session/peer auth, control ACL/PIN permission, and restricts target port to VNC port.
 */
export async function handleMacosVncBridgeUpgrade(req, socket, head, ctx = {}) {
  const {
    config = {}, authenticatePeer, getWebAuthContext,
    checkRequestControlPermission, isPeerScopeAllowed,
    findLinkedTarget, peerFetch, detectTailscale, parsedUrl,
    keepaliveIntervalMs = 25000, onBridgeClose = null
  } = ctx;

  const urlObj = parsedUrl || new URL(req.url || '/', 'http://localhost');
  const peerAuth = typeof authenticatePeer === 'function' ? authenticatePeer(req) : null;
  const peerOk = Boolean(peerAuth?.ok);
  const webOk = !peerOk && typeof getWebAuthContext === 'function'
    ? Boolean(getWebAuthContext(req, '/ws/macos-vnc-bridge')?.ok)
    : false;

  if (!peerOk && !webOk) {
    rejectUpgrade(socket, 403, 'Forbidden', 'Authentication required');
    return false;
  }
  if (peerOk && !peerAuth.isLocal && typeof checkRequestControlPermission === 'function') {
    if (!checkRequestControlPermission(config, req, peerAuth).allowed) {
      rejectUpgrade(socket, 403, 'Forbidden', 'CONTROL_PERMISSION_REQUIRED');
      return false;
    }
  }
  if (peerOk && !peerAuth.isLocal && typeof isPeerScopeAllowed === 'function') {
    if (!isPeerScopeAllowed(config, peerAuth.peerNodeId, 'remote_desktop_power')) {
      rejectUpgrade(socket, 403, 'Forbidden', 'CONTROL_PERMISSION_REQUIRED');
      return false;
    }
  }

  const targetNodeId = String(urlObj.searchParams.get('targetNodeId') || config.nodeId || '').trim();
  const resolved = typeof findLinkedTarget === 'function' ? findLinkedTarget(targetNodeId, null) : null;
  if (!resolved) {
    rejectUpgrade(socket, 404, 'Not Found', 'Target node not found');
    return false;
  }

  let controlGranted = Boolean(resolved.isSelf);
  if (!controlGranted && resolved.node?.online && typeof peerFetch === 'function') {
    let checkedLive = false;
    try {
      const aclRes = await peerFetch(resolved, '/api/control-acl/status', { timeoutMs: 4000 });
      if (aclRes.ok) {
        const aclData = await aclRes.json().catch(() => ({}));
        controlGranted = aclData.allowed === true
          && aclData.control_granted !== false
          && aclData.remote_desktop_power !== false;
        checkedLive = true;
      }
    } catch {}
    if (!checkedLive) {
      controlGranted = resolved.node?.callerControlAllowed === true && resolved.peer?.control_granted !== false;
    }
  } else if (!controlGranted) {
    controlGranted = resolved.node?.callerControlAllowed === true && resolved.peer?.control_granted !== false;
  }

  if (!controlGranted) {
    rejectUpgrade(socket, 403, 'Forbidden', 'CONTROL_PERMISSION_REQUIRED');
    return false;
  }

  const prefer = String(urlObj.searchParams.get('prefer') || 'tailscale').trim().toLowerCase() === 'lan'
    ? 'lan'
    : 'tailscale';
  let host = '';
  if (resolved.isSelf) {
    host = '127.0.0.1';
  } else {
    const peerNode = resolved.node || {};
    const peerCfg = resolved.peer || {};
    const rawTsIp = String(peerNode.tailscaleIp || peerNode.tailscale?.selfIp || peerCfg.tailscaleIp || '').trim();
    const peerName = peerNode.nodeName || peerCfg.nodeName || targetNodeId;
    const { tailscaleIp } = await resolvePeerTailscaleBestEffort(peerName, rawTsIp, detectTailscale);
    const lanIp = String(peerNode.lanIp || peerCfg.lanIp || '').trim();
    const selected = selectMacRemoteHost({ tailscaleIp, lanIp, prefer });
    host = selected.host;
  }
  const allowedPort = clampPort(
    resolved.isSelf ? config.rdpCredentials?.port : (resolved.node?.nativeRemote?.vncPort || resolved.node?.rdp?.port),
    5900
  );
  const reqPort = urlObj.searchParams.get('port') ? Number(urlObj.searchParams.get('port')) : allowedPort;

  if (!Number.isInteger(reqPort) || (reqPort !== allowedPort && reqPort !== 5900)) {
    rejectUpgrade(socket, 403, 'Forbidden', 'Port not allowed for VNC bridge');
    return false;
  }
  if (!host) {
    rejectUpgrade(socket, 502, 'Bad Gateway', 'Target host IP unavailable');
    return false;
  }

  handleTcpTunnelUpgrade(req, socket, head, {
    host,
    port: reqPort,
    connectTimeoutMs: 6000,
    keepaliveIntervalMs: Number(keepaliveIntervalMs),
    onClose: onBridgeClose
  });
  return true;
}
