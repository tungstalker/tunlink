(() => {
  'use strict';

  if (window.TunLinkSafeReload) return;

  const RELOAD_STORAGE_KEY = 'tunlink_reloaded_ver';
  const OVERLAY_ID = 'tunlink-update-reload-overlay';

  let initialVersion = '';
  let initialBootId = '';
  let sawDisconnect = false;
  let activeSession = null;
  let watcherTimer = null;

  function ensureOverlayStyles() {
    if (document.getElementById('tunlink-safe-reload-style')) return;
    const style = document.createElement('style');
    style.id = 'tunlink-safe-reload-style';
    style.textContent = `
      #${OVERLAY_ID} {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 99999;
        max-width: min(420px, calc(100vw - 32px));
        background: rgba(15, 23, 42, 0.94);
        color: #f8fafc;
        border: 1px solid rgba(56, 189, 248, 0.45);
        border-radius: 14px;
        padding: 13px 16px;
        box-shadow: 0 18px 42px rgba(2, 6, 23, 0.55);
        backdrop-filter: blur(12px);
        font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
        font-size: 13px;
        line-height: 1.45;
        display: flex;
        align-items: flex-start;
        gap: 11px;
      }
      #${OVERLAY_ID} .tl-sr-spin {
        width: 18px;
        height: 18px;
        flex: 0 0 18px;
        margin-top: 2px;
        border: 2.5px solid rgba(56, 189, 248, 0.25);
        border-top-color: #38bdf8;
        border-radius: 50%;
        animation: tlSrSpin 0.85s linear infinite;
      }
      #${OVERLAY_ID} .tl-sr-title {
        font-weight: 700;
        color: #e0f2fe;
        margin-bottom: 2px;
      }
      #${OVERLAY_ID} .tl-sr-sub {
        color: #94a3b8;
        font-size: 12px;
      }
      #${OVERLAY_ID} .tl-sr-actions {
        margin-top: 8px;
        display: flex;
        gap: 8px;
        align-items: center;
      }
      #${OVERLAY_ID} .tl-sr-btn {
        background: #2563eb;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
      }
      @keyframes tlSrSpin {
        to { transform: rotate(360deg); }
      }
    `;
    document.head?.appendChild(style);
  }

  function renderOverlay(title, detail, showManualBtn = false) {
    if (!document.body) return;
    ensureOverlayStyles();
    let el = document.getElementById(OVERLAY_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = OVERLAY_ID;
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.innerHTML = `
        <div class="tl-sr-spin"></div>
        <div style="min-width:0;flex:1;">
          <div class="tl-sr-title"></div>
          <div class="tl-sr-sub"></div>
          <div class="tl-sr-actions hidden">
            <button type="button" class="tl-sr-btn">🔄 Tải lại thủ công</button>
          </div>
        </div>
      `;
      const btn = el.querySelector('.tl-sr-btn');
      if (btn) {
        btn.addEventListener('click', () => window.location.reload());
      }
      document.body.appendChild(el);
    }
    const titleEl = el.querySelector('.tl-sr-title');
    const subEl = el.querySelector('.tl-sr-sub');
    const actEl = el.querySelector('.tl-sr-actions');
    if (titleEl) titleEl.textContent = title;
    if (subEl) subEl.textContent = detail;
    if (actEl) actEl.classList.toggle('hidden', !showManualBtn);
  }

  async function probeHealth(fetchImpl = window.fetch.bind(window)) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;
    try {
      const res = await fetchImpl(`/api/health?_=${Date.now()}`, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {})
      });
      if (!res || !res.ok) return { ok: false, status: res?.status || 0 };
      const ctype = String(res.headers?.get?.('content-type') || '').toLowerCase();
      if (ctype && !ctype.includes('application/json') && !ctype.includes('+json')) {
        return { ok: false, status: res.status, reason: 'non-json' };
      }
      const data = await res.json().catch(() => null);
      if (!data || data.app !== 'TunLink' || data.status !== 'ok') {
        return { ok: false, status: res.status, reason: 'invalid-health' };
      }
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || 'network' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function beginUpdateReload(opts = {}) {
    if (activeSession) return activeSession.promise;

    const minDelayMs = Math.max(5000, Math.min(10000, Number(opts.minDelayMs) || 6000));
    const maxWaitMs = Math.max(15000, Number(opts.maxWaitMs) || 90000);
    const pollMs = Math.max(800, Number(opts.pollMs) || 1200);
    const expectedBootChange = opts.expectedBootChange !== false;
    const targetVersion = String(opts.targetVersion || '').trim();
    const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : window.fetch.bind(window);
    const onReload = typeof opts.onReload === 'function' ? opts.onReload : () => window.location.reload();
    const startedAt = Date.now();

    let consecutiveOk = 0;
    let settled = false;

    const session = {
      promise: null,
      cancel() {
        settled = true;
        activeSession = null;
        document.getElementById(OVERLAY_ID)?.remove();
      }
    };
    activeSession = session;

    session.promise = (async () => {
      const baseTitle = opts.message || '🔄 TunLink vừa cập nhật — đang chờ kết nối ổn định...';
      renderOverlay(baseTitle, 'Đang kiểm tra máy chủ & Cloudflare Tunnel trước khi tự làm mới (5–10 giây)...', false);

      while (!settled) {
        await new Promise((r) => setTimeout(r, pollMs));
        if (settled) break;

        const elapsed = Date.now() - startedAt;
        const remainSec = Math.max(0, Math.ceil((minDelayMs - elapsed) / 1000));
        const probe = await probeHealth(fetchImpl);

        if (!probe.ok) {
          consecutiveOk = 0;
          renderOverlay(
            baseTitle,
            `Máy chủ đang khởi động lại (${Math.round(elapsed / 1000)}s) — giữ màn hình tránh lỗi Cloudflare Tunnel...`,
            elapsed >= 20000
          );
          if (elapsed >= maxWaitMs) {
            settled = true;
            activeSession = null;
            onReload({ timedOut: true });
            return { reloaded: true, timedOut: true };
          }
          continue;
        }

        const d = probe.data;
        if (d.updaterStatus === 'restarting' || d.updaterStatus === 'updating') {
          consecutiveOk = 0;
          renderOverlay(
            baseTitle,
            'Đang hoàn tất cập nhật & khởi động lại dịch vụ...',
            elapsed >= 20000
          );
          continue;
        }

        consecutiveOk += 1;
        const bootChanged = Boolean(initialBootId && d.bootId && d.bootId !== initialBootId);
        const versionChanged = Boolean(
          (initialVersion && d.version && d.version !== initialVersion) ||
          (targetVersion && d.version === targetVersion)
        );
        const readyToSwap = !expectedBootChange || bootChanged || versionChanged || elapsed >= 10000;

        if (elapsed >= minDelayMs && consecutiveOk >= 2 && readyToSwap) {
          if (d.version) {
            try { sessionStorage.setItem(RELOAD_STORAGE_KEY, d.version); } catch {}
          }
          renderOverlay('✅ Kết nối đã ổn định!', `Đang tự làm mới giao diện TunLink v${d.version || ''}...`, false);
          await new Promise((r) => setTimeout(r, 250));
          settled = true;
          activeSession = null;
          onReload({ version: d.version, bootId: d.bootId, elapsed });
          return { reloaded: true, version: d.version, bootId: d.bootId, elapsed };
        }

        const waitHint = remainSec > 0
          ? `Đã kết nối lại — tự làm mới sau ~${remainSec} giây để Cloudflare Tunnel ổn định...`
          : 'Đang xác nhận phiên bản mới & Cloudflare Tunnel ổn định...';
        renderOverlay(baseTitle, waitHint, elapsed >= 20000);
      }
      return { reloaded: false };
    })();

    return session.promise;
  }

  function notifyServerState(info = {}) {
    if (!info || typeof info !== 'object') return;
    const ver = String(info.version || '').trim();
    const bootId = String(info.bootId || '').trim();
    const updStatus = String(info.updaterStatus || '').trim();

    if (!initialVersion && ver) initialVersion = ver;
    if (!initialBootId && bootId) initialBootId = bootId;

    if (updStatus === 'restarting') {
      beginUpdateReload({
        reason: 'auto-update-restarting',
        minDelayMs: 6500,
        expectedBootChange: true,
        message: '🔄 TunLink đang tự động cập nhật & khởi động lại...'
      });
      return;
    }

    const verChanged = Boolean(initialVersion && ver && ver !== initialVersion);
    const bootChanged = Boolean(initialBootId && bootId && bootId !== initialBootId);
    if (verChanged || bootChanged) {
      let alreadyReloadedVer = '';
      try { alreadyReloadedVer = sessionStorage.getItem(RELOAD_STORAGE_KEY) || ''; } catch {}
      if (verChanged && alreadyReloadedVer === ver && !bootChanged) return;
      beginUpdateReload({
        reason: verChanged ? 'version-changed' : 'server-restarted',
        minDelayMs: 5500,
        expectedBootChange: false,
        targetVersion: ver,
        message: ver
          ? `🔄 Máy chủ đã cập nhật lên v${ver} — đang chuẩn bị làm mới giao diện...`
          : '🔄 Máy chủ vừa khởi động lại — đang chuẩn bị làm mới giao diện...'
      });
    }
  }

  async function runBackgroundHealthWatch() {
    if (activeSession || document.hidden) return;
    const probe = await probeHealth();
    if (!probe.ok) {
      sawDisconnect = true;
      return;
    }
    const d = probe.data;
    if (!initialVersion && d.version) initialVersion = d.version;
    if (!initialBootId && d.bootId) initialBootId = d.bootId;

    if (d.updaterStatus === 'restarting') {
      notifyServerState(d);
      return;
    }

    if (
      (initialBootId && d.bootId && d.bootId !== initialBootId) ||
      (initialVersion && d.version && d.version !== initialVersion) ||
      (sawDisconnect && d.bootId && initialBootId && d.bootId !== initialBootId)
    ) {
      sawDisconnect = false;
      notifyServerState(d);
    } else {
      sawDisconnect = false;
    }
  }

  function startWatcher() {
    if (watcherTimer) return;
    runBackgroundHealthWatch().catch(() => {});
    watcherTimer = setInterval(() => {
      runBackgroundHealthWatch().catch(() => {});
    }, 15000);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startWatcher, { once: true });
    } else {
      startWatcher();
    }
  }

  window.TunLinkSafeReload = {
    beginUpdateReload,
    notifyServerState,
    probeHealth,
    getState() {
      return {
        initialVersion,
        initialBootId,
        active: Boolean(activeSession)
      };
    }
  };
})();
