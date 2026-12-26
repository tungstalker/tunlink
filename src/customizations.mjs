import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { atomicWriteFileSync } from './atomic-fs.mjs';
import { extractJsonObject } from './executor.mjs';
import {
  CUSTOMIZATION_LIMITS,
  getSecurityPolicySummary,
  validateBranding,
  validateCustomCss,
  validatePluginPayload,
  validateQuickAction,
  validateAiCustomizationRequest,
  validateImportBundle
} from './customization-guard.mjs';

export const BUILTIN_CUSTOM_TEMPLATES = [
  {
    id: 'tpl-pomodoro',
    name: 'Đồng hồ Pomodoro & Tập trung',
    icon: '🍅',
    description: 'Bộ đếm phiên làm việc 25 phút / nghỉ 5 phút có lưu số phiên hoàn thành bằng TunLinkSDK.',
    placement: 'home-widget',
    heightPx: 250,
    html: `<div class="pomo-wrap">
  <div class="pomo-top">
    <span id="pomo-mode" class="pomo-badge">🔥 Tập trung (25p)</span>
    <span id="pomo-count" class="pomo-stat">Đã xong: 0 phiên</span>
  </div>
  <div id="pomo-clock" class="pomo-clock">25:00</div>
  <div class="pomo-actions">
    <button type="button" id="btn-start" class="btn primary">▶ Bắt đầu</button>
    <button type="button" id="btn-break" class="btn ghost">☕ Nghỉ 5p</button>
    <button type="button" id="btn-reset" class="btn ghost">↺ Đặt lại</button>
  </div>
</div>`,
    css: `.pomo-wrap { display:flex; flex-direction:column; align-items:center; gap:12px; padding:8px; }
.pomo-top { width:100%; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
.pomo-badge { font-size:12px; font-weight:700; padding:4px 10px; border-radius:999px; background:var(--sdk-accent-soft); color:var(--sdk-accent); }
.pomo-stat { font-size:12px; color:var(--sdk-muted); font-weight:600; }
.pomo-clock { font-size:44px; font-weight:800; letter-spacing:0.04em; font-variant-numeric:tabular-nums; color:var(--sdk-text); }
.pomo-actions { display:flex; gap:8px; flex-wrap:wrap; justify-content:center; }
.btn { border:1px solid var(--sdk-border); border-radius:9px; padding:7px 14px; font-weight:600; cursor:pointer; background:var(--sdk-panel-2); color:var(--sdk-text); }
.btn.primary { background:#2563eb; border-color:#2563eb; color:#fff; }`,
    js: `let totalSec = 25 * 60;
let isBreak = false;
let timerId = null;
let doneCount = 0;

const clockEl = document.getElementById('pomo-clock');
const modeEl = document.getElementById('pomo-mode');
const countEl = document.getElementById('pomo-count');
const startBtn = document.getElementById('btn-start');

function renderClock() {
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  clockEl.textContent = m + ':' + s;
  modeEl.textContent = isBreak ? '☕ Nghỉ ngắn (5p)' : '🔥 Tập trung (25p)';
  countEl.textContent = 'Đã xong: ' + doneCount + ' phiên';
}

async function initCount() {
  const saved = await TunLinkSDK.storageGet('pomo_done');
  doneCount = Number(saved) || 0;
  renderClock();
}

startBtn.addEventListener('click', () => {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
    startBtn.textContent = '▶ Tiếp tục';
    return;
  }
  startBtn.textContent = '⏸ Tạm dừng';
  timerId = setInterval(async () => {
    totalSec -= 1;
    if (totalSec <= 0) {
      clearInterval(timerId);
      timerId = null;
      startBtn.textContent = '▶ Bắt đầu';
      if (!isBreak) {
        doneCount += 1;
        await TunLinkSDK.storageSet('pomo_done', doneCount);
        TunLinkSDK.toast('🍅 Hoàn thành 1 phiên Pomodoro! Nghỉ ngơi 5 phút nhé.');
      } else {
        TunLinkSDK.toast('⚡ Hết giờ nghỉ — sẵn sàng quay lại làm việc!');
      }
      isBreak = !isBreak;
      totalSec = (isBreak ? 5 : 25) * 60;
    }
    renderClock();
  }, 1000);
});

document.getElementById('btn-break').addEventListener('click', () => {
  clearInterval(timerId); timerId = null;
  isBreak = true; totalSec = 5 * 60;
  startBtn.textContent = '▶ Bắt đầu';
  renderClock();
});

document.getElementById('btn-reset').addEventListener('click', () => {
  clearInterval(timerId); timerId = null;
  isBreak = false; totalSec = 25 * 60;
  startBtn.textContent = '▶ Bắt đầu';
  renderClock();
});

initCount();`
  },
  {
    id: 'tpl-kanban',
    name: 'Bảng Việc & Ghi chú Kanban Cá nhân',
    icon: '📋',
    description: 'Tạo, chuyển cột (Cần làm → Đang làm → Xong) và lưu ghi chú công việc riêng trên trình duyệt.',
    placement: 'custom-tab',
    heightPx: 460,
    html: `<div class="kb-shell">
  <form id="kb-form" class="kb-form">
    <input id="kb-input" type="text" maxlength="140" placeholder="Nhập việc cần làm mới..." required />
    <button type="submit" class="kb-add">+ Thêm thẻ</button>
  </form>
  <div class="kb-cols">
    <div class="kb-col"><h3>📌 Cần làm</h3><div id="col-todo" class="kb-list"></div></div>
    <div class="kb-col"><h3>⚡ Đang làm</h3><div id="col-doing" class="kb-list"></div></div>
    <div class="kb-col"><h3>✅ Đã xong</h3><div id="col-done" class="kb-list"></div></div>
  </div>
</div>`,
    css: `.kb-shell { display:flex; flex-direction:column; gap:12px; }
.kb-form { display:flex; gap:8px; }
.kb-form input { flex:1; padding:8px 11px; border-radius:9px; border:1px solid var(--sdk-border); background:var(--sdk-panel-2); color:var(--sdk-text); }
.kb-add { border:none; border-radius:9px; padding:8px 14px; font-weight:700; cursor:pointer; background:#2563eb; color:#fff; }
.kb-cols { display:grid; grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); gap:10px; }
.kb-col { background:var(--sdk-panel-2); border:1px solid var(--sdk-border); border-radius:11px; padding:10px; }
.kb-col h3 { margin:0 0 8px; font-size:13px; color:var(--sdk-text); }
.kb-list { display:flex; flex-direction:column; gap:6px; min-height:80px; }
.kb-card { background:var(--sdk-panel); border:1px solid var(--sdk-border); border-radius:8px; padding:8px; display:flex; flex-direction:column; gap:6px; font-size:12.5px; color:var(--sdk-text); }
.kb-btns { display:flex; gap:6px; justify-content:flex-end; }
.kb-btns button { border:1px solid var(--sdk-border); background:var(--sdk-panel-2); color:var(--sdk-text); border-radius:6px; padding:2px 7px; cursor:pointer; font-size:11px; }`,
    js: `let cards = [];
const nextMap = { todo: 'doing', doing: 'done', done: 'todo' };

async function loadCards() {
  const saved = await TunLinkSDK.storageGet('kanban_cards');
  cards = Array.isArray(saved) ? saved : [
    { id: 'c1', text: 'Thử nghiệm mục Tùy biến TunLink', status: 'todo' }
  ];
  render();
}

async function saveCards() {
  await TunLinkSDK.storageSet('kanban_cards', cards);
}

function render() {
  ['todo', 'doing', 'done'].forEach((st) => {
    const host = document.getElementById('col-' + st);
    host.innerHTML = '';
    cards.filter((c) => c.status === st).forEach((c) => {
      const card = document.createElement('div');
      card.className = 'kb-card';
      const txt = document.createElement('div');
      txt.textContent = c.text;
      const bar = document.createElement('div');
      bar.className = 'kb-btns';
      const mv = document.createElement('button');
      mv.textContent = st === 'done' ? '↺ Làm lại' : 'Tiếp →';
      mv.addEventListener('click', async () => {
        c.status = nextMap[c.status] || 'todo';
        await saveCards();
        render();
      });
      const del = document.createElement('button');
      del.textContent = '✕';
      del.addEventListener('click', async () => {
        cards = cards.filter((x) => x.id !== c.id);
        await saveCards();
        render();
      });
      bar.appendChild(mv);
      bar.appendChild(del);
      card.appendChild(txt);
      card.appendChild(bar);
      host.appendChild(card);
    });
  });
}

document.getElementById('kb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = document.getElementById('kb-input');
  const text = String(inp.value || '').trim();
  if (!text) return;
  cards.unshift({ id: 'c' + Date.now(), text, status: 'todo' });
  inp.value = '';
  await saveCards();
  render();
  TunLinkSDK.toast('✅ Đã thêm thẻ Kanban mới');
});

loadCards();`
  },
  {
    id: 'tpl-live-telemetry',
    name: 'Giám sát Phần cứng Cụm (Live Mini)',
    icon: '📊',
    description: 'Hiển thị trực tiếp CPU, RAM, GPU và Local LLM của các máy trong Swarm qua SDK đọc an toàn.',
    placement: 'home-widget',
    heightPx: 260,
    html: `<div class="tel-wrap">
  <div class="tel-head">
    <span id="tel-summary" class="tel-title">Đang đọc thông số cụm...</span>
    <button type="button" id="tel-refresh" class="tel-btn">🔄 Làm mới</button>
  </div>
  <div id="tel-grid" class="tel-grid"></div>
</div>`,
    css: `.tel-wrap { display:flex; flex-direction:column; gap:10px; }
.tel-head { display:flex; justify-content:space-between; align-items:center; gap:8px; }
.tel-title { font-size:13px; font-weight:700; color:var(--sdk-text); }
.tel-btn { border:1px solid var(--sdk-border); border-radius:8px; padding:4px 10px; background:var(--sdk-panel-2); color:var(--sdk-text); cursor:pointer; font-size:12px; }
.tel-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(175px, 1fr)); gap:8px; }
.tel-card { background:var(--sdk-panel-2); border:1px solid var(--sdk-border); border-radius:10px; padding:9px 11px; display:flex; flex-direction:column; gap:4px; font-size:12px; }
.tel-name { font-weight:700; color:var(--sdk-text); }
.tel-meta { color:var(--sdk-muted); font-variant-numeric:tabular-nums; }`,
    js: `async function refreshTelemetry() {
  const sum = await TunLinkSDK.getClusterSummary();
  const nodes = Array.isArray(sum?.nodes) ? sum.nodes : [];
  const onlineCnt = nodes.filter((n) => n.online).length;
  document.getElementById('tel-summary').textContent = 'Swarm: ' + (sum?.activeSwarmName || 'TunLink') + ' • ' + onlineCnt + '/' + nodes.length + ' máy Online';
  const grid = document.getElementById('tel-grid');
  grid.innerHTML = '';
  nodes.forEach((n) => {
    const card = document.createElement('div');
    card.className = 'tel-card';
    const title = document.createElement('div');
    title.className = 'tel-name';
    title.textContent = (n.online ? '🟢 ' : '⚪ ') + n.nodeName;
    const hw = document.createElement('div');
    hw.className = 'tel-meta';
    hw.textContent = 'RAM: ' + (n.ramGb || 0) + ' GB • ' + (n.gpu || 'CPU') + (n.vramGb ? ' (' + n.vramGb + ' GB)' : '');
    const llm = document.createElement('div');
    llm.className = 'tel-meta';
    llm.textContent = 'Model: ' + (n.activeModel || 'Sẵn sàng');
    card.appendChild(title);
    card.appendChild(hw);
    card.appendChild(llm);
    grid.appendChild(card);
  });
}

document.getElementById('tel-refresh').addEventListener('click', refreshTelemetry);
refreshTelemetry();
setInterval(refreshTelemetry, 5000);`
  },
  {
    id: 'tpl-prompt-deck',
    name: 'Kho Prompt AI 1-Chạm',
    icon: '🚀',
    description: 'Tạo bộ nút câu lệnh AI thường dùng để gửi ngay vào AI Swarm chỉ với 1 lần bấm.',
    placement: 'custom-tab',
    heightPx: 380,
    html: `<div class="pd-wrap">
  <form id="pd-form" class="pd-form">
    <input id="pd-title" type="text" maxlength="50" placeholder="Tên nút (vd: Tóm tắt hệ thống)" required />
    <input id="pd-text" type="text" maxlength="400" placeholder="Nội dung câu lệnh gửi cho AI..." required />
    <button type="submit" class="pd-btn">+ Lưu</button>
  </form>
  <div id="pd-list" class="pd-list"></div>
</div>`,
    css: `.pd-wrap { display:flex; flex-direction:column; gap:10px; }
.pd-form { display:flex; gap:6px; flex-wrap:wrap; }
.pd-form input { flex:1 1 160px; padding:7px 10px; border-radius:8px; border:1px solid var(--sdk-border); background:var(--sdk-panel-2); color:var(--sdk-text); }
.pd-btn { border:none; border-radius:8px; padding:7px 13px; background:#10b981; color:#fff; font-weight:700; cursor:pointer; }
.pd-list { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:8px; }
.pd-card { background:var(--sdk-panel-2); border:1px solid var(--sdk-border); border-radius:10px; padding:10px; display:flex; flex-direction:column; gap:6px; }
.pd-card-title { font-weight:700; font-size:13px; color:var(--sdk-text); }
.pd-card-desc { font-size:12px; color:var(--sdk-muted); }
.pd-row { display:flex; gap:6px; }
.pd-run { flex:1; border:none; border-radius:7px; padding:5px 10px; background:#2563eb; color:#fff; font-weight:600; cursor:pointer; font-size:12px; }
.pd-del { border:1px solid var(--sdk-border); border-radius:7px; padding:5px 9px; background:var(--sdk-panel); color:var(--sdk-text); cursor:pointer; font-size:12px; }`,
    js: `let prompts = [];
async function loadPrompts() {
  const saved = await TunLinkSDK.storageGet('prompt_deck_items');
  prompts = Array.isArray(saved) ? saved : [
    { id: 'p1', title: '📊 Kiểm tra sức khỏe cụm', text: 'Hãy kiểm tra RAM, GPU, dung lượng đĩa và các model Local AI đang chạy trên toàn cụm.' },
    { id: 'p2', title: '🧹 Gợi ý tối ưu hiệu năng', text: 'Đề xuất các điểm cần tối ưu hiệu năng và bộ nhớ cho các máy đang hoạt động.' }
  ];
  render();
}
async function savePrompts() { await TunLinkSDK.storageSet('prompt_deck_items', prompts); }
function render() {
  const list = document.getElementById('pd-list');
  list.innerHTML = '';
  prompts.forEach((p) => {
    const card = document.createElement('div'); card.className = 'pd-card';
    const t = document.createElement('div'); t.className = 'pd-card-title'; t.textContent = p.title;
    const d = document.createElement('div'); d.className = 'pd-card-desc'; d.textContent = p.text;
    const row = document.createElement('div'); row.className = 'pd-row';
    const run = document.createElement('button'); run.className = 'pd-run'; run.textContent = '🚀 Gửi AI';
    run.addEventListener('click', () => TunLinkSDK.sendPrompt(p.text));
    const del = document.createElement('button'); del.className = 'pd-del'; del.textContent = '✕';
    del.addEventListener('click', async () => { prompts = prompts.filter((x) => x.id !== p.id); await savePrompts(); render(); });
    row.appendChild(run); row.appendChild(del);
    card.appendChild(t); card.appendChild(d); card.appendChild(row);
    list.appendChild(card);
  });
}
document.getElementById('pd-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('pd-title').value.trim();
  const text = document.getElementById('pd-text').value.trim();
  if (!title || !text) return;
  prompts.unshift({ id: 'p' + Date.now(), title, text });
  document.getElementById('pd-title').value = '';
  document.getElementById('pd-text').value = '';
  await savePrompts();
  render();
});
loadPrompts();`
  }
];

