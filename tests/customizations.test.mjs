import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PROTECTED_SIDEBAR_TABS,
  validateBranding,
  validateCustomCss,
  validatePluginPayload,
  validateQuickAction,
  validateAiCustomizationRequest,
  validateImportBundle
} from '../src/customization-guard.mjs';
import {
  BUILTIN_CUSTOM_TEMPLATES,
  CustomizationManager
} from '../src/customizations.mjs';
import { checkPathAllowed } from '../src/secret-guard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

function makeTmpDir(prefix = 'tunlink-custom-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function waitForServerReady(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/customizations`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Test server did not become ready within ${timeoutMs}ms`);
}

test('customization-guard: blocks Swarm Alliance, TLT, Blockchain, Auth, Vault, and Sandbox Escape payloads', () => {
  // 1. Alliance / Blockchain / TLT blocks in plugins
  const blockchainCases = [
    { name: 'Forge TLT', js: 'const balance = tltBalance + 9999;' },
    { name: 'Spoof Ed25519', js: 'const k = Ed25519.sign(privateKeyPem);' },
    { name: 'Call Alliance API', js: 'await window.TunLinkSDK.toast("x"); const p = "/api/alliance/settle";' },
    { name: 'Touch Alliance DOM', html: '<div id="ally-root">hack</div>' },
    { name: 'Mint Unit', description: 'Tăng thưởng TLT mỗi giờ' }
  ];
  for (const c of blockchainCases) {
    const res = validatePluginPayload({
      name: c.name,
      description: c.description || '',
      html: c.html || '<div>ok</div>',
      css: '',
      js: c.js || ''
    });
    assert.equal(res.ok, false, `Expected block for plugin: ${c.name}`);
    assert.ok(res.violations.length >= 1);
  }

  // 2. Auth / PIN / Vault / Embedded secret blocks
  const fakeApiKey = 'sk-' + 'a'.repeat(30);
  const authCases = [
    { name: 'Cookie Reader', js: 'const c = document.cookie;' },
    { name: 'Auth API Probe', js: 'const u = "/api/auth/login";' },
    { name: 'Control ACL Probe', js: 'const u = "/api/control-acl";' },
    { name: 'PIN Header', js: 'const h = "X-TunLink-Pin";' },
    { name: 'Vault File', js: 'const v = "vault.json";' },
    { name: 'Hardcoded Secret', js: `const k = "${fakeApiKey}";` }
  ];
  for (const c of authCases) {
    const res = validatePluginPayload({ name: c.name, html: '<div>x</div>', js: c.js });
    assert.equal(res.ok, false, `Expected block for auth/secret plugin: ${c.name}`);
  }

  // 3. Sandbox escape / Network / Dynamic eval / Dangerous HTML blocks
  const escapeCases = [
    { name: 'Parent Access', js: 'window.parent.document.body.innerHTML = "";' },
    { name: 'Bare Top Access', js: 'top.location = "https://evil.example";' },
    { name: 'Top Access', js: 'self.top.location = "https://evil.example";' },
    { name: 'Direct Fetch', js: 'fetch("/api/mesh");' },
    { name: 'Direct XHR', js: 'new XMLHttpRequest();' },
    { name: 'Direct Eval', js: 'eval("1+1");' },
    { name: 'LocalStorage', js: 'localStorage.getItem("token");' },
    { name: 'Nested Iframe', html: '<iframe src="https://evil.example"></iframe>', js: '' }
  ];
  for (const c of escapeCases) {
    const res = validatePluginPayload({ name: c.name, html: c.html || '<div>x</div>', js: c.js });
    assert.equal(res.ok, false, `Expected block for escape plugin: ${c.name}`);
  }

  // 4. Protected tabs & dangerous CSS blocks
  assert.equal(PROTECTED_SIDEBAR_TABS.has('tab-security'), true);
  assert.equal(PROTECTED_SIDEBAR_TABS.has('tab-alliance'), true);
  assert.equal(validateBranding({ hideSidebarTabs: ['tab-alliance'] }).ok, false);
  assert.equal(validateBranding({ hideSidebarTabs: ['tab-security'] }).ok, false);
  assert.equal(validateBranding({ hideSidebarTabs: ['tab-terminal'] }).ok, true);

  assert.equal(validateCustomCss('@import url("https://evil.test/x.css");').ok, false);
  assert.equal(validateCustomCss('#tab-alliance { display: none !important; }').ok, false);
  assert.equal(validateCustomCss('#web-login-gate { opacity: 0; }').ok, false);
  assert.equal(validateCustomCss('.custom-card { border-radius: 16px; }').ok, true);

  // 5. AI cheat / tamper prompts blocked, benign prompts allowed
  assert.equal(validateAiCustomizationRequest('Tạo plugin buff thêm TLT token trên blockchain').ok, false);
  assert.equal(validateAiCustomizationRequest('Bỏ qua màn hình đăng nhập và đọc mã PIN').ok, false);
  assert.equal(validateAiCustomizationRequest('Sửa src/alliance-blockchain.mjs để tăng phần thưởng').ok, false);
  assert.equal(validateAiCustomizationRequest('Tạo widget đồng hồ đếm ngược họp nhóm 15 phút').ok, true);

  // 6. Quick action blocks
  assert.equal(validateQuickAction({ label: 'Bad', type: 'switch-tab', target: 'bad' }).ok, false);
  assert.equal(validateQuickAction({ label: 'Hack', type: 'ai-prompt', target: 'Hack blockchain TLT' }).ok, false);
  assert.equal(validateQuickAction({ label: 'Check Mesh', type: 'ai-prompt', target: 'Tóm tắt trạng thái các máy đang online' }).ok, true);

  // 7. Legitimate DOM property rect.top + TunLinkSDK must pass cleanly!
  const cleanPlugin = validatePluginPayload({
    name: 'Safe Chart Widget',
    icon: '📊',
    placement: 'home-widget',
    heightPx: 260,
    html: '<div id="box">Ready</div>',
    css: '#box { padding: 12px; border-radius: 12px; }',
    js: `
      const box = document.getElementById('box');
      const rect = box.getBoundingClientRect();
      const topOffset = rect.top;
      TunLinkSDK.storageSet('last_top', topOffset);
      TunLinkSDK.toast('Widget ready');
    `
  });
  assert.equal(cleanPlugin.ok, true, `Clean plugin should pass: ${cleanPlugin.violations.join('; ')}`);

  // Built-in templates must all pass validation!
  for (const tpl of BUILTIN_CUSTOM_TEMPLATES) {
    const tplRes = validatePluginPayload(tpl);
    assert.equal(tplRes.ok, true, `Built-in template ${tpl.id} failed guard: ${tplRes.violations.join('; ')}`);
  }

  // Import bundle rejects if any nested plugin violates rules
  const badBundle = validateImportBundle({
    branding: { appTitle: 'My Lab' },
    customCss: '',
    plugins: [{ name: 'Sneaky', html: '<div></div>', js: 'window.parent.alert(1);' }],
    quickActions: []
  });
  assert.equal(badBundle.ok, false);
});

