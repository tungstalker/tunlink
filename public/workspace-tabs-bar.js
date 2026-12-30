(function () {
  'use strict';

  if (window.__TUNLINK_WS_TABS_INIT__) return;
  window.__TUNLINK_WS_TABS_INIT__ = true;

  const STORAGE_KEY = 'tunlink_workspace_tabs_v1';
  const STYLE_ID = 'tl-ws-tabs-style';
  const TABBAR_HEIGHT_PX = 40;
  const params = new URLSearchParams(window.location.search || '');
  const IS_EMBED = (() => {
    try {
      return params.get('embed') === '1' || window.self !== window.top;
    } catch {
      return true;
    }
  })();
  const IS_NATIVE_MOBILE = (() => {
    try {
      return params.get('native') === '1' || Boolean(window.TunLinkNative);
    } catch {
      return false;
    }
  })();

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      html.tl-embed-mode {
        --tl-topbar-h: 0px !important;
      }
      html.tl-embed-mode #tunlink-failsafe-topbar,
      html.tl-embed-mode #failsafe-bar,
      html.tl-embed-mode .failsafe-bar,
      html.tl-embed-mode .site-header,
      html.tl-embed-mode .top-bar,
      html.tl-embed-mode .tl-ws-tabbar,
      html.tl-embed-mode .tl-ws-launcher,
      html.tl-embed-mode .tl-ws-host {
        display: none !important;
      }
      html.tl-embed-mode body {
        padding-top: 0 !important;
        margin-top: 0 !important;
      }
      html.tl-embed-mode .chat-app,
      html.tl-embed-mode .app-shell,
      html.tl-embed-mode .chat-shell {
        height: 100dvh !important;
        max-height: 100dvh !important;
      }

      body.tl-has-ws-tabs {
        padding-top: calc(var(--tl-topbar-h, 0px) + ${TABBAR_HEIGHT_PX}px) !important;
        box-sizing: border-box !important;
      }
      body.tl-has-ws-tabs .site-header {
        top: calc(var(--tl-topbar-h, 0px) + ${TABBAR_HEIGHT_PX}px) !important;
      }
      body.tl-has-ws-tabs .chat-app,
      body.tl-has-ws-tabs .chat-shell {
        height: calc(100dvh - var(--tl-topbar-h, 0px) - ${TABBAR_HEIGHT_PX}px) !important;
        max-height: calc(100dvh - var(--tl-topbar-h, 0px) - ${TABBAR_HEIGHT_PX}px) !important;
      }
      @media (max-width: 768px) {
        #tl-ws-tabbar.tl-ws-tabbar {
          display: none !important;
        }
        body.tl-has-ws-tabs {
          padding-top: 0 !important;
        }
        body.tl-has-ws-tabs .site-header {
          top: 0 !important;
        }
        body.tl-has-ws-tabs .chat-app,
        body.tl-has-ws-tabs .chat-shell {
          height: var(--mob-vvh, 100%) !important;
          max-height: var(--mob-vvh, 100%) !important;
        }
      }
      @media (min-width: 920px) {
        body.tl-has-ws-tabs .site-shell {
          flex: 1 !important;
          min-height: 0 !important;
          height: auto !important;
          max-height: 100% !important;
        }
        body.tl-has-ws-tabs .site-header {
          position: relative !important;
          top: 0 !important;
        }
      }
      body.tl-has-ws-tabs .studio-topbar {
        top: calc(var(--tl-topbar-h, 0px) + ${TABBAR_HEIGHT_PX}px) !important;
      }

      body.tl-has-ws-tabs.tl-ws-docked {
        padding-top: var(--tl-topbar-h, 0px) !important;
      }
      body.tl-has-ws-tabs.tl-ws-docked .site-header {
        position: relative !important;
        top: 0 !important;
      }
      #ws-tabbar-dock {
        flex-shrink: 0;
        width: 100%;
        z-index: 1100;
      }
      #ws-tabbar-dock #tl-ws-tabbar.tl-ws-tabbar {
        position: relative !important;
        top: auto !important;
        left: auto !important;
        right: auto !important;
        height: 36px;
        z-index: 1100;
      }
      body.tl-ws-docked #tl-ws-host.tl-ws-host {
        top: var(--tl-ws-host-top, 82px);
      }
      body.tl-ws-docked #tl-ws-launcher.tl-ws-launcher {
        top: calc(var(--tl-ws-host-top, 82px) + 8px);
      }
      html.tl-ws-split-left body.tl-ws-docked {
        width: 100vw !important;
        max-width: 100vw !important;
      }
      html.tl-ws-split-left body.tl-ws-docked .site-header {
        width: 100vw !important;
        max-width: 100vw !important;
      }
      html.tl-ws-split-left body.tl-ws-docked #web-shell > .app {
        width: 50vw !important;
        max-width: 50vw !important;
        overflow-x: hidden !important;
        box-sizing: border-box !important;
      }

      #tl-ws-tabbar.tl-ws-tabbar {
        position: fixed;
        top: var(--tl-topbar-h, 0px);
        left: 0;
        right: 0;
        height: ${TABBAR_HEIGHT_PX}px;
        z-index: 2147482000;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 10px;
        margin: 0;
        background: rgba(11, 17, 32, 0.96);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 0;
        border-bottom: 1px solid rgba(148, 163, 184, 0.2);
        border-radius: 0;
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 12.5px;
        color: #e5e7eb;
        box-sizing: border-box;
      }
      html[data-theme="light"] #tl-ws-tabbar.tl-ws-tabbar {
        background: rgba(241, 245, 249, 0.96);
        color: #0f172a;
        border-bottom-color: rgba(15, 23, 42, 0.14);
      }
      #tl-ws-tabbar.hidden {
        display: none !important;
      }
      .tl-ws-tab-strip {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        flex: 1;
        overflow-x: auto;
        scrollbar-width: none;
      }
      .tl-ws-tab-strip::-webkit-scrollbar {
        display: none;
      }
      .tl-ws-tab {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        height: 29px;
        padding: 0 8px;
        border-radius: 8px;
        border: 1px solid rgba(148, 163, 184, 0.16);
        background: rgba(255, 255, 255, 0.04);
        color: inherit;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        user-select: none;
        -webkit-user-select: none;
        transition: background 0.14s ease, border-color 0.14s ease;
      }
      html[data-theme="light"] .tl-ws-tab {
        background: rgba(15, 23, 42, 0.05);
      }
      .tl-ws-tab:hover {
        background: rgba(59, 130, 246, 0.14);
        border-color: rgba(96, 165, 250, 0.4);
      }
      .tl-ws-tab.active {
        background: rgba(59, 130, 246, 0.24);
        border-color: rgba(96, 165, 250, 0.72);
        font-weight: 600;
      }
      .tl-ws-tab.is-split {
        border-color: rgba(16, 185, 129, 0.72);
        background: rgba(16, 185, 129, 0.14);
      }
      .tl-ws-tab-main {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        background: none;
        border: 0;
        color: inherit;
        cursor: pointer;
        padding: 0;
        font: inherit;
      }
      .tl-ws-tab-x {
        background: none;
        border: 0;
        color: #94a3b8;
        cursor: pointer;
        padding: 1px 4px;
        font-size: 13px;
        line-height: 1;
        border-radius: 4px;
      }
      .tl-ws-tab-x:hover {
        color: #fff;
        background: rgba(255, 255, 255, 0.16);
      }
      html[data-theme="light"] .tl-ws-tab-x:hover {
        color: #0f172a;
        background: rgba(15, 23, 42, 0.12);
      }
      .tl-ws-plus-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: 8px;
        border: 1px dashed rgba(96, 165, 250, 0.55);
        background: rgba(59, 130, 246, 0.08);
        color: inherit;
        font-size: 15px;
        font-weight: 600;
        cursor: pointer;
        flex-shrink: 0;
      }
      .tl-ws-plus-btn:hover {
        background: rgba(59, 130, 246, 0.22);
      }
      .tl-ws-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
      }
      .tl-ws-btn {
        height: 28px;
        border: 1px solid rgba(148, 163, 184, 0.24);
        background: rgba(255, 255, 255, 0.05);
        color: inherit;
        border-radius: 8px;
        padding: 0 9px;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
      }
      html[data-theme="light"] .tl-ws-btn {
        background: rgba(15, 23, 42, 0.05);
      }
      .tl-ws-btn:hover:not(:disabled) {
        background: rgba(59, 130, 246, 0.18);
        border-color: rgba(96, 165, 250, 0.5);
      }
      .tl-ws-btn.active {
        background: rgba(16, 185, 129, 0.26);
        border-color: rgba(52, 211, 153, 0.72);
      }
      .tl-ws-btn:disabled {
        opacity: 0.42;
        cursor: not-allowed;
      }
      .tl-ws-presence {
        display: none;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        color: #93c5fd;
        background: rgba(59, 130, 246, 0.16);
        border: 1px solid rgba(96, 165, 250, 0.35);
        white-space: nowrap;
      }

      /* Floating Launcher Modal */
      #tl-ws-launcher.tl-ws-launcher {
        position: fixed;
        top: calc(var(--tl-topbar-h, 0px) + ${TABBAR_HEIGHT_PX + 8}px);
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147482500;
        width: min(680px, 94vw);
        max-height: calc(100vh - var(--tl-topbar-h, 0px) - ${TABBAR_HEIGHT_PX + 28}px);
        overflow-y: auto;
        padding: 14px;
        background: rgba(15, 23, 42, 0.98);
        color: #f8fafc;
        border: 1px solid rgba(96, 165, 250, 0.5);
        border-radius: 14px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      }
      html[data-theme="light"] #tl-ws-launcher.tl-ws-launcher {
        background: rgba(255, 255, 255, 0.98);
        color: #0f172a;
      }
      #tl-ws-launcher.hidden {
        display: none !important;
      }
      .tl-ws-launcher-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 10px;
        font-size: 13.5px;
      }
      .tl-ws-launcher-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 8px;
      }
      .tl-ws-launch-item {
        display: flex;
        align-items: center;
        gap: 7px;
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px solid rgba(148, 163, 184, 0.2);
        background: rgba(255, 255, 255, 0.05);
        color: inherit;
        cursor: pointer;
        font-size: 12.5px;
        text-align: left;
      }
      html[data-theme="light"] .tl-ws-launch-item {
        background: rgba(15, 23, 42, 0.04);
      }
      .tl-ws-launch-item:hover {
        background: rgba(59, 130, 246, 0.22);
        border-color: rgba(96, 165, 250, 0.58);
      }

      /* Full-viewport keep-alive host overlay */
      #tl-ws-host.tl-ws-host {
        position: fixed;
        top: calc(var(--tl-topbar-h, 0px) + ${TABBAR_HEIGHT_PX}px);
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 2147481500;
        background: var(--bg, #0b1020);
        display: block;
      }
      #tl-ws-host.hidden {
        display: none !important;
      }
      #tl-ws-host.tl-ws-split-right {
        left: 50vw !important;
        right: 0 !important;
        width: 50vw !important;
        max-width: 50vw !important;
        border-left: 2px solid rgba(96, 165, 250, 0.45);
        box-sizing: border-box !important;
      }
      #tl-ws-host.tl-ws-split-dual {
        left: 0 !important;
        right: 0 !important;
        width: 100vw !important;
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 2px;
        background: rgba(96, 165, 250, 0.35);
      }
      .tl-ws-pane {
        width: 100%;
        height: 100%;
        min-height: 0;
        min-width: 0;
      }
      .tl-ws-pane.hidden {
        display: none !important;
      }
      .tl-ws-iframe {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: var(--bg, #0b1020);
      }

      /* Clean 50/50 split for current page (left) + embedded tab (right) */
      html.tl-ws-split-left body {
        width: 50vw !important;
        max-width: 50vw !important;
        overflow-x: hidden !important;
        box-sizing: border-box !important;
      }
      html.tl-ws-split-left #left-sidebar,
      html.tl-ws-split-left #side-dock,
      html.tl-ws-split-left .side-dock {
        display: none !important;
      }
      html.tl-ws-split-left .main-grid {
        grid-template-columns: minmax(0, 1fr) !important;
      }
      html.tl-ws-split-left .site-header {
        width: 50vw !important;
        max-width: 50vw !important;
        overflow-x: hidden !important;
        box-sizing: border-box !important;
      }
      html.tl-ws-split-left .site-header .header-inner,
      html.tl-ws-split-left .site-header .top-actions {
        flex-wrap: wrap !important;
        min-width: 0 !important;
        gap: 6px !important;
      }

      @media (max-width: 900px) {
        #tl-ws-host.tl-ws-split-right {
          left: 0;
          border-left: 0;
        }
        #tl-ws-host.tl-ws-split-dual {
          grid-template-columns: 1fr;
          grid-template-rows: 1fr 1fr;
        }
        html.tl-ws-split-left body {
          width: 100vw !important;
          max-width: 100vw !important;
        }
      }
      @media (max-width: 640px) {
        #tl-ws-btn-cmd span.lbl-hide-sm,
        #tl-ws-btn-new span.lbl-hide-sm,
        #tl-ws-btn-split span.lbl-hide-sm {
          display: none;
        }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  injectStyles();

  if (IS_EMBED || IS_NATIVE_MOBILE) {
    if (IS_EMBED) document.documentElement.classList.add('tl-embed-mode');
    document.documentElement.style.setProperty('--tl-topbar-h', '0px');
    document.addEventListener('DOMContentLoaded', () => {
      if (IS_EMBED) document.body?.classList.add('tl-embed-mode');
    });
    return;
  }

  const QUICK_DESTS = [
    { label: 'Chat AI', icon: '💬', url: '/chat' },
    { label: 'Trang chủ', icon: '🏠', url: '/' },
    { label: 'Bộ nhớ AI', icon: '🧠', url: '/memory' },
    { label: 'Kiểm chứng AI', icon: '🩺', url: '/audit' },
    { label: 'AI Swarm', icon: '🧠', url: '/ai' },
    { label: 'Test Model', icon: '🧪', url: '/models' },
    { label: 'Workflow', icon: '🔀', url: '/workflow' },
    { label: 'Daily Task', icon: '📅', url: '/daily' },
    { label: 'Watchdog', icon: '🐕', url: '/watchdog' },
    { label: 'Terminal', icon: '💻', url: '/terminal' },
    { label: 'Duyệt File', icon: '🗂️', url: '/explorer' },
    { label: 'Kho API', icon: '🔑', url: '/aipool' },
    { label: 'Integration Hub', icon: '🛰️', url: '/hub' },
    { label: 'Sản phẩm khác', icon: '🚀', url: '/products' },
    { label: 'Cần hỗ trợ', icon: '🙋', url: '/help' }
  ];

  // Longest-prefix-first centralized route-to-meta map
  const ROUTE_META_MAP = [
    ['/products/video', '🎬', 'Video Studio'],
    ['/studio/video', '🎬', 'Video Studio'],
    ['/products/game', '🎮', 'Game & 3D'],
    ['/studio/game', '🎮', 'Game & 3D'],
    ['/products/design', '🎨', 'Thiết kế Ảnh'],
    ['/studio/design', '🎨', 'Thiết kế Ảnh'],
    ['/products/web', '🌐', 'Làm Website'],
    ['/studio/web', '🌐', 'Làm Website'],
    ['/products/admin', '🛡️', 'Quản trị Studio'],
    ['/studio/admin', '🛡️', 'Quản trị Studio'],
    ['/products/bridge', '🌉', 'Studio Bridge'],
    ['/studio/bridge', '🌉', 'Studio Bridge'],
    ['/products/openmotion', '🎞️', 'OpenMotion'],
    ['/studio/openmotion', '🎞️', 'OpenMotion'],
    ['/products', '🚀', 'Sản phẩm'],
    ['/studio', '🚀', 'Sản phẩm'],
    ['/memory', '🧠', 'Bộ nhớ AI'],
    ['/chat', '💬', 'Chat AI'],
    ['/audit', '🩺', 'Kiểm chứng AI'],
    ['/api-pool', '🔑', 'Kho API'],
    ['/aipool', '🔑', 'Kho API'],
    ['/ai', '🧠', 'AI Swarm'],
    ['/models', '🧪', 'Test Model'],
    ['/workflow', '🔀', 'Workflow'],
    ['/daily', '📅', 'Daily Task'],
    ['/worklog', '📋', 'Log việc'],
    ['/watchdog', '🐕', 'Watchdog'],
    ['/terminal', '💻', 'Terminal'],
    ['/explorer', '🗂️', 'Duyệt File'],
    ['/hub', '🛰️', 'Hub'],
    ['/help', '🙋', 'Hỗ trợ'],
    ['/security', '⚙️', 'Bảo mật'],
    ['/vms', '🖥️', 'Máy ảo'],
    ['/alliance', '🤝', 'Liên minh'],
    ['/cloud', '☁️', 'Cloud/NAS'],
    ['/bridge', '📦', 'Gửi File'],
    ['/customize', '🎨', 'Tùy biến'],
    ['/guide', '📖', 'Hướng dẫn'],
    ['/feedback', '📢', 'Góp ý']
  ];

  const QUERY_TAB_META_MAP = {
    'tab-memory': { icon: '🧠', label: 'Bộ nhớ AI' },
    'tab-audit': { icon: '🩺', label: 'Kiểm chứng AI' },
    'tab-aipool': { icon: '🔑', label: 'Kho API' },
    'tab-ai': { icon: '🧠', label: 'AI Swarm' },
    'tab-model-lab': { icon: '🧪', label: 'Test Model' },
    'tab-workflow': { icon: '🔀', label: 'Workflow' },
    'tab-daily-tasks': { icon: '📅', label: 'Daily Task' },
    'tab-worklog': { icon: '📋', label: 'Log việc' },
    'tab-watchdog': { icon: '🐕', label: 'Watchdog' },
    'tab-terminal': { icon: '💻', label: 'Terminal' },
    'tab-explorer': { icon: '🗂️', label: 'Duyệt File' },
    'tab-ecosystem': { icon: '🛰️', label: 'Hub' },
    'tab-security': { icon: '⚙️', label: 'Bảo mật' },
    'tab-vms': { icon: '🖥️', label: 'Máy ảo' },
    'tab-alliance': { icon: '🤝', label: 'Liên minh' },
    'tab-cloud': { icon: '☁️', label: 'Cloud/NAS' },
    'tab-bridge': { icon: '📦', label: 'Gửi File' },
    'tab-customize': { icon: '🎨', label: 'Tùy biến' },
    'tab-guide': { icon: '📖', label: 'Hướng dẫn' },
    'tab-control': { icon: '🏠', label: 'Trang chủ' }
  };

  function detectTabMetaForPath(rawPath, rawSearch = '') {
    const rawStr = String(rawPath || '/');
    const qIdx = rawStr.indexOf('?');
    const pathPart = qIdx >= 0 ? rawStr.slice(0, qIdx) : rawStr;
    const searchPart = rawSearch || (qIdx >= 0 ? rawStr.slice(qIdx) : '');
    const p = (pathPart.replace(/^\/\d+(?=\/|$)/, '').replace(/\/+$/, '') || '/').toLowerCase();
    for (const [prefix, icon, label] of ROUTE_META_MAP) {
      if (p === prefix || p.startsWith(`${prefix}/`)) return { icon, label };
    }
    if (searchPart) {
      try {
        const sp = new URLSearchParams(searchPart.startsWith('?') ? searchPart : `?${searchPart}`);
        const t = sp.get('tab') || '';
        if (QUERY_TAB_META_MAP[t]) return QUERY_TAB_META_MAP[t];
      } catch {}
    }
    return { icon: '🏠', label: 'Trang chủ' };
  }

  function detectCurrentTabMeta() {
    return detectTabMetaForPath(window.location.pathname || '/', window.location.search || '');
  }

  function syncMainTabMeta(overridePathOrMeta) {
    if (!barEl) return;
    const mainBtn = barEl.querySelector('.tl-ws-tab[data-ws-id="main"]');
    if (!mainBtn) return;
    let meta;
    let pathTitle = window.location.pathname + (window.location.search || '');
    if (overridePathOrMeta && typeof overridePathOrMeta === 'object' && overridePathOrMeta.label) {
      meta = { icon: overridePathOrMeta.icon || '📄', label: overridePathOrMeta.label };
      if (overridePathOrMeta.path) pathTitle = overridePathOrMeta.path;
    } else if (typeof overridePathOrMeta === 'string' && overridePathOrMeta) {
      meta = detectTabMetaForPath(overridePathOrMeta);
      pathTitle = overridePathOrMeta;
    } else {
      meta = detectCurrentTabMeta();
    }
    const ic = mainBtn.querySelector('.tl-ws-tab-ic');
    const lbl = mainBtn.querySelector('.tl-ws-tab-lbl');
    if (ic) ic.textContent = meta.icon;
    if (lbl) lbl.textContent = meta.label;
    mainBtn.dataset.wsUrl = stripEmbedUrl(pathTitle);
    mainBtn.dataset.wsLabel = meta.label;
    mainBtn.dataset.wsIcon = meta.icon;
    mainBtn.title = `Trang hiện tại (${pathTitle}) — Kéo ra ngoài để tách cửa sổ`;
  }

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
      const goHomeFlag = new URLSearchParams(window.location.search || '').get('go_home') === '1';
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.tabs)) {
          const loaded = {
            tabs: parsed.tabs.filter((t) => t && t.id && t.id !== 'main' && t.url).slice(0, 8),
            activeId: goHomeFlag ? 'main' : (parsed.activeId || 'main'),
            splitId: goHomeFlag ? '' : (parsed.splitId || '')
          };
          if (goHomeFlag) {
            try {
              sessionStorage.setItem(STORAGE_KEY, JSON.stringify(loaded));
              const u = new URL(window.location.href);
              u.searchParams.delete('go_home');
              window.history.replaceState({}, '', u.pathname + u.search + u.hash);
            } catch {}
          }
          return loaded;
        }
      }
      if (goHomeFlag) {
        try {
          const u = new URL(window.location.href);
          u.searchParams.delete('go_home');
          window.history.replaceState({}, '', u.pathname + u.search + u.hash);
        } catch {}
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
  let dockEl = null;
  let isDocked = false;

  function esc(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function syncTabFromIframe(tab, iframe) {
    if (!tab || !iframe) return;
    try {
      const loc = iframe.contentWindow?.location;
      if (!loc || loc.origin !== window.location.origin) return;
      const cleanPath = stripEmbedUrl(`${loc.pathname}${loc.search || ''}${loc.hash || ''}`);
      const meta = detectTabMetaForPath(loc.pathname);
      if (tab.url === cleanPath && tab.label === meta.label && tab.icon === meta.icon) return;
      tab.url = cleanPath;
      tab.label = meta.label;
      tab.icon = meta.icon;
      const tabNode = barEl?.querySelector(`.tl-ws-tab[data-ws-id="${tab.id}"]`);
      if (tabNode) {
        const ic = tabNode.querySelector('.tl-ws-tab-ic');
        const lbl = tabNode.querySelector('.tl-ws-tab-lbl');
        const mainBtn = tabNode.querySelector('.tl-ws-tab-main');
        if (ic) ic.textContent = meta.icon;
        if (lbl) lbl.textContent = meta.label;
        if (mainBtn) mainBtn.title = cleanPath;
        tabNode.dataset.wsUrl = cleanPath;
        tabNode.dataset.wsLabel = meta.label;
        tabNode.dataset.wsIcon = meta.icon;
      }
      saveState();
    } catch {}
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
    iframe.addEventListener('load', () => syncTabFromIframe(tab, iframe));
    wrap.appendChild(iframe);
    hostEl.appendChild(wrap);
    frameEls.set(tab.id, wrap);
    return wrap;
  }

  function isLoginScreenVisible() {
    const shell = document.getElementById('web-shell');
    if (shell && shell.classList.contains('hidden')) return true;
    const loginView = document.getElementById('login-view');
    if (loginView && !loginView.classList.contains('hidden') && !shell) return true;
    return false;
  }

  function syncDockedOffsets() {
    if (!isDocked || !barEl) return;
    const hide = isLoginScreenVisible();
    document.body?.classList.toggle('tl-ws-docked', !hide);
    if (hide) return;
    const rect = barEl.getBoundingClientRect();
    const fallback = 82;
    const bottom = rect && rect.bottom > 0 ? Math.max(0, Math.round(rect.bottom)) : fallback;
    document.documentElement.style.setProperty('--tl-ws-host-top', `${bottom}px`);
  }

  function syncBarVisibility() {
    if (!barEl) return;
    const hide = isLoginScreenVisible();
    barEl.classList.toggle('hidden', hide);
    document.body?.classList.toggle('tl-has-ws-tabs', !hide);
    syncDockedOffsets();
    if (hide && hostEl) {
      hostEl.classList.add('hidden');
      document.documentElement.classList.remove('tl-ws-split-left');
    }
  }

  function renderTabs() {
    if (!barEl || !hostEl) return;
    const validIds = new Set(['main', ...state.tabs.map((t) => t.id)]);
    if (!validIds.has(state.activeId)) state.activeId = 'main';
    if (state.splitId && (!validIds.has(state.splitId) || state.splitId === state.activeId)) {
      state.splitId = '';
    }

    const mainMeta = detectCurrentTabMeta();
    const mainCleanUrl = stripEmbedUrl(`${window.location.pathname || '/'}${window.location.search || ''}`);
    const tabsHtml = [
      `<button type="button" class="tl-ws-tab ${state.activeId === 'main' ? 'active' : ''} ${state.splitId === 'main' ? 'is-split' : ''}" draggable="true" data-detach-kind="ws-top-tab" data-ws-id="main" data-ws-url="${esc(mainCleanUrl)}" data-ws-label="${esc(mainMeta.label)}" data-ws-icon="${esc(mainMeta.icon)}" title="Trang hiện tại (${esc(window.location.pathname)}) — Kéo ra ngoài để tách cửa sổ">
        <span class="tl-ws-tab-ic">${esc(mainMeta.icon)}</span><span class="tl-ws-tab-lbl">${esc(mainMeta.label)}</span>
      </button>`,
      ...state.tabs.map((t) => {
        const isAct = state.activeId === t.id;
        const isSplit = state.splitId === t.id;
        const cleanUrl = stripEmbedUrl(t.url);
        return `<div class="tl-ws-tab ${isAct ? 'active' : ''} ${isSplit ? 'is-split' : ''}" draggable="true" data-detach-kind="ws-top-tab" data-ws-id="${esc(t.id)}" data-ws-url="${esc(cleanUrl)}" data-ws-label="${esc(t.label || 'Tab')}" data-ws-icon="${esc(t.icon || '📄')}">
          <button type="button" class="tl-ws-tab-main" data-ws-activate="${esc(t.id)}" title="${esc(cleanUrl)} — Kéo ra ngoài để tách cửa sổ">
            <span class="tl-ws-tab-ic">${esc(t.icon || '📄')}</span>
            <span class="tl-ws-tab-lbl">${esc(t.label || 'Tab')}</span>
          </button>
          <button type="button" class="tl-ws-tab-x" data-ws-reload="${esc(t.id)}" title="Tải lại tab này">↻</button>
          <button type="button" class="tl-ws-tab-x" data-ws-popout="${esc(t.id)}" title="Tách ra cửa sổ riêng">↗</button>
          <button type="button" class="tl-ws-tab-x" data-ws-close="${esc(t.id)}" title="Đóng tab">×</button>
        </div>`;
      }),
      `<button type="button" class="tl-ws-plus-btn" id="tl-ws-btn-plus" title="Mở tab mới (Trang chủ) — Ctrl+Alt+T">＋</button>`
    ].join('');

    const splitActive = Boolean(state.splitId);
    barEl.innerHTML = `
      <div class="tl-ws-tab-strip">${tabsHtml}</div>
      <div class="tl-ws-actions">
        <button type="button" class="tl-ws-btn" id="tl-ws-btn-cmd" title="Tìm nhanh mọi chức năng (Ctrl+K)">⌘K<span class="lbl-hide-sm"> Tìm</span></button>
        <button type="button" class="tl-ws-btn ${splitActive ? 'active' : ''}" id="tl-ws-btn-split" title="Chia đôi màn hình 2 tab cạnh nhau" ${state.tabs.length === 0 ? 'disabled' : ''}>◫<span class="lbl-hide-sm"> Chia đôi</span></button>
        ${state.tabs.length > 0 ? '<button type="button" class="tl-ws-btn" id="tl-ws-btn-reset" title="Đóng toàn bộ tab phụ & quay về màn hình chính">↺<span class="lbl-hide-sm"> Đóng tab phụ</span></button>' : ''}
      </div>
    `;

    for (const tab of state.tabs) ensureFrame(tab);
    syncBarVisibility();

    const hideAll = isLoginScreenVisible();
    const splitOn = Boolean(state.splitId) && !hideAll;
    const includesMain = state.activeId === 'main' || state.splitId === 'main';

    hostEl.classList.remove('tl-ws-split-right', 'tl-ws-split-dual');
    document.documentElement.classList.toggle('tl-ws-split-left', splitOn && includesMain);

    if (hideAll) {
      hostEl.classList.add('hidden');
    } else if (splitOn) {
      hostEl.classList.remove('hidden');
      if (includesMain) {
        hostEl.classList.add('tl-ws-split-right');
        const rightId = state.activeId === 'main' ? state.splitId : state.activeId;
        for (const [id, wrap] of frameEls.entries()) {
          wrap.classList.toggle('hidden', id !== rightId);
        }
      } else {
        hostEl.classList.add('tl-ws-split-dual');
        for (const [id, wrap] of frameEls.entries()) {
          wrap.classList.toggle('hidden', id !== state.activeId && id !== state.splitId);
        }
      }
    } else if (state.activeId === 'main') {
      hostEl.classList.add('hidden');
    } else {
      hostEl.classList.remove('hidden');
      for (const [id, wrap] of frameEls.entries()) {
        wrap.classList.toggle('hidden', id !== state.activeId);
      }
    }

    barEl.querySelectorAll('[data-ws-id="main"]').forEach((el) => {
      el.addEventListener('click', () => activateTab('main'));
    });
    barEl.querySelectorAll('[data-ws-activate]').forEach((el) => {
      el.addEventListener('click', () => activateTab(el.dataset.wsActivate));
    });
    barEl.querySelectorAll('[data-ws-reload]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const wrap = frameEls.get(el.dataset.wsReload);
        const iframe = wrap?.querySelector('iframe');
        if (iframe) iframe.src = iframe.src;
      });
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
        const live = getLiveTabInfo(el.dataset.wsPopout);
        const t = state.tabs.find((x) => x.id === el.dataset.wsPopout);
        if (!live && !t) return;
        const cleanUrl = live?.url || stripEmbedUrl(t.url);
        const label = live?.label || t?.label || 'Tab';
        const icon = live?.icon || t?.icon || '📄';
        if (window.TunLinkDetachTabs && typeof window.TunLinkDetachTabs.detachTab === 'function') {
          let detachedUrl = `${window.location.origin}${cleanUrl}`;
          try {
            const u = new URL(cleanUrl, window.location.origin);
            u.searchParams.set('detached', '1');
            detachedUrl = u.toString();
          } catch {}
          window.TunLinkDetachTabs.detachTab({
            kind: 'ws-top-tab',
            wsId: el.dataset.wsPopout,
            url: detachedUrl,
            cleanUrl,
            label,
            icon,
            title: `${label} — TunLink`,
            closeable: true
          }, { screenX: e.screenX, screenY: e.screenY });
        } else {
          window.open(cleanUrl, '_blank', 'noopener');
        }
      });
    });
    barEl.querySelector('#tl-ws-btn-cmd')?.addEventListener('click', () => window.TunLinkCommandPalette?.open?.());
    barEl.querySelector('#tl-ws-btn-plus')?.addEventListener('click', () => openTab('/', 'Trang chủ', '🏠'));
    barEl.querySelector('#tl-ws-btn-split')?.addEventListener('click', toggleSplit);
    barEl.querySelector('#tl-ws-btn-reset')?.addEventListener('click', resetTabs);

    syncBarVisibility();
    saveState();
    if (window.TunLinkDetachTabs && typeof window.TunLinkDetachTabs.bindContainer === 'function') {
      window.TunLinkDetachTabs.bindContainer(barEl);
    }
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

  function reorderTab(fromId, toId) {
    if (!fromId || !toId || fromId === toId || fromId === 'main' || toId === 'main') return false;
    const fromIdx = state.tabs.findIndex((t) => t.id === fromId);
    const toIdx = state.tabs.findIndex((t) => t.id === toId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return false;
    const [moved] = state.tabs.splice(fromIdx, 1);
    state.tabs.splice(toIdx, 0, moved);
    renderTabs();
    return true;
  }

  function promoteAfterMainDetached() {
    if (state.tabs.length === 0) return false;
    const next = state.tabs.shift();
    const el = frameEls.get(next.id);
    if (el) el.remove();
    frameEls.delete(next.id);
    state.activeId = 'main';
    state.splitId = '';
    saveState();
    window.location.href = stripEmbedUrl(next.url);
    return true;
  }

  function getTabById(id) {
    return state.tabs.find((t) => t.id === id) || null;
  }

  function getLiveTabInfo(id) {
    if (id === 'main') {
      const mainMeta = detectCurrentTabMeta();
      const url = stripEmbedUrl(`${window.location.pathname || '/'}${window.location.search || ''}${window.location.hash || ''}`);
      return { id: 'main', url, label: mainMeta.label, icon: mainMeta.icon };
    }
    const tab = state.tabs.find((t) => t.id === id);
    if (!tab) return null;
    const wrap = frameEls.get(tab.id);
    const iframe = wrap?.querySelector('iframe');
    if (iframe) {
      syncTabFromIframe(tab, iframe);
    }
    return {
      id: tab.id,
      url: stripEmbedUrl(tab.url),
      label: tab.label || 'Tab',
      icon: tab.icon || '📄'
    };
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
        <strong>＋ Mở màn hình mới trong TunLink</strong>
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
    if (!document.body) return;
    injectStyles();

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

    dockEl = document.getElementById('ws-tabbar-dock');
    isDocked = Boolean(dockEl);
    if (isDocked) {
      dockEl.appendChild(barEl);
    } else {
      document.body.appendChild(barEl);
    }
    document.body.appendChild(launcherEl);
    document.body.appendChild(hostEl);

    if (isDocked) {
      window.addEventListener('resize', () => syncDockedOffsets());
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => syncDockedOffsets());
        ro.observe(dockEl);
        const siteHdr = document.querySelector('.site-header');
        if (siteHdr) ro.observe(siteHdr);
      }
    }

    // Watch #web-shell visibility on index.html so login screen hides tab bar cleanly
    const webShell = document.getElementById('web-shell');
    if (webShell && typeof MutationObserver === 'function') {
      const obs = new MutationObserver(() => renderTabs());
      obs.observe(webShell, { attributes: true, attributeFilter: ['class'] });
    }

    // Update Tab 1 label immediately whenever SPA switches routes/views
    const wrapHistory = (fnName) => {
      const orig = window.history?.[fnName];
      if (typeof orig !== 'function' || orig.__tlWrapped) return;
      const wrapped = function (...args) {
        const ret = orig.apply(this, args);
        try { syncMainTabMeta(); } catch {}
        return ret;
      };
      wrapped.__tlWrapped = true;
      window.history[fnName] = wrapped;
    };
    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', () => { syncMainTabMeta(); renderTabs(); });
    window.addEventListener('hashchange', () => syncMainTabMeta());
    window.addEventListener('message', (ev) => {
      if (ev.origin !== window.location.origin) return;
      const d = ev.data;
      if (!d || d.type !== 'tunlink-route-change') return;
      for (const tab of state.tabs) {
        const wrap = frameEls.get(tab.id);
        const iframe = wrap?.querySelector('iframe');
        if (iframe && iframe.contentWindow === ev.source) {
          const meta = d.label ? { icon: d.icon || '📄', label: d.label } : detectTabMetaForPath(d.path || '/');
          tab.url = stripEmbedUrl(d.path || tab.url);
          tab.label = meta.label;
          tab.icon = meta.icon;
          const tabNode = barEl?.querySelector(`.tl-ws-tab[data-ws-id="${tab.id}"]`);
          if (tabNode) {
            const ic = tabNode.querySelector('.tl-ws-tab-ic');
            const lbl = tabNode.querySelector('.tl-ws-tab-lbl');
            if (ic) ic.textContent = meta.icon;
            if (lbl) lbl.textContent = meta.label;
            tabNode.dataset.wsUrl = tab.url;
            tabNode.dataset.wsLabel = meta.label;
            tabNode.dataset.wsIcon = meta.icon;
          }
          saveState();
          break;
        }
      }
    });
    document.getElementById('workspace-tabs')?.addEventListener('click', () => {
      setTimeout(() => syncMainTabMeta(), 40);
    });

    // Middle-click / Ctrl+Click on sidebar links opens inside a new in-app tab
    document.getElementById('workspace-tabs')?.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const a = e.target?.closest?.('a.tab-btn[href]');
      if (!a) return;
      e.preventDefault();
      openTab(a.getAttribute('href'), a.textContent.replace('↗', '').trim().slice(0, 22), a.querySelector('.nav-ic')?.textContent || '📄');
    });
    document.getElementById('workspace-tabs')?.addEventListener('click', (e) => {
      if (!(e.ctrlKey || e.metaKey || e.shiftKey)) return;
      const a = e.target?.closest?.('a.tab-btn[href]');
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      openTab(a.getAttribute('href'), a.textContent.replace('↗', '').trim().slice(0, 22), a.querySelector('.nav-ic')?.textContent || '📄');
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

    document.addEventListener('click', (e) => {
      if (!launcherEl || launcherEl.classList.contains('hidden')) return;
      if (launcherEl.contains(e.target)) return;
      if (e.target?.closest?.('#tl-ws-btn-plus, #tl-ws-btn-new')) return;
      hideLauncher();
    });

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.altKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        openTab('/', 'Trang chủ', '🏠');
      } else if (e.key === 'Escape' && launcherEl && !launcherEl.classList.contains('hidden')) {
        hideLauncher();
      }
    });

    setInterval(() => {
      if (document.hidden) return;
      for (const tab of state.tabs) {
        const wrap = frameEls.get(tab.id);
        const iframe = wrap?.querySelector('iframe');
        if (iframe && wrap && !wrap.classList.contains('hidden')) {
          syncTabFromIframe(tab, iframe);
        }
      }
    }, 1200);

    renderTabs();
  }

  function goHome() {
    state.activeId = 'main';
    state.splitId = '';
    hideLauncher();
    renderTabs();
    saveState();
  }

  window.TunLinkWorkspaceTabs = {
    openTab,
    closeTab,
    activateTab,
    reorderTab,
    promoteAfterMainDetached,
    getTabById,
    getLiveTabInfo,
    stripEmbedUrl,
    toggleSplit,
    resetTabs,
    goHome,
    syncCurrentRoute: syncMainTabMeta,
    detectTabMetaForPath,
    toggleLauncher: () => openTab('/', 'Trang chủ', '🏠'),
    getState: () => ({ ...state, tabs: [...state.tabs] })
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
