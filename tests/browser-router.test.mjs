import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  isPrivateOrRestrictedIp,
  isTailscaleIp,
  isAllowedBindHost,
  validateExternalUrl,
  validateTestAppUrl,
  redactBrowserSensitiveData,
  detectEscalationReason,
  BrowserRouter
} from '../src/browser-router.mjs';
import { ObscuraAdapter } from '../src/browser-engines/obscura-adapter.mjs';
import { isSystemChromeProfileDir } from '../src/browser-engines/playwright-adapter.mjs';
import {
  MCP_BROWSER_TOOLS,
  handleMcpBrowserRpc,
  isAllowedMcpBrowserClientIp,
  startBrowserMcpServer,
  buildBrowserMcpClientConfigs
} from '../src/mcp-browser-service.mjs';
import { inferNodeCapabilities, pickBrowserNodeForCapability } from '../src/capability-routing.mjs';

const PUBLIC_DNS = async () => ['93.184.216.34'];

function makeMockObscura(impl, { available = true } = {}) {
  return {
    isAvailable: () => available,
    read: async (url, opts) => impl('read', url, opts),
    scrape: async (urls, opts) => impl('scrape', urls, opts)
  };
}

function makeMockPlaywright(impl, { available = true } = {}) {
  return {
    isAvailable: () => available,
    read: async (url, opts) => impl('read', url, opts),
    interact: async (opts) => impl('interact', opts),
    testApp: async (opts) => impl('test_app', opts)
  };
}

test('Routing: browser_read(auto) uses Obscura by default; scrape batches via Obscura; interact/test use Playwright', async () => {
  const calls = [];
  const obscura = makeMockObscura((op, target, opts) => {
    calls.push({ engine: 'obscura', op, target, opts });
    if (op === 'read') {
      return {
        ok: true,
        engine: 'obscura',
        url: target,
        title: 'Example Docs',
        markdown: '# Example Docs\n\nThis is a clean, readable documentation page with sufficient body content to stay on Obscura Tier 1 without escalating.',
        text: 'Example Docs This is a clean, readable documentation page with sufficient body content to stay on Obscura Tier 1 without escalating.',
        links: [{ text: 'Home', href: 'https://example.com/' }],
        statusCode: 200
      };
    }
    return {
      ok: true,
      engine: 'obscura',
      results: target.map((u) => ({ ok: true, engine: 'obscura', url: u, text: 'ok content '.repeat(10) }))
    };
  });
  const playwright = makeMockPlaywright((op, payload) => {
    calls.push({ engine: 'playwright', op, payload });
    if (op === 'interact') return { ok: true, engine: 'playwright', actions: [], extracted: { msg: 'hi' } };
    if (op === 'test_app') return { ok: true, engine: 'playwright', passed: 1, failed: 0, checks: [{ type: 'status', passed: true }], screenshotBase64: 'AAAA' };
    return { ok: true, engine: 'playwright', url: payload };
  });

  const router = new BrowserRouter({
    config: { testAppAllowlist: ['http://127.0.0.1:48788'] },
    obscuraAdapter: obscura,
    playwrightAdapter: playwright,
    resolveDnsFn: PUBLIC_DNS,
    logger: () => {}
  });

  const readRes = await router.browserRead({ url: 'https://example.com/docs', engine: 'auto' });
  assert.equal(readRes.ok, true);
  assert.equal(readRes.routing.selectedEngine, 'obscura');
  assert.equal(readRes.routing.escalated, false);

  const scrapeRes = await router.browserScrape({ urls: ['https://example.com/1', 'https://example.com/2'], concurrency: 4 });
  assert.equal(scrapeRes.ok, true);
  assert.equal(scrapeRes.succeeded, 2);
  assert.equal(scrapeRes.routing.selectedEngine, 'obscura');

  const interactRes = await router.browserInteract({ task_url: 'https://example.com/app', actions: [{ type: 'click', selector: '#go' }] });
  assert.equal(interactRes.ok, true);
  assert.equal(interactRes.routing.selectedEngine, 'playwright');
  assert.equal(interactRes.routing.session, 'persistent');

  const testRes = await router.browserTestApp({ target_url: 'http://127.0.0.1:48788/', checks: [{ type: 'status', expected: 200 }] });
  assert.equal(testRes.ok, true);
  assert.equal(testRes.routing.selectedEngine, 'playwright');
  assert.equal(testRes.screenshotBase64, 'AAAA');

  assert.equal(calls.filter((c) => c.engine === 'obscura').length, 2);
  assert.equal(calls.filter((c) => c.engine === 'playwright').length, 2);
});

