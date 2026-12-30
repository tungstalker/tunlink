(() => {
  'use strict';

  if (window.__TUNLINK_FAILSAFE_INIT__) return;
  window.__TUNLINK_FAILSAFE_INIT__ = true;

  const IS_EMBED = (() => {
    try {
      return new URLSearchParams(window.location.search || '').get('embed') === '1' || window.self !== window.top;
    } catch {
      return true;
    }
  })();
  if (IS_EMBED) {
    document.documentElement.classList.add('tl-embed-mode');
    document.documentElement.style.setProperty('--tl-topbar-h', '0px');
    if (!document.getElementById('tl-embed-hide-fs')) {
      const st = document.createElement('style');
      st.id = 'tl-embed-hide-fs';
      st.textContent = 'html.tl-embed-mode #tunlink-failsafe-topbar,html.tl-embed-mode #failsafe-bar,html.tl-embed-mode .failsafe-bar{display:none!important;}html.tl-embed-mode body{padding-top:0!important;}';
      (document.head || document.documentElement)?.appendChild(st);
    }
    const existing = document.getElementById('tunlink-failsafe-topbar');
    if (existing) existing.style.display = 'none';
    window.TunLinkFailsafeBar = {
      triggerUpdate: () => {},
      goHome: () => {},
      setStatus: () => {},
      syncBarVisibility: () => false
    };
    return;
  }

  const BAR_ID = 'tunlink-failsafe-topbar';
  const STYLE_ID = 'tunlink-failsafe-bar-style';
  const CRASH_ID = 'tl-fs-crash-banner';
  const BAR_HEIGHT_PX = 38;
  const MOBILE_BAR_HEIGHT_PX = 32;

  function getTargetBarHeightPx() {
    try {
      if (window.matchMedia && window.matchMedia('(max-width: 600px)').matches) {
        return MOBILE_BAR_HEIGHT_PX;
      }
    } catch {}
    return BAR_HEIGHT_PX;
  }

  function hasNativeDesktopTopBar() {
    try {
      return Boolean(
        window.__TUNLINK_DESKTOP_NATIVE_TOPBAR__ ||
        (window.__TUNLINK_DESKTOP__ && window.__TUNLINK_DESKTOP__.hasNativeTopBar)
      );
    } catch {
      return false;
    }
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${BAR_ID} {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: ${BAR_HEIGHT_PX}px;
        z-index: 2147483000;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 0 12px;
        background: rgba(9, 13, 24, 0.96);
        color: #f8fafc;
        border-bottom: 1px solid rgba(56, 189, 248, 0.28);
        overflow: visible;
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 12.5px;
        box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
      }
      html[data-theme="light"] #${BAR_ID} {
        background: rgba(248, 250, 252, 0.96);
        color: #0f172a;
        border-bottom: 1px solid rgba(15, 23, 42, 0.14);
        box-shadow: 0 2px 10px rgba(15, 23, 42, 0.08);
      }
      #${BAR_ID} .tl-fs-left,
      #${BAR_ID} .tl-fs-right {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      #${BAR_ID} .tl-fs-right {
        margin-left: auto;
        flex-shrink: 0;
        overflow: visible;
      }
      #${BAR_ID} .tl-fs-profile-switcher {
        position: relative;
        display: inline-flex;
        align-items: center;
      }
      #${BAR_ID} .profile-switcher-btn {
        height: 26px;
        padding: 0 9px;
        font-size: 12px;
        max-width: 210px;
        white-space: nowrap;
      }
      #${BAR_ID} .swarm-switcher-menu {
        top: calc(100% + 6px);
        right: 0;
        z-index: 2147483050;
      }
      #${BAR_ID} .tl-fs-btn {
        display: inline-flex !important;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 10px;
        border-radius: 7px;
        font-family: inherit;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        text-decoration: none;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        border: 1px solid rgba(148, 163, 184, 0.32);
        transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
      }
      #${BAR_ID} .tl-fs-btn:disabled {
        opacity: 0.65;
        cursor: wait;
      }
      html.tl-native-topbar #${BAR_ID} { display: none !important; }
      html.tl-unified-header #${BAR_ID} { display: none !important; }
      html.tl-desktop-app #btn-check-update,
      html.tl-native-topbar #btn-check-update { display: none !important; }
      #${BAR_ID} .tl-fs-btn-back {
        background: rgba(148, 163, 184, 0.16);
        color: #f8fafc !important;
        border-color: rgba(148, 163, 184, 0.38);
      }
      #${BAR_ID} .tl-fs-btn-back:hover {
        background: rgba(148, 163, 184, 0.3);
      }
      #${BAR_ID} .tl-fs-btn-home {
        background: rgba(37, 99, 235, 0.24);
        color: #bfdbfe !important;
        border-color: rgba(59, 130, 246, 0.55);
      }
      #${BAR_ID} .tl-fs-btn-home:hover {
        background: rgba(37, 99, 235, 0.38);
      }
      #${BAR_ID} .tl-fs-btn-update {
        background: rgba(16, 185, 129, 0.22);
        color: #a7f3d0 !important;
        border-color: rgba(16, 185, 129, 0.52);
      }
      #${BAR_ID} .tl-fs-btn-update:hover {
        background: rgba(16, 185, 129, 0.36);
      }
      #${BAR_ID} .tl-fs-btn-reload {
        background: rgba(148, 163, 184, 0.14);
        color: #e2e8f0 !important;
        padding: 0 8px;
      }
      #${BAR_ID} .tl-fs-btn-reload:hover {
        background: rgba(148, 163, 184, 0.26);
      }
      html[data-theme="light"] #${BAR_ID} .tl-fs-btn-home {
        background: rgba(37, 99, 235, 0.12);
        color: #1d4ed8 !important;
        border-color: rgba(37, 99, 235, 0.38);
      }
      html[data-theme="light"] #${BAR_ID} .tl-fs-btn-update {
        background: rgba(5, 150, 105, 0.12);
        color: #047857 !important;
        border-color: rgba(5, 150, 105, 0.38);
      }
      html[data-theme="light"] #${BAR_ID} .tl-fs-btn-reload {
        background: rgba(15, 23, 42, 0.06);
        color: #334155 !important;
        border-color: rgba(15, 23, 42, 0.18);
      }
      #${BAR_ID} .tl-fs-status {
        color: #94a3b8;
        font-size: 11.5px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 44vw;
      }
      html[data-theme="light"] #${BAR_ID} .tl-fs-status {
        color: #475569;
      }
      #${BAR_ID} .tl-fs-ver {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(59, 130, 246, 0.16);
        color: #93c5fd;
        white-space: nowrap;
      }
      html[data-theme="light"] #${BAR_ID} .tl-fs-ver {
        background: rgba(37, 99, 235, 0.1);
        color: #1d4ed8;
      }
      #${CRASH_ID} {
        position: fixed;
        top: ${BAR_HEIGHT_PX + 8}px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147482999;
        width: min(680px, calc(100vw - 24px));
        background: rgba(127, 29, 29, 0.96);
        color: #fef2f2;
        border: 1px solid rgba(248, 113, 113, 0.65);
        border-radius: 12px;
        padding: 12px 14px;
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55);
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 13px;
        line-height: 1.45;
      }
      #${CRASH_ID}.hidden { display: none !important; }
      @media (max-width: 600px) {
        #${BAR_ID} { height: ${MOBILE_BAR_HEIGHT_PX}px !important; padding: 0 8px; gap: 5px; }
        #${BAR_ID} .tl-fs-btn { height: 24px; padding: 0 7px; font-size: 11px; }
        #${BAR_ID} .tl-fs-ver { font-size: 10.5px; padding: 1px 6px; }
        #${BAR_ID} .tl-fs-status { display: none; }
      }
    `;
    (document.head || document.documentElement)?.appendChild(style);
  }

  function ensureBarElement() {
    let bar = document.getElementById(BAR_ID);
    if (!bar) {
      bar = document.createElement('nav');
      bar.id = BAR_ID;
      bar.className = 'tl-failsafe-topbar';
      bar.setAttribute('aria-label', 'Thanh điều hướng nhanh & Cập nhật');
      bar.innerHTML = `
        <div class="tl-fs-left">
          <button type="button" id="tl-fs-back-btn" class="tl-fs-btn tl-fs-btn-back" title="Quay lại trang trước">← <span>Quay lại</span></button>
          <a id="tl-fs-home-btn" class="tl-fs-btn tl-fs-btn-home" href="/">🏠 <span>Quay về trang chủ</span></a>
          <button type="button" id="tl-fs-update-btn" class="tl-fs-btn tl-fs-btn-update">🔄 <span>Cập nhật</span></button>
          <span id="tl-fs-status" class="tl-fs-status"></span>
        </div>
        <div class="tl-fs-right">
          <span id="tl-fs-ver" class="tl-fs-ver"></span>
          <button type="button" id="tl-fs-reload-btn" class="tl-fs-btn tl-fs-btn-reload" title="Tải lại trang">↻</button>
        </div>
      `;
      const host = document.body || document.documentElement;
      if (host) host.insertBefore(bar, host.firstChild);
    }
    return bar;
  }

  function syncBarVisibility() {
    const bar = document.getElementById(BAR_ID);
    const native = hasNativeDesktopTopBar();
    if (native) {
      document.documentElement.classList.add('tl-native-topbar', 'tl-desktop-app');
    }
    const unified = document.documentElement.classList.contains('tl-unified-header');
    const h = getTargetBarHeightPx();
    const effectiveH = (native || unified) ? 0 : h;
    document.documentElement.style.setProperty('--tl-topbar-h', `${effectiveH}px`);
    if (bar) {
      bar.style.height = `${h}px`;
      bar.style.display = (native || unified) ? 'none' : 'flex';
    }
    return !(native || unified);
  }

  function setStatus(text) {
    const el = document.getElementById('tl-fs-status');
    if (el) el.textContent = text ? String(text) : '';
  }

  function setVersion(ver) {
    const el = document.getElementById('tl-fs-ver');
    if (el && ver) {
      const clean = String(ver).replace(/^v/i, '').trim();
      if (clean) el.textContent = `v${clean}`;
    }
  }

  function notifyToastIfAvailable(msg) {
    try {
      if (typeof window.showToast === 'function') {
        window.showToast(msg);
      }
    } catch {}
  }

  function goBack(ev) {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    try {
      if (window.history.length > 1) {
        window.history.back();
        return;
      }
    } catch {}
    goHome(ev);
  }

  function goHome(ev) {
    try {
      try {
        const ws = window.TunLinkWorkspaceTabs;
        if (ws) {
          if (typeof ws.goHome === 'function') {
            ws.goHome();
          } else {
            const st = ws.getState?.();
            if (st?.splitId) ws.toggleSplit?.();
            if (st?.activeId && st.activeId !== 'main') ws.activateTab?.('main');
          }
        }
      } catch {}
      const webShell = document.getElementById('web-shell');
      const onDashboard = Boolean(webShell && !webShell.classList.contains('hidden') && typeof window.switchWorkspaceTab === 'function');
      if (onDashboard) {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        if (typeof window.selectMachineSlot === 'function') window.selectMachineSlot(null);
        if (typeof window.closeHomeMachineControl === 'function') window.closeHomeMachineControl();
        window.switchWorkspaceTab('tab-control');
        try {
          document.querySelectorAll('.mob-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.mobView === 'tab-control'));
        } catch {}
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      if (window.__TUNLINK_DESKTOP__ && typeof window.__TUNLINK_DESKTOP__.navigatePath === 'function') {
        window.__TUNLINK_DESKTOP__.navigatePath('/?go_home=1');
        return;
      }
      window.location.assign('/?go_home=1');
    } catch {
      window.location.assign('/?go_home=1');
    }
  }

  async function postUpdateEndpoint(url) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ apply: true })
    });
    let data = {};
    try {
      const text = await res.text();
      if (text) data = JSON.parse(text);
    } catch { /* safeReadJson fallback – keep empty object */ }
    return { res, data };
  }

  function fallbackPollAndReload() {
    setTimeout(async () => {
      for (let i = 0; i < 20; i++) {
        try {
          const r = await fetch(`/api/health?_=${Date.now()}`, { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json().catch(() => null);
            if (j && j.status === 'ok' && j.updaterStatus !== 'restarting') {
              window.location.reload();
              return;
            }
          }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      window.location.reload();
    }, 5000);
  }

  let updateBusy = false;
  async function triggerUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    const btn = document.getElementById('tl-fs-update-btn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ <span>Đang kiểm tra...</span>';
    }
    setStatus('Đang kiểm tra cập nhật...');

    try {
      const slotMatch = String(window.location.pathname || '').match(/^\/(\d+)(?:\/|$)/);
      const slotPrefix = slotMatch ? `/${slotMatch[1]}` : '';
      let result = null;
      if (slotPrefix) {
        try {
          const attempt = await postUpdateEndpoint(`${slotPrefix}/api/update/check`);
          if (attempt.res.ok) {
            result = attempt;
          }
        } catch {}
      }
      if (!result) {
        result = await postUpdateEndpoint('/api/update/check');
      }

      const data = result?.data || {};
      if (data.restarting) {
        const msg = data.message || 'TunLink đang cập nhật & khởi động lại...';
        setStatus(`🚀 ${msg}`);
        notifyToastIfAvailable(`🚀 ${msg}`);
        if (window.TunLinkSafeReload && typeof window.TunLinkSafeReload.beginUpdateReload === 'function') {
          window.TunLinkSafeReload.beginUpdateReload({
            reason: 'failsafe-update',
            minDelayMs: 6500,
            expectedBootChange: true,
            message: `🚀 ${msg}`
          });
        } else {
          fallbackPollAndReload();
        }
      } else if (data.deferred) {
        const msg = `⏳ ${data.message || 'Đang hoãn cập nhật khi AI bận'}`;
        setStatus(msg);
        notifyToastIfAvailable(msg);
      } else if (data.error || ['error', 'dirty', 'unsupported'].includes(data.state?.status)) {
        const msg = `⚠️ ${data.error || data.state?.lastError || 'Không thể cập nhật'}`;
        setStatus(msg);
        notifyToastIfAvailable(msg);
      } else if (!result.res.ok) {
        throw new Error(`HTTP ${result.res.status}`);
      } else {
        const ver = data.latestVersion || data.currentVersion || data.version || '';
        setVersion(ver);
        const msg = `✅ Bản mới nhất${ver ? ` (v${String(ver).replace(/^v/i, '')})` : ''}`;
        setStatus(msg);
        notifyToastIfAvailable(msg);
      }
    } catch (err) {
      if (window.__TUNLINK_DESKTOP__ && typeof window.__TUNLINK_DESKTOP__.checkUpdateNow === 'function') {
        try {
          window.__TUNLINK_DESKTOP__.checkUpdateNow();
          setStatus('🔄 Đã gửi lệnh cập nhật tới TunLink Desktop...');
          return;
        } catch {}
      }
      const msg = `⚠️ Lỗi cập nhật: ${err?.message || 'Không kết nối được server'}`;
      setStatus(msg);
      notifyToastIfAvailable(msg);
    } finally {
      updateBusy = false;
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '🔄 <span>Cập nhật</span>';
      }
    }
  }

  function showCrashBanner(reasonText) {
    if (hasNativeDesktopTopBar()) return;
    let box = document.getElementById(CRASH_ID);
    if (!box) {
      box = document.createElement('div');
      box.id = CRASH_ID;
      box.setAttribute('role', 'alert');
      box.innerHTML = `
        <strong>⚠️ Phát hiện lỗi hiển thị giao diện</strong>
        <div id="tl-fs-crash-reason" style="margin-top:4px;font-size:12px;opacity:0.92;"></div>
        <div style="margin-top:6px;font-size:12px;">
          Hãy bấm <strong>🔄 Cập nhật</strong>, <strong>🏠 Quay về trang chủ</strong> hoặc <strong>↻</strong> ở thanh trên cùng để khôi phục.
        </div>
      `;
      (document.body || document.documentElement)?.appendChild(box);
    }
    const rEl = document.getElementById('tl-fs-crash-reason');
    if (rEl && reasonText) rEl.textContent = String(reasonText).slice(0, 260);
    box.classList.remove('hidden');
  }

  let fatalUiError = '';
  window.addEventListener('error', (ev) => {
    const msg = ev?.message || ev?.error?.message || '';
    if (msg && !fatalUiError) fatalUiError = msg;
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const msg = ev?.reason?.message || (typeof ev?.reason === 'string' ? ev.reason : '');
    if (msg && !fatalUiError) fatalUiError = msg;
  });

  function checkAppShellBoot() {
    const webShell = document.getElementById('web-shell');
    const loginGate = document.getElementById('web-login-gate');
    const chatView = document.getElementById('chat-view');
    const chatLogin = document.getElementById('login-view');

    if (webShell && loginGate) {
      if (webShell.classList.contains('hidden') && loginGate.classList.contains('hidden')) {
        showCrashBanner(fatalUiError || 'Trang chính chưa khởi tạo sau 3 giây.');
      }
      return;
    }
    if (chatView && chatLogin) {
      if (chatView.classList.contains('hidden') && chatLogin.classList.contains('hidden')) {
        showCrashBanner(fatalUiError || 'Trang Chat AI chưa khởi tạo sau 3 giây.');
      }
    }
  }

  async function refreshHealthMeta() {
    try {
      const res = await fetch(`/api/health?_=${Date.now()}`, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (data?.version) setVersion(data.version);
      if (window.TunLinkSafeReload && typeof window.TunLinkSafeReload.notifyServerState === 'function' && data) {
        window.TunLinkSafeReload.notifyServerState(data);
      }
    } catch {}
  }

  function wireBarControls() {
    ensureStyles();
    ensureBarElement();
    syncBarVisibility();

    const backBtn = document.getElementById('tl-fs-back-btn');
    if (backBtn && !backBtn.dataset.tlWired) {
      backBtn.dataset.tlWired = '1';
      backBtn.addEventListener('click', goBack);
    }

    const homeBtn = document.getElementById('tl-fs-home-btn');
    if (homeBtn && !homeBtn.dataset.tlWired) {
      homeBtn.dataset.tlWired = '1';
      homeBtn.addEventListener('click', goHome);
    }

    const updBtn = document.getElementById('tl-fs-update-btn');
    if (updBtn && !updBtn.dataset.tlWired) {
      updBtn.dataset.tlWired = '1';
      updBtn.addEventListener('click', triggerUpdate);
    }

    const relBtn = document.getElementById('tl-fs-reload-btn');
    if (relBtn && !relBtn.dataset.tlWired) {
      relBtn.dataset.tlWired = '1';
      relBtn.addEventListener('click', () => window.location.reload());
    }
  }

  window.TunLinkFailsafeBar = {
    triggerUpdate,
    goHome,
    setStatus,
    syncBarVisibility
  };

  wireBarControls();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireBarControls);
  }
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(syncBarVisibility, 80);
  });
  setTimeout(syncBarVisibility, 50);
  setTimeout(syncBarVisibility, 600);
  refreshHealthMeta();
  setTimeout(checkAppShellBoot, 3000);
})();
