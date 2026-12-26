import os from 'node:os';
import { normalizeEndpointUrl } from './config.mjs';
import { extractJsonObject } from './executor.mjs';
import { getOllamaDetails, getStrataDetails, startLocalStrata } from './ai-models.mjs';
import { getMachineSettingsStatus } from './control.mjs';
import { detectMachineSoftwareStatus } from './machine-setup.mjs';
import { APP_WATCH_PRESETS } from './watchdog.mjs';

export const ALLOWED_AUTOCONFIG_ACTIONS = new Set([
  'update_tunlink_config',
  'configure_lead_ai',
  'configure_alliance_defaults',
  'configure_watchdog',
  'configure_daily_tasks',
  'enable_always_on_247',
  'setup_autostart_firewall',
  'install_software',
  'start_ollama',
  'start_strata',
  'setup_cloudflare_quick',
  'setup_cloudflare_token',
  'setup_cloudflare_domain',
  'stop_cloudflare_tunnel',
  'verify_online_health'
]);

export const ALLOWED_INSTALL_IDS = new Set([
  'cloudflared',
  'ollama',
  'strata',
  'git',
  'tailscale',
  'rustdesk',
  'crossdesk',
  'python-pillow',
  'remote-tools',
  'tunlink-autostart'
]);

export const LOCAL_AUTOCONFIG_PRESETS = [
  {
    id: 'online-247-quick',
    icon: '🚀',
    title: 'Online 24/24 (Quick Tunnel)',
    desc: 'Bật treo máy 24/7, tự khởi động, Watchdog tự sửa lỗi & mở link HTTPS Cloudflare miễn phí ngay lập tức.',
    idea: 'Cài đặt toàn bộ thông số TunLink để máy này chạy 24/24, tự khởi chạy cùng hệ thống, không ngủ đông, bật Watchdog tự hồi phục và bật Cloudflare Quick Tunnel miễn phí để điện thoại truy cập từ xa.'
  },
  {
    id: 'online-247-domain',
    icon: '🌐',
    title: 'Online 24/24 + Domain riêng',
    desc: 'Gắn tên miền Cloudflare cố định (hoặc Tunnel Token), cấu hình đầy đủ Settings & Watchdog 24/24.',
    idea: 'Cấu hình toàn bộ TunLink sẵn sàng online 24/24 với tên miền Cloudflare cố định của tôi, tự khởi động cùng máy, không tắt màn hình/sleep và bật tự cập nhật.'
  },
  {
    id: 'ai-station-247',
    icon: '🧠',
    title: 'Trạm AI Ollama 24/24',
    desc: 'Khởi động Ollama, tối ưu ngữ cảnh dài, bật Watchdog giám sát Ollama & Cloudflared, tạo Daily Task khi máy rảnh.',
    idea: 'Biến máy này thành trạm AI chạy 24/24: khởi động Ollama Local AI, đặt ngữ cảnh 32768 token, nhớ 24 tin nhắn, bật Watchdog giám sát Ollama + Cloudflared và mở Cloudflare Tunnel online.'
  },
  {
    id: 'private-lan-only',
    icon: '🔒',
    title: 'Tối ưu Nội bộ & Tắt Tunnel',
    desc: 'Chỉ dùng mạng LAN nội bộ, tắt Cloudflare Tunnel công khai, tối ưu bảo mật & dọn log tự động.',
    idea: 'Tắt Cloudflare Tunnel, chỉ dùng mạng LAN nội bộ, bật đồng bộ Clipboard, bật tự dọn log sau 14 ngày và tắt tự động ngủ máy.'
  }
];

const TOKEN_JWT_RE = /\beyJ[A-Za-z0-9_-]{24,}\b/g;
const TOKEN_FLAG_RE = /(?:--token\s+|cloudflared\s+service\s+install\s+|tunnel\s+token\s*[:=]\s*)([A-Za-z0-9._-]{24,})/gi;

export function maskSecretToken(token = '') {
  const clean = String(token || '').trim();
  if (!clean) return '';
  if (clean.length <= 12) return `${clean.slice(0, 3)}***`;
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

export function redactSecretsForPlanning(text = '', overrides = {}) {
  let sanitizedIdea = String(text || '');
  let cfTunnelToken = String(overrides?.cfTunnelToken || '').trim();

  if (cfTunnelToken && sanitizedIdea.includes(cfTunnelToken)) {
    sanitizedIdea = sanitizedIdea.split(cfTunnelToken).join('{{CF_TUNNEL_TOKEN}}');
  }

  sanitizedIdea = sanitizedIdea.replace(TOKEN_FLAG_RE, (full, captured) => {
    if (!cfTunnelToken && captured && !captured.includes('{{')) {
      cfTunnelToken = String(captured).trim();
    }
    return full.replace(captured, '{{CF_TUNNEL_TOKEN}}');
  });

  sanitizedIdea = sanitizedIdea.replace(TOKEN_JWT_RE, (match) => {
    if (!cfTunnelToken) cfTunnelToken = match;
    return '{{CF_TUNNEL_TOKEN}}';
  });

  return {
    sanitizedIdea: sanitizedIdea.trim(),
    secrets: {
      cfTunnelToken
    }
  };
}

function extractDomainFromText(text = '') {
  const raw = String(text || '');
  const urlOrHostRe = /(?:https?:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)(?::\d{2,5})?(?:\/[^\s]*)?/gi;
  const ignoredHosts = new Set([
    'localhost',
    '127.0.0.1',
    '0.0.0.0',
    'trycloudflare.com',
    'cloudflare.com',
    'dash.cloudflare.com',
    'github.com',
    'ollama.com',
    'tailscale.com',
    'tunlink.yourdomain.com',
    'yourdomain.com'
  ]);
  const ignoredExts = new Set(['mjs', 'js', 'ts', 'json', 'html', 'css', 'yml', 'yaml', 'exe', 'deb', 'pkg', 'bat', 'sh', 'ps1', 'md', 'txt', 'png', 'jpg', 'svg']);

  let match;
  while ((match = urlOrHostRe.exec(raw)) !== null) {
    const host = String(match[1] || '').toLowerCase().trim();
    if (!host || ignoredHosts.has(host)) continue;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) continue;
    const tld = host.split('.').pop() || '';
    if (tld.length < 2 || ignoredExts.has(tld)) continue;
    if (host.endsWith('.trycloudflare.com')) continue;
    return host;
  }
  return '';
}

function parseContextTokensFromText(text = '') {
  const lower = String(text || '').toLowerCase();
  if (/(ngữ cảnh|context|num_ctx).{0,20}(tự động|auto)/i.test(lower)) return 0;
  if (/(?:ngữ cảnh|context|num_ctx|token)[^0-9]{0,16}1\s*m\b/i.test(lower)) {
    return 1048576;
  }
  const kMatch = lower.match(/(?:ngữ cảnh|context|num_ctx|token)[^0-9]{0,16}(4|8|16|32|64|128|256|512)\s*k\b/i);
  if (kMatch) {
    return Number(kMatch[1]) * 1024;
  }
  const numMatch = lower.match(/(?:ngữ cảnh|context|num_ctx)[^0-9]{0,18}(\d{4,7})/i);
  if (numMatch) {
    const v = Math.round(Number(numMatch[1]));
    if (v >= 1024 && v <= 1048576) return v;
  }
  return null;
}

