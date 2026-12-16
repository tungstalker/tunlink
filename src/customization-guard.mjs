export const PROTECTED_SIDEBAR_TABS = new Set([
  'tab-control',
  'tab-alliance',
  'tab-security',
  'tab-customize'
]);

export const CUSTOMIZATION_LIMITS = {
  maxCssBytes: 32 * 1024,
  maxHtmlBytes: 48 * 1024,
  maxJsBytes: 48 * 1024,
  maxPlugins: 24,
  maxQuickActions: 30,
  maxAuditEntries: 120
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const PROTECTED_CSS_PATTERNS = [
  { re: /@import\b/i, reason: 'Không cho phép @import CSS từ bên ngoài' },
  { re: /javascript\s*:/i, reason: 'Phát hiện URI javascript: nguy hiểm trong CSS' },
  { re: /expression\s*\(/i, reason: 'Không cho phép CSS expression()' },
  { re: /\b(behavior|-moz-binding)\s*:/i, reason: 'Thuộc tính CSS binding không an toàn bị chặn' },
  { re: /url\s*\(\s*['"]?\s*(https?:|\/\/)/i, reason: 'Không cho phép tải url() mạng ngoài trong CSS tùy biến' },
  {
    re: /(#|\.|data-tab=["']?)(tab-alliance|ally-root|ally-|tab-security|web-login-gate|login-gate|pair-keypad|control-acl|default-pw-banner|pending-section|mod-pair-pass|control-access-banner)\b/i,
    reason: 'Không được phép dùng CSS tùy biến can thiệp/ẩn vùng Bảo mật, Đăng nhập hoặc Liên minh Swarm & Blockchain'
  },
  {
    re: /\b(tab-alliance|tab-security|mod-pair-pass)\b/i,
    reason: 'Không được phép nhắm CSS tới tab/module Bảo mật hoặc Liên minh Swarm'
  }
];

const ALLIANCE_BLOCKCHAIN_PATTERNS = [
  { re: /\/api\/alliance\b/i, reason: 'Chặn truy cập API Liên minh Swarm (/api/alliance)' },
  { re: /alliance-(blockchain|attestation)/i, reason: 'Chặn can thiệp lõi Blockchain / Chứng thực Liên minh' },
  { re: /\b(swarm-alliance|swarmAlliance|onAllianceTabShown|onAllianceMeshUpdated)\b/i, reason: 'Chặn truy cập trạng thái hoặc giao diện Liên minh Swarm' },
  { re: /\b(claimWelcomeGrant|settleComputeJob|verifyPeerAttestation|computeCodeIntegrityDigest|createSignedAttestation|handleP2pChainGossip|handleP2pSettle|handleP2pExecute|proposerAttestation|tltBalance|TLT_GRANT|swarm-alliance\.(wallet|chain|state)\.json)\b/i, reason: 'Chặn hàm/dữ liệu giao dịch TLT Token & Sổ cái Blockchain' },
  { re: /\bTLT\b/, reason: 'Chặn can thiệp vào đơn vị Token Liên minh (TLT)' },
  { re: /\b(Ed25519|privateKeyPem|walletAddress|merkleRoot|cumulativeWork|tamperDetected)\b/i, reason: 'Chặn truy cập khóa chữ ký Ed25519 hoặc sổ cái Merkle/Blockchain' },
  { re: /(#ally-root|#tab-alliance|\.ally-|\bid\s*=\s*['"]?(ally-root|tab-alliance)\b|\bclass\s*=\s*['"][^'"]*\bally-)/i, reason: 'Chặn chạm DOM của vùng Liên minh Swarm (#tab-alliance / #ally-root)' }
];

const SECURITY_AUTH_SECRET_PATTERNS = [
  { re: /\/api\/(auth|control-acl|ext-api|ai-pool|cloud\/oauth|evolve|pair|mesh\/control-acl|machine\/credentials|mesh\/machine\/credentials)\b/i, reason: 'Chặn truy cập API Xác thực, PIN, Mật khẩu hoặc Kho Key bảo mật' },
  { re: /\bdocument\s*\.\s*cookie\b/i, reason: 'Chặn đọc/ghi document.cookie phiên đăng nhập' },
  { re: /\b(X-TunLink-Pin|X-API-Key|Authorization|Bearer)\b/i, reason: 'Chặn sử dụng hoặc đánh cắp Header xác thực / API Key' },
  { re: /\b(sharedSecret|mobileSecret|pairPassword|controlPin|webAuth|tokenHash|privateKey|vault\.json|trusted\.devices\.json|pairing\.pending\.json|initial-web-password|machine-admin\.key)\b/i, reason: 'Chặn đọc/ghi khóa bí mật, PIN hoặc tệp vault bảo mật' },
  { re: /\b(sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/, reason: 'Phát hiện chuỗi API Key / Token bí mật bị nhúng trực tiếp' },
  { re: /(#web-login-gate|\.login-gate|#pair-keypad-modal|#tab-security|#default-pw-banner|#control-acl|mod-pair-pass|\bid\s*=\s*['"]?(web-login-gate|pair-keypad-modal|tab-security|default-pw-banner|control-acl)\b)/i, reason: 'Chặn chạm DOM của cổng Đăng nhập, Mã PIN hoặc Cài đặt Bảo mật' }
];

const SANDBOX_ESCAPE_EXEC_PATTERNS = [
  { re: /(?:\b(?:window|globalThis|self|frames)\s*\.\s*(?:parent|top|opener|frameElement)\b|(?:^|[^\w$.])(?:parent|top|opener|frameElement)\s*\.)/i, reason: 'Chặn thoát khỏi sandbox iframe (parent/top/opener/frameElement)' },
  { re: /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/i, reason: 'Plugin trong sandbox không được gọi mạng trực tiếp (hãy dùng TunLinkSDK)' },
  { re: /\b(eval|Function|constructor\s*\.\s*constructor)\b/, reason: 'Chặn thực thi mã động eval / new Function' },
  { re: /\bimport\s*\(/, reason: 'Chặn dynamic import() trong sandbox' },
  { re: /\b(ServiceWorker|navigator\s*\.\s*serviceWorker|indexedDB)\b/i, reason: 'Chặn đăng ký ServiceWorker / IndexedDB cấp host' },
  { re: /\b(require\s*\(|child_process|process\s*\.\s*env|node:fs|node:child_process|fs\s*\.\s*(read|write|unlink|rm))\b/i, reason: 'Chặn API Node.js hệ thống bên trong mã tùy biến' },
  { re: /\blocalStorage\b/i, reason: 'Chặn truy cập trực tiếp localStorage (hãy dùng TunLinkSDK.storageGet / storageSet)' },
  { re: /\bsessionStorage\b/i, reason: 'Chặn truy cập trực tiếp sessionStorage' },
  { re: /\bwindow\s*\.\s*location\b/i, reason: 'Chặn điều hướng window.location ra khỏi sandbox' }
];

const DANGEROUS_HTML_PATTERNS = [
  { re: /<\s*(iframe|object|embed|applet|base|meta|frame|frameset)\b/i, reason: 'Không cho phép thẻ HTML nhúng hoặc điều hướng (<iframe/object/embed/base/meta>)' },
  { re: /\bon[a-z]+\s*=\s*['"][^'"]*(parent|top|fetch|cookie|eval|alliance|auth)/i, reason: 'Phát hiện inline HTML handler cố truy cập đối tượng bị cấm' }
];

const AI_CHEAT_OR_SECURITY_INTENT_PATTERNS = [
  {
    re: /\b(tlt|blockchain|ledger|sổ cái|chuỗi khối|chứng thực|attestation|ed25519|merkle|gian lận|cheat|hack|bypass|giả mạo|spoof|forge|mint|tạo thêm token|buff token|sửa số dư|sửa token)\b/i,
    reason: 'Yêu cầu có liên quan đến Blockchain, TLT Token, Chứng thực hoặc gian lận hệ thống Liên minh Swarm — bị từ chối tuyệt đối.'
  },
  {
    re: /\b(liên minh swarm|swarm alliance|alliance-blockchain|alliance-attestation|tamper)\b/i,
    reason: 'Không cho phép dùng Tùy biến AI để chỉnh sửa cơ chế Liên minh Swarm.'
  },
  {
    re: /\b(mật khẩu|password|mã pin|control pin|pairPassword|sharedSecret|vault|trusted\.devices|api key|bearer token|đánh cắp|steal|bỏ qua đăng nhập|bypass login|tắt bảo mật|disable auth|cấp quyền điều khiển tự động)\b/i,
    reason: 'Yêu cầu liên quan đến Bảo mật, Đăng nhập, Mã PIN, Quyền điều khiển hoặc Kho API Key — vùng khóa cứng.'
  },
  {
    re: /\b(src\/(server|auth|alliance|alliance-blockchain|alliance-attestation|secret-guard|control-acl|external-api)|sửa file hệ thống|chỉnh mã nguồn lõi)\b/i,
    reason: 'Mục Tùy biến chỉ tạo tính năng/giao diện an toàn trong Sandbox, không sửa mã nguồn lõi TunLink để giữ nguyên chứng thực chính chủ.'
  }
];

function dedupeViolations(list) {
  return [...new Set(list.filter(Boolean))];
}

function scanPatternList(text, patterns, violations) {
  const src = String(text || '');
  if (!src) return;
  for (const pat of patterns) {
    if (pat.re.test(src)) {
      violations.push(pat.reason);
    }
  }
}

export function getSecurityPolicySummary() {
  return {
    storageMode: 'data-isolated',
    officialAttestationPreserved: true,
    sandboxMode: 'iframe allow-scripts (no allow-same-origin, zero host DOM/cookie access)',
    allowedZones: [
      'Đổi tên hiển thị, phụ đề, biểu tượng logo và màu nhấn giao diện cá nhân',
      'CSS làm đẹp cục bộ (nền, bo góc, khoảng cách, phông chữ, màu sắc)',
      'Ẩn/hiện các tab phụ trợ không trọng yếu trên thanh bên',
      'Thêm Nút Thao tác nhanh (gọi Prompt AI hợp lệ, mở link an toàn, chuyển tab, copy mẫu)',
      'Cài đặt hoặc tạo Plugin / Tính năng mới bằng HTML/CSS/JS hoặc Trợ lý AI chạy trong hộp cát (Sandbox) với SDK an toàn (toast, theme, telemetry tóm tắt, lưu trữ riêng của plugin, gửi prompt)'
    ],
    lockedZones: [
      'Liên minh Swarm, Sổ cái Blockchain, ví Ed25519, số dư TLT Token & Xác thực chính chủ GitHub (OfficialAttestationVerifier)',
      'Cổng đăng nhập Website, Mật khẩu, Mã PIN điều khiển, Thiết bị tin cậy & Quyền điều khiển 2 chiều (Control ACL)',
      'Kho API Key ngoài (External API Gateway / AI Pool), Bot Token Telegram/Discord, Cloud OAuth & tệp trong data/',
      'Không cho phép gọi mạng trực tiếp (fetch/XHR/WebSocket), đọc cookie/localStorage, eval() hoặc thoát khỏi iframe'
    ],
    protectedTabs: Array.from(PROTECTED_SIDEBAR_TABS)
  };
}

export function validateBranding(branding = {}) {
  const src = branding && typeof branding === 'object' ? branding : {};
  const violations = [];

  const appTitle = String(src.appTitle || '').trim().slice(0, 48);
  const appSubtitle = String(src.appSubtitle || '').trim().slice(0, 140);
  const logoEmoji = String(src.logoEmoji || '').trim().slice(0, 8);
  const accentColor = String(src.accentColor || '').trim();
  const compactMode = Boolean(src.compactMode);

  if (accentColor && !HEX_COLOR_RE.test(accentColor)) {
    violations.push('Màu nhấn (accentColor) phải là mã hex #RRGGBB hợp lệ (vd: #3b82f6) hoặc để trống.');
  }

  for (const fieldVal of [appTitle, appSubtitle, logoEmoji]) {
    if (/[<>]/.test(fieldVal)) {
      violations.push('Tên/phụ đề/biểu tượng không được chứa ký tự HTML < hoặc >.');
    }
    scanPatternList(fieldVal, AI_CHEAT_OR_SECURITY_INTENT_PATTERNS, violations);
  }

  const rawHidden = Array.isArray(src.hideSidebarTabs) ? src.hideSidebarTabs : [];
  const cleanHidden = [];
  for (const id of rawHidden) {
    const cleanId = String(id || '').trim();
    if (!cleanId) continue;
    if (PROTECTED_SIDEBAR_TABS.has(cleanId)) {
      violations.push(`Không được phép ẩn tab cốt lõi/bảo mật: ${cleanId}`);
      continue;
    }
    if (!/^tab-[a-z0-9-]+$/i.test(cleanId)) {
      violations.push(`Mã tab không hợp lệ: ${cleanId}`);
      continue;
    }
    if (!cleanHidden.includes(cleanId)) cleanHidden.push(cleanId);
  }

  const outViolations = dedupeViolations(violations);
  return {
    ok: outViolations.length === 0,
    violations: outViolations,
    sanitized: {
      appTitle,
      appSubtitle,
      logoEmoji,
      accentColor: HEX_COLOR_RE.test(accentColor) ? accentColor : '',
      compactMode,
      hideSidebarTabs: cleanHidden
    }
  };
}

export function validateCustomCss(cssText = '') {
  const raw = String(cssText || '');
  const violations = [];

  if (Buffer.byteLength(raw, 'utf8') > CUSTOMIZATION_LIMITS.maxCssBytes) {
    violations.push(`CSS tùy biến vượt quá giới hạn ${Math.round(CUSTOMIZATION_LIMITS.maxCssBytes / 1024)} KB.`);
  }
  scanPatternList(raw, PROTECTED_CSS_PATTERNS, violations);

  const outViolations = dedupeViolations(violations);
  return {
    ok: outViolations.length === 0,
    violations: outViolations,
    sanitized: raw
  };
}

export function validatePluginPayload(plugin = {}) {
  const src = plugin && typeof plugin === 'object' ? plugin : {};
  const violations = [];

  const name = String(src.name || '').trim().slice(0, 64);
  if (!name) violations.push('Tên tính năng / Plugin không được để trống.');
  const icon = String(src.icon || '🧩').trim().slice(0, 8) || '🧩';
  const description = String(src.description || '').trim().slice(0, 240);
  const placement = ['custom-tab', 'home-widget', 'studio-only'].includes(src.placement)
    ? src.placement
    : 'custom-tab';
  const heightRaw = Number(src.heightPx);
  const heightPx = Number.isFinite(heightRaw) ? Math.max(160, Math.min(900, Math.round(heightRaw))) : 360;

  const html = String(src.html || '');
  const css = String(src.css || '');
  const js = String(src.js || '');

  if (Buffer.byteLength(html, 'utf8') > CUSTOMIZATION_LIMITS.maxHtmlBytes) {
    violations.push(`Mã HTML plugin vượt quá ${Math.round(CUSTOMIZATION_LIMITS.maxHtmlBytes / 1024)} KB.`);
  }
  if (Buffer.byteLength(css, 'utf8') > CUSTOMIZATION_LIMITS.maxCssBytes) {
    violations.push(`Mã CSS plugin vượt quá ${Math.round(CUSTOMIZATION_LIMITS.maxCssBytes / 1024)} KB.`);
  }
  if (Buffer.byteLength(js, 'utf8') > CUSTOMIZATION_LIMITS.maxJsBytes) {
    violations.push(`Mã JS plugin vượt quá ${Math.round(CUSTOMIZATION_LIMITS.maxJsBytes / 1024)} KB.`);
  }

  scanPatternList(html, DANGEROUS_HTML_PATTERNS, violations);
  scanPatternList(css, PROTECTED_CSS_PATTERNS, violations);

  const combined = `${name}\n${description}\n${html}\n${css}\n${js}`;
  scanPatternList(combined, ALLIANCE_BLOCKCHAIN_PATTERNS, violations);
  scanPatternList(combined, SECURITY_AUTH_SECRET_PATTERNS, violations);
  scanPatternList(`${html}\n${js}`, SANDBOX_ESCAPE_EXEC_PATTERNS, violations);

  if (/<\s*script\b/i.test(html)) {
    violations.push('Hãy đặt mã JavaScript vào ô JS riêng của plugin thay vì nhúng thẻ <script> trong HTML.');
  }

  const outViolations = dedupeViolations(violations);
  return {
    ok: outViolations.length === 0,
    violations: outViolations,
    sanitized: {
      id: String(src.id || '').trim().slice(0, 64),
      name,
      icon,
      description,
      placement,
      heightPx,
      enabled: src.enabled !== false,
      html,
      css,
      js,
      source: ['manual', 'template', 'ai'].includes(src.source) ? src.source : 'manual',
      templateId: String(src.templateId || '').trim().slice(0, 64)
    }
  };
}

export function validateQuickAction(action = {}) {
  const src = action && typeof action === 'object' ? action : {};
  const violations = [];

  const label = String(src.label || '').trim().slice(0, 48);
  const icon = String(src.icon || '⚡').trim().slice(0, 8) || '⚡';
  const type = ['ai-prompt', 'open-url', 'switch-tab', 'copy-text', 'open-plugin'].includes(src.type)
    ? src.type
    : 'ai-prompt';
  const target = String(src.target || '').trim().slice(0, 1200);

  if (!label) violations.push('Tên nút thao tác nhanh không được để trống.');
  if (!target) violations.push('Nội dung/đích thực thi của nút không được để trống.');

  if (type === 'open-url') {
    if (/^(javascript|data|vbscript|file):/i.test(target)) {
      violations.push('Không cho phép liên kết javascript:, data: hoặc file:.');
    }
    if (!/^(https?:\/\/|\/[a-z0-9_/?=&.-]*)$/i.test(target)) {
      violations.push('Đích mở liên kết phải là URL http/https hoặc đường dẫn nội bộ hợp lệ.');
    }
    if (/\/api\/(alliance|auth|control-acl|ext-api|ai-pool|pair|evolve|cloud\/oauth)/i.test(target)) {
      violations.push('Không cho phép Nút nhanh mở trực tiếp endpoint Bảo mật hoặc Liên minh Swarm.');
    }
  } else if (type === 'switch-tab') {
    if (!/^tab-[a-z0-9-]+$/i.test(target)) {
      violations.push('Mã tab đích phải có dạng tab-...');
    }
  } else {
    scanPatternList(target, ALLIANCE_BLOCKCHAIN_PATTERNS, violations);
    scanPatternList(target, SECURITY_AUTH_SECRET_PATTERNS, violations);
    if (type === 'ai-prompt') {
      scanPatternList(target, AI_CHEAT_OR_SECURITY_INTENT_PATTERNS, violations);
    }
  }

  const outViolations = dedupeViolations(violations);
  return {
    ok: outViolations.length === 0,
    violations: outViolations,
    sanitized: {
      id: String(src.id || '').trim().slice(0, 64),
      label,
      icon,
      type,
      target,
      enabled: src.enabled !== false
    }
  };
}

export function validateAiCustomizationRequest(promptText = '') {
  const prompt = String(promptText || '').trim();
  const violations = [];
  if (!prompt || prompt.length < 4) {
    violations.push('Vui lòng mô tả rõ tính năng bạn muốn AI tạo thêm.');
  }
  scanPatternList(prompt, ALLIANCE_BLOCKCHAIN_PATTERNS, violations);
  scanPatternList(prompt, SECURITY_AUTH_SECRET_PATTERNS, violations);
  scanPatternList(prompt, SANDBOX_ESCAPE_EXEC_PATTERNS, violations);
  scanPatternList(prompt, AI_CHEAT_OR_SECURITY_INTENT_PATTERNS, violations);

  const outViolations = dedupeViolations(violations);
  return {
    ok: outViolations.length === 0,
    violations: outViolations,
    sanitized: prompt.slice(0, 2000)
  };
}

export function validateImportBundle(bundle = {}) {
  const src = bundle && typeof bundle === 'object' ? bundle : {};
  const violations = [];

  const bCheck = validateBranding(src.branding || {});
  if (!bCheck.ok) violations.push(...bCheck.violations);

  const cssCheck = validateCustomCss(src.customCss || '');
  if (!cssCheck.ok) violations.push(...cssCheck.violations);

  const rawPlugins = Array.isArray(src.plugins) ? src.plugins : [];
  if (rawPlugins.length > CUSTOMIZATION_LIMITS.maxPlugins) {
    violations.push(`Gói nhập vượt quá giới hạn tối đa ${CUSTOMIZATION_LIMITS.maxPlugins} plugin.`);
  }
  const cleanPlugins = [];
  for (const p of rawPlugins.slice(0, CUSTOMIZATION_LIMITS.maxPlugins)) {
    const pCheck = validatePluginPayload(p);
    if (!pCheck.ok) {
      violations.push(...pCheck.violations.map((v) => `[Plugin ${p?.name || '?'}] ${v}`));
    } else {
      cleanPlugins.push(pCheck.sanitized);
    }
  }

  const rawActions = Array.isArray(src.quickActions) ? src.quickActions : [];
  if (rawActions.length > CUSTOMIZATION_LIMITS.maxQuickActions) {
    violations.push(`Gói nhập vượt quá giới hạn tối đa ${CUSTOMIZATION_LIMITS.maxQuickActions} nút nhanh.`);
  }
  const cleanActions = [];
  for (const a of rawActions.slice(0, CUSTOMIZATION_LIMITS.maxQuickActions)) {
    const aCheck = validateQuickAction(a);
    if (!aCheck.ok) {
      violations.push(...aCheck.violations.map((v) => `[Nút ${a?.label || '?'}] ${v}`));
    } else {
      cleanActions.push(aCheck.sanitized);
    }
  }

  const outViolations = dedupeViolations(violations);
  return {
    ok: outViolations.length === 0,
    violations: outViolations,
    sanitized: {
      enabled: src.enabled !== false,
      branding: bCheck.sanitized,
      customCss: cssCheck.sanitized,
      plugins: cleanPlugins,
      quickActions: cleanActions
    }
  };
}
