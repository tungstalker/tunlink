import crypto from 'node:crypto';
import net from 'node:net';
import {
  WS_GUID,
  buildWsFrame,
  sendWsPong,
  sendWsClose,
  WsFrameParser,
  NodeNativeWebSocket
} from './agent-tunnel.mjs';

export function probeTcpPort(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '').trim();
    const cleanPort = Number(port);
    if (!cleanHost || !Number.isFinite(cleanPort) || cleanPort <= 0 || cleanPort > 65535) {
      return resolve(false);
    }
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const sock = net.createConnection({ host: cleanHost, port: cleanPort });
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      done(false);
    }, Math.max(150, Number(timeoutMs) || 1000));
    sock.once('connect', () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      done(true);
    });
    sock.once('error', () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      done(false);
    });
  });
}

function writeHttpUpgradeError(socket, statusCode, message) {
  if (!socket || socket.destroyed) return;
  try {
    const body = String(message || 'Error');
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusCode === 403 ? 'Forbidden' : statusCode === 404 ? 'Not Found' : 'Bad Gateway'}\r\n` +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n\r\n' +
      body
    );
  } catch {}
  try { socket.destroy(); } catch {}
}

/**
 * Hub-side RFC 6455 binary WebSocket <-> raw TCP relay.
 * Used when a client on one subnet (e.g. X1 Carbon on 192.168.1.x) needs to
 * reach RDP (3389) or Glass (8080) on a peer in another subnet (e.g. 192.168.34.x).
 */
export function handleTcpTunnelUpgrade(req, socket, head, {
  host,
  port,
  connectTimeoutMs = 5000,
  keepaliveIntervalMs = 0,
  onClose = null
} = {}) {
  const wsKey = String(req?.headers?.['sec-websocket-key'] || '').trim();
  const cleanHost = String(host || '').trim();
  const cleanPort = Number(port);
  if (!wsKey || !cleanHost || !Number.isFinite(cleanPort) || cleanPort <= 0 || cleanPort > 65535) {
    writeHttpUpgradeError(socket, 400, 'Invalid TCP tunnel parameters');
    return;
  }

  let closed = false;
  let tcp = null;
  let upgraded = false;
  let connectTimer = null;
  let pingTimer = null;
  let missedPongs = 0;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (tcp) {
      try { tcp.destroy(); } catch {}
      tcp = null;
    }
    if (socket && !socket.destroyed) {
      if (upgraded) sendWsClose(socket, 1000);
      try { socket.destroy(); } catch {}
    }
    if (typeof onClose === 'function') {
      try { onClose(); } catch {}
    }
  };

  socket.on('error', cleanup);
  socket.on('end', cleanup);
  socket.on('close', cleanup);

  tcp = net.createConnection({ host: cleanHost, port: cleanPort });
  connectTimer = setTimeout(() => {
    if (!upgraded) {
      writeHttpUpgradeError(socket, 502, `TCP connect timeout to ${cleanHost}:${cleanPort}`);
      cleanup();
    }
  }, Math.max(500, Number(connectTimeoutMs) || 5000));

  tcp.once('error', (err) => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (!upgraded) {
      writeHttpUpgradeError(socket, 502, `TCP connect failed: ${err?.message || 'error'}`);
    }
    cleanup();
  });

  tcp.once('connect', () => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (closed || socket.destroyed) {
      cleanup();
      return;
    }
    upgraded = true;
    try { tcp.setNoDelay(true); } catch {}
    try { tcp.setKeepAlive(true, 15000); } catch {}
    try { socket.setNoDelay(true); } catch {}
    try { socket.setKeepAlive(true, 15000); } catch {}

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    const reqProtoRaw = String(req?.headers?.['sec-websocket-protocol'] || '');
    const negotiatedBinary = reqProtoRaw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .includes('binary');
    const respHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`
    ];
    if (negotiatedBinary) {
      respHeaders.push('Sec-WebSocket-Protocol: binary');
    }
    respHeaders.push('', '');
    socket.write(respHeaders.join('\r\n'));

    const parser = new WsFrameParser(
      (opcode, payload) => {
        missedPongs = 0;
        if (closed || !tcp || tcp.destroyed || !tcp.writable) return;
        if (opcode === 0x2 || opcode === 0x1) {
          const ok = tcp.write(payload);
          if (!ok) {
            socket.pause();
            tcp.once('drain', () => {
              if (!closed && !socket.destroyed) socket.resume();
            });
          }
        }
      },
      (pingPayload) => {
        missedPongs = 0;
        if (!closed) sendWsPong(socket, pingPayload);
      },
      () => {
        missedPongs = 0;
      },
      cleanup,
      cleanup
    );

    const kaMs = Number(keepaliveIntervalMs) || 0;
    if (kaMs > 0) {
      pingTimer = setInterval(() => {
        if (closed || !socket || socket.destroyed || !socket.writable) {
          cleanup();
          return;
        }
        if (missedPongs >= 2) {
          cleanup();
          return;
        }
        missedPongs += 1;
        try {
          socket.write(buildWsFrame(0x9, Buffer.alloc(0)));
        } catch {
          cleanup();
        }
      }, Math.max(40, kaMs));
      if (typeof pingTimer.unref === 'function') pingTimer.unref();
    }

    socket.on('data', (chunk) => {
      missedPongs = 0;
      parser.push(chunk);
    });
    tcp.on('data', (chunk) => {
      if (closed || !socket || socket.destroyed || !socket.writable) return;
      const frame = buildWsFrame(0x2, chunk);
      const ok = socket.write(frame);
      if (!ok) {
        tcp.pause();
        socket.once('drain', () => {
          if (!closed && tcp && !tcp.destroyed) tcp.resume();
        });
      }
    });
    tcp.on('end', cleanup);
    tcp.on('close', cleanup);

    if (head && head.length > 0) {
      parser.push(head);
    }
  });
}