export async function collectLocalAutoConfigSnapshot(deps = {}) {
  const config = deps.config || {};
  const tunnelState = deps.tunnel?.getState ? deps.tunnel.getState() : {};
  const [swStatus, machineSettings, ollamaDetails, strataDetails] = await Promise.all([
    detectMachineSoftwareStatus().catch(() => ({ platform: process.platform, items: [], isAdmin: false })),
    getMachineSettingsStatus().catch(() => ({ ok: false, autoSleep: {}, autoScreenOff: {}, autoShutdown: {}, lidAction: {}, powerPlan: {} })),
    getOllamaDetails(config.ollamaUrl || 'http://127.0.0.1:11434').catch(() => ({ available: false, models: [], loadedModels: [] })),
    getStrataDetails(config.strataUrl || 'http://127.0.0.1:11435').catch(() => ({ available: false, installed: false, models: [], loadedModels: [] }))
  ]);

  const swMap = new Map((swStatus.items || []).map((it) => [it.id, it]));
  const autoStartItem = swMap.get('tunlink-autostart');
  const cfItem = swMap.get('cloudflared');
  const ollamaItem = swMap.get('ollama');
  const wdSettings = deps.watchdog?.settings || {};
  const dtState = deps.dailyTasks?.getPublicState ? deps.dailyTasks.getPublicState() : { settings: {}, tasks: [] };
  const allyDef = deps.swarmAlliance?.getDefaultChatAlliance ? deps.swarmAlliance.getDefaultChatAlliance() : { enabled: false, scope: 'private-only' };

  const alwaysOn247 = Boolean(
    machineSettings?.autoSleep?.disabled &&
    machineSettings?.autoShutdown?.disabled
  );
  const autoStartFirewall = Boolean(autoStartItem?.installed);
  const cloudflaredInstalled = Boolean(cfItem?.installed || tunnelState.cloudflaredAvailable);
  const tunnelRunning = Boolean(
    tunnelState.status === 'running' &&
    (tunnelState.activePublicUrl || tunnelState.quickUrl || config.publicUrl)
  );
  const watchdogReady = Boolean(wdSettings.enabled && wdSettings.autoHealSelf);
  const ollamaRunning = Boolean(ollamaDetails?.available);
  const strataRunning = Boolean(strataDetails?.available);

  const checklist = {
    alwaysOn247: {
      ok: alwaysOn247,
      label: 'Treo máy 24/7 (Không Sleep / Hibernate)',
      detail: alwaysOn247 ? 'Đã tắt Auto Sleep & Hibernate' : 'Máy vẫn có thể tự ngủ khi không thao tác'
    },
    autoStartFirewall: {
      ok: autoStartFirewall,
      label: 'Tự khởi chạy TunLink & mở Firewall',
      detail: autoStartItem?.detail || (autoStartFirewall ? 'Đã cấu hình tự chạy' : 'Chưa bật Auto-Start cùng hệ điều hành')
    },
    cloudflareTunnel: {
      ok: tunnelRunning,
      cloudflaredInstalled,
      label: 'Cloudflare Tunnel Online 24/24',
      detail: tunnelRunning
        ? `${tunnelState.mode}: ${tunnelState.activePublicUrl || tunnelState.quickUrl || config.publicUrl}`
        : cloudflaredInstalled
          ? 'Đã cài cloudflared nhưng Tunnel chưa bật'
          : 'Chưa cài cloudflared & chưa bật Tunnel'
    },
    watchdog247: {
      ok: watchdogReady,
      label: 'Watchdog Tự hồi phục 24/24',
      detail: watchdogReady
        ? `Đang bật (${(wdSettings.watchedApps || []).length} app giám sát)`
        : 'Chưa bật đầy đủ Watchdog tự hồi phục'
    },
    localAiOllama: {
      ok: ollamaRunning,
      installed: Boolean(ollamaItem?.installed || ollamaRunning),
      label: 'Local AI (Ollama)',
      detail: ollamaRunning
        ? `Đang chạy (${(ollamaDetails.models || []).length} model)`
        : ollamaItem?.installed
          ? 'Đã cài nhưng chưa khởi động dịch vụ Ollama'
          : 'Chưa cài Ollama'
    },
    localAiStrata: {
      ok: strataRunning,
      installed: Boolean(strataDetails?.installed || strataRunning),
      label: 'Local AI (Strata :11435)',
      detail: strataRunning
        ? `Đang chạy tại ${strataDetails.baseUrl} (${(strataDetails.models || []).length} model)`
        : strataDetails?.installed
          ? 'Đã cài Strata nhưng chưa khởi động dịch vụ ở :11435'
          : 'Chưa cài Strata AI'
    }
  };

  const checks = [
    checklist.alwaysOn247.ok,
    checklist.autoStartFirewall.ok,
    checklist.cloudflareTunnel.ok,
    checklist.watchdog247.ok,
    checklist.localAiOllama.ok
  ];
  const readinessScore = Math.round((checks.filter(Boolean).length / checks.length) * 100);

  return {
    nodeId: config.nodeId || '',
    nodeName: config.nodeName || os.hostname(),
    platform: swStatus.platform || process.platform,
    osLabel: swStatus.osLabel || process.platform,
    isAdmin: Boolean(swStatus.isAdmin),
    httpPort: Number(config.httpPort) || 48788,
    readinessScore,
    checklist,
    configSummary: {
      nodeName: config.nodeName || '',
      defaultModel: config.defaultModel || '',
      activeModel: config.activeModel || '',
      ollamaNumCtx: Number(config.ollamaNumCtx) || 0,
      chatContextMessages: Number(config.chatContextMessages) || 16,
      autoModelSwitch: config.autoModelSwitch !== false,
      autoUpdate: config.autoUpdate !== false,
      autoUpdateIntervalMin: Number(config.autoUpdateIntervalMin) || 10,
      clipboardSync: Boolean(config.clipboardSync),
      enableLanBroadcast: Boolean(config.enableLanBroadcast),
      logRetentionDays: Number(config.logRetention?.days) || 14,
      logRetentionEnabled: Boolean(config.logRetention?.enabled)
    },
    cloudflare: {
      cloudflaredInstalled,
      mode: tunnelState.mode || config.tunnelMode || 'manual',
      configuredMode: config.tunnelMode || 'manual',
      status: tunnelState.status || 'idle',
      publicUrl: config.publicUrl || '',
      activePublicUrl: tunnelState.activePublicUrl || '',
      hasCfToken: Boolean(config.cfTunnelToken),
      registered: Boolean(tunnelState.registered),
      lastError: tunnelState.lastError || null
    },
    ollama: {
      installed: Boolean(ollamaItem?.installed || ollamaRunning),
      available: ollamaRunning,
      models: (ollamaDetails.models || []).map((m) => m.name || m).filter(Boolean).slice(0, 20),
      activeModel: config.activeModel || ollamaDetails.loadedModels?.[0]?.name || ''
    },
    strata: {
      installed: Boolean(strataDetails?.installed || strataRunning),
      available: strataRunning,
      baseUrl: strataDetails?.baseUrl || 'http://127.0.0.1:11435',
      apiBaseUrl: strataDetails?.apiBaseUrl || 'http://127.0.0.1:11435/v1',
      models: (strataDetails?.models || []).map((m) => m.name || m).filter(Boolean).slice(0, 20),
      activeModel: strataDetails?.activeModel || '',
      latencyMs: strataDetails?.latencyMs || null
    },
    watchdog: {
      enabled: Boolean(wdSettings.enabled),
      autoHealSelf: Boolean(wdSettings.autoHealSelf),
      autoHealPeers: Boolean(wdSettings.autoHealPeers),
      autoWolOfflinePeers: Boolean(wdSettings.autoWolOfflinePeers),
      watchedApps: (wdSettings.watchedApps || []).map((a) => ({
        name: a.name,
        processName: a.processName,
        enabled: a.enabled !== false
      }))
    },
    dailyTasks: {
      schedulerEnabled: Boolean(dtState?.settings?.schedulerEnabled),
      taskCount: Array.isArray(dtState?.tasks) ? dtState.tasks.length : 0
    },
    allianceDefaults: {
      enabled: Boolean(allyDef?.enabled),
      scope: allyDef?.scope || 'private-only'
    },
    software: (swStatus.items || []).map((it) => ({
      id: it.id,
      name: it.name,
      installed: Boolean(it.installed),
      detail: it.detail || ''
    }))
  };
}

function makeStep(action, title, reason, params = {}, risk = 'low') {
  return {
    id: `${action}:${Math.random().toString(36).slice(2, 7)}`,
    action,
    title,
    reason,
    params,
    risk,
    enabled: true
  };
}