test('Auto-escalation: Obscura escalates to Playwright on login wall, CAPTCHA, blank SPA, and iframe/fidelity error', async () => {
  const cases = [
    { name: 'login_wall', res: { ok: true, statusCode: 401, text: 'Please sign in to continue' }, expect: 'login_wall' },
    { name: 'captcha', res: { ok: true, statusCode: 200, text: 'Just a moment... Cloudflare verify you are human' }, expect: 'captcha_or_bot_wall' },
    { name: 'blank_spa', res: { ok: true, statusCode: 200, text: 'Loading', rawHtml: '<div id="root"></div>'.repeat(20) }, expect: 'blank_spa' },
    { name: 'iframe_err', res: { ok: true, statusCode: 200, text: 'WebGL is not supported in this browser. '.repeat(4) }, expect: 'iframe_or_fidelity_error' }
  ];

  for (const tc of cases) {
    assert.equal(detectEscalationReason(tc.res), tc.expect, `detectEscalationReason failed for ${tc.name}`);
    const logs = [];
    const router = new BrowserRouter({
      obscuraAdapter: makeMockObscura(() => tc.res),
      playwrightAdapter: makeMockPlaywright((op, url) => ({
        ok: true,
        engine: 'playwright',
        url,
        title: 'Escalated',
        text: 'Rendered by real Chromium successfully.'
      })),
      resolveDnsFn: PUBLIC_DNS,
      logger: (e) => logs.push(e)
    });

    const out = await router.browserRead({ url: 'https://example.com/app', engine: 'auto' });
    assert.equal(out.ok, true);
    assert.equal(out.routing.selectedEngine, 'playwright');
    assert.equal(out.routing.escalated, true);
    assert.equal(out.routing.escalationReason, tc.expect);
    assert.ok(logs.some((l) => l.event === 'browser_escalate' && l.reason === tc.expect));

    // engine="obscura" must NOT escalate
    const forced = await router.browserRead({ url: 'https://example.com/app', engine: 'obscura' });
    assert.equal(forced.routing.selectedEngine, 'obscura');
    assert.equal(forced.routing.escalated, false);
  }
});

test('SSRF & private-network blocking on external read/scrape and Obscura flags', async () => {
  const blockedUrls = [
    'http://127.0.0.1:48788/',
    'http://localhost:3000/',
    'http://10.0.0.1/admin',
    'http://172.16.0.5/',
    'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.1.2:48788/',
    'http://[::1]:8080/',
    'file:///etc/passwd',
    'javascript:alert(1)'
  ];

  for (const url of blockedUrls) {
    const v = await validateExternalUrl(url, { resolveDnsFn: PUBLIC_DNS });
    assert.equal(v.ok, false, `Expected blocked URL: ${url}`);
    assert.equal(v.code, 'SSRF_BLOCKED');
  }

  // DNS rebinding to private IP
  const rebind = await validateExternalUrl('https://evil.example.com/', { resolveDnsFn: async () => ['10.20.30.40'] });
  assert.equal(rebind.ok, false);
  assert.equal(rebind.code, 'SSRF_BLOCKED');

  // Public URL passes
  const okUrl = await validateExternalUrl('https://example.com/', { resolveDnsFn: PUBLIC_DNS });
  assert.equal(okUrl.ok, true);

  // ObscuraAdapter never passes --allow-private-network or --storage-dir
  let capturedArgs = [];
  const adapter = new ObscuraAdapter({
    binPath: '/fake/obscura',
    stealth: true,
    execFileFn: async (_bin, args) => {
      capturedArgs = args;
      return { stdout: '# Hello\n\nPublic content loaded safely.' };
    }
  });
  const res = await adapter.read('https://example.com/', { renderJs: true });
  assert.equal(res.ok, true);
  assert.ok(capturedArgs.includes('--stealth'));
  assert.ok(!capturedArgs.some((a) => a.includes('allow-private-network')));
  assert.ok(!capturedArgs.some((a) => a.includes('storage-dir')));

  // browserScrape filters blocked URLs without calling Obscura for them
  let scrapedUrls = [];
  const router = new BrowserRouter({
    obscuraAdapter: makeMockObscura((op, urls) => {
      scrapedUrls = urls;
      return { ok: true, results: urls.map((u) => ({ ok: true, url: u, engine: 'obscura' })) };
    }),
    playwrightAdapter: makeMockPlaywright(() => ({ ok: true })),
    resolveDnsFn: PUBLIC_DNS,
    logger: () => {}
  });
  const scrapeOut = await router.browserScrape({
    urls: ['http://127.0.0.1:48788', 'https://example.com/ok', 'http://100.64.5.6:8080']
  });
  assert.deepEqual(scrapedUrls, ['https://example.com/ok']);
  assert.equal(scrapeOut.results[0].code, 'SSRF_BLOCKED');
  assert.equal(scrapeOut.results[1].ok, true);
  assert.equal(scrapeOut.results[2].code, 'SSRF_BLOCKED');
});

