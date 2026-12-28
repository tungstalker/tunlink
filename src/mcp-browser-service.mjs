import http from 'node:http';
import { isAllowedBindHost, isLoopbackIp, isTailscaleIp, redactBrowserSensitiveData } from './browser-router.mjs';

export const MCP_BROWSER_TOOLS = Object.freeze([
  {
    name: 'browser_read',
    description: 'Read a public URL and extract clean text, markdown, and links. Defaults to lightweight Obscura (Tier 1) and auto-escalates to Playwright/Chromium (Tier 2) on login walls, CAPTCHAs, blank SPAs, or iframe/fidelity errors.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http/https URL to read.' },
        engine: {
          type: 'string',
          enum: ['auto', 'obscura', 'playwright'],
          default: 'auto',
          description: 'Engine selection. "auto" starts on Obscura and escalates to Playwright when needed.'
        },
        render_js: {
          type: 'boolean',
          default: true,
          description: 'Enable JS rendering when extracting content.'
        }
      },
      required: ['url']
    }
  },
  {
    name: 'browser_scrape',
    description: 'Batch read multiple public URLs in parallel via Tier 1 Obscura (zero-state, --stealth, private network blocked).',
    inputSchema: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of public http/https URLs to scrape.'
        },
        concurrency: {
          type: 'integer',
          minimum: 1,
          maximum: 12,
          default: 4,
          description: 'Maximum concurrent Obscura workers (1-12).'
        }
      },
      required: ['urls']
    }
  },
  {
    name: 'browser_interact',
    description: 'Execute interactive multi-step browser workflows via Tier 2 Playwright/Chromium using the isolated persistent profile (~/.tunlink/browser-profile) and optional headed=true manual takeover for 2FA/CAPTCHA/OAuth.',
    inputSchema: {
      type: 'object',
      properties: {
        task_url: { type: 'string', description: 'Target URL for the interactive session.' },
        actions: {
          type: 'array',
          description: 'Ordered list of actions ({ type: "click"|"fill"|"select"|"wait"|"wait_for_selector"|"wait_for_url"|"wait_for_user"|"press"|"scroll"|"extract"|"screenshot", selector?, value?, key?, ms?, timeoutMs?, name?, deltaY? }).',
          items: { type: 'object' }
        },
        session: {
          type: 'string',
          enum: ['persistent', 'ephemeral'],
          default: 'persistent',
          description: 'Use persistent (~/.tunlink/browser-profile) or isolated ephemeral profile.'
        },
        headed: {
          type: 'boolean',
          default: false,
          description: 'Launch visible browser window for manual takeover (2FA/CAPTCHA/OAuth).'
        }
      },
      required: ['task_url']
    }
  },
  {
    name: 'browser_test_app',
    description: 'Run real Chromium E2E/UI verification checks and screenshot capture against an explicitly allowlisted app URL (local dev, Tailscale 100.x.y.z, or staging).',
    inputSchema: {
      type: 'object',
      properties: {
        target_url: { type: 'string', description: 'Allowlisted app URL to test.' },
        checks: {
          type: 'array',
          description: 'Verification checks ({ type: "status"|"selector_visible"|"text_contains"|"title_contains"|"no_console_errors"|"js_assert", selector?, text?, expected?, expression? }).',
          items: { type: 'object' }
        },
        capture_screenshot: {
          type: 'boolean',
          default: true,
          description: 'Capture a PNG screenshot of the tested page.'
        }
      },
      required: ['target_url']
    }
  }
]);

function formatResult(payload, isError = false) {
  const safe = redactBrowserSensitiveData(payload);
  return {
    content: [{ type: 'text', text: JSON.stringify(safe, null, 2) }],
    structuredContent: safe,
    isError: Boolean(isError)
  };
}

export function isAllowedMcpBrowserClientIp(ip = '') {
  const clean = String(ip || '').trim();
  if (!clean) return false;
  return isLoopbackIp(clean) || isTailscaleIp(clean);
}