export function buildHeuristicAutoConfigPlan(idea = '', snapshot = {}, overrides = {}) {
  const { sanitizedIdea, secrets } = redactSecretsForPlanning(idea, overrides);
  const lower = sanitizedIdea.toLowerCase();
  const customDomain = String(overrides?.customDomain || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || extractDomainFromText(sanitizedIdea);
  const hasToken = Boolean(secrets.cfTunnelToken || snapshot?.cloudflare?.hasCfToken && /token/i.test(lower));

  const wants247 = /(24\/24|24\/7|online|trực tuyến|sẵn sàng|treo máy|chạy liên tục|toàn bộ|tất cả|full\s*setup|từ xa|điện thoại)/i.test(lower);
  const wantsStopCf = /(tắt cloudflare|dừng cloudflare|tắt tunnel|dừng tunnel|ngắt tunnel|chỉ lan|chỉ dùng lan|nội bộ thôi|stop tunnel|disable cloudflare)/i.test(lower);
  const wantsCloudflare = !wantsStopCf && Boolean(
    customDomain ||
    secrets.cfTunnelToken ||
    /(cloudflare|cloudflared|tunnel|domain|tên miền|online|24\/24|24\/7|từ xa|điện thoại|truy cập ngoài|public url|https)/i.test(lower)
  );
  const wantsAutoStart = wants247 || /(tự khởi động|auto.?start|khởi động cùng|mở cùng windows|mở cùng ubuntu|firewall|tường lửa|autostart)/i.test(lower);
  const wantsWatchdog = wants247 || /(watchdog|tự sửa|tự hồi phục|giám sát|tự khởi chạy lại|auto.?heal|wol|wake on lan)/i.test(lower);
  const wantsOllama = /(ollama|local ai|trạm ai|mô hình cục bộ|ngữ cảnh|context)/i.test(lower);
  const wantsDailyTask = /(daily task|nhiệm vụ hàng ngày|lịch tự động|khi máy rảnh|idle task)/i.test(lower);
  const wantsPerformance = /(hiệu năng cao|high performance|tối đa công suất|performance mode)/i.test(lower);
  const wantsBalanced = /(cân bằng|balanced|tiết kiệm điện)/i.test(lower);

  const steps = [];
  const warnings = [];
  const questions = [];

  // 1. Parse TunLink config patch
  const cfgPatch = {};
  const nameMatch = sanitizedIdea.match(/(?:đổi tên máy(?: thành)?|tên máy(?: là)?|node\s*name\s*[:=]?)\s*["“]?([A-Za-z0-9 _.-]{2,40})["”]?/i);
  if (nameMatch?.[1]) {
    cfgPatch.nodeName = nameMatch[1].trim();
  }

  const parsedCtx = parseContextTokensFromText(sanitizedIdea);
  if (parsedCtx !== null) {
    cfgPatch.ollamaNumCtx = parsedCtx;
  } else if (wantsOllama && /(tối ưu|dài|32k|mạnh)/i.test(lower)) {
    cfgPatch.ollamaNumCtx = 32768;
  }

  const turnsMatch = lower.match(/(?:nhớ|lưu)\s*(\d{1,2})\s*(?:tin nhắn|câu|lượt)/i);
  if (turnsMatch) {
    cfgPatch.chatContextMessages = Math.max(2, Math.min(120, Number(turnsMatch[1])));
  }

  const modelMatch = sanitizedIdea.match(/(?:model|mô hình)\s+(?:mặc định\s+)?([a-z0-9._-]+:[a-z0-9._-]+|qwen[0-9a-z._-]+|llama[0-9a-z._-]+|gemma[0-9a-z._-]+|deepseek[0-9a-z._-]+)/i);
  if (modelMatch?.[1]) {
    cfgPatch.defaultModel = modelMatch[1].trim();
  }

  if (/(tự cập nhật|auto.?update)/i.test(lower) || wants247) {
    cfgPatch.autoUpdate = !/(tắt tự cập nhật|disable auto.?update)/i.test(lower);
  }
  if (/(clipboard|bộ nhớ tạm)/i.test(lower)) {
    cfgPatch.clipboardSync = !/(tắt clipboard|disable clipboard)/i.test(lower);
  }
  if (/(lan broadcast|quét lan|phát hiện lan)/i.test(lower)) {
    cfgPatch.enableLanBroadcast = !/(tắt lan broadcast|tắt quét lan)/i.test(lower);
  }
  if (/(tự xoay model|auto.?model.?switch|xoay vòng model)/i.test(lower)) {
    cfgPatch.autoModelSwitch = !/(tắt xoay model)/i.test(lower);
  }
  const logDaysMatch = lower.match(/(?:dọn log|lưu log|retention)[^0-9]{0,12}(7|14|30)\s*ngày/i);
  if (logDaysMatch) {
    cfgPatch.logRetentionEnabled = true;
    cfgPatch.logRetentionDays = Number(logDaysMatch[1]);
  } else if (wants247 && !snapshot?.configSummary?.logRetentionEnabled) {
    cfgPatch.logRetentionEnabled = true;
    cfgPatch.logRetentionDays = 14;
  }

  if (Object.keys(cfgPatch).length > 0) {
    const descParts = [];
    if (cfgPatch.nodeName) descParts.push(`tên máy "${cfgPatch.nodeName}"`);
    if (cfgPatch.ollamaNumCtx !== undefined) descParts.push(`ngữ cảnh ${cfgPatch.ollamaNumCtx || 'Auto'}`);
    if (cfgPatch.chatContextMessages !== undefined) descParts.push(`nhớ ${cfgPatch.chatContextMessages} tin nhắn`);
    if (cfgPatch.defaultModel) descParts.push(`model ${cfgPatch.defaultModel}`);
    if (cfgPatch.autoUpdate !== undefined) descParts.push(`auto-update ${cfgPatch.autoUpdate ? 'BẬT' : 'TẮT'}`);
    if (cfgPatch.clipboardSync !== undefined) descParts.push(`clipboard ${cfgPatch.clipboardSync ? 'BẬT' : 'TẮT'}`);
    if (cfgPatch.logRetentionEnabled) descParts.push(`tự dọn log ${cfgPatch.logRetentionDays || 14} ngày`);

    steps.push(
      makeStep(
        'update_tunlink_config',
        'Cập nhật thông số cấu hình TunLink',
        `Áp dụng: ${descParts.join(', ')}`,
        cfgPatch,
        'low'
      )
    );
  }

  // 2. Alliance defaults if explicitly mentioned
  if (/(liên minh|nhóm bạn|alliance)/i.test(lower)) {
    const enabled = !/(tắt liên minh|không dùng liên minh)/i.test(lower);
    const scope = /(toàn cầu|public)/i.test(lower)
      ? 'public'
      : /(ưu tiên|auto)/i.test(lower)
        ? 'auto-private-first'
        : 'private-only';
    steps.push(
      makeStep(
        'configure_alliance_defaults',
        'Cấu hình mặc định Nhờ Liên minh',
        enabled ? `Bật mặc định Liên minh (${scope})` : 'Tắt mặc định Liên minh để giữ 100% cục bộ',
        { enabled, scope },
        'low'
      )
    );
  }

  // 3. Always-On 24/7 OS Power & Sleep settings
  if (wants247 || /(không ngủ|tắt sleep|tắt ngủ|treo máy|lid|gập máy|power)/i.test(lower) || wantsPerformance || wantsBalanced) {
    const powerPlan = wantsPerformance ? 'performance' : wantsBalanced ? 'balanced' : '';
    steps.push(
      makeStep(
        'enable_always_on_247',
        'Bật chế độ Treo máy 24/7 trên hệ điều hành',
        'Tắt Auto Sleep, Auto Hibernate, không tắt màn hình tự động và không Sleep khi gập nắp laptop.',
        { powerPlan },
        'low'
      )
    );
  }

  // 4. Auto-Start & Firewall
  if (wantsAutoStart) {
    steps.push(
      makeStep(
        'setup_autostart_firewall',
        'Cài TunLink tự khởi chạy & mở cổng Firewall',
        'Đảm bảo TunLink tự chạy lại khi máy khởi động lại và mở cổng 48788/48787.',
        {},
        snapshot.platform === 'win32' || snapshot.platform === 'linux' ? 'admin' : 'low'
      )
    );
  }

  // 5. Software installation requests (e.g. tailscale, rustdesk, ollama, git)
  const softwareHints = [
    { id: 'ollama', re: /\bollama\b/i, label: 'Ollama Local AI' },
    { id: 'tailscale', re: /\btailscale\b/i, label: 'Tailscale VPN Mesh' },
    { id: 'rustdesk', re: /\brustdesk\b/i, label: 'RustDesk Remote 60fps' },
    { id: 'crossdesk', re: /\bcrossdesk\b/i, label: 'CrossDesk Remote' },
    { id: 'git', re: /\bgit\b/i, label: 'Git' }
  ];
  const swMap = new Map((snapshot?.software || []).map((s) => [s.id, s]));
  for (const sw of softwareHints) {
    if (sw.re.test(lower) && /(cài|install|thiết lập|setup|bật)/i.test(lower) && !swMap.get(sw.id)?.installed) {
      steps.push(
        makeStep(
          'install_software',
          `Cài đặt ${sw.label}`,
          `Phát hiện máy chưa có ${sw.label} theo yêu cầu của bạn.`,
          { id: sw.id },
          'admin'
        )
      );
    }
  }

  // 6. Start Ollama if installed & needed
  if ((wantsOllama || wants247) && snapshot?.ollama?.installed && !snapshot?.ollama?.available) {
    steps.push(
      makeStep(
        'start_ollama',
        'Khởi động dịch vụ Ollama Local AI',
        'Ollama đã cài trên máy nhưng chưa chạy tại :11434.',
        {},
        'low'
      )
    );
  }

  // 6B. Start Strata if installed & requested
  if (/\bstrata\b/i.test(lower) && snapshot?.strata?.installed && !snapshot?.strata?.available) {
    steps.push(
      makeStep(
        'start_strata',
        'Khởi động dịch vụ Strata AI (:11435)',
        'Strata đã cài trên máy nhưng chưa chạy song song tại :11435.',
        {},
        'low'
      )
    );
  }

  // 7. Watchdog 24/24 self-healing
  if (wantsWatchdog) {
    const presets = ['Ollama Local AI'];
    if (wantsCloudflare || snapshot?.cloudflare?.cloudflaredInstalled) {
      presets.push('Cloudflared Tunnel');
    }
    steps.push(
      makeStep(
        'configure_watchdog',
        'Bật Watchdog giám sát & tự hồi phục 24/24',
        'Tự phát hiện app treo/thoát, tự khởi động lại dịch vụ và gửi cảnh báo sự cố.',
        {
          enabled: true,
          autoHealSelf: true,
          autoHealPeers: true,
          autoWolOfflinePeers: /(wol|wake on lan|tự đánh thức)/i.test(lower),
          presets
        },
        'low'
      )
    );
  }

  // 8. Daily Tasks if requested
  if (wantsDailyTask) {
    steps.push(
      makeStep(
        'configure_daily_tasks',
        'Bật bộ lập lịch Daily Task khi máy rảnh',
        'Kích hoạt trình lập lịch tự động và tạo tác vụ kiểm tra hệ thống khi máy rảnh.',
        {
          schedulerEnabled: true,
          createTask: {
            title: 'Rà soát sức khỏe & cập nhật máy 24/24',
            prompt: 'Kiểm tra trạng thái máy cục bộ, bộ nhớ, Ollama và Cloudflare Tunnel, báo cáo ngắn gọn nếu có bất thường.',
            startTime: '00:00',
            endTime: '00:00',
            conditions: ['machines_idle'],
            idleMinutes: 10,
            cooldownMin: 180,
            maxRunsPerDay: 4
          }
        },
        'low'
      )
    );
  }

  // 9. Cloudflare Tunnel Setup (Priority: Stop > Token > Custom Domain > Quick Tunnel)
  if (wantsStopCf) {
    steps.push(
      makeStep(
        'stop_cloudflare_tunnel',
        'Tắt Cloudflare Tunnel (chuyển về chỉ LAN)',
        'Dừng tiến trình cloudflared của TunLink và đưa tunnelMode về manual.',
        {},
        'low'
      )
    );
  } else if (wantsCloudflare) {
    if (!snapshot?.cloudflare?.cloudflaredInstalled) {
      steps.push(
        makeStep(
          'install_software',
          'Cài đặt Cloudflare Tunnel (cloudflared)',
          'Máy chưa cài cloudflared — cần cài để mở HTTPS truy cập 24/24 từ bên ngoài.',
          { id: 'cloudflared' },
          snapshot.platform === 'linux' ? 'admin' : 'low'
        )
      );
    }

    if (secrets.cfTunnelToken) {
      steps.push(
        makeStep(
          'setup_cloudflare_token',
          'Kích hoạt Cloudflare Named Tunnel bằng Token',
          customDomain
            ? `Lưu Token (${maskSecretToken(secrets.cfTunnelToken)}), gắn domain https://${customDomain} và chạy Tunnel 24/24.`
            : `Lưu Token (${maskSecretToken(secrets.cfTunnelToken)}) và khởi chạy Cloudflare Named Tunnel 24/24.`,
          {
            useProvidedToken: true,
            tokenPreview: maskSecretToken(secrets.cfTunnelToken),
            publicUrl: customDomain ? `https://${customDomain}` : (snapshot?.cloudflare?.publicUrl || '')
          },
          'low'
        )
      );
    } else if (hasToken && snapshot?.cloudflare?.hasCfToken) {
      steps.push(
        makeStep(
          'setup_cloudflare_token',
          'Khởi động lại Cloudflare Tunnel bằng Token đã lưu',
          'Dùng lại Cloudflare Tunnel Token đã lưu trong TunLink.',
          {
            reuseSavedToken: true,
            publicUrl: customDomain ? `https://${customDomain}` : (snapshot?.cloudflare?.publicUrl || '')
          },
          'low'
        )
      );
    } else if (customDomain) {
      steps.push(
        makeStep(
          'setup_cloudflare_domain',
          `Tự cấu hình Cloudflare Named Tunnel cho ${customDomain}`,
          `Tự tạo/kiểm tra Tunnel "tunlink-hub", trỏ DNS ${customDomain}, ghi config và bật HTTPS cố định 24/24.`,
          {
            domain: customDomain,
            tunnelName: 'tunlink-hub'
          },
          'browser'
        )
      );
    } else {
      steps.push(
        makeStep(
          'setup_cloudflare_quick',
          'Mở Cloudflare Quick Tunnel miễn phí (trycloudflare.com)',
          'Tạo đường dẫn HTTPS tức thì không cần đăng nhập tài khoản hay mua tên miền.',
          {},
          'low'
        )
      );
      if (/(domain riêng|tên miền riêng|tên miền cố định|domain cố định)/i.test(lower)) {
        warnings.push('Bạn nhắc tới tên miền riêng nhưng chưa điền tên miền cụ thể (vd: tunlink.yourdomain.com) — hệ thống tạm chọn Quick Tunnel miễn phí, hoặc bạn có thể nhập Domain/Token ở mục Tùy chọn nâng cao bên dưới.');
      }
    }
  }

  // Fallback starter plan if user wrote something very short/general
  if (steps.length === 0) {
    steps.push(
      makeStep(
        'update_tunlink_config',
        'Bật Tự cập nhật & Tối ưu dọn log TunLink',
        'Giữ TunLink luôn cập nhật và tự động dọn log cũ mỗi 14 ngày.',
        { autoUpdate: true, logRetentionEnabled: true, logRetentionDays: 14 },
        'low'
      ),
      makeStep(
        'enable_always_on_247',
        'Bật chế độ Treo máy 24/7',
        'Ngăn máy tự động ngủ đông hoặc tắt nguồn khi chạy nền.',
        {},
        'low'
      ),
      makeStep(
        'configure_watchdog',
        'Bật Watchdog tự hồi phục 24/24',
        'Giám sát tiến trình hệ thống và tự động khôi phục khi có lỗi.',
        { enabled: true, autoHealSelf: true, presets: ['Ollama Local AI'] },
        'low'
      )
    );
    if (!snapshot?.cloudflare?.cloudflaredInstalled) {
      steps.push(
        makeStep(
          'install_software',
          'Cài đặt Cloudflare Tunnel (cloudflared)',
          'Chuẩn bị sẵn cloudflared để đưa máy lên online HTTPS.',
          { id: 'cloudflared' },
          snapshot.platform === 'linux' ? 'admin' : 'low'
        )
      );
    }
    steps.push(
      makeStep(
        'setup_cloudflare_quick',
        'Bật Cloudflare Quick Tunnel HTTPS',
        'Mở truy cập từ xa an toàn qua Cloudflare.',
        {},
        'low'
      )
    );
    questions.push('Nếu bạn đã có tên miền riêng trên Cloudflare, hãy nhập ở mục "Domain / Token Cloudflare" để trỏ cố định thay cho Quick Tunnel.');
  }

  if (!wantsStopCf) {
    steps.push(
      makeStep(
        'verify_online_health',
        'Kiểm tra trạng thái Online 24/24 & /api/health',
        'Xác minh các dịch vụ, Cloudflare Tunnel và cổng cục bộ phản hồi bình thường.',
        {},
        'low'
      )
    );
  }

  return {
    ok: true,
    plannerSource: 'heuristic',
    summary: steps.length > 0
      ? `Kế hoạch gồm ${steps.length} bước để cấu hình TunLink & Cloudflare sẵn sàng hoạt động theo ý tưởng của bạn.`
      : 'Chưa có thay đổi nào được đề xuất.',
    warnings,
    questions,
    steps
  };
}

function sanitizeParamsForAction(action, rawParams = {}, secrets = {}) {
  const p = rawParams && typeof rawParams === 'object' ? rawParams : {};
  switch (action) {
    case 'update_tunlink_config': {
      const out = {};
      if (typeof p.nodeName === 'string' && p.nodeName.trim()) {
        out.nodeName = p.nodeName.trim().slice(0, 48);
      }
      if (typeof p.defaultModel === 'string' && p.defaultModel.trim()) {
        out.defaultModel = p.defaultModel.trim().slice(0, 80);
      }
      if (p.ollamaNumCtx !== undefined) {
        const n = Math.round(Number(p.ollamaNumCtx));
        if (Number.isFinite(n) && (n === 0 || (n >= 1024 && n <= 1048576))) {
          out.ollamaNumCtx = n;
        }
      }
      if (p.chatContextMessages !== undefined) {
        const n = Math.round(Number(p.chatContextMessages));
        if (Number.isFinite(n) && n >= 2 && n <= 120) {
          out.chatContextMessages = n;
        }
      }
      if (typeof p.autoModelSwitch === 'boolean') out.autoModelSwitch = p.autoModelSwitch;
      if (typeof p.autoUpdate === 'boolean') out.autoUpdate = p.autoUpdate;
      if (p.autoUpdateIntervalMin !== undefined) {
        const n = Math.round(Number(p.autoUpdateIntervalMin));
        if (Number.isFinite(n) && n >= 1 && n <= 1440) out.autoUpdateIntervalMin = n;
      }
      if (typeof p.clipboardSync === 'boolean') out.clipboardSync = p.clipboardSync;
      if (typeof p.enableLanBroadcast === 'boolean') out.enableLanBroadcast = p.enableLanBroadcast;
      if (typeof p.logRetentionEnabled === 'boolean') out.logRetentionEnabled = p.logRetentionEnabled;
      if (p.logRetentionDays !== undefined) {
        const d = Number(p.logRetentionDays);
        if ([7, 14, 30].includes(d)) out.logRetentionDays = d;
      }
      return out;
    }
    case 'configure_lead_ai':
      return {
        engine: ['local-ai', 'external-api', 'auto-rotate'].includes(p.engine) ? p.engine : 'local-ai',
        model: typeof p.model === 'string' ? p.model.trim().slice(0, 80) : ''
      };
    case 'configure_alliance_defaults':
      return {
        enabled: Boolean(p.enabled),
        scope: ['private-only', 'auto-private-first', 'public'].includes(p.scope) ? p.scope : 'private-only'
      };
    case 'configure_watchdog': {
      const validPresets = new Set(APP_WATCH_PRESETS.map((a) => a.name));
      const presets = Array.isArray(p.presets)
        ? p.presets.filter((name) => validPresets.has(name))
        : [];
      return {
        enabled: p.enabled !== false,
        autoHealSelf: p.autoHealSelf !== false,
        autoHealPeers: p.autoHealPeers !== false,
        autoWolOfflinePeers: Boolean(p.autoWolOfflinePeers),
        presets
      };
    }
    case 'configure_daily_tasks': {
      const out = {
        schedulerEnabled: p.schedulerEnabled !== false
      };
      if (p.createTask && typeof p.createTask === 'object') {
        const t = p.createTask;
        const title = String(t.title || '').trim().slice(0, 120);
        const prompt = String(t.prompt || '').trim().slice(0, 4000);
        if (title && prompt) {
          out.createTask = {
            title,
            prompt,
            startTime: /^\d{2}:\d{2}$/.test(String(t.startTime || '')) ? t.startTime : '00:00',
            endTime: /^\d{2}:\d{2}$/.test(String(t.endTime || '')) ? t.endTime : '00:00',
            conditions: Array.isArray(t.conditions) && t.conditions.length > 0 ? t.conditions.slice(0, 4) : ['machines_idle'],
            idleMinutes: Math.max(1, Math.min(240, Math.round(Number(t.idleMinutes) || 10))),
            cooldownMin: Math.max(5, Math.min(1440, Math.round(Number(t.cooldownMin) || 180))),
            maxRunsPerDay: Math.max(0, Math.min(200, Math.round(Number(t.maxRunsPerDay ?? 4))))
          };
        }
      }
      return out;
    }
    case 'enable_always_on_247':
      return {
        powerPlan: ['performance', 'balanced', ''].includes(String(p.powerPlan || '')) ? String(p.powerPlan || '') : ''
      };
    case 'setup_autostart_firewall':
      return {};
    case 'install_software': {
      const id = String(p.id || '').trim();
      if (!ALLOWED_INSTALL_IDS.has(id)) return null;
      return { id };
    }
    case 'start_ollama':
    case 'start_strata':
      return {};
    case 'setup_cloudflare_quick':
      return {};
    case 'setup_cloudflare_token': {
      const rawTok = String(p.token || '').trim();
      const hasSecret = Boolean(secrets?.cfTunnelToken) || Boolean(p.useProvidedToken);
      const tokenPreview = rawTok && !rawTok.includes('{{')
        ? maskSecretToken(rawTok)
        : (secrets?.cfTunnelToken ? maskSecretToken(secrets.cfTunnelToken) : (p.tokenPreview || ''));
      let publicUrl = '';
      if (typeof p.publicUrl === 'string' && p.publicUrl.trim()) {
        try {
          publicUrl = normalizeEndpointUrl(p.publicUrl.trim());
        } catch {}
      }
      return {
        useProvidedToken: hasSecret || rawTok.includes('{{CF_TUNNEL_TOKEN}}'),
        reuseSavedToken: Boolean(p.reuseSavedToken),
        hasToken: hasSecret || Boolean(p.reuseSavedToken) || Boolean(p.hasToken),
        tokenPreview,
        publicUrl
      };
    }
    case 'setup_cloudflare_domain': {
      const dom = String(p.domain || '')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .replace(/:\d+$/, '')
        .toLowerCase();
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(dom)) {
        return null;
      }
      const tunnelName = /^[a-z0-9][a-z0-9_-]{1,48}$/i.test(String(p.tunnelName || '').trim())
        ? String(p.tunnelName).trim()
        : 'tunlink-hub';
      return { domain: dom, tunnelName };
    }
    case 'stop_cloudflare_tunnel':
    case 'verify_online_health':
      return {};
    default:
      return null;
  }
}

