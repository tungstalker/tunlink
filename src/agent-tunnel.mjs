import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { verifySecret } from './pairing.mjs';

export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MB max (screenshots / files)

export function buildWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

export function buildMaskedWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
  const len = payload.length;
  const maskKey = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2 + 4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
    maskKey.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4 + 4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    maskKey.copy(header, 4);
  } else {
    header = Buffer.allocUnsafe(10 + 4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    maskKey.copy(header, 10);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, masked]);
}

function sendWsText(socket, obj) {
  if (!socket || socket.destroyed || !socket.writable) return false;
  try {
    const json = typeof obj === 'string' ? obj : JSON.stringify(obj);
    socket.write(buildWsFrame(0x1, Buffer.from(json, 'utf8')));
    return true;
  } catch {
    return false;
  }
}

export function sendWsPong(socket, payload) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    socket.write(buildWsFrame(0xA, payload || Buffer.alloc(0)));
  } catch {}
}

function sendWsPing(socket) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    socket.write(buildWsFrame(0x9, Buffer.from('ping')));
  } catch {}
}

export function sendWsClose(socket, code = 1000) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    const buf = Buffer.alloc(2);
    buf.writeUInt16BE(code, 0);
    socket.write(buildWsFrame(0x8, buf));
  } catch {}
}

export class WsFrameParser {
  constructor(onMessage, onPing, onPong, onClose, onError) {
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.fragOpcode = null;
    this.onMessage = onMessage;
    this.onPing = onPing;
    this.onPong = onPong;
    this.onClose = onClose;
    this.onError = onError;
  }

  push(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = Boolean(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = Boolean(b1 & 0x80);
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_BYTES)) {
          this.onError(new Error('WebSocket frame exceeds max size'));
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        this.onError(new Error('WebSocket frame exceeds max size'));
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalFrameLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const payload = Buffer.allocUnsafe(payloadLen);
      this.buffer.copy(payload, 0, offset, offset + payloadLen);
      this.buffer = this.buffer.subarray(totalFrameLen);

      if (masked && maskKey) {
        for (let i = 0; i < payloadLen; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      // Control frames (cannot be fragmented)
      if (opcode === 0x8) {
        this.onClose();
        return;
      }
      if (opcode === 0x9) {
        this.onPing(payload);
        continue;
      }
      if (opcode === 0xA) {
        this.onPong(payload);
        continue;
      }

      // Data frames (text=1, binary=2, continuation=0)
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          this.onMessage(opcode, payload);
        } else {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
        }
      } else if (opcode === 0x0 && this.fragOpcode !== null) {
        this.fragChunks.push(payload);
        const totalFrag = this.fragChunks.reduce((acc, b) => acc + b.length, 0);
        if (totalFrag > MAX_FRAME_BYTES) {
          this.onError(new Error('Fragmented frame too large'));
          return;
        }
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const op = this.fragOpcode;
          this.fragChunks = [];
          this.fragOpcode = null;
          this.onMessage(op, full);
        }
      }
    }
  }
}

export class AgentTunnelManager {
  constructor({ getConfig, getLocalMacInfo, onPeerUpdated, onPeerConnected = null, onPeerDisconnected = null, onAgyActivity = null, isPeerControlAllowed = null, getSwarmMembersForPeer = null, heartbeatIntervalMs = 10000, appTimeoutMs = 45000 }) {
    this.getConfig = getConfig;
    this.getLocalMacInfo = getLocalMacInfo;
    this.onPeerUpdated = onPeerUpdated;
    this.onPeerConnected = onPeerConnected;
    this.onPeerDisconnected = onPeerDisconnected;
    this.onAgyActivity = onAgyActivity;
    this.isPeerControlAllowed = isPeerControlAllowed;
    this.getSwarmMembersForPeer = getSwarmMembersForPeer;
    this.heartbeatIntervalMs = Math.max(50, Number(heartbeatIntervalMs) || 10000);
    this.appTimeoutMs = Math.max(150, Number(appTimeoutMs) || 45000);
    this.sessions = new Map(); // nodeId -> session
    this.pingTimer = setInterval(() => this.heartbeatTick(), this.heartbeatIntervalMs);
    if (typeof this.pingTimer.unref === 'function') this.pingTimer.unref();
  }

  stop() {
    clearInterval(this.pingTimer);
    for (const sess of Array.from(this.sessions.values())) {
      this.cleanupSession(sess.nodeId, sess, 'server-stop', { silent: true });
    }
    this.sessions.clear();
  }

  heartbeatTick() {
    const now = Date.now();
    for (const [nodeId, sess] of Array.from(this.sessions.entries())) {
      const lastApp = sess.lastAppRxAt || sess.connectedAt || 0;
      if (now - lastApp > this.appTimeoutMs) {
        this.cleanupSession(nodeId, sess, 'app-heartbeat-timeout');
      } else {
        sendWsPing(sess.socket);
        sendWsText(sess.socket, { type: 'ping', ts: now });
      }
    }
  }

