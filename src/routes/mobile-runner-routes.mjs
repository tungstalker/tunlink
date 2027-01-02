/**
 * Modular routes & WS/HTTP reverse proxy for Mobile Runner (Android & iOS Simulator sidecar).
 * Zero npm runtime dependencies; all API & Studio proxy paths run behind TunLink auth.
 */
import http from 'node:http';
import net from 'node:net';

export const MOBILE_RUNNER_API_PREFIX = '/api/mobile-runner';
export const MOBILE_RUNNER_STUDIO_PREFIX = '/api/mobile-runner/studio';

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

function getUpstreamConfig(mobileRunner) {
  const status = typeof mobileRunner?.getTargetEndpoint === 'function'
    ? mobileRunner.getTargetEndpoint()
    : null;
  const host = String(status?.host || mobileRunner?.studioHost || '127.0.0.1').trim() || '127.0.0.1';
  const port = Math.max(1, Math.min(65535, Number(status?.port || mobileRunner?.studioPort) || 48990));
  return { host, port };
}

function rewriteProxyLocation(loc = '') {
  const val = String(loc || '').trim();
  if (!val) return '';
  if (val.startsWith('/') && !val.startsWith(`${MOBILE_RUNNER_STUDIO_PREFIX}/`) && val !== MOBILE_RUNNER_STUDIO_PREFIX) {
    return `${MOBILE_RUNNER_STUDIO_PREFIX}${val}`;
  }
  return val;
}

function proxyStudioHttp(req, res, { host, port, subPath, search = '' }) {
  return new Promise((resolve) => {
    const targetPath = `${subPath || '/'}${search || ''}`;
    const headers = { ...req.headers };
    headers.host = `${host}:${port}`;
    delete headers['accept-encoding'];
    headers['x-forwarded-prefix'] = MOBILE_RUNNER_STUDIO_PREFIX;

    const proxyReq = http.request({
      hostname: host,
      port,
      method: req.method || 'GET',
      path: targetPath,
      headers,
      timeout: 15000
    }, (proxyRes) => {
      const outHeaders = { ...proxyRes.headers };
      if (outHeaders.location) {
        outHeaders.location = rewriteProxyLocation(outHeaders.location);
      }
      outHeaders['x-tunlink-proxy'] = 'mobile-runner-studio';
      outHeaders['cache-control'] = outHeaders['cache-control'] || 'no-store';
      try {
        res.writeHead(proxyRes.statusCode || 502, outHeaders);
        proxyRes.pipe(res);
      } catch {
        resolve();
      }
      proxyRes.on('end', resolve);
      proxyRes.on('error', resolve);
    });

    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('Upstream Studio timeout'));
    });

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        const payload = JSON.stringify({
          ok: false,
          code: 'STUDIO_OFFLINE',
          error: `Mobile Runner Studio chưa phản hồi (${host}:${port}): ${err?.message || err}`
        });
        res.writeHead(503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          'Cache-Control': 'no-store'
        });
        res.end(payload);
      }
      resolve();
    });

    if (req.method === 'GET' || req.method === 'HEAD') {
      proxyReq.end();
    } else if (typeof req.pipe === 'function') {
      req.pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  });
}