export function sanitizeAutoConfigPlan(rawPlan = {}, snapshot = {}, secrets = {}) {
  const rawSteps = Array.isArray(rawPlan?.steps) ? rawPlan.steps : [];
  const sanitizedSteps = [];
  const seenKey = new Set();

  for (const s of rawSteps) {
    const action = String(s?.action || '').trim();
    if (!ALLOWED_AUTOCONFIG_ACTIONS.has(action)) continue;
    const params = sanitizeParamsForAction(action, s?.params || {}, secrets);
    if (params === null) continue;
    if (action === 'update_tunlink_config' && Object.keys(params).length === 0) continue;

    const dedupKey = action === 'install_software' ? `${action}:${params.id}` : action;
    if (seenKey.has(dedupKey) && action !== 'configure_daily_tasks') continue;
    seenKey.add(dedupKey);

    const risk = ['low', 'admin', 'browser'].includes(s?.risk)
      ? s.risk
      : (action === 'setup_cloudflare_domain' ? 'browser' : (action === 'setup_autostart_firewall' && snapshot?.platform !== 'darwin' ? 'admin' : 'low'));

    sanitizedSteps.push({
      id: String(s?.id || `${action}:${sanitizedSteps.length + 1}`),
      action,
      title: String(s?.title || action).trim().slice(0, 120),
      reason: String(s?.reason || '').trim().slice(0, 260),
      params,
      risk,
      enabled: s?.enabled !== false
    });
  }

  return {
    ok: true,
    plannerSource: rawPlan?.plannerSource === 'ai' ? 'ai' : 'heuristic',
    summary: String(rawPlan?.summary || '').trim().slice(0, 400),
    warnings: Array.isArray(rawPlan?.warnings) ? rawPlan.warnings.map((w) => String(w).slice(0, 300)).filter(Boolean) : [],
    questions: Array.isArray(rawPlan?.questions) ? rawPlan.questions.map((q) => String(q).slice(0, 300)).filter(Boolean) : [],
    steps: sanitizedSteps
  };
}