  hasSession(nodeId) {
    const sess = this.sessions.get(nodeId);
    if (!sess || !sess.socket || sess.socket.destroyed) return false;
    const lastApp = sess.lastAppRxAt || sess.connectedAt || 0;
    if (Date.now() - lastApp > this.appTimeoutMs) {
      this.cleanupSession(nodeId, sess, 'stale-session-read');
      return false;
    }
    return true;
  }

  getSessionLastAppRxAt(nodeId) {
    if (!this.hasSession(nodeId)) return 0;
    const sess = this.sessions.get(nodeId);
    return Number(sess?.lastAppRxAt || sess?.connectedAt || 0);
  }

  disconnectPeer(nodeId, reason = 'manual-disconnect') {
    const sess = this.sessions.get(nodeId);
    if (!sess) return false;
    this.cleanupSession(nodeId, sess, reason);
    return true;
  }

  getProfile(nodeId) {
    const sess = this.sessions.get(nodeId);
    if (!sess || sess.socket.destroyed) return null;
    return sess.profile || null;
  }

  getAllSessions() {
    const out = [];
    for (const [nodeId, sess] of this.sessions.entries()) {
      if (!sess.socket.destroyed) {
        out.push({
          nodeId,
          connectedAt: sess.connectedAt,
          lastSeen: sess.lastSeen,
          remoteIp: sess.remoteIp,
          profile: sess.profile
        });
      }
    }
    return out;
  }

  notifyControlAcl(nodeId, allowed) {
    const sess = this.sessions.get(nodeId);
    if (!sess || !sess.socket || sess.socket.destroyed) return false;
    const cfg = this.getConfig();
    sendWsText(sess.socket, {
      type: 'acl_update',
      hubNodeId: cfg.nodeId,
      hubName: cfg.nodeName,
      controlAllowed: Boolean(allowed),
      serverTime: new Date().toISOString()
    });
    return true;
  }

  pushAiReport(nodeId, report) {
    const sess = this.sessions.get(nodeId);
    if (!sess || !sess.socket || sess.socket.destroyed) return false;
    const cfg = this.getConfig();
    return sendWsText(sess.socket, {
      type: 'ai_report_notify',
      hubNodeId: cfg.nodeId,
      hubName: cfg.nodeName,
      report,
      serverTime: new Date().toISOString()
    });
  }

  handleUpgrade(req, socket, head) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname !== '/api/agent/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const cfg = this.getConfig();
      const nodeId = String(req.headers['x-tunlink-node'] || url.searchParams.get('nodeId') || '').trim();
      const authHeader = String(req.headers.authorization || '').trim();
      const secret = authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : String(url.searchParams.get('secret') || '').trim();

      const peer = nodeId ? cfg.trustedPeers?.[nodeId] : null;
      const isBlocked = (cfg.blockedPeers || []).some((b) => b.nodeId === nodeId);
      if (!nodeId || !secret || !peer || !peer.sharedSecret || isBlocked || !verifySecret(secret, peer.sharedSecret)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const wsKey = req.headers['sec-websocket-key'];
      if (!wsKey) {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const acceptKey = crypto
        .createHash('sha1')
        .update(String(wsKey).trim() + WS_GUID)
        .digest('base64');

      const responseHeaders = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        '\r\n'
      ].join('\r\n');

      socket.write(responseHeaders);
      socket.setNoDelay(true);

      // Replace existing session for same nodeId cleanly without emitting false offline
      const prev = this.sessions.get(nodeId);
      if (prev) {
        this.cleanupSession(nodeId, prev, 'replaced', { silent: true });
      }

      const nowMs = Date.now();
      const sess = {
        nodeId,
        socket,
        remoteIp: String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || socket.remoteAddress || '').split(',')[0].trim(),
        connectedAt: nowMs,
        lastSeen: nowMs,
        lastAppRxAt: nowMs,
        profile: null,
        pending: new Map()
      };
      this.sessions.set(nodeId, sess);

      const parser = new WsFrameParser(
        (opcode, payload) => {
          const rxAt = Date.now();
          sess.lastSeen = rxAt;
          sess.lastAppRxAt = rxAt;
          if (opcode !== 0x1) return;
          try {
            const msg = JSON.parse(payload.toString('utf8'));
            this.handleAgentMessage(sess, msg);
          } catch {
            // ignore malformed JSON
          }
        },
        (pingPayload) => {
          sess.lastSeen = Date.now();
          sendWsPong(socket, pingPayload);
        },
        () => {
          // NOTE: Do NOT bump lastAppRxAt on RFC 6455 control PONGs because reverse proxies
          // (like Cloudflare Tunnel / cloudflared) auto-reply PONG hop-by-hop even when the peer is dead.
          sess.lastSeen = Date.now();
        },
        () => {
          this.cleanupSession(nodeId, sess, 'ws-close');
        },
        () => {
          this.cleanupSession(nodeId, sess, 'ws-error');
        }
      );

      if (head && head.length > 0) {
        parser.push(head);
      }

      socket.on('data', (chunk) => parser.push(chunk));
      socket.on('close', () => this.cleanupSession(nodeId, sess));
      socket.on('error', () => this.cleanupSession(nodeId, sess));

