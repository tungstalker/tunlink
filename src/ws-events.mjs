import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 1024 * 1024; // 1 MB

export const DEFAULT_WS_CHANNELS = Object.freeze([
  'swarm.status',
  'task.bidding',
  'telemetry',
  'power.status',
  'ledger.events',
  'access.requests',
  'bridge.sync'
]);

/**
 * Encode a WebSocket frame (RFC 6455). Servers send unmasked frames; clients set mask=true.
 */
export function encodeWsFrame(payload = '', opcode = 0x1, mask = false) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  const maskBit = mask ? 0x80 : 0x00;

  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = maskBit | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  if (!mask) {
    return Buffer.concat([header, data]);
  }

  const maskKey = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = data[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

/**
 * Decode zero or more complete RFC 6455 frames from a Buffer.
 */
export function decodeWsFrames(buffer, maxFrameBytes = MAX_FRAME_BYTES) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = Boolean(b0 & 0x80);
    const opcode = b0 & 0x0f;
    const masked = Boolean(b1 & 0x80);
    let len = b1 & 0x7f;
    let cursor = offset + 2;

    if (len === 126) {
      if (cursor + 2 > buffer.length) break;
      len = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (len === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(maxFrameBytes)) {
        const err = new Error(`WebSocket frame exceeds max size (${maxFrameBytes} bytes).`);
        err.code = 'FRAME_TOO_LARGE';
        throw err;
      }
      len = Number(bigLen);
      cursor += 8;
    }

    if (len > maxFrameBytes) {
      const err = new Error(`WebSocket frame exceeds max size (${maxFrameBytes} bytes).`);
      err.code = 'FRAME_TOO_LARGE';
      throw err;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + len > buffer.length) break;

    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + len);
    if (masked) {
      const maskKey = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i += 1) {
        unmasked[i] = payload[i] ^ maskKey[i & 3];
      }
      payload = unmasked;
    } else {
      payload = Buffer.from(payload);
    }

    frames.push({ fin, opcode, payload });
    offset = cursor + maskLen + len;
  }

  return {
    frames,
    remainder: offset === 0 ? buffer : Buffer.from(buffer.subarray(offset))
  };
}

/**
 * Pure Node.js RFC 6455 WebSocket Event Hub for real-time swarm telemetry,
 * task bidding, power status, and ledger events.
 */
export class WsEventHub {
  constructor({ nodeId = 'local-node', getTelemetry = null, maxClients = 256 } = {}) {
    this.nodeId = String(nodeId || 'local-node');
    this.getTelemetry = typeof getTelemetry === 'function' ? getTelemetry : null;
    this.maxClients = Math.max(8, Math.floor(Number(maxClients) || 256));
    this.clients = new Map(); // id -> client
    this._seq = 0;
    this.totalMessagesIn = 0;
    this.totalMessagesOut = 0;
  }

  handleUpgrade(req, socket, head = Buffer.alloc(0)) {
    const key = String(req.headers['sec-websocket-key'] || '').trim();
    if (!key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
    }
    if (this.clients.size >= this.maxClients) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      '\r\n'
    );

    this._seq += 1;
    const clientId = `ws-${this._seq}-${crypto.randomBytes(3).toString('hex')}`;
    const client = {
      id: clientId,
      socket,
      channels: new Set(['*']),
      buffer: head && head.length ? Buffer.from(head) : Buffer.alloc(0),
      fragments: [],
      closed: false,
      connectedAt: Date.now()
    };
    this.clients.set(clientId, client);

    const cleanup = () => {
      if (client.closed) return;
      client.closed = true;
      this.clients.delete(clientId);
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);
    socket.on('data', (chunk) => {
      this._onData(client, chunk);
    });

    this._sendJson(client, {
      type: 'welcome',
      clientId,
      nodeId: this.nodeId,
      channels: DEFAULT_WS_CHANNELS,
      timestamp: Date.now()
    });