export async function handleMcpBrowserRpc({ body = {}, router = null, appVersion = '5.25.207' } = {}) {
  const id = body?.id ?? null;
  const method = String(body?.method || '').trim();
  const params = body?.params && typeof body.params === 'object' ? body.params : {};

  if (!method) {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid MCP request: missing method.' } };
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'tunlink-mcp-browser', version: String(appVersion) }
      }
    };
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_BROWSER_TOOLS } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '').trim();
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (!router) {
      return { jsonrpc: '2.0', id, result: formatResult({ ok: false, code: 'ROUTER_UNAVAILABLE', error: 'BrowserRouter is not initialized.' }, true) };
    }
    try {
      let out;
      if (toolName === 'browser_read') {
        out = await router.browserRead(args);
      } else if (toolName === 'browser_scrape') {
        out = await router.browserScrape(args);
      } else if (toolName === 'browser_interact') {
        out = await router.browserInteract(args);
      } else if (toolName === 'browser_test_app') {
        out = await router.browserTestApp(args);
      } else {
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown MCP browser tool: ${toolName}` } };
      }
      return { jsonrpc: '2.0', id, result: formatResult(out, out?.ok === false) };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: formatResult({ ok: false, code: err?.code || 'BROWSER_ERROR', error: err?.message || String(err) }, true)
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported MCP method: ${method}` } };
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export async function startBrowserMcpServer({
  bindHost = '127.0.0.1',
  port = 48791,
  router = null,
  authFn = null,
  appVersion = '5.25.207'
} = {}) {
  if (!isAllowedBindHost(bindHost)) {
    throw new Error('Browser MCP endpoint must bind strictly to 127.0.0.1 or Tailscale 100.x.y.z, never 0.0.0.0');
  }

  const server = http.createServer(async (req, res) => {
    const clientIp = req.socket?.remoteAddress || '';
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || `${bindHost}:${port}`}`);
    const pathname = urlObj.pathname;

    if (pathname !== '/mcp/browser' && pathname !== '/mcp/browser/') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
    }

    if (!isAllowedMcpBrowserClientIp(clientIp)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, code: 'FORBIDDEN_BIND_SCOPE', error: 'Browser MCP allows only loopback or Tailscale 100.x.y.z clients.' }));
    }

    if (typeof authFn === 'function') {
      const auth = await authFn(req, clientIp);
      if (!auth?.ok) {
        res.writeHead(auth?.status || 401, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, code: 'UNAUTHORIZED', error: auth?.error || 'Unauthorized' }));
      }
    }

    if (req.method === 'GET') {
      const wantsSse = String(req.headers.accept || '').toLowerCase().includes('text/event-stream');
      if (wantsSse) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          Connection: 'keep-alive',
          'Cache-Control': 'no-store'
        });
        res.write('event: endpoint\ndata: /mcp/browser\n\n');
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25_000);
        ping.unref?.();
        req.on('close', () => clearInterval(ping));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({
        ok: true,
        protocolVersion: '2024-11-05',
        server: { name: 'tunlink-mcp-browser', version: String(appVersion) },
        capabilities: router ? router.getCapabilities() : [],
        tools: MCP_BROWSER_TOOLS
      }));
    }

    if (req.method === 'POST') {
      let body = {};
      try {
        body = await readBody(req);
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: `Invalid JSON: ${err.message}` } }));
      }
      const rpc = await handleMcpBrowserRpc({ body, router, appVersion });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(rpc));
    }

    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bindHost, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  return {
    server,
    bindHost,
    port: typeof addr === 'object' && addr ? addr.port : port,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

export function buildBrowserMcpClientConfigs({ bindHost = '127.0.0.1', port = 48791, tailscaleIp = '' } = {}) {
  const safeHost = isAllowedBindHost(bindHost) ? bindHost : '127.0.0.1';
  const endpoint = `http://${safeHost}:${port}/mcp/browser`;
  const tsEndpoint = tailscaleIp && isTailscaleIp(tailscaleIp) ? `http://${tailscaleIp}:${port}/mcp/browser` : '';
  const tokenPlaceholder = '<YOUR_TUNLINK_API_KEY>';
  return {
    endpoint,
    tailscaleEndpoint: tsEndpoint,
    antigravity: {
      mcpServers: {
        'tunlink-browser': { url: tsEndpoint || endpoint, headers: { Authorization: `Bearer ${tokenPlaceholder}` } }
      }
    },
    opencode: {
      mcp: {
        'tunlink-browser': { type: 'remote', url: tsEndpoint || endpoint, enabled: true, headers: { Authorization: `Bearer ${tokenPlaceholder}` } }
      }
    },
    hermes: {
      mcp_servers: {
        'tunlink-browser': { url: tsEndpoint || endpoint, transport: 'streamable-http', headers: { Authorization: `Bearer ${tokenPlaceholder}` } }
      }
    }
  };
}