      // Greet agent with Hub's saved MAC info + LAN peer MAC directory so phone can 1-tap Wake-on-LAN!
      const macInfo = typeof this.getLocalMacInfo === 'function' ? this.getLocalMacInfo() : {};
      const controlAllowed = typeof this.isPeerControlAllowed === 'function'
        ? Boolean(this.isPeerControlAllowed(nodeId))
        : Boolean(cfg.controlAllowedPeers?.[nodeId]);
      const peerDirectory = Object.values(cfg.trustedPeers || {})
        .filter((p) => p.nodeId !== nodeId && p.macAddress)
        .map((p) => ({
          nodeId: p.nodeId,
          nodeName: p.nodeName || p.nodeId,
          platform: p.platform || 'unknown',
          macAddress: p.macAddress || '',
          macAddresses: Array.isArray(p.macAddresses) ? p.macAddresses : (p.macAddress ? [p.macAddress] : []),
          broadcastIp: p.broadcastIp || '255.255.255.255',
          controlAllowed: Boolean(controlAllowed)
        }));
      const swarmMembers = typeof this.getSwarmMembersForPeer === 'function'
        ? (this.getSwarmMembersForPeer(nodeId) || [])
        : [];
      sendWsText(socket, {
        type: 'hello',
        hubNodeId: cfg.nodeId,
        hubName: cfg.nodeName,
        controlAllowed,
        hubMacAddress: macInfo.macAddress || cfg.selfMacAddress || '',
        hubMacAddresses: macInfo.macAddresses || cfg.selfMacAddresses || [],
        hubBroadcastIp: macInfo.broadcastIp || cfg.selfBroadcastIp || '255.255.255.255',
        knownPeers: peerDirectory,
        swarmMembers,
        serverTime: new Date().toISOString()
      });
      if (typeof this.onPeerConnected === 'function') {
        try { this.onPeerConnected(nodeId, sess); } catch {}
      }
    } catch {
      try { socket.destroy(); } catch {}
    }
  }

  handleAgentMessage(sess, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'profile' && msg.profile) {
      sess.profile = {
        ...msg.profile,
        nodeId: sess.nodeId,
        updatedAt: new Date().toISOString()
      };
      if (typeof this.onPeerUpdated === 'function') {
        this.onPeerUpdated(sess.nodeId, sess.profile);
      }
      return;
    }
    if (msg.type === 'AGY_ACTIVITY' && typeof this.onAgyActivity === 'function') {
      try {
        this.onAgyActivity({
          node_id: sess.nodeId,
          peer_node_id: String(msg.peer_node_id || '').trim(),
          phase: String(msg.phase || 'working').trim().toLowerCase(),
          task_label: String(msg.task_label || '').slice(0, 120),
          ts: Number(msg.ts) || Date.now()
        });
      } catch {}
      return;
    }
    if (msg.type === 'ping') {
      sendWsText(sess.socket, { type: 'pong', ts: msg.ts || Date.now() });
      return;
    }
    if (msg.type === 'pong') {
      return;
    }
    if (msg.type === 'bye') {
      this.cleanupSession(sess.nodeId, sess, String(msg.reason || 'peer-bye'));
      return;
    }
    if (msg.type === 'res' && msg.id) {
      const waiter = sess.pending.get(msg.id);
      if (!waiter) return;
      sess.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    }
  }

  cleanupSession(nodeId, sess, reason = 'closed', { silent = false } = {}) {
    if (!sess) return;
    const wasActive = this.sessions.get(nodeId) === sess;
    if (wasActive) {
      this.sessions.delete(nodeId);
    }
    for (const waiter of sess.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Mobile agent tunnel disconnected'));
    }
    sess.pending.clear();
    if (sess.socket && !sess.socket.destroyed) {
      sendWsClose(sess.socket, 1000);
      try { sess.socket.destroy(); } catch {}
    }
    if (!silent && wasActive && typeof this.onPeerDisconnected === 'function') {
      try {
        this.onPeerDisconnected(nodeId, reason);
      } catch {}
    }
  }

  sendHttpRequest(nodeId, { method = 'GET', path = '/', headers = {}, bodyBuf = null, timeoutMs = 30000 } = {}) {
    const sess = this.sessions.get(nodeId);
    if (!sess || sess.socket.destroyed || !this.hasSession(nodeId)) {
      return Promise.reject(new Error('Mobile agent tunnel is offline'));
    }

    const id = `wsreq-${crypto.randomBytes(6).toString('hex')}`;
    const bodyBase64 = bodyBuf && bodyBuf.length > 0 ? bodyBuf.toString('base64') : '';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sess.pending.delete(id);
        const lastApp = sess.lastAppRxAt || sess.connectedAt || 0;
        if (Date.now() - lastApp > Math.min(this.appTimeoutMs, 25000)) {
          this.cleanupSession(nodeId, sess, 'request-timeout-stale');
        }
        reject(new Error(`Mobile agent request timed out (${method} ${path})`));
      }, timeoutMs);

      sess.pending.set(id, { resolve, reject, timer });

      const sent = sendWsText(sess.socket, {
        type: 'req',
        id,
        method,
        path,
        headers,
        bodyBase64
      });
      if (!sent) {
        sess.pending.delete(id);
        clearTimeout(timer);
        this.cleanupSession(nodeId, sess, 'write-failed');
        reject(new Error('Failed to write to mobile agent tunnel'));
      }
    });
  }

  // Fetch-API compatible wrapper so existing TunLink Hub code works identically over Reverse WS Tunnel!
  async fetchLike(nodeId, apiPath, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    let bodyBuf = null;
    if (options.body !== undefined && options.body !== null) {
      if (Buffer.isBuffer(options.body)) {
        bodyBuf = options.body;
      } else if (options.body instanceof Uint8Array) {
        bodyBuf = Buffer.from(options.body);
      } else {
        bodyBuf = Buffer.from(String(options.body), 'utf8');
      }
    }
    const defaultTimeout =
      apiPath.includes('/swarm/worker-run') ||
      apiPath.includes('/swarm/computer-control') ||
      apiPath.includes('/swarm/host-verify') ||
      apiPath.includes('/api/ai/') ||
      apiPath.includes('/api/pull')
        ? 600000
        : apiPath.includes('/machine/software/install') ||
          apiPath.includes('/machine/software/update')
        ? 300000
        : apiPath.includes('/task') ||
          apiPath.includes('/switch-model') ||
          apiPath.includes('/model-lab/benchmark-local')
        ? 185000
        : apiPath.includes('/machine/software/check-updates') ||
          apiPath.includes('/start-strata') ||
          apiPath.includes('/stop-strata') ||
          apiPath.includes('/start-basalt') ||
          apiPath.includes('/stop-basalt') ||
          apiPath.includes('/start-magnitude') ||
          apiPath.includes('/stop-magnitude') ||
          apiPath.includes('/start-ollama') ||
          apiPath.includes('/toggle-engine') ||
          apiPath.includes('/engine-chat') ||
          apiPath.includes('/unload-model') ||
          apiPath.includes('/pull-model') ||
          apiPath.includes('/pull-status') ||
          apiPath.includes('/pull-cancel')
        ? 35000
        : 25000;
    const timeoutMs = Number(options.timeoutMs) || defaultTimeout;
    const resp = await this.sendHttpRequest(nodeId, {
      method,
      path: apiPath,
      headers,
      bodyBuf,
      timeoutMs
    });

    const status = Number(resp.status) || 200;
    const rawBuf = resp.bodyBase64 ? Buffer.from(resp.bodyBase64, 'base64') : Buffer.from(String(resp.bodyText || ''), 'utf8');
    const hdrMap = new Map();
    for (const [k, v] of Object.entries(resp.headers || {})) {
      hdrMap.set(String(k).toLowerCase(), String(v));
    }

    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name) => hdrMap.get(String(name || '').toLowerCase()) || null
      },
      async arrayBuffer() {
        return rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength);
      },
      async text() {
        return rawBuf.toString('utf8');
      },
      async json() {
        const txt = rawBuf.toString('utf8').trim();
        return txt ? JSON.parse(txt) : {};
      }
    };
  }
}

