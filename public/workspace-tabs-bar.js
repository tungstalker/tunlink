(function () {
  'use strict';

  const STORAGE_KEY = 'tunlink_workspace_tabs_v1';
  const params = new URLSearchParams(window.location.search || '');
  const IS_EMBED = params.get('embed') === '1';

  if (IS_EMBED) {
    document.documentElement.classList.add('tl-embed-mode');
    document.addEventListener('DOMContentLoaded', () => {
      document.body?.classList.add('tl-embed-mode');
    });
    return;
  }

  const QUICK_DESTS = [
    { label: 'Chat AI', icon: '💬', url: '/chat' },
    { label: 'AI Swarm', icon: '🧠', url: '/ai' },
    { label: 'Test Model', icon: '🧪', url: '/models' },
    { label: 'Workflow', icon: '🔀', url: '/workflow' },
    { label: 'Daily Task', icon: '📅', url: '/daily' },
    { label: 'Watchdog', icon: '🐕', url: '/watchdog' },
    { label: 'Terminal', icon: '💻', url: '/terminal' },
    { label: 'Duyệt File', icon: '🗂️', url: '/explorer' },
    { label: 'Integration Hub', icon: '🛰️', url: '/hub' },
    { label: 'Kho API', icon: '🔑', url: '/aipool' }
  ];

  function toEmbedUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, window.location.origin);
      u.searchParams.set('embed', '1');
      return u.pathname + u.search + u.hash;
    } catch {
      const sep = String(rawUrl).includes('?') ? '&' : '?';
      return `${rawUrl}${sep}embed=1`;
    }
  }

  function stripEmbedUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, window.location.origin);
      u.searchParams.delete('embed');
      return u.pathname + u.search + u.hash;
    } catch {
      return rawUrl;
    }
  }

  function loadState() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.tabs)) {
          return {
            tabs: parsed.tabs.filter((t) => t && t.id && t.id !== 'main' && t.url).slice(0, 8),
            activeId: parsed.activeId || 'main',
            splitId: parsed.splitId || ''
          };
        }
      }
    } catch {}
    return { tabs: [], activeId: 'main', splitId: '' };
  }

  function saveState() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        tabs: state.tabs,
        activeId: state.activeId,
        splitId: state.splitId
      }));
    } catch {}
  }

  const state = loadState();
  const frameEls = new Map();
  let barEl = null;
  let hostEl = null;
  let launcherEl = null;
  let mainGrid = null;
  let origMainParent = null;

  function esc(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function ensureFrame(tab) {
    if (frameEls.has(tab.id)) return frameEls.get(tab.id);
    const wrap = document.createElement('div');
    wrap.className = 'tl-ws-pane';
    wrap.dataset.tabId = tab.id;
    const iframe = document.createElement('iframe');
    iframe.className = 'tl-ws-iframe';
    iframe.src = toEmbedUrl(tab.url);
    iframe.title = tab.label || 'TunLink Tab';
    iframe.setAttribute('loading', 'eager');
    wrap.appendChild(iframe);
    hostEl.appendChild(wrap);
    frameEls.set(tab.id, wrap);
    return wrap;
  }

  function renderTabs() {
    if (!barEl || !hostEl || !mainGrid) return;
    const validIds = new Set(['main', ...state.tabs.map((t) => t.id)]);
    if (!validIds.has(state.activeId)) state.activeId = 'main';
    if (state.splitId && (!validIds.has(state.splitId) || state.splitId === state.activeId)) {
      state.splitId = '';
    }

    const tabsHtml = [
      `<button type="button" class="tl-ws-tab ${state.activeId === 'main' ? 'active' : ''}" data-ws-id="main" title="Màn hình chính">
        <span class="tl-ws-tab-ic">🏠</span><span class="tl-ws-tab-lbl">Chính</span>
      </button>`,
      ...state.tabs.map((t) => {
        const isAct = state.activeId === t.id;
        const isSplit = state.splitId === t.id;
        return `<div class="tl-ws-tab ${isAct ? 'active' : ''} ${isSplit ? 'is-split' : ''}" data-ws-id="${esc(t.id)}">
          <button type="button" class="tl-ws-tab-main" data-ws-activate="${esc(t.id)}" title="${esc(t.url)}">
            <span class="tl-ws-tab-ic">${esc(t.icon || '📄')}</span>
            <span class="tl-ws-tab-lbl">${esc(t.label || 'Tab')}</span>
          </button>
          <button type="button" class="tl-ws-tab-x" data-ws-popout="${esc(t.id)}" title="Mở cửa sổ riêng">↗</button>
          <button type="button" class="tl-ws-tab-x" data-ws-close="${esc(t.id)}" title="Đóng tab">×</button>
        </div>`;
      })
    ].join('');

    const splitActive = Boolean(state.splitId);
    barEl.innerHTML = `
      <div class="tl-ws-tab-strip">${tabsHtml}</div>
      <div class="tl-ws-actions">
        <span id="tl-ws-presence" class="tl-ws-presence" title="Trạng thái điều phối giữa các tab trình duyệt"></span>
        <button type="button" class="tl-ws-btn" id="tl-ws-btn-cmd" title="Tìm nhanh mọi chức năng (Ctrl+K)">⌘K Tìm</button>
        <button type="button" class="tl-ws-btn" id="tl-ws-btn-new" title="Mở tab mới (Ctrl+Alt+T)">＋ Tab mới</button>
        <button type="button" class="tl-ws-btn ${splitActive ? 'active' : ''}" id="tl-ws-btn-split" title="Chia đôi màn hình 2 tab cạnh nhau" ${state.tabs.length === 0 ? 'disabled' : ''}>◫ Chia đôi</button>
        ${state.tabs.length > 0 ? '<button type="button" class="tl-ws-btn" id="tl-ws-btn-reset" title="Đóng toàn bộ tab phụ & quay về màn hình chính">↺ Đóng tab phụ</button>' : ''}
      </div>
    `;

    // Sync visible panes (keep-alive!)
    for (const tab of state.tabs) {
      ensureFrame(tab);
    }
    const splitOn = Boolean(state.splitId);
    hostEl.classList.toggle('tl-ws-split-mode', splitOn);
    if (splitOn) {
      hostEl.classList.remove('hidden');
      mainGrid.classList.toggle('tl-ws-pane-hidden', state.activeId !== 'main' && state.splitId !== 'main');
      mainGrid.classList.toggle('tl-ws-pane-split', state.activeId === 'main' || state.splitId === 'main');
      for (const [id, wrap] of frameEls.entries()) {
        const show = id === state.activeId || id === state.splitId;
        wrap.classList.toggle('hidden', !show);
        wrap.classList.toggle('tl-ws-pane-split', show);
      }
      if (state.activeId === 'main' || state.splitId === 'main') {
        if (mainGrid.parentElement !== hostEl) hostEl.prepend(mainGrid);
      } else if (mainGrid.parentElement === hostEl && origMainParent) {
        origMainParent.insertBefore(mainGrid, hostEl);
      }
    } else {
      if (mainGrid.parentElement === hostEl && origMainParent) {
        origMainParent.insertBefore(mainGrid, hostEl);
      }
      mainGrid.classList.remove('tl-ws-pane-split');
      if (state.activeId === 'main') {
        mainGrid.classList.remove('tl-ws-pane-hidden');
        hostEl.classList.add('hidden');
      } else {
        mainGrid.classList.add('tl-ws-pane-hidden');
        hostEl.classList.remove('hidden');
        for (const [id, wrap] of frameEls.entries()) {
          wrap.classList.toggle('hidden', id !== state.activeId);
          wrap.classList.remove('tl-ws-pane-split');
        }
      }
    }

    barEl.querySelectorAll('[data-ws-id="main"]').forEach((el) => {
      el.addEventListener('click', () => activateTab('main'));
    });
    barEl.querySelectorAll('[data-ws-activate]').forEach((el) => {
      el.addEventListener('click', () => activateTab(el.dataset.wsActivate));
    });
    barEl.querySelectorAll('[data-ws-close]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(el.dataset.wsClose);
      });
    });
    barEl.querySelectorAll('[data-ws-popout]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const t = state.tabs.find((x) => x.id === el.dataset.wsPopout);
        if (t) window.open(stripEmbedUrl(t.url), '_blank', 'noopener');
      });
    });
    barEl.querySelector('#tl-ws-btn-cmd')?.addEventListener('click', () => window.TunLinkCommandPalette?.open?.());
    barEl.querySelector('#tl-ws-btn-new')?.addEventListener('click', toggleLauncher);
    barEl.querySelector('#tl-ws-btn-split')?.addEventListener('click', toggleSplit);
    barEl.querySelector('#tl-ws-btn-reset')?.addEventListener('click', resetTabs);
    const presEl = barEl.querySelector('#tl-ws-presence');
    if (presEl && window.TunLinkTabLock) {
      const cnt = window.TunLinkTabLock.getOpenTabCount?.() || 1;
      const leader = window.TunLinkTabLock.isLeader?.();
      presEl.textContent = cnt > 1 ? `${leader ? '👑' : '🔗'} ${cnt} tab` : '';
      presEl.style.display = cnt > 1 ? 'inline-flex' : 'none';
    }
    saveState();
  }

  function openTab(url, label = 'Tab', icon = '📄') {
    const cleanUrl = stripEmbedUrl(url);
    const id = 't-' + Math.random().toString(36).slice(2, 8);
    if (state.tabs.length >= 8) {
      const oldest = state.tabs.shift();
      const el = frameEls.get(oldest.id);
      if (el) el.remove();
      frameEls.delete(oldest.id);
    }
    state.tabs.push({ id, url: cleanUrl, label: String(label || 'Tab').slice(0, 26), icon });
    state.activeId = id;
    hideLauncher();
    renderTabs();
    return id;
  }

  function activateTab(id) {
    state.activeId = id;
    if (state.splitId === id) state.splitId = '';
    renderTabs();
  }

  function closeTab(id) {
    const idx = state.tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    state.tabs.splice(idx, 1);
    const el = frameEls.get(id);
    if (el) el.remove();
    frameEls.delete(id);
    if (state.activeId === id) {
      state.activeId = state.tabs[Math.max(0, idx - 1)]?.id || 'main';
    }
    if (state.splitId === id) state.splitId = '';
    renderTabs();
  }

  function resetTabs() {
    for (const el of frameEls.values()) {
      try { el.remove(); } catch {}
    }
    frameEls.clear();
    state.tabs = [];
    state.activeId = 'main';
    state.splitId = '';
    hideLauncher();
    renderTabs();
  }

  function toggleSplit() {
    if (state.tabs.length === 0) return;
    if (state.splitId) {
      state.splitId = '';
    } else {
      const other = state.activeId === 'main' ? state.tabs[0].id : 'main';
      state.splitId = other;
    }
    renderTabs();
  }

  function hideLauncher() {
    if (launcherEl) launcherEl.classList.add('hidden');
  }

  function toggleLauncher() {
    if (!launcherEl) return;
    if (!launcherEl.classList.contains('hidden')) {
      hideLauncher();
      return;
    }
    const meshNodes = (typeof window.getTunLinkMeshData === 'function' ? window.getTunLinkMeshData()?.nodes : []) || [];
    const slotItems = meshNodes
      .filter((n) => n && n.slot && Number(n.slot) >= 1)
      .slice(0, 6)
      .map((n) => ({
        label: `Máy /${n.slot} (${n.nodeName})`,
        icon: n.online ? '🟢' : '⚫',
        url: `/${n.slot}`
      }));
    const allItems = [...QUICK_DESTS, ...slotItems];
    launcherEl.innerHTML = `
      <div class="tl-ws-launcher-head">
        <strong>Mở màn hình mới trong TunLink</strong>
        <button type="button" class="tl-ws-tab-x" id="tl-ws-launcher-close">×</button>
      </div>
      <div class="tl-ws-launcher-grid">
        ${allItems.map((it) => `
          <button type="button" class="tl-ws-launch-item" data-url="${esc(it.url)}" data-label="${esc(it.label)}" data-icon="${esc(it.icon)}">
            <span>${esc(it.icon)}</span><span>${esc(it.label)}</span>
          </button>
        `).join('')}
      </div>
    `;
    launcherEl.classList.remove('hidden');
    launcherEl.querySelector('#tl-ws-launcher-close')?.addEventListener('click', hideLauncher);
    launcherEl.querySelectorAll('.tl-ws-launch-item').forEach((btn) => {
      btn.addEventListener('click', () => openTab(btn.dataset.url, btn.dataset.label, btn.dataset.icon));
    });
  }

  function init() {
    mainGrid = document.getElementById('main-grid');
    if (!mainGrid || !mainGrid.parentElement) return;
    origMainParent = mainGrid.parentElement;

    barEl = document.createElement('div');
    barEl.id = 'tl-ws-tabbar';
    barEl.className = 'tl-ws-tabbar';
    barEl.setAttribute('aria-label', 'Thanh đa tab không gian làm việc');

    launcherEl = document.createElement('div');
    launcherEl.id = 'tl-ws-launcher';
    launcherEl.className = 'tl-ws-launcher hidden';

    hostEl = document.createElement('div');
    hostEl.id = 'tl-ws-host';
    hostEl.className = 'tl-ws-host hidden';

    origMainParent.insertBefore(barEl, mainGrid);
    origMainParent.insertBefore(launcherEl, mainGrid);
    origMainParent.insertBefore(hostEl, mainGrid.nextSibling);

    // Middle-click / Ctrl+Click on sidebar links opens inside a new in-app tab
    document.getElementById('workspace-tabs')?.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const a = e.target?.closest?.('a.tab-btn[href]');
      if (!a) return;
      e.preventDefault();
      openTab(a.getAttribute('href'), a.textContent.trim().slice(0, 22), a.querySelector('.nav-ic')?.textContent || '📄');
    });
    document.getElementById('workspace-tabs')?.addEventListener('click', (e) => {
      if (!(e.ctrlKey || e.metaKey || e.shiftKey)) return;
      const a = e.target?.closest?.('a.tab-btn[href]');
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      openTab(a.getAttribute('href'), a.textContent.trim().slice(0, 22), a.querySelector('.nav-ic')?.textContent || '📄');
    }, true);

    // Subtle ↗ "Mở ở tab mới" button on sidebar links
    document.querySelectorAll('#workspace-tabs a.tab-btn[href]').forEach((a) => {
      if (a.querySelector('.tl-ws-pop-tab')) return;
      const btn = document.createElement('span');
      btn.className = 'tl-ws-pop-tab';
      btn.setAttribute('role', 'button');
      btn.setAttribute('tabindex', '0');
      btn.title = 'Mở ở tab mới trong TunLink';
      btn.textContent = '↗';
      const triggerOpen = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const label = a.textContent.replace('↗', '').trim().slice(0, 22);
        openTab(a.getAttribute('href'), label, a.querySelector('.nav-ic')?.textContent || '📄');
      };
      btn.addEventListener('click', triggerOpen);
      btn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') triggerOpen(ev);
      });
      a.appendChild(btn);
    });

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.altKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        toggleLauncher();
      } else if (e.key === 'Escape' && launcherEl && !launcherEl.classList.contains('hidden')) {
        hideLauncher();
      }
    });

    renderTabs();
    window.TunLinkTabLock?.onPresenceChange?.((info) => {
      const presEl = barEl?.querySelector('#tl-ws-presence');
      if (!presEl || !info) return;
      presEl.textContent = info.tabCount > 1 ? `${info.isLeader ? '👑' : '🔗'} ${info.tabCount} tab` : '';
      presEl.style.display = info.tabCount > 1 ? 'inline-flex' : 'none';
    });
  }

  window.TunLinkWorkspaceTabs = {
    openTab,
    closeTab,
    activateTab,
    toggleSplit,
    resetTabs,
    toggleLauncher,
    getState: () => ({ ...state, tabs: [...state.tabs] })
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