export async function generateLocalAutoConfigPlan({
  idea = '',
  snapshot = {},
  aiCallFn = null,
  overrides = {},
  useAi = true
} = {}) {
  const { sanitizedIdea, secrets } = redactSecretsForPlanning(idea, overrides);
  const effectiveOverrides = {
    ...(overrides && typeof overrides === 'object' ? overrides : {}),
    cfTunnelToken: secrets.cfTunnelToken || overrides?.cfTunnelToken || ''
  };
  const heuristic = buildHeuristicAutoConfigPlan(sanitizedIdea, snapshot, effectiveOverrides);

  if (!useAi || typeof aiCallFn !== 'function' || sanitizedIdea.length < 6) {
    return sanitizeAutoConfigPlan(heuristic, snapshot, secrets);
  }

  const systemPrompt = [
    'Bạn là Bộ lập kế hoạch Cấu hình TunLink Local (JSON only).',
    `Chỉ được phép chọn action trong danh sách: ${Array.from(ALLOWED_AUTOCONFIG_ACTIONS).join(', ')}.`,
    `ID phần mềm hợp lệ cho install_software: ${Array.from(ALLOWED_INSTALL_IDS).join(', ')}.`,
    'TUYỆT ĐỐI không sinh lệnh shell, không bịa mật khẩu/token.',
    'Trả về DUY NHẤT 1 JSON object có dạng:',
    '{"summary":"...","warnings":[],"questions":[],"steps":[{"action":"...","title":"...","reason":"...","params":{}}]}'
  ].join('\n');

  const compactSnapshot = {
    nodeName: snapshot.nodeName,
    platform: snapshot.platform,
    readinessScore: snapshot.readinessScore,
    configSummary: snapshot.configSummary,
    cloudflare: {
      cloudflaredInstalled: snapshot?.cloudflare?.cloudflaredInstalled,
      status: snapshot?.cloudflare?.status,
      mode: snapshot?.cloudflare?.mode,
      publicUrl: snapshot?.cloudflare?.publicUrl,
      hasCfToken: snapshot?.cloudflare?.hasCfToken
    },
    ollama: {
      installed: snapshot?.ollama?.installed,
      available: snapshot?.ollama?.available,
      models: (snapshot?.ollama?.models || []).slice(0, 8)
    },
    watchdog: { enabled: snapshot?.watchdog?.enabled }
  };

  const prompt = [
    `Ý tưởng người dùng: ${sanitizedIdea}`,
    overrides?.customDomain ? `Tên miền người dùng nhập sẵn: ${overrides.customDomain}` : '',
    secrets.cfTunnelToken ? 'Người dùng đã cung cấp Cloudflare Tunnel Token ({{CF_TUNNEL_TOKEN}}).' : '',
    `Trạng thái máy local hiện tại:\n${JSON.stringify(compactSnapshot)}`
  ].filter(Boolean).join('\n\n');

  try {
    const aiOut = await Promise.race([
      aiCallFn({ systemPrompt, prompt }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('AI planning timeout')), 22000))
    ]);
    const parsed = extractJsonObject(typeof aiOut === 'string' ? aiOut : (aiOut?.reply || ''));
    if (parsed && Array.isArray(parsed.steps) && parsed.steps.length > 0) {
      const mergedSteps = [...parsed.steps];
      const aiActions = new Set(mergedSteps.map((s) => s?.action));
      // Preserve critical deterministic steps (like explicit domain/token, install cloudflared, health check)
      for (const hs of heuristic.steps) {
        const needPreserve =
          hs.action === 'verify_online_health' ||
          hs.action === 'setup_cloudflare_token' ||
          hs.action === 'setup_cloudflare_domain' ||
          (hs.action === 'install_software' && hs.params?.id === 'cloudflared') ||
          (!aiActions.has(hs.action) && ['enable_always_on_247', 'setup_autostart_firewall'].includes(hs.action));
        if (needPreserve && !aiActions.has(hs.action)) {
          mergedSteps.push(hs);
          aiActions.add(hs.action);
        }
      }

      // Ensure cloudflared install precedes any Cloudflare start step
      const cfStartIdx = mergedSteps.findIndex((s) => ['setup_cloudflare_quick', 'setup_cloudflare_token', 'setup_cloudflare_domain'].includes(s?.action));
      const cfInstIdx = mergedSteps.findIndex((s) => s?.action === 'install_software' && s?.params?.id === 'cloudflared');
      if (cfStartIdx >= 0 && cfInstIdx > cfStartIdx) {
        const [instStep] = mergedSteps.splice(cfInstIdx, 1);
        mergedSteps.unshift(instStep);
      }

      const sanitized = sanitizeAutoConfigPlan(
        {
          plannerSource: 'ai',
          summary: parsed.summary || heuristic.summary,
          warnings: [...(parsed.warnings || []), ...(heuristic.warnings || [])],
          questions: [...(parsed.questions || []), ...(heuristic.questions || [])],
          steps: mergedSteps
        },
        snapshot,
        secrets
      );
      if (sanitized.steps.length > 0) return sanitized;
    }
  } catch {
    // Graceful fallback to deterministic heuristic planner
  }

  return sanitizeAutoConfigPlan(heuristic, snapshot, secrets);
}