function makeSecurityError(message, violations = []) {
  const err = new Error(message || violations[0] || 'Nội dung tùy biến bị chặn bởi Khiên Bảo mật.');
  err.statusCode = 403;
  err.code = 'CUSTOMIZATION_SECURITY_BLOCKED';
  err.violations = violations;
  return err;
}

export class CustomizationManager {
  constructor({ dataDir = DATA_DIR, callAiFn = null } = {}) {
    this.dataDir = path.resolve(dataDir || DATA_DIR);
    this.statePath = path.join(this.dataDir, 'customizations.state.json');
    this.callAiFn = typeof callAiFn === 'function' ? callAiFn : null;
    this.state = this.load();
  }

  defaultState() {
    return {
      version: 1,
      enabled: true,
      updatedAt: null,
      branding: {
        appTitle: '',
        appSubtitle: '',
        logoEmoji: '',
        accentColor: '',
        compactMode: false,
        hideSidebarTabs: []
      },
      customCss: '',
      plugins: [],
      quickActions: [],
      auditLog: []
    };
  }

  ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    if (this.dataDir === path.resolve(DATA_DIR)) {
      ensureDataDir();
    }
  }

  load() {
    this.ensureDir();
    if (!fs.existsSync(this.statePath)) return this.defaultState();
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      const def = this.defaultState();
      return {
        version: 1,
        enabled: parsed?.enabled !== false,
        updatedAt: parsed?.updatedAt || null,
        branding: { ...def.branding, ...(parsed?.branding || {}) },
        customCss: typeof parsed?.customCss === 'string' ? parsed.customCss : '',
        plugins: Array.isArray(parsed?.plugins) ? parsed.plugins : [],
        quickActions: Array.isArray(parsed?.quickActions) ? parsed.quickActions : [],
        auditLog: Array.isArray(parsed?.auditLog) ? parsed.auditLog.slice(0, CUSTOMIZATION_LIMITS.maxAuditEntries) : []
      };
    } catch {
      return this.defaultState();
    }
  }

  save() {
    this.ensureDir();
    this.state.updatedAt = new Date().toISOString();
    this.state.auditLog = (this.state.auditLog || []).slice(0, CUSTOMIZATION_LIMITS.maxAuditEntries);
    atomicWriteFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  recordAudit({ action = 'update', status = 'allowed', detail = '', violations = [] } = {}) {
    if (!Array.isArray(this.state.auditLog)) this.state.auditLog = [];
    this.state.auditLog.unshift({
      id: `aud-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      action: String(action || 'update'),
      status: status === 'blocked' ? 'blocked' : 'allowed',
      detail: String(detail || '').slice(0, 220),
      violations: Array.isArray(violations) ? violations.slice(0, 10) : []
    });
    this.state.auditLog = this.state.auditLog.slice(0, CUSTOMIZATION_LIMITS.maxAuditEntries);
    this.save();
  }

  getPublicState() {
    return {
      ok: true,
      state: this.state,
      templates: BUILTIN_CUSTOM_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        icon: t.icon,
        description: t.description,
        placement: t.placement,
        heightPx: t.heightPx,
        html: t.html,
        css: t.css,
        js: t.js
      })),
      policy: getSecurityPolicySummary(),
      limits: CUSTOMIZATION_LIMITS,
      storagePath: 'data/customizations.state.json'
    };
  }

  setEnabled(enabled) {
    this.state.enabled = Boolean(enabled);
    this.recordAudit({
      action: 'toggle-enabled',
      status: 'allowed',
      detail: this.state.enabled ? 'Đã bật hệ thống Tùy biến' : 'Đã bật Chế độ An toàn (tạm tắt mọi tùy biến)'
    });
    return this.getPublicState();
  }

  updateBrandingAndCss({ branding = {}, customCss = '' } = {}) {
    const bRes = validateBranding(branding);
    const cRes = validateCustomCss(customCss);
    const allViolations = [...bRes.violations, ...cRes.violations];
    if (allViolations.length > 0) {
      this.recordAudit({
        action: 'branding-css',
        status: 'blocked',
        detail: 'Chặn chỉnh sửa giao diện/CSS chạm vùng bảo vệ',
        violations: allViolations
      });
      throw makeSecurityError(allViolations[0], allViolations);
    }
    this.state.branding = bRes.sanitized;
    this.state.customCss = cRes.sanitized;
    this.recordAudit({
      action: 'branding-css',
      status: 'allowed',
      detail: `Cập nhật giao diện & CSS (${Buffer.byteLength(cRes.sanitized, 'utf8')} bytes)`
    });
    return this.getPublicState();
  }

  upsertPlugin(payload = {}) {
    const check = validatePluginPayload(payload);
    if (!check.ok) {
      this.recordAudit({
        action: 'upsert-plugin',
        status: 'blocked',
        detail: `Chặn plugin "${String(payload?.name || 'chưa đặt tên').slice(0, 48)}"`,
        violations: check.violations
      });
      throw makeSecurityError(check.violations[0], check.violations);
    }

    const clean = check.sanitized;
    const now = new Date().toISOString();
    const existingIdx = clean.id
      ? this.state.plugins.findIndex((p) => p.id === clean.id)
      : -1;

    if (existingIdx >= 0) {
      const prev = this.state.plugins[existingIdx];
      this.state.plugins[existingIdx] = {
        ...prev,
        ...clean,
        id: prev.id,
        createdAt: prev.createdAt || now,
        updatedAt: now
      };
      this.recordAudit({
        action: 'update-plugin',
        status: 'allowed',
        detail: `Cập nhật plugin "${clean.name}" (${clean.placement})`
      });
    } else {
      if (this.state.plugins.length >= CUSTOMIZATION_LIMITS.maxPlugins) {
        throw new Error(`Đã đạt giới hạn tối đa ${CUSTOMIZATION_LIMITS.maxPlugins} plugin.`);
      }
      const newId = clean.id || `plug-${crypto.randomBytes(4).toString('hex')}`;
      this.state.plugins.unshift({
        ...clean,
        id: newId,
        createdAt: now,
        updatedAt: now
      });
      this.recordAudit({
        action: 'create-plugin',
        status: 'allowed',
        detail: `Tạo mới plugin "${clean.name}" (${clean.placement})`
      });
    }
    return this.getPublicState();
  }

  deletePlugin(pluginId) {
    const id = String(pluginId || '').trim();
    const before = this.state.plugins.length;
    const removed = this.state.plugins.find((p) => p.id === id);
    this.state.plugins = this.state.plugins.filter((p) => p.id !== id);
    if (this.state.plugins.length < before) {
      this.recordAudit({
        action: 'delete-plugin',
        status: 'allowed',
        detail: `Đã xóa plugin "${removed?.name || id}"`
      });
    }
    return this.getPublicState();
  }

  installTemplate(templateId) {
    const tpl = BUILTIN_CUSTOM_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) {
      throw new Error(`Không tìm thấy mẫu tính năng "${templateId}".`);
    }
    const existing = this.state.plugins.find((p) => p.templateId === tpl.id);
    return this.upsertPlugin({
      ...tpl,
      id: existing ? existing.id : '',
      source: 'template',
      templateId: tpl.id,
      enabled: true
    });
  }

  upsertQuickAction(payload = {}) {
    const check = validateQuickAction(payload);
    if (!check.ok) {
      this.recordAudit({
        action: 'upsert-action',
        status: 'blocked',
        detail: `Chặn nút thao tác nhanh "${String(payload?.label || '').slice(0, 48)}"`,
        violations: check.violations
      });
      throw makeSecurityError(check.violations[0], check.violations);
    }

    const clean = check.sanitized;
    const now = new Date().toISOString();
    const existingIdx = clean.id
      ? this.state.quickActions.findIndex((a) => a.id === clean.id)
      : -1;

    if (existingIdx >= 0) {
      const prev = this.state.quickActions[existingIdx];
      this.state.quickActions[existingIdx] = {
        ...prev,
        ...clean,
        id: prev.id,
        updatedAt: now
      };
    } else {
      if (this.state.quickActions.length >= CUSTOMIZATION_LIMITS.maxQuickActions) {
        throw new Error(`Đã đạt giới hạn tối đa ${CUSTOMIZATION_LIMITS.maxQuickActions} nút thao tác nhanh.`);
      }
      this.state.quickActions.push({
        ...clean,
        id: clean.id || `act-${crypto.randomBytes(4).toString('hex')}`,
        createdAt: now,
        updatedAt: now
      });
    }
    this.recordAudit({
      action: 'upsert-action',
      status: 'allowed',
      detail: `Lưu nút nhanh "${clean.label}" (${clean.type})`
    });
    return this.getPublicState();
  }

  deleteQuickAction(actionId) {
    const id = String(actionId || '').trim();
    const before = this.state.quickActions.length;
    this.state.quickActions = this.state.quickActions.filter((a) => a.id !== id);
    if (this.state.quickActions.length < before) {
      this.recordAudit({
        action: 'delete-action',
        status: 'allowed',
        detail: `Đã xóa nút nhanh (${id})`
      });
    }
    return this.getPublicState();
  }

  validateDraft({ kind = 'plugin', payload = {} } = {}) {
    if (kind === 'css') return validateCustomCss(String(payload || ''));
    if (kind === 'branding') return validateBranding(payload || {});
    if (kind === 'action') return validateQuickAction(payload || {});
    if (kind === 'ai-prompt') return validateAiCustomizationRequest(String(payload || ''));
    return validatePluginPayload(payload || {});
  }

  importBundle(bundle = {}) {
    const check = validateImportBundle(bundle);
    if (!check.ok) {
      this.recordAudit({
        action: 'import-bundle',
        status: 'blocked',
        detail: 'Chặn gói Tùy biến không hợp lệ khi Import',
        violations: check.violations
      });
      throw makeSecurityError(check.violations[0], check.violations);
    }
    const now = new Date().toISOString();
    this.state.enabled = check.sanitized.enabled;
    this.state.branding = check.sanitized.branding;
    this.state.customCss = check.sanitized.customCss;
    this.state.plugins = check.sanitized.plugins.map((p) => ({
      ...p,
      id: p.id || `plug-${crypto.randomBytes(4).toString('hex')}`,
      createdAt: p.createdAt || now,
      updatedAt: now
    }));
    this.state.quickActions = check.sanitized.quickActions.map((a) => ({
      ...a,
      id: a.id || `act-${crypto.randomBytes(4).toString('hex')}`,
      createdAt: a.createdAt || now,
      updatedAt: now
    }));
    this.recordAudit({
      action: 'import-bundle',
      status: 'allowed',
      detail: `Đã nhập ${this.state.plugins.length} plugin & ${this.state.quickActions.length} nút nhanh`
    });
    return this.getPublicState();
  }

  resetAll() {
    const prevAudit = Array.isArray(this.state.auditLog) ? this.state.auditLog.slice(0, 20) : [];
    this.state = this.defaultState();
    this.state.auditLog = prevAudit;
    this.recordAudit({
      action: 'reset-all',
      status: 'allowed',
      detail: 'Đã khôi phục toàn bộ Tùy biến về mặc định gốc của TunLink'
    });
    return this.getPublicState();
  }

  async buildPluginWithAi({ prompt = '', placement = 'custom-tab', existingPluginId = '' } = {}) {
    const reqCheck = validateAiCustomizationRequest(prompt);
    if (!reqCheck.ok) {
      this.recordAudit({
        action: 'ai-build',
        status: 'blocked',
        detail: `Chặn yêu cầu tạo tính năng bằng AI: "${String(prompt || '').slice(0, 80)}"`,
        violations: reqCheck.violations
      });
      throw makeSecurityError(reqCheck.violations[0], reqCheck.violations);
    }

    if (!this.callAiFn) {
      throw new Error('Trợ lý AI chưa sẵn sàng trên node này.');
    }

    const safePlacement = ['custom-tab', 'home-widget', 'studio-only'].includes(placement)
      ? placement
      : 'custom-tab';

    const builderPrompt = [
      'Bạn là TunLink Safe Feature Builder — chỉ tạo widget/tính năng giao diện chạy trong iframe sandbox (`allow-scripts`, không `allow-same-origin`).',
      'QUY TẮC BẮT BUỘC:',
      '1. TUYỆT ĐỐI KHÔNG dùng fetch, XMLHttpRequest, WebSocket, eval, new Function, window.parent, window.top, document.cookie, localStorage.',
      '2. TUYỆT ĐỐI KHÔNG đề cập hay truy cập Swarm Alliance, Blockchain, TLT Token, Ed25519, đăng nhập, mật khẩu, PIN hoặc API Key.',
      '3. CHỈ dùng các CSS variable có sẵn trong iframe: --sdk-panel, --sdk-panel-2, --sdk-text, --sdk-muted, --sdk-border, --sdk-accent, --sdk-accent-soft.',
      '4. CHỈ dùng `window.TunLinkSDK` gồm: `TunLinkSDK.toast(msg)`, `TunLinkSDK.getTheme()`, `TunLinkSDK.onThemeChange(fn)`, `await TunLinkSDK.getClusterSummary()`, `await TunLinkSDK.storageGet(key)`, `await TunLinkSDK.storageSet(key, val)`, `TunLinkSDK.sendPrompt(text)`.',
      '5. Đặt toàn bộ JS vào trường `js`, KHÔNG đặt thẻ `<script>` trong `html`.',
      '',
      `Yêu cầu tính năng của người dùng (${safePlacement}): ${reqCheck.sanitized}`,
      '',
      'Trả về DUY NHẤT 1 JSON object hợp lệ (không thêm giải thích ngoài JSON):',
      '{"name":"Tên ngắn gọn","icon":"🧩","description":"Mô tả ngắn","placement":"' + safePlacement + '","heightPx":340,"html":"<div>...</div>","css":"...","js":"..."}'
    ].join('\n');

    const aiResp = await this.callAiFn(builderPrompt);
    const rawReply = typeof aiResp === 'string' ? aiResp : (aiResp?.reply || '');
    const parsed = extractJsonObject(rawReply);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('AI chưa trả về JSON hợp lệ cho plugin. Hãy thử mô tả rõ hơn hoặc chọn mẫu có sẵn.');
    }

    const pluginDraft = {
      id: existingPluginId || '',
      name: parsed.name || 'Tính năng AI mới',
      icon: parsed.icon || '✨',
      description: parsed.description || reqCheck.sanitized.slice(0, 140),
      placement: parsed.placement || safePlacement,
      heightPx: parsed.heightPx || 360,
      enabled: true,
      html: String(parsed.html || ''),
      css: String(parsed.css || ''),
      js: String(parsed.js || ''),
      source: 'ai'
    };

    const outCheck = validatePluginPayload(pluginDraft);
    if (!outCheck.ok) {
      this.recordAudit({
        action: 'ai-build-output',
        status: 'blocked',
        detail: 'AI sinh ra mã vi phạm Khiên Bảo mật và đã bị chặn trước khi lưu',
        violations: outCheck.violations
      });
      throw makeSecurityError(outCheck.violations[0], outCheck.violations);
    }

    return this.upsertPlugin(outCheck.sanitized);
  }
}
