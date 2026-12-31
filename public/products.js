'use strict';

(function () {
  let rpcSeq = 1;
  let overviewState = {
    appVersion: '',
    products: [],
    optionalModules: [],
    nodes: [],
    localApps: [],
    companions: [],
    recentJobs: []
  };
  let openMotionPollTimer = null;
  let mcpManifest = { tools: [] };
  let toolsCatalog = [];
  let activeToolCategoryFilter = 'all';
  let toolLeaderboard = null;
  let guideMarkdownCache = '';
  let currentViewId = 'launcher';
  let projectsList = [];
  let activeProjectId = new URLSearchParams(window.location.search).get('projectId') || localStorage.getItem('tunlink_studio_project_v1') || 'default';
  let activeProjectHostNodeId = new URLSearchParams(window.location.search).get('hostNodeId') || localStorage.getItem('tunlink_studio_project_host_v1') || '';
  let initialConvIdFromUrl = new URLSearchParams(window.location.search).get('conversationId') || '';
  let selectedDeliverable = null;
  let deliverableFilter = 'all';
  let availableTargets = [];
  let currentRouting = null;
  let studioFiles = [];
  let pendingAttachments = [];
  let studioConversations = [];
  let activeConversation = null;
  let studioTasks = [];
  let studioTaskPollTimer = null;
  let studioElapsedTickTimer = null;
  let knownRunningTaskIds = new Set();
  let canvixHealthState = {
    loading: true,
    configured: false,
    online: false,
    url: '',
    mcpEnabled: false,
    latencyMs: null,
    version: null
  };
  let canvixConfigUiState = {
    open: false,
    saving: false,
    url: '',
    internalUrl: '',
    mcpEnabled: false,
    source: 'none',
    error: ''
  };
  const PRODUCT_ICONS = { video: '🎬', game: '🎮', design: '🎨', web: '🌐', admin: '🛡️', bridge: '🌉', openmotion: '🎞️' };
  const wireLog = [];

  function formatElapsed(ms) {
    const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
    if (sec < 60) return `${sec}s`;
    return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s`;
  }

  function getStudioMode() {
    // Reuse global Easy | Advanced state (tunlink_ui_mode_v1) across TunLink
    return localStorage.getItem('tunlink_ui_mode_v1') === 'easy' ? 'easy' : 'advance';
  }

  function applyStudioMode(mode) {
    const clean = mode === 'easy' ? 'easy' : 'advance';
    const app = document.getElementById('studio-app');
    if (app) {
      app.classList.toggle('studio-mode-easy', clean === 'easy');
      app.classList.toggle('studio-mode-advance', clean === 'advance');
    }
    document.documentElement.dataset.uiMode = clean === 'easy' ? 'easy' : 'advanced';
  }

  function closeStudioFilePreview() {
    const modal = document.getElementById('studio-file-preview-modal');
    const body = document.getElementById('studio-file-preview-body');
    if (modal) modal.classList.add('hidden');
    if (body) body.innerHTML = '';
  }

  async function openStudioFilePreview({ url = '', name = 'file', mime = '', relPath = '' } = {}) {
    const modal = document.getElementById('studio-file-preview-modal');
    const titleEl = document.getElementById('studio-preview-title');
    const dlEl = document.getElementById('studio-preview-download');
    const tabEl = document.getElementById('studio-preview-open-tab');
    const bodyEl = document.getElementById('studio-file-preview-body');
    if (!modal || !bodyEl || !url) return;
    selectedDeliverable = { url, name: name || 'file', mime: mime || '', relPath: relPath || '' };
    const safeUrl = withSlotPrefix(url);
    if (titleEl) titleEl.textContent = name || 'Xem file';
    if (dlEl) { dlEl.href = safeUrl; dlEl.setAttribute('download', name || ''); }
    if (tabEl) tabEl.href = safeUrl;
    bodyEl.innerHTML = '<div class="studio-muted-note">⏳ Đang mở xem trước...</div>';
    modal.classList.remove('hidden');

    const lower = `${name} ${mime}`.toLowerCase();
    if (/\.(svg|png|jpe?g|webp|gif|bmp|avif)\b/.test(lower) || lower.includes('image/')) {
      bodyEl.innerHTML = `<img class="studio-preview-img" src="${esc(safeUrl)}" alt="${esc(name)}" />`;
      return;
    }
    if (/\.(mp4|webm|mov|m4v)\b/.test(lower) || lower.includes('video/')) {
      bodyEl.innerHTML = `<video class="studio-preview-media" src="${esc(safeUrl)}" controls autoplay></video>`;
      return;
    }
    if (/\.(mp3|wav|ogg|m4a|flac)\b/.test(lower) || lower.includes('audio/')) {
      bodyEl.innerHTML = `<audio class="studio-preview-media" src="${esc(safeUrl)}" controls autoplay></audio>`;
      return;
    }
    if (/\.(md|txt|json|js|mjs|css|html|xml|py|sh|yaml|yml|csv|log)\b/.test(lower) || lower.includes('text/')) {
      try {
        const res = await fetch(safeUrl, { cache: 'no-store' });
        const txt = await res.text();
        bodyEl.innerHTML = `<pre class="studio-preview-text">${esc(txt.slice(0, 200_000))}</pre>`;
        return;
      } catch {}
    }
    bodyEl.innerHTML = `<iframe class="studio-preview-frame" src="${esc(safeUrl)}" title="${esc(name)}"></iframe>`;
  }

  function renderDesignDeliverables(data) {
    const box = document.getElementById('design-result-box');
    if (!box) return;
    const arts = data?.artifacts || [];
    if (!arts.length) {
      box.innerHTML = `<div class="studio-muted-note">${esc(data?.error || 'Chưa có file thiết kế.')}</div>`;
      return;
    }
    box.innerHTML = `<div class="deliverable-preview-grid">${arts.map((a) => `
      <div class="deliverable-card">
        ${/\.(svg|png|jpg|webp)$/i.test(a.name) ? `<img src="${esc(withSlotPrefix(a.previewUrl))}" alt="${esc(a.name)}" style="cursor:pointer;" data-preview-url="${esc(a.previewUrl)}" data-preview-name="${esc(a.name)}" data-preview-mime="${esc(a.mime || '')}" />` : ''}
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:6px;flex-wrap:wrap;">
          <strong style="font-size:0.8rem;word-break:break-all;">${esc(a.name)}</strong>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="studio-btn studio-btn-primary" style="padding:3px 8px;font-size:0.74rem;" data-preview-url="${esc(a.previewUrl)}" data-preview-name="${esc(a.name)}" data-preview-mime="${esc(a.mime || '')}">👁️ Xem</button>
            <button type="button" class="studio-btn studio-btn-outline" style="padding:3px 8px;font-size:0.74rem;" data-edit-in-chat="1" data-file-name="${esc(a.name)}" data-file-url="${esc(a.previewUrl || '')}" data-file-path="${esc(a.relPath || '')}" data-file-mime="${esc(a.mime || '')}">💬 Chat AI</button>
            <a href="${esc(withSlotPrefix(a.previewUrl))}" download="${esc(a.name)}" class="studio-btn studio-btn-ghost" style="padding:3px 8px;font-size:0.74rem;">⬇️ Tải</a>
          </div>
        </div>
      </div>`).join('')}</div>`;
  }

  async function refreshHostedWebSites() {
    const host = document.getElementById('web-sites-list');
    if (!host) return;
    try {
      const res = await fetch(withSlotPrefix('/api/studio/web-sites'), { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      const sites = data?.sites || [];
      if (!sites.length) {
        host.innerHTML = '<div class="studio-muted-note">Chưa có website nào đang chạy. Mô tả ý tưởng ở trên để AI tự code &amp; mở server!</div>';
        return;
      }
      host.innerHTML = sites.map((s) => `
        <div class="deliverable-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <div>
            <strong>🌐 ${esc(s.title)}</strong> <span class="studio-tag">:${s.port}</span>
            <div class="studio-muted-note" style="margin-top:4px;">
              ${s.publicUrl ? `Công khai: <a href="${esc(s.publicUrl)}" target="_blank" rel="noopener noreferrer">${esc(s.publicUrl)}</a> • ` : ''}
              LAN: <a href="${esc(s.lanUrl)}" target="_blank" rel="noopener noreferrer">${esc(s.lanUrl)}</a> •
              Local: <a href="${esc(s.localUrl)}" target="_blank" rel="noopener noreferrer">${esc(s.localUrl)}</a>
            </div>
          </div>
          <button type="button" class="studio-btn studio-btn-danger web-stop-site" data-site-id="${esc(s.siteId)}">⏹️ Dừng</button>
        </div>`).join('');
      host.querySelectorAll('.web-stop-site').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await fetch(withSlotPrefix('/api/studio/web-sites/stop'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ siteId: btn.dataset.siteId })
          });
          showToast('⏹️ Đã dừng website.');
          refreshHostedWebSites();
        });
      });
    } catch {}
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    const el = document.getElementById('studio-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._tm);
    el._tm = setTimeout(() => el.classList.add('hidden'), 3400);
  }

  function recordWire(reqBody, resBody, elapsedMs) {
    wireLog.unshift({
      at: new Date().toLocaleTimeString('vi-VN'),
      method: reqBody.method,
      detail: reqBody.params?.name || reqBody.params?.uri || '',
      elapsedMs,
      req: reqBody,
      res: resBody
    });
    if (wireLog.length > 35) wireLog.length = 35;
    const cnt = document.getElementById('wirelog-count');
    if (cnt) cnt.textContent = String(wireLog.length);
    const host = document.getElementById('wirelog-entries');
    if (host) {
      host.innerHTML = wireLog
        .map((w) => `
          <div class="wirelog-entry">
            <div><strong>[${esc(w.at)}] → ${esc(w.method)} ${esc(w.detail)}</strong> (${w.elapsedMs}ms)</div>
            <div style="color:#94a3b8;">req: ${esc(JSON.stringify(w.req))}</div>
            <div style="color:${w.res?.error || w.res?.result?.isError ? '#fca5a5' : '#86efac'};">res: ${esc(JSON.stringify(w.res).slice(0, 420))}</div>
          </div>`)
        .join('');
    }
  }

  async function callMcp(method, params = {}) {
    const reqBody = { jsonrpc: '2.0', id: rpcSeq++, method, params };
    const t0 = performance.now();
    const res = await fetch('/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody)
    });
    const data = await res.json().catch(() => ({ error: { message: `HTTP ${res.status}` } }));
    const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
    recordWire(reqBody, data, elapsedMs);
    if (res.status === 401) {
      showToast('🔒 Phiên TunLink đã hết hạn — hãy đăng nhập ở Trang chủ trước.');
      throw new Error('AUTH_REQUIRED');
    }
    if (data.error) throw new Error(data.error.message || 'MCP error');
    return data.result;
  }

  function extractStructured(mcpResult) {
    if (mcpResult?.structuredContent) return mcpResult.structuredContent;
    const txt = mcpResult?.content?.[0]?.text || '{}';
    try { return JSON.parse(txt); } catch { return { text: txt }; }
  }

  function withSlotPrefix(apiPath) {
    const match = String(window.location.pathname || '').match(/^(\/\d+)(?=\/|$)/);
    return match ? `${match[1]}${apiPath}` : apiPath;
  }

  function resolveViewFromPath(pathname = window.location.pathname) {
    const clean = String(pathname || '').replace(/^\/\d+(?=\/|$)/, '').replace(/\/+$/, '');
    if (clean === '/products/video') return 'video';
    if (clean === '/products/game') return 'game';
    if (clean === '/products/admin') return 'admin';
    if (clean === '/products/bridge') return 'bridge';
    if (clean === '/products/design') return 'design';
    if (clean === '/products/web') return 'web';
    if (clean === '/products/openmotion') return 'openmotion';
    return 'launcher';
  }

  function navigateProduct(viewId, { pushState = true } = {}) {
    const valid = ['launcher', 'video', 'game', 'admin', 'bridge', 'design', 'web', 'openmotion'].includes(viewId) ? viewId : 'launcher';
    currentViewId = valid;
    document.querySelectorAll('.studio-view').forEach((v) => {
      v.classList.toggle('hidden', v.id !== `view-${valid}`);
    });
    document.querySelectorAll('.studio-nav-link[data-product-nav]').forEach((a) => {
      a.classList.toggle('active', a.getAttribute('data-product-nav') === valid);
    });
    const dock = document.getElementById('studio-workspace-dock');
    if (dock) dock.classList.toggle('hidden', valid === 'launcher');
    if (pushState) {
      const prefixMatch = window.location.pathname.match(/^(\/\d+)(?=\/)/);
      const slotPrefix = prefixMatch ? prefixMatch[1] : '';
      const nextPath = valid === 'launcher' ? `${slotPrefix}/products` : `${slotPrefix}/products/${valid}`;
      if (window.location.pathname !== nextPath) {
        window.history.pushState({ viewId: valid }, '', nextPath);
      }
    }
    try {
      const curPath = window.location.pathname + (window.location.search || '');
      window.TunLinkWorkspaceTabs?.syncCurrentRoute?.(curPath);
      if (window.self !== window.top) {
        window.parent.postMessage({ type: 'tunlink-route-change', path: curPath }, window.location.origin);
      }
    } catch {}
    if (valid === 'video') refreshStudioAppsForView('video');
    if (valid === 'game') refreshStudioAppsForView('game');
    if (valid === 'admin') {
      renderAdminNodesGrid();
      refreshSkyDiveStatus().catch(() => {});
    }
    if (valid === 'bridge') renderBridgeHub();
    if (valid === 'web') refreshHostedWebSites();
    if (valid === 'openmotion') refreshOpenMotionStatus();
    if (valid === 'launcher') refreshCanvixHealth().catch(() => {});
    renderToolsBars();
    if (valid !== 'launcher') {
      loadStudioFoldersAndRouting().catch(() => {});
      loadStudioChatState().catch(() => {});
      loadStudioWorkflows().catch(() => {});
    }
  }

  function safeGetElement(id) {
    const el = document.getElementById(id);
    if (!el) {
      console.warn(`[products] Missing DOM element: #${id}`);
    }
    return el;
  }

  function wireEasyChatMenuButton() {
    const btn = safeGetElement('btn-easy-chat-menu');
    if (!btn) return;
    btn.addEventListener('click', () => {
      const menu = safeGetElement('easy-chat-menu-dropdown');
      if (menu) {
        menu.classList.toggle('hidden');
        btn.setAttribute('aria-expanded', menu.classList.contains('hidden') ? 'false' : 'true');
      }
    });
  }

  function ensureStudioChatPending() {
    let el = safeGetElement('studio-chat-pending');
    if (!el) {
      const container = safeGetElement('studio-chat-container');
      if (container) {
        el = document.createElement('div');
        el.id = 'studio-chat-pending';
        el.className = 'studio-pending-indicator hidden';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        container.appendChild(el);
      }
    }
    return el;
  }

  function updatePendingIndicator(text) {
    const el = ensureStudioChatPending();
    if (!el) return;
    if (text) {
      el.textContent = text;
      el.classList.remove('hidden');
    } else {
      el.textContent = '';
      el.classList.add('hidden');
    }
  }

  function populateNodeSelects() {
    const nodes = (overviewState.nodes || []).filter((n) => n.online);
    const optsHtml = nodes.length > 0
      ? nodes.map((n) => `<option value="${esc(n.nodeId)}">${n.isSelf ? '⭐ ' : ''}${esc(n.nodeName)} • ${esc(n.gpu || 'CPU')} (${esc(n.activeEngine)})</option>`).join('')
      : '<option value="">Máy hiện tại (Local)</option>';
    for (const selId of ['video-node-select', 'game-node-select', 'admin-node-select']) {
      const sel = document.getElementById(selId);
      if (!sel) continue;
      const prev = sel.value;
      sel.innerHTML = optsHtml;
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    }
  }

  function formatCanvixVersionLabel(rawVersion) {
    const clean = String(rawVersion || '').trim();
    if (!clean) return '';
    return /^v/i.test(clean) ? clean : `v${clean}`;
  }

  function renderCanvixCardHtml(state = canvixHealthState) {
    const s = state || {};
    const mcpBadgeHtml = s.mcpEnabled === true
      ? '<span class="module-status-pill is-installed canvix-mcp-badge">MCP Ready</span>'
      : '';
    let dotClass = 'is-loading';
    let statusText = 'Đang kiểm tra trạng thái...';
    if (!s.loading) {
      if (!s.configured) {
        dotClass = 'is-unconfigured';
        statusText = 'Chưa cấu hình';
      } else if (s.online) {
        dotClass = 'is-online';
        const parts = ['Online'];
        if (Number.isFinite(Number(s.latencyMs))) parts.push(`${Math.max(0, Math.round(Number(s.latencyMs)))}ms`);
        const verLabel = formatCanvixVersionLabel(s.version);
        if (verLabel) parts.push(verLabel);
        statusText = parts.join(' • ');
      } else {
        dotClass = 'is-offline';
        statusText = 'Offline';
      }
    }
    const actionHtml = s.configured && s.url
      ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" class="studio-btn studio-btn-primary" style="flex:1;justify-content:center;">Mở Canvix ↗</a>`
      : '<button type="button" class="studio-btn studio-btn-primary" style="flex:1;justify-content:center;" disabled title="Chưa cấu hình CANVIX_URL">Mở Canvix ↗</button>';
    const configFormHtml = canvixConfigUiState.open
      ? `
        <div class="canvix-config-form">
          <label class="canvix-cfg-field">
            <span>URL mở Canvix (CANVIX_URL)</span>
            <input id="canvix-cfg-url" type="url" class="studio-input" placeholder="https://canvix.example.com" value="${esc(canvixConfigUiState.url)}" />
          </label>
          <label class="canvix-cfg-field">
            <span>URL nội bộ health check (tùy chọn)</span>
            <input id="canvix-cfg-internal-url" type="url" class="studio-input" placeholder="http://127.0.0.1:4100 (mặc định = URL trên)" value="${esc(canvixConfigUiState.internalUrl)}" />
          </label>
          <label class="canvix-cfg-field">
            <span>MCP Token (tùy chọn — chỉ bật badge MCP Ready)</span>
            <input id="canvix-cfg-token" type="password" class="studio-input" autocomplete="off" placeholder="${canvixConfigUiState.mcpEnabled ? 'Đã lưu token (để trống để giữ nguyên)' : 'CANVIX_MCP_TOKEN'}" />
          </label>
          ${canvixConfigUiState.mcpEnabled ? '<label class="canvix-cfg-check"><input id="canvix-cfg-clear-token" type="checkbox" /> Xóa MCP token đã lưu</label>' : ''}
          ${canvixConfigUiState.error ? `<div class="canvix-cfg-error">${esc(canvixConfigUiState.error)}</div>` : ''}
          <div class="canvix-cfg-actions">
            <button type="button" class="studio-btn studio-btn-primary" style="flex:1;justify-content:center;" data-canvix-action="save-config" ${canvixConfigUiState.saving ? 'disabled' : ''}>${canvixConfigUiState.saving ? '⏳ Đang lưu...' : '💾 Lưu &amp; Kiểm tra'}</button>
            <button type="button" class="studio-btn studio-btn-ghost" data-canvix-action="cancel-config" ${canvixConfigUiState.saving ? 'disabled' : ''}>Hủy</button>
          </div>
        </div>`
      : '';

    return `
      <article id="canvix-studio-card" class="product-card" style="--card-accent:#ec4899;">
        <div>
          <div class="product-card-top">
            <div class="product-card-ic">🎨</div>
            <div class="canvix-card-badges">
              <span class="studio-tag">Design</span>
              ${mcpBadgeHtml}
            </div>
          </div>
          <h3>Canvix Studio</h3>
          <p>Thiết kế đồ họa mã nguồn mở thay thế Canva (PNG/SVG/PDF/PPTX &amp; MCP).</p>
        </div>
        <div class="canvix-status-row" aria-live="polite">
          <span class="canvix-status-dot ${dotClass}" aria-hidden="true"></span>
          <span>${esc(statusText)}</span>
        </div>
        ${configFormHtml}
        <div class="canvix-card-actions">
          ${actionHtml}
          <button type="button" class="studio-btn studio-btn-ghost" data-canvix-action="toggle-config" title="Cấu hình URL &amp; MCP Token cho Canvix Studio">⚙️ Cấu hình</button>
        </div>
      </article>`;
  }

  function mountOrUpdateCanvixCard({ force = false } = {}) {
    const grid = document.getElementById('launcher-products-grid');
    if (!grid) return;
    const existing = document.getElementById('canvix-studio-card');
    if (!force && canvixConfigUiState.open && existing) return;
    const html = renderCanvixCardHtml(canvixHealthState);
    if (existing) {
      existing.outerHTML = html;
    } else {
      grid.insertAdjacentHTML('beforeend', html);
    }
  }

  async function openCanvixConfigForm() {
    if (canvixConfigUiState.open) {
      canvixConfigUiState.open = false;
      canvixConfigUiState.error = '';
      mountOrUpdateCanvixCard({ force: true });
      return;
    }
    try {
      const res = await fetch(withSlotPrefix('/api/products/canvix/config'), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      canvixConfigUiState = {
        open: true,
        saving: false,
        url: typeof data?.url === 'string' ? data.url : (canvixHealthState.url || ''),
        internalUrl: typeof data?.internalUrl === 'string' ? data.internalUrl : '',
        mcpEnabled: Boolean(data?.mcpEnabled ?? canvixHealthState.mcpEnabled),
        source: typeof data?.source === 'string' ? data.source : 'none',
        error: ''
      };
    } catch {
      canvixConfigUiState = {
        open: true,
        saving: false,
        url: canvixHealthState.url || '',
        internalUrl: '',
        mcpEnabled: Boolean(canvixHealthState.mcpEnabled),
        source: 'none',
        error: ''
      };
    }
    mountOrUpdateCanvixCard({ force: true });
    document.getElementById('canvix-cfg-url')?.focus();
  }

  async function saveCanvixConfigFromUi() {
    const url = document.getElementById('canvix-cfg-url')?.value?.trim() || '';
    const internalUrl = document.getElementById('canvix-cfg-internal-url')?.value?.trim() || '';
    const mcpToken = document.getElementById('canvix-cfg-token')?.value?.trim() || '';
    const clearMcpToken = Boolean(document.getElementById('canvix-cfg-clear-token')?.checked);
    canvixConfigUiState = { ...canvixConfigUiState, url, internalUrl, saving: true, error: '' };
    mountOrUpdateCanvixCard({ force: true });
    try {
      const res = await fetch(withSlotPrefix('/api/products/canvix/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, internalUrl, mcpToken, clearMcpToken })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        canvixConfigUiState = {
          ...canvixConfigUiState,
          saving: false,
          error: data?.error || `HTTP ${res.status}`
        };
        mountOrUpdateCanvixCard({ force: true });
        return;
      }
      if (data.health && typeof data.health === 'object') {
        canvixHealthState = {
          loading: false,
          configured: Boolean(data.health.configured),
          online: Boolean(data.health.online),
          url: typeof data.health.url === 'string' ? data.health.url : '',
          mcpEnabled: Boolean(data.health.mcpEnabled),
          latencyMs: typeof data.health.latencyMs === 'number' && Number.isFinite(data.health.latencyMs) ? data.health.latencyMs : null,
          version: data.health.version != null && String(data.health.version).trim() ? String(data.health.version).trim() : null
        };
      }
      canvixConfigUiState = {
        open: false,
        saving: false,
        url: typeof data.config?.url === 'string' ? data.config.url : '',
        internalUrl: typeof data.config?.internalUrl === 'string' ? data.config.internalUrl : '',
        mcpEnabled: Boolean(data.config?.mcpEnabled),
        source: typeof data.config?.source === 'string' ? data.config.source : 'none',
        error: ''
      };
      mountOrUpdateCanvixCard({ force: true });
      showToast('✅ Đã lưu cấu hình Canvix Studio!');
    } catch (err) {
      canvixConfigUiState = {
        ...canvixConfigUiState,
        saving: false,
        error: err?.message || 'Không thể lưu cấu hình.'
      };
      mountOrUpdateCanvixCard({ force: true });
    }
  }

  async function refreshCanvixHealth() {
    const hadResult = !canvixHealthState.loading;
    if (!hadResult) mountOrUpdateCanvixCard();
    try {
      const res = await fetch(withSlotPrefix('/api/products/canvix/health'), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data && typeof data === 'object') {
        canvixHealthState = {
          loading: false,
          configured: Boolean(data.configured),
          online: Boolean(data.online),
          url: typeof data.url === 'string' ? data.url : '',
          mcpEnabled: Boolean(data.mcpEnabled),
          latencyMs: typeof data.latencyMs === 'number' && Number.isFinite(data.latencyMs) ? data.latencyMs : null,
          version: data.version != null && String(data.version).trim() ? String(data.version).trim() : null
        };
      } else {
        canvixHealthState = {
          loading: false,
          configured: hadResult ? canvixHealthState.configured : false,
          online: false,
          url: hadResult ? canvixHealthState.url : '',
          mcpEnabled: hadResult ? canvixHealthState.mcpEnabled : false,
          latencyMs: null,
          version: null
        };
      }
    } catch {
      canvixHealthState = {
        loading: false,
        configured: hadResult ? canvixHealthState.configured : false,
        online: false,
        url: hadResult ? canvixHealthState.url : '',
        mcpEnabled: hadResult ? canvixHealthState.mcpEnabled : false,
        latencyMs: null,
        version: null
      };
    }
    mountOrUpdateCanvixCard();
  }

  function renderLauncher() {
    const verEl = document.getElementById('launcher-version-tag');
    if (verEl && overviewState.appVersion) verEl.textContent = `MCP v${overviewState.appVersion}`;
    const onlineNodes = (overviewState.nodes || []).filter((n) => n.online).length;
    const onlineBridges = (overviewState.companions || []).filter((c) => c.online).length;
    const installedApps = (overviewState.localApps || []).filter((a) => a.installed).length;

    const pill = document.getElementById('mcp-status-pill');
    if (pill) pill.textContent = `🟢 MCP Ready • ${onlineNodes} máy online`;
    const sNodes = document.getElementById('stat-mcp-nodes');
    const sBr = document.getElementById('stat-mcp-bridges');
    const sTools = document.getElementById('stat-mcp-tools');
    const sApps = document.getElementById('stat-mcp-apps');
    if (sNodes) sNodes.textContent = `${onlineNodes}/${(overviewState.nodes || []).length}`;
    if (sBr) sBr.textContent = `${onlineBridges} online`;
    if (sTools) sTools.textContent = `${(mcpManifest.tools || []).length} tools`;
    if (sApps) sApps.textContent = `${installedApps}/${(overviewState.localApps || []).length}`;

    const grid = document.getElementById('launcher-products-grid');
    if (!grid) return;
    grid.innerHTML = (overviewState.products || []).map((p) => {
      const toolsHtml = (p.mcpTools || []).map((t) => `<span class="mcp-chip">${esc(t)}</span>`).join('');
      const featsHtml = (p.features || []).map((f) => `<li>${esc(f)}</li>`).join('');
      return `
        <article class="product-card" style="--card-accent:${esc(p.accent || '#3b82f6')};">
          <div>
            <div class="product-card-top">
              <div class="product-card-ic">${esc(p.icon || '🚀')}</div>
              <span class="studio-tag">${esc(p.badge || 'MCP')}</span>
            </div>
            <h3>${esc(p.name)}</h3>
            <p>${esc(p.tagline)}</p>
          </div>
          <ul class="product-features">${featsHtml}</ul>
          <div class="product-tools-row">${toolsHtml}</div>
          <div>
            <a href="${esc(p.path)}" class="studio-btn studio-btn-primary" style="width:100%;justify-content:center;" data-product-nav="${esc(p.id)}">Mở ${esc(p.shortName || p.name)} →</a>
          </div>
        </article>`;
    }).join('') + renderCanvixCardHtml(canvixHealthState);

    renderOptionalModulesGrid();
    renderToolsCatalogGrid();
    renderToolsBars();
  }

  function renderToolsCatalogGrid() {
    const grid = document.getElementById('launcher-tools-grid');
    const lbEl = document.getElementById('tool-leaderboard-strip');
    if (lbEl && toolLeaderboard?.best) {
      const topItems = Object.entries(toolLeaderboard.best)
        .filter(([, it]) => it && it.installed && it.score > 0)
        .map(([cat, it]) => `<span class="studio-tag" title="Thay thế: ${esc(it.replaces || '')}">🏆 ${esc(cat)}: ${esc(it.name)} (${it.score}/100 • ${esc(it.grade)})</span>`);
      lbEl.innerHTML = topItems.length > 0 ? `Bảng xếp hạng tốt nhất: ${topItems.join(' ')}` : '';
    }
    const cmpWrap = document.getElementById('tool-comparison-table-wrap');
    if (cmpWrap && Array.isArray(toolsCatalog) && toolsCatalog.length > 0) {
      const sorted = [...toolsCatalog]
        .filter((t) => activeToolCategoryFilter === 'all' || String(t.category || '').toLowerCase() === activeToolCategoryFilter)
        .sort((a, b) => (Number(b.benchmark?.score) || -1) - (Number(a.benchmark?.score) || -1));
      const rows = sorted.map((t) => {
        const b = t.benchmark;
        const scoreCell = b ? `<strong>${esc(b.score)}/100</strong> <span class="studio-tag">${esc(b.grade || '-')}</span>` : '<span class="studio-muted-note">—</span>';
        const latCell = b?.latencyMs ? `${esc(b.latencyMs)}ms` : '—';
        const sizeCell = t.approxMb ? `~${esc(t.approxMb)} MB` : '—';
        const statusCell = t.installed ? '✅ Đã cài' : '⚪ Chưa cài';
        const starsCell = Number(b?.userRating || 0) > 0 ? '★'.repeat(Math.min(5, Number(b.userRating))) : '—';
        return `<tr>
          <td>${esc(t.icon || '🧰')} <strong>${esc(t.name)}</strong></td>
          <td>${esc(t.replaces || '—')}</td>
          <td>${statusCell}</td>
          <td>${scoreCell}</td>
          <td>${latCell}</td>
          <td>${sizeCell}</td>
          <td>${starsCell}</td>
        </tr>`;
      }).join('');
      cmpWrap.innerHTML = `<table class="tool-comparison-table">
        <thead><tr><th>Công cụ</th><th>Thay thế cho</th><th>Trạng thái</th><th>Điểm</th><th>Độ trễ</th><th>Dung lượng</th><th>Đánh giá</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    }
    if (!grid) return;
    if (!Array.isArray(toolsCatalog) || toolsCatalog.length === 0) {
      grid.innerHTML = '<div class="studio-muted-note">Đang tải danh sách công cụ Studio...</div>';
      return;
    }
    const filtered = activeToolCategoryFilter === 'all'
      ? toolsCatalog
      : toolsCatalog.filter((t) => String(t.category || '').toLowerCase() === activeToolCategoryFilter);
    if (filtered.length === 0) {
      grid.innerHTML = '<div class="studio-muted-note">Không có công cụ nào trong danh mục này.</div>';
      return;
    }
    grid.innerHTML = filtered.map((t) => {
      const statusBadge = t.installing
        ? '<span class="module-status-pill is-busy">⏳ Đang cài</span>'
        : t.installed
          ? '<span class="module-status-pill is-installed">✅ Đã có</span>'
          : '<span class="module-status-pill is-none">⚪ Chưa cài</span>';
      let actionHtml = '';
      if (t.installKind === 'manifest') {
        actionHtml = `<button type="button" class="studio-btn ${t.installed ? 'studio-btn-ghost' : 'studio-btn-primary'}" data-install-tool="${esc(t.manifestId || t.id)}" ${t.installing ? 'disabled' : ''}>${t.installed ? '🔄 Cập nhật' : '⬇️ Cài 1-Click'}</button>`;
      } else if (t.installKind === 'download' && t.downloadUrl) {
        actionHtml = `<a href="${esc(withSlotPrefix(t.downloadUrl))}" class="studio-btn studio-btn-amber" download="tunlink-studio-bridge.mjs">⬇️ Tải Bridge</a>`;
      } else if (t.installKind === 'module' && t.moduleId) {
        actionHtml = `<a href="/products/${esc(t.moduleId)}" class="studio-btn studio-btn-primary" data-product-nav="${esc(t.moduleId)}">⚙️ Cài / Mở</a>`;
      }
      const benchBtn = t.canBenchmark
        ? `<button type="button" class="studio-btn studio-btn-ghost" data-bench-tool="${esc(t.id)}" title="Chạy smoke-test &amp; chấm điểm công cụ này">🧪 Test</button>`
        : '';
      const officialHtml = t.officialUrl
        ? `<a href="${esc(t.officialUrl)}" target="_blank" rel="noopener noreferrer" class="studio-btn studio-btn-outline">🌐 Repo</a>`
        : '';
      const replacesBadge = t.replaces ? `<span class="tool-replaces-badge">↪ Thay: ${esc(t.replaces)}</span>` : '';
      const sizeBadge = t.approxMb ? `<span class="mcp-chip">~${esc(t.approxMb)} MB</span>` : '';
      const mcpBadge = t.mcpNative ? '<span class="mcp-chip">MCP-native</span>' : '';
      const bench = t.benchmark;
      const gradeCls = bench?.grade === 'B' ? 'grade-b' : (['C', 'D'].includes(bench?.grade) ? 'grade-c' : '');
      const scoreBadge = bench
        ? `<span class="tool-score-badge ${gradeCls}" title="Độ trễ: ${esc(bench.latencyMs || 0)}ms">🏆 ${esc(bench.score)}/100 • ${esc(bench.grade)}${bench.latencyMs ? ` (${esc(bench.latencyMs)}ms)` : ''}</span>`
        : '';
      const userStars = Number(bench?.userRating || 0);
      const rateHtml = t.canBenchmark
        ? `<span class="tool-rate-row" aria-label="Chấm sao">${[1, 2, 3, 4, 5].map((s) => `<button type="button" class="tool-star-btn ${s <= userStars ? 'is-lit' : ''}" data-rate-tool="${esc(t.id)}" data-rate-val="${s}" title="Đánh giá ${s} sao">★</button>`).join('')}</span>`
        : '';
      const verText = t.version ? `<div class="studio-muted-note"><code>${esc(t.version)}</code></div>` : '';
      return `
        <article class="tool-card">
          <div>
            <div class="tool-card-head">
              <div class="tool-card-title"><span>${esc(t.icon || '🧰')}</span><span>${esc(t.name)}</span></div>
              ${statusBadge}
            </div>
            <div class="tool-score-row">${replacesBadge}${sizeBadge}${mcpBadge}${scoreBadge}${rateHtml}</div>
            <p class="tool-card-desc" style="margin-top:6px;">${esc(t.description || '')}</p>
            ${verText}
          </div>
          <div class="tool-card-actions">
            ${actionHtml}
            ${benchBtn}
            ${officialHtml}
          </div>
        </article>`;
    }).join('');
  }

  function renderToolsBars() {
    const viewIds = ['video', 'game', 'admin', 'bridge', 'openmotion'];
    for (const viewId of viewIds) {
      const host = document.getElementById(`${viewId}-tools-bar`);
      if (!host) continue;
      const items = (toolsCatalog || []).filter((t) => Array.isArray(t.products) && t.products.includes(viewId));
      if (items.length === 0) {
        host.innerHTML = '<span class="studio-muted-note">Đang tải danh sách công cụ...</span>';
        continue;
      }
      const readyCount = items.filter((t) => t.installed).length;
      const chips = items.map((t) => {
        let act = '';
        if (t.installKind === 'manifest' && !t.installed) {
          act = `<button type="button" data-install-tool="${esc(t.manifestId || t.id)}">⬇️ Cài 1-Click</button>`;
        } else if (t.installKind === 'download' && t.downloadUrl) {
          act = `<a href="${esc(withSlotPrefix(t.downloadUrl))}" download="tunlink-studio-bridge.mjs">⬇️ Tải</a>`;
        } else if (t.installKind === 'module' && t.moduleId) {
          act = `<a href="/products/${esc(t.moduleId)}" data-product-nav="${esc(t.moduleId)}">⚙️ Mở</a>`;
        } else if (!t.installed && t.officialUrl) {
          act = `<a href="${esc(t.officialUrl)}" target="_blank" rel="noopener noreferrer">🌐 Tải về</a>`;
        }
        return `<span class="studio-tool-chip ${t.installed ? 'is-ok' : ''}" title="${esc(t.version || t.description || '')}">${t.installed ? '✅' : '⚪'} ${esc(t.icon || '')} ${esc(t.name)} ${act}</span>`;
      }).join('');
      const prevExpanded = host.dataset.expanded === '1';
      host.innerHTML = `
        <div class="studio-tools-summary">
          <span>🧰 Công cụ sẵn sàng: <strong>${readyCount}/${items.length}</strong></span>
          <button type="button" class="studio-tools-toggle" data-tools-toggle="1">${prevExpanded ? 'Thu gọn ▴' : 'Xem chi tiết ▾'}</button>
        </div>
        <div class="studio-tools-detail ${prevExpanded ? '' : 'hidden'}">${chips}</div>
      `;
      host.querySelector('[data-tools-toggle]')?.addEventListener('click', (ev) => {
        const nextOpen = host.dataset.expanded !== '1';
        host.dataset.expanded = nextOpen ? '1' : '0';
        host.querySelector('.studio-tools-detail')?.classList.toggle('hidden', !nextOpen);
        ev.currentTarget.textContent = nextOpen ? 'Thu gọn ▴' : 'Xem chi tiết ▾';
      });
    }
  }

  async function refreshToolsCatalog(force = false) {
    try {
      const url = withSlotPrefix(`/api/studio/tools-catalog${force ? '?refresh=1' : ''}`);
      const res = await fetch(url, { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data && typeof data === 'object' && Array.isArray(data.tools)) {
        toolsCatalog = data.tools;
        if (data.leaderboard) toolLeaderboard = data.leaderboard;
        renderToolsCatalogGrid();
        renderToolsBars();
      }
    } catch {}
  }

  async function runToolBenchmarkFromUi(toolId = '') {
    try {
      showToast(toolId ? `🧪 Đang test & chấm điểm ${toolId}...` : '🏆 Đang benchmark toàn bộ công cụ đã cài...');
      const res = await fetch(withSlotPrefix('/api/studio/tool-benchmarks/run'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toolId ? { toolId } : {})
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (data.leaderboard) toolLeaderboard = data.leaderboard;
      await refreshToolsCatalog(false);
      if (toolId && data.result) {
        showToast(`${data.result.ok ? '✅' : '⚠️'} ${toolId}: ${data.result.score}/100 (${data.result.grade}) • ${data.result.latencyMs}ms`);
      } else {
        showToast(`🏆 Hoàn tất benchmark: ${data.passedCount}/${data.testedCount} công cụ đạt chuẩn!`);
      }
    } catch (err) {
      showToast(`❌ Lỗi benchmark: ${err?.message || ''}`);
    }
  }

  async function runLightweightPipelineFromUi(pipelineName) {
    const outBox = document.getElementById('tool-pipeline-result');
    const samples = {
      sculta_render: 'box(2, 1.5, 1)',
      sculta_to_oxipng: 'box(2, 1.5, 1)',
      d2_to_webp: 'user -> tunlink -> swarm',
      d2_to_svgo: 'user -> tunlink -> swarm',
      typst_pdf: '= TunLink Benchmark\nChạy thử pipeline Typst PDF 1-click.',
      pandoc_html: '# TunLink\n\nPipeline **Pandoc HTML** hoạt động tốt.',
      duckdb_sql: 'SELECT 1 AS ok, 42 AS score;'
    };
    const input = samples[pipelineName] || '';
    if (outBox) {
      outBox.classList.remove('hidden');
      outBox.innerHTML = `<div class="studio-muted-note">⏳ Đang chạy thử pipeline <code>${esc(pipelineName)}</code>...</div>`;
    }
    try {
      const res = await fetch(withSlotPrefix('/api/studio/tool-benchmarks/pipeline'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pipeline: pipelineName, input })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      const savingsTxt = Number(data.beforeBytes) > 0
        ? `Optimization: ${data.beforeBytes} B → ${data.afterBytes} B (-${data.savedPct || 0}%)${Array.isArray(data.stages) ? ` • ${data.stages.join(' → ')}` : ''}`
        : '';
      const detail = data.html || data.stdout || savingsTxt || `Output: ${data.bytes || 0} bytes`;
      if (outBox) {
        outBox.innerHTML = `<div class="studio-card-head"><strong>✅ Pipeline <code>${esc(pipelineName)}</code> thành công (${esc(data.latencyMs || 0)}ms • ${esc(data.bytes || 0)} B)</strong><button type="button" class="studio-btn studio-btn-ghost" onclick="this.closest('#tool-pipeline-result')?.classList.add('hidden')">✕</button></div><pre class="studio-terminal">${esc(String(detail).slice(0, 500))}</pre>`;
      }
      showToast(`✅ ${pipelineName}: ${data.latencyMs || 0}ms (${data.bytes || 0} B)`);
    } catch (err) {
      if (outBox) {
        outBox.innerHTML = `<div class="studio-card-head"><strong>❌ Pipeline <code>${esc(pipelineName)}</code> lỗi</strong><button type="button" class="studio-btn studio-btn-ghost" onclick="this.closest('#tool-pipeline-result')?.classList.add('hidden')">✕</button></div><pre class="studio-terminal">${esc(err?.message || '')}</pre>`;
      }
      showToast(`❌ Lỗi ${pipelineName}: ${err?.message || ''}`);
    }
  }

  async function rateToolFromUi(toolId, rating) {
    try {
      const res = await fetch(withSlotPrefix('/api/studio/tool-benchmarks/rate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolId, rating: Number(rating) })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      showToast(`⭐ Đã chấm ${rating} sao cho ${toolId} (Điểm mới: ${data.record?.score || 0}/100)`);
      await refreshToolsCatalog(false);
    } catch (err) {
      showToast(`❌ Lỗi lưu đánh giá: ${err?.message || ''}`);
    }
  }

  async function triggerToolInstall(toolId) {
    const cleanId = String(toolId || '').trim();
    if (!cleanId) return;
    const box = document.getElementById('studio-tool-install-box');
    const titleEl = document.getElementById('studio-tool-install-title');
    const logEl = document.getElementById('studio-tool-install-log');
    if (box) box.classList.remove('hidden');
    if (titleEl) titleEl.textContent = `⏳ Đang cài đặt "${cleanId}"...`;
    if (logEl) logEl.textContent = `Bắt đầu cài đặt ${cleanId}...\n`;
    try {
      const res = await fetch(withSlotPrefix(`/api/tools/install/${encodeURIComponent(cleanId)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || `HTTP ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('data:')) {
            const raw = line.slice(5).trim();
            try {
              const evt = JSON.parse(raw);
              const msg = evt.line || evt.message || evt.status || '';
              if (msg && logEl) {
                logEl.textContent += `${msg}\n`;
                logEl.scrollTop = logEl.scrollHeight;
              }
            } catch {}
          }
        }
      }
      if (titleEl) titleEl.textContent = `✅ Hoàn tất thao tác cài đặt "${cleanId}"`;
      showToast(`✅ Đã cập nhật công cụ ${cleanId}`);
      await refreshToolsCatalog(true);
      await refreshOverview();
    } catch (err) {
      if (titleEl) titleEl.textContent = `❌ Lỗi cài đặt "${cleanId}"`;
      if (logEl) logEl.textContent += `\n❌ ${err?.message || 'Cài đặt thất bại'}`;
      showToast(`❌ Lỗi cài ${cleanId}: ${err?.message || ''}`);
    }
  }

  function renderSimpleMarkdown(md) {
    const src = String(md || '');
    const blocks = src.split(/```/);
    return blocks.map((part, idx) => {
      if (idx % 2 === 1) {
        const nl = part.indexOf('\n');
        const codeBody = nl >= 0 ? part.slice(nl + 1) : part;
        return `<pre><code>${esc(codeBody)}</code></pre>`;
      }
      const lines = part.split(/\r?\n/);
      const out = [];
      let inList = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          if (inList) { out.push('</ul>'); inList = false; }
          continue;
        }
        const inlineFmt = (s) => esc(s)
          .replace(/`([^`]+)`/g, '<code>$1</code>')
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        if (line.startsWith('### ')) {
          if (inList) { out.push('</ul>'); inList = false; }
          out.push(`<h3>${inlineFmt(line.slice(4))}</h3>`);
        } else if (line.startsWith('## ')) {
          if (inList) { out.push('</ul>'); inList = false; }
          out.push(`<h2>${inlineFmt(line.slice(3))}</h2>`);
        } else if (line.startsWith('# ')) {
          if (inList) { out.push('</ul>'); inList = false; }
          out.push(`<h1>${inlineFmt(line.slice(2))}</h1>`);
        } else if (/^[-*]\s+/.test(line)) {
          if (!inList) { out.push('<ul>'); inList = true; }
          out.push(`<li>${inlineFmt(line.replace(/^[-*]\s+/, ''))}</li>`);
        } else {
          if (inList) { out.push('</ul>'); inList = false; }
          out.push(`<p>${inlineFmt(line)}</p>`);
        }
      }
      if (inList) out.push('</ul>');
      return out.join('\n');
    }).join('\n');
  }

  async function openStudioGuideModal() {
    const modal = document.getElementById('studio-guide-modal');
    const bodyEl = document.getElementById('studio-guide-body');
    if (modal) modal.classList.remove('hidden');
    if (guideMarkdownCache && bodyEl) {
      bodyEl.innerHTML = renderSimpleMarkdown(guideMarkdownCache);
      return;
    }
    if (bodyEl) bodyEl.textContent = '⏳ Đang tải tài liệu hướng dẫn cấu hình...';
    try {
      const res = await fetch(withSlotPrefix('/api/studio/guide'), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data || !data.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      guideMarkdownCache = String(data.markdown || '');
      if (bodyEl) bodyEl.innerHTML = renderSimpleMarkdown(guideMarkdownCache);
    } catch (err) {
      if (bodyEl) bodyEl.textContent = `❌ Không tải được hướng dẫn: ${err?.message || ''}`;
    }
  }

  function formatModuleStateLabel(mod) {
    if (!mod) return { cls: 'is-none', text: '⚪ Chưa cài đặt' };
    if (mod.state === 'installing') return { cls: 'is-busy', text: `⏳ ${mod.step || 'Đang cài đặt...'}` };
    if (mod.state === 'uninstalling') return { cls: 'is-busy', text: '⏳ Đang gỡ cài đặt...' };
    if (mod.state === 'running') return { cls: 'is-running', text: `🟢 Đang chạy (Port ${mod.port})` };
    if (mod.state === 'installed') {
      const parts = [];
      if (mod.localInstalled) parts.push(`Local (${mod.installedMb || 0} MB)`);
      if (mod.skillInstalled) parts.push('Agent Skill');
      return { cls: 'is-installed', text: `✅ Đã cài: ${parts.join(' + ') || 'Sẵn sàng'}` };
    }
    if (mod.state === 'error') return { cls: 'is-error', text: '⚠️ Có cảnh báo/lỗi' };
    return { cls: 'is-none', text: '⚪ Chưa cài — 0 MB' };
  }

  function buildModuleBrowserUrl(mod) {
    const port = Number(mod?.port) || 48795;
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    const host = window.location.hostname || '127.0.0.1';
    return `${proto}//${host}:${port}`;
  }

  function renderOptionalModulesGrid() {
    const host = document.getElementById('launcher-optional-modules-grid');
    if (!host) return;
    const mods = overviewState.optionalModules || [];
    if (mods.length === 0) {
      host.innerHTML = '<div class="studio-muted-note">Chưa có module mở rộng nào được đăng ký.</div>';
      return;
    }
    host.innerHTML = mods.map((m) => {
      const st = formatModuleStateLabel(m);
      const featsHtml = (m.features || []).map((f) => `<li>${esc(f)}</li>`).join('');
      const primaryActionBtn = m.busy
        ? `<button type="button" class="studio-btn studio-btn-outline" disabled>⏳ Đang xử lý...</button>`
        : m.state === 'running'
          ? `<a href="${esc(buildModuleBrowserUrl(m))}" target="_blank" rel="noopener noreferrer" class="studio-btn studio-btn-primary">🚀 Mở OpenMotion</a>
             <button type="button" class="studio-btn studio-btn-outline" data-mod-action="stop" data-mod-id="${esc(m.id)}">⏹️ Dừng</button>`
          : m.localInstalled
            ? `<button type="button" class="studio-btn studio-btn-success" data-mod-action="start" data-mod-id="${esc(m.id)}" ${m.prereqs?.nodeOk === false ? 'title="Cần Node >= ' + esc(m.minNodeVersion) + '"' : ''}>▶️ Khởi chạy</button>
               <button type="button" class="studio-btn studio-btn-danger" data-mod-action="uninstall" data-mod-id="${esc(m.id)}">🗑️ Gỡ</button>`
            : `<button type="button" class="studio-btn studio-btn-primary" data-mod-action="install-local" data-mod-id="${esc(m.id)}">⬇️ Cài đặt ${esc(m.shortName)}</button>
               <button type="button" class="studio-btn studio-btn-amber" data-mod-action="install-skill" data-mod-id="${esc(m.id)}">⚡ Skill (~50 KB)</button>`;
      return `
        <article class="product-card module-card" style="--card-accent:${esc(m.accent || '#ec4899')};">
          <div>
            <div class="product-card-top">
              <div class="product-card-ic">${esc(m.icon || '🧩')}</div>
              <span class="module-status-pill ${esc(st.cls)}">${esc(st.text)}</span>
            </div>
            <h3>${esc(m.name)}</h3>
            <p>${esc(m.tagline)}</p>
          </div>
          <ul class="product-features">${featsHtml}</ul>
          <div class="product-tools-row">
            <span class="mcp-chip">${esc(m.vendor || 'Open Source')}</span>
            <span class="mcp-chip">${esc(m.license || 'Apache-2.0')}</span>
            <span class="mcp-chip">Dung lượng: ${esc(m.installedMb || 0)} MB</span>
          </div>
          <div class="module-card-actions">
            ${primaryActionBtn}
            <a href="${esc(m.path)}" class="studio-btn studio-btn-ghost" data-product-nav="${esc(m.id)}">⚙️ Quản lý →</a>
          </div>
        </article>`;
    }).join('');
  }

  async function refreshStudioAppsForView(kind) {
    const stripId = kind === 'video' ? 'video-apps-strip' : 'game-apps-strip';
    const nodeId = document.getElementById(kind === 'video' ? 'video-node-select' : 'game-node-select')?.value || '';
    const host = document.getElementById(stripId);
    if (!host) return;
    try {
      const res = await callMcp('tools/call', {
        name: 'tunlink_detect_studio_apps',
        arguments: { nodeId }
      });
      const out = extractStructured(res);
      const apps = (out.apps || []).filter((a) => kind === 'video' ? ['video', 'game'].includes(a.category) : ['game', 'admin'].includes(a.category));
      const onlineBridges = (out.companions || []).filter((c) => c.online).length;
      host.innerHTML = `<span class="app-badge ${onlineBridges > 0 ? 'is-ok' : 'is-miss'}">🌉 Studio Bridge: ${onlineBridges > 0 ? `${onlineBridges} online` : 'Chưa kết nối (dùng Local MCP)'}</span>`
        + apps.map((a) => `<span class="app-badge ${a.installed ? 'is-ok' : 'is-miss'}" title="${esc(a.version || 'Chưa cài')}">${a.installed ? '✅' : '⚪'} ${esc(a.name)}</span>`).join('');
    } catch {}
  }

  function renderAdminNodesGrid() {
    const host = document.getElementById('admin-nodes-grid');
    if (!host) return;
    const nodes = overviewState.nodes || [];
    if (nodes.length === 0) {
      host.innerHTML = '<div class="studio-muted-note">Chưa có máy nào trong Swarm.</div>';
      return;
    }
    host.innerHTML = nodes.map((n) => `
      <div class="admin-node-card ${n.online ? '' : 'is-off'}">
        <div class="studio-card-head">
          <strong>${n.isSelf ? '⭐ ' : ''}${esc(n.nodeName)}</strong>
          <span class="studio-tag">${n.online ? '🟢 Online' : '⚫ Offline'}</span>
        </div>
        <div class="studio-muted-note">🎮 ${esc(n.gpu || 'CPU')} • RAM ${n.ramGb || 0} GB</div>
        <div class="studio-muted-note">🤖 Engine: <code>${esc(n.activeEngine || 'none')}</code> (${esc(n.platform || '')})</div>
      </div>`).join('');
  }

  function renderBridgeHub() {
    const origin = window.location.origin;
    const cmdEl = document.getElementById('bridge-run-cmd');
    const cfgEl = document.getElementById('bridge-mcp-config');
    if (cmdEl) {
      cmdEl.textContent = [
        '# Chạy trên cùng máy TunLink hoặc máy trong mạng:',
        `node tunlink-studio-bridge.mjs --hub ${origin}`,
        '',
        '# Nếu chạy từ máy ngoài qua TunLink External API Key:',
        `node tunlink-studio-bridge.mjs --hub ${origin} --token "<YOUR_TUNLINK_API_KEY>"`
      ].join('\n');
    }
    if (cfgEl) {
      cfgEl.textContent = JSON.stringify({
        mcpServers: {
          tunlink: {
            url: `${origin}/v1/mcp`,
            headers: { Authorization: 'Bearer <YOUR_TUNLINK_API_KEY>' }
          }
        }
      }, null, 2);
    }

    const compHost = document.getElementById('bridge-companions-list');
    const jobsHost = document.getElementById('bridge-jobs-list');
    const pillEl = document.getElementById('bridge-online-pill');
    const companions = overviewState.companions || [];
    const onlineCount = companions.filter((c) => c.online).length;
    if (pillEl) pillEl.textContent = `${onlineCount} online`;
    if (compHost) {
      compHost.innerHTML = companions.length === 0
        ? '<div class="studio-muted-note">Chưa có Studio Bridge nào kết nối. Bấm "⬇️ Tải tunlink-studio-bridge.mjs" và chạy lệnh bên phải để ghép máy render Blender/FFmpeg.</div>'
        : companions.map((c) => `
          <div class="bridge-item">
            <div class="studio-card-head">
              <strong>🌉 ${esc(c.name)} (${esc(c.platform)})</strong>
              <span class="studio-tag">${c.online ? '🟢 Online' : `⚫ ${c.lastSeenSecAgo}s ago`}</span>
            </div>
            <div class="studio-muted-note">🎮 ${esc(c.gpu || 'CPU')} • App cài: ${(c.apps || []).filter((a) => a.installed).map((a) => esc(a.name)).join(', ') || 'Chưa phát hiện'}</div>
          </div>`).join('');
    }
    const jobs = overviewState.recentJobs || [];
    if (jobsHost) {
      jobsHost.innerHTML = jobs.length === 0
        ? '<div class="studio-muted-note">Chưa có job Bridge nào được gửi.</div>'
        : jobs.slice(0, 12).map((j) => `
          <div class="bridge-item">
            <div class="studio-card-head">
              <strong>${esc(j.app)}.${esc(j.action)} (${esc(j.product)})</strong>
              <span class="studio-tag">${esc(j.status)}</span>
            </div>
            <div class="studio-muted-note">${esc((j.stdout || j.error || j.createdAt || '').slice(0, 120))}</div>
          </div>`).join('');
    }

    const toolSel = document.getElementById('mcp-test-tool');
    if (toolSel && mcpManifest.tools?.length) {
      const prev = toolSel.value;
      toolSel.innerHTML = mcpManifest.tools.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('');
      if (prev) toolSel.value = prev;
    }
  }

  async function refreshOverview() {
    try {
      const [ovRes, mfRes] = await Promise.all([
        fetch('/api/studio/overview', { cache: 'no-store' }),
        fetch('/api/mcp/manifest', { cache: 'no-store' })
      ]);
      const ov = ovRes.ok ? await ovRes.json().catch(() => null) : null;
      const mf = mfRes.ok ? await mfRes.json().catch(() => null) : null;
      if (ov && typeof ov === 'object') overviewState = ov;
      if (mf && typeof mf === 'object') mcpManifest = mf;
    } catch {
      return;
    }
    populateNodeSelects();
    renderLauncher();
    const curView = resolveViewFromPath();
    if (curView === 'admin') renderAdminNodesGrid();
    if (curView === 'bridge') renderBridgeHub();
    if (curView === 'openmotion') {
      const om = (overviewState.optionalModules || []).find((m) => m.id === 'openmotion');
      if (om) renderOpenMotionView(om);
    }
  }

  function scheduleOpenMotionPolling(active) {
    if (openMotionPollTimer) {
      clearInterval(openMotionPollTimer);
      openMotionPollTimer = null;
    }
    if (!active) return;
    openMotionPollTimer = setInterval(() => {
      refreshOpenMotionStatus().catch(() => {});
    }, 1500);
  }

  function updateCachedModule(mod) {
    if (!mod || !mod.id) return;
    const list = Array.isArray(overviewState.optionalModules) ? [...overviewState.optionalModules] : [];
    const idx = list.findIndex((m) => m.id === mod.id);
    if (idx >= 0) list[idx] = mod;
    else list.push(mod);
    overviewState.optionalModules = list;
    renderOptionalModulesGrid();
    if (mod.id === 'openmotion') renderOpenMotionView(mod);
    scheduleOpenMotionPolling(Boolean(mod.busy));
  }

  function renderOpenMotionView(mod) {
    if (!mod) return;
    const st = formatModuleStateLabel(mod);
    const pillEl = document.getElementById('openmotion-status-pill');
    if (pillEl) {
      pillEl.className = `module-status-pill ${st.cls}`;
      pillEl.textContent = st.text;
    }
    const sizeEl = document.getElementById('openmotion-size-badge');
    if (sizeEl) sizeEl.textContent = `Dung lượng: ${mod.installedMb || 0} MB`;
    const commitEl = document.getElementById('openmotion-commit-tag');
    if (commitEl) {
      commitEl.textContent = mod.gitCommit
        ? `data/modules/openmotion @ ${mod.gitCommit}`
        : 'data/modules/openmotion';
    }

    const prereqHost = document.getElementById('openmotion-prereqs-strip');
    if (prereqHost && mod.prereqs) {
      const pr = mod.prereqs;
      const nodeLabel = pr.preferredNodeVersion || pr.currentNodeVersion || '?';
      prereqHost.innerHTML = [
        `<span class="app-badge ${pr.nodeOk ? 'is-ok' : 'is-miss'}">${pr.nodeOk ? '✅' : '⚠️'} Node.js: v${esc(nodeLabel)} (yêu cầu >= ${esc(mod.minNodeVersion || '22.18.0')})</span>`,
        `<span class="app-badge ${pr.git ? 'is-ok' : 'is-miss'}">${pr.git ? '✅' : '⚪'} Git</span>`,
        `<span class="app-badge ${pr.npm ? 'is-ok' : 'is-miss'}">${pr.npm ? '✅' : '⚪'} npm</span>`,
        `<span class="app-badge ${pr.ffmpeg ? 'is-ok' : 'is-miss'}">${pr.ffmpeg ? '✅' : '⚪'} FFmpeg (tùy chọn render MP4)</span>`,
        `<span class="app-badge ${mod.skillInstalled ? 'is-ok' : 'is-miss'}">${mod.skillInstalled ? '✅' : '⚪'} Agent Skill</span>`
      ].join('');
    }

    const hintEl = document.getElementById('openmotion-hint-box');
    if (hintEl) {
      const msgs = [];
      if (mod.lastError) msgs.push(mod.lastError);
      else if (mod.prereqs && !mod.prereqs.nodeOk) {
        msgs.push(`Máy hiện đang dùng Node v${mod.prereqs.currentNodeVersion || '?'}. OpenMotion Local Studio yêu cầu Node.js >= ${mod.minNodeVersion || '22.18.0'} (có thể dùng "⚡ Cài nhanh Agent Skill" hoặc "☁️ OpenDesign Cloud" ngay, không cần nâng Node).`);
      }
      if (msgs.length > 0) {
        hintEl.textContent = msgs.join(' ');
        hintEl.classList.remove('hidden');
      } else {
        hintEl.classList.add('hidden');
      }
    }

    const btnInstallLocal = document.getElementById('btn-openmotion-install-local');
    const btnInstallSkill = document.getElementById('btn-openmotion-install-skill');
    const btnStart = document.getElementById('btn-openmotion-start');
    const btnOpen = document.getElementById('btn-openmotion-open-local');
    const btnStop = document.getElementById('btn-openmotion-stop');
    const btnUninstall = document.getElementById('btn-openmotion-uninstall');

    if (btnInstallLocal) {
      btnInstallLocal.disabled = Boolean(mod.busy);
      btnInstallLocal.textContent = mod.localInstalled ? '🔄 Cập nhật Module Local' : '⬇️ Cài Module Local (Full Studio)';
    }
    if (btnInstallSkill) {
      btnInstallSkill.disabled = Boolean(mod.busy);
      btnInstallSkill.textContent = mod.skillInstalled ? '🔄 Cập nhật Agent Skill' : '⚡ Cài nhanh Agent Skill (~50 KB)';
    }
    if (btnStart) {
      btnStart.disabled = Boolean(mod.busy || !mod.localInstalled || mod.state === 'running');
      btnStart.classList.toggle('hidden', mod.state === 'running');
    }
    if (btnOpen) {
      btnOpen.href = buildModuleBrowserUrl(mod);
      btnOpen.classList.toggle('hidden', mod.state !== 'running');
    }
    if (btnStop) btnStop.disabled = Boolean(mod.busy || mod.state !== 'running');
    if (btnUninstall) btnUninstall.disabled = Boolean(mod.busy || !mod.installed);

    const logEl = document.getElementById('openmotion-log-output');
    if (logEl) {
      const lines = Array.isArray(mod.logs) ? mod.logs : [];
      logEl.textContent = lines.length > 0
        ? lines.join('\n')
        : 'Chưa có thao tác cài đặt nào. Bấm "⬇️ Cài Module Local" hoặc "⚡ Cài nhanh Agent Skill" để bắt đầu.';
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  async function refreshOpenMotionStatus() {
    try {
      const res = await fetch(withSlotPrefix('/api/studio/modules/openmotion/status'), { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.module) return null;
      updateCachedModule(data.module);
      return data.module;
    } catch {
      return null;
    }
  }

  async function callModuleEndpoint(modId, action, payload = {}) {
    try {
      const res = await fetch(withSlotPrefix(`/api/studio/modules/${encodeURIComponent(modId)}/${action}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      if (data.module) updateCachedModule(data.module);
      return data;
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lỗi xử lý module'}`);
      return null;
    }
  }

  async function triggerModuleInstall(modId, mode) {
    const portVal = Number(document.getElementById('openmotion-port-input')?.value) || 48795;
    showToast(mode === 'skill' ? '⚡ Đang cài OpenMotion Agent Skill...' : '⬇️ Đang bắt đầu cài OpenMotion Local...');
    const res = await callModuleEndpoint(modId, 'install', { mode, port: portVal });
    if (res) scheduleOpenMotionPolling(true);
  }

  async function triggerModuleStart(modId) {
    const portVal = Number(document.getElementById('openmotion-port-input')?.value) || 48795;
    const res = await callModuleEndpoint(modId, 'start', { port: portVal });
    if (res) showToast(`🚀 Đã khởi chạy OpenMotion tại port ${res.module?.port || portVal}!`);
  }

  async function triggerModuleStop(modId) {
    const res = await callModuleEndpoint(modId, 'stop', {});
    if (res) showToast('⏹️ Đã dừng OpenMotion.');
  }

  async function triggerModuleUninstall(modId) {
    if (!window.confirm('Gỡ cài đặt OpenMotion khỏi data/modules/ để giải phóng dung lượng?')) return;
    const res = await callModuleEndpoint(modId, 'uninstall', { target: 'all' });
    if (res) showToast('🗑️ Đã gỡ cài đặt OpenMotion sạch sẽ!');
  }

  function wireActions() {
    document.addEventListener('click', (e) => {
      const extAnchor = e.target?.closest?.('a[href="/"], a[href="/chat"]');
      if (!extAnchor) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (extAnchor.getAttribute('target') === '_blank') return;
      e.preventDefault();
      e.stopPropagation();
      const rawHref = extAnchor.getAttribute('href') || '/';
      const slotMatch = String(window.location.pathname || '').match(/^\/(\d+)(?=\/|$)/);
      const slotPrefix = slotMatch ? `/${slotMatch[1]}` : '';
      const targetUrl = rawHref === '/' ? (slotPrefix || '/') : `${slotPrefix}${rawHref}`;
      window.location.assign(targetUrl);
    }, true);

    document.body.addEventListener('click', (e) => {
      const canvixBtn = e.target.closest?.('[data-canvix-action]');
      if (canvixBtn) {
        e.preventDefault();
        const act = canvixBtn.getAttribute('data-canvix-action');
        if (act === 'toggle-config') openCanvixConfigForm();
        else if (act === 'save-config') saveCanvixConfigFromUi();
        else if (act === 'cancel-config') {
          canvixConfigUiState = { ...canvixConfigUiState, open: false, saving: false, error: '' };
          mountOrUpdateCanvixCard({ force: true });
        }
        return;
      }
      const modBtn = e.target.closest?.('[data-mod-action]');
      if (modBtn) {
        e.preventDefault();
        const modId = modBtn.getAttribute('data-mod-id') || 'openmotion';
        const act = modBtn.getAttribute('data-mod-action');
        if (act === 'install-local') triggerModuleInstall(modId, 'local');
        else if (act === 'install-skill') triggerModuleInstall(modId, 'skill');
        else if (act === 'start') triggerModuleStart(modId);
        else if (act === 'stop') triggerModuleStop(modId);
        else if (act === 'uninstall') triggerModuleUninstall(modId);
        return;
      }
      const installToolBtn = e.target.closest?.('[data-install-tool]');
      if (installToolBtn) {
        e.preventDefault();
        triggerToolInstall(installToolBtn.getAttribute('data-install-tool'));
        return;
      }
      const benchToolBtn = e.target.closest?.('[data-bench-tool]');
      if (benchToolBtn) {
        e.preventDefault();
        runToolBenchmarkFromUi(benchToolBtn.getAttribute('data-bench-tool'));
        return;
      }
      const pipeBtn = e.target.closest?.('[data-run-pipeline]');
      if (pipeBtn) {
        e.preventDefault();
        runLightweightPipelineFromUi(pipeBtn.getAttribute('data-run-pipeline'));
        return;
      }
      const rateToolBtn = e.target.closest?.('[data-rate-tool]');
      if (rateToolBtn) {
        e.preventDefault();
        rateToolFromUi(rateToolBtn.getAttribute('data-rate-tool'), rateToolBtn.getAttribute('data-rate-val'));
        return;
      }
      const catBtn = e.target.closest?.('[data-tool-cat]');
      if (catBtn) {
        e.preventDefault();
        activeToolCategoryFilter = catBtn.getAttribute('data-tool-cat') || 'all';
        document.querySelectorAll('.tool-filter-pill[data-tool-cat]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-tool-cat') === activeToolCategoryFilter);
        });
        renderToolsCatalogGrid();
        return;
      }
      const navLink = e.target.closest?.('[data-product-nav]');
      if (navLink) {
        e.preventDefault();
        navigateProduct(navLink.getAttribute('data-product-nav') || 'launcher');
      }
    });
    window.addEventListener('popstate', () => {
      navigateProduct(resolveViewFromPath(), { pushState: false });
    });

    document.addEventListener('click', (e) => {
      const pv = e.target.closest?.('[data-preview-url]');
      if (!pv) return;
      e.preventDefault();
      openStudioFilePreview({
        url: pv.getAttribute('data-preview-url') || '',
        name: pv.getAttribute('data-preview-name') || 'file',
        mime: pv.getAttribute('data-preview-mime') || '',
        relPath: pv.getAttribute('data-preview-path') || ''
      });
    });
    document.addEventListener('click', (e) => {
      const editBtn = e.target.closest?.('[data-edit-in-chat]');
      if (!editBtn) return;
      e.preventDefault();
      e.stopPropagation();
      openInChatAi({
        file: {
          name: editBtn.getAttribute('data-file-name') || '',
          previewUrl: editBtn.getAttribute('data-file-url') || '',
          relPath: editBtn.getAttribute('data-file-path') || '',
          mimeType: editBtn.getAttribute('data-file-mime') || ''
        }
      });
    });
    document.getElementById('btn-preview-edit-in-chat')?.addEventListener('click', () => {
      openInChatAi({ file: selectedDeliverable });
    });
    document.getElementById('btn-close-file-preview')?.addEventListener('click', closeStudioFilePreview);
    document.getElementById('studio-file-preview-modal')?.addEventListener('click', (e) => {
      if (e.target?.id === 'studio-file-preview-modal') closeStudioFilePreview();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const m = document.getElementById('studio-file-preview-modal');
        if (m && !m.classList.contains('hidden')) closeStudioFilePreview();
      }
    });

    document.getElementById('btn-benchmark-all-tools')?.addEventListener('click', () => {
      runToolBenchmarkFromUi('');
    });
    document.getElementById('btn-refresh-tools-catalog')?.addEventListener('click', () => {
      refreshToolsCatalog(true).then(() => showToast('🔄 Đã quét lại trạng thái công cụ Studio.'));
    });
    document.getElementById('btn-close-tool-install-box')?.addEventListener('click', () => {
      document.getElementById('studio-tool-install-box')?.classList.add('hidden');
    });
    document.getElementById('btn-open-studio-guide')?.addEventListener('click', () => openStudioGuideModal());
    document.getElementById('btn-close-studio-guide')?.addEventListener('click', () => {
      document.getElementById('studio-guide-modal')?.classList.add('hidden');
    });
    document.getElementById('studio-guide-modal')?.addEventListener('click', (e) => {
      if (e.target?.id === 'studio-guide-modal') e.target.classList.add('hidden');
    });
    document.getElementById('btn-copy-studio-guide')?.addEventListener('click', async () => {
      if (!guideMarkdownCache) return;
      await navigator.clipboard?.writeText(guideMarkdownCache).catch(() => {});
      showToast('📋 Đã copy nội dung Hướng dẫn cấu hình!');
    });

    document.getElementById('btn-toggle-wirelog')?.addEventListener('click', () => {
      document.getElementById('wirelog-drawer')?.classList.toggle('hidden');
    });
    document.getElementById('btn-close-wirelog')?.addEventListener('click', () => {
      document.getElementById('wirelog-drawer')?.classList.add('hidden');
    });
    document.getElementById('btn-clear-wirelog')?.addEventListener('click', () => {
      wireLog.length = 0;
      const cnt = document.getElementById('wirelog-count');
      if (cnt) cnt.textContent = '0';
      const host = document.getElementById('wirelog-entries');
      if (host) host.innerHTML = '<div class="studio-muted-note">Đã xóa log.</div>';
    });

    // VIDEO STUDIO
    document.getElementById('btn-video-refresh-apps')?.addEventListener('click', () => refreshStudioAppsForView('video'));
    document.getElementById('btn-video-gen-script')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const promptText = document.getElementById('video-prompt')?.value?.trim() || '';
      if (!promptText) return showToast('⚠️ Nhập ý tưởng video trước.');
      const style = document.getElementById('video-style')?.value || 'tech-cinematic';
      const duration = document.getElementById('video-duration')?.value || '60 giây';
      const nodeId = document.getElementById('video-node-select')?.value || '';
      const outEl = document.getElementById('video-ai-output');
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang gọi MCP tunlink_ai_generate...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_ai_generate',
          arguments: {
            product: 'video',
            nodeId,
            systemPrompt: 'Bạn là Đạo diễn Video AI chuyên nghiệp. Trả về kịch bản rõ ràng gồm: Tiêu đề, Hook 3 giây đầu, Bảng phân cảnh (Cảnh | Hình ảnh/Camera | Lời thoại Voice-over | Gợi ý FFmpeg/Blender).',
            prompt: `Phong cách: ${style}. Thời lượng: ${duration}.\nÝ tưởng: ${promptText}`
          }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.reply || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });
    document.getElementById('btn-video-copy-script')?.addEventListener('click', async () => {
      const txt = document.getElementById('video-ai-output')?.textContent || '';
      await navigator.clipboard?.writeText(txt).catch(() => {});
      showToast('📋 Đã copy kịch bản Video!');
    });
    document.querySelectorAll('[data-video-preset]').forEach((b) => {
      b.addEventListener('click', async () => {
        const p = b.getAttribute('data-video-preset');
        const cmdEl = document.getElementById('video-cmd-input');
        const map = {
          'ffmpeg-check': 'ffmpeg -version | head -n 4',
          'blender-ver': 'blender --version 2>/dev/null || echo "Chưa cài Blender trên máy này"',
          'gpu-enc': 'nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null; ffmpeg -hide_banner -encoders 2>/dev/null | grep -i nvenc || true',
          'ytdlp-check': 'yt-dlp --version',
          'sharp-check': 'sharp-img --version && sharp-img smoke'
        };
        if (p === 'tts-sample') {
          document.getElementById('btn-video-run-tts')?.click();
          return;
        }
        if (cmdEl && map[p]) cmdEl.value = map[p];
        document.getElementById('btn-video-run-cmd')?.click();
      });
    });
    document.getElementById('btn-video-run-tts')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const text = document.getElementById('video-tts-text')?.value?.trim() || '';
      const voice = document.getElementById('video-tts-voice')?.value || 'vi-VN-HoaiMyNeural';
      const outEl = document.getElementById('video-run-output');
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang gửi Edge-TTS qua TunLink MCP...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_companion_dispatch',
          arguments: { product: 'video', app: 'edge-tts', action: 'speak', args: { text, voice } }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });
    document.getElementById('btn-video-run-cmd')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const command = document.getElementById('video-cmd-input')?.value?.trim() || '';
      const nodeId = document.getElementById('video-node-select')?.value || '';
      const outEl = document.getElementById('video-run-output');
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang chạy lệnh qua MCP tunlink_run_command...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_run_command',
          arguments: { nodeId, command }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.stdout || data.stderr || data.error || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });

    // GAME & 3D STUDIO
    document.getElementById('btn-game-refresh-apps')?.addEventListener('click', () => refreshStudioAppsForView('game'));
    document.getElementById('btn-game-generate')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const mode = document.getElementById('game-mode')?.value || 'bpy';
      const promptText = document.getElementById('game-prompt')?.value?.trim() || '';
      if (!promptText) return showToast('⚠️ Mô tả ý tưởng game / scene 3D trước.');
      const nodeId = document.getElementById('game-node-select')?.value || '';
      const outEl = document.getElementById('game-ai-output');
      const sysMap = {
        sculta: 'Bạn là Kỹ sư 3D Sculta (pure-Rust headless polyhedral DSL). Viết biểu thức ngắn gọn dùng box(w, d, h), cylinder(r, h), sphere(r), ghép bằng toán tử pipe hợp lệ và kèm lệnh render: `sculta-3d render --out preview.png model.sculta`.',
        bpy: 'Bạn là Kỹ sư Blender 3D Python (bpy) cho Blender 4.x. Chỉ viết code Python sạch, chạy headless `blender -b --python` để tạo mesh, material, ánh sáng & camera. Luôn in log tiến độ.',
        gdd: 'Bạn là Lead Game Designer. Viết GDD súc tích: Core Loop, Hệ thống Gameplay, Chỉ số cân bằng, Asset 3D cần tạo trong Blender.',
        gdscript: 'Bạn là Senior Godot 4 Developer. Viết mã GDScript 2.0 chuẩn kiểu tĩnh, dễ gắn vào Node.',
        threejs: 'Bạn là Senior WebGL / Three.js Engineer. Viết code ES module sạch, 60fps, có ánh sáng và OrbitControls.'
      };
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang gọi MCP tunlink_ai_generate...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_ai_generate',
          arguments: { product: 'game', nodeId, systemPrompt: sysMap[mode] || sysMap.bpy, prompt: promptText }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.reply || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });
    document.getElementById('btn-game-push-to-blender')?.addEventListener('click', () => {
      const raw = document.getElementById('game-ai-output')?.textContent || '';
      const match = raw.match(/```(?:python|py)?\s*\n([\s\S]*?)```/i);
      const code = (match ? match[1] : raw).trim();
      const inp = document.getElementById('game-bpy-script');
      if (inp && code) inp.value = code;
      showToast('📥 Đã chuyển script sang ô Blender Runner!');
    });
    document.getElementById('btn-game-sample-bpy')?.addEventListener('click', () => {
      const inp = document.getElementById('game-bpy-script');
      if (inp) {
        inp.value = [
          'import bpy',
          '',
          'bpy.ops.wm.read_factory_settings(use_empty=True)',
          'bpy.ops.mesh.primitive_cube_add(size=2.0, location=(0, 0, 1.0))',
          'cube = bpy.context.active_object',
          'cube.name = "TunLinkStarterCube"',
          'scene = bpy.context.scene',
          'print("SCENE:", scene.name, "ENGINE:", scene.render.engine, "OBJ:", cube.name)'
        ].join('\n');
      }
      showToast('📦 Đã nạp mẫu Blender bpy!');
    });
    document.getElementById('btn-game-check-blender')?.addEventListener('click', async () => {
      const outEl = document.getElementById('game-run-output');
      if (outEl) outEl.textContent = '⏳ Đang kiểm tra Blender via MCP...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_companion_dispatch',
          arguments: { product: 'game', app: 'blender', action: 'version', args: {} }
        });
        if (outEl) outEl.textContent = JSON.stringify(extractStructured(res), null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      }
    });
    document.getElementById('btn-game-check-godot')?.addEventListener('click', async () => {
      const outEl = document.getElementById('game-run-output');
      if (outEl) outEl.textContent = '⏳ Đang kiểm tra Godot via MCP...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_companion_dispatch',
          arguments: { product: 'game', app: 'godot', action: 'version', args: {} }
        });
        if (outEl) outEl.textContent = JSON.stringify(extractStructured(res), null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      }
    });
    document.getElementById('btn-game-check-sculta')?.addEventListener('click', async () => {
      const outEl = document.getElementById('game-run-output');
      if (outEl) outEl.textContent = '⏳ Đang test Sculta 3D headless render via MCP...';
      try {
        const nodeId = document.getElementById('game-node-select')?.value || '';
        const res = await callMcp('tools/call', {
          name: 'tunlink_run_command',
          arguments: { nodeId, command: "printf 'box(2, 1.5, 1)\\n' | sculta-3d draw --out /tmp/tl-game-sculta.svg && ls -lh /tmp/tl-game-sculta.svg && rm -f /tmp/tl-game-sculta.svg" }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.stdout || data.stderr || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      }
    });
    document.getElementById('btn-game-check-resvg')?.addEventListener('click', async () => {
      const outEl = document.getElementById('game-run-output');
      if (outEl) outEl.textContent = '⏳ Đang test resvg SVG→PNG via MCP...';
      try {
        const nodeId = document.getElementById('game-node-select')?.value || '';
        const res = await callMcp('tools/call', {
          name: 'tunlink_run_command',
          arguments: { nodeId, command: "resvg --version && printf '<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"32\" height=\"32\"><circle cx=\"16\" cy=\"16\" r=\"14\" fill=\"#a855f7\"/></svg>' > /tmp/tl-game-r.svg && resvg /tmp/tl-game-r.svg /tmp/tl-game-r.png && ls -lh /tmp/tl-game-r.png && rm -f /tmp/tl-game-r.svg /tmp/tl-game-r.png" }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.stdout || data.stderr || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      }
    });
    document.getElementById('btn-game-run-blender')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const script = document.getElementById('game-bpy-script')?.value || '';
      const outEl = document.getElementById('game-run-output');
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang gửi Python script tới Blender via MCP / Studio Bridge...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_companion_dispatch',
          arguments: { product: 'game', app: 'blender', action: 'run_python', args: { script } }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.stdout || data.stderr || JSON.stringify(data, null, 2);
        await refreshOverview();
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });

    // ADMIN STUDIO
    document.getElementById('btn-admin-refresh-fleet')?.addEventListener('click', async () => {
      await callMcp('tools/call', { name: 'tunlink_list_nodes', arguments: {} }).catch(() => {});
      await refreshOverview();
      showToast('✅ Đã làm mới trạng thái Swarm via MCP!');
    });
    document.getElementById('btn-admin-ask')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const promptText = document.getElementById('admin-prompt')?.value?.trim() || '';
      if (!promptText) return showToast('⚠️ Nhập câu hỏi hoặc log cần phân tích.');
      const nodeId = document.getElementById('admin-node-select')?.value || '';
      const outEl = document.getElementById('admin-ai-output');
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang gọi AI Sysadmin via MCP...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_ai_generate',
          arguments: {
            product: 'admin',
            nodeId,
            systemPrompt: 'Bạn là Senior SRE / Linux Sysadmin Copilot. Chẩn đoán ngắn gọn nguyên nhân gốc rễ, liệt kê lệnh kiểm chứng an toàn và bước khắc phục.',
            prompt: promptText
          }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.reply || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });
    document.querySelectorAll('[data-ops-cmd]').forEach((b) => {
      b.addEventListener('click', () => {
        const inp = document.getElementById('admin-cmd-input');
        if (inp) inp.value = b.getAttribute('data-ops-cmd') || '';
        document.getElementById('btn-admin-run-cmd')?.click();
      });
    });
    document.getElementById('btn-admin-run-cmd')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const command = document.getElementById('admin-cmd-input')?.value?.trim() || '';
      const nodeId = document.getElementById('admin-node-select')?.value || '';
      const outEl = document.getElementById('admin-cmd-output');
      btn.disabled = true;
      if (outEl) outEl.textContent = '⏳ Đang thực thi qua MCP tunlink_run_command...';
      try {
        const res = await callMcp('tools/call', {
          name: 'tunlink_run_command',
          arguments: { nodeId, command }
        });
        const data = extractStructured(res);
        if (outEl) outEl.textContent = data.stdout || data.stderr || data.error || JSON.stringify(data, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });

    // STUDIO BRIDGE & MCP PLAYGROUND
    document.getElementById('btn-bridge-refresh')?.addEventListener('click', refreshOverview);
    document.getElementById('btn-copy-bridge-cmd')?.addEventListener('click', async () => {
      const txt = document.getElementById('bridge-run-cmd')?.textContent || '';
      await navigator.clipboard?.writeText(txt).catch(() => {});
      showToast('📋 Đã copy lệnh chạy TunLink Studio Bridge!');
    });
    document.getElementById('btn-mcp-test-run')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const name = document.getElementById('mcp-test-tool')?.value || 'tunlink_list_nodes';
      const rawArgs = document.getElementById('mcp-test-args')?.value?.trim() || '{}';
      const outEl = document.getElementById('mcp-test-output');
      let args = {};
      try { args = JSON.parse(rawArgs); } catch {
        return showToast('❌ Arguments phải là JSON hợp lệ.');
      }
      btn.disabled = true;
      try {
        const res = await callMcp('tools/call', { name, arguments: args });
        if (outEl) outEl.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        if (outEl) outEl.textContent = `❌ ${err.message}`;
      } finally {
        btn.disabled = false;
      }
    });

    // OPENMOTION MODULE CONTROLS
    document.getElementById('btn-openmotion-install-local')?.addEventListener('click', () => triggerModuleInstall('openmotion', 'local'));
    document.getElementById('btn-openmotion-install-skill')?.addEventListener('click', () => triggerModuleInstall('openmotion', 'skill'));
    document.getElementById('btn-openmotion-start')?.addEventListener('click', () => triggerModuleStart('openmotion'));
    document.getElementById('btn-openmotion-stop')?.addEventListener('click', () => triggerModuleStop('openmotion'));
    document.getElementById('btn-openmotion-uninstall')?.addEventListener('click', () => triggerModuleUninstall('openmotion'));
    document.getElementById('btn-openmotion-refresh')?.addEventListener('click', () => {
      refreshOpenMotionStatus().then(() => showToast('🔄 Đã làm mới trạng thái OpenMotion.'));
    });
    document.getElementById('btn-openmotion-copy-skill')?.addEventListener('click', async () => {
      const txt = document.getElementById('openmotion-skill-cmd')?.textContent || '';
      await navigator.clipboard?.writeText(txt).catch(() => {});
      showToast('📋 Đã copy lệnh cài OpenMotion Skill!');
    });

    // SIDEBAR, ROUTING, FILE/IMAGE UPLOAD, DELIVERABLES & SINGLE-CHAT BRIDGE
    document.getElementById('btn-toggle-studio-sidebar')?.addEventListener('click', () => {
      document.getElementById('studio-sidebar')?.classList.toggle('is-collapsed');
    });
    document.getElementById('btn-studio-sync-projects')?.addEventListener('click', async () => {
      await loadStudioProjects();
      showToast('🔄 Đã đồng bộ danh sách Dự án từ Hub & Swarm.');
    });
    document.getElementById('btn-studio-new-project-toggle')?.addEventListener('click', () => {
      document.getElementById('studio-new-project-form')?.classList.toggle('hidden');
    });
    document.getElementById('btn-studio-cancel-project')?.addEventListener('click', () => {
      document.getElementById('studio-new-project-form')?.classList.add('hidden');
    });
    document.getElementById('btn-studio-create-project')?.addEventListener('click', () => createStudioProject());
    document.getElementById('btn-studio-continue-chat')?.addEventListener('click', () => openInChatAi({ file: selectedDeliverable }));
    document.getElementById('btn-studio-sidebar-chat')?.addEventListener('click', () => openInChatAi({ file: selectedDeliverable }));
    document.getElementById('btn-studio-deliverables-chat')?.addEventListener('click', () => openInChatAi({ file: selectedDeliverable }));
    document.getElementById('btn-studio-refresh-files')?.addEventListener('click', async () => {
      await loadStudioFoldersAndRouting();
      await refreshStudioTasks();
      showToast('🔄 Đã làm mới danh sách file kết quả.');
    });
    document.querySelectorAll('[data-deliverable-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        deliverableFilter = btn.getAttribute('data-deliverable-filter') || 'all';
        document.querySelectorAll('[data-deliverable-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderStudioDeliverablesWorkspace();
      });
    });
    document.getElementById('btn-save-studio-routing')?.addEventListener('click', () => saveStudioRouting());

    document.getElementById('btn-studio-pick-files')?.addEventListener('click', () => {
      document.getElementById('studio-file-input')?.click();
    });
    document.getElementById('studio-file-input')?.addEventListener('change', (e) => {
      const files = e.target?.files;
      if (files && files.length > 0) uploadStudioFiles(files);
      e.target.value = '';
    });

    const dropzone = document.getElementById('studio-dropzone');
    if (dropzone) {
      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('is-drag'); });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-drag'));
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-drag');
        if (e.dataTransfer?.files?.length) uploadStudioFiles(e.dataTransfer.files);
      });
    }

    const handlePasteFiles = (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const it of items) {
        if (it.kind === 'file') {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        uploadStudioFiles(files);
      }
    };
    dropzone?.addEventListener('paste', handlePasteFiles);
    document.getElementById('btn-studio-evolve-refresh')?.addEventListener('click', () => refreshSwarmEvolvePanel());
    document.getElementById('btn-studio-evolve-run')?.addEventListener('click', () => runSwarmEvolveFromUi());
    document.getElementById('studio-evolve-panel')?.addEventListener('toggle', (e) => {
      if (e.target?.open) refreshSwarmEvolvePanel().catch(() => {});
    });

    // SKYDIVE COMPUTER-USE PANEL
    document.getElementById('btn-skydive-refresh')?.addEventListener('click', () => refreshSkyDiveStatus());
    document.getElementById('btn-skydive-start')?.addEventListener('click', () => startSkyDiveFromUi());
    document.getElementById('btn-skydive-approve')?.addEventListener('click', () => actSkyDiveApproval(true));
    document.getElementById('btn-skydive-reject')?.addEventListener('click', () => actSkyDiveApproval(false));
    document.getElementById('btn-skydive-interrupt')?.addEventListener('click', () => sendSkyDiveInterrupt());
    document.getElementById('btn-skydive-stop')?.addEventListener('click', () => emergencyStopSkyDive());

    document.getElementById('studio-project-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-select-project]');
      if (!btn) return;
      selectStudioProject(
        btn.getAttribute('data-select-project') || 'default',
        btn.getAttribute('data-select-host-node') || ''
      );
    });

    // 1-PROMPT STUDIO WORKFLOWS
    document.getElementById('studio-wf-template')?.addEventListener('change', (e) => {
      const selId = e.target.value;
      const tpl = (window.__studioWfTemplates || []).find((t) => t.id === selId);
      const inp = document.getElementById('studio-wf-prompt');
      if (tpl && inp && !inp.value.trim()) inp.value = tpl.samplePrompt || '';
    });
    document.getElementById('btn-studio-wf-plan')?.addEventListener('click', () => planStudioWorkflow());
    document.getElementById('btn-studio-wf-run')?.addEventListener('click', () => runStudioWorkflow());
    document.getElementById('btn-studio-wf-save')?.addEventListener('click', () => saveStudioAutomation());
    document.getElementById('studio-wf-saved-bar')?.addEventListener('click', (e) => {
      const btn = e.target.closest?.('[data-run-saved-wf]');
      if (!btn) return;
      const prompt = btn.getAttribute('data-wf-prompt') || '';
      const tplId = btn.getAttribute('data-wf-tpl') || '';
      const inp = document.getElementById('studio-wf-prompt');
      if (inp) inp.value = prompt;
      runStudioWorkflow(tplId);
    });
  }

  function targetValueKey(target) {
    if (!target) return 'local::default';
    if (target.kind === 'nas-share' && target.shareId) return `nas-share::${target.shareId}`;
    if (target.kind === 'nas-drive' && target.driveId) return `nas-drive::${target.driveId}`;
    if (target.projectId) return `local::${target.projectId}`;
    return 'local::default';
  }

  function parseTargetValueKey(val) {
    const [kind, id] = String(val || 'local::default').split('::');
    if (kind === 'nas-share') return { kind: 'nas-share', shareId: id || '', driveId: '', projectId: '' };
    if (kind === 'nas-drive') return { kind: 'nas-drive', driveId: id || '', shareId: '', projectId: '' };
    return { kind: 'local', projectId: id || activeProjectId || 'default', shareId: '', driveId: '' };
  }

  function getActiveStudioProjectMeta() {
    const found = (Array.isArray(projectsList) ? projectsList : []).find((p) => {
      if (activeProjectHostNodeId && p.hostNodeId) {
        return p.id === activeProjectId && p.hostNodeId === activeProjectHostNodeId;
      }
      return p.id === activeProjectId;
    });
    if (found) return found;
    return {
      id: activeProjectId || 'default',
      name: activeProjectId === 'default' ? 'Không gian Mặc định' : activeProjectId,
      path: activeProjectId === 'default' ? 'data/studio-files/default' : '',
      hostNodeId: activeProjectHostNodeId || '',
      hostNodeName: '',
      platform: '',
      online: true
    };
  }

  function openInChatAi({ file = null } = {}) {
    const proj = getActiveStudioProjectMeta();
    const targetFile = file || selectedDeliverable || null;
    const product = currentViewId === 'launcher' ? '' : currentViewId;
    const payload = {
      fromStudio: '1',
      studioProduct: product,
      projectId: proj.id === 'default' ? '' : (proj.id || ''),
      hostNodeId: proj.hostNodeId || '',
      projectName: proj.id === 'default' ? '' : (proj.name || ''),
      studioFile: String(targetFile?.name || targetFile?.filename || '').trim(),
      studioFilePath: String(targetFile?.relPath || targetFile?.savedLocation || '').trim(),
      studioFileUrl: String(targetFile?.previewUrl || targetFile?.url || '').trim()
    };
    try {
      sessionStorage.setItem('tunlink_studio_to_chat_handoff_v1', JSON.stringify(payload));
    } catch {}

    const qs = new URLSearchParams();
    qs.set('fromStudio', '1');
    if (payload.studioProduct) qs.set('studioProduct', payload.studioProduct);
    if (payload.projectId) qs.set('projectId', payload.projectId);
    if (payload.hostNodeId) qs.set('hostNodeId', payload.hostNodeId);
    if (payload.projectName) qs.set('projectName', payload.projectName);
    if (payload.studioFile) qs.set('studioFile', payload.studioFile);
    if (payload.studioFilePath) qs.set('studioFilePath', payload.studioFilePath);
    if (payload.studioFileUrl) qs.set('studioFileUrl', payload.studioFileUrl);
    const chatUrl = withSlotPrefix(`/chat?${qs.toString()}`);

    try {
      if (window.self !== window.top) {
        window.top.postMessage({ type: 'tunlink-studio-to-chat', payload }, window.location.origin);
        showToast('💬 Đang chuyển sang Chat AI kèm ngữ cảnh dự án...');
        return;
      }
    } catch {}
    window.location.href = chatUrl;
  }

  function renderStudioSidebar() {
    const projHost = document.getElementById('studio-project-list');
    const items = [
      { id: 'default', name: '⭐ Không gian Mặc định', path: 'data/studio-files/default', hostNodeId: '', hostNodeName: 'Studio Local', platform: '', online: true },
      ...(Array.isArray(projectsList) ? projectsList : [])
    ];
    if (!items.some((p) => p.id === activeProjectId && (!activeProjectHostNodeId || !p.hostNodeId || p.hostNodeId === activeProjectHostNodeId))) {
      const byId = items.find((p) => p.id === activeProjectId);
      if (byId) {
        activeProjectHostNodeId = byId.hostNodeId || '';
      } else {
        activeProjectId = 'default';
        activeProjectHostNodeId = '';
      }
    }
    if (projHost) {
      projHost.innerHTML = items.map((p) => {
        const isActive = p.id === activeProjectId && (!activeProjectHostNodeId || !p.hostNodeId || p.hostNodeId === activeProjectHostNodeId);
        const osIc = p.platform === 'linux' ? '🐧' : (p.platform === 'darwin' ? '🍎' : (p.hostNodeId ? '💻' : '⭐'));
        const hostLabel = p.hostNodeName ? `${osIc} ${esc(p.hostNodeName)}${p.online === false ? ' • Offline' : ''}` : '';
        return `
        <button type="button" class="studio-sidebar-item ${isActive ? 'active' : ''}" data-select-project="${esc(p.id)}" data-select-host-node="${esc(p.hostNodeId || '')}">
          <strong>📁 ${esc(p.name)}</strong>
          ${hostLabel ? `<span class="studio-project-host-tag">${hostLabel}</span>` : ''}
          <small>${esc(p.path || '')}</small>
        </button>`;
      }).join('');
    }
    const activeProj = getActiveStudioProjectMeta();
    const labelText = activeProj.hostNodeName
      ? `Dự án: ${activeProj.name} (${activeProj.hostNodeName})`
      : `Dự án: ${activeProj.name}`;
    const wsBadge = document.getElementById('studio-workspace-project-badge');
    if (wsBadge) wsBadge.textContent = labelText;
    const sbBadge = document.getElementById('studio-sidebar-active-proj');
    if (sbBadge) sbBadge.textContent = labelText;
  }

  function selectStudioProject(projId, hostNodeId = '') {
    activeProjectId = String(projId || 'default').trim() || 'default';
    activeProjectHostNodeId = String(hostNodeId || '').trim();
    selectedDeliverable = null;
    localStorage.setItem('tunlink_studio_project_v1', activeProjectId);
    localStorage.setItem('tunlink_studio_project_host_v1', activeProjectHostNodeId);
    renderStudioSidebar();
    if (currentViewId !== 'launcher') {
      loadStudioFoldersAndRouting().catch(() => {});
      loadStudioChatState().catch(() => {});
    }
    if (window.innerWidth <= 960) {
      document.getElementById('studio-sidebar')?.classList.add('is-collapsed');
    }
  }

  function normalizeStudioProjectItem(p) {
    if (!p || typeof p !== 'object') return null;
    const id = String(p.projectId || p.id || '').trim();
    if (!id) return null;
    const hostNodeId = String(p.hostNodeId || '').trim();
    return {
      id,
      name: String(p.projectName || p.name || id).trim() || id,
      path: String(p.projectPath || p.path || '').trim(),
      hostNodeId,
      hostNodeName: String(p.hostNodeName || p.nodeName || hostNodeId || '').trim(),
      platform: String(p.platform || '').trim().toLowerCase(),
      online: p.online !== false,
      workspaceKey: String(p.workspaceKey || (hostNodeId ? `${hostNodeId}:${id}` : id))
    };
  }

  async function loadStudioProjects() {
    try {
      let data = null;
      const unifiedRes = await fetch(withSlotPrefix('/api/projects/unified'), { cache: 'no-store' });
      if (unifiedRes.ok) {
        data = await unifiedRes.json().catch(() => null);
      }
      if (!data || !Array.isArray(data.projects)) {
        const res = await fetch(withSlotPrefix('/api/projects'), { cache: 'no-store' });
        data = res.ok ? await res.json().catch(() => null) : null;
      }
      if (data && typeof data === 'object' && Array.isArray(data.projects)) {
        projectsList = data.projects.map(normalizeStudioProjectItem).filter(Boolean);
      }
    } catch {}
    renderStudioSidebar();
  }

  async function createStudioProject() {
    const name = document.getElementById('studio-new-proj-name')?.value?.trim() || '';
    const projPath = document.getElementById('studio-new-proj-path')?.value?.trim() || '';
    if (!name || !projPath) return showToast('⚠️ Nhập đủ tên dự án và đường dẫn thư mục.');
    try {
      const res = await fetch(withSlotPrefix('/api/projects'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, path: projPath })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      projectsList = Array.isArray(data.projects) ? data.projects.map(normalizeStudioProjectItem).filter(Boolean) : projectsList;
      await loadStudioProjects();
      document.getElementById('studio-new-proj-name').value = '';
      document.getElementById('studio-new-proj-path').value = '';
      document.getElementById('studio-new-project-form')?.classList.add('hidden');
      selectStudioProject(data.project?.id || 'default', data.hostNodeId || '');
      showToast(`✅ Đã thêm dự án "${name}"!`);
    } catch (err) {
      showToast(`❌ ${err?.message || 'Không tạo được dự án'}`);
    }
  }

  function renderRoutingControls() {
    const inboxSel = document.getElementById('studio-inbox-target');
    const exportSel = document.getElementById('studio-export-target');
    const optsHtml = (availableTargets || []).map((t) => {
      const val = t.kind === 'nas-share'
        ? `nas-share::${t.shareId}`
        : (t.kind === 'nas-drive' ? `nas-drive::${t.driveId}` : `local::${t.projectId || 'default'}`);
      return `<option value="${esc(val)}">${esc(t.name)} (${esc(t.path || '')})</option>`;
    }).join('') || '<option value="local::default">Kho mặc định Studio (Local)</option>';

    if (inboxSel) inboxSel.innerHTML = optsHtml;
    if (exportSel) exportSel.innerHTML = optsHtml;
    if (!currentRouting) return;

    if (inboxSel) inboxSel.value = targetValueKey(currentRouting.inboxTarget);
    if (exportSel) exportSel.value = targetValueKey(currentRouting.exportTarget);
    const inSub = document.getElementById('studio-inbox-subpath');
    const outSub = document.getElementById('studio-export-subpath');
    const inAi = document.getElementById('studio-inbox-autoai');
    const outAi = document.getElementById('studio-export-autoai');
    const nMode = document.getElementById('studio-naming-mode');
    const nPref = document.getElementById('studio-naming-prefix');
    const nCust = document.getElementById('studio-naming-custom');
    if (inSub) inSub.value = currentRouting.inboxTarget?.relPath ?? 'inputs';
    if (outSub) outSub.value = currentRouting.exportTarget?.relPath ?? 'exports';
    if (inAi) inAi.checked = currentRouting.inboxTarget?.autoAi !== false;
    if (outAi) outAi.checked = currentRouting.exportTarget?.autoAi !== false;
    if (nMode) nMode.value = currentRouting.naming?.mode || 'sequence';
    if (nPref) nPref.value = currentRouting.naming?.prefix || '';
    if (nCust) nCust.value = currentRouting.naming?.mode === 'template' ? (currentRouting.naming?.template || '') : (currentRouting.naming?.customName || '');

    const summary = `Inbox: ${currentRouting.inboxTarget?.kind || 'local'} • Export: ${currentRouting.exportTarget?.kind || 'local'} • ${currentRouting.naming?.mode || '0001'}`;
    const sumEl = document.getElementById('studio-active-routing-summary');
    const badgeEl = document.getElementById('studio-routing-badge');
    if (sumEl) sumEl.textContent = summary;
    if (badgeEl) badgeEl.textContent = `${currentRouting.naming?.mode === 'custom' ? 'Tên tùy chỉnh' : 'Auto 0001'} • ${currentRouting.exportTarget?.autoAi ? 'AI tự chọn thư mục' : 'Thư mục cố định'}`;
  }

  function renderStudioDeliverablesWorkspace() {
    const grid = document.getElementById('studio-deliverables-grid');
    if (!grid) return;
    const seen = new Set();
    const items = [];
    const pushItem = (raw) => {
      if (!raw) return;
      const previewUrl = String(raw.previewUrl || raw.url || '').trim();
      const filename = String(raw.filename || raw.name || '').trim();
      if (!filename && !previewUrl) return;
      const key = `${previewUrl}|${filename}`.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      items.push({
        filename: filename || 'file',
        previewUrl,
        relPath: String(raw.savedLocation || raw.relPath || '').trim(),
        mimeType: String(raw.mimeType || raw.mime || '').trim(),
        role: String(raw.role || 'export').toLowerCase(),
        isImage: Boolean(raw.isImage || /\.(svg|png|jpe?g|webp|gif|avif)$/i.test(filename)),
        isVideo: /\.(mp4|webm|mov|mkv)$/i.test(filename) || /^video\//i.test(String(raw.mimeType || raw.mime || '')),
        isAudio: /\.(mp3|wav|ogg|m4a|flac)$/i.test(filename) || /^audio\//i.test(String(raw.mimeType || raw.mime || ''))
      });
    };

    for (const f of Array.isArray(studioFiles) ? studioFiles : []) pushItem(f);
    for (const t of Array.isArray(studioTasks) ? studioTasks : []) {
      for (const a of Array.isArray(t?.artifacts) ? t.artifacts : []) {
        pushItem({ ...a, role: 'export' });
      }
    }

    const filtered = items.filter((it) => {
      if (deliverableFilter === 'export') return it.role === 'export';
      if (deliverableFilter === 'inbox') return it.role === 'inbox';
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = '<div class="studio-muted-note">Chưa có sản phẩm/file kết quả nào khớp bộ lọc. Hãy kéo thả file phía trên hoặc chạy tác vụ từ Studio / Chat AI.</div>';
      return;
    }

    grid.innerHTML = filtered.slice(0, 24).map((it) => {
      const safePreview = it.previewUrl ? withSlotPrefix(it.previewUrl) : '#';
      const thumbHtml = it.isImage && it.previewUrl
        ? `<img src="${esc(safePreview)}" alt="${esc(it.filename)}" loading="lazy" />`
        : (it.isVideo && it.previewUrl
          ? `<video src="${esc(safePreview)}" muted playsinline preload="metadata"></video>`
          : `<span style="font-size:2rem;">${it.isAudio ? '🎵' : (it.role === 'inbox' ? '📥' : '📄')}</span>`);
      return `
        <div class="studio-deliverable-card">
          <div class="studio-deliverable-thumb" data-preview-url="${esc(it.previewUrl)}" data-preview-name="${esc(it.filename)}" data-preview-mime="${esc(it.mimeType)}" data-preview-path="${esc(it.relPath)}">
            ${thumbHtml}
          </div>
          <div class="studio-deliverable-meta">
            <strong title="${esc(it.filename)}">${it.role === 'inbox' ? '📥' : '📤'} ${esc(it.filename)}</strong>
            <small title="${esc(it.relPath)}">${esc(it.relPath || (it.role === 'inbox' ? 'Đầu vào' : 'Sản phẩm xuất ra'))}</small>
          </div>
          <div class="studio-deliverable-actions">
            ${it.previewUrl ? `<button type="button" class="studio-btn studio-btn-primary" style="padding:3px 8px;font-size:0.72rem;" data-preview-url="${esc(it.previewUrl)}" data-preview-name="${esc(it.filename)}" data-preview-mime="${esc(it.mimeType)}" data-preview-path="${esc(it.relPath)}">👁️ Xem</button>` : ''}
            <button type="button" class="studio-btn studio-btn-outline" style="padding:3px 8px;font-size:0.72rem;" data-edit-in-chat="1" data-file-name="${esc(it.filename)}" data-file-url="${esc(it.previewUrl)}" data-file-path="${esc(it.relPath)}" data-file-mime="${esc(it.mimeType)}">💬 Chat AI</button>
            ${it.previewUrl ? `<a href="${esc(safePreview)}" download="${esc(it.filename)}" class="studio-btn studio-btn-ghost" style="padding:3px 8px;font-size:0.72rem;">⬇️ Tải</a>` : ''}
          </div>
        </div>`;
    }).join('');
  }

  function renderStudioAttachmentsStrip() {
    const strip = document.getElementById('studio-attachments-strip');
    if (strip) {
      if (!Array.isArray(studioFiles) || studioFiles.length === 0) {
        strip.innerHTML = '';
      } else {
        strip.innerHTML = studioFiles.slice(0, 10).map((f) => {
          const thumb = f.isImage && f.previewUrl
            ? `<img src="${esc(withSlotPrefix(f.previewUrl))}" alt="${esc(f.filename)}" />`
            : '<span style="font-size:1.25rem;">📄</span>';
          return `
            <a class="studio-att-chip" href="${esc(withSlotPrefix(f.previewUrl || '#'))}" data-preview-url="${esc(f.previewUrl || '')}" data-preview-name="${esc(f.filename || 'file')}" data-preview-mime="${esc(f.mimeType || '')}" data-preview-path="${esc(f.savedLocation || f.relPath || '')}" style="text-decoration:none;color:inherit;">
              ${thumb}
              <div class="att-meta">
                <strong>${f.role === 'export' ? '📤' : '📥'} ${esc(f.filename)}</strong>
                <span>${esc(f.savedLocation || f.relPath || '')}</span>
              </div>
            </a>`;
        }).join('');
      }
    }
    renderStudioDeliverablesWorkspace();
  }

  function renderPendingAttachments() {
    const host = document.getElementById('studio-chat-pending');
    if (!host) return;
    if (!Array.isArray(pendingAttachments) || pendingAttachments.length === 0) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    host.classList.remove('hidden');
    host.innerHTML = pendingAttachments.map((f) => {
      const thumb = f.isImage && f.previewUrl
        ? `<img src="${esc(withSlotPrefix(f.previewUrl))}" alt="${esc(f.filename)}" />`
        : '<span>📎</span>';
      return `
        <div class="studio-att-chip">
          ${thumb}
          <div class="att-meta">
            <strong>${esc(f.filename)}</strong>
            <span>${esc(f.savedLocation || '')}</span>
          </div>
          <button type="button" class="studio-btn studio-btn-ghost" data-remove-pending="${esc(f.id)}" style="padding:2px 6px;">✕</button>
        </div>`;
    }).join('');
  }

  async function loadStudioFoldersAndRouting() {
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    try {
      const [fRes, rRes, filesRes] = await Promise.all([
        fetch(withSlotPrefix('/api/studio/folders'), { cache: 'no-store' }),
        fetch(withSlotPrefix(`/api/studio/routing?projectId=${encodeURIComponent(activeProjectId)}&productId=${encodeURIComponent(prod)}`), { cache: 'no-store' }),
        fetch(withSlotPrefix(`/api/studio/files?projectId=${encodeURIComponent(activeProjectId)}&productId=${encodeURIComponent(prod)}&limit=12`), { cache: 'no-store' })
      ]);
      const fData = fRes.ok ? await fRes.json().catch(() => null) : null;
      const rData = rRes.ok ? await rRes.json().catch(() => null) : null;
      const filesData = filesRes.ok ? await filesRes.json().catch(() => null) : null;
      if (fData && Array.isArray(fData.allTargets)) availableTargets = fData.allTargets;
      if (rData && rData.routing) currentRouting = rData.routing;
      if (filesData && Array.isArray(filesData.files)) studioFiles = filesData.files;
      renderRoutingControls();
      renderStudioAttachmentsStrip();
    } catch {}
  }

  async function saveStudioRouting() {
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    const inTarget = parseTargetValueKey(document.getElementById('studio-inbox-target')?.value);
    const outTarget = parseTargetValueKey(document.getElementById('studio-export-target')?.value);
    const mode = document.getElementById('studio-naming-mode')?.value || 'sequence';
    const customOrTpl = document.getElementById('studio-naming-custom')?.value?.trim() || '';
    const payload = {
      projectId: activeProjectId,
      productId: prod,
      inboxTarget: {
        ...inTarget,
        relPath: document.getElementById('studio-inbox-subpath')?.value?.trim() || 'inputs',
        autoAi: Boolean(document.getElementById('studio-inbox-autoai')?.checked)
      },
      exportTarget: {
        ...outTarget,
        relPath: document.getElementById('studio-export-subpath')?.value?.trim() || 'exports',
        autoAi: Boolean(document.getElementById('studio-export-autoai')?.checked)
      },
      naming: {
        mode,
        padWidth: 4,
        prefix: document.getElementById('studio-naming-prefix')?.value?.trim() || '',
        customName: mode === 'custom' ? customOrTpl : '',
        template: mode === 'template' ? (customOrTpl || '{index}_{slug}') : '{index}_{slug}'
      }
    };
    try {
      const res = await fetch(withSlotPrefix('/api/studio/routing'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      currentRouting = data.routing;
      renderRoutingControls();
      showToast('✅ Đã lưu cấu hình thư mục Inbox/Export & đặt tên file!');
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lỗi lưu cấu hình'}`);
    }
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Không đọc được file'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadStudioFiles(fileList) {
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    for (const file of files) {
      try {
        const contentBase64 = await readFileAsBase64(file);
        const promptHint = document.getElementById('studio-wf-prompt')?.value?.trim() || '';
        const res = await fetch(withSlotPrefix('/api/studio/upload'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: activeProjectId,
            productId: prod,
            filename: file.name || `paste_${Date.now()}.png`,
            mimeType: file.type || 'application/octet-stream',
            prompt: promptHint,
            contentBase64
          })
        });
        const saved = await res.json().catch(() => null);
        if (!res.ok || !saved?.ok) throw new Error(saved?.error || `HTTP ${res.status}`);
        studioFiles.unshift(saved);
        pendingAttachments.push(saved);
        showToast(`📥 Đã lưu ${saved.filename} → ${saved.savedLocation}`);
      } catch (err) {
        showToast(`❌ Upload "${file.name}" lỗi: ${err?.message || ''}`);
      }
    }
    renderStudioAttachmentsStrip();
    renderPendingAttachments();
  }

  async function exportTextToProject(filename, contentText) {
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    if (!String(contentText || '').trim()) return showToast('⚠️ Không có nội dung để xuất.');
    try {
      const res = await fetch(withSlotPrefix('/api/studio/export'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: activeProjectId,
          productId: prod,
          filename: filename || `${prod}_output.md`,
          mimeType: 'text/markdown',
          contentText: String(contentText)
        })
      });
      const saved = await res.json().catch(() => null);
      if (!res.ok || !saved?.ok) throw new Error(saved?.error || `HTTP ${res.status}`);
      studioFiles.unshift(saved);
      renderStudioAttachmentsStrip();
      showToast(`📤 Đã xuất ${saved.filename} → ${saved.savedLocation}`);
    } catch (err) {
      showToast(`❌ Lỗi xuất file: ${err?.message || ''}`);
    }
  }

  function renderStudioChatMessages() {
    renderStudioDeliverablesWorkspace();
  }

  function renderLiveTaskBar() {
    const bar = document.getElementById('studio-live-task-bar');
    if (!bar) return;
    const recent = (studioTasks || []).filter((t) => {
      if (t.status === 'running') return true;
      return (Date.now() - Number(t.finishedAt || t.updatedAt || 0)) < 5 * 60 * 1000;
    }).slice(0, 4);
    if (recent.length === 0) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = recent.map((t) => {
      const cls = t.status === 'running' ? 'is-running' : (t.status === 'done' ? 'is-done' : (t.status === 'interrupted' ? 'is-interrupted' : 'is-error'));
      const ic = PRODUCT_ICONS[t.productId] || '⚙️';
      const statusBadge = t.status === 'running' ? `⏳ ${t.pct}%` : (t.status === 'done' ? '✅ Hoàn tất' : (t.status === 'interrupted' ? '⚠️ Gián đoạn' : '❌ Lỗi'));
      const elapsed = formatElapsed(t.status === 'running' ? (Date.now() - Number(t.startedAt || Date.now())) : t.elapsedMs);
      return `
        <div class="studio-task-card ${cls}" data-task-id="${esc(t.id)}">
          <div class="studio-task-head">
            <strong>${ic} ${esc(t.label || 'Đang xử lý...')}</strong>
            <span class="studio-task-meta">
              <span>${statusBadge}</span>
              <span>⏱ ${elapsed}</span>
            </span>
          </div>
          <div class="studio-task-progress-track">
            <div class="studio-task-progress-fill" style="width:${Math.max(4, Math.min(100, Number(t.pct) || 5))}%;"></div>
          </div>
          <div class="studio-muted-note" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(t.prompt || '')}</div>
        </div>`;
    }).join('');
  }

  function scheduleStudioTaskPolling(hasRunning) {
    if (hasRunning) {
      if (!studioTaskPollTimer) {
        studioTaskPollTimer = setInterval(() => { refreshStudioTasks().catch(() => {}); }, 1500);
      }
      if (!studioElapsedTickTimer) {
        studioElapsedTickTimer = setInterval(() => renderLiveTaskBar(), 1000);
      }
    } else {
      if (studioTaskPollTimer) { clearInterval(studioTaskPollTimer); studioTaskPollTimer = null; }
      if (studioElapsedTickTimer) { clearInterval(studioElapsedTickTimer); studioElapsedTickTimer = null; }
    }
  }

  async function refreshStudioTasks() {
    try {
      const res = await fetch(withSlotPrefix(`/api/studio/tasks?projectId=${encodeURIComponent(activeProjectId)}&limit=12`), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data?.ok) return;
      const nextTasks = Array.isArray(data.tasks) ? data.tasks : [];
      const nextRunning = new Set(nextTasks.filter((t) => t.status === 'running').map((t) => t.id));
      let completedTask = null;
      for (const prevId of knownRunningTaskIds) {
        if (!nextRunning.has(prevId)) {
          const found = nextTasks.find((t) => t.id === prevId);
          if (found) completedTask = found;
        }
      }
      studioTasks = nextTasks;
      knownRunningTaskIds = nextRunning;
      renderLiveTaskBar();
      scheduleStudioTaskPolling(nextRunning.size > 0);
      if (completedTask) {
        await loadStudioChatState(completedTask.conversationId || activeConversation?.id || '');
        if (completedTask.productId === 'design' && completedTask.artifacts?.length) {
          renderDesignDeliverables(completedTask);
        }
        if (completedTask.productId === 'web') refreshHostedWebSites();
        loadStudioFoldersAndRouting().catch(() => {});
        showToast(completedTask.status === 'done'
          ? `✅ Hoàn tất ${completedTask.productId.toUpperCase()} (${formatElapsed(completedTask.elapsedMs)})!`
          : `❌ Tác vụ lỗi: ${completedTask.error || 'Thất bại'}`);
      }
    } catch {}
  }

  async function startStudioUnifiedTask({ productId = '', prompt = '', preset = '', mode = '', enableFreeDomain = true, nodeId = '', attachments = [] } = {}) {
    const prod = String(productId || (currentViewId === 'launcher' ? 'video' : currentViewId)).trim().toLowerCase();
    const res = await fetch(withSlotPrefix('/api/studio/tasks/start'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: activeProjectId,
        productId: prod,
        conversationId: activeConversation?.id || '',
        prompt,
        preset,
        mode: mode || getStudioMode(),
        enableFreeDomain,
        nodeId,
        attachments
      })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    if (data.conversation) activeConversation = data.conversation;
    renderStudioChatMessages();
    if (data.task) {
      studioTasks = [data.task, ...studioTasks.filter((t) => t.id !== data.task.id)];
      knownRunningTaskIds.add(data.task.id);
      renderLiveTaskBar();
      scheduleStudioTaskPolling(true);
    }
    loadStudioChatState(activeConversation?.id || '').catch(() => {});
    return data;
  }

  async function runDesignQuickGenerate(promptOverride = '', presetOverride = '') {
    const prompt = String(promptOverride || document.getElementById('design-prompt-input')?.value || '').trim();
    if (!prompt) return showToast('⚠️ Nhập mô tả hình ảnh/banner/namecard/menu trước.');
    const preset = presetOverride || document.getElementById('design-preset-select')?.value || '';
    const btn = document.getElementById('btn-design-generate');
    const box = document.getElementById('design-result-box');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi...'; }
    if (box) box.innerHTML = '<div class="studio-muted-note">⏳ Đã đưa vào hàng chờ Thiết kế MCP — xem tiến độ ở thanh trạng thái &amp; danh sách file kết quả bên dưới!</div>';
    try {
      await startStudioUnifiedTask({ productId: 'design', prompt, preset, mode: getStudioMode() });
      showToast('🎨 Đang thiết kế! Theo dõi tiến độ ở thanh trạng thái bên dưới.');
    } catch (err) {
      if (box) box.innerHTML = `<div class="studio-muted-note">❌ ${esc(err?.message || 'Lỗi thiết kế')}</div>`;
      showToast(`❌ ${err?.message || 'Lỗi thiết kế'}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '⚡ Tạo ngay'; }
    }
  }

  async function runWebQuickGenerate() {
    const prompt = document.getElementById('web-prompt-input')?.value?.trim() || '';
    if (!prompt) return showToast('⚠️ Nhập mô tả website muốn AI làm.');
    const btn = document.getElementById('btn-web-generate');
    const enableFreeDomain = document.getElementById('web-enable-free-domain')?.checked !== false;
    const box = document.getElementById('web-result-box');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang gửi...'; }
    if (box) box.innerHTML = '<div class="studio-muted-note">⏳ Đang code &amp; mở server — xem tiến độ trực tiếp ở thanh trạng thái bên dưới!</div>';
    try {
      await startStudioUnifiedTask({ productId: 'web', prompt, mode: getStudioMode(), enableFreeDomain });
      showToast('🌐 Đã bắt đầu tạo Website! Tiến độ cập nhật liên tục.');
    } catch (err) {
      if (box) box.innerHTML = `<div class="studio-muted-note">❌ ${esc(err?.message || 'Lỗi tạo website')}</div>`;
      showToast(`❌ ${err?.message || 'Lỗi tạo website'}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🚀 Code & Mở Web ngay'; }
    }
  }

  async function loadStudioChatState(conversationId = '') {
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    const effectiveConvId = conversationId || initialConvIdFromUrl || '';
    if (initialConvIdFromUrl && !conversationId) initialConvIdFromUrl = '';
    try {
      const qs = `projectId=${encodeURIComponent(activeProjectId)}&productId=${encodeURIComponent(prod)}${effectiveConvId ? `&conversationId=${encodeURIComponent(effectiveConvId)}` : ''}&limit=15`;
      const res = await fetch(withSlotPrefix(`/api/studio/tasks?${qs}`), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data && data.ok) {
        studioTasks = Array.isArray(data.tasks) ? data.tasks : [];
        knownRunningTaskIds = new Set(studioTasks.filter((t) => t.status === 'running').map((t) => t.id));
        renderLiveTaskBar();
        renderStudioDeliverablesWorkspace();
        scheduleStudioTaskPolling(knownRunningTaskIds.size > 0);
        renderStudioSidebar();
      }
    } catch {}
  }

  async function loadStudioWorkflows() {
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    try {
      const res = await fetch(withSlotPrefix(`/api/studio/workflows/templates?productId=${encodeURIComponent(prod)}`), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data || !data.ok) return;
      const templates = data.templates || [];
      window.__studioWfTemplates = templates;
      const sel = document.getElementById('studio-wf-template');
      if (sel) {
        sel.innerHTML = `<option value="">🤖 AI tự lập kế hoạch từ Prompt</option>`
          + templates.map((t) => `<option value="${esc(t.id)}">${esc(t.icon || '⚡')} ${esc(t.title)}</option>`).join('');
      }
      const savedHost = document.getElementById('studio-wf-saved-bar');
      if (savedHost) {
        const saved = data.saved || [];
        savedHost.innerHTML = [
          ...templates.map((t) => `<button type="button" class="studio-chip-btn" data-run-saved-wf="1" data-wf-tpl="${esc(t.id)}" data-wf-prompt="${esc(t.samplePrompt || '')}">⚡ Mẫu: ${esc(t.title)}</button>`),
          ...saved.slice(0, 6).map((s) => `<button type="button" class="studio-chip-btn" data-run-saved-wf="1" data-wf-tpl="${esc(s.templateId || '')}" data-wf-prompt="${esc(s.prompt || '')}">⭐ ${esc(s.name)}</button>`)
        ].join('');
      }
    } catch {}
  }

  async function planStudioWorkflow() {
    const prompt = document.getElementById('studio-wf-prompt')?.value?.trim() || '';
    if (!prompt) return showToast('⚠️ Nhập prompt workflow trước.');
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    const templateId = document.getElementById('studio-wf-template')?.value || '';
    const outEl = document.getElementById('studio-wf-output');
    try {
      const res = await fetch(withSlotPrefix('/api/studio/workflows/plan'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: prod,
          projectId: activeProjectId,
          prompt,
          templateId,
          useAiPlanner: !templateId,
          attachments: pendingAttachments
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.plan) throw new Error(data?.error || `HTTP ${res.status}`);
      if (outEl) {
        outEl.classList.remove('hidden');
        outEl.innerHTML = `<strong>🧭 Kế hoạch ${data.plan.steps.length} bước (${esc(data.plan.plannerSource || 'auto')}):</strong>`
          + data.plan.steps.map((s, idx) => `<div class="studio-wf-step"><strong>${idx + 1}. ${esc(s.title)}</strong> <code>${esc(s.action)}</code></div>`).join('');
      }
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lỗi lập kế hoạch'}`);
    }
  }

  async function runStudioWorkflow(overrideTemplateId = '') {
    const prompt = document.getElementById('studio-wf-prompt')?.value?.trim() || '';
    if (!prompt) return showToast('⚠️ Nhập prompt để chạy automation.');
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    const templateId = overrideTemplateId || document.getElementById('studio-wf-template')?.value || '';
    const nodeId = document.getElementById(`${prod}-node-select`)?.value || '';
    const pill = document.getElementById('studio-wf-status-pill');
    const outEl = document.getElementById('studio-wf-output');
    const runBtn = document.getElementById('btn-studio-wf-run');
    if (runBtn) runBtn.disabled = true;
    if (pill) pill.textContent = '⏳ Đang chạy Workflow...';
    if (outEl) {
      outEl.classList.remove('hidden');
      outEl.innerHTML = '<div class="studio-muted-note">⏳ Đang điều phối các bước Automation &amp; xuất kết quả vào Dự án / NAS...</div>';
    }
    try {
      const res = await fetch(withSlotPrefix('/api/studio/workflows/run'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: prod,
          projectId: activeProjectId,
          prompt,
          templateId,
          useAiPlanner: !templateId,
          nodeId,
          attachments: pendingAttachments
        })
      });
      const data = await res.json().catch(() => null);
      if (!data || !data.run) throw new Error(data?.error || `HTTP ${res.status}`);
      const run = data.run;
      if (pill) pill.textContent = run.status === 'done' ? '✅ Hoàn tất' : '⚠️ Có lỗi';
      if (outEl) {
        const expHtml = (run.exportedFiles || []).length > 0
          ? `<div class="studio-muted-note">📤 File đã xuất: ${run.exportedFiles.map((f) => `<code>${esc(f.savedLocation || f.filename)}</code>`).join(', ')}</div>`
          : '';
        outEl.innerHTML = `<strong>${run.status === 'done' ? '✅' : '⚠️'} ${esc(run.title)} (${run.stepResults.length} bước)</strong>`
          + expHtml
          + run.stepResults.map((st, idx) => `
              <div class="studio-wf-step">
                <strong>${idx + 1}. ${esc(st.title)}</strong> <code>${esc(st.action)}</code>
                ${st.output ? `<pre>${esc(st.output.slice(0, 1400))}</pre>` : ''}
              </div>`).join('')
          + (run.error ? `<div style="color:#fca5a5;">❌ ${esc(run.error)}</div>` : '');
      }
      if ((run.exportedFiles || []).length > 0) {
        studioFiles = [...run.exportedFiles, ...studioFiles];
        renderStudioAttachmentsStrip();
      }
      showToast(run.status === 'done' ? '✅ Workflow 1-Prompt đã chạy xong!' : `⚠️ ${run.error || 'Workflow gặp lỗi'}`);
    } catch (err) {
      if (pill) pill.textContent = '❌ Lỗi';
      showToast(`❌ ${err?.message || 'Lỗi chạy workflow'}`);
    } finally {
      if (runBtn) runBtn.disabled = false;
    }
  }

  function appendLocalStudioMessages({ userContent, attachments = [], assistantContent, meta = {} }) {
    if (!activeConversation) {
      activeConversation = { id: '', projectId: activeProjectId, productId: currentViewId, messages: [] };
    }
    if (!Array.isArray(activeConversation.messages)) activeConversation.messages = [];
    const now = new Date().toISOString();
    activeConversation.messages.push({ role: 'user', content: userContent, attachments, createdAt: now });
    activeConversation.messages.push({ role: 'assistant', content: assistantContent, meta, createdAt: now });
    renderStudioChatMessages();
  }

  async function openWebAiLoginWindow(provider = 'gemini-web') {
    const label = provider === 'chatgpt-web' ? 'ChatGPT Web' : 'Gemini Web';
    try {
      showToast(`🌐 Đang mở cửa sổ ${label} (profile ${provider})...`);
      const res = await fetch(withSlotPrefix('/api/studio/web-ai/open-login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider })
      });
      const data = await res.json().catch(() => null);
      if (!data) throw new Error(`HTTP ${res.status}`);
      showToast(data.ok ? `✅ ${label} đã sẵn sàng!` : `⚠️ ${data.message || data.error || 'Hãy đăng nhập trong cửa sổ Chromium.'}`);
    } catch (err) {
      showToast(`❌ ${err?.message || `Không mở được ${label}`}`);
    }
  }

  function renderSwarmEvolveState({ templates = null, runs = null, escStatus = null } = {}) {
    const tplSel = document.getElementById('studio-evolve-template');
    if (tplSel && Array.isArray(templates) && templates.length > 0) {
      const prev = tplSel.value;
      tplSel.innerHTML = templates.map((t) => `<option value="${esc(t.id)}">${esc(t.icon || '🧬')} ${esc(t.title || t.id)}</option>`).join('');
      if (prev && Array.from(tplSel.options).some((o) => o.value === prev)) tplSel.value = prev;
    }

    const statsTag = document.getElementById('studio-escalate-stats-tag');
    const escHost = document.getElementById('studio-escalate-history');
    if (escStatus && typeof escStatus === 'object') {
      const total = Number(escStatus.totalRuns || 0);
      const distilled = Number(escStatus.distilledCount || 0);
      if (statsTag) statsTag.textContent = `Leo thang: ${total} • Chưng cất: ${distilled}`;
      if (escHost) {
        const recent = Array.isArray(escStatus.recent) ? escStatus.recent : [];
        escHost.innerHTML = recent.length > 0
          ? recent.slice(0, 6).map((item) => {
            const okBadge = item.ok === false ? '⚠️' : '✅';
            const tier = esc(item.resolvedTier || 'local');
            const time = item.createdAt ? esc(new Date(item.createdAt).toLocaleTimeString('vi-VN')) : '';
            return `<div class="studio-evolve-item">
              <div class="studio-evolve-item-head"><strong>${okBadge} ${tier}</strong><span>${time}</span></div>
              <div class="studio-evolve-item-desc">${esc(String(item.prompt || '').slice(0, 110))}</div>
            </div>`;
          }).join('')
          : '<div class="studio-muted-note">Chưa có lịch sử leo thang nào.</div>';
      }
    }

    const runsHost = document.getElementById('studio-evolve-runs');
    if (runsHost && Array.isArray(runs)) {
      runsHost.innerHTML = runs.length > 0
        ? runs.slice(0, 6).map((r) => {
          const okBadge = r.ok === false ? '⚠️' : '✅';
          const time = r.createdAt ? esc(new Date(r.createdAt).toLocaleTimeString('vi-VN')) : '';
          return `<div class="studio-evolve-item">
            <div class="studio-evolve-item-head"><strong>${okBadge} ${esc(r.workflowId || 'evolve')}</strong><span>${time}</span></div>
            <div class="studio-evolve-item-desc">${esc(String(r.goal || r.summary || '').slice(0, 120))}</div>
          </div>`;
        }).join('')
        : '<div class="studio-muted-note">Chưa có lần chạy Evolve nào.</div>';
    }
  }

  async function refreshSwarmEvolvePanel() {
    const pill = document.getElementById('studio-evolve-status-pill');
    try {
      const [tplRes, runsRes, escRes] = await Promise.all([
        fetch(withSlotPrefix('/api/evolve/workflows/templates'), { cache: 'no-store' }),
        fetch(withSlotPrefix('/api/evolve/workflows/runs?limit=8'), { cache: 'no-store' }),
        fetch(withSlotPrefix('/api/swarm/escalate/status'), { cache: 'no-store' })
      ]);
      const tplData = tplRes.ok ? await tplRes.json().catch(() => null) : null;
      const runsData = runsRes.ok ? await runsRes.json().catch(() => null) : null;
      const escData = escRes.ok ? await escRes.json().catch(() => null) : null;
      renderSwarmEvolveState({
        templates: tplData && Array.isArray(tplData.templates) ? tplData.templates : null,
        runs: runsData && Array.isArray(runsData.runs) ? runsData.runs : null,
        escStatus: escData && typeof escData === 'object' ? escData : null
      });
      if (pill) pill.textContent = 'Sẵn sàng';
    } catch {
      if (pill) pill.textContent = '⚠️ Chưa tải được trạng thái';
    }
  }

  async function runSwarmEvolveFromUi() {
    const btn = document.getElementById('btn-studio-evolve-run');
    const pill = document.getElementById('studio-evolve-status-pill');
    const outEl = document.getElementById('studio-evolve-output');
    const workflowId = document.getElementById('studio-evolve-template')?.value || 'local-first-escalate-evolve';
    const goal = document.getElementById('studio-evolve-goal')?.value?.trim() || '';
    const command = document.getElementById('studio-evolve-cmd')?.value?.trim() || '';
    if (btn) btn.disabled = true;
    if (pill) pill.textContent = '⏳ Đang chạy...';
    if (outEl) {
      outEl.classList.remove('hidden');
      outEl.innerHTML = `<div class="studio-muted-note">Đang thực thi <strong>${esc(workflowId)}</strong>...</div>`;
    }
    try {
      const res = await fetch(withSlotPrefix('/api/evolve/workflows/run'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflowId, goal, command })
      });
      const data = await res.json().catch(() => null);
      if (!data) throw new Error(`HTTP ${res.status}`);
      const run = data.run || data;
      const steps = Array.isArray(run.steps) ? run.steps : [];
      if (outEl) {
        outEl.innerHTML = `
          <div class="studio-wf-step">
            <strong>${run.ok === false ? '⚠️' : '✅'} ${esc(run.workflowId || workflowId)}</strong>
            <div>${esc(run.summary || run.error || (run.ok === false ? 'Hoàn tất kèm cảnh báo.' : 'Hoàn tất.'))}</div>
          </div>
          ${steps.map((s) => `<div class="studio-wf-step">
            <strong>${s.ok === false ? '⚠️' : '✅'} ${esc(s.step || s.id || 'step')}</strong>
            ${s.output || s.error ? `<pre>${esc(String(s.output || s.error).slice(0, 800))}</pre>` : ''}
          </div>`).join('')}
        `;
      }
      if (pill) pill.textContent = run.ok === false ? '⚠️ Có cảnh báo' : '✅ Hoàn tất';
      showToast(run.ok === false ? '⚠️ Evolve xong kèm cảnh báo.' : '🧬 Đã chạy xong workflow Evolve!');
      refreshSwarmEvolvePanel().catch(() => {});
    } catch (err) {
      if (pill) pill.textContent = '❌ Lỗi';
      if (outEl) outEl.innerHTML = `<div class="studio-wf-step">❌ ${esc(err?.message || 'Lỗi chạy Evolve')}</div>`;
      showToast(`❌ ${err?.message || 'Lỗi chạy Evolve'}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  let activeSkyDiveSessionId = '';
  let skyDivePollTimer = null;

  function renderSkyDiveSession(session) {
    const pill = document.getElementById('skydive-status-pill');
    const logEl = document.getElementById('skydive-steps-log');
    if (!session) return;
    activeSkyDiveSessionId = session.id || activeSkyDiveSessionId;
    if (pill) {
      pill.textContent = `${session.status} • ${session.currentStep || 0}/${session.maxSteps || 0}${session.dryRun ? ' • DRY-RUN' : ''}`;
    }
    if (logEl) {
      const lines = [`Phiên: ${session.id} | Mục tiêu: ${session.goal}`];
      if (session.summary) lines.push(`Tóm tắt: ${session.summary}`);
      if (session.error) lines.push(`Lỗi: ${session.error}`);
      if (session.pendingAction) {
        lines.push(`⏳ Đang chờ duyệt bước #${session.pendingAction.index}: ${session.pendingAction.spec?.action} — ${session.pendingAction.risk?.reason || ''}`);
      }
      for (const st of session.steps || []) {
        lines.push(`#${st.index} [${st.status}] ${st.action?.action || '?'} -> ${st.result || ''}`);
      }
      logEl.textContent = lines.join('\n');
    }
    const imgEl = document.getElementById('skydive-frame-img');
    const emptyEl = document.getElementById('skydive-frame-empty');
    if (imgEl && session.id) {
      imgEl.src = withSlotPrefix(`/api/studio/skydive/frame?sessionId=${encodeURIComponent(session.id)}&t=${Date.now()}`);
      imgEl.onload = () => {
        imgEl.classList.remove('hidden');
        emptyEl?.classList.add('hidden');
      };
      imgEl.onerror = () => {
        imgEl.classList.add('hidden');
        emptyEl?.classList.remove('hidden');
      };
    }
  }

  function scheduleSkyDivePoll(active) {
    if (skyDivePollTimer) {
      clearInterval(skyDivePollTimer);
      skyDivePollTimer = null;
    }
    if (active) {
      skyDivePollTimer = setInterval(() => refreshSkyDiveStatus().catch(() => {}), 2000);
    }
  }

  async function refreshSkyDiveStatus() {
    try {
      const res = await fetch(withSlotPrefix('/api/studio/skydive/status'), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!data || !data.ok) return;
      const latest = (data.sessions || []).find((s) => s.id === activeSkyDiveSessionId) || (data.sessions || [])[0];
      if (latest) renderSkyDiveSession(latest);
      scheduleSkyDivePoll((data.activeCount || 0) > 0);
    } catch {}
  }

  async function startSkyDiveFromUi() {
    const goal = document.getElementById('skydive-goal-input')?.value?.trim() || '';
    if (!goal) return showToast('⚠️ Nhập mục tiêu cho SkyDive trước.');
    const dryRun = Boolean(document.getElementById('skydive-dryrun-chk')?.checked);
    const requireApproval = Boolean(document.getElementById('skydive-approval-chk')?.checked);
    const maxSteps = Number(document.getElementById('skydive-max-steps')?.value) || 8;
    const nodeId = document.getElementById('admin-node-select')?.value || '';
    try {
      const res = await fetch(withSlotPrefix('/api/studio/skydive/start'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, nodeId, dryRun, requireApproval, maxSteps })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      renderSkyDiveSession(data.session);
      scheduleSkyDivePoll(true);
      showToast(`🪂 Đã khởi chạy SkyDive (${dryRun ? 'Dry-Run' : 'Live'})!`);
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lỗi khởi chạy SkyDive'}`);
    }
  }

  async function actSkyDiveApproval(approved) {
    if (!activeSkyDiveSessionId) return showToast('⚠️ Chưa có phiên SkyDive.');
    try {
      const res = await fetch(withSlotPrefix('/api/studio/skydive/approve'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSkyDiveSessionId, approved })
      });
      const data = await res.json().catch(() => null);
      if (data?.session) renderSkyDiveSession(data.session);
      showToast(approved ? '✅ Đã duyệt bước SkyDive.' : '⏭️ Đã từ chối bước.');
    } catch {}
  }

  async function sendSkyDiveInterrupt() {
    const instruction = document.getElementById('skydive-interrupt-input')?.value?.trim() || '';
    if (!activeSkyDiveSessionId || !instruction) return showToast('⚠️ Nhập chỉ dẫn đổi hướng.');
    try {
      const res = await fetch(withSlotPrefix('/api/studio/skydive/interrupt'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSkyDiveSessionId, instruction })
      });
      const data = await res.json().catch(() => null);
      if (data?.session) renderSkyDiveSession(data.session);
      document.getElementById('skydive-interrupt-input').value = '';
      showToast('💬 Đã gửi chỉ dẫn đổi hướng cho SkyDive!');
    } catch {}
  }

  async function emergencyStopSkyDive() {
    try {
      const res = await fetch(withSlotPrefix('/api/studio/skydive/emergency-stop'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      const data = await res.json().catch(() => null);
      scheduleSkyDivePoll(false);
      await refreshSkyDiveStatus();
      showToast(`🛑 Đã dừng khẩn cấp (${data?.stopped || 0} phiên SkyDive).`);
    } catch {}
  }

  async function saveStudioAutomation() {
    const prompt = document.getElementById('studio-wf-prompt')?.value?.trim() || '';
    if (!prompt) return showToast('⚠️ Nhập prompt trước khi lưu Preset.');
    const prod = currentViewId === 'launcher' ? 'video' : currentViewId;
    const templateId = document.getElementById('studio-wf-template')?.value || '';
    try {
      const res = await fetch(withSlotPrefix('/api/studio/workflows/saved'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: prod,
          projectId: activeProjectId,
          templateId,
          prompt
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      showToast('⭐ Đã lưu thành Preset 1-Prompt!');
      loadStudioWorkflows().catch(() => {});
    } catch (err) {
      showToast(`❌ ${err?.message || 'Lỗi lưu Preset'}`);
    }
  }

  async function refreshProductsEconomyBadge() {
    const badge = document.getElementById('products-economy-badge');
    if (!badge) return;
    try {
      const res = await fetch(withSlotPrefix('/api/economy/health'), { cache: 'no-store' });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data && typeof data === 'object') {
        const open = Number(data.checks?.marketplace?.openListings || 0);
        badge.textContent = data.ok && data.status === 'healthy'
          ? (open > 0 ? `${open} lệnh mở` : 'Healthy')
          : 'Degraded';
      }
    } catch {}
  }

  async function init() {
    if (window.innerWidth <= 960) {
      document.getElementById('studio-sidebar')?.classList.add('is-collapsed');
    }
    wireActions();

    // Sync Studio Easy/Advanced mode reactively whenever global tunlink_ui_mode_v1 changes
    window.addEventListener('storage', (ev) => {
      if (ev.key === 'tunlink_ui_mode_v1') applyStudioMode(getStudioMode());
    });
    window.addEventListener('tunlink-ui-mode-changed', () => applyStudioMode(getStudioMode()));
    document.getElementById('btn-design-generate')?.addEventListener('click', () => runDesignQuickGenerate());
    document.querySelectorAll('.design-quick-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const p = chip.getAttribute('data-prompt') || '';
        const pr = chip.getAttribute('data-preset') || '';
        const inp = document.getElementById('design-prompt-input');
        if (inp) inp.value = p;
        runDesignQuickGenerate(p, pr);
      });
    });
    document.getElementById('btn-web-generate')?.addEventListener('click', runWebQuickGenerate);
    document.getElementById('btn-web-refresh-sites')?.addEventListener('click', refreshHostedWebSites);
    applyStudioMode(getStudioMode());

  navigateProduct(resolveViewFromPath(), { pushState: false });
    mountOrUpdateCanvixCard();
    refreshCanvixHealth().catch(() => {});
    await refreshOverview().catch((err) => {
      const pill = document.getElementById('mcp-status-pill');
      if (pill) pill.textContent = `⚠️ ${err.message || 'Chưa kết nối MCP'}`;
      mountOrUpdateCanvixCard();
    });
    loadStudioProjects().catch(() => {});
    refreshToolsCatalog().catch(() => {});
    refreshSwarmEvolvePanel().catch(() => {});
    refreshProductsEconomyBadge().catch(() => {});
    await callMcp('initialize', {
      protocolVersion: '2024-11-05',
      clientInfo: { name: 'tunlink-studio-web', version: '1.0.0' }
    }).catch(() => {});
  }

  init();
})();
