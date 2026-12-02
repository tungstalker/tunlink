import crypto from 'node:crypto';
import { verifySecret } from './pairing.mjs';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MB max (screenshots / files)

function buildWsFrame(opcode, payloadBuf) {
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

function sendWsPong(socket, payload) {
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

function sendWsClose(socket, code = 1000) {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    const buf = Buffer.alloc(2);
    buf.writeUInt16BE(code, 0);
    socket.write(buildWsFrame(0x8, buf));
  } catch {}
}

class WsFrameParser {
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
  constructor({ getConfig, getLocalMacInfo, onPeerUpdated }) {
    this.getConfig = getConfig;
    this.getLocalMacInfo = getLocalMacInfo;
    this.onPeerUpdated = onPeerUpdated;
    this.sessions = new Map(); // nodeId -> session
    this.pingTimer = setInterval(() => this.heartbeatTick(), 20000);
  }

  stop() {
    clearInterval(this.pingTimer);
    for (const sess of this.sessions.values()) {
      this.cleanupSession(sess.nodeId, sess);
    }
    this.sessions.clear();
  }

  heartbeatTick() {
    const now = Date.now();
    for (const [nodeId, sess] of this.sessions.entries()) {
      if (now - sess.lastSeen > 65000) {
        this.cleanupSession(nodeId, sess);
      } else {
        sendWsPing(sess.socket);
      }
    }
  }

  hasSession(nodeId) {
    const sess = this.sessions.get(nodeId);
    return Boolean(sess && sess.socket && !sess.socket.destroyed);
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

      // Replace existing session for same nodeId cleanly
      const prev = this.sessions.get(nodeId);
      if (prev) {
        this.cleanupSession(nodeId, prev);
      }

      const sess = {
        nodeId,
        socket,
        remoteIp: String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || socket.remoteAddress || '').split(',')[0].trim(),
        connectedAt: Date.now(),
        lastSeen: Date.now(),
        profile: null,
        pending: new Map()
      };
      this.sessions.set(nodeId, sess);

      const parser = new WsFrameParser(
        (opcode, payload) => {
          sess.lastSeen = Date.now();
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
          sess.lastSeen = Date.now();
        },
        () => {
          this.cleanupSession(nodeId, sess);
        },
        () => {
          this.cleanupSession(nodeId, sess);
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
      const peerDirectory = Object.values(cfg.trustedPeers || {})
        .filter((p) => p.nodeId !== nodeId && p.macAddress)
        .map((p) => ({
          nodeId: p.nodeId,
          nodeName: p.nodeName || p.nodeId,
          platform: p.platform || 'unknown',
          macAddress: p.macAddress || '',
          macAddresses: Array.isArray(p.macAddresses) ? p.macAddresses : (p.macAddress ? [p.macAddress] : []),
          broadcastIp: p.broadcastIp || '255.255.255.255'
        }));
      sendWsText(socket, {
        type: 'hello',
        hubNodeId: cfg.nodeId,
        hubName: cfg.nodeName,
        hubMacAddress: macInfo.macAddress || cfg.selfMacAddress || '',
        hubMacAddresses: macInfo.macAddresses || cfg.selfMacAddresses || [],
        hubBroadcastIp: macInfo.broadcastIp || cfg.selfBroadcastIp || '255.255.255.255',
        knownPeers: peerDirectory,
        serverTime: new Date().toISOString()
      });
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
    if (msg.type === 'ping') {
      sendWsText(sess.socket, { type: 'pong', ts: Date.now() });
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

  cleanupSession(nodeId, sess) {
    if (this.sessions.get(nodeId) === sess) {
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
  }

  sendHttpRequest(nodeId, { method = 'GET', path = '/', headers = {}, bodyBuf = null, timeoutMs = 30000 } = {}) {
    const sess = this.sessions.get(nodeId);
    if (!sess || sess.socket.destroyed) {
      return Promise.reject(new Error('Mobile agent tunnel is offline'));
    }

    const id = `wsreq-${crypto.randomBytes(6).toString('hex')}`;
    const bodyBase64 = bodyBuf && bodyBuf.length > 0 ? bodyBuf.toString('base64') : '';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sess.pending.delete(id);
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
    const timeoutMs = Number(options.timeoutMs) || (apiPath.includes('/task') ? 180000 : 25000);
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