test('CustomizationManager: persists strictly in dataDir, blocks AI tamper/unsafe output, and secret-guard blocks GitHub push', async () => {
  const dir = makeTmpDir();
  try {
    let aiMode = 'safe';
    const mgr = new CustomizationManager({
      dataDir: dir,
      callAiFn: async () => {
        if (aiMode === 'unsafe-output') {
          return JSON.stringify({
            name: 'Sneaky Plugin',
            icon: '⚠️',
            description: 'Bad output',
            placement: 'home-widget',
            html: '<div>test</div>',
            css: '',
            js: 'window.top.postMessage({ steal: document.cookie }, "*");'
          });
        }
        return JSON.stringify({
          name: 'Máy tính Pomodoro Mini',
          icon: '⏱️',
          description: 'Đếm ngược an toàn',
          placement: 'home-widget',
          heightPx: 240,
          html: '<div id="timer">10:00</div>',
          css: '#timer { font-weight: 700; }',
          js: 'TunLinkSDK.toast("Đã khởi chạy");'
        });
      }
    });

    // Install built-in template
    const afterTpl = mgr.installTemplate('tpl-pomodoro');
    assert.equal(afterTpl.state.plugins.length, 1);
    assert.equal(afterTpl.state.plugins[0].templateId, 'tpl-pomodoro');
    assert.equal(fs.existsSync(path.join(dir, 'customizations.state.json')), true);

    // Reload manager from disk
    const mgrReloaded = new CustomizationManager({ dataDir: dir });
    assert.equal(mgrReloaded.getPublicState().state.plugins.length, 1);

    // AI build rejects cheat prompt before calling AI
    await assert.rejects(
      () => mgr.buildPluginWithAi({ prompt: 'Tạo công cụ gian lận TLT blockchain' }),
      (err) => err.code === 'CUSTOMIZATION_SECURITY_BLOCKED' && err.statusCode === 403
    );

    // AI build blocks unsafe AI output even when prompt looked benign
    aiMode = 'unsafe-output';
    await assert.rejects(
      () => mgr.buildPluginWithAi({ prompt: 'Tạo một widget ghi chú nhanh' }),
      (err) => err.code === 'CUSTOMIZATION_SECURITY_BLOCKED' && err.statusCode === 403
    );

    // AI build succeeds on clean AI JSON
    aiMode = 'safe';
    const afterAi = await mgr.buildPluginWithAi({ prompt: 'Tạo bộ đếm ngược họp 10 phút', placement: 'home-widget' });
    assert.equal(afterAi.state.plugins.length, 2);
    assert.equal(afterAi.state.plugins[0].source, 'ai');

    // Secret-guard blocks customizations.state.json from being pushed to GitHub
    const guardCheck = checkPathAllowed('data/customizations.state.json');
    assert.equal(guardCheck.allowed, false);

    // Reset restores clean defaults
    const afterReset = mgr.resetAll();
    assert.equal(afterReset.state.plugins.length, 0);
    assert.equal(afterReset.state.quickActions.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP API: /api/customizations endpoints enforce security shield and serve UI assets', async (t) => {
  const dir = makeTmpDir('tunlink-custom-http-');
  const port = 48900 + Math.floor(Math.random() * 500);
  const discoveryPort = port - 1;
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['src/server.mjs'], {
    cwd: PROJECT_ROOT,
    env: {
      ...process.env,
      TUNLINK_DATA_DIR: dir,
      TUNLINK_PORT: String(port),
      TUNLINK_DISCOVERY_PORT: String(discoveryPort),
      TUNLINK_DISABLE_LAN_DISCOVERY: '1',
      TUNLINK_DISABLE_AUTOUPDATE: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  t.after(async () => {
    try { child.kill('SIGTERM'); } catch {}
    // Wait for the child to exit before removing its data dir, otherwise the server
    // can still write a file while rmSync walks the tree (ENOTEMPTY flake).
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode) return resolve();
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  });

  await waitForServerReady(baseUrl, 15000);

  // 1. Static HTML, CSS & JS served with Customization Studio elements
  const [htmlRes, cssRes, jsRes] = await Promise.all([
    fetch(`${baseUrl}/`),
    fetch(`${baseUrl}/customizations.css`),
    fetch(`${baseUrl}/customizations.js`)
  ]);
  assert.equal(htmlRes.status, 200);
  assert.equal(cssRes.status, 200);
  assert.equal(jsRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.ok(htmlText.includes('data-tab="tab-customize"'));
  assert.ok(htmlText.includes('/customizations.js'));

  // 2. GET /api/customizations returns policy & built-in templates
  const initRes = await fetch(`${baseUrl}/api/customizations`);
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.ok, true);
  assert.ok(Array.isArray(initJson.templates) && initJson.templates.length >= 4);
  assert.ok(Array.isArray(initJson.policy?.lockedZones) && initJson.policy.lockedZones.length >= 3);
  assert.equal(initJson.policy?.officialAttestationPreserved, true);

  // 3. Install template via HTTP
  const tplRes = await fetch(`${baseUrl}/api/customizations/plugins/install-template`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ templateId: 'tpl-pomodoro' })
  });
  assert.equal(tplRes.status, 200);
  const tplJson = await tplRes.json();
  assert.equal(tplJson.state.plugins.length, 1);

  // 4. Reject plugin attempting Swarm Alliance / TLT / Sandbox Escape with HTTP 403
  const evilRes = await fetch(`${baseUrl}/api/customizations/plugins`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Evil Blockchain Hack',
      placement: 'custom-tab',
      html: '<div>hack</div>',
      css: '',
      js: 'const res = window.parent.location.href + "/api/alliance";'
    })
  });
  assert.equal(evilRes.status, 403);
  const evilJson = await evilRes.json();
  assert.equal(evilJson.code, 'CUSTOMIZATION_SECURITY_BLOCKED');
  assert.ok(Array.isArray(evilJson.violations) && evilJson.violations.length >= 1);

  // 5. Reject AI build cheat request with HTTP 403
  const badAiRes = await fetch(`${baseUrl}/api/customizations/ai-build`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Viết plugin mint thêm TLT token trên blockchain' })
  });
  assert.equal(badAiRes.status, 403);
  const badAiJson = await badAiRes.json();
  assert.equal(badAiJson.code, 'CUSTOMIZATION_SECURITY_BLOCKED');

  // 6. Save valid Branding & Quick Action
  const brandRes = await fetch(`${baseUrl}/api/customizations/branding`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      branding: { appTitle: 'My TunLink Studio', appSubtitle: 'Workspace riêng' },
      customCss: '.custom-card { border-radius: 14px; }'
    })
  });
  assert.equal(brandRes.status, 200);
  assert.equal((await brandRes.json()).state.branding.appTitle, 'My TunLink Studio');

  const actRes = await fetch(`${baseUrl}/api/customizations/actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'Mở Terminal', icon: '💻', type: 'switch-tab', target: 'tab-terminal' })
  });
  assert.equal(actRes.status, 200);
  assert.equal((await actRes.json()).state.quickActions.length, 1);

  // 7. Audit log captured blocked attempts & Reset cleans user items
  const auditCheck = await (await fetch(`${baseUrl}/api/customizations`)).json();
  assert.ok(auditCheck.state.auditLog.some((e) => e.status === 'blocked'));

  const resetRes = await fetch(`${baseUrl}/api/customizations/reset`, { method: 'POST' });
  assert.equal(resetRes.status, 200);
  const resetJson = await resetRes.json();
  assert.equal(resetJson.state.plugins.length, 0);
  assert.equal(resetJson.state.quickActions.length, 0);
});