function connectWsOnce(wsUrl, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new NodeNativeWebSocket(wsUrl, { headers });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      reject(new Error(`Timeout kết nối TCP tunnel tới Hub (${timeoutMs}ms)`));
    }, Math.max(500, Number(timeoutMs) || 6000));

    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener('error', (ev) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(ev?.error || new Error('Không mở được WebSocket tunnel tới Hub'));
    });
    ws.addEventListener('close', (ev) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Hub từ chối kết nối TCP tunnel (${ev?.reason || `code ${ev?.code || 1006}`})`));
    });
  });
}

/**
 * Client-side loopback TCP server (`127.0.0.1:0`) bridging local clients (xfreerdp3 / Glass browser)
 * over authenticated WebSocket binary frames to Hub's `/ws/remote-tcp-tunnel`.
 * Pre-opens and verifies one WS connection before listening so failures return immediately.
 */
export async function openLocalTcpOverWsTunnel({
  wsUrl,
  headers = {},
  idleTimeoutMs = 180_000,
  connectTimeoutMs = 6000
} = {}) {
  let preOpenedWs = await connectWsOnce(wsUrl, headers, connectTimeoutMs);
  let activeConns = 0;
  let idleTimer = null;
  let closed = false;
  const openSockets = new Set();
  const openWsSet = new Set([preOpenedWs]);

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  let server;
  const close = () => {
    if (closed) return;
    closed = true;
    clearIdleTimer();
    if (preOpenedWs) {
      try { preOpenedWs.close(); } catch {}
      preOpenedWs = null;
    }
    for (const ws of Array.from(openWsSet)) {
      try { ws.close(); } catch {}
    }
    openWsSet.clear();
    for (const sock of Array.from(openSockets)) {
      try { sock.destroy(); } catch {}
    }
    openSockets.clear();
    if (server) {
      try { server.close(); } catch {}
    }
  };

  const scheduleIdleClose = () => {
    clearIdleTimer();
    if (closed || activeConns > 0) return;
    idleTimer = setTimeout(close, Math.max(1000, Number(idleTimeoutMs) || 180_000));
    if (typeof idleTimer.unref === 'function') idleTimer.unref();
  };

  const attachBridge = (localSock, ws) => {
    let pairClosed = false;
    const teardown = () => {
      if (pairClosed) return;
      pairClosed = true;
      openSockets.delete(localSock);
      openWsSet.delete(ws);
      try { ws.close(); } catch {}
      try { localSock.destroy(); } catch {}
      activeConns = Math.max(0, activeConns - 1);
      if (activeConns === 0) scheduleIdleClose();
    };

    try { localSock.setNoDelay(true); } catch {}
    ws.addEventListener('message', (ev) => {
      if (pairClosed || localSock.destroyed || !localSock.writable) return;
      const buf = Buffer.isBuffer(ev?.data) ? ev.data : Buffer.from(ev?.data || '');
      if (buf.length === 0) return;
      const ok = localSock.write(buf);
      if (!ok && ws._socket && !ws._socket.destroyed) {
        ws._socket.pause();
        localSock.once('drain', () => {
          if (!pairClosed && ws._socket && !ws._socket.destroyed) ws._socket.resume();
        });
      }
    });
    ws.addEventListener('close', teardown);
    ws.addEventListener('error', teardown);

    localSock.on('data', (chunk) => {
      if (pairClosed || ws.readyState !== 1) return;
      try {
        ws.send(chunk);
      } catch {
        teardown();
      }
    });
    localSock.on('end', teardown);
    localSock.on('error', teardown);
    localSock.on('close', teardown);
  };

  server = net.createServer(async (localSock) => {
    if (closed) {
      try { localSock.destroy(); } catch {}
      return;
    }
    clearIdleTimer();
    activeConns += 1;
    openSockets.add(localSock);

    let ws = null;
    if (preOpenedWs && preOpenedWs.readyState === 1) {
      ws = preOpenedWs;
      preOpenedWs = null;
      attachBridge(localSock, ws);
      return;
    }
    if (preOpenedWs) {
      openWsSet.delete(preOpenedWs);
      try { preOpenedWs.close(); } catch {}
      preOpenedWs = null;
    }

    localSock.pause();
    try {
      ws = await connectWsOnce(wsUrl, headers, connectTimeoutMs);
      if (closed || localSock.destroyed) {
        try { ws.close(); } catch {}
        try { localSock.destroy(); } catch {}
        activeConns = Math.max(0, activeConns - 1);
        return;
      }
      openWsSet.add(ws);
      attachBridge(localSock, ws);
      localSock.resume();
    } catch {
      openSockets.delete(localSock);
      try { localSock.destroy(); } catch {}
      activeConns = Math.max(0, activeConns - 1);
      if (activeConns === 0) scheduleIdleClose();
    }
  });

  // Fail-closed if pre-opened socket drops before anyone uses it
  preOpenedWs.addEventListener('close', () => {
    if (preOpenedWs) {
      openWsSet.delete(preOpenedWs);
      preOpenedWs = null;
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  scheduleIdleClose();

  return {
    host: '127.0.0.1',
    port: addr.port,
    close
  };
}
