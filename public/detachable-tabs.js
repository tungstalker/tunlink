(function () {
  'use strict';

  if (window.__TUNLINK_DETACH_TABS_INIT__) return;
  window.__TUNLINK_DETACH_TABS_INIT__ = true;

  const MIME_TYPE = 'application/x-tunlink-tab';
  const CHANNEL_NAME = 'tunlink-tabs-v1';
  const WINDOW_ID = `tlw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const TEAROFF_THRESHOLD_PX = 36;

  let isDetachedWindow = false;
  try {
    isDetachedWindow = new URLSearchParams(window.location.search || '').get('detached') === '1';
  } catch {}

  function injectStyles() {
    if (document.getElementById('tl-detach-tabs-style')) return;
    const st = document.createElement('style');
    st.id = 'tl-detach-tabs-style';
    st.textContent = `
      body.tl-detached-window .left-sidebar { display: none !important; }
      body.tl-detached-window .main-grid { grid-template-columns: minmax(0, 1fr) !important; }
      .vm-tabbar-drop-active {
        outline: 2px dashed #38bdf8 !important;
        outline-offset: 2px !important;
        background: rgba(56, 189, 248, 0.14) !important;
      }
      .tl-ws-tab.is-drag-over {
        box-shadow: inset 3px 0 0 #38bdf8 !important;
      }
      .tl-tab-ctx-menu {
        position: fixed;
        z-index: 9800;
        min-width: 210px;
        padding: 5px;
        border-radius: 10px;
        border: 1px solid rgba(148, 163, 184, 0.3);
        background: #0f172a;
        box-shadow: 0 16px 38px rgba(0, 0, 0, 0.55);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .tl-tab-ctx-item {
        width: 100%;
        text-align: left;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: #e2e8f0;
        padding: 7px 10px;
        font-size: 0.82rem;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .tl-tab-ctx-item:hover {
        background: rgba(56, 189, 248, 0.18);
        color: #f8fafc;
      }
      .tl-tab-ctx-item.is-danger:hover {
        background: rgba(239, 68, 68, 0.22);
        color: #fca5a5;
      }
      .tl-tab-tearoff-hint {
        position: fixed;
        top: 14px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 9700;
        padding: 7px 14px;
        border-radius: 999px;
        border: 1px solid #38bdf8;
        background: rgba(15, 23, 42, 0.94);
        color: #bae6fd;
        font-size: 0.8rem;
        font-weight: 600;
        pointer-events: none;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      }
    `;
    (document.head || document.documentElement)?.appendChild(st);
  }

  const sameWindowHandled = new Set();
  const remoteDockedTransfers = new Set();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  let dragState = null; // { desc, transferId, sourceRect, sourceContainer }
  let hintEl = null;
  let ctxMenuEl = null;

  if (channel) {
    channel.addEventListener('message', (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'tab_docked' && msg.fromWindowId === WINDOW_ID && msg.transferId) {
        remoteDockedTransfers.add(msg.transferId);
        if (dragState && dragState.transferId === msg.transferId) {
          closeTab(dragState.desc);
        }
      }
    });
  }

  function showTearoffHint(show, text = '🪟 Thả chuột để tách tab ra cửa sổ riêng') {
    if (!show) {
      if (hintEl) hintEl.remove();
      hintEl = null;
      return;
    }
    if (!hintEl) {
      hintEl = document.createElement('div');
      hintEl.className = 'tl-tab-tearoff-hint';
      document.body.appendChild(hintEl);
    }
    hintEl.textContent = text;
  }

  function closeContextMenu() {
    if (ctxMenuEl) {
      ctxMenuEl.remove();
      ctxMenuEl = null;
    }
  }

  function buildSlotPrefix() {
    const m = String(window.location.pathname || '').match(/^\/(\d+)(?:\/|$)/);
    return m ? `/${m[1]}` : '';
  }

  function toCleanRelativeUrl(rawUrl) {
    try {
      const u = new URL(rawUrl || '/', window.location.origin);
      u.searchParams.delete('embed');
      u.searchParams.delete('detached');
      const qs = u.searchParams.toString();
      return `${u.pathname}${qs ? `?${qs}` : ''}${u.hash || ''}`;
    } catch {
      return String(rawUrl || '/');
    }
  }

  function toDetachedFullUrl(rawUrl) {
    try {
      const u = new URL(rawUrl || '/', window.location.origin);
      u.searchParams.delete('embed');
      u.searchParams.set('detached', '1');
      return u.toString();
    } catch {
      const base = `${window.location.origin}${rawUrl || '/'}`;
      return base.includes('?') ? `${base}&detached=1` : `${base}?detached=1`;
    }
  }

  function extractTabDescriptor(el) {
    if (!el) return null;
    const origin = window.location.origin;

    // 1. Global Top Workspace Tab Bar (#tl-ws-tabbar .tl-ws-tab)
    if (el.matches?.('.tl-ws-tab[data-detach-kind="ws-top-tab"], .tl-ws-tab[data-ws-id]')) {
      const wsId = el.dataset.wsId || '';
      const rawUrl = el.dataset.wsUrl || `${window.location.pathname}${window.location.search || ''}`;
      const cleanUrl = toCleanRelativeUrl(rawUrl);
      const label = (el.dataset.wsLabel || el.querySelector('.tl-ws-tab-lbl')?.textContent || 'TunLink').trim().slice(0, 48);
      const icon = (el.dataset.wsIcon || el.querySelector('.tl-ws-tab-ic')?.textContent || '📄').trim().slice(0, 4);
      const hasMoreTabs = Boolean(window.TunLinkWorkspaceTabs?.getState?.()?.tabs?.length > 0);
      return {
        kind: 'ws-top-tab',
        wsId,
        cleanUrl,
        label,
        icon,
        title: `${label} — TunLink`,
        url: toDetachedFullUrl(cleanUrl),
        canOpenInTopBar: false,
        closeable: wsId !== 'main' || isDetachedWindow || hasMoreTabs
      };
    }

    // 2. VM Remote Tab (#vms-workspace-tabs)
    if (el.matches?.('.vm-ws-tab[data-detach-kind="vm-remote"]')) {
      const tabId = el.dataset.detachId || '';
      const hostNodeId = el.dataset.detachHost || '';
      const name = el.dataset.detachName || 'VM';
      const engine = el.dataset.detachEngine || 'docker';
      const scaleMode = el.dataset.detachScale || 'scale';
      const q = new URLSearchParams({
        detached: '1',
        openRemoteHost: hostNodeId,
        openRemoteVm: name,
        openRemoteEngine: engine,
        scale: scaleMode
      });
      return {
        kind: 'vm-remote',
        tabId,
        hostNodeId,
        name,
        engine,
        scaleMode,
        cleanUrl: `${buildSlotPrefix()}/vms?openRemoteHost=${encodeURIComponent(hostNodeId)}&openRemoteVm=${encodeURIComponent(name)}&openRemoteEngine=${encodeURIComponent(engine)}&scale=${encodeURIComponent(scaleMode)}`,
        label: name,
        icon: '🖥️',
        title: `🖥️ ${name} — TunLink`,
        url: `${origin}${buildSlotPrefix()}/vms?${q.toString()}`,
        closeable: true
      };
    }

    // 3. VM Management Tab
    if (el.matches?.('.vm-ws-tab[data-detach-kind="vm-manage"]')) {
      const cleanUrl = `${buildSlotPrefix()}/vms`;
      return {
        kind: 'vm-manage',
        tabDomId: 'tab-vms',
        cleanUrl,
        label: 'Quản lý Máy ảo',
        icon: '📋',
        title: '📋 Quản lý Máy ảo — TunLink',
        url: toDetachedFullUrl(cleanUrl),
        canOpenInTopBar: true,
        closeable: isDetachedWindow
      };
    }

    // 4. ALL Sidebar Tabs & Links (including /chat, /products, /help, /hub, /download & custom plugin tabs)
    if (el.matches?.('#workspace-tabs a.tab-btn[href], #workspace-tabs .tab-btn[data-tab], #custom-sidebar-tabs-wrap .custom-tab-btn')) {
      const tabDomId = el.dataset.tab || '';
      const slug = el.dataset.slug || '';
      const rawHref = el.getAttribute('href') || (slug ? `${buildSlotPrefix()}/${slug}` : (buildSlotPrefix() || '/'));
      const cleanUrl = toCleanRelativeUrl(rawHref);
      const icon = (el.querySelector('.nav-ic')?.textContent || '📄').trim().slice(0, 4);
      const rawLabel = (el.textContent || '').replace('↗', '').trim().replace(/\s+/g, ' ');
      const label = rawLabel.replace(icon, '').trim().slice(0, 36) || rawLabel.slice(0, 36) || 'TunLink';
      return {
        kind: 'workspace-tab',
        tabDomId,
        slug,
        cleanUrl,
        label,
        icon,
        title: `${label} — TunLink`,
        url: toDetachedFullUrl(rawHref),
        canOpenInTopBar: true,
        closeable: isDetachedWindow || (Boolean(tabDomId) && tabDomId !== 'tab-control')
      };
    }

    return null;
  }

  function closeTab(desc) {
    if (!desc) return;
    if (desc.kind === 'ws-top-tab') {
      if (desc.wsId && desc.wsId !== 'main' && window.TunLinkWorkspaceTabs?.closeTab) {
        window.TunLinkWorkspaceTabs.closeTab(desc.wsId);
        return;
      }
      if (desc.wsId === 'main') {
        if (window.TunLinkWorkspaceTabs?.promoteAfterMainDetached?.()) {
          return;
        }
        if (isDetachedWindow) {
          try { window.close(); } catch {}
        }
      }
      return;
    }
    if (desc.kind === 'vm-remote' && desc.tabId && window.TunLinkVms?.closeRemoteTab) {
      window.TunLinkVms.closeRemoteTab(desc.tabId);
      if (isDetachedWindow && !document.querySelector('.vm-ws-tab[data-detach-kind="vm-remote"]')) {
        try { window.close(); } catch {}
      }
      return;
    }
    if (isDetachedWindow) {
      try { window.close(); } catch {}
      return;
    }
    if (desc.kind === 'workspace-tab' && desc.tabDomId && desc.tabDomId !== 'tab-control') {
      const activePane = document.getElementById(desc.tabDomId);
      if (activePane && !activePane.classList.contains('hidden')) {
        window.switchWorkspaceTab?.('tab-control', { pushHistory: true });
      }
    }
  }

  function detachTab(desc, coords = {}) {
    if (!desc?.url) return false;
    const width = Math.min(1380, Math.max(960, Number(coords.width) || window.innerWidth || 1280));
    const height = Math.min(880, Math.max(660, Number(coords.height) || window.innerHeight || 820));
    const rawX = Number(coords.screenX);
    const rawY = Number(coords.screenY);
    const left = Number.isFinite(rawX) ? Math.max(0, Math.round(rawX - 140)) : Math.max(0, Math.round(window.screenX + 40));
    const top = Number.isFinite(rawY) ? Math.max(0, Math.round(rawY - 24)) : Math.max(0, Math.round(window.screenY + 40));

    let opened = false;
    if (window.__TUNLINK_DESKTOP__ && typeof window.__TUNLINK_DESKTOP__.openDetachedWindow === 'function') {
      try {
        opened = Boolean(window.__TUNLINK_DESKTOP__.openDetachedWindow({
          url: desc.url,
          title: desc.title || 'TunLink',
          x: left,
          y: top,
          width,
          height
        }));
      } catch {
        opened = false;
      }
    }

    if (!opened) {
      const winName = `tunlink_tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      window.open(desc.url, winName, `noopener,width=${width},height=${height},left=${left},top=${top}`);
    }

    if (
      desc.kind === 'vm-remote' ||
      (desc.kind === 'ws-top-tab' && (desc.wsId !== 'main' || window.TunLinkWorkspaceTabs?.getState?.()?.tabs?.length > 0)) ||
      (desc.kind === 'workspace-tab' && desc.tabDomId && desc.tabDomId !== 'tab-control')
    ) {
      closeTab(desc);
    }
    return true;
  }

  function isOutsideRect(rect, clientX, clientY, margin = TEAROFF_THRESHOLD_PX) {
    if (!rect) return false;
    if (clientX <= 0 || clientY <= 0 || clientX >= window.innerWidth || clientY >= window.innerHeight) {
      return true;
    }
    return (
      clientX < rect.left - margin ||
      clientX > rect.right + margin ||
      clientY < rect.top - margin ||
      clientY > rect.bottom + margin
    );
  }

  function handleDropPayload(payload, container, dropTargetEl) {
    if (!payload) return;
    const isTopBar = container?.id === 'tl-ws-tabbar';
    const isVmBar = container?.id === 'vms-workspace-tabs';
    const sameWindow = payload.fromWindowId === WINDOW_ID;

    // 1. Same-window reorder inside #tl-ws-tabbar
    if (sameWindow && isTopBar && payload.kind === 'ws-top-tab') {
      const toTabEl = dropTargetEl?.closest?.('.tl-ws-tab[data-ws-id]');
      const toId = toTabEl?.dataset.wsId || '';
      if (toId && payload.wsId && toId !== payload.wsId) {
        window.TunLinkWorkspaceTabs?.reorderTab?.(payload.wsId, toId);
      }
      return;
    }

    // 2. Same-window drag from sidebar (#workspace-tabs) onto Top Tab Bar (#tl-ws-tabbar)
    if (sameWindow && isTopBar && payload.kind === 'workspace-tab' && payload.cleanUrl) {
      window.TunLinkWorkspaceTabs?.openTab?.(payload.cleanUrl, payload.label || 'Tab', payload.icon || '📄');
      return;
    }

    // 3. Cross-window drop (re-dock from Window A into Window B)
    if (!sameWindow) {
      if ((isVmBar || payload.kind === 'vm-remote') && payload.kind === 'vm-remote' && payload.hostNodeId && payload.name && !isTopBar) {
        window.switchWorkspaceTab?.('tab-vms', { pushHistory: true });
        setTimeout(() => {
          window.TunLinkVms?.openRemote(payload.hostNodeId, payload.name, payload.engine || 'docker', payload.scaleMode || 'scale');
        }, 30);
      } else if (payload.cleanUrl && window.TunLinkWorkspaceTabs?.openTab) {
        window.TunLinkWorkspaceTabs.openTab(payload.cleanUrl, payload.label || 'Tab', payload.icon || '📄');
      } else if (payload.tabDomId) {
        window.switchWorkspaceTab?.(payload.tabDomId, { pushHistory: true });
      }
      if (channel && payload.transferId) {
        try {
          channel.postMessage({
            type: 'tab_docked',
            transferId: payload.transferId,
            fromWindowId: payload.fromWindowId,
            toWindowId: WINDOW_ID
          });
        } catch {}
      }
    }
  }

  function openContextMenu(desc, x, y, screenX, screenY) {
    closeContextMenu();
    const menu = document.createElement('div');
    menu.className = 'tl-tab-ctx-menu';
    menu.setAttribute('role', 'menu');

    const btnDetach = document.createElement('button');
    btnDetach.type = 'button';
    btnDetach.className = 'tl-tab-ctx-item';
    btnDetach.textContent = '🪟 Tách ra cửa sổ riêng';
    btnDetach.addEventListener('click', () => {
      closeContextMenu();
      detachTab(desc, { screenX, screenY });
    });
    menu.appendChild(btnDetach);

    if (desc.canOpenInTopBar && desc.cleanUrl && window.TunLinkWorkspaceTabs?.openTab) {
      const btnNewTab = document.createElement('button');
      btnNewTab.type = 'button';
      btnNewTab.className = 'tl-tab-ctx-item';
      btnNewTab.textContent = '➕ Mở thêm tab mới trong TunLink';
      btnNewTab.addEventListener('click', () => {
        closeContextMenu();
        window.TunLinkWorkspaceTabs.openTab(desc.cleanUrl, desc.label || 'Tab', desc.icon || '📄');
      });
      menu.appendChild(btnNewTab);
    }

    if (desc.closeable) {
      const btnClose = document.createElement('button');
      btnClose.type = 'button';
      btnClose.className = 'tl-tab-ctx-item is-danger';
      btnClose.textContent = '✕ Đóng tab';
      btnClose.addEventListener('click', () => {
        closeContextMenu();
        closeTab(desc);
      });
      menu.appendChild(btnClose);
    }

    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    const clampedX = Math.max(6, Math.min(x, window.innerWidth - r.width - 8));
    const clampedY = Math.max(6, Math.min(y, window.innerHeight - r.height - 8));
    menu.style.left = `${clampedX}px`;
    menu.style.top = `${clampedY}px`;
    ctxMenuEl = menu;
  }

  function findTabElement(target, container) {
    const el = target?.closest?.('.tl-ws-tab[data-ws-id], .vm-ws-tab[data-detach-kind], a.tab-btn[href], .tab-btn[data-tab], .custom-tab-btn');
    if (!el || (container && !container.contains(el))) return null;
    return el;
  }

  function markDraggableItems(container) {
    if (!container) return;
    container.querySelectorAll('.tl-ws-tab[data-ws-id], .vm-ws-tab[data-detach-kind], a.tab-btn[href], .tab-btn[data-tab], .custom-tab-btn').forEach((el) => {
      if (el.getAttribute('draggable') !== 'true') {
        el.setAttribute('draggable', 'true');
      }
    });
  }

  function bindContainer(container) {
    if (!container) return;
    markDraggableItems(container);
    if (container.dataset.tlDetachBound === '1') return;
    container.dataset.tlDetachBound = '1';

    container.addEventListener('dragstart', (e) => {
      const tabEl = findTabElement(e.target, container);
      if (!tabEl) return;
      const desc = extractTabDescriptor(tabEl);
      if (!desc) return;
      const transferId = `tx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const payload = { ...desc, transferId, fromWindowId: WINDOW_ID };
      dragState = {
        desc,
        transferId,
        sourceContainer: container,
        sourceRect: container.getBoundingClientRect()
      };
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(MIME_TYPE, JSON.stringify(payload));
        e.dataTransfer.setData('text/plain', desc.url);
      } catch {}
    });

    container.addEventListener('dragover', (e) => {
      const types = e.dataTransfer?.types ? [...e.dataTransfer.types] : [];
      if (!types.includes(MIME_TYPE)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      container.classList.add('vm-tabbar-drop-active');
      if (container.id === 'tl-ws-tabbar') {
        container.querySelectorAll('.tl-ws-tab.is-drag-over').forEach((x) => x.classList.remove('is-drag-over'));
        const overTab = e.target?.closest?.('.tl-ws-tab[data-ws-id]');
        if (overTab && dragState?.desc?.wsId !== overTab.dataset.wsId) {
          overTab.classList.add('is-drag-over');
        }
      }
    });

    container.addEventListener('dragleave', (e) => {
      if (!container.contains(e.relatedTarget)) {
        container.classList.remove('vm-tabbar-drop-active');
        container.querySelectorAll('.tl-ws-tab.is-drag-over').forEach((x) => x.classList.remove('is-drag-over'));
      }
    });

    container.addEventListener('drop', (e) => {
      container.classList.remove('vm-tabbar-drop-active');
      container.querySelectorAll('.tl-ws-tab.is-drag-over').forEach((x) => x.classList.remove('is-drag-over'));
      let raw = '';
      try { raw = e.dataTransfer?.getData(MIME_TYPE) || ''; } catch {}
      if (!raw) return;
      e.preventDefault();
      try {
        const payload = JSON.parse(raw);
        if (payload?.fromWindowId) {
          if (payload.fromWindowId === WINDOW_ID && dragState) {
            sameWindowHandled.add(payload.transferId);
            handleDropPayload(payload, container, e.target);
            return;
          }
          handleDropPayload(payload, container, e.target);
        }
      } catch {}
    });

    container.addEventListener('dragend', (e) => {
      container.classList.remove('vm-tabbar-drop-active');
      document.querySelectorAll('.tl-ws-tab.is-drag-over').forEach((x) => x.classList.remove('is-drag-over'));
      showTearoffHint(false);
      if (!dragState) return;
      const { desc, transferId, sourceRect } = dragState;
      const cx = e.clientX;
      const cy = e.clientY;
      const sx = e.screenX;
      const sy = e.screenY;
      dragState = null;

      setTimeout(() => {
        if (sameWindowHandled.has(transferId) || remoteDockedTransfers.has(transferId)) {
          return;
        }
        if (isOutsideRect(sourceRect, cx, cy)) {
          detachTab(desc, { screenX: sx, screenY: sy });
        }
      }, 90);
    });

    container.addEventListener('contextmenu', (e) => {
      const tabEl = findTabElement(e.target, container);
      if (!tabEl) return;
      const desc = extractTabDescriptor(tabEl);
      if (!desc) return;
      e.preventDefault();
      openContextMenu(desc, e.clientX, e.clientY, e.screenX, e.screenY);
    });
  }

  document.addEventListener('dragover', (e) => {
    if (!dragState) return;
    const out = isOutsideRect(dragState.sourceRect, e.clientX, e.clientY);
    showTearoffHint(out);
  });

  document.addEventListener('click', (e) => {
    if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeContextMenu();
  });
  window.addEventListener('blur', closeContextMenu);
  window.addEventListener('scroll', closeContextMenu, true);

  function autoBind() {
    injectStyles();
    if (isDetachedWindow) {
      document.body?.classList.add('tl-detached-window');
    }
    ['tl-ws-tabbar', 'workspace-tabs', 'custom-sidebar-tabs-wrap', 'vms-workspace-tabs'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) bindContainer(el);
    });
    const customWrap = document.getElementById('custom-sidebar-tabs-wrap');
    if (customWrap && typeof MutationObserver === 'function') {
      const mo = new MutationObserver(() => markDraggableItems(customWrap));
      mo.observe(customWrap, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', autoBind, { once: true });
  } else {
    autoBind();
  }

  window.TunLinkDetachTabs = {
    bindContainer,
    detachTab,
    closeTab,
    WINDOW_ID
  };
})();
