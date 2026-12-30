/**
 * Unified Global Top Header for Chat AI (/chat)
 *
 * Keeps the unified TunLink header (Brand, Easy | Advanced, Profile MCP, Swarm,
 * Archives) visible in Chat AI just like Home/Memory/Studio, and portals Profile
 * and Swarm dropdown menus directly onto document.body (`position: fixed;
 * z-index: 99999;`) so they are never clipped behind Chat AI panels.
 */
(function () {
  'use strict';
  if (window.__TUNLINK_CHAT_GLOBAL_HEADER_INIT__) return;
  window.__TUNLINK_CHAT_GLOBAL_HEADER_INIT__ = true;

  const IS_EMBED = (() => {
    try {
      return new URLSearchParams(window.location.search || '').get('embed') === '1' || window.self !== window.top;
    } catch {
      return true;
    }
  })();

  if (IS_EMBED) return;

  const UI_MODE_KEY = 'tunlink_ui_mode_v1';
  let activeProfiles = [];
  let activeSwarmId = '';
  let activeSwarms = [];
  let currentProfileSlug = 'default';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function safeJson(res) {
    try {
      const txt = await res.text();
      return txt ? JSON.parse(txt) : null;
    } catch {
      return null;
    }
  }

  function syncTopbarHeight() {
    const hdr = document.getElementById('chat-global-header');
    const loginView = document.getElementById('login-view');
    const loginVisible = Boolean(loginView && !loginView.classList.contains('hidden'));
    const isMobile = window.innerWidth <= 768;
    if (!hdr || loginVisible) {
      if (hdr) hdr.classList.add('hidden');
      document.documentElement.classList.remove('tl-unified-header');
      document.documentElement.style.setProperty('--tl-chat-header-h', '0px');
      window.TunLinkFailsafeBar?.syncBarVisibility?.();
      return;
    }
    hdr.classList.remove('hidden');
    document.documentElement.classList.add('tl-unified-header');
    document.documentElement.style.setProperty('--tl-topbar-h', '0px');
    const h = isMobile ? 0 : Math.max(44, Math.round(hdr.getBoundingClientRect().height || 48));
    document.documentElement.style.setProperty('--tl-chat-header-h', `${h}px`);
    window.TunLinkFailsafeBar?.syncBarVisibility?.();
  }

  function portalPositionMenu(menuEl, triggerBtn) {
    if (!menuEl || !triggerBtn) return;
    if (menuEl.parentNode !== document.body) {
      document.body.appendChild(menuEl);
    }
    menuEl.classList.add('is-portaled');
    menuEl._portalTrigger = triggerBtn;
    menuEl.style.position = 'fixed';
    menuEl.style.zIndex = '99999';
    menuEl.style.right = 'auto';
    menuEl.style.margin = '0';
    const rect = triggerBtn.getBoundingClientRect();
    const top = Math.round(rect.bottom + 6);
    const menuW = Math.max(260, Math.min(340, menuEl.offsetWidth || 290));
    const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, Math.round(rect.right - menuW)));
    const maxHeight = Math.max(180, window.innerHeight - top - 12);
    menuEl.style.top = `${top}px`;
    menuEl.style.left = `${left}px`;
    menuEl.style.maxHeight = `${maxHeight}px`;
    menuEl.style.overflowY = 'auto';
  }

  function closeAllMenus() {
    for (const [menuId, btnId] of [
      ['chat-header-profile-menu', 'btn-chat-header-profile-toggle'],
      ['chat-header-swarm-menu', 'btn-chat-header-swarm-toggle']
    ]) {
      document.getElementById(menuId)?.classList.add('hidden');
      document.getElementById(btnId)?.setAttribute('aria-expanded', 'false');
    }
  }

  function renderProfileMenu() {
    const nameEl = document.getElementById('chat-header-profile-name');
    const listEl = document.getElementById('chat-header-profile-list');
    const metaEl = document.getElementById('chat-header-profile-meta');
    const list = activeProfiles.length > 0
      ? activeProfiles
      : [{ slug: 'default', name: 'Mặc định (Swarm)', skills: [], rules: [], plugins: [] }];
    const active = list.find((p) => p.slug === currentProfileSlug) || list[0];
    if (nameEl) nameEl.textContent = active?.name || active?.slug || 'Mặc định';
    if (metaEl) metaEl.textContent = activeSwarmId ? `Swarm ${activeSwarmId.slice(0, 10)}` : 'Local';
    if (!listEl) return;
    listEl.innerHTML = list.map((p) => {
      const isAct = p.slug === (active?.slug || 'default');
      const sCnt = Array.isArray(p.skills) ? p.skills.filter((x) => x?.enabled !== false).length : 0;
      const rCnt = Array.isArray(p.rules) ? p.rules.filter((x) => x?.enabled !== false).length : 0;
      const pCnt = Array.isArray(p.plugins) ? p.plugins.filter((x) => x?.enabled !== false).length : 0;
      return `
        <button type="button" class="swarm-menu-item ${isAct ? 'is-active' : ''}" data-chat-profile-slug="${esc(p.slug)}">
          <div class="swarm-menu-item-main">
            <span class="swarm-menu-item-name">🧠 ${esc(p.name || p.slug)}</span>
            <span class="swarm-menu-item-sub">${sCnt} Skill • ${rCnt} Rule • ${pCnt} Plugin</span>
          </div>
          ${isAct ? '<span class="swarm-menu-item-count">✓</span>' : ''}
        </button>`;
    }).join('');
  }

  function renderSwarmMenu() {
    const wrap = document.getElementById('chat-header-swarm-switcher');
    const nameEl = document.getElementById('chat-header-swarm-name');
    const countEl = document.getElementById('chat-header-swarm-count');
    const listEl = document.getElementById('chat-header-swarm-list');
    const metaEl = document.getElementById('chat-header-swarm-meta');
    if (!wrap) return;
    if (!Array.isArray(activeSwarms) || activeSwarms.length === 0) {
      if (nameEl) nameEl.textContent = 'Swarm';
      if (countEl) countEl.textContent = '•';
      if (listEl) listEl.innerHTML = `<div class="hdr-sub" style="padding:8px;">Chưa có Swarm nào khác.</div>`;
      return;
    }
    const cur = activeSwarms.find((s) => s.swarmId === activeSwarmId) || activeSwarms[0];
    if (nameEl) nameEl.textContent = cur?.name || 'Swarm';
    if (countEl) countEl.textContent = `${cur?.onlineCount ?? 0}/${cur?.memberCount ?? 0}`;
    if (metaEl) metaEl.textContent = `${activeSwarms.length} Swarm`;
    if (!listEl) return;
    listEl.innerHTML = activeSwarms.map((sw) => {
      const isAct = sw.swarmId === activeSwarmId;
      return `
        <button type="button" class="swarm-menu-item ${isAct ? 'is-active' : ''}" data-chat-swarm-id="${esc(sw.swarmId)}">
          <div class="swarm-menu-item-main">
            <span class="swarm-menu-item-name">🐝 ${esc(sw.name || sw.swarmId)}</span>
            <span class="swarm-menu-item-sub">${sw.onlineCount ?? 0}/${sw.memberCount ?? 0} online</span>
          </div>
          ${isAct ? '<span class="swarm-menu-item-count">✓</span>' : ''}
        </button>`;
    }).join('');
  }

  async function refreshHeaderData() {
    try {
      const verRes = await fetch('/api/health', { cache: 'no-store' });
      const verData = await safeJson(verRes);
      if (verData?.appVersion) {
        const clean = String(verData.appVersion).replace(/^v/i, '');
        const bv = document.getElementById('chat-badge-version');
        if (bv) bv.textContent = `v${clean}`;
      }
      const domPill = document.getElementById('chat-header-domain-pill');
      if (domPill) domPill.textContent = /^(localhost|127\.0\.0\.1)$/i.test(location.hostname) ? 'Local' : location.hostname;
    } catch {}

    try {
      const hdrs = window.TunLinkProfileSession?.getAuthHeaders?.('', activeSwarmId || 'local') || {};
      const pRes = await fetch('/api/memory/profiles', { cache: 'no-store', headers: hdrs });
      const pData = await safeJson(pRes);
      if (pRes.ok && pData?.ok && Array.isArray(pData.profiles)) {
        activeProfiles = pData.profiles;
        activeSwarmId = pData.activeSwarmId || activeSwarmId;
        let saved = 'default';
        if (window.TunLinkProfileSession?.getActiveProfile) {
          saved = window.TunLinkProfileSession.getActiveProfile(activeSwarmId || 'local');
        } else {
          try {
            saved = localStorage.getItem(`tunlink_mcp_memory_profile::${activeSwarmId || 'local'}`)
              || localStorage.getItem('tunlink_mcp_memory_profile')
              || 'default';
          } catch {}
        }
        currentProfileSlug = activeProfiles.some((p) => p.slug === saved) ? saved : (activeProfiles[0]?.slug || 'default');
        renderProfileMenu();
      }
    } catch {}

    try {
      const sRes = await fetch('/api/mesh/nodes', { cache: 'no-store' });
      const sData = await safeJson(sRes);
      if (sRes.ok && sData) {
        activeSwarms = Array.isArray(sData.swarms) ? sData.swarms : [];
        if (sData.activeSwarmId) activeSwarmId = sData.activeSwarmId;
        renderSwarmMenu();
      }
    } catch {}
    try {
      const hRes = await fetch('/api/help/requests', { cache: 'no-store' });
      const hData = await safeJson(hRes);
      if (hRes.ok && hData) {
        const pending = Number(hData?.counts?.pending ?? 0);
        const menuHelp = document.getElementById('btn-menu-help');
        if (menuHelp) {
          let b = menuHelp.querySelector('.chat-help-badge');
          if (!b) {
            b = document.createElement('span');
            b.className = 'chat-help-badge';
            b.style.cssText = 'margin-left:6px;padding:1px 6px;border-radius:999px;background:#f59e0b;color:#0b1120;font-size:0.7rem;font-weight:800;';
            menuHelp.appendChild(b);
          }
          b.textContent = String(pending);
          b.style.display = pending > 0 ? 'inline-block' : 'none';
        }
      }
    } catch {}
  }

  function bindHeaderEvents() {
    document.getElementById('btn-chat-hdr-back')?.addEventListener('click', () => {
      if (window.history.length > 1) window.history.back();
      else window.location.assign('/?go_home=1');
    });
    document.getElementById('btn-chat-hdr-home')?.addEventListener('click', () => window.location.assign('/?go_home=1'));
    document.getElementById('btn-chat-hdr-reload')?.addEventListener('click', () => window.location.reload());
    document.getElementById('btn-chat-hdr-update')?.addEventListener('click', () => {
      if (window.TunLinkFailsafeBar?.triggerUpdate) window.TunLinkFailsafeBar.triggerUpdate();
      else window.location.assign('/?go_home=1');
    });
    document.getElementById('btn-chat-hdr-archives')?.addEventListener('click', () => {
      if (typeof window.openProjectArchivesModal === 'function') window.openProjectArchivesModal();
    });

    const profBtn = document.getElementById('btn-chat-header-profile-toggle');
    const profMenu = document.getElementById('chat-header-profile-menu');
    const swarmBtn = document.getElementById('btn-chat-header-swarm-toggle');
    const swarmMenu = document.getElementById('chat-header-swarm-menu');

    profBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!profMenu) return;
      const wasHidden = profMenu.classList.contains('hidden');
      closeAllMenus();
      if (wasHidden) {
        profMenu.classList.remove('hidden');
        profBtn.setAttribute('aria-expanded', 'true');
        portalPositionMenu(profMenu, profBtn);
      }
    });

    swarmBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!swarmMenu) return;
      const wasHidden = swarmMenu.classList.contains('hidden');
      closeAllMenus();
      if (wasHidden) {
        swarmMenu.classList.remove('hidden');
        swarmBtn.setAttribute('aria-expanded', 'true');
        portalPositionMenu(swarmMenu, swarmBtn);
      }
    });

    document.getElementById('chat-header-profile-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-chat-profile-slug]');
      if (!btn) return;
      const slug = btn.dataset.chatProfileSlug || 'default';
      const label = btn.querySelector('.swarm-menu-item-name')?.textContent?.trim() || slug;
      closeAllMenus();
      if (typeof window.__tunlinkSwitchChatProfile === 'function') {
        const switched = await window.__tunlinkSwitchChatProfile(slug);
        if (switched === false) {
          renderProfileMenu();
          return;
        }
        currentProfileSlug = slug;
        renderProfileMenu();
        const hiddenSel = document.getElementById('hdr-chat-profile');
        if (hiddenSel) {
          if (!Array.from(hiddenSel.options || []).some((o) => o.value === slug)) {
            const opt = document.createElement('option');
            opt.value = slug;
            opt.textContent = label;
            hiddenSel.appendChild(opt);
          }
          hiddenSel.value = slug;
        }
        return;
      }
      if (window.TunLinkProfileSession?.switchProfile) {
        const out = await window.TunLinkProfileSession.switchProfile(slug, {
          swarmKey: activeSwarmId || 'local',
          promptPassword: (ctx) => window.prompt(`${ctx?.error ? ctx.error + '\n' : ''}Nhập mật khẩu profile "${ctx?.profile || slug}":`)
        });
        if (!out?.ok) return;
      } else {
        window.dispatchEvent(new CustomEvent('tunlink:profile-changed', { detail: { slug } }));
      }
      currentProfileSlug = slug;
      renderProfileMenu();
    });

    document.getElementById('btn-chat-header-profile-new')?.addEventListener('click', () => {
      closeAllMenus();
      window.location.assign('/memory?create=1');
    });
    document.getElementById('btn-chat-header-profile-manage')?.addEventListener('click', () => {
      closeAllMenus();
      window.location.assign('/memory');
    });

    document.getElementById('chat-header-swarm-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-chat-swarm-id]');
      if (!btn) return;
      const swarmId = btn.dataset.chatSwarmId || '';
      if (!swarmId) return;
      closeAllMenus();
      const hiddenSel = document.getElementById('hdr-chat-swarm');
      if (hiddenSel) {
        hiddenSel.value = swarmId;
        hiddenSel.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        await fetch('/api/swarm/memberships/active', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ swarmId })
        }).catch(() => {});
      }
      activeSwarmId = swarmId;
      await refreshHeaderData();
    });

    document.addEventListener('click', (e) => {
      if (e.target.closest?.('#chat-header-profile-switcher, #chat-header-profile-menu, #chat-header-swarm-switcher, #chat-header-swarm-menu')) return;
      closeAllMenus();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAllMenus();
    });
    const reposition = () => {
      for (const id of ['chat-header-profile-menu', 'chat-header-swarm-menu']) {
        const m = document.getElementById(id);
        if (m && !m.classList.contains('hidden') && m._portalTrigger) {
          portalPositionMenu(m, m._portalTrigger);
        }
      }
    };
    window.addEventListener('resize', () => { syncTopbarHeight(); reposition(); });
    window.addEventListener('scroll', reposition, true);

    // Watch #login-view class changes to show/hide global header cleanly
    const loginView = document.getElementById('login-view');
    if (loginView && 'MutationObserver' in window) {
      new MutationObserver(syncTopbarHeight).observe(loginView, { attributes: true, attributeFilter: ['class'] });
    }
    const chatView = document.getElementById('chat-view');
    if (chatView && 'MutationObserver' in window) {
      new MutationObserver(syncTopbarHeight).observe(chatView, { attributes: true, attributeFilter: ['class'] });
    }

    // Keep profile/swarm mode synced if changed elsewhere
    window.addEventListener('tunlink:profile-session-changed', (ev) => {
      const next = String(ev?.detail?.slug || ev?.detail?.profile || '').trim().toLowerCase();
      if (next && next !== currentProfileSlug) {
        currentProfileSlug = next;
        renderProfileMenu();
      }
    });
    window.addEventListener('storage', (ev) => {
      if (ev.key === UI_MODE_KEY && (ev.newValue === 'easy' || ev.newValue === 'advanced')) {
        document.documentElement.dataset.uiMode = ev.newValue;
      }
      if (ev.key === 'tunlink_mcp_memory_profile') {
        currentProfileSlug = ev.newValue || 'default';
        renderProfileMenu();
      }
    });
  }

  function init() {
    bindHeaderEvents();
    syncTopbarHeight();
    refreshHeaderData();
    setInterval(refreshHeaderData, 60000);
  }

  window.TunLinkChatGlobalHeader = { syncTopbarHeight, refreshHeaderData, closeAllMenus };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