// RFC 6455 zero-dependency WebSocket client fallback for Node.js 20.x
// (where globalThis.WebSocket is undefined).
export class NodeNativeWebSocket {
  constructor(rawUrl, options = {}) {
    this.url = String(rawUrl || '');
    this.readyState = 0; // 0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED
    this._listeners = new Map();
    this._socket = null;
    this._req = null;
    this._closedEmitted = false;

    let parsed;
    try {
      parsed = new URL(this.url);
    } catch (err) {
      queueMicrotask(() => {
        this._emit('error', { error: err });
        this._finishClose(1006, 'Invalid URL');
      });
      return;
    }

    const isSecure = parsed.protocol === 'wss:' || parsed.protocol === 'https:';
    const isPlain = parsed.protocol === 'ws:' || parsed.protocol === 'http:';
    if (!isSecure && !isPlain) {
      queueMicrotask(() => {
        this._emit('error', { error: new Error(`Unsupported WebSocket protocol: ${parsed.protocol}`) });
        this._finishClose(1006, 'Unsupported protocol');
      });
      return;
    }

    const client = isSecure ? https : http;
    const defaultPort = isSecure ? 443 : 80;
    const wsKey = crypto.randomBytes(16).toString('base64');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    const extraHeaders = (options && options.headers && typeof options.headers === 'object') ? options.headers : {};
    const req = client.request({
      protocol: isSecure ? 'https:' : 'http:',
      hostname: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : defaultPort,
      path: `${parsed.pathname || '/'}${parsed.search || ''}`,
      method: 'GET',
      headers: {
        ...extraHeaders,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        Host: parsed.host
      }
    });
    this._req = req;

    req.on('upgrade', (res, socket, head) => {
      const acceptHdr = String(res.headers['sec-websocket-accept'] || '').trim();
      if (acceptHdr !== expectedAccept) {
        try { socket.destroy(); } catch {}
        this._emit('error', { error: new Error('Invalid Sec-WebSocket-Accept header') });
        this._finishClose(1002, 'Invalid accept header');
        return;
      }

      if (this.readyState !== 0) {
        try { socket.destroy(); } catch {}
        this._finishClose(1000, 'Closed before open');
        return;
      }

      this._socket = socket;
      this.readyState = 1;
      try { socket.setNoDelay(true); } catch {}

      const parser = new WsFrameParser(
        (opcode, payload) => {
          if (opcode === 0x1) {
            this._emit('message', { data: payload.toString('utf8') });
          } else if (opcode === 0x2) {
            this._emit('message', { data: payload });
          }
        },
        (pingPayload) => {
          if (this.readyState === 1 && !socket.destroyed && socket.writable) {
            try { socket.write(buildMaskedWsFrame(0xA, pingPayload || Buffer.alloc(0))); } catch {}
          }
        },
        () => {},
        () => {
          this._finishClose(1000, 'Server closed');
        },
        (err) => {
          this._emit('error', { error: err });
          this._finishClose(1002, err?.message || 'Protocol error');
        }
      );

      socket.on('data', (chunk) => parser.push(chunk));
      socket.on('error', (err) => {
        this._emit('error', { error: err });
        this._finishClose(1006, err?.message || 'Socket error');
      });
      socket.on('close', () => {
        this._finishClose(1006, 'Socket closed');
      });

      this._emit('open', {});
      if (head && head.length > 0 && !this._closedEmitted) {
        parser.push(head);
      }
    });

    req.on('response', (res) => {
      try { res.resume(); } catch {}
      this._emit('error', { error: new Error(`Unexpected WebSocket HTTP status ${res.statusCode || 0}`) });
      this._finishClose(1006, `HTTP ${res.statusCode || 0}`);
    });

    req.on('error', (err) => {
      this._emit('error', { error: err });
      this._finishClose(1006, err?.message || 'Request error');
    });

    req.end();
  }

