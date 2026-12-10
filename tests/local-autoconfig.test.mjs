import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_AUTOCONFIG_ACTIONS,
  LOCAL_AUTOCONFIG_PRESETS,
  maskSecretToken,
  redactSecretsForPlanning,
  buildHeuristicAutoConfigPlan,
  sanitizeAutoConfigPlan,
  generateLocalAutoConfigPlan,
  applyLocalAutoConfigPlan
} from '../src/local-autoconfig.mjs';
import { isAllowedGatewayApiPath, isAllowedPortalSlotApiPath } from '../src/slots.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeMockSnapshot(overrides = {}) {
  return {
    nodeId: 'node-test123',
    nodeName: 'MyPC',
    platform: 'win32',
    httpPort: 48788,
    readinessScore: 20,
    configSummary: {
      nodeName: 'MyPC',
      defaultModel: 'qwen3.6',
      ollamaNumCtx: 0,
      chatContextMessages: 16,
      autoUpdate: true,
      clipboardSync: false,
      logRetentionEnabled: false,
      logRetentionDays: 14
    },
    cloudflare: {
      cloudflaredInstalled: false,
      mode: 'manual',
      status: 'idle',
      publicUrl: '',
      activePublicUrl: '',
      hasCfToken: false
    },
    ollama: {
      installed: true,
      available: false,
      models: ['qwen3.6']
    },
    watchdog: {
      enabled: false,
      autoHealSelf: false,
      watchedApps: []
    },
    software: [
      { id: 'cloudflared', name: 'Cloudflare Tunnel', installed: false },
      { id: 'ollama', name: 'Ollama', installed: true },
      { id: 'tailscale', name: 'Tailscale', installed: false }
    ],
    ...overrides
  };
}

function buildSyntheticTestToken() {
  const payload = Buffer.from(JSON.stringify({ a: 'abcdef1234567890', t: 'tunnel-1234-5678', s: 'mock' })).toString('base64url');
  return `eyJ${'aIjoi'}${payload}`;
}

test('redactSecretsForPlanning strips Cloudflare JWT tokens and maskSecretToken hides middle characters', () => {
  const fakeToken = buildSyntheticTestToken();
  const input = `Cài đặt cloudflare với token ${fakeToken} cho domain hub.example.com`;
  const { sanitizedIdea, secrets } = redactSecretsForPlanning(input);

  assert.equal(secrets.cfTunnelToken, fakeToken);
  assert.ok(!sanitizedIdea.includes(fakeToken), 'Sanitized text must not include raw token');
  assert.ok(sanitizedIdea.includes('{{CF_TUNNEL_TOKEN}}'));

  const masked = maskSecretToken(fakeToken);
  assert.ok(!masked.includes(fakeToken));
  assert.ok(masked.startsWith(fakeToken.slice(0, 6)));
  assert.ok(masked.endsWith(fakeToken.slice(-4)));
});

test('buildHeuristicAutoConfigPlan plans full 24/24 setup + Cloudflare Quick Tunnel when missing cloudflared', () => {
  const snap = makeMockSnapshot();
  const plan = buildHeuristicAutoConfigPlan(
    'Cài đặt toàn bộ thông số TunLink và Cloudflare để máy sẵn sàng online 24/24',
    snap
  );

  const actions = plan.steps.map((s) => s.action);
  assert.ok(actions.includes('enable_always_on_247'));
  assert.ok(actions.includes('setup_autostart_firewall'));
  assert.ok(actions.includes('configure_watchdog'));
  assert.ok(actions.includes('install_software'));
  assert.ok(actions.includes('setup_cloudflare_quick'));
  assert.ok(actions.includes('verify_online_health'));

  const installIdx = actions.indexOf('install_software');
  const quickIdx = actions.indexOf('setup_cloudflare_quick');
  assert.ok(installIdx < quickIdx, 'cloudflared install must precede quick tunnel');
});

