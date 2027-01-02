/**
 * Unified Global Header for all TunLink standalone subpages
 * (/help, /hub, /products, /mobile-ai, /discover-models, etc.).
 * Automatically skips mounting inside iframes or ?embed=1 contexts.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  if (window.__TUNLINK_GLOBAL_HEADER_INIT__) return;
  window.__TUNLINK_GLOBAL_HEADER_INIT__ = true;

  const isEmbed = (() => {
    try {
      return new URLSearchParams(window.location.search || '').get('embed') === '1' || window.self !== window.top;
    } catch {
      return true;
    }
  })();
  const isMobileAppPage = (() => {
    try {
      const p = String(window.location.pathname || '/');
      const qs = new URLSearchParams(window.location.search || '');
      return (
        p === '/mobile' || p.startsWith('/mobile/') ||
        p === '/mobile-ai' || p.startsWith('/mobile-ai/') ||
        qs.get('native') === '1' ||
        Boolean(window.TunLinkNative)
      );
    } catch {
      return false;
    }
  })();
  if (isEmbed || isMobileAppPage) return;

  const NAV_ITEMS = [
    { id: 'home', href: '/?go_home=1', icon: '🏠', label: 'Trang chủ', match: (p) => p === '/' },
    { id: 'chat', href: '/chat', icon: '💬', label: 'Chat AI', match: (p) => p === '/chat' || p.startsWith('/chat/') },
    { id: 'help', href: '/help', icon: '🙋', label: 'Cần hỗ trợ', badgeId: 'tl-gh-help-badge', match: (p) => p === '/help' || p.startsWith('/help/') },
    { id: 'models', href: '/discover-models', icon: '🐝', label: 'AI Swarm & Model', match: (p) => p === '/discover-models' || p.startsWith('/discover-models/') },
    { id: 'hub', href: '/hub', icon: '🛰️', label: 'Hub', match: (p) => p === '/hub' || p.startsWith('/hub/') },
    { id: 'studio', href: '/products', icon: '🚀', label: 'Studio', match: (p) => p === '/products' || p.startsWith('/products/') },
    { id: 'settings', href: '/security', icon: '⚙️', label: 'Cài đặt', match: (p) => p === '/security' || p.startsWith('/security/') }
  ];

  function buildHeader() {
    const pathname = String(window.location.pathname || '/');
    const hdr = document.createElement('header');
    hdr.id = 'tunlink-global-header';
    hdr.className = 'tl-global-header';
    hdr.setAttribute('role', 'banner');
    hdr.setAttribute('aria-label', 'Thanh điều hướng toàn hệ thống TunLink');

    const navHtml = NAV_ITEMS.map((item) => {
      const active = item.match(pathname) ? ' is-active' : '';
      const badge = item.badgeId
        ? `<span id="${item.badgeId}" class="tl-gh-badge hidden" title="Số yêu cầu đang cần người dùng hỗ trợ">0</span>`
        : '';
      return `<a href="${item.href}" class="tl-gh-link${active}" data-tl-gh-nav="${item.id}"${active ? ' aria-current="page"' : ''}><span>${item.icon}</span><span class="tl-gh-lbl">${item.label}</span>${badge}</a>`;
    }).join('');

    hdr.innerHTML = [
      '<a href="/?go_home=1" class="tl-gh-brand" title="Về Trang chủ TunLink">',
      '  <img src="/logo.svg" alt="TunLink" width="22" height="22" />',
      '  <span>TunLink</span>',
      '  <span id="tl-gh-version" class="tl-gh-ver">v—</span>',
      '</a>',
      `<nav class="tl-gh-nav" aria-label="Chuyển nhanh trang TunLink">${navHtml}</nav>`,
      '<div class="tl-gh-right">',
      '  <button type="button" id="tl-gh-reload" class="tl-gh-btn" title="Tải lại trang">↻ <span class="tl-gh-lbl">Tải lại</span></button>',
      '</div>'
    ].join('');

    return hdr;
  }

  function syncHeight() {
    const hdr = document.getElementById('tunlink-global-header');
    if (!hdr) return;
    const h = Math.max(44, Math.round(hdr.getBoundingClientRect().height || 48));
    document.documentElement.style.setProperty('--tl-global-header-h', `${h}px`);
  }

  async function refreshMeta() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const ver = data?.version || data?.appVersion || '';
        const vEl = document.getElementById('tl-gh-version');
        if (vEl && ver) {
          vEl.textContent = `v${String(ver).replace(/^v/i, '')}`;
        }
      }
    } catch {}
  }

  function computePendingHelpCount(data) {
    if (!data || typeof data !== 'object') return 0;
    const raw = Number(
      data?.counts?.pending ??
      (Array.isArray(data?.items) ? data.items.filter((i) => i && i?.status !== 'done').length : 0)
    );
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  }

  async function refreshHelpBadge() {
    const badge = document.getElementById('tl-gh-help-badge');
    if (!badge || typeof badge !== 'object' || typeof badge.classList === 'undefined' || typeof badge.classList.toggle !== 'function') return;
    try {
      const res = await fetch('/api/help/requests', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      const pending = computePendingHelpCount(data);
      badge.textContent = String(pending);
      badge.classList.toggle('hidden', pending <= 0);
    } catch {}
  }

  if (typeof window !== 'undefined') {
    window.__TUNLINK_GH_COMPUTE_PENDING__ = computePendingHelpCount;
  }

  function mount() {
    if (!document.body || document.getElementById('tunlink-global-header')) return;
    try {
      document.documentElement.classList.add('tl-has-global-header');
      document.documentElement.style.setProperty('--tl-topbar-h', '0px');
      const hdr = buildHeader();
      if (hdr && document.body.firstChild) {
        document.body.insertBefore(hdr, document.body.firstChild);
      } else if (hdr) {
        document.body.appendChild(hdr);
      }
      syncHeight();
      const reloadBtn = document.getElementById('tl-gh-reload');
      if (reloadBtn && !reloadBtn.__tl_listener_attached__) {
        reloadBtn.__tl_listener_attached__ = true;
        reloadBtn.setAttribute('aria-disabled', 'false');
        let reloadDebounce = false;
        const handleReload = (e) => {
          if (e) {
            e.preventDefault();
            e.stopPropagation();
          }
          if (reloadDebounce) return;
          reloadDebounce = true;
          reloadBtn.setAttribute('aria-disabled', 'true');
          reloadBtn.classList.add('is-busy');
          try {
            if (typeof window.location?.reload === 'function') {
              window.location.reload();
            }
          } finally {
            setTimeout(() => {
              reloadDebounce = false;
              reloadBtn.setAttribute('aria-disabled', 'false');
              reloadBtn.classList.remove('is-busy');
            }, 1000);
          }
        };
        reloadBtn.addEventListener('click', handleReload);
        reloadBtn.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            handleReload(e);
          }
        });
      }
      window.addEventListener('resize', syncHeight);
      refreshMeta();
      refreshHelpBadge();
      setInterval(refreshHelpBadge, 15000);
    } catch (e) {
      console.debug('TunLink global header mount skipped/defused:', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();
