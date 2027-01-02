import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../config.mjs';
import { formatCurrentDateTimeContext } from '../swarm-self-heal.mjs';
import { classifyRoutingCategory, classifyTaskWeight } from '../capability-routing.mjs';
import { queryGuideLibraryForAi } from '../guide-library.mjs';
import { DIRECT_MODE_ANTI_FABRICATION_RULE } from '../routing/index.mjs';

export function buildDirectSystemPrompt(options = {}) {
  const safeOpts = (options && typeof options === 'object') ? options : {};
  const {
    nodeName = '',
    instruction = '',
    projectId = '',
    activeNumCtx = 8192,
    identityHotHeader = '',
    projectContextHint = '',
    cloudHint = '',
    vmHint = '',
    toolsHint = '',
    guideHint = '',
    authOtpHint = '',
    incidentHint = '',
    skillsRulesHint = '',
    memoryHint = '',
    liveTelemetryHint = '',
    activeProfileContextHint = ''
  } = safeOpts;
  const safeInstruction = (instruction !== null && instruction !== undefined) ? String(instruction) : '';
  if (safeInstruction.length > 500000) {
    throw new Error('Instruction exceeds maximum allowed length of 500,000 characters');
  }
  const dateTimeCtx = formatCurrentDateTimeContext();
  const baseLine = `Bạn là trợ lý AI của hệ thống TunLink đang chạy trên máy ${nodeName}. ${dateTimeCtx.promptLine} Trả lời ngắn gọn, rõ ràng bằng tiếng Việt. TUYỆT ĐỐI không làm qua loa, không bỏ sót ý, không viết placeholder kiểu '// ... phần còn lại', và không báo hoàn thành nếu chưa đưa đủ kết quả thực tế.`;
  const category = classifyRoutingCategory(safeInstruction);
  const weight = classifyTaskWeight(safeInstruction, { contextLength: safeInstruction.length });
  const isHeavyAuditOrRefactor = weight === 'heavy' || /(refactor|audit|kiến trúc|architecture|tối ưu toàn bộ|viết lại)/i.test(String(instruction || ''));
  const isSimpleFastChat = !projectId && category === 'fast_chat' && !isHeavyAuditOrRefactor;

  if (isSimpleFastChat) {
    const compactIdentity = identityHotHeader ? String(identityHotHeader).slice(0, 1000) : '';
    const compactMem = memoryHint ? String(memoryHint).slice(0, 1600) : '';
    const compactSkills = skillsRulesHint ? String(skillsRulesHint).slice(0, 600) : '';
    const baseParts = [compactIdentity, baseLine, compactSkills, compactMem].filter(Boolean).join('\n\n');
    const trimmedBase = baseParts.length <= 4000 ? baseParts : `${baseParts.slice(0, 3997)}...`;
    return [trimmedBase, activeProfileContextHint, DIRECT_MODE_ANTI_FABRICATION_RULE, liveTelemetryHint].filter(Boolean).join('\n\n');
  }

  if (projectId || category === 'coding') {
    const parts = [
      identityHotHeader,
      activeProfileContextHint,
      baseLine,
      DIRECT_MODE_ANTI_FABRICATION_RULE,
      liveTelemetryHint,
      projectContextHint,
      skillsRulesHint,
      memoryHint,
      isHeavyAuditOrRefactor ? cloudHint : '',
      isHeavyAuditOrRefactor ? vmHint : '',
      isHeavyAuditOrRefactor ? toolsHint : '',
      isHeavyAuditOrRefactor ? guideHint : '',
      isHeavyAuditOrRefactor ? authOtpHint : '',
      isHeavyAuditOrRefactor ? incidentHint : ''
    ].filter(Boolean);
    return parts.join('\n\n');
  }

  return [
    identityHotHeader,
    activeProfileContextHint,
    baseLine,
    DIRECT_MODE_ANTI_FABRICATION_RULE,
    liveTelemetryHint,
    projectContextHint,
    cloudHint,
    vmHint,
    toolsHint,
    guideHint,
    authOtpHint,
    incidentHint,
    skillsRulesHint,
    memoryHint
  ].filter(Boolean).join('\n\n');
}

export function estimateTextTokens(text = '') {
  const s = String(text || '');
  if (!s) return 0;
  return Math.ceil(s.length / 3.2);
}

let cachedGuideDoc = { path: '', mtimeMs: 0, headings: [], sections: [] };
const GUIDE_INTENT_RE = /(tunlink|hướng dẫn|huong dan|cài đặt|cai dat|cấu hình|cau hinh|tùy chỉnh|tuy chinh|tùy biến|tuy bien|chỉnh sửa|chinh sua|tính năng|tinh nang|nút|tab|mục lục|muc luc|module|swarm|cherry studio|api key|token|tài khoản|tai khoan|gmail|otp|app password|strata|ollama|harness|skill|rule|ma trận|ma tran|xác minh|xac minh|điện thoại|dien thoai|máy ảo|may ao|góp ý|gop y|feedback|cấp api|cap api|dừng khẩn|dung khan|tự tắt|tu tat|easy mode|advanced mode|round-robin|orchestrate|watchdog|auto.?login|auto.?update|cloudflare|nas|cloud|daily task|workflow|liên minh|lien minh|plugin|giao diện|giao dien)/i;