test('buildHeuristicAutoConfigPlan extracts custom domain, token, and TunLink settings cleanly', () => {
  const snap = makeMockSnapshot({
    cloudflare: { cloudflaredInstalled: true, mode: 'manual', status: 'idle', publicUrl: '', hasCfToken: false }
  });

  const domainPlan = buildHeuristicAutoConfigPlan(
    'Gắn domain tunlink.example.com để chạy online 24/24',
    snap
  );
  const domStep = domainPlan.steps.find((s) => s.action === 'setup_cloudflare_domain');
  assert.ok(domStep, 'Expected setup_cloudflare_domain step');
  assert.equal(domStep.params.domain, 'tunlink.example.com');

  const fakeToken = buildSyntheticTestToken();
  const tokenPlan = buildHeuristicAutoConfigPlan(
    `Dùng token ${fakeToken} cho domain hub.demo.io`,
    snap
  );
  const tokStep = tokenPlan.steps.find((s) => s.action === 'setup_cloudflare_token');
  assert.ok(tokStep, 'Expected setup_cloudflare_token step');
  assert.equal(tokStep.params.useProvidedToken, true);
  assert.equal(tokStep.params.publicUrl, 'https://hub.demo.io');
  assert.ok(!JSON.stringify(tokStep).includes(fakeToken), 'Plan step preview must NEVER leak raw token');

  const cfgPlan = buildHeuristicAutoConfigPlan(
    'Đổi tên máy thành AI-Box, ngữ cảnh 32k, nhớ 24 tin nhắn, bật đồng bộ clipboard, tự dọn log 30 ngày',
    snap
  );
  const cfgStep = cfgPlan.steps.find((s) => s.action === 'update_tunlink_config');
  assert.ok(cfgStep);
  assert.equal(cfgStep.params.nodeName, 'AI-Box');
  assert.equal(cfgStep.params.ollamaNumCtx, 32768);
  assert.equal(cfgStep.params.chatContextMessages, 24);
  assert.equal(cfgStep.params.clipboardSync, true);
  assert.equal(cfgStep.params.logRetentionEnabled, true);
  assert.equal(cfgStep.params.logRetentionDays, 30);

  const stopPlan = buildHeuristicAutoConfigPlan('Tắt cloudflare chỉ dùng LAN nội bộ', snap);
  assert.ok(stopPlan.steps.some((s) => s.action === 'stop_cloudflare_tunnel'));
});

test('sanitizeAutoConfigPlan rejects arbitrary/unsafe actions and clamps invalid numbers', () => {
  const plan = sanitizeAutoConfigPlan(
    {
      plannerSource: 'ai',
      steps: [
        { action: 'run_shell', title: 'Evil', params: { cmd: 'rm -rf /' } },
        { action: 'delete_files', title: 'Evil 2', params: {} },
        { action: 'install_software', title: 'Bad pkg', params: { id: 'evil-pkg' } },
        {
          action: 'update_tunlink_config',
          title: 'Safe update',
          params: { chatContextMessages: 999, ollamaNumCtx: 500, autoUpdate: true }
        }
      ]
    },
    { platform: 'win32' }
  );

  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].action, 'update_tunlink_config');
  assert.equal(plan.steps[0].params.chatContextMessages, undefined);
  assert.equal(plan.steps[0].params.ollamaNumCtx, undefined);
  assert.equal(plan.steps[0].params.autoUpdate, true);
  assert.ok(!ALLOWED_AUTOCONFIG_ACTIONS.has('run_shell'));
});

test('generateLocalAutoConfigPlan uses AI JSON when valid and falls back gracefully on invalid AI output', async () => {
  const snap = makeMockSnapshot();
  const fakeToken = buildSyntheticTestToken();
  let seenPromptToAi = '';

  const aiPlan = await generateLocalAutoConfigPlan({
    idea: `Cài đặt máy online 24/24 với token ${fakeToken}`,
    snapshot: snap,
    aiCallFn: async ({ prompt }) => {
      seenPromptToAi = prompt;
      return {
        reply: JSON.stringify({
          summary: 'Kế hoạch từ AI cục bộ',
          warnings: [],
          questions: [],
          steps: [
            {
              action: 'update_tunlink_config',
              title: 'Bật Auto-Update',
              reason: 'Luôn cập nhật bản mới',
              params: { autoUpdate: true }
            }
          ]
        })
      };
    }
  });

  assert.ok(!seenPromptToAi.includes(fakeToken), 'Raw token must NEVER be sent to AI planner');
  assert.equal(aiPlan.plannerSource, 'ai');
  assert.ok(aiPlan.steps.some((s) => s.action === 'setup_cloudflare_token'));
  assert.ok(aiPlan.steps.some((s) => s.action === 'enable_always_on_247'));

  const fallbackPlan = await generateLocalAutoConfigPlan({
    idea: 'Bật online 24/24 với Cloudflare',
    snapshot: snap,
    aiCallFn: async () => ({ reply: 'not valid json at all' })
  });
  assert.equal(fallbackPlan.plannerSource, 'heuristic');
  assert.ok(fallbackPlan.steps.some((s) => s.action === 'setup_cloudflare_quick'));
});