    if (client.buffer.length > 0) {
      this._onData(client, Buffer.alloc(0));
    }
    return true;
  }

  _sendFrame(client, frame) {
    if (!client || client.closed || client.socket.destroyed || !client.socket.writable) return false;
    try {
      client.socket.write(frame);
      this.totalMessagesOut += 1;
      return true;
    } catch {
      return false;
    }
  }

  _sendJson(client, obj) {
    return this._sendFrame(client, encodeWsFrame(JSON.stringify(obj), 0x1, false));
  }

  _onData(client, chunk) {
    if (client.closed) return;
    if (chunk && chunk.length > 0) {
      if (client.buffer.length + chunk.length > MAX_FRAME_BYTES * 2) {
        this._closeClient(client, 1009, 'Buffer limit exceeded');
        return;
      }
      client.buffer = Buffer.concat([client.buffer, chunk]);
    }

    let decoded;
    try {
      decoded = decodeWsFrames(client.buffer);
    } catch {
      this._closeClient(client, 1009, 'Frame too large');
      return;
    }
    client.buffer = decoded.remainder;

    for (const frame of decoded.frames) {
      if (frame.opcode === 0x8) {
        this._closeClient(client, 1000, 'Normal closure');
        return;
      }
      if (frame.opcode === 0x9) {
        this._sendFrame(client, encodeWsFrame(frame.payload, 0xA, false));
        continue;
      }
      if (frame.opcode === 0xA) {
        continue;
      }
      if (frame.opcode === 0x1 || frame.opcode === 0x2 || frame.opcode === 0x0) {
        client.fragments.push(frame.payload);
        if (frame.fin) {
          const full = Buffer.concat(client.fragments);
          client.fragments = [];
          this._handleMessage(client, full.toString('utf8'));
        }
      }
    }
  }

  _closeClient(client, code = 1000, reason = '') {
    if (!client || client.closed) return;
    client.closed = true;
    this.clients.delete(client.id);
    try {
      const reasonBuf = Buffer.from(String(reason || ''), 'utf8');
      const body = Buffer.allocUnsafe(2 + reasonBuf.length);
      body.writeUInt16BE(code, 0);
      reasonBuf.copy(body, 2);
      if (!client.socket.destroyed && client.socket.writable) {
        client.socket.end(encodeWsFrame(body, 0x8, false));
      } else {
        client.socket.destroy();
      }
    } catch {
      try { client.socket.destroy(); } catch {}
    }
  }

  async _handleMessage(client, rawText) {
    this.totalMessagesIn += 1;
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      this._sendJson(client, { type: 'error', error: 'Invalid JSON payload.' });
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    const type = String(msg.type || '').trim();
    if (type === 'ping') {
      this._sendJson(client, { type: 'pong', id: msg.id ?? null, timestamp: Date.now() });
      return;
    }

    if (type === 'subscribe') {
      const chans = Array.isArray(msg.channels) ? msg.channels : (msg.channel ? [msg.channel] : []);
      if (chans.length > 0) {
        client.channels.delete('*');
        for (const c of chans) {
          const clean = String(c || '').trim();
          if (clean) client.channels.add(clean);
        }
      }
      this._sendJson(client, { type: 'subscribed', channels: [...client.channels] });
      return;
    }

    if (type === 'unsubscribe') {
      const chans = Array.isArray(msg.channels) ? msg.channels : (msg.channel ? [msg.channel] : []);
      for (const c of chans) client.channels.delete(String(c || '').trim());
      this._sendJson(client, { type: 'subscribed', channels: [...client.channels] });
      return;
    }

    if (type === 'bid') {
      const bid = {
        jobId: String(msg.jobId || ''),
        nodeId: String(msg.nodeId || client.id),
        bidTokens: Math.max(1, Number(msg.bidTokens) || 1),
        hardwareTier: String(msg.hardwareTier || 'edge'),
        estimatedMs: Math.max(10, Number(msg.estimatedMs) || 500),
        clientId: client.id
      };
      const delivered = this.broadcast('task.bidding', { event: 'task.bid', ...bid });
      this._sendJson(client, { type: 'bid.ack', jobId: bid.jobId, delivered });
      return;
    }

    if (type === 'telemetry.request') {
      let telemetry = { nodeId: this.nodeId, timestamp: Date.now() };
      if (this.getTelemetry) {
        try {
          telemetry = await this.getTelemetry();
        } catch {}
      }
      this._sendJson(client, { type: 'telemetry.snapshot', data: telemetry });
      return;
    }

    this._sendJson(client, { type: 'ack', receivedType: type || 'unknown', timestamp: Date.now() });
  }

  broadcast(channel, payload = {}) {
    const ch = String(channel || 'swarm.status');
    const frame = encodeWsFrame(
      JSON.stringify({
        type: 'event',
        channel: ch,
        payload,
        timestamp: Date.now()
      }),
      0x1,
      false
    );

    let sent = 0;
    for (const client of [...this.clients.values()]) {
      if (client.channels.has('*') || client.channels.has(ch)) {
        if (this._sendFrame(client, frame)) sent += 1;
      }
    }
    return sent;
  }

  getStats() {
    return {
      connectedClients: this.clients.size,
      totalMessagesIn: this.totalMessagesIn,
      totalMessagesOut: this.totalMessagesOut
    };
  }

  closeAll() {
    for (const client of [...this.clients.values()]) {
      this._closeClient(client, 1001, 'Server shutting down');
    }
    this.clients.clear();
  }
}
