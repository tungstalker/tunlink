(function () {
  'use strict';

  const SAFE_MODE_QUERY = new URLSearchParams(window.location.search).get('safe_custom') === '1';
  const OPTIONAL_SIDEBAR_TABS = [
    { id: 'tab-ai', label: '🧠 AI Swarm & Model' },
    { id: 'tab-workflow', label: '🔀 Workflow' },
    { id: 'tab-model-lab', label: '🧪 Test Local AI Model' },
    { id: 'tab-aipool', label: '🔑 API & Xoay vòng AI' },
    { id: 'tab-cloud', label: '☁️ Cloud, Backup & Kênh' },
    { id: 'tab-ecosystem', label: '🔌 App, Agent & Bot Chat' },
    { id: 'tab-watchdog', label: '🐕 Watchdog & Tự sửa' },
    { id: 'tab-explorer', label: '🗂️ Duyệt File' },
    { id: 'tab-terminal', label: '💻 Terminal' },
    { id: 'tab-bridge', label: '📦 Ghi chú & Gửi File' }
  ];

  const ACCENT_PRESETS = ['', '#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4'];
  const DEFAULT_PLUGIN_DRAFT = {
    id: '',
    name: '',
    icon: '🧩',
    description: '',
    placement: 'custom-tab',
    heightPx: 360,
    enabled: true,
    html: '<div class="box">\n  <h3 id="ttl">Xin chào từ TunLink Plugin!</h3>\n  <p id="sub" class="muted">Đang tải thông tin cụm...</p>\n  <button type="button" id="btn-hi" class="btn">👋 Thử TunLinkSDK</button>\n</div>',
    css: '.box { display:flex; flex-direction:column; gap:8px; }\nh3 { margin:0; font-size:15px; color:var(--sdk-text); }\n.muted { margin:0; font-size:12.5px; color:var(--sdk-muted); }\n.btn { align-self:flex-start; border:none; border-radius:8px; padding:7px 14px; background:#2563eb; color:#fff; font-weight:600; cursor:pointer; }',
    js: 'TunLinkSDK.getClusterSummary().then((sum) => {\n  const online = (sum.nodes || []).filter((n) => n.online).length;\n  document.getElementById("sub").textContent = "Swarm " + sum.activeSwarmName + ": " + online + " máy online";\n});\ndocument.getElementById("btn-hi").addEventListener("click", () => {\n  TunLinkSDK.toast("✨ Plugin Sandbox hoạt động an toàn!");\n});'
  };

  const state = {
    loading: false,
    loadedOnce: false,
    backendMissing: false,
    data: null,
    meshData: null,
    subTab: 'plugins', // plugins | branding | actions | shield
    activeCodeTab: 'html', // html | css | js
    draft: { ...DEFAULT_PLUGIN_DRAFT },
    actionDraft: { id: '', label: '', icon: '⚡', type: 'ai-prompt', target: '' },
    activeCustomPluginId: '',
    lastBlocked: null, // { title, violations }
    lastAppliedFp: '',
    lastHomeFp: '',
    aiBusy: false,
    testerResult: null,
    sandboxHosts: new Map(), // nonce -> { iframe, pluginId }
    previewNonce: ''
  };

  let origBrandTitle = '';
  let origBrandSubtitle = '';
  let origBrandHtmlCaptured = false;

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function makeNonce() {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(4);
      window.crypto.getRandomValues(buf);
      return Array.from(buf, (n) => n.toString(16).padStart(8, '0')).join('');
    }
    return `n_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  }

  function currentThemeTokens() {
    const isLight = document.documentElement.dataset.theme === 'light';
    return isLight
      ? {
          theme: 'light',
          bg: '#f8fafc',
          panel: '#ffffff',
          panel2: '#f1f5f9',
          text: '#0f172a',
          muted: '#475569',
          border: 'rgba(15, 23, 42, 0.12)',
          accent: '#1d4ed8',
          accentSoft: 'rgba(37, 99, 235, 0.12)'
        }
      : {
          theme: 'dark',
          bg: '#090d16',
          panel: '#111827',
          panel2: '#172033',
          text: '#e6edf7',
          muted: '#94a3b8',
          border: 'rgba(148, 163, 184, 0.18)',
          accent: '#60a5fa',
          accentSoft: 'rgba(59, 130, 246, 0.18)'
        };
  }

  function sanitizeSummaryForSdk() {
    const m = state.meshData || {};
    const nodes = Array.isArray(m.nodes) ? m.nodes : [];
    const activeSwarm =
      m.swarms?.find?.((s) => s.swarmId === m.activeSwarmId)?.name ||
      `Swarm ${m.nodeName || 'TunLink'}`;
    return {
      activeSwarmName: String(activeSwarm),
      theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
      nodes: nodes.map((n) => ({
        nodeName: String(n.nodeName || ''),
        platform: String(n.platform || ''),
        online: Boolean(n.online),
        busy: Boolean(n.busy),
        ramGb: Number(n.ramTotalGb || n.system?.ramTotalGb || 0),
        gpu: String(n.gpu?.name || ''),
        vramGb: Number(n.gpu?.vramGb || 0),
        activeModel: String(n.activeModel || n.ollama?.running?.[0]?.name || '')
      }))
    };
  }

  function buildSandboxedSrcdoc(plugin, nonce) {
    const tokens = currentThemeTokens();
    const cleanHtml = String(plugin?.html || '').replace(/<\s*\/?\s*script\b/gi, '&lt;script');
    const cleanCss = String(plugin?.css || '').replace(/<\/style/gi, '<\\/style');
    const cleanJs = String(plugin?.js || '').replace(/<\/script/gi, '<\\/script');
    const nonceJson = JSON.stringify(nonce);
    const themeJson = JSON.stringify(tokens);

    return `<!DOCTYPE html>
<html lang="vi" data-theme="${tokens.theme}">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />
<style>
:root {
  --sdk-bg: ${tokens.bg};
  --sdk-panel: ${tokens.panel};
  --sdk-panel-2: ${tokens.panel2};
  --sdk-text: ${tokens.text};
  --sdk-muted: ${tokens.muted};
  --sdk-border: ${tokens.border};
  --sdk-accent: ${tokens.accent};
  --sdk-accent-soft: ${tokens.accentSoft};
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 6px;
  background: transparent;
  color: var(--sdk-text);
  font-family: 'Be Vietnam Pro', system-ui, -apple-system, sans-serif;
  font-size: 13.5px;
  line-height: 1.45;
  overflow-x: hidden;
}
${cleanCss}
</style>
</head>
<body>
${cleanHtml}
<script>
(function () {
  var NONCE = ${nonceJson};
  var currentTokens = ${themeJson};
  var pending = Object.create(null);
  var listeners = [];
  var seq = 0;

  function applyTokens(tok) {
    if (!tok || typeof tok !== 'object') return;
    currentTokens = tok;
    document.documentElement.dataset.theme = tok.theme || 'dark';
    var root = document.documentElement.style;
    root.setProperty('--sdk-bg', tok.bg);
    root.setProperty('--sdk-panel', tok.panel);
    root.setProperty('--sdk-panel-2', tok.panel2);
    root.setProperty('--sdk-text', tok.text);
    root.setProperty('--sdk-muted', tok.muted);
    root.setProperty('--sdk-border', tok.border);
    root.setProperty('--sdk-accent', tok.accent);
    root.setProperty('--sdk-accent-soft', tok.accentSoft);
  }

  window.addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || msg.ns !== 'tunlink-custom-sdk-res' || msg.nonce !== NONCE) return;
    if (msg.op === 'theme') {
      applyTokens(msg.tokens);
      listeners.forEach(function (fn) { try { fn(msg.tokens.theme); } catch (e) {} });
      return;
    }
    var cb = pending[msg.reqId];
    if (!cb) return;
    delete pending[msg.reqId];
    if (msg.ok) cb.resolve(msg.value);
    else cb.reject(new Error(msg.error || 'SDK blocked'));
  });

  function callHost(op, payload) {
    return new Promise(function (resolve, reject) {
      var reqId = 'r_' + (++seq) + '_' + Date.now();
      pending[reqId] = { resolve: resolve, reject: reject };
      window.parent.postMessage({ ns: 'tunlink-custom-sdk', nonce: NONCE, reqId: reqId, op: op, payload: payload || {} }, '*');
      setTimeout(function () {
        if (pending[reqId]) {
          delete pending[reqId];
          reject(new Error('SDK timeout'));
        }
      }, 6000);
    });
  }

  window.TunLinkSDK = {
    toast: function (msg) { callHost('toast', { message: String(msg || '') }).catch(function () {}); },
    getTheme: function () { return currentTokens.theme || 'dark'; },
    onThemeChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    getClusterSummary: function () { return callHost('clusterSummary'); },
    storageGet: function (key) { return callHost('storageGet', { key: String(key || '') }); },
    storageSet: function (key, value) { return callHost('storageSet', { key: String(key || ''), value: value }); },
    sendPrompt: function (text) { return callHost('sendPrompt', { text: String(text || '') }); }
  };

  try {
    ${cleanJs}
  } catch (err) {
    var errBox = document.createElement('pre');
    errBox.style.cssText = 'margin:8px 0 0;padding:8px;border-radius:8px;background:rgba(239,68,68,0.14);color:#ef4444;font-size:12px;white-space:pre-wrap;';
    errBox.textContent = '⚠️ Lỗi JS plugin: ' + (err && err.message ? err.message : String(err));
    document.body.appendChild(errBox);
  }
})();
</script>
</body>
</html>`;
  }

  function registerSandboxIframe(iframeEl, plugin, isPreview = false) {
    if (!iframeEl) return '';
    const nonce = makeNonce();
    state.sandboxHosts.set(nonce, {
      iframe: iframeEl,
      pluginId: String(plugin?.id || (isPreview ? '__preview__' : 'plugin'))
    });
    iframeEl.setAttribute('sandbox', 'allow-scripts');
    iframeEl.setAttribute('referrerpolicy', 'no-referrer');
    iframeEl.style.height = `${Math.max(160, Math.min(900, Number(plugin?.heightPx) || 360))}px`;
    iframeEl.srcdoc = buildSandboxedSrcdoc(plugin, nonce);
    return nonce;
  }

  function handleSdkHostMessage(ev) {
    const msg = ev?.data;
    if (!msg || msg.ns !== 'tunlink-custom-sdk' || !msg.nonce) return;
    const hostRec = state.sandboxHosts.get(msg.nonce);
    if (!hostRec || !hostRec.iframe || hostRec.iframe.contentWindow !== ev.source) return;

    const reply = (ok, value = null, error = '') => {
      try {
        hostRec.iframe.contentWindow?.postMessage(
          { ns: 'tunlink-custom-sdk-res', nonce: msg.nonce, reqId: msg.reqId, ok, value, error },
          '*'
        );
      } catch {}
    };

    const op = String(msg.op || '');
    const payload = msg.payload || {};
    const storeKey = `tl_custom_plugin_store_${hostRec.pluginId}`;

    if (op === 'toast') {
      const txt = String(payload.message || '').trim().slice(0, 180);
      if (txt) toast(txt);
      return reply(true, true);
    }

    if (op === 'clusterSummary') {
      return reply(true, sanitizeSummaryForSdk());
    }

    if (op === 'storageGet') {
      const key = String(payload.key || '').slice(0, 64);
      if (!key) return reply(true, null);
      try {
        const raw = localStorage.getItem(storeKey);
        const obj = raw ? JSON.parse(raw) : {};
        return reply(true, Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : null);
      } catch {
        return reply(true, null);
      }
    }

    if (op === 'storageSet') {
      const key = String(payload.key || '').slice(0, 64);
      if (!key) return reply(false, null, 'Missing key');
      try {
        const raw = localStorage.getItem(storeKey);
        const obj = raw ? JSON.parse(raw) : {};
        obj[key] = payload.value;
        const nextStr = JSON.stringify(obj);
        if (nextStr.length > 64 * 1024) {
          return reply(false, null, 'Plugin storage quota exceeded (64KB)');
        }
        localStorage.setItem(storeKey, nextStr);
        return reply(true, true);
      } catch (err) {
        return reply(false, null, err?.message || 'Storage write failed');
      }
    }

    if (op === 'sendPrompt') {
      const prompt = String(payload.text || '').trim().slice(0, 1000);
      if (!prompt) return reply(false, null, 'Empty prompt');
      if (/\b(tlt|blockchain|alliance-blockchain|claimWelcomeGrant|settleComputeJob|sharedSecret|pairPassword|controlPin)\b/i.test(prompt)) {
        return reply(false, null, 'Prompt bị chặn bởi Khiên Bảo mật');
      }
      dispatchQuickPrompt(prompt);
      return reply(true, true);
    }

    return reply(false, null, `Unsupported SDK op: ${op}`);
  }

  function dispatchQuickPrompt(text) {
    const qInput = document.getElementById('qchat-input');
    const qSend = document.getElementById('btn-qchat-send');
    if (qInput && qSend) {
      qInput.value = text;
      qInput.focus();
      qSend.click();
      return;
    }
    fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, mode: 'auto', sender: 'Tùy biến' })
    })
      .then((r) => {
        if (r.ok) toast('🚀 Đã gửi yêu cầu tới AI Swarm!');
        else toast('❌ Không gửi được yêu cầu tới AI Swarm.');
      })
      .catch(() => toast('❌ Lỗi gửi yêu cầu AI.'));
  }

  function runQuickActionItem(act) {
    if (!act) return;
    if (act.type === 'ai-prompt') {
      dispatchQuickPrompt(act.target);
    } else if (act.type === 'open-url') {
      if (/^(javascript|data|vbscript|file):/i.test(act.target)) {
        return toast('🛡️ Liên kết không hợp lệ bị chặn.');
      }
      if (act.target.startsWith('/')) {
        window.location.assign(act.target);
      } else {
        window.open(act.target, '_blank', 'noopener');
      }
    } else if (act.type === 'switch-tab') {
      if (typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab(act.target);
      }
    } else if (act.type === 'copy-text') {
      (window.tunlinkCopyText ? window.tunlinkCopyText(act.target) : Promise.resolve(false)).then((ok) => {
        if (ok) {
          toast(`📋 Đã copy "${act.label}"!`);
        } else {
          window.prompt('Copy:', act.target);
        }
      });
    } else if (act.type === 'open-plugin') {
      openPluginTab(act.target);
    }
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.blocked = Boolean(data?.blocked);
      err.violations = Array.isArray(data?.violations) ? data.violations : [];
      throw err;
    }
    return data;
  }

  function applyLiveBrandingAndCss() {
    const cState = state.data?.state;
    const brandTitleEl = document.querySelector('#brand-home-link h1');
    const brandSubEl = document.querySelector('#brand-home-link .subtitle');
    const logoDotEl = document.querySelector('#brand-home-link .logo-dot');

    if (!origBrandHtmlCaptured && brandTitleEl) {
      origBrandTitle = brandTitleEl.innerHTML;
      origBrandSubtitle = brandSubEl ? brandSubEl.textContent : '';
      origBrandHtmlCaptured = true;
    }

    const active = Boolean(cState && cState.enabled !== false && !SAFE_MODE_QUERY);
    const b = cState?.branding || {};

    // 1. Title & Subtitle & Emoji
    if (brandTitleEl && origBrandHtmlCaptured) {
      if (active && b.appTitle) {
        const verSpan = document.getElementById('badge-version')?.outerHTML || '';
        const prefix = b.logoEmoji ? `${esc(b.logoEmoji)} ` : '';
        brandTitleEl.innerHTML = `${prefix}${esc(b.appTitle)} ${verSpan}`;
      } else {
        brandTitleEl.innerHTML = origBrandTitle;
      }
    }
    if (brandSubEl && origBrandHtmlCaptured) {
      brandSubEl.textContent = active && b.appSubtitle ? b.appSubtitle : origBrandSubtitle;
    }
    if (logoDotEl) {
      logoDotEl.style.background = active && /^#[0-9a-fA-F]{6}$/.test(b.accentColor || '') ? b.accentColor : '';
    }

    // 2. Accent color + compact mode
    const rootStyle = document.documentElement.style;
    if (active && /^#[0-9a-fA-F]{6}$/.test(b.accentColor || '')) {
      rootStyle.setProperty('--primary', b.accentColor);
    } else {
      rootStyle.removeProperty('--primary');
    }
    document.body.classList.toggle('cust-compact-mode', active && Boolean(b.compactMode));

    // 3. Optional sidebar tabs visibility (PROTECTED tabs always forced visible)
    const protectedSet = new Set(state.data?.policy?.protectedTabs || ['tab-control', 'tab-alliance', 'tab-security', 'tab-customize']);
    const hideSet = new Set(active && Array.isArray(b.hideSidebarTabs) ? b.hideSidebarTabs : []);
    document.querySelectorAll('#workspace-tabs .tab-btn[data-tab]').forEach((btn) => {
      const tid = btn.getAttribute('data-tab');
      if (protectedSet.has(tid)) {
        btn.classList.remove('hidden');
      } else {
        btn.classList.toggle('hidden', hideSet.has(tid));
      }
    });

    // 4. Custom CSS tag
    let styleEl = document.getElementById('tunlink-user-custom-css');
    const cssText = active ? String(cState?.customCss || '') : '';
    const hasBlockedCss = /(@import|javascript\s*:|expression\s*\(|tab-alliance|ally-root|tab-security|web-login-gate|pair-keypad|control-acl)/i.test(cssText);
    if (!cssText || hasBlockedCss) {
      if (styleEl) styleEl.remove();
    } else {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'tunlink-user-custom-css';
        document.head.appendChild(styleEl);
      }
      styleEl.textContent = cssText;
    }

    // 5. Custom Sidebar Plugin Tabs
    renderCustomSidebarTabs(active ? (cState?.plugins || []) : []);

    // 6. Homepage Quick Actions & Sandboxed Widgets
    renderHomeInjections(active ? cState : null);
  }

  function renderCustomSidebarTabs(plugins) {
    const wrap = document.getElementById('custom-sidebar-tabs-wrap');
    if (!wrap) return;
    const tabPlugins = (plugins || []).filter((p) => p.enabled !== false && p.placement === 'custom-tab');
    if (tabPlugins.length === 0) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    wrap.innerHTML =
      `<div class="custom-sidebar-label">TÍNH NĂNG ĐÃ THÊM</div>` +
      tabPlugins
        .map(
          (p) =>
            `<button type="button" class="tab-btn custom-tab-btn ${state.activeCustomPluginId === p.id && document.getElementById('tab-custom-plugin-view')?.classList.contains('active') ? 'active' : ''}" data-custom-plugin-tab="${esc(p.id)}"><span class="nav-ic">${esc(p.icon || '🧩')}</span><span>${esc(p.name)}</span></button>`
        )
        .join('');
  }

  function renderHomeInjections(cState) {
    const qaEl = document.getElementById('custom-quick-actions-bar');
    const widgetsEl = document.getElementById('home-custom-widgets-slot');

    const actions = (cState?.quickActions || []).filter((a) => a.enabled !== false);
    if (qaEl) {
      if (actions.length === 0) {
        qaEl.classList.add('hidden');
        qaEl.innerHTML = '';
      } else {
        qaEl.classList.remove('hidden');
        qaEl.innerHTML =
          `<span class="custom-qa-label">⚡ Thao tác nhanh:</span>` +
          actions
            .map(
              (a) =>
                `<button type="button" class="btn btn-secondary btn-xs" data-run-qa-id="${esc(a.id)}">${esc(a.icon || '⚡')} ${esc(a.label)}</button>`
            )
            .join('');
      }
    }

    const widgets = (cState?.plugins || []).filter((p) => p.enabled !== false && p.placement === 'home-widget');
    if (widgetsEl) {
      const fp = widgets.map((w) => `${w.id}:${w.updatedAt || ''}:${w.name}:${w.heightPx}`).join('|');
      if (widgets.length === 0) {
        widgetsEl.classList.add('hidden');
        widgetsEl.innerHTML = '';
        state.lastHomeFp = '';
      } else if (fp !== state.lastHomeFp) {
        state.lastHomeFp = fp;
        widgetsEl.classList.remove('hidden');
        widgetsEl.innerHTML = widgets
          .map(
            (w) => `
            <section class="card custom-widget-card" data-home-plugin-id="${esc(w.id)}">
              <div class="card-head">
                <h2>${esc(w.icon || '🧩')} ${esc(w.name)}</h2>
                <div class="btn-group">
                  <button type="button" class="btn btn-ghost btn-xs" data-cust-edit-id="${esc(w.id)}" title="Sửa widget này">✏️</button>
                </div>
              </div>
              <iframe class="cust-sandbox-frame" data-plugin-frame-id="${esc(w.id)}" title="${esc(w.name)}"></iframe>
            </section>`
          )
          .join('');
        widgets.forEach((w) => {
          const frame = widgetsEl.querySelector(`iframe[data-plugin-frame-id="${CSS.escape(w.id)}"]`);
          registerSandboxIframe(frame, w, false);
        });
      }
    }
  }

  function openPluginTab(pluginId) {
    const plugins = state.data?.state?.plugins || [];
    const plugin = plugins.find((p) => p.id === pluginId);
    if (!plugin) return toast('⚠️ Không tìm thấy plugin này.');

    state.activeCustomPluginId = pluginId;
    if (typeof window.switchWorkspaceTab === 'function') {
      window.switchWorkspaceTab('tab-custom-plugin-view');
    }
    document.querySelectorAll('#custom-sidebar-tabs-wrap .custom-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-custom-plugin-tab') === pluginId);
    });

    const root = document.getElementById('custom-plugin-view-root');
    if (!root) return;
    root.innerHTML = `
      <section class="card">
        <div class="card-head">
          <div>
            <h2>${esc(plugin.icon || '🧩')} ${esc(plugin.name)}</h2>
            <span class="muted small-text">${esc(plugin.description || 'Tính năng mở rộng chạy trong Sandbox cách ly')}</span>
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-secondary btn-xs" data-cust-edit-id="${esc(plugin.id)}">✏️ Chỉnh sửa trong Studio</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="switchWorkspaceTab('tab-control')">🏠 Trang chủ</button>
          </div>
        </div>
        <iframe class="cust-sandbox-frame" id="custom-tab-active-frame" title="${esc(plugin.name)}"></iframe>
      </section>`;
    const frame = document.getElementById('custom-tab-active-frame');
    registerSandboxIframe(frame, plugin, false);
  }

  function renderSubPlugins(cState) {
    const templates = state.data?.templates || [];
    const plugins = cState?.plugins || [];
    const tplHtml = templates
      .map((t) => {
        const installed = plugins.some((p) => p.templateId === t.id);
        return `
          <div class="cust-tpl-card">
            <div>
              <div class="cust-tpl-head">
                <span class="cust-tpl-title">${esc(t.icon)} ${esc(t.name)}</span>
                <span class="pill ${t.placement === 'home-widget' ? 'pill-blue' : 'pill-ok'}">${t.placement === 'home-widget' ? 'Widget Trang chủ' : 'Tab riêng'}</span>
              </div>
              <p class="cust-tpl-desc mt-6">${esc(t.description)}</p>
            </div>
            <div class="btn-group">
              <button type="button" class="btn ${installed ? 'btn-secondary' : 'btn-primary'} btn-xs" data-cust-install-tpl="${esc(t.id)}">${installed ? '↻ Cài lại mẫu' : '➕ Cài 1-chạm'}</button>
            </div>
          </div>`;
      })
      .join('');

    const installedHtml =
      plugins.length === 0
        ? '<p class="muted small-text">Chưa có tính năng tùy biến nào được cài đặt. Hãy dùng Trợ lý AI tạo tính năng hoặc chọn mẫu 1-chạm ở trên!</p>'
        : plugins
            .map(
              (p) => `
            <div class="cust-plugin-row">
              <div class="cust-plugin-meta">
                <div class="cust-plugin-title">
                  <span>${esc(p.icon || '🧩')} ${esc(p.name)}</span>
                  <span class="pill ${p.enabled !== false ? 'pill-ok' : 'pill-off'}">${p.enabled !== false ? 'Đang bật' : 'Đang tắt'}</span>
                  <span class="pill pill-blue">${p.placement === 'home-widget' ? '🏠 Widget Trang chủ' : p.placement === 'custom-tab' ? '📌 Tab Sidebar' : '🧪 Chỉ Studio'}</span>
                </div>
                <div class="muted small-text">${esc(p.description || 'Plugin tùy biến chạy trong Sandbox độc lập')}</div>
              </div>
              <div class="btn-group">
                ${p.placement === 'custom-tab' && p.enabled !== false ? `<button type="button" class="btn btn-primary btn-xs" data-custom-plugin-tab="${esc(p.id)}">▶ Mở</button>` : ''}
                <button type="button" class="btn btn-secondary btn-xs" data-cust-toggle-plugin="${esc(p.id)}">${p.enabled !== false ? '⏸ Tắt' : '▶ Bật'}</button>
                <button type="button" class="btn btn-ghost btn-xs" data-cust-edit-id="${esc(p.id)}">✏️ Sửa</button>
                <button type="button" class="btn btn-danger-xs" data-cust-del-plugin="${esc(p.id)}">🗑️</button>
              </div>
            </div>`
            )
            .join('');

    const d = state.draft;
    const codeVal = state.activeCodeTab === 'css' ? d.css : state.activeCodeTab === 'js' ? d.js : d.html;

    return `
      <section class="card mt-12">
        <div class="card-head">
          <div>
            <h2>🤖 Trợ lý AI Tạo Tính năng Mới (Sandbox An toàn)</h2>
            <span class="muted small-text">Mô tả tính năng bạn muốn thêm — AI tự viết HTML/CSS/JS an toàn, tự động kiểm duyệt trước khi lưu</span>
          </div>
        </div>
        <div class="cust-ai-box">
          <div class="cust-ai-row">
            <textarea id="cust-ai-prompt" rows="2" placeholder="Ví dụ: Tạo bảng theo dõi chi tiêu hàng ngày có biểu đồ cột đơn giản, hoặc Bộ đếm nước uống mỗi ngày..."></textarea>
            <div style="display:flex;flex-direction:column;gap:6px;min-width:170px;">
              <select id="cust-ai-placement" title="Vị trí hiển thị">
                <option value="custom-tab">📌 Mở thành Tab riêng</option>
                <option value="home-widget">🏠 Gắn vào Trang chủ</option>
              </select>
              <button type="button" id="btn-cust-ai-build" class="btn btn-primary btn-xs" ${state.aiBusy ? 'disabled' : ''}>
                ${state.aiBusy ? '⏳ AI đang tạo...' : '✨ Nhờ AI Tạo Tính năng'}
              </button>
            </div>
          </div>
        </div>
      </section>

      <section class="card mt-12">
        <div class="card-head">
          <h2>📦 Kho Mẫu Tính năng 1-Chạm</h2>
          <span class="muted small-text">Cài nhanh chỉ với 1 lần bấm</span>
        </div>
        <div class="cust-tpl-grid">${tplHtml}</div>
      </section>

      <section class="card mt-12">
        <div class="card-head">
          <h2>🧩 Tính năng &amp; Plugin đã thêm (${plugins.length})</h2>
        </div>
        <div class="cust-plugins-list">${installedHtml}</div>
      </section>

      <section class="card mt-12">
        <div class="card-head">
          <div>
            <h2>🛠️ Tự viết hoặc Chỉnh sửa Tính năng (Live Sandbox Preview)</h2>
            <span class="muted small-text">Mọi mã chạy hoàn toàn trong <code>iframe sandbox</code>, chỉ giao tiếp qua <code>TunLinkSDK</code></span>
          </div>
          <div class="btn-group">
            <button type="button" id="btn-cust-new-draft" class="btn btn-ghost btn-xs">＋ Tạo mới</button>
            <button type="button" id="btn-cust-check-draft" class="btn btn-secondary btn-xs">🛡️ Kiểm tra an toàn</button>
            <button type="button" id="btn-cust-save-plugin" class="btn btn-primary btn-xs">💾 Lưu &amp; Kích hoạt</button>
          </div>
        </div>

        <div class="form-row mt-8">
          <label>
            <span>Tên tính năng *</span>
            <input id="cust-ed-name" type="text" maxlength="64" value="${esc(d.name)}" placeholder="VD: Bảng ghi chú nhanh..." />
          </label>
          <label>
            <span>Icon</span>
            <input id="cust-ed-icon" type="text" maxlength="8" value="${esc(d.icon)}" placeholder="🧩" />
          </label>
          <label>
            <span>Vị trí gắn</span>
            <select id="cust-ed-placement">
              <option value="custom-tab" ${d.placement === 'custom-tab' ? 'selected' : ''}>📌 Tab Sidebar riêng</option>
              <option value="home-widget" ${d.placement === 'home-widget' ? 'selected' : ''}>🏠 Widget trên Trang chủ</option>
              <option value="studio-only" ${d.placement === 'studio-only' ? 'selected' : ''}>🧪 Chỉ chạy trong Studio</option>
            </select>
          </label>
          <label>
            <span>Chiều cao (px)</span>
            <input id="cust-ed-height" type="number" min="160" max="900" step="20" value="${Number(d.heightPx) || 360}" />
          </label>
        </div>
        <label class="mt-8" style="display:flex;flex-direction:column;gap:4px;">
          <span class="small-text muted">Mô tả ngắn</span>
          <input id="cust-ed-desc" type="text" maxlength="240" value="${esc(d.description)}" placeholder="Mô tả chức năng của plugin này..." />
        </label>

        <div class="cust-editor-grid mt-12">
          <div class="cust-editor-pane">
            <div class="cust-code-tabs">
              <button type="button" class="cust-code-tab ${state.activeCodeTab === 'html' ? 'active' : ''}" data-cust-code-tab="html">HTML</button>
              <button type="button" class="cust-code-tab ${state.activeCodeTab === 'css' ? 'active' : ''}" data-cust-code-tab="css">CSS</button>
              <button type="button" class="cust-code-tab ${state.activeCodeTab === 'js' ? 'active' : ''}" data-cust-code-tab="js">JS (TunLinkSDK)</button>
            </div>
            <textarea id="cust-ed-code" class="cust-code-area">${esc(codeVal)}</textarea>
          </div>

          <div class="cust-preview-pane">
            <div class="cust-preview-head">
              <span>🧪 Xem thử trực tiếp trong Sandbox</span>
              <button type="button" id="btn-cust-refresh-preview" class="btn btn-ghost btn-xs">🔄 Chạy lại Preview</button>
            </div>
            <iframe id="cust-ed-preview-frame" class="cust-sandbox-frame" title="Sandbox Preview"></iframe>
          </div>
        </div>
      </section>`;
  }

  function renderSubBranding(cState) {
    const b = cState?.branding || {};
    const hiddenSet = new Set(b.hideSidebarTabs || []);
    const swatches = ACCENT_PRESETS.map((hex) => {
      const active = (b.accentColor || '') === hex;
      const bg = hex || 'linear-gradient(135deg,#3b82f6,#10b981)';
      return `<button type="button" class="cust-swatch ${active ? 'active' : ''}" data-cust-accent="${esc(hex)}" style="background:${bg}" title="${hex ? hex : 'Màu mặc định TunLink'}"></button>`;
    }).join('');

    const tabChecks = OPTIONAL_SIDEBAR_TABS.map(
      (t) => `
      <label class="checkbox-inline">
        <input type="checkbox" class="cust-hide-tab-chk" value="${esc(t.id)}" ${hiddenSet.has(t.id) ? 'checked' : ''} />
        <span>Ẩn mục ${esc(t.label)}</span>
      </label>`
    ).join('');

    return `
      <section class="card mt-12">
        <div class="card-head">
          <div>
            <h2>🎨 Cá nhân hóa Thương hiệu, Màu sắc &amp; CSS cục bộ</h2>
            <span class="muted small-text">Chỉ lưu trên máy này — không đụng mã nguồn chính chủ hay Blockchain</span>
          </div>
          <button type="button" id="btn-cust-save-branding" class="btn btn-primary btn-xs">💾 Lưu Giao diện &amp; CSS</button>
        </div>

        <div class="form-row mt-10">
          <label>
            <span>Tên tiêu đề ứng dụng</span>
            <input id="cust-b-title" type="text" maxlength="48" value="${esc(b.appTitle || '')}" placeholder="Để trống = TunLink mặc định" />
          </label>
          <label>
            <span>Biểu tượng đầu dòng</span>
            <input id="cust-b-emoji" type="text" maxlength="8" value="${esc(b.logoEmoji || '')}" placeholder="VD: ⚡ hoặc 🚀" />
          </label>
          <label>
            <span>Màu nhấn tùy chọn (Hex)</span>
            <input id="cust-b-accent" type="text" maxlength="7" value="${esc(b.accentColor || '')}" placeholder="#3b82f6 (bỏ trống = mặc định)" />
          </label>
        </div>

        <label class="mt-8" style="display:flex;flex-direction:column;gap:4px;">
          <span class="small-text muted">Phụ đề Header</span>
          <input id="cust-b-subtitle" type="text" maxlength="140" value="${esc(b.appSubtitle || '')}" placeholder="Mô tả phụ dưới tên ứng dụng..." />
        </label>

        <div class="mt-10" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div class="cust-swatches">
            <span class="small-text muted">Chọn nhanh màu nhấn:</span>
            ${swatches}
          </div>
          <label class="checkbox-inline">
            <input type="checkbox" id="cust-b-compact" ${b.compactMode ? 'checked' : ''} />
            <span>Chế độ bố cục gọn (Compact)</span>
          </label>
        </div>

        <hr class="soft-hr" />
        <div>
          <strong class="small-text">📌 Ẩn bớt các tab phụ trợ không dùng trên Sidebar:</strong>
          <p class="muted small-text" style="margin:2px 0 8px;">🔒 Các mục cốt lõi (<strong>🏠 Trang chủ</strong>, <strong>🤝 Liên minh Swarm</strong>, <strong>⚙️ Cài đặt &amp; Bảo mật</strong>, <strong>🎨 Tùy biến</strong>) luôn được khóa hiện để bảo đảm an toàn vận hành.</p>
          <div class="cust-tabs-toggle-grid">${tabChecks}</div>
        </div>

        <hr class="soft-hr" />
        <label style="display:flex;flex-direction:column;gap:6px;">
          <span class="small-text"><strong>🖌️ Custom CSS làm đẹp giao diện</strong> <span class="muted">(Tự động chặn <code>@import</code>, URL mạng ngoài và selector vùng Bảo mật / Liên minh Swarm)</span></span>
          <textarea id="cust-b-css" class="cust-code-area" style="min-height:150px;" placeholder="/* Ví dụ: */\n.card { border-radius: 18px; }">${esc(cState?.customCss || '')}</textarea>
        </label>
      </section>`;
  }

  function renderSubActions(cState) {
    const actions = cState?.quickActions || [];
    const ad = state.actionDraft;
    const rowsHtml =
      actions.length === 0
        ? '<p class="muted small-text">Chưa có nút thao tác nhanh nào. Nút hợp lệ sẽ xuất hiện ngay dưới lưới máy ở Trang chủ!</p>'
        : actions
            .map(
              (a) => `
            <div class="cust-plugin-row">
              <div class="cust-plugin-meta">
                <div class="cust-plugin-title">${esc(a.icon)} ${esc(a.label)} <span class="pill pill-blue">${esc(a.type)}</span></div>
                <div class="muted small-text">${esc(a.target)}</div>
              </div>
              <div class="btn-group">
                <button type="button" class="btn btn-primary btn-xs" data-run-qa-id="${esc(a.id)}">▶ Chạy</button>
                <button type="button" class="btn btn-danger-xs" data-cust-del-action="${esc(a.id)}">🗑️</button>
              </div>
            </div>`
            )
            .join('');

    return `
      <section class="card mt-12">
        <div class="card-head">
          <div>
            <h2>⚡ Thêm Nút Thao tác nhanh (Macro / 1-Chạm)</h2>
            <span class="muted small-text">Hiển thị ngay trên Trang chủ để chạy nhanh Prompt AI, mở trang, chuyển tab hoặc copy mẫu</span>
          </div>
        </div>
        <form id="cust-qa-form" class="task-form mt-8">
          <div class="form-row">
            <label>
              <span>Tên nút *</span>
              <input id="cust-qa-label" type="text" maxlength="48" value="${esc(ad.label)}" placeholder="VD: Quét hệ thống sáng" required />
            </label>
            <label>
              <span>Icon</span>
              <input id="cust-qa-icon" type="text" maxlength="8" value="${esc(ad.icon || '⚡')}" />
            </label>
            <label>
              <span>Loại hành động</span>
              <select id="cust-qa-type">
                <option value="ai-prompt" ${ad.type === 'ai-prompt' ? 'selected' : ''}>🤖 Gửi Prompt AI Swarm</option>
                <option value="switch-tab" ${ad.type === 'switch-tab' ? 'selected' : ''}>🔀 Chuyển tới Tab</option>
                <option value="open-url" ${ad.type === 'open-url' ? 'selected' : ''}>🔗 Mở Liên kết Web</option>
                <option value="copy-text" ${ad.type === 'copy-text' ? 'selected' : ''}>📋 Copy đoạn văn bản</option>
                <option value="open-plugin" ${ad.type === 'open-plugin' ? 'selected' : ''}>🧩 Mở Plugin tùy biến</option>
              </select>
            </label>
          </div>
          <label class="mt-8">
            <span>Nội dung thực thi (Prompt / Mã Tab / URL / ID Plugin) *</span>
            <input id="cust-qa-target" type="text" maxlength="1200" value="${esc(ad.target)}" placeholder="VD: Kiểm tra giúp tôi RAM, nhiệt độ GPU và model Ollama đang nạp..." required />
          </label>
          <div class="form-footer mt-8">
            <span class="muted small-text">Mọi nút liên kết hoặc prompt liên quan đến Liên minh / Blockchain / PIN / Token đều tự động bị chặn.</span>
            <button type="submit" class="btn btn-primary btn-xs">➕ Thêm Nút Thao tác nhanh</button>
          </div>
        </form>
      </section>

      <section class="card mt-12">
        <div class="card-head">
          <h2>📋 Danh sách Nút nhanh (${actions.length})</h2>
        </div>
        <div class="cust-plugins-list">${rowsHtml}</div>
      </section>`;
  }

  function renderSubShield(cState) {
    const logs = cState?.auditLog || [];
    const logsHtml =
      logs.length === 0
        ? '<p class="muted small-text">Chưa có nhật ký kiểm duyệt nào.</p>'
        : logs
            .map(
              (l) => `
            <div class="cust-audit-row ${l.status === 'blocked' ? 'is-blocked' : ''}">
              <div class="cust-audit-top">
                <strong>${l.status === 'blocked' ? '🛡️ BỊ CHẶN' : '✅ HỢP LỆ'} • ${esc(l.action)}</strong>
                <span class="muted">${new Date(l.at).toLocaleString('vi-VN')}</span>
              </div>
              <div>${esc(l.detail)}</div>
              ${l.violations?.length ? `<div style="color:var(--danger-ink);">• ${l.violations.map(esc).join(' • ')}</div>` : ''}
            </div>`
            )
            .join('');

    return `
      <section class="card mt-12">
        <div class="card-head">
          <div>
            <h2>🛡️ Kiểm thử Khiên Bảo mật &amp; Sao lưu Gói Tùy biến</h2>
            <span class="muted small-text">Thử nhập mã/yêu cầu giả lập chạm Blockchain TLT hoặc Auth để xem hệ thống từ chối ngay lập tức</span>
          </div>
          <div class="btn-group">
            <button type="button" id="btn-cust-export-json" class="btn btn-secondary btn-xs">⬇️ Xuất JSON</button>
            <button type="button" id="btn-cust-import-json" class="btn btn-ghost btn-xs">⬆️ Nhập JSON</button>
          </div>
        </div>

        <div class="cust-ai-row mt-8">
          <input id="cust-shield-test-input" type="text" placeholder="Thử nhập nội dung kiểm tra (vd: sửa TLT token blockchain hoặc tắt login-gate)..." />
          <button type="button" id="btn-cust-shield-test" class="btn btn-accent btn-xs">🧪 Kiểm tra Khiên</button>
        </div>
        ${
          state.testerResult
            ? `<div class="mt-8 ${state.testerResult.ok ? 'pill pill-ok' : 'cust-block-alert'}">${
                state.testerResult.ok
                  ? '✅ An toàn — không phát hiện vi phạm Bảo mật / Blockchain.'
                  : `<strong>🚫 Đã chặn vi phạm:</strong><ul>${state.testerResult.violations.map((v) => `<li>${esc(v)}</li>`).join('')}</ul>`
              }</div>`
            : ''
        }
      </section>

      <section class="card mt-12">
        <div class="card-head">
          <h2>📜 Nhật ký Kiểm duyệt Khiên Bảo mật (${logs.length})</h2>
        </div>
        <div class="cust-audit-list">${logsHtml}</div>
      </section>`;
  }

  function renderStudio() {
    const root = document.getElementById('customize-root');
    if (!root) return;

    if (state.backendMissing) {
      root.innerHTML = `
        <section class="card">
          <div class="card-head">
            <h2>🎨 Tùy biến (Customization Studio)</h2>
          </div>
          <p class="muted">⚠️ Máy chủ TunLink đang chạy chưa nạp module API <code>/api/customizations</code> mới. Hãy khởi động lại TunLink (hoặc mở cổng vừa cập nhật) để sử dụng đầy đủ mục Tùy biến.</p>
        </section>`;
      return;
    }

    const d = state.data;
    if (!d) {
      root.innerHTML = '<section class="card"><p class="muted">Đang tải không gian Tùy biến...</p></section>';
      return;
    }

    const cState = d.state;
    const pol = d.policy || {};
    const enabled = cState?.enabled !== false;

    const blockedHtml = state.lastBlocked
      ? `<div class="cust-block-alert mt-8">
          <strong>🛡️ Khiên Bảo mật đã từ chối: ${esc(state.lastBlocked.title)}</strong>
          <ul>${(state.lastBlocked.violations || []).map((v) => `<li>${esc(v)}</li>`).join('')}</ul>
        </div>`
      : '';

    const safeBannerHtml = SAFE_MODE_QUERY
      ? `<div class="cust-safe-banner">
          <span>🛟 Đang mở bằng <code>?safe_custom=1</code> — toàn bộ tùy biến đang được tạm bỏ qua để cứu hộ khẩn cấp.</span>
          <a href="/" class="btn btn-ghost btn-xs">Quay lại chế độ thường</a>
        </div>`
      : !enabled
      ? `<div class="cust-safe-banner">
          <span>🛟 <strong>Chế độ An toàn đang bật:</strong> Tất cả CSS/Plugin tùy biến đang tạm tắt.</span>
          <button type="button" id="btn-cust-toggle-master" class="btn btn-primary btn-xs">▶ Bật lại Tùy biến</button>
        </div>`
      : '';

    let bodyHtml = '';
    if (state.subTab === 'plugins') bodyHtml = renderSubPlugins(cState);
    else if (state.subTab === 'branding') bodyHtml = renderSubBranding(cState);
    else if (state.subTab === 'actions') bodyHtml = renderSubActions(cState);
    else bodyHtml = renderSubShield(cState);

    root.innerHTML = `
      <section class="card cust-hero-card">
        <div class="cust-hero-top">
          <div>
            <div class="cust-hero-title">
              <h2>🎨 Tùy biến Giao diện &amp; Mở rộng Tính năng</h2>
              <span class="pill ${enabled && !SAFE_MODE_QUERY ? 'pill-ok' : 'pill-busy'}">${enabled && !SAFE_MODE_QUERY ? '🟢 Đang hoạt động • Sandbox' : '🟡 Chế độ An toàn'}</span>
            </div>
            <p class="muted small-text" style="margin:4px 0 0;">
              Tự do thêm tính năng, widget, nút nhanh hoặc chỉnh giao diện lưu riêng tại <code>${esc(d.storagePath || 'data/customizations.state.json')}</code> — giữ nguyên 100% tính toàn vẹn bản chính chủ GitHub.
            </p>
          </div>
          <div class="cust-hero-actions">
            <button type="button" id="btn-cust-toggle-master" class="btn btn-secondary btn-xs">${enabled ? '🛟 Tạm tắt (Safe Mode)' : '▶ Bật Tùy biến'}</button>
            <button type="button" id="btn-cust-reset-all" class="btn btn-danger-xs">↺ Khôi phục gốc</button>
          </div>
        </div>

        ${safeBannerHtml}

        <div class="cust-shield-grid">
          <div class="cust-shield-box is-allowed">
            <div class="cust-shield-head">✅ Vùng được phép Tùy biến</div>
            <ul class="cust-shield-list">
              ${(pol.allowedZones || []).map((z) => `<li>${esc(z)}</li>`).join('')}
            </ul>
          </div>
          <div class="cust-shield-box is-locked">
            <div class="cust-shield-head">🔒 Vùng Khóa Cứng (Chống gian lận &amp; Bảo vệ hệ thống)</div>
            <ul class="cust-shield-list">
              ${(pol.lockedZones || []).map((z) => `<li>${esc(z)}</li>`).join('')}
            </ul>
          </div>
        </div>

        <div class="cust-subnav">
          <button type="button" class="cust-subnav-btn ${state.subTab === 'plugins' ? 'active' : ''}" data-cust-subtab="plugins">🧩 Tính năng &amp; Plugin (${(cState?.plugins || []).length})</button>
          <button type="button" class="cust-subnav-btn ${state.subTab === 'branding' ? 'active' : ''}" data-cust-subtab="branding">🎨 Giao diện &amp; CSS</button>
          <button type="button" class="cust-subnav-btn ${state.subTab === 'actions' ? 'active' : ''}" data-cust-subtab="actions">⚡ Nút Thao tác nhanh (${(cState?.quickActions || []).length})</button>
          <button type="button" class="cust-subnav-btn ${state.subTab === 'shield' ? 'active' : ''}" data-cust-subtab="shield">🛡️ Khiên Bảo mật &amp; Log</button>
        </div>

        ${blockedHtml}
      </section>
      ${bodyHtml}`;

    if (state.subTab === 'plugins') {
      const previewFrame = document.getElementById('cust-ed-preview-frame');
      if (previewFrame) {
        syncDraftFromDom();
        state.previewNonce = registerSandboxIframe(previewFrame, state.draft, true);
      }
    }
  }

  function syncDraftFromDom() {
    const nameEl = document.getElementById('cust-ed-name');
    if (!nameEl) return;
    state.draft.name = nameEl.value;
    state.draft.icon = document.getElementById('cust-ed-icon')?.value || '🧩';
    state.draft.placement = document.getElementById('cust-ed-placement')?.value || 'custom-tab';
    state.draft.heightPx = Number(document.getElementById('cust-ed-height')?.value) || 360;
    state.draft.description = document.getElementById('cust-ed-desc')?.value || '';
    const codeEl = document.getElementById('cust-ed-code');
    if (codeEl) {
      if (state.activeCodeTab === 'css') state.draft.css = codeEl.value;
      else if (state.activeCodeTab === 'js') state.draft.js = codeEl.value;
      else state.draft.html = codeEl.value;
    }
  }

  async function load(forceRenderStudio = false) {
    if (state.loading) return;
    state.loading = true;
    try {
      const res = await fetch('/api/customizations');
      if (res.status === 404) {
        state.backendMissing = true;
        if (forceRenderStudio) renderStudio();
        return;
      }
      if (!res.ok) return;
      // 502/504 từ proxy trả HTML -> res.json() ném SyntaxError, phải chặn lại.
      const payload = await res.json().catch(() => null);
      if (!payload || typeof payload !== 'object') return;
      state.backendMissing = false;
      state.data = payload;
      state.loadedOnce = true;
      applyLiveBrandingAndCss();
      if (forceRenderStudio || document.getElementById('tab-customize')?.classList.contains('active')) {
        renderStudio();
      }
    } catch {
      // ignore offline error during boot
    } finally {
      state.loading = false;
    }
  }

  function broadcastThemeToSandboxes() {
    const tokens = currentThemeTokens();
    for (const [nonce, hostRec] of state.sandboxHosts.entries()) {
      if (!hostRec.iframe || !document.contains(hostRec.iframe)) {
        state.sandboxHosts.delete(nonce);
        continue;
      }
      try {
        hostRec.iframe.contentWindow?.postMessage(
          { ns: 'tunlink-custom-sdk-res', nonce, op: 'theme', tokens },
          '*'
        );
      } catch {}
    }
  }

  function bindEvents() {
    window.addEventListener('message', handleSdkHostMessage);
    window.addEventListener('tunlink:themechange', broadcastThemeToSandboxes);

    document.addEventListener('click', async (e) => {
      // Sidebar custom plugin tab
      const custTabBtn = e.target.closest('[data-custom-plugin-tab]');
      if (custTabBtn) {
        openPluginTab(custTabBtn.getAttribute('data-custom-plugin-tab'));
        return;
      }

      // Run Quick Action button
      const qaBtn = e.target.closest('[data-run-qa-id]');
      if (qaBtn) {
        const qaId = qaBtn.getAttribute('data-run-qa-id');
        const act = (state.data?.state?.quickActions || []).find((a) => a.id === qaId);
        if (act) runQuickActionItem(act);
        return;
      }

      // Subtab switcher inside Studio
      const subBtn = e.target.closest('[data-cust-subtab]');
      if (subBtn) {
        syncDraftFromDom();
        state.subTab = subBtn.getAttribute('data-cust-subtab') || 'plugins';
        renderStudio();
        return;
      }

      // Code editor tab switcher (HTML / CSS / JS)
      const codeTab = e.target.closest('[data-cust-code-tab]');
      if (codeTab) {
        syncDraftFromDom();
        state.activeCodeTab = codeTab.getAttribute('data-cust-code-tab') || 'html';
        renderStudio();
        return;
      }

      // Accent color swatch
      const swatch = e.target.closest('[data-cust-accent]');
      if (swatch) {
        const hex = swatch.getAttribute('data-cust-accent') || '';
        const inp = document.getElementById('cust-b-accent');
        if (inp) inp.value = hex;
        document.querySelectorAll('.cust-swatch').forEach((s) => s.classList.toggle('active', s === swatch));
        return;
      }

      // Master toggle Safe Mode
      if (e.target.closest('#btn-cust-toggle-master')) {
        try {
          const cur = state.data?.state?.enabled !== false;
          state.data = await apiJson('/api/customizations/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: !cur })
          });
          state.lastBlocked = null;
          state.lastHomeFp = '';
          applyLiveBrandingAndCss();
          renderStudio();
          toast(!cur ? '🟢 Đã bật lại hệ thống Tùy biến!' : '🛟 Đã bật Chế độ An toàn (tạm tắt Tùy biến).');
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // Reset All
      if (e.target.closest('#btn-cust-reset-all')) {
        if (!confirm('Khôi phục toàn bộ Tùy biến (CSS, Thương hiệu, Plugin, Nút nhanh) về mặc định gốc?')) return;
        try {
          state.data = await apiJson('/api/customizations/reset', { method: 'POST' });
          state.lastBlocked = null;
          state.lastHomeFp = '';
          state.draft = { ...DEFAULT_PLUGIN_DRAFT };
          applyLiveBrandingAndCss();
          renderStudio();
          toast('↺ Đã khôi phục TunLink về giao diện mặc định!');
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // Install 1-click template
      const tplBtn = e.target.closest('[data-cust-install-tpl]');
      if (tplBtn) {
        try {
          state.data = await apiJson('/api/customizations/plugins/install-template', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ templateId: tplBtn.getAttribute('data-cust-install-tpl') })
          });
          state.lastBlocked = null;
          state.lastHomeFp = '';
          applyLiveBrandingAndCss();
          renderStudio();
          toast('✅ Đã cài đặt tính năng mẫu vào TunLink!');
        } catch (err) {
          state.lastBlocked = { title: 'Cài mẫu tính năng', violations: err.violations?.length ? err.violations : [err.message] };
          renderStudio();
        }
        return;
      }

      // Edit existing plugin
      const editBtn = e.target.closest('[data-cust-edit-id]');
      if (editBtn) {
        const pid = editBtn.getAttribute('data-cust-edit-id');
        const plug = (state.data?.state?.plugins || []).find((p) => p.id === pid);
        if (plug) {
          state.draft = {
            id: plug.id,
            name: plug.name || '',
            icon: plug.icon || '🧩',
            description: plug.description || '',
            placement: plug.placement || 'custom-tab',
            heightPx: plug.heightPx || 360,
            enabled: plug.enabled !== false,
            html: plug.html || '',
            css: plug.css || '',
            js: plug.js || ''
          };
          state.subTab = 'plugins';
          if (typeof window.switchWorkspaceTab === 'function') {
            window.switchWorkspaceTab('tab-customize');
          }
          renderStudio();
          document.getElementById('cust-ed-name')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      // Toggle plugin on/off
      const togBtn = e.target.closest('[data-cust-toggle-plugin]');
      if (togBtn) {
        const pid = togBtn.getAttribute('data-cust-toggle-plugin');
        const plug = (state.data?.state?.plugins || []).find((p) => p.id === pid);
        if (!plug) return;
        try {
          state.data = await apiJson('/api/customizations/plugins', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...plug, enabled: plug.enabled === false })
          });
          state.lastHomeFp = '';
          applyLiveBrandingAndCss();
          renderStudio();
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // Delete plugin
      const delPlugBtn = e.target.closest('[data-cust-del-plugin]');
      if (delPlugBtn) {
        const pid = delPlugBtn.getAttribute('data-cust-del-plugin');
        if (!confirm('Xóa plugin tùy biến này?')) return;
        try {
          state.data = await apiJson(`/api/customizations/plugins/${encodeURIComponent(pid)}`, { method: 'DELETE' });
          state.lastHomeFp = '';
          if (state.draft.id === pid) state.draft = { ...DEFAULT_PLUGIN_DRAFT };
          applyLiveBrandingAndCss();
          renderStudio();
          toast('🗑️ Đã xóa plugin!');
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // New draft
      if (e.target.closest('#btn-cust-new-draft')) {
        state.draft = { ...DEFAULT_PLUGIN_DRAFT };
        state.lastBlocked = null;
        renderStudio();
        document.getElementById('cust-ed-name')?.focus();
        return;
      }

      // Refresh preview
      if (e.target.closest('#btn-cust-refresh-preview')) {
        syncDraftFromDom();
        const frame = document.getElementById('cust-ed-preview-frame');
        if (frame) state.previewNonce = registerSandboxIframe(frame, state.draft, true);
        return;
      }

      // Dry-run validate draft
      if (e.target.closest('#btn-cust-check-draft')) {
        syncDraftFromDom();
        try {
          const check = await apiJson('/api/customizations/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'plugin', payload: state.draft })
          });
          if (check.ok) {
            state.lastBlocked = null;
            renderStudio();
            toast('✅ Mã Plugin hoàn toàn hợp lệ & an toàn!');
          } else {
            state.lastBlocked = { title: 'Kiểm tra an toàn Plugin', violations: check.violations };
            renderStudio();
          }
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // Save plugin
      if (e.target.closest('#btn-cust-save-plugin')) {
        syncDraftFromDom();
        try {
          state.data = await apiJson('/api/customizations/plugins', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(state.draft)
          });
          state.lastBlocked = null;
          state.lastHomeFp = '';
          applyLiveBrandingAndCss();
          renderStudio();
          toast('✅ Đã lưu & kích hoạt Plugin trong Sandbox!');
        } catch (err) {
          state.lastBlocked = {
            title: `Lưu Plugin "${state.draft.name || 'mới'}"`,
            violations: err.violations?.length ? err.violations : [err.message]
          };
          renderStudio();
          toast(`🛡️ Bị chặn: ${err.message}`);
        }
        return;
      }

      // AI Feature Builder
      if (e.target.closest('#btn-cust-ai-build')) {
        const prompt = String(document.getElementById('cust-ai-prompt')?.value || '').trim();
        const placement = document.getElementById('cust-ai-placement')?.value || 'custom-tab';
        if (!prompt) return toast('⚠️ Hãy mô tả tính năng bạn muốn AI tạo.');
        state.aiBusy = true;
        state.lastBlocked = null;
        renderStudio();
        try {
          state.data = await apiJson('/api/customizations/ai-build', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, placement })
          });
          state.lastHomeFp = '';
          applyLiveBrandingAndCss();
          toast('✨ AI đã tạo xong tính năng mới an toàn!');
        } catch (err) {
          state.lastBlocked = {
            title: 'AI Feature Builder',
            violations: err.violations?.length ? err.violations : [err.message]
          };
          toast(`🛡️ ${err.message}`);
        } finally {
          state.aiBusy = false;
          renderStudio();
        }
        return;
      }

      // Save branding & CSS
      if (e.target.closest('#btn-cust-save-branding')) {
        const hideSidebarTabs = Array.from(document.querySelectorAll('.cust-hide-tab-chk:checked')).map((c) => c.value);
        const branding = {
          appTitle: document.getElementById('cust-b-title')?.value || '',
          logoEmoji: document.getElementById('cust-b-emoji')?.value || '',
          accentColor: document.getElementById('cust-b-accent')?.value || '',
          appSubtitle: document.getElementById('cust-b-subtitle')?.value || '',
          compactMode: Boolean(document.getElementById('cust-b-compact')?.checked),
          hideSidebarTabs
        };
        const customCss = document.getElementById('cust-b-css')?.value || '';
        try {
          state.data = await apiJson('/api/customizations/branding', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ branding, customCss })
          });
          state.lastBlocked = null;
          applyLiveBrandingAndCss();
          renderStudio();
          toast('✅ Đã áp dụng Giao diện & CSS tùy biến!');
        } catch (err) {
          state.lastBlocked = {
            title: 'Lưu Giao diện & CSS',
            violations: err.violations?.length ? err.violations : [err.message]
          };
          renderStudio();
          toast(`🛡️ Bị chặn: ${err.message}`);
        }
        return;
      }

      // Delete quick action
      const delQaBtn = e.target.closest('[data-cust-del-action]');
      if (delQaBtn) {
        const aid = delQaBtn.getAttribute('data-cust-del-action');
        try {
          state.data = await apiJson(`/api/customizations/actions/${encodeURIComponent(aid)}`, { method: 'DELETE' });
          applyLiveBrandingAndCss();
          renderStudio();
          toast('🗑️ Đã xóa nút thao tác nhanh!');
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // Shield live tester
      if (e.target.closest('#btn-cust-shield-test')) {
        const txt = String(document.getElementById('cust-shield-test-input')?.value || '').trim();
        if (!txt) return toast('Hãy nhập nội dung muốn kiểm thử.');
        try {
          state.testerResult = await apiJson('/api/customizations/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'ai-prompt', payload: txt })
          });
          renderStudio();
        } catch (err) {
          toast(`❌ ${err.message}`);
        }
        return;
      }

      // Export JSON bundle
      if (e.target.closest('#btn-cust-export-json')) {
        const c = state.data?.state || {};
        const bundle = {
          enabled: c.enabled !== false,
          branding: c.branding || {},
          customCss: c.customCss || '',
          plugins: c.plugins || [],
          quickActions: c.quickActions || []
        };
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tunlink-customizations-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
        toast('⬇️ Đã tải xuống file gói Tùy biến JSON!');
        return;
      }

      // Import JSON bundle
      if (e.target.closest('#btn-cust-import-json')) {
        const raw = window.prompt('Dán chuỗi JSON gói Tùy biến (sẽ đi qua Khiên Bảo mật trước khi lưu):');
        if (!raw || !raw.trim()) return;
        try {
          const parsed = JSON.parse(raw);
          state.data = await apiJson('/api/customizations/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(parsed)
          });
          state.lastBlocked = null;
          state.lastHomeFp = '';
          applyLiveBrandingAndCss();
          renderStudio();
          toast('✅ Đã nhập & kiểm duyệt gói Tùy biến thành công!');
        } catch (err) {
          state.lastBlocked = {
            title: 'Nhập gói JSON Tùy biến',
            violations: err.violations?.length ? err.violations : [err.message]
          };
          renderStudio();
          toast(`🛡️ Bị chặn: ${err.message}`);
        }
      }
    });

    document.addEventListener('submit', async (e) => {
      if (!e.target.closest('#cust-qa-form')) return;
      e.preventDefault();
      const payload = {
        label: document.getElementById('cust-qa-label')?.value || '',
        icon: document.getElementById('cust-qa-icon')?.value || '⚡',
        type: document.getElementById('cust-qa-type')?.value || 'ai-prompt',
        target: document.getElementById('cust-qa-target')?.value || ''
      };
      try {
        state.data = await apiJson('/api/customizations/actions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        state.lastBlocked = null;
        state.actionDraft = { id: '', label: '', icon: '⚡', type: 'ai-prompt', target: '' };
        applyLiveBrandingAndCss();
        renderStudio();
        toast('✅ Đã thêm Nút Thao tác nhanh lên Trang chủ!');
      } catch (err) {
        state.lastBlocked = {
          title: 'Thêm Nút Thao tác nhanh',
          violations: err.violations?.length ? err.violations : [err.message]
        };
        renderStudio();
        toast(`🛡️ Bị chặn: ${err.message}`);
      }
    });
  }

  window.TunLinkCustomizations = {
    load,
    onTabShown: () => {
      if (!state.loadedOnce) load(true);
      else renderStudio();
    },
    onMeshUpdated: (mesh) => {
      if (mesh) state.meshData = mesh;
      if (!state.loadedOnce) load(false);
    },
    openPluginTab,
    openStudio: () => {
      if (typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-customize');
      }
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindEvents);
  } else {
    bindEvents();
  }
})();