test('applyLocalAutoConfigPlan applies settings, handles failures cleanly, and never leaks raw token', async () => {
  const fakeToken = buildSyntheticTestToken();
  const mockConfig = {
    nodeId: 'node-local',
    nodeName: 'OldName',
    httpPort: 48788,
    ollamaUrl: 'http://127.0.0.1:11434',
    defaultModel: 'qwen3.6',
    activeModel: 'qwen3.6',
    ollamaNumCtx: 0,
    chatContextMessages: 16,
    autoUpdate: false,
    tunnelMode: 'manual',
    cfTunnelToken: '',
    publicUrl: ''
  };
  let savedCount = 0;
  let tunnelStartedToken = '';
  let watchdogUpdated = null;
  let alwaysOnCalled = false;

  const deps = {
    config: mockConfig,
    saveConfig: () => { savedCount += 1; },
    tunnel: {
      getState: () => ({
        cloudflaredAvailable: true,
        mode: mockConfig.tunnelMode,
        status: tunnelStartedToken ? 'running' : 'idle',
        activePublicUrl: mockConfig.publicUrl || '',
        hasCfToken: Boolean(mockConfig.cfTunnelToken)
      }),
      getActivePublicUrl: () => mockConfig.publicUrl || '',
      startNamedTunnel: async (tok) => {
        tunnelStartedToken = tok;
        return { status: 'running', mode: 'named', activePublicUrl: mockConfig.publicUrl };
      },
      startQuickTunnel: async () => ({ status: 'running', quickUrl: 'https://demo.trycloudflare.com' }),
      stop: () => {}
    },
    watchdog: {
      settings: { enabled: false, autoHealSelf: false, watchedApps: [] },
      updateSettings: (patch) => { watchdogUpdated = patch; deps.watchdog.settings = { ...deps.watchdog.settings, ...patch }; },
      addWatchedApp: (app) => { deps.watchdog.settings.watchedApps.push(app); }
    },
    executeMachineSettingAction: async (act) => {
      if (act === 'always_on_mode') alwaysOnCalled = true;
      return { ok: true, message: 'Always on enabled' };
    },
    installMachineSoftware: async () => {
      throw new Error('UAC bị hủy');
    },
    clearCloudflaredCache: () => {},
    getAppVersion: () => '5.17.52'
  };

  const out = await applyLocalAutoConfigPlan({
    steps: [
      { action: 'update_tunlink_config', title: 'Update cfg', params: { nodeName: 'StudioPC', autoUpdate: true } },
      { action: 'enable_always_on_247', title: 'Always On', params: {} },
      { action: 'setup_autostart_firewall', title: 'Autostart', params: {} },
      { action: 'configure_watchdog', title: 'Watchdog', params: { enabled: true, presets: ['Ollama Local AI'] } },
      { action: 'setup_cloudflare_token', title: 'CF Token', params: { useProvidedToken: true, publicUrl: 'https://ai.example.com' } }
    ],
    deps,
    secrets: { cfTunnelToken: fakeToken }
  });

  assert.equal(mockConfig.nodeName, 'StudioPC');
  assert.equal(mockConfig.autoUpdate, true);
  assert.equal(mockConfig.cfTunnelToken, fakeToken);
  assert.equal(tunnelStartedToken, fakeToken);
  assert.equal(alwaysOnCalled, true);
  assert.ok(watchdogUpdated?.enabled);
  assert.ok(savedCount >= 2);
  assert.equal(out.errorCount, 1, 'Autostart failure is captured cleanly without aborting remaining steps');
  assert.ok(out.doneCount >= 4);
  assert.ok(!out.chatSummaryMarkdown.includes(fakeToken), 'Chat summary must NEVER expose raw token');
  assert.ok(out.chatSummaryMarkdown.includes('https://ai.example.com'));
});

test('Security & UI wiring: local-autoconfig routes are blocked from remote slots/gateway and UI buttons exist', () => {
  assert.equal(isAllowedGatewayApiPath('/api/chat/local-autoconfig/apply'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/chat/local-autoconfig/apply'), false);
  assert.equal(isAllowedGatewayApiPath('/api/chat/local-autoconfig/plan'), false);
  assert.equal(isAllowedPortalSlotApiPath('/api/chat/local-autoconfig/plan'), false);
  assert.ok(Array.isArray(LOCAL_AUTOCONFIG_PRESETS) && LOCAL_AUTOCONFIG_PRESETS.length >= 4);

  const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  assert.match(serverSrc, /\/api\/chat\/local-autoconfig\/status/);
  assert.match(serverSrc, /\/api\/chat\/local-autoconfig\/plan/);
  assert.match(serverSrc, /\/api\/chat\/local-autoconfig\/apply/);
  assert.match(serverSrc, /if \(!isLocalRequest\(req\)\)/);

  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'chat.html'), 'utf8');
  assert.match(chatHtml, /id="btn-local-autoconfig"/);
  assert.match(chatHtml, /id="btn-menu-local-autoconfig"/);
  assert.match(chatHtml, /id="local-autoconfig-modal"/);

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'index.html'), 'utf8');
  assert.match(indexHtml, /id="btn-qchat-autoconfig"/);
});

test('Heuristic planner & sanitizer accept high context lengths 256K, 512K, and 1M (1048576)', async () => {
  const snap = makeMockSnapshot();
  const plan512k = await generateLocalAutoConfigPlan({
    idea: 'Chạy Ollama 24/24 với ngữ cảnh 512k token',
    snapshot: snap
  });
  const step512k = plan512k.steps.find((s) => s.action === 'update_tunlink_config');
  assert.equal(step512k?.params?.ollamaNumCtx, 524288);

  const plan1m = await generateLocalAutoConfigPlan({
    idea: 'Đặt context 1m trên Ollama',
    snapshot: snap
  });
  const step1m = plan1m.steps.find((s) => s.action === 'update_tunlink_config');
  assert.equal(step1m?.params?.ollamaNumCtx, 1048576);
});