  addEventListener(type, listener) {
    if (typeof listener !== 'function') return;
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(listener);
  }

  _emit(type, event) {
    const set = this._listeners.get(type);
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      try { fn(event); } catch {}
    }
  }

  _finishClose(code = 1000, reason = '') {
    if (this._closedEmitted) return;
    this._closedEmitted = true;
    this.readyState = 3;
    const sock = this._socket;
    this._socket = null;
    if (sock) {
      try { sock.destroy(); } catch {}
    }
    const req = this._req;
    this._req = null;
    if (req) {
      try { req.destroy(); } catch {}
    }
    this._emit('close', { code, reason });
  }

  send(data) {
    if (this.readyState !== 1 || !this._socket || this._socket.destroyed || !this._socket.writable) {
      throw new Error('WebSocket is not open');
    }
    const isBinary = Buffer.isBuffer(data) || data instanceof Uint8Array;
    const payload = Buffer.isBuffer(data)
      ? data
      : (data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : Buffer.from(String(data ?? ''), 'utf8'));
    const opcode = isBinary ? 0x2 : 0x1;
    this._socket.write(buildMaskedWsFrame(opcode, payload));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    const prevState = this.readyState;
    this.readyState = 2;
    if (prevState === 1 && this._socket && !this._socket.destroyed && this._socket.writable) {
      try {
        const reasonBuf = reason ? Buffer.from(String(reason), 'utf8').subarray(0, 123) : Buffer.alloc(0);
        const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
        buf.writeUInt16BE(Number(code) || 1000, 0);
        if (reasonBuf.length > 0) reasonBuf.copy(buf, 2);
        this._socket.write(buildMaskedWsFrame(0x8, buf));
      } catch {}
    }
    this._finishClose(Number(code) || 1000, String(reason || ''));
  }
}

export function resolveOutboundWebSocketCtor() {
  return typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : NodeNativeWebSocket;
}

// =========================================================
// Outbound Reverse WebSocket Client for Desktop Nodes behind NAT
// Allows newly joined PCs without a public tunnel to connect outbound to Hub's /api/agent/ws!
// =========================================================
export class DesktopOutboundTunnelClient {
  constructor({ getConfig, getLocalProfile, isPeerAllowed, onHello = null, wsCtor = null, pingIntervalMs = 8000, pongTimeoutMs = 20000, connectTimeoutMs = 12000, fastReconnectMs = 1200 } = {}) {
    this.getConfig = getConfig;
    this.getLocalProfile = getLocalProfile;
    this.isPeerAllowed = isPeerAllowed;
    this.onHello = onHello;
    this.wsCtor = wsCtor;
    this.pingIntervalMs = Math.max(20, Number(pingIntervalMs) || 8000);
    this.pongTimeoutMs = Math.max(50, Number(pongTimeoutMs) || 20000);
    this.connectTimeoutMs = Math.max(1000, Number(connectTimeoutMs) || 12000);
    this.fastReconnectMs = Math.max(200, Number(fastReconnectMs) || 1200);
    this.connections = new Map(); // peerNodeId -> state
    this.scanTimer = null;
    this.stopped = false;
  }

  _getWsCtor() {
    return typeof this.wsCtor === 'function' ? this.wsCtor : resolveOutboundWebSocketCtor();
  }

  start() {
    this.stopped = false;
    const WsCtor = this._getWsCtor();
    if (!WsCtor) return;
    setTimeout(() => this.syncPeers(), 1500).unref();
    this.scanTimer = setInterval(() => this.syncPeers(), 12000);
    if (typeof this.scanTimer.unref === 'function') this.scanTimer.unref();
  }

