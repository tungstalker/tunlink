(function () {
  'use strict';

  if (window.__TUNLINK_DETACH_TABS_INIT__) return;
  window.__TUNLINK_DETACH_TABS_INIT__ = true;

  const CHANNEL_NAME = 'tunlink-tabs-v1';
  const WINDOW_ID = `tlw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const DRAG_ACTIVATE_PX = 8;
  const TEAROFF_THRESHOLD_PX = 32;

  let isDetachedWindow = false;
  try {
    isDetachedWindow = new URLSearchParams(window.location.search || '').get('detached') === '1';
  } catch {}

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
      return;
    }
    const toast = document.createElement('div');
    toast.className = 'tl-tab-toast';
    toast.textContent = msg;
    document.body?.appendChild(toast);
    setTimeout(() => toast.remove(), 4200);
  }

  function injectStyles() {
    if (document.getElementById('tl-detach-tabs-style')) return;
    const st = document.createElement('style');
    st.id = 'tl-detach-tabs-style';
    st.textContent = `
      body.tl-detached-window .left-sidebar { display: none !important; }
      body.tl-detached-window .main-grid { grid-template-columns: minmax(0, 1fr) !important; }
      .tl-ws-tab, .vm-ws-tab { user-select: none; -webkit-user-select: none; touch-action: none; }
      .vm-tabbar-drop-active {
        outline: 2px dashed #38bdf8 !important;
        outline-offset: 2px !important;
        background: rgba(56, 189, 248, 0.14) !important;
      }
      .tl-ws-tab.is-drag-over {
        box-shadow: inset 3px 0 0 #38bdf8 !important;
      }
      .tl-tab-drag-shield {
        position: fixed;
        inset: 0;
        z-index: 2147483500;
        cursor: grabbing;
        background: transparent;
        user-select: none;
        -webkit-user-select: none;
      }
      .tl-tab-drag-ghost {
        position: fixed;
        z-index: 2147483600;
        pointer-events: none;
        padding: 6px 12px;
        border-radius: 9px;
        border: 1px solid #38bdf8;
        background: rgba(15, 23, 42, 0.96);
        color: #f8fafc;
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 12.5px;
        font-weight: 600;
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
        white-space: nowrap;
        transform: translate(-24px, -16px);
      }
      .tl-tab-drag-ghost.is-tearoff {
        border-color: #38bdf8;
        box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.35), 0 12px 30px rgba(0, 0, 0, 0.55);
        color: #bae6fd;
      }
      .tl-tab-drag-ghost.is-dock-target {
        border-color: #34d399;
        box-shadow: 0 0 0 2px rgba(52, 211, 153, 0.4), 0 12px 30px rgba(0, 0, 0, 0.55);
        color: #a7f3d0;
      }
      .tl-tab-toast {
        position: fixed;
        bottom: 18px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483601;
        padding: 9px 14px;
        border-radius: 10px;
        border: 1px solid rgba(251, 191, 36, 0.55);
        background: rgba(15, 23, 42, 0.96);
        color: #fde68a;
        font-size: 13px;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.5);
      }
      .tl-tab-ctx-menu {
        position: fixed;
        z-index: 2147483550;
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
    `;
    (document.head || document.documentElement)?.appendChild(st);
  }

  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  let drag = null; // { desc, sourceContainer, sourceRect, startX, startY, pointerId, active, shieldEl, ghostEl }
  let activeRemoteTarget = '';
  let lastHoverBroadcastMs = 0;
  let suppressClickUntil = 0;
  let ctxMenuEl = null;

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
    let usedDesktopIpc = false;
    if (window.__TUNLINK_DESKTOP__ && typeof window.__TUNLINK_DESKTOP__.openDetachedWindow === 'function') {
      usedDesktopIpc = true;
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

    if (!opened && !usedDesktopIpc) {
      const winName = `tunlink_tab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const popup = window.open(desc.url, winName, `width=${width},height=${height},left=${left},top=${top}`);
      if (!popup) {
        if (window.__TUNLINK_DESKTOP__?.isDesktop) {
          notify('⚠️ Hãy khởi động lại app TunLink Desktop để nạp tính năng tách cửa sổ mới.');
        } else {
          notify('⚠️ Trình duyệt đang chặn cửa sổ bật lên (Popup). Hãy bấm "Cho phép popup" trên thanh địa chỉ rồi kéo lại.');
        }
        return false;
      }
      opened = true;
      try { popup.focus?.(); } catch {}
    }

    if (!opened) {
      notify('⚠️ Không mở được cửa sổ TunLink mới.');
      return false;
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

  function isInsideRect(rect, x, y, pad = 0) {
    return Boolean(
      rect &&
      x >= rect.left - pad &&
      x <= rect.right + pad &&
      y >= rect.top - pad &&
      y <= rect.bottom + pad
    );
  }

  function isOutsideRect(rect, clientX, clientY, margin = TEAROFF_THRESHOLD_PX) {
    if (!rect) return false;
    if (clientX <= 0 || clientY <= 0 || clientX >= window.innerWidth || clientY >= window.innerHeight) {
      return true;
    }
    return !isInsideRect(rect, clientX, clientY, margin);
  }

  function clearDropHighlights() {
    document.querySelectorAll('.vm-tabbar-drop-active').forEach((el) => el.classList.remove('vm-tabbar-drop-active'));
    document.querySelectorAll('.tl-ws-tab.is-drag-over').forEach((el) => el.classList.remove('is-drag-over'));
  }

  function cleanupDrag() {
    clearDropHighlights();
    if (drag?.shieldEl) {
      try { drag.shieldEl.releasePointerCapture?.(drag.pointerId); } catch {}
      drag.shieldEl.remove();
    }
    if (drag?.ghostEl) drag.ghostEl.remove();
    drag = null;
    activeRemoteTarget = '';
  }

  function findTopBarHit(clientX, clientY) {
    const topBar = document.getElementById('tl-ws-tabbar');
    if (!topBar || topBar.classList.contains('hidden')) return null;
    const rect = topBar.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (!isInsideRect(rect, clientX, clientY, 6)) return null;
    let targetWsId = '';
    topBar.querySelectorAll('.tl-ws-tab[data-ws-id]').forEach((tabEl) => {
      const tr = tabEl.getBoundingClientRect();
      if (isInsideRect(tr, clientX, clientY, 4)) {
        targetWsId = tabEl.dataset.wsId || '';
      }
    });
    return { topBar, targetWsId };
  }

  function dockIncomingTab(desc) {
    if (!desc) return;
    if (desc.kind === 'vm-remote' && desc.hostNodeId && desc.name) {
      window.switchWorkspaceTab?.('tab-vms', { pushHistory: true });
      setTimeout(() => {
        window.TunLinkVms?.openRemote(desc.hostNodeId, desc.name, desc.engine || 'docker', desc.scaleMode || 'scale');
      }, 30);
    } else if (desc.cleanUrl && window.TunLinkWorkspaceTabs?.openTab) {
      window.TunLinkWorkspaceTabs.openTab(desc.cleanUrl, desc.label || 'Tab', desc.icon || '📄');
    } else if (desc.tabDomId) {
      window.switchWorkspaceTab?.(desc.tabDomId, { pushHistory: true });
    }
    try { window.focus?.(); } catch {}
  }

  // Cross-window hover & dock handshake over BroadcastChannel
  if (channel) {
    channel.addEventListener('message', (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'tab_drag_hover' && msg.fromWindowId !== WINDOW_ID) {
        const hit =
          msg.screenX >= window.screenX &&
          msg.screenX <= window.screenX + window.outerWidth &&
          msg.screenY >= window.screenY &&
          msg.screenY <= window.screenY + 140;
        const topBar = document.getElementById('tl-ws-tabbar');
        if (topBar) topBar.classList.toggle('vm-tabbar-drop-active', Boolean(hit));
        channel.postMessage({
          type: 'tab_drag_target',
          forWindowId: msg.fromWindowId,
          targetWindowId: WINDOW_ID,
          active: Boolean(hit)
        });
      } else if (msg.type === 'tab_drag_end' && msg.fromWindowId !== WINDOW_ID) {
        clearDropHighlights();
      } else if (msg.type === 'tab_drag_target' && msg.forWindowId === WINDOW_ID) {
        if (msg.active) activeRemoteTarget = msg.targetWindowId;
        else if (activeRemoteTarget === msg.targetWindowId) activeRemoteTarget = '';
      } else if (msg.type === 'tab_dock_commit' && msg.targetWindowId === WINDOW_ID) {
        clearDropHighlights();
        dockIncomingTab(msg.desc);
      }
    });
  }

  function onPointerMove(e) {
    if (!drag) return;
    drag.lastClientX = e.clientX;
    drag.lastClientY = e.clientY;
    drag.lastScreenX = e.screenX;
    drag.lastScreenY = e.screenY;
    if (!drag.active) {
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (dist < DRAG_ACTIVATE_PX) return;
      drag.active = true;
      closeContextMenu();

      const shield = document.createElement('div');
      shield.className = 'tl-tab-drag-shield';
      document.body.appendChild(shield);
      try { shield.setPointerCapture?.(drag.pointerId); } catch {}
      drag.shieldEl = shield;

      const ghost = document.createElement('div');
      ghost.className = 'tl-tab-drag-ghost';
      ghost.textContent = `${drag.desc.icon || '📄'} ${drag.desc.label || 'Tab'}`;
      document.body.appendChild(ghost);
      drag.ghostEl = ghost;
    }

    if (drag.ghostEl) {
      drag.ghostEl.style.left = `${e.clientX}px`;
      drag.ghostEl.style.top = `${e.clientY}px`;
    }

    clearDropHighlights();
    const topHit = findTopBarHit(e.clientX, e.clientY);
    if (topHit) {
      topHit.topBar.classList.add('vm-tabbar-drop-active');
      if (drag.desc.kind === 'ws-top-tab' && topHit.targetWsId && topHit.targetWsId !== drag.desc.wsId) {
        const overEl = topHit.topBar.querySelector(`.tl-ws-tab[data-ws-id="${CSS.escape(topHit.targetWsId)}"]`);
        if (overEl) overEl.classList.add('is-drag-over');
      }
    }

    const now = Date.now();
    if (channel && now - lastHoverBroadcastMs > 50) {
      lastHoverBroadcastMs = now;
      try {
        channel.postMessage({
          type: 'tab_drag_hover',
          fromWindowId: WINDOW_ID,
          screenX: e.screenX,
          screenY: e.screenY
        });
      } catch {}
    }

    const outside = isOutsideRect(drag.sourceRect, e.clientX, e.clientY, TEAROFF_THRESHOLD_PX);
    if (drag.ghostEl) {
      drag.ghostEl.classList.toggle('is-dock-target', Boolean(activeRemoteTarget));
      drag.ghostEl.classList.toggle('is-tearoff', Boolean(outside && !topHit && !activeRemoteTarget));
      if (activeRemoteTarget) {
        drag.ghostEl.textContent = `🧲 Gộp "${drag.desc.label || 'Tab'}" vào cửa sổ TunLink kia`;
      } else if (outside && !topHit) {
        drag.ghostEl.textContent = `🪟 Thả ra để mở cửa sổ "${drag.desc.label || 'Tab'}" mới`;
      } else {
        drag.ghostEl.textContent = `${drag.desc.icon || '📄'} ${drag.desc.label || 'Tab'}`;
      }
    }
  }

  function onPointerUp(e) {
    if (!drag) return;
    if (!drag.active) {
      drag = null;
      return;
    }

    suppressClickUntil = Date.now() + 300;
    const { desc, sourceRect, lastClientX, lastClientY, lastScreenX, lastScreenY } = drag;
    const remoteTarget = activeRemoteTarget;
    const cx = (e.clientX === 0 && e.clientY === 0 && Number.isFinite(lastClientX)) ? lastClientX : e.clientX;
    const cy = (e.clientX === 0 && e.clientY === 0 && Number.isFinite(lastClientY)) ? lastClientY : e.clientY;
    const sx = (e.screenX === 0 && e.screenY === 0 && Number.isFinite(lastScreenX)) ? lastScreenX : e.screenX;
    const sy = (e.screenX === 0 && e.screenY === 0 && Number.isFinite(lastScreenY)) ? lastScreenY : e.screenY;

    const topHit = findTopBarHit(cx, cy);
    cleanupDrag();

    if (channel) {
      try { channel.postMessage({ type: 'tab_drag_end', fromWindowId: WINDOW_ID }); } catch {}
    }

    // 1. Dropped onto THIS window's top workspace tab bar
    if (topHit) {
      if (desc.kind === 'ws-top-tab' && topHit.targetWsId && topHit.targetWsId !== desc.wsId) {
        window.TunLinkWorkspaceTabs?.reorderTab?.(desc.wsId, topHit.targetWsId);
        return;
      }
      if (desc.kind === 'workspace-tab' && desc.cleanUrl) {
        window.TunLinkWorkspaceTabs?.openTab?.(desc.cleanUrl, desc.label || 'Tab', desc.icon || '📄');
        return;
      }
      return;
    }

    // 2. Dropped onto another open TunLink window's tab bar
    if (remoteTarget && channel) {
      try {
        channel.postMessage({
          type: 'tab_dock_commit',
          targetWindowId: remoteTarget,
          fromWindowId: WINDOW_ID,
          desc
        });
      } catch {}
      closeTab(desc);
      return;
    }

    // 3. Dropped outside source tab bar or outside window -> synchronous tear-off!
    if (isOutsideRect(sourceRect, cx, cy, TEAROFF_THRESHOLD_PX)) {
      detachTab(desc, { screenX: sx, screenY: sy });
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

  function bindContainer(container) {
    if (!container || container.dataset.tlDetachBound === '1') return;
    container.dataset.tlDetachBound = '1';

    // Suppress conflicting native HTML5 link drag inside tab bars
    container.addEventListener('dragstart', (e) => {
      if (findTabElement(e.target, container)) {
        e.preventDefault();
      }
    });

    container.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target?.closest?.('.tl-ws-tab-x, .vm-ws-tab-close, .tl-ws-pop-tab, .tl-ws-plus-btn, .tl-ws-btn')) return;
      const tabEl = findTabElement(e.target, container);
      if (!tabEl) return;
      const desc = extractTabDescriptor(tabEl);
      if (!desc) return;
      drag = {
        desc,
        sourceContainer: container,
        sourceRect: container.getBoundingClientRect(),
        startX: e.clientX,
        startY: e.clientY,
        lastClientX: e.clientX,
        lastClientY: e.clientY,
        lastScreenX: e.screenX,
        lastScreenY: e.screenY,
        pointerId: e.pointerId,
        active: false,
        shieldEl: null,
        ghostEl: null
      };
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

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', () => {
    if (drag) {
      cleanupDrag();
      if (channel) {
        try { channel.postMessage({ type: 'tab_drag_end', fromWindowId: WINDOW_ID }); } catch {}
      }
    }
  });

  document.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeContextMenu();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeContextMenu();
      if (drag) {
        cleanupDrag();
        if (channel) {
          try { channel.postMessage({ type: 'tab_drag_end', fromWindowId: WINDOW_ID }); } catch {}
        }
      }
    }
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