export async function handleMobileRunnerRoutes(req, res, ctx = {}) {
  if (ctx.phase && ctx.phase !== 'auth') return false;
  const pathname = String(ctx.pathname ?? '');
  if (!(pathname === MOBILE_RUNNER_API_PREFIX || pathname.startsWith(`${MOBILE_RUNNER_API_PREFIX}/`))) {
    return false;
  }

  const sendJson = typeof ctx.sendJson === 'function'
    ? ctx.sendJson
    : (r, st, data) => {
      const body = JSON.stringify(data);
      r.writeHead(st, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      r.end(body);
    };

  if (ctx.authenticated === false) {
    sendJson(res, 401, { ok: false, code: 'AUTH_REQUIRED', error: 'Yêu cầu đăng nhập TunLink để truy cập Mobile Runner.' });
    return true;
  }

  const mobileRunner = ctx.mobileRunner;
  if (!mobileRunner) {
    sendJson(res, 503, { ok: false, code: 'MOBILE_RUNNER_UNAVAILABLE', error: 'Mobile Runner adapter chưa được khởi tạo.' });
    return true;
  }

  const method = String(req.method || 'GET').toUpperCase();
  const url = ctx.url || new URL(req.url || pathname, 'http://127.0.0.1');

  // Reverse proxy Studio Web UI behind TunLink auth
  if (pathname === MOBILE_RUNNER_STUDIO_PREFIX || pathname.startsWith(`${MOBILE_RUNNER_STUDIO_PREFIX}/`)) {
    const rawSub = pathname.slice(MOBILE_RUNNER_STUDIO_PREFIX.length) || '/';
    const subPath = rawSub.startsWith('/') ? rawSub : `/${rawSub}`;
    const { host, port } = getUpstreamConfig(mobileRunner);
    await proxyStudioHttp(req, res, { host, port, subPath, search: url.search || '' });
    return true;
  }

  try {
    if (method === 'GET' && pathname === `${MOBILE_RUNNER_API_PREFIX}/status`) {
      const refresh = url.searchParams?.get('refresh') === '1';
      const out = await mobileRunner.getStatus({ refresh });
      sendJson(res, 200, out);
      return true;
    }
    if (method === 'GET' && pathname === `${MOBILE_RUNNER_API_PREFIX}/doctor`) {
      const out = await mobileRunner.checkDoctor();
      sendJson(res, 200, out);
      return true;
    }
    if (method === 'GET' && pathname === `${MOBILE_RUNNER_API_PREFIX}/devices`) {
      const out = await mobileRunner.listDevices();
      sendJson(res, 200, out);
      return true;
    }
    if (method === 'POST' && pathname === `${MOBILE_RUNNER_API_PREFIX}/start`) {
      const body = await (ctx.readJsonBody ? ctx.readJsonBody(req).catch(() => ({})) : Promise.resolve({}));
      const portNum = body && body.port !== undefined ? Number(body.port) : undefined;
      if (portNum !== undefined && (Number.isNaN(portNum) || portNum < 1 || portNum > 65535)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_PORT', error: 'Cổng port không hợp lệ (1-65535).' });
        return true;
      }
      const out = await mobileRunner.startStudio({
        port: portNum,
        requestedDevices: Array.isArray(body?.requestedDevices) ? body.requestedDevices : (body?.requestedDevices ? [body.requestedDevices] : undefined)
      });
      const statusCode = out.ok
        ? 200
        : (out.code === 'HOST_OVERLOADED' ? 429 : (out.code === 'BINARY_NOT_INSTALLED' ? 503 : 400));
      sendJson(res, statusCode, out);
      return true;
    }
    if (method === 'POST' && pathname === `${MOBILE_RUNNER_API_PREFIX}/stop`) {
      const body = await (ctx.readJsonBody ? ctx.readJsonBody(req).catch(() => ({})) : Promise.resolve({}));
      const out = await mobileRunner.stopStudio({ force: Boolean(body?.force) });
      sendJson(res, out.ok ? 200 : 400, out);
      return true;
    }
    if (method === 'POST' && pathname === `${MOBILE_RUNNER_API_PREFIX}/run`) {
      const body = await (ctx.readJsonBody ? ctx.readJsonBody(req).catch(() => ({})) : Promise.resolve({}));
      const scenarioPath = String(body?.scenarioPath || '').trim();
      if (!scenarioPath) {
        sendJson(res, 400, { ok: false, code: 'MISSING_SCENARIO_PATH', error: 'Thiếu tham số scenarioPath bắt buộc.' });
        return true;
      }
      const timeoutMs = body?.timeoutMs !== undefined ? Number(body.timeoutMs) : undefined;
      if (timeoutMs !== undefined && (Number.isNaN(timeoutMs) || timeoutMs < 0)) {
        sendJson(res, 400, { ok: false, code: 'INVALID_TIMEOUT', error: 'TimeoutMs không hợp lệ.' });
        return true;
      }
      const out = await mobileRunner.runScenario({
        scenarioPath,
        outDir: String(body?.outDir || ''),
        timeoutMs
      });
      sendJson(res, out.ok ? 200 : 400, out);
      return true;
    }
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err?.message || 'Lỗi Mobile Runner API.' });
    return true;
  }

  return false;
}

export async function handleMobileRunnerStudioUpgrade(req, socket, head, ctx = {}) {
  const {
    mobileRunner,
    authenticatePeer,
    getWebAuthContext,
    parsedUrl
  } = ctx;

  const pathname = parsedUrl?.pathname || String(req.url || '').split('?')[0];
  let peerOk = false;
  try {
    peerOk = Boolean(typeof authenticatePeer === 'function' && authenticatePeer(req));
  } catch {}
  let webOk = false;
  if (!peerOk) {
    try {
      webOk = Boolean(typeof getWebAuthContext === 'function' && getWebAuthContext(req, pathname)?.ok);
    } catch {}
  }
  if (!peerOk && !webOk) {
    rejectUpgrade(socket, 401, 'Unauthorized', 'TunLink auth required for Mobile Runner Studio.');
    return;
  }

  if (!mobileRunner) {
    rejectUpgrade(socket, 503, 'Service Unavailable', 'Mobile Runner adapter unavailable.');
    return;
  }

  const { host, port } = getUpstreamConfig(mobileRunner);
  const rawSub = pathname.startsWith(MOBILE_RUNNER_STUDIO_PREFIX)
    ? (pathname.slice(MOBILE_RUNNER_STUDIO_PREFIX.length) || '/')
    : '/';
  const subPath = `${rawSub.startsWith('/') ? rawSub : `/${rawSub}`}${parsedUrl?.search || ''}`;

  const upstream = net.connect(port, host);
  upstream.setTimeout(10000);

  upstream.once('connect', () => {
    upstream.setTimeout(0);
    const lines = [`${req.method || 'GET'} ${subPath} HTTP/${req.httpVersion || '1.1'}`];
    const rawHeaders = Array.isArray(req.rawHeaders) ? req.rawHeaders : [];
    let hasHost = false;
    for (let i = 0; i < rawHeaders.length; i += 2) {
      const k = rawHeaders[i];
      const v = rawHeaders[i + 1];
      if (/^host$/i.test(k)) {
        lines.push(`Host: ${host}:${port}`);
        hasHost = true;
      } else {
        lines.push(`${k}: ${v}`);
      }
    }
    if (!hasHost) lines.push(`Host: ${host}:${port}`);
    lines.push('', '');
    upstream.write(lines.join('\r\n'));
    if (head && head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });

  upstream.once('timeout', () => {
    rejectUpgrade(socket, 504, 'Gateway Timeout', 'Mobile Runner Studio WS timeout.');
    upstream.destroy();
  });

  upstream.once('error', () => {
    rejectUpgrade(socket, 502, 'Bad Gateway', 'Mobile Runner Studio WS offline.');
  });

  socket.once('error', () => {
    upstream.destroy();
  });
}