  stop(reason = 'shutdown') {
    this.stopped = true;
    clearInterval(this.scanTimer);
    for (const [peerId, st] of this.connections.entries()) {
      this.closeConnection(peerId, st, { sendBye: true, reason });
    }
    this.connections.clear();
  }

  closeConnection(peerId, st, { sendBye = false, reason = 'closed' } = {}) {
    if (!st) return;
    clearTimeout(st.reconnectTimer);
    clearTimeout(st.connectTimer);
    st.connectTimer = null;
    clearInterval(st.pingTimer);
    clearInterval(st.profileTimer);
    if (st.ws) {
      if (sendBye && st.ws.readyState === 1) {
        try {
          st.ws.send(JSON.stringify({ type: 'bye', reason, ts: Date.now() }));
        } catch {}
      }
      try { st.ws.close(1000, reason); } catch {}
    }
    if (this.connections.get(peerId) === st) {
      this.connections.delete(peerId);
    }
  }

  async pushProfilesNow() {
    if (typeof this.getLocalProfile !== 'function') return;
    let baseProf = null;
    try {
      baseProf = await this.getLocalProfile();
    } catch {
      return;
    }
    for (const [peerId, st] of this.connections.entries()) {
      if (!st.ws || st.ws.readyState !== 1) continue;
      try {
        const allowed = typeof this.isPeerAllowed === 'function' ? Boolean(this.isPeerAllowed(peerId)) : false;
        st.ws.send(JSON.stringify({
          type: 'profile',
          profile: {
            ...baseProf,
            controlAclSupported: true,
            callerControlAllowed: allowed
          }
        }));
      } catch {}
    }
  }

  getPeerCandidates(peer, cfg) {
    if (!peer) return [];
    const selfPublic = String(cfg?.publicUrl || '').trim().replace(/\/+$/, '');
    const out = [];
    const seen = new Set();
    const add = (raw) => {
      const clean = String(raw || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(clean) || seen.has(clean)) return;
      seen.add(clean);
      out.push(clean);
    };

    // Default proven order: public remoteUrl -> Tailscale -> LAN (safe across NAT/remote accounts).
    // Once a candidate succeeds, `st.lastWorkingUrl` is promoted first on reconnect.
    const remote = String(peer.remoteUrl || '').trim().replace(/\/+$/, '');
    if (remote && (!selfPublic || remote !== selfPublic)) {
      add(remote);
    }
    if (peer.tailscaleIp) {
      add(`http://${peer.tailscaleIp}:${peer.httpPort || 48788}`);
    }
    const lan = peer.lanUrl || (peer.lanIp ? `http://${peer.lanIp}:${peer.httpPort || 48788}` : '');
    if (lan) {
      add(lan);
    }
    return out;
  }

  syncPeers() {
    const WsCtor = this._getWsCtor();
    if (this.stopped || !WsCtor) return;
    const cfg = this.getConfig ? this.getConfig() : null;
    if (!cfg || !cfg.nodeId) return;
    const blocked = new Set((cfg.blockedPeers || []).map((b) => b.nodeId));
    const trusted = cfg.trustedPeers || {};

    for (const peerId of Array.from(this.connections.keys())) {
      const p = trusted[peerId];
      const candidates = !p || blocked.has(peerId) || !p.sharedSecret ? [] : this.getPeerCandidates(p, cfg);
      if (candidates.length === 0) {
        this.closeConnection(peerId, this.connections.get(peerId));
      }
    }

    for (const [peerId, peer] of Object.entries(trusted)) {
      if (blocked.has(peerId) || !peer?.sharedSecret) continue;
      const candidates = this.getPeerCandidates(peer, cfg);
      if (candidates.length === 0) continue;
      const key = candidates.join('|');
      const existing = this.connections.get(peerId);
      if (existing && existing.candidatesKey === key && (existing.ws || existing.reconnectTimer)) {
        // Watchdog safety: if a CONNECTING socket somehow stalls past connectTimeoutMs + 10s, force cycle.
        if (existing.ws && !existing.openedOnce && existing.attemptStartedAt && Date.now() - existing.attemptStartedAt > this.connectTimeoutMs + 10_000) {
          console.warn(`[TunLink TunnelClient] Ép xoay vòng candidate bị treo cho ${peerId}...`);
          const nextIdx = (existing.candIndex + 1) % candidates.length;
          this.closeConnection(peerId, existing);
          this.connectToPeer(peerId, candidates, peer.sharedSecret, nextIdx);
          continue;
        }
        // Watchdog safety: force reconnect if an already-opened socket silently stalls past pongTimeoutMs + 15s
        // or lingers in CLOSING/CLOSED state without scheduling a reconnect.
        const wsState = existing.ws ? Number(existing.ws.readyState) : -1;
        const staleRef = existing.lastRxAt || existing.attemptStartedAt || 0;
        const rxStale = Boolean(
          existing.ws &&
          existing.openedOnce &&
          existing.lastRxAt &&
          Date.now() - existing.lastRxAt > this.pongTimeoutMs + 15_000
        );
        const stuckClosingOrClosed = Boolean(
          existing.ws &&
          (wsState === 2 || wsState === 3) &&
          !existing.reconnectTimer &&
          staleRef > 0 &&
          Date.now() - staleRef > 5000
        );
        if (rxStale || stuckClosingOrClosed) {
          console.warn(`[TunLink TunnelClient] Phát hiện socket kẹt (${stuckClosingOrClosed ? `state=${wsState}` : 'rx-stale'}) cho ${peerId}, ép kết nối lại...`);
          const nextIdx = (existing.candIndex + 1) % candidates.length;
          this.closeConnection(peerId, existing);
          this.connectToPeer(peerId, candidates, peer.sharedSecret, nextIdx);
          continue;
        }
        continue;
      }
      if (existing) this.closeConnection(peerId, existing);
      this.connectToPeer(peerId, candidates, peer.sharedSecret, 0);
    }
  }