test('browser_test_app enforces explicit allowlist for localhost and Tailscale 100.x.y.z', () => {
  const allowlist = ['http://127.0.0.1:48788', 'http://localhost:3000', 'http://100.100.10.5:*'];
  assert.equal(validateTestAppUrl('http://127.0.0.1:48788/api/health', { allowlist }).ok, true);
  assert.equal(validateTestAppUrl('http://localhost:3000/login', { allowlist }).ok, true);
  assert.equal(validateTestAppUrl('http://100.100.10.5:8080/app', { allowlist }).ok, true);

  assert.equal(validateTestAppUrl('http://127.0.0.1:9999/', { allowlist }).ok, false);
  assert.equal(validateTestAppUrl('http://100.64.0.99:3000/', { allowlist }).ok, false);
  assert.equal(validateTestAppUrl('https://evil.example.com/', { allowlist }).ok, false);
  assert.equal(validateTestAppUrl('http://127.0.0.1:48788/', { allowlist: [] }).ok, false);
});

test('Bind host guard, client IP scope, profile isolation, and secret redaction', async () => {
  assert.equal(isAllowedBindHost('0.0.0.0'), false);
  assert.equal(isAllowedBindHost('::'), false);
  assert.equal(isAllowedBindHost('192.168.1.50'), false);
  assert.equal(isAllowedBindHost('8.8.8.8'), false);
  assert.equal(isAllowedBindHost('127.0.0.1'), true);
  assert.equal(isAllowedBindHost('::1'), true);
  assert.equal(isAllowedBindHost('localhost'), true);
  assert.equal(isAllowedBindHost('100.100.10.5'), true);
  assert.equal(isTailscaleIp('100.64.0.1'), true);
  assert.equal(isTailscaleIp('100.127.255.254'), true);
  assert.equal(isTailscaleIp('100.63.0.1'), false);
  assert.equal(isPrivateOrRestrictedIp('100.64.0.1'), true);

  await assert.rejects(() => startBrowserMcpServer({ bindHost: '0.0.0.0', port: 0 }), /never 0\.0\.0\.0/i);
  await assert.rejects(() => startBrowserMcpServer({ bindHost: '::', port: 0 }), /never 0\.0\.0\.0/i);

  assert.equal(isAllowedMcpBrowserClientIp('127.0.0.1'), true);
  assert.equal(isAllowedMcpBrowserClientIp('::ffff:127.0.0.1'), true);
  assert.equal(isAllowedMcpBrowserClientIp('100.100.10.5'), true);
  assert.equal(isAllowedMcpBrowserClientIp('::ffff:100.80.1.2'), true);
  assert.equal(isAllowedMcpBrowserClientIp('192.168.1.10'), false);
  assert.equal(isAllowedMcpBrowserClientIp('203.0.113.5'), false);

  assert.equal(isSystemChromeProfileDir(path.join(os.homedir(), '.config', 'google-chrome')), true);
  assert.equal(isSystemChromeProfileDir(path.join(os.homedir(), '.tunlink', 'browser-profile')), false);

  const redacted = redactBrowserSensitiveData({
    headers: { Authorization: 'Bearer super-secret-jwt-token', Cookie: 'sid=abc123', 'Set-Cookie': 'auth=xyz' },
    action: { type: 'fill', selector: 'input[type="password"]', value: 'my-secret-pass' },
    note: 'token was Bearer abcdef1234567890 and sessionid=secretval'
  });
  assert.equal(redacted.headers.Authorization, '[REDACTED]');
  assert.equal(redacted.headers.Cookie, '[REDACTED]');
  assert.equal(redacted.headers['Set-Cookie'], '[REDACTED]');
  assert.equal(redacted.action.value, '[REDACTED]');
  assert.ok(!redacted.note.includes('abcdef1234567890'));
  assert.ok(!redacted.note.includes('secretval'));

  const cfg = buildBrowserMcpClientConfigs({ bindHost: '0.0.0.0', port: 48791, tailscaleIp: '100.88.1.2' });
  assert.equal(cfg.endpoint, 'http://127.0.0.1:48791/mcp/browser');
  assert.equal(cfg.tailscaleEndpoint, 'http://100.88.1.2:48791/mcp/browser');
});