export async function applyLocalAutoConfigPlan({
  steps = [],
  deps = {},
  secrets = {},
  sudoPassword = ''
} = {}) {
  const {
    config,
    saveConfig,
    tunnel,
    discovery,
    updater,
    autoPush,
    watchdog,
    dailyTasks,
    swarmAlliance,
    desktopTunnelClient,
    startLocalOllama,
    switchOllamaModel,
    invalidateSystemProfileCache,
    installMachineSoftware,
    executeMachineSettingAction,
    setupCloudflareNamedDomain,
    clearCloudflaredCache,
    getAppVersion
  } = deps;

  if (!config || typeof saveConfig !== 'function') {
    throw new Error('Thiếu cấu hình máy chủ cục bộ để áp dụng cài đặt.');
  }

  const sanitized = sanitizeAutoConfigPlan({ steps }, { platform: process.platform }, secrets);
  const selectedSteps = sanitized.steps.filter((s) => s.enabled !== false);
  const results = [];

  for (const step of selectedSteps) {
    const p = step.params || {};
    try {
      if (step.action === 'update_tunlink_config') {
        const applied = [];
        if (p.nodeName) { config.nodeName = p.nodeName; applied.push(`Tên máy: ${p.nodeName}`); }
        if (p.defaultModel) { config.defaultModel = p.defaultModel; applied.push(`Model mặc định: ${p.defaultModel}`); }
        if (p.ollamaNumCtx !== undefined) { config.ollamaNumCtx = p.ollamaNumCtx; applied.push(`Ngữ cảnh: ${p.ollamaNumCtx || 'Tự động'}`); }
        if (p.chatContextMessages !== undefined) { config.chatContextMessages = p.chatContextMessages; applied.push(`Nhớ chat: ${p.chatContextMessages} tin`); }
        if (typeof p.autoModelSwitch === 'boolean') { config.autoModelSwitch = p.autoModelSwitch; applied.push(`Tự xoay model: ${p.autoModelSwitch ? 'BẬT' : 'TẮT'}`); }
        if (typeof p.autoUpdate === 'boolean') { config.autoUpdate = p.autoUpdate; applied.push(`Auto-Update: ${p.autoUpdate ? 'BẬT' : 'TẮT'}`); }
        if (p.autoUpdateIntervalMin !== undefined) { config.autoUpdateIntervalMin = p.autoUpdateIntervalMin; }
        if (typeof p.clipboardSync === 'boolean') { config.clipboardSync = p.clipboardSync; applied.push(`Clipboard Sync: ${p.clipboardSync ? 'BẬT' : 'TẮT'}`); }
        if (typeof p.enableLanBroadcast === 'boolean') { config.enableLanBroadcast = p.enableLanBroadcast; applied.push(`LAN Broadcast: ${p.enableLanBroadcast ? 'BẬT' : 'TẮT'}`); }
        if (typeof p.logRetentionEnabled === 'boolean' || p.logRetentionDays !== undefined) {
          config.logRetention = {
            ...(config.logRetention || { enabled: false, days: 14, lastCleanupAt: null }),
            ...(typeof p.logRetentionEnabled === 'boolean' ? { enabled: p.logRetentionEnabled } : {}),
            ...(p.logRetentionDays !== undefined ? { days: p.logRetentionDays } : {})
          };
          applied.push(`Dọn log: ${config.logRetention.enabled ? `${config.logRetention.days} ngày` : 'TẮT'}`);
        }
        saveConfig(config);
        discovery?.broadcastOnce?.();
        desktopTunnelClient?.pushProfilesNow?.().catch?.(() => {});
        updater?.scheduleLoop?.();
        autoPush?.start?.();
        if (p.ollamaNumCtx && p.ollamaNumCtx >= 1024 && config.activeModel && typeof switchOllamaModel === 'function') {
          await switchOllamaModel(config.ollamaUrl, {
            model: config.activeModel,
            preload: true,
            unloadOthers: false,
            numCtx: config.ollamaNumCtx
          }).catch(() => {});
        }
        invalidateSystemProfileCache?.();
        results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: applied.join(' • ') || 'Đã lưu cấu hình TunLink.' });
        continue;
      }

      if (step.action === 'configure_lead_ai') {
        config.leadAi = {
          nodeId: config.nodeId,
          engine: p.engine || 'local-ai',
          model: p.model || config.activeModel || config.defaultModel || ''
        };
        saveConfig(config);
        results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: `Đã đặt Trợ lý AI điều phối chính: ${config.leadAi.engine} (${config.leadAi.model || 'auto'}).` });
        continue;
      }

      if (step.action === 'configure_alliance_defaults') {
        if (!swarmAlliance?.setDefaultChatAlliance) {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Module Liên minh chưa sẵn sàng.' });
          continue;
        }
        swarmAlliance.setDefaultChatAlliance({ enabled: Boolean(p.enabled), scope: p.scope || 'private-only' });
        results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: `Mặc định Liên minh: ${p.enabled ? 'BẬT' : 'TẮT'} (${p.scope || 'private-only'}).` });
        continue;
      }

      if (step.action === 'configure_watchdog') {
        if (!watchdog?.updateSettings) {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Watchdog chưa được khởi tạo.' });
          continue;
        }
        watchdog.updateSettings({
          enabled: p.enabled !== false,
          autoHealSelf: p.autoHealSelf !== false,
          autoHealPeers: p.autoHealPeers !== false,
          autoWolOfflinePeers: Boolean(p.autoWolOfflinePeers)
        });
        const addedApps = [];
        if (Array.isArray(p.presets) && typeof watchdog.addWatchedApp === 'function') {
          const existingNames = new Set((watchdog.settings?.watchedApps || []).map((a) => String(a.name || '').toLowerCase()));
          for (const presetName of p.presets) {
            const preset = APP_WATCH_PRESETS.find((x) => x.name === presetName);
            if (!preset || existingNames.has(preset.name.toLowerCase())) continue;
            watchdog.addWatchedApp({ ...preset, enabled: true, autoRestart: true });
            addedApps.push(preset.name);
          }
        }
        results.push({
          id: step.id,
          action: step.action,
          title: step.title,
          status: 'done',
          message: `Đã bật Watchdog tự hồi phục 24/24${addedApps.length ? ` + giám sát ${addedApps.join(', ')}` : ''}.`
        });
        continue;
      }

      if (step.action === 'configure_daily_tasks') {
        if (!dailyTasks) {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Daily Tasks chưa sẵn sàng.' });
          continue;
        }
        dailyTasks.updateSettings?.({ schedulerEnabled: p.schedulerEnabled !== false });
        let taskNote = '';
        if (p.createTask && typeof dailyTasks.saveTask === 'function') {
          const saved = dailyTasks.saveTask({
            ...p.createTask,
            scope: 'machines',
            targetNodeIds: [config.nodeId],
            enabled: true
          });
          taskNote = ` + đã tạo task "${saved.title}"`;
        }
        results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: `Đã bật Daily Task Scheduler${taskNote}.` });
        continue;
      }

      if (step.action === 'enable_always_on_247') {
        if (typeof executeMachineSettingAction !== 'function') {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Không có trình điều khiển nguồn máy.' });
          continue;
        }
        const out = await executeMachineSettingAction('always_on_mode');
        if (p.powerPlan === 'performance') {
          await executeMachineSettingAction('power_plan_performance').catch(() => {});
        } else if (p.powerPlan === 'balanced') {
          await executeMachineSettingAction('power_plan_balanced').catch(() => {});
        }
        results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: out?.message || 'Đã bật chế độ Treo máy 24/7.' });
        continue;
      }

      if (step.action === 'setup_autostart_firewall') {
        if (typeof installMachineSoftware !== 'function') {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Không có trình cài đặt hệ thống.' });
          continue;
        }
        const out = await installMachineSoftware({ id: 'tunlink-autostart', sudoPassword });
        if (out?.needsSudoPassword) {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', needsSudoPassword: true, message: out.error || 'Cần mật khẩu sudo để bật Auto-Start trên Linux.' });
        } else {
          results.push({ id: step.id, action: step.action, title: step.title, status: out?.ok ? 'done' : 'warning', message: out?.message || out?.error || 'Đã cấu hình Auto-Start & Firewall.' });
        }
        continue;
      }

      if (step.action === 'install_software') {
        if (typeof installMachineSoftware !== 'function') {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Không có trình cài đặt phần mềm.' });
          continue;
        }
        const out = await installMachineSoftware({ id: p.id, sudoPassword });
        if (p.id === 'cloudflared') {
          clearCloudflaredCache?.();
        }
        if (out?.needsSudoPassword) {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', needsSudoPassword: true, message: out.error || `Cần mật khẩu sudo để cài ${p.id}.` });
        } else {
          results.push({ id: step.id, action: step.action, title: step.title, status: out?.ok ? 'done' : 'warning', message: out?.message || out?.error || `Đã cài ${p.id}.` });
        }
        continue;
      }

      if (step.action === 'start_ollama') {
        if (typeof startLocalOllama !== 'function') {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Chưa hỗ trợ khởi động Ollama.' });
          continue;
        }
        const out = await startLocalOllama(config.ollamaUrl);
        invalidateSystemProfileCache?.();
        results.push({ id: step.id, action: step.action, title: step.title, status: out?.ok ? 'done' : 'warning', message: out?.message || out?.error || 'Đã khởi động Ollama.' });
        continue;
      }

      if (step.action === 'start_strata') {
        const out = await startLocalStrata(config.strataUrl || 'http://127.0.0.1:11435');
        invalidateSystemProfileCache?.();
        results.push({ id: step.id, action: step.action, title: step.title, status: out?.ok ? 'done' : 'warning', message: out?.message || out?.error || 'Đã khởi động Strata AI.' });
        continue;
      }

      if (step.action === 'setup_cloudflare_quick') {
        clearCloudflaredCache?.();
        const st = await tunnel.startQuickTunnel();
        if (st?.status === 'running' && st.quickUrl) {
          config.tunnelMode = 'quick';
          saveConfig(config);
          discovery?.broadcastOnce?.();
          results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: `Đã mở Quick Tunnel: ${st.quickUrl}` });
        } else {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: st?.lastError || 'Không khởi động được Cloudflare Quick Tunnel.' });
        }
        continue;
      }

      if (step.action === 'setup_cloudflare_token') {
        clearCloudflaredCache?.();
        const tokenToUse = String(secrets?.cfTunnelToken || (p.reuseSavedToken ? config.cfTunnelToken : '') || '').trim();
        if (!tokenToUse) {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Thiếu Cloudflare Tunnel Token để kích hoạt Named Tunnel.' });
          continue;
        }
        config.cfTunnelToken = tokenToUse;
        config.tunnelMode = 'named';
        if (p.publicUrl) config.publicUrl = p.publicUrl;
        saveConfig(config);
        const st = await tunnel.startNamedTunnel(tokenToUse, { waitForRegisteredMs: 12000 });
        discovery?.broadcastOnce?.();
        results.push({
          id: step.id,
          action: step.action,
          title: step.title,
          status: st?.status === 'running' ? 'done' : 'warning',
          message: st?.status === 'running'
            ? `Đã bật Named Tunnel bằng Token (${maskSecretToken(tokenToUse)})${config.publicUrl ? ` → ${config.publicUrl}` : ''}.`
            : (st?.lastError || 'Đã lưu Token nhưng tunnel chưa kết nối ổn định.')
        });
        continue;
      }

      if (step.action === 'setup_cloudflare_domain') {
        clearCloudflaredCache?.();
        if (typeof setupCloudflareNamedDomain !== 'function') {
          results.push({ id: step.id, action: step.action, title: step.title, status: 'warning', message: 'Không có trình cấu hình tên miền Cloudflare.' });
          continue;
        }
        const domRes = await setupCloudflareNamedDomain({
          domain: p.domain,
          tunnelName: p.tunnelName || 'tunlink-hub',
          httpPort: config.httpPort || 48788,
          allowInteractiveLogin: true
        });
        if (!domRes?.ok) {
          results.push({
            id: step.id,
            action: step.action,
            title: step.title,
            status: 'warning',
            needsCloudflareLogin: Boolean(domRes?.needsCloudflareLogin),
            message: domRes?.message || 'Chưa hoàn tất cấu hình tên miền Cloudflare.'
          });
          continue;
        }
        config.publicUrl = domRes.publicUrl;
        config.tunnelMode = 'config';
        config.cfTunnelName = domRes.tunnelName;
        config.cfTunnelConfig = domRes.configPath;
        saveConfig(config);
        const st = await tunnel.startConfigTunnel({
          configPath: domRes.configPath,
          tunnelName: domRes.tunnelName,
          waitForRegisteredMs: 12000
        });
        if (st?.status === 'running' && typeof tunnel.waitUntilReachable === 'function') {
          await tunnel.waitUntilReachable(domRes.publicUrl, 12000).catch(() => false);
        }
        discovery?.broadcastOnce?.();
        results.push({
          id: step.id,
          action: step.action,
          title: step.title,
          status: st?.status === 'running' ? 'done' : 'warning',
          message: st?.status === 'running'
            ? `Đã trỏ DNS & bật HTTPS cố định: ${domRes.publicUrl}`
            : `Đã ghi cấu hình ${domRes.publicUrl} (${st?.lastError || 'đang chờ kết nối Cloudflare'})`
        });
        continue;
      }

      if (step.action === 'stop_cloudflare_tunnel') {
        config.tunnelMode = 'manual';
        saveConfig(config);
        tunnel?.stop?.();
        discovery?.broadcastOnce?.();
        results.push({ id: step.id, action: step.action, title: step.title, status: 'done', message: 'Đã dừng Cloudflare Tunnel và chuyển về chế độ LAN nội bộ.' });
        continue;
      }

      if (step.action === 'verify_online_health') {
        const portNum = config.httpPort || 48788;
        const localUrl = `http://127.0.0.1:${portNum}/api/health`;
        let localOk = false;
        try {
          const r = await fetch(localUrl, { signal: AbortSignal.timeout(4000) });
          localOk = r.ok;
        } catch {}

        const publicUrl = tunnel?.getActivePublicUrl?.() || '';
        let publicOk = false;
        if (publicUrl) {
          try {
            const r = await fetch(`${publicUrl}/api/health`, { signal: AbortSignal.timeout(6000) });
            publicOk = r.ok;
          } catch {}
        }

        const msgParts = [localOk ? `Local :${portNum} OK` : `Local :${portNum} chưa phản hồi`];
        if (publicUrl) {
          msgParts.push(publicOk ? `Cloudflare ${publicUrl} Online ✅` : `Cloudflare ${publicUrl} đang đồng bộ DNS`);
        } else {
          msgParts.push('Chưa có Public URL');
        }
        results.push({
          id: step.id,
          action: step.action,
          title: step.title,
          status: localOk && (!publicUrl || publicOk) ? 'done' : 'warning',
          message: msgParts.join(' • ')
        });
      }
    } catch (err) {
      results.push({
        id: step.id,
        action: step.action,
        title: step.title,
        status: 'error',
        message: err?.message || 'Thực thi bước thất bại.'
      });
    }
  }

  const snapshot = await collectLocalAutoConfigSnapshot(deps);
  const doneCount = results.filter((r) => r.status === 'done').length;
  const warningCount = results.filter((r) => r.status === 'warning').length;
  const errorCount = results.filter((r) => r.status === 'error').length;
  const livePublicUrl = snapshot?.cloudflare?.activePublicUrl || snapshot?.cloudflare?.publicUrl || '';
  const ver = typeof getAppVersion === 'function' ? getAppVersion() : '';

  const lines = [
    `🛠️ **Tự động cài đặt TunLink (${snapshot.nodeName}${ver ? ` v${ver}` : ''})**`,
    `- Kết quả: **${doneCount} hoàn tất**${warningCount ? ` • ⚠️ ${warningCount} lưu ý` : ''}${errorCount ? ` • ❌ ${errorCount} lỗi` : ''} • Mức sẵn sàng 24/24: **${snapshot.readinessScore}%**`,
    livePublicUrl ? `- 🌐 Link Online 24/24 (Cloudflare): \`${livePublicUrl}\`` : '- 🏠 Chế độ mạng hiện tại: Nội bộ LAN',
    '',
    ...results.map((r) => {
      const icon = r.status === 'done' ? '✅' : r.status === 'warning' ? '⚠️' : '❌';
      return `${icon} **${r.title}**: ${r.message}`;
    })
  ];

  return {
    ok: errorCount === 0,
    doneCount,
    warningCount,
    errorCount,
    livePublicUrl,
    results,
    snapshot,
    chatSummaryMarkdown: lines.join('\n')
  };
}