  connectToPeer(peerId, candidates, sharedSecret, candIndex = 0, prevSt = null) {
    const WsCtor = this._getWsCtor();
    if (this.stopped || !WsCtor) return;
    const cfg = this.getConfig();
    if (!cfg?.nodeId || !Array.isArray(candidates) || candidates.length === 0) return;

    const safeIdx = ((candIndex % candidates.length) + candidates.length) % candidates.length;
    const targetBase = candidates[safeIdx];
    const wsBase = targetBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://').replace(/\/+$/, '');
    const wsUrl = `${wsBase}/api/agent/ws?nodeId=${encodeURIComponent(cfg.nodeId)}&secret=${encodeURIComponent(sharedSecret)}`;

    const st = prevSt || {
      peerId,
      candidates,
      candidatesKey: candidates.join('|'),
      candIndex: safeIdx,
      targetBase,
      openedOnce: false,
      lastRxAt: 0,
      ws: null,
      backoffMs: 2000,
      reconnectTimer: null,
      connectTimer: null,
      pingTimer: null,
      profileTimer: null
    };
    st.candidates = candidates;
    st.candidatesKey = candidates.join('|');
    st.candIndex = safeIdx;
    st.targetBase = targetBase;
    st.openedOnce = false;
    st.attemptStartedAt = Date.now();
    this.connections.set(peerId, st);

    let ws;
    let closed = false;
    const onClosed = () => {
      if (closed) return;
      closed = true;
      clearTimeout(st.connectTimer);
      st.connectTimer = null;
      clearInterval(st.pingTimer);
      clearInterval(st.profileTimer);
      st.pingTimer = null;
      st.profileTimer = null;
      st.ws = null;
      if (!this.stopped && this.connections.get(peerId) === st) {
        this.scheduleReconnect(peerId, st, sharedSecret);
      }
    };

    try {
      ws = new WsCtor(wsUrl);
      st.ws = ws;
      st.connectTimer = setTimeout(() => {
        if (!closed && st.ws === ws && !st.openedOnce) {
          console.warn(`[TunLink TunnelClient] Quá hạn bắt tay WebSocket tới ${peerId} (${targetBase}, ${this.connectTimeoutMs}ms), thử lại...`);
          try { ws.close(); } catch {}
          onClosed();
        }
      }, this.connectTimeoutMs);
      if (typeof st.connectTimer.unref === 'function') st.connectTimer.unref();
    } catch {
      clearTimeout(st.connectTimer);
      st.connectTimer = null;
      this.scheduleReconnect(peerId, st, sharedSecret);
      return;
    }

    const sendProfile = async () => {
      if (ws.readyState !== 1 || typeof this.getLocalProfile !== 'function') return;
      try {
        const baseProf = await this.getLocalProfile();
        const allowed = typeof this.isPeerAllowed === 'function' ? Boolean(this.isPeerAllowed(peerId)) : false;
        ws.send(JSON.stringify({
          type: 'profile',
          profile: {
            ...baseProf,
            controlAclSupported: true,
            callerControlAllowed: allowed
          }
        }));
      } catch {}
    };

    ws.addEventListener('open', () => {
      clearTimeout(st.connectTimer);
      st.connectTimer = null;
      st.openedOnce = true;
      st.lastWorkingUrl = targetBase;
      st.consecutiveUnopenedFailures = 0;
      st.lastRxAt = Date.now();
      st.backoffMs = 2000;
      sendProfile();
      st.pingTimer = setInterval(() => {
        if (closed || st.ws !== ws) return;
        const now = Date.now();
        if (st.lastRxAt && now - st.lastRxAt > this.pongTimeoutMs) {
          console.warn(`[TunLink TunnelClient] Phát hiện WebSocket treo im lặng với ${peerId} (${Math.round((now - st.lastRxAt) / 1000)}s), tự kết nối lại...`);
          st.backoffMs = 1500;
          try { ws.close(); } catch {}
          onClosed();
          return;
        }
        if (ws.readyState === 1) {
          try { ws.send(JSON.stringify({ type: 'ping', ts: now })); } catch {}
        }
      }, this.pingIntervalMs);
      st.profileTimer = setInterval(sendProfile, 20000);
      if (typeof st.pingTimer.unref === 'function') st.pingTimer.unref();
      if (typeof st.profileTimer.unref === 'function') st.profileTimer.unref();
    });

    ws.addEventListener('message', async (ev) => {
      st.lastRxAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data || ''));
      } catch {
        return;
      }
      if (!msg) return;
      if (msg.type === 'hello') {
        if (typeof this.onHello === 'function') {
          try { this.onHello(peerId, msg); } catch {}
        }
        return;
      }
      if (msg.type === 'ping') {
        if (ws.readyState === 1) {
          try { ws.send(JSON.stringify({ type: 'pong', ts: msg.ts || Date.now() })); } catch {}
        }
        return;
      }
      if (msg.type === 'bye') {
        if (st.openedOnce) {
          st.backoffMs = Math.max(1000, this.fastReconnectMs);
          st.fastReconnectOnce = true;
        }
        try { ws.close(1000, String(msg.reason || 'peer-bye')); } catch {}
        onClosed();
        return;
      }
      if (msg.type === 'pong' || msg.type !== 'req' || !msg.id) return;