/**
 * Load & retrieve compact, relevant slices of `docs/USER_GUIDE.md` + Thư viện Hướng dẫn Nhanh
 * when a user asks TunLink's built-in Chat AI how to configure, customize, or use TunLink features.
 * Returns '' for unrelated chat.
 */
export function buildGuideContextForAiPrompt(instruction = '', { guidePath = '', appVersion = '' } = {}) {
  const cleanInst = String(instruction || '').trim();
  if (!cleanInst || !GUIDE_INTENT_RE.test(cleanInst)) return '';

  const libBlock = queryGuideLibraryForAi(cleanInst, appVersion);

  const resolvedPath = guidePath
    ? path.resolve(guidePath)
    : (process.env.TUNLINK_GUIDE_PATH ? path.resolve(process.env.TUNLINK_GUIDE_PATH) : path.join(ROOT_DIR, 'docs', 'USER_GUIDE.md'));
  if (!fs.existsSync(resolvedPath)) return libBlock;

  let stat;
  try {
    stat = fs.statSync(resolvedPath);
  } catch {
    return libBlock;
  }

  if (cachedGuideDoc.path !== resolvedPath || cachedGuideDoc.mtimeMs !== stat.mtimeMs) {
    try {
      const raw = fs.readFileSync(resolvedPath, 'utf8').replace(/\r\n/g, '\n');
      const parts = raw.split(/\n(?=##\s+)/);
      const sections = [];
      const headings = [];
      for (const p of parts) {
        const trimmed = p.trim();
        if (!trimmed) continue;
        const firstLine = trimmed.split('\n')[0] || '';
        const hMatch = firstLine.match(/^##\s+(.+)/);
        if (hMatch) {
          headings.push(hMatch[1].trim());
          sections.push({ title: hMatch[1].trim(), body: trimmed });
        }
      }
      cachedGuideDoc = { path: resolvedPath, mtimeMs: stat.mtimeMs, headings, sections };
    } catch {
      return libBlock;
    }
  }

  const tokens = cleanInst
    .toLowerCase()
    .split(/[^a-z0-9\u00C0-\u024F\u1E00-\u1EFF_/-]+/i)
    .filter((t) => t.length >= 2);

  const scored = cachedGuideDoc.sections
    .map((sec, idx) => {
      const lower = sec.body.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (lower.includes(tok)) {
          score += sec.title.toLowerCase().includes(tok) ? 3 : 1;
        }
      }
      return { ...sec, idx, score };
    })
    .sort((a, b) => (b.score - a.score) || (a.idx - b.idx));

  const picked = scored.slice(0, 2);
  const headerLines = [
    '[NGỮ CẢNH HƯỚNG DẪN TUNLINK (docs/USER_GUIDE.md)]',
    'Khi người dùng hỏi cách cài đặt, sử dụng hoặc muốn tùy chỉnh tính năng trên TunLink:',
    '- Hướng dẫn chính xác tên Tab/Nút/API có thật trong TunLink (nếu tùy biến giao diện/widget/nút mới hãy nhắc tới tab 🎨 Tùy biến `/customize` dùng TunLinkSDK sandbox; nếu cấu hình hệ thống 24/7, Ollama, Auto-Login, Cloudflare hãy nhắc tới mục Auto-Config trong `/chat` hoặc tab tương ứng).',
    '- Tuyệt đối không bịa API key, mã PIN hay secret thật.',
    cachedGuideDoc.headings.length > 0 ? `Mục chính: ${cachedGuideDoc.headings.join(' | ')}` : ''
  ].filter(Boolean);

  let out = headerLines.join('\n');
  if (libBlock) {
    const cleanLib = libBlock.length > 1650 ? `${libBlock.slice(0, 1647)}...` : libBlock;
    out += `\n\n${cleanLib}`;
  }
  for (const sec of picked) {
    if (out.length >= 3600) break;
    const remain = 3750 - out.length;
    if (remain < 250) break;
    const snippet = sec.body.length > remain ? `${sec.body.slice(0, remain - 3)}...` : sec.body;
    out += `\n\n${snippet}`;
  }
  return out.slice(0, 3800);
}

export function extractFeedbackTagsFromReply(text = '', maxItems = 3) {
  const items = [];
  const rx = /\[tunlink-feedback\]([\s\S]*?)\[\/tunlink-feedback\]/gi;
  let m;
  while ((m = rx.exec(String(text || ''))) !== null) {
    if (items.length >= maxItems) break;
    try {
      const parsed = JSON.parse(m[1].trim());
      if (parsed && parsed.title && parsed.body) items.push(parsed);
    } catch {}
  }
  return items;
}

export function extractOtpRequestsFromReply(text = '', maxItems = 2) {
  const items = [];
  const rx = /\[read-otp\]([\s\S]*?)\[\/read-otp\]/gi;
  let m;
  while ((m = rx.exec(String(text || ''))) !== null) {
    if (items.length >= maxItems) break;
    try {
      const parsed = JSON.parse(m[1].trim());
      if (parsed && (parsed.email || parsed.accountId || parsed.sender)) items.push(parsed);
    } catch {}
  }
  return items;
}

export function extractPhoneVerifyRequestsFromReply(text = '', maxItems = 2) {
  const items = [];
  const rx = /\[phone-verify\]([\s\S]*?)\[\/phone-verify\]/gi;
  let m;
  while ((m = rx.exec(String(text || ''))) !== null) {
    if (items.length >= maxItems) break;
    try {
      const parsed = JSON.parse(m[1].trim());
      if (parsed && (parsed.email || parsed.service || parsed.notes)) items.push(parsed);
    } catch {}
  }
  return items;
}

export function buildAuthOtpPromptBlock(aiPool, cloudHub = null) {
  try {
    const byEmail = new Map();
    const cliAccs = (aiPool?.getPublicState()?.cliAccounts || []).filter((a) => a && a.enabled !== false && a.accountEmail);
    for (const a of cliAccs) {
      const key = String(a.accountEmail || '').trim().toLowerCase();
      if (!key) continue;
      byEmail.set(key, {
        email: String(a.accountEmail).trim(),
        otpReady: Boolean(a.allowAiOtpRead !== false && a.hasGmailAppPassword)
      });
    }
    const gmailChannels = (cloudHub?.vault?.channels || []).filter((c) => c && c.kind === 'gmail' && c.enabled !== false && c.config?.email);
    for (const ch of gmailChannels) {
      const key = String(ch.config.email || '').trim().toLowerCase();
      if (!key) continue;
      const prev = byEmail.get(key);
      if (prev) {
        prev.otpReady = true;
      } else {
        byEmail.set(key, { email: String(ch.config.email).trim(), otpReady: true });
      }
    }

    const merged = Array.from(byEmail.values());
    if (merged.length === 0) return '';
    const otpReady = merged.filter((a) => a.otpReady);
    const listStr = merged.slice(0, 8).map((a) => `${a.email}${a.otpReady ? ' [OTP-ready]' : ''}`).join(', ');
    const lines = [
      '## 📩 HỖ TRỢ ĐĂNG NHẬP, XÁC MINH ĐIỆN THOẠI & ĐỌC MÃ OTP EMAIL',
      '- Lưu ý: Local AI (Ollama / Basalt / Strata) chạy trực tiếp trên máy và KHÔNG cần đăng nhập Google; các thẻ dưới đây chỉ dùng cho Cloud CLI (gemini/claude/codex/agy) hoặc dịch vụ ngoài cần xác minh.',
      `- Danh sách tài khoản đã cấp trong TunLink: ${listStr}`
    ];
    if (otpReady.length > 0) {
      lines.push('- Khi phần mềm/CLI yêu cầu mã OTP từ Gmail, bạn có thể xuất `[read-otp]{"email":"ten@gmail.com","sender":""}[/read-otp]` để TunLink tự đọc mã OTP mới nhất.');
    }
    lines.push('- Khi cần người dùng xác nhận đăng nhập trên điện thoại, xuất `[phone-verify]{"email":"ten@gmail.com","service":"Gemini CLI","verifyUrl":"","notes":"Bấm xác nhận"}[/phone-verify]` (tuyệt đối không tự vượt CAPTCHA).');
    return lines.join('\n');
  } catch {
    return '';
  }
}

export function buildWorklogIncidentPromptBlock(worklog) {
  try {
    const entries = worklog?.list ? worklog.list({ limit: 8 }) : [];
    const errors = (entries || []).filter((e) => e && (e.status === 'error' || e.status === 'failed' || e.status === 'warning')).slice(0, 4);
    if (errors.length === 0) return '';
    return [
      '## 🩺 NHẬT KÝ SỰ CỐ GẦN ĐÂY (WORKLOG DIAGNOSTICS)',
      ...errors.map((e) => `- [${String(e.status || 'error').toUpperCase()}] ${e.title || e.agent || 'Task'} (${e.nodeName || ''}): ${String(e.error || e.report || '').replace(/\s+/g, ' ').slice(0, 180)}`),
      '- Nếu phát hiện lỗi phần mềm hoặc điểm cần tối ưu cho TunLink, có thể đính kèm block `[tunlink-feedback]{"title":"...","category":"bug|optimize|feature","component":"...","body":"...","reproSteps":"...","expectedFix":"..."}[/tunlink-feedback]` để ghi nhận vào Diễn đàn Góp ý cho developer.'
    ].join('\n');
  } catch {
    return '';
  }
}