test('Capability advertising & Swarm forwarding for browser:obscura-only nodes', async () => {
  const lowRamNode = {
    nodeId: 'node-laptop',
    nodeName: 'LowRAM-Laptop',
    online: true,
    platform: 'linux',
    ramGb: 8,
    browserBackends: {
      obscura: { available: true },
      cdpChromium: { available: false },
      playwrightPython: { available: false }
    }
  };
  const capableNode = {
    nodeId: 'node-pc',
    nodeName: 'Desktop-3080',
    online: true,
    platform: 'linux',
    ramGb: 64,
    browserBackends: {
      obscura: { available: true },
      cdpChromium: { available: true },
      playwrightPython: { available: false }
    }
  };

  const lowCaps = inferNodeCapabilities(lowRamNode).capabilities;
  assert.ok(lowCaps.includes('browser:obscura'));
  assert.ok(!lowCaps.includes('browser:playwright'));

  const fullCaps = inferNodeCapabilities(capableNode).capabilities;
  assert.ok(fullCaps.includes('browser:obscura'));
  assert.ok(fullCaps.includes('browser:playwright'));

  const picked = pickBrowserNodeForCapability([lowRamNode, capableNode], 'browser:playwright');
  assert.equal(picked?.nodeId, 'node-pc');

  // Local Obscura-only router forwards browser_interact to Swarm peer with browser:playwright
  let forwardedTo = null;
  const router = new BrowserRouter({
    localNodeId: 'node-laptop',
    obscuraAdapter: makeMockObscura(() => ({ ok: true, text: 'ok '.repeat(50) }), { available: true }),
    playwrightAdapter: makeMockPlaywright(() => ({ ok: false }), { available: false }),
    resolveDnsFn: PUBLIC_DNS,
    getSwarmNodesFn: async () => [lowRamNode, capableNode],
    remoteExecutorFn: async ({ node, action }) => {
      forwardedTo = { nodeId: node.nodeId, action };
      return { ok: true, engine: 'playwright', extracted: { done: true } };
    },
    logger: () => {}
  });

  const res = await router.browserInteract({ task_url: 'https://example.com/', actions: [] });
  assert.equal(res.ok, true);
  assert.deepEqual(forwardedTo, { nodeId: 'node-pc', action: 'interact' });
  assert.equal(res.routing.remote, true);
  assert.equal(res.routing.executedOnNode, 'node-pc');
});

test('MCP browser JSON-RPC contract exposes exactly 4 tools and dispatches calls', async () => {
  assert.deepEqual(
    MCP_BROWSER_TOOLS.map((t) => t.name),
    ['browser_read', 'browser_scrape', 'browser_interact', 'browser_test_app']
  );

  const router = new BrowserRouter({
    config: { testAppAllowlist: ['http://127.0.0.1:48788'] },
    obscuraAdapter: makeMockObscura((op, target) => op === 'read'
      ? { ok: true, engine: 'obscura', url: target, text: 'Clean public page content from Obscura engine. '.repeat(4), statusCode: 200 }
      : { ok: true, engine: 'obscura', results: target.map((u) => ({ ok: true, url: u })) }),
    playwrightAdapter: makeMockPlaywright((op) => ({ ok: true, engine: 'playwright', op, passed: 1, failed: 0 })),
    resolveDnsFn: PUBLIC_DNS,
    logger: () => {}
  });

  const init = await handleMcpBrowserRpc({ body: { jsonrpc: '2.0', id: 1, method: 'initialize' }, router, appVersion: '5.25.207' });
  assert.equal(init.result.serverInfo.name, 'tunlink-mcp-browser');

  const list = await handleMcpBrowserRpc({ body: { jsonrpc: '2.0', id: 2, method: 'tools/list' }, router });
  assert.equal(list.result.tools.length, 4);

  const call = await handleMcpBrowserRpc({
    body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'browser_read', arguments: { url: 'https://example.com/' } } },
    router
  });
  assert.equal(call.result.isError, false);
  assert.equal(call.result.structuredContent.routing.selectedEngine, 'obscura');

  const unknown = await handleMcpBrowserRpc({
    body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    router
  });
  assert.equal(unknown.error.code, -32601);
});
