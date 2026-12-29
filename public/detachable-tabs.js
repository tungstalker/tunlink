(function () {
  'use strict';

  const MIME_TYPE = 'application/x-tunlink-tab';
  const CHANNEL_NAME = 'tunlink-tabs-v1';
  const WINDOW_ID = `tlw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const TEAROFF_THRESHOLD_PX = 36;

  let isDetachedWindow = false;
  try {
    isDetachedWindow = new URLSearchParams(window.location.search || '').get('detached') === '1';
    if (isDetachedWindow) {
      document.body?.classList.add('tl-detached-window');
    }
  } catch {}

  const dockedTransfers = new Set();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
  if (channel) {
    channel.addEventListener('message', (ev) => {
      const msg = ev?.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'tab_docked' && msg.fromWindowId === WINDOW_ID && msg.transferId) {
        dockedTransfers.add(msg.transferId);
      }
    });
  }

  let dragState = null; // { desc, transferId, sourceRect }
  let hintEl = null;
  let ctxMenuEl = null;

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

  function extractTabDescriptor(el) {
    if (!el) return null;
    const origin = window.location.origin;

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
        title: `🖥️ ${name} — TunLink`,
        url: `${origin}${buildSlotPrefix()}/vms?${q.toString()}`,
        closeable: true
      };
    }

    if (el.matches?.('.vm-ws-tab[data-detach-kind="vm-manage"]')) {
      return {
        kind: 'vm-manage',
        tabDomId: 'tab-vms',
        title: '📋 Quản lý Máy ảo — TunLink',
        url: `${origin}${buildSlotPrefix()}/vms?detached=1`,
        closeable: isDetachedWindow
      };
    }

    if (el.matches?.('#workspace-tabs .tab-btn[data-tab]')) {
      const tabDomId = el.dataset.tab || '';
      const slug = el.dataset.slug || '';
      const rawHref = el.getAttribute('href') || (slug ? `/${slug}` : '/');
      let targetUrl = `${origin}${rawHref}`;
      try {
        const u = new URL(rawHref, origin);
        u.searchParams.set('detached', '1');
        if (el.dataset.subview) u.searchParams.set('subview', el.dataset.subview);
        targetUrl = u.toString();
      } catch {}
      const label = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 48) || 'TunLink';
      return {
        kind: 'workspace-tab',
        tabDomId,
        slug,
        title: `${label} — TunLink`,
        url: targetUrl,
        closeable: isDetachedWindow || tabDomId !== 'tab-control'
      };
    }

    return null;
  }

  function closeTab(desc) {
    if (!desc) return;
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

    if (desc.kind === 'vm-remote' || (desc.kind === 'workspace-tab' && desc.tabDomId !== 'tab-control')) {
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

  function handleDockedDrop(payload) {
    if (!payload || payload.fromWindowId === WINDOW_ID) return;
    if (payload.kind === 'vm-remote' && payload.hostNodeId && payload.name) {
      window.switchWorkspaceTab?.('tab-vms', { pushHistory: true });
      setTimeout(() => {
        window.TunLinkVms?.openRemote(payload.hostNodeId, payload.name, payload.engine || 'docker', payload.scaleMode || 'scale');
      }, 30);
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
    const el = target?.closest?.('.vm-ws-tab[data-detach-kind], .tab-btn[data-tab]');
    if (!el || (container && !container.contains(el))) return null;
    return el;
  }

  function bindContainer(container) {
    if (!container || container.dataset.tlDetachBound === '1') return;
    container.dataset.tlDetachBound = '1';

    container.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
      btn.setAttribute('draggable', 'true');
    });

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
      if (types.includes(MIME_TYPE)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        container.classList.add('vm-tabbar-drop-active');
      }
    });

    container.addEventListener('dragleave', (e) => {
      if (!container.contains(e.relatedTarget)) {
        container.classList.remove('vm-tabbar-drop-active');
      }
    });

    container.addEventListener('drop', (e) => {
      container.classList.remove('vm-tabbar-drop-active');
      let raw = '';
      try { raw = e.dataTransfer?.getData(MIME_TYPE) || ''; } catch {}
      if (!raw) return;
      e.preventDefault();
      try {
        const payload = JSON.parse(raw);
        if (payload?.fromWindowId && payload.fromWindowId !== WINDOW_ID) {
          handleDockedDrop(payload);
        }
      } catch {}
    });

    container.addEventListener('dragend', (e) => {
      container.classList.remove('vm-tabbar-drop-active');
      showTearoffHint(false);
      if (!dragState) return;
      const { desc, transferId, sourceRect } = dragState;
      const cx = e.clientX;
      const cy = e.clientY;
      const sx = e.screenX;
      const sy = e.screenY;
      dragState = null;

      setTimeout(() => {
        if (dockedTransfers.has(transferId)) {
          closeTab(desc);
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
    if (isDetachedWindow) {
      document.body?.classList.add('tl-detached-window');
    }
    const sidebarTabs = document.getElementById('workspace-tabs');
    if (sidebarTabs) bindContainer(sidebarTabs);
    const vmTabs = document.getElementById('vms-workspace-tabs');
    if (vmTabs) bindContainer(vmTabs);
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