      const port = cfg.httpPort || 48788;
      const reqPath = String(msg.path || '/');
      const fwdHeaders = {};
      for (const [k, v] of Object.entries(msg.headers || {})) {
        const lk = String(k).toLowerCase();
        if (lk === 'host' || lk === 'content-length' || lk === 'connection') continue;
        fwdHeaders[k] = v;
      }
      fwdHeaders['x-tunlink-node'] = peerId;
      fwdHeaders['authorization'] = `Bearer ${sharedSecret}`;
      fwdHeaders['x-tunlink-tunneled-peer'] = '1';

      const fetchOpts = {
        method: String(msg.method || 'GET').toUpperCase(),
        headers: fwdHeaders
      };
      if (msg.bodyBase64 && fetchOpts.method !== 'GET' && fetchOpts.method !== 'HEAD') {
        fetchOpts.body = Buffer.from(msg.bodyBase64, 'base64');
      }

      try {
        const localRes = await fetch(`http://127.0.0.1:${port}${reqPath}`, fetchOpts);
        const buf = Buffer.from(await localRes.arrayBuffer());
        const outHeaders = {};
        localRes.headers.forEach((val, key) => { outHeaders[key] = val; });
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'res',
            id: msg.id,
            status: localRes.status,
            headers: outHeaders,
            bodyBase64: buf.toString('base64')
          }));
        }
      } catch (err) {
        if (ws.readyState === 1) {
          const errBuf = Buffer.from(JSON.stringify({ error: err.message || 'Local forward error' }), 'utf8');
          ws.send(JSON.stringify({
            type: 'res',
            id: msg.id,
            status: 502,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            bodyBase64: errBuf.toString('base64')
          }));
        }
      }
    });

    ws.addEventListener('close', onClosed);
    ws.addEventListener('error', () => {});
  }

  scheduleReconnect(peerId, st, sharedSecret) {
    if (this.stopped || st.reconnectTimer) return;
    const hasMultiple = Array.isArray(st.candidates) && st.candidates.length > 1;
    let nextIdx;
    let wait;
    if (st.fastReconnectOnce) {
      st.fastReconnectOnce = false;
      wait = Math.max(1000, this.fastReconnectMs);
      const preferredIdx = st.lastWorkingUrl ? st.candidates.indexOf(st.lastWorkingUrl) : -1;
      nextIdx = preferredIdx >= 0 ? preferredIdx : st.candIndex;
    } else {
      if (!st.openedOnce) {
        st.consecutiveUnopenedFailures = (Number(st.consecutiveUnopenedFailures) || 0) + 1;
        if (st.consecutiveUnopenedFailures >= 2 && hasMultiple && st.lastWorkingUrl === st.targetBase) {
          st.lastWorkingUrl = '';
        }
      }
      nextIdx = !st.openedOnce && hasMultiple
        ? (st.candIndex + 1) % st.candidates.length
        : (st.lastWorkingUrl && st.candidates.indexOf(st.lastWorkingUrl) >= 0
          ? st.candidates.indexOf(st.lastWorkingUrl)
          : st.candIndex);
      wait = !st.openedOnce && hasMultiple ? 1000 : st.backoffMs;
      st.backoffMs = Math.min(6000, Math.round(st.backoffMs * 1.5));
    }
    st.reconnectTimer = setTimeout(() => {
      st.reconnectTimer = null;
      if (!this.stopped && this.connections.get(peerId) === st) {
        this.connectToPeer(peerId, st.candidates, sharedSecret, nextIdx, st);
      }
    }, wait);
    if (typeof st.reconnectTimer.unref === 'function') st.reconnectTimer.unref();
  }

  sendAgyActivity(payload = {}) {
    const body = JSON.stringify({
      type: 'AGY_ACTIVITY',
      peer_node_id: String(payload.peer_node_id || '').trim(),
      phase: String(payload.phase || 'working').trim().toLowerCase(),
      task_label: String(payload.task_label || '').slice(0, 120),
      ts: Number(payload.ts) || Date.now()
    });
    let sent = 0;
    for (const st of this.connections.values()) {
      if (st?.ws && st.ws.readyState === 1) {
        try { st.ws.send(body); sent += 1; } catch {}
      }
    }
    return sent;
  }
}
