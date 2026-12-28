/* =====================================================================
   TunLink Quick-Help Inline `!` Library Client Engine
   ===================================================================== */
(function () {
  'use strict';

  const STORAGE_DOTS_KEY = 'tunlink_quick_help_dots_v1';

  const state = {
    version: '',
    hash: '',
    entries: [],
    byKey: new Map(),
    activeKey: '',
    activeAnchor: null,
    observer: null,
    debounceTimer: null,
    loading: false,
    loaded: false,
    dotsVisible: true
  };

  try {
    const saved = localStorage.getItem(STORAGE_DOTS_KEY);
    if (saved === 'off') state.dotsVisible = false;
  } catch {}
  document.documentElement.dataset.quickHelpDots = state.dotsVisible ? 'on' : 'off';

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function stripVi(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .trim();
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function ensurePopover() {
    let pop = document.getElementById('ql-help-popover');
    if (pop) return pop;
    pop = document.createElement('div');
    pop.id = 'ql-help-popover';
    pop.className = 'ql-help-popover hidden';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-modal', 'false');
    pop.setAttribute('aria-label', 'Hướng dẫn nhanh TunLink');
    document.body.appendChild(pop);
    return pop;
  }

  function ensureLibraryDrawer() {
    let backdrop = document.getElementById('ql-lib-backdrop');
    if (backdrop) return backdrop;
    backdrop = document.createElement('div');
    backdrop.id = 'ql-lib-backdrop';
    backdrop.className = 'ql-lib-backdrop hidden';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Thư viện Hướng dẫn Nhanh TunLink');
    backdrop.innerHTML = '<div id="ql-lib-modal" class="ql-lib-modal"></div>';
    document.body.appendChild(backdrop);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeLibrary();
    });
    return backdrop;
  }

  function createDotElement(entry) {
    const dot = document.createElement('span');
    dot.className = 'ql-help-dot';
    dot.setAttribute('role', 'button');
    dot.setAttribute('tabindex', '0');
    dot.setAttribute('data-help-key', entry.key);
    dot.setAttribute('aria-label', `Hướng dẫn nhanh: ${entry.title}`);
    dot.setAttribute('title', `Hướng dẫn nhanh: ${entry.title}`);
    dot.textContent = '!';
    return dot;
  }

  function canAppendInside(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'IMG' || tag === 'HR' || tag === 'BR') {
      return false;
    }
    return true;
  }

  function syncAfterDotVisibility(target, dot) {
    if (!target || !dot || !dot.classList) return;
    dot.classList.toggle('hidden', target.classList.contains('hidden'));
  }

  function cleanupDuplicateDots() {
    document.querySelectorAll('.ql-help-dot .ql-help-dot').forEach((nested) => nested.remove());
    document.querySelectorAll('.ql-help-dot').forEach((dot) => {
      const key = dot.getAttribute('data-help-key') || '';
      const prev = dot.previousElementSibling;
      if (prev && prev.classList && prev.classList.contains('ql-help-dot') && (prev.getAttribute('data-help-key') || '') === key) {
        dot.remove();
      }
    });
  }

  function mountSingleEntry(entry) {
    if (!entry || !entry.selector) return;
    let nodes = [];
    try {
      nodes = Array.from(document.querySelectorAll(entry.selector));
    } catch {
      return;
    }
    for (const target of nodes) {
      if (!target || target.classList?.contains('ql-help-dot') || target.closest('.ql-help-dot, #ql-help-popover, #ql-lib-backdrop')) continue;
      const appendInside = (entry.placement || 'append') === 'append' && canAppendInside(target);

      if (target.dataset.qlHelpBound === entry.key) {
        if (!appendInside) {
          const nextEl = target.nextElementSibling;
          if (nextEl && nextEl.classList?.contains('ql-help-dot') && nextEl.dataset.helpKey === entry.key) {
            syncAfterDotVisibility(target, nextEl);
          }
        }
        continue;
      }

      if (appendInside) {
        if (target.querySelector(`:scope > .ql-help-dot[data-help-key="${entry.key}"]`)) {
          target.dataset.qlHelpBound = entry.key;
          continue;
        }
        const dot = createDotElement(entry);
        target.appendChild(dot);
        target.dataset.qlHelpBound = entry.key;
      } else {
        const nextEl = target.nextElementSibling;
        if (nextEl && nextEl.classList.contains('ql-help-dot') && nextEl.dataset.helpKey === entry.key) {
          syncAfterDotVisibility(target, nextEl);
          target.dataset.qlHelpBound = entry.key;
          continue;
        }
        const dot = createDotElement(entry);
        target.insertAdjacentElement('afterend', dot);
        syncAfterDotVisibility(target, dot);
        target.dataset.qlHelpBound = entry.key;
      }
    }
  }

  function mountDots() {
    cleanupDuplicateDots();
    if (!state.entries.length) return;
    for (const entry of state.entries) {
      mountSingleEntry(entry);
    }
    // Generic fallback for custom elements declaring data-help-key matching library entries
    document.querySelectorAll('[data-help-key]:not(.ql-help-dot)').forEach((el) => {
      if (!el || el.classList?.contains('ql-help-dot') || el.closest('.ql-help-dot, #ql-help-popover, #ql-lib-backdrop')) return;
      const key = el.getAttribute('data-help-key');
      if (!key) return;
      const entry = state.byKey.get(key);
      if (!entry) return;
      const appendInside = (entry.placement || 'append') === 'append' && canAppendInside(el);

      if (el.dataset.qlHelpBound === key) {
        if (!appendInside) {
          const nextEl = el.nextElementSibling;
          if (nextEl && nextEl.classList?.contains('ql-help-dot') && nextEl.dataset.helpKey === key) {
            syncAfterDotVisibility(el, nextEl);
          }
        }
        return;
      }

      if (appendInside) {
        if (el.querySelector(`:scope > .ql-help-dot[data-help-key="${key}"]`)) {
          el.dataset.qlHelpBound = key;
          return;
        }
        const dot = createDotElement(entry);
        el.appendChild(dot);
      } else {
        const nextEl = el.nextElementSibling;
        if (nextEl && nextEl.classList?.contains('ql-help-dot') && nextEl.dataset.helpKey === key) {
          syncAfterDotVisibility(el, nextEl);
          el.dataset.qlHelpBound = key;
          return;
        }
        const dot = createDotElement(entry);
        el.insertAdjacentElement('afterend', dot);
        syncAfterDotVisibility(el, dot);
      }
      el.dataset.qlHelpBound = key;
    });
  }

  function scheduleMount() {
    if (state.debounceTimer) clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = null;
      mountDots();
    }, 220);
  }

  function positionPopover(pop, anchorEl) {
    if (window.innerWidth <= 640 || !anchorEl || typeof anchorEl.getBoundingClientRect !== 'function') {
      pop.style.left = '';
      pop.style.top = '';
      return;
    }
    const rect = anchorEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 12;

    let left = rect.left;
    if (left + popRect.width > vw - pad) {
      left = Math.max(pad, vw - popRect.width - pad);
    }
    if (left < pad) left = pad;

    let top = rect.bottom + 8;
    if (top + popRect.height > vh - pad) {
      const aboveTop = rect.top - popRect.height - 8;
      top = aboveTop >= pad ? aboveTop : Math.max(pad, vh - popRect.height - pad);
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function open(key, anchorEl) {
    const entry = state.byKey.get(String(key || ''));
    if (!entry) return;

    document.querySelectorAll('.ql-help-dot.is-open').forEach((d) => d.classList.remove('is-open'));
    if (anchorEl && anchorEl.classList) anchorEl.classList.add('is-open');

    state.activeKey = entry.key;
    state.activeAnchor = anchorEl || null;

    const pop = ensurePopover();
    const stepsHtml = (entry.steps || []).map((s) => `<li>${esc(s)}</li>`).join('');
    const tipsHtml = (entry.tips || []).length
      ? `<div class="ql-pop-tips"><strong>💡 Lưu ý:</strong> ${esc(entry.tips.join(' • '))}</div>`
      : '';

    pop.innerHTML = `
      <div class="ql-pop-head">
        <div>
          <div class="ql-pop-badges">
            <span class="ql-pop-badge">${esc(entry.category || 'Hướng dẫn nhanh')}</span>
            <span class="ql-pop-badge ql-pop-ver">v${esc(entry.version || state.version || '5.18.46')}</span>
          </div>
          <h3 class="ql-pop-title">${esc(entry.title)}</h3>
        </div>
        <button type="button" class="ql-pop-close" id="btn-ql-pop-close" aria-label="Đóng hướng dẫn">✕</button>
      </div>
      <div class="ql-pop-body">
        <p class="ql-pop-summary">${esc(entry.summary)}</p>
        ${stepsHtml ? `<div class="ql-pop-sec-lbl">Cách cài đặt &amp; sử dụng</div><ol class="ql-pop-steps">${stepsHtml}</ol>` : ''}
        ${tipsHtml}
      </div>
      <div class="ql-pop-foot">
        <button type="button" class="btn btn-ghost btn-xs" id="btn-ql-open-guide" data-help-key="${esc(entry.key)}">📖 Xem trang Hướng dẫn</button>
        <button type="button" class="btn btn-primary btn-xs" id="btn-ql-ask-ai" data-help-key="${esc(entry.key)}">💬 Hỏi AI mục này</button>
      </div>
    `;

    pop.classList.remove('hidden');
    requestAnimationFrame(() => positionPopover(pop, anchorEl));
  }

  function close() {
    const pop = document.getElementById('ql-help-popover');
    if (pop) pop.classList.add('hidden');
    document.querySelectorAll('.ql-help-dot.is-open').forEach((d) => d.classList.remove('is-open'));
    state.activeKey = '';
    state.activeAnchor = null;
  }

  function jumpToFullGuide(entry) {
    close();
    closeLibrary();
    const q = entry?.guideHeading || entry?.title || '';
    if (typeof window.switchWorkspaceTab === 'function' && document.getElementById('tab-guide')) {
      window.switchWorkspaceTab('tab-guide', { pushHistory: true });
      if (window.TunLinkGuide && typeof window.TunLinkGuide.jumpToHeadingText === 'function') {
        window.TunLinkGuide.jumpToHeadingText(q);
      }
      return;
    }
    window.location.href = `/?tab=tab-guide${q ? `&guide_q=${encodeURIComponent(q)}` : ''}`;
  }

  function askAiAboutEntry(entry) {
    close();
    closeLibrary();
    const promptText = `Hãy hướng dẫn chi tiết cho tôi cách cài đặt, lấy token hoặc sử dụng mục "${entry.title}" trên TunLink (mục ${entry.key}).`;

    // 1. On /chat fullscreen page
    const chatInput = document.getElementById('chat-input');
    if (chatInput) {
      chatInput.value = promptText;
      chatInput.focus();
      notify('💬 Đã điền sẵn câu hỏi — bấm Gửi để AI hướng dẫn bạn!');
      return;
    }

    // 2. On main Cockpit quick chat dock
    const qInput = document.getElementById('qchat-input');
    if (qInput && window.innerWidth >= 900) {
      if (typeof window.setSideDockCollapsed === 'function') {
        window.setSideDockCollapsed(false);
      }
      qInput.value = promptText;
      qInput.focus();
      qInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
      notify('💬 Đã điền sẵn câu hỏi ở khung Chat nhanh bên phải!');
      return;
    }

    window.location.href = `/chat?prefill=${encodeURIComponent(promptText)}`;
  }

  function renderLibraryBody(filterText = '') {
    const modal = document.getElementById('ql-lib-modal');
    if (!modal) return;
    const q = stripVi(filterText);
    const filtered = state.entries.filter((e) => {
      if (!q) return true;
      const hay = stripVi(`${e.title} ${e.category} ${e.summary} ${(e.keywords || []).join(' ')}`);
      return hay.includes(q);
    });

    const groups = new Map();
    for (const item of filtered) {
      const cat = item.category || 'Khác';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat).push(item);
    }

    let bodyHtml = '';
    if (groups.size === 0) {
      bodyHtml = '<p class="muted small-text">Không tìm thấy mục hướng dẫn nào khớp với từ khóa của bạn.</p>';
    } else {
      for (const [cat, items] of groups.entries()) {
        bodyHtml += `
          <div>
            <h4 class="ql-lib-cat-title">${esc(cat)} (${items.length})</h4>
            <div class="ql-lib-grid">
              ${items.map((item) => `
                <button type="button" class="ql-lib-card" data-lib-open-key="${esc(item.key)}">
                  <strong>❗ ${esc(item.title)}</strong>
                  <span>${esc(item.summary)}</span>
                </button>
              `).join('')}
            </div>
          </div>
        `;
      }
    }

    const listWrap = modal.querySelector('#ql-lib-body');
    if (listWrap) {
      listWrap.innerHTML = bodyHtml;
    }
  }

  function openLibrary(initialFilter = '') {
    close();
    const backdrop = ensureLibraryDrawer();
    const modal = backdrop.querySelector('#ql-lib-modal');
    modal.innerHTML = `
      <div class="ql-lib-head">
        <div>
          <strong>❗ Thư viện Hướng dẫn Nhanh TunLink</strong>
          <span class="ql-pop-badge ql-pop-ver" style="margin-left:6px;">v${esc(state.version || '5.18.46')} • ${state.entries.length} mục</span>
        </div>
        <div class="btn-group">
          <button type="button" class="btn btn-ghost btn-xs" id="btn-ql-lib-sync" title="Đồng bộ docs/USER_GUIDE.md theo phiên bản hiện tại">✨ Đồng bộ Tài liệu</button>
          <button type="button" class="btn btn-danger-xs btn-xs" id="btn-ql-lib-close">✕ Đóng</button>
        </div>
      </div>
      <div class="ql-lib-toolbar">
        <input type="search" id="ql-lib-search" class="ql-lib-search" placeholder="🔍 Tìm nút, API Token, Gmail OTP, Strata, Harness, NAS..." value="${esc(initialFilter)}" />
        <label class="checkbox-inline small-text" style="cursor:pointer;">
          <input type="checkbox" id="chk-ql-toggle-dots" ${state.dotsVisible ? 'checked' : ''} />
          <span>Hiện chấm tròn <strong>!</strong> cạnh các nút</span>
        </label>
      </div>
      <div id="ql-lib-body" class="ql-lib-body"></div>
    `;
    renderLibraryBody(initialFilter);
    backdrop.classList.remove('hidden');

    const searchInput = modal.querySelector('#ql-lib-search');
    searchInput?.addEventListener('input', (e) => {
      renderLibraryBody(e.target.value);
    });
    setTimeout(() => searchInput?.focus(), 40);

    modal.querySelector('#chk-ql-toggle-dots')?.addEventListener('change', (e) => {
      setDotsVisible(Boolean(e.target.checked));
    });

    modal.querySelector('#btn-ql-lib-close')?.addEventListener('click', closeLibrary);
    modal.querySelector('#btn-ql-lib-sync')?.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/guide/sync-library', { method: 'POST' });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) {
          notify(`✅ Đã đồng bộ Hướng dẫn (${data.entriesCount || state.entries.length} mục) v${data.version || state.version}!`);
        } else {
          notify('❌ Không thể đồng bộ tài liệu.');
        }
      } catch {
        notify('❌ Lỗi kết nối máy chủ khi đồng bộ tài liệu.');
      }
    });
  }

  function closeLibrary() {
    document.getElementById('ql-lib-backdrop')?.classList.add('hidden');
  }

  function setDotsVisible(next) {
    state.dotsVisible = Boolean(next);
    document.documentElement.dataset.quickHelpDots = state.dotsVisible ? 'on' : 'off';
    try {
      localStorage.setItem(STORAGE_DOTS_KEY, state.dotsVisible ? 'on' : 'off');
    } catch {}
    if (!state.dotsVisible) close();
    notify(state.dotsVisible ? '❗ Đã bật chấm hướng dẫn nhanh (!)' : '🙈 Đã tạm ẩn chấm hướng dẫn (!)');
  }

  function toggleDots() {
    setDotsVisible(!state.dotsVisible);
    return state.dotsVisible;
  }

  async function loadLibrary(force = false) {
    if (state.loading) return;
    if (state.loaded && !force) {
      mountDots();
      return;
    }
    state.loading = true;
    try {
      const res = await fetch('/api/guide/library', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data?.ok || !Array.isArray(data.entries)) return;
      state.version = String(data.version || '');
      state.hash = String(data.hash || '');
      state.entries = data.entries;
      state.byKey = new Map(data.entries.map((e) => [e.key, e]));
      state.loaded = true;
      mountDots();
    } catch {
      // Login gate may reject before session established; next tab switch or mutation retries silently.
    } finally {
      state.loading = false;
    }
  }

  function startObserver() {
    if (state.observer || typeof MutationObserver !== 'function') return;
    state.observer = new MutationObserver((mutations) => {
      if (!state.loaded) return;
      let relevant = false;
      for (const m of mutations) {
        if (!m.target || !m.target.closest) continue;
        if (m.target.closest('#ql-help-popover, #ql-lib-backdrop')) continue;
        if (m.addedNodes && m.addedNodes.length > 0) {
          for (const node of m.addedNodes) {
            if (node.nodeType === 1 && !node.classList?.contains('ql-help-dot')) {
              relevant = true;
              break;
            }
          }
        }
        if (relevant) break;
      }
      if (relevant) scheduleMount();
    });
    if (document.body) {
      state.observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  function bindGlobalEvents() {
    // Capture-phase listener prevents dot clicks inside buttons/labels from triggering parent controls
    document.addEventListener('click', (e) => {
      const dot = e.target.closest('.ql-help-dot');
      if (dot) {
        e.preventDefault();
        e.stopPropagation();
        const key = dot.getAttribute('data-help-key');
        if (state.activeKey === key && state.activeAnchor === dot) {
          close();
        } else {
          open(key, dot);
        }
        return;
      }

      if (e.target.closest('#btn-ql-pop-close')) {
        close();
        return;
      }

      const openGuideBtn = e.target.closest('#btn-ql-open-guide');
      if (openGuideBtn) {
        const entry = state.byKey.get(openGuideBtn.getAttribute('data-help-key') || '');
        jumpToFullGuide(entry);
        return;
      }

      const askAiBtn = e.target.closest('#btn-ql-ask-ai');
      if (askAiBtn) {
        const entry = state.byKey.get(askAiBtn.getAttribute('data-help-key') || '');
        if (entry) askAiAboutEntry(entry);
        return;
      }

      const libCard = e.target.closest('[data-lib-open-key]');
      if (libCard) {
        const key = libCard.getAttribute('data-lib-open-key');
        closeLibrary();
        const entry = state.byKey.get(key);
        if (entry) {
          if (entry.tab && entry.tab !== 'global' && entry.tab !== 'chat' && typeof window.switchWorkspaceTab === 'function' && document.getElementById(entry.tab)) {
            window.switchWorkspaceTab(entry.tab, { pushHistory: true, subview: entry.subview || '' });
          }
          setTimeout(() => {
            mountDots();
            const matchedDot = document.querySelector(`.ql-help-dot[data-help-key="${key}"]`);
            open(key, matchedDot);
          }, 80);
        }
        return;
      }

      if (e.target.closest('#btn-header-quick-help') || e.target.closest('#btn-sidebar-quick-help') || e.target.closest('#btn-chat-quick-help')) {
        e.preventDefault();
        if (!state.loaded) {
          loadLibrary(true).then(() => openLibrary());
        } else {
          openLibrary();
        }
        return;
      }

      const pop = document.getElementById('ql-help-popover');
      if (pop && !pop.classList.contains('hidden') && !e.target.closest('#ql-help-popover')) {
        close();
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      const dot = e.target?.closest?.('.ql-help-dot');
      if (dot && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        e.stopPropagation();
        open(dot.getAttribute('data-help-key'), dot);
        return;
      }
      if (e.key === 'Escape') {
        close();
        closeLibrary();
      }
    });

    window.addEventListener('resize', () => {
      const pop = document.getElementById('ql-help-popover');
      if (pop && !pop.classList.contains('hidden') && state.activeAnchor) {
        positionPopover(pop, state.activeAnchor);
      }
    });
  }

  function handleQueryDeepLinks() {
    try {
      const params = new URLSearchParams(window.location.search);
      const guideQ = params.get('guide_q');
      if (guideQ && window.TunLinkGuide && typeof window.TunLinkGuide.jumpToHeadingText === 'function') {
        setTimeout(() => window.TunLinkGuide.jumpToHeadingText(guideQ), 250);
      }
      const prefill = params.get('prefill');
      const chatInput = document.getElementById('chat-input');
      if (prefill && chatInput && !chatInput.value) {
        chatInput.value = prefill;
        setTimeout(() => chatInput.focus(), 180);
      }
    } catch {}
  }

  function onTabShown() {
    close();
    if (!state.loaded) {
      loadLibrary(false);
    } else {
      scheduleMount();
    }
  }

  window.TunLinkQuickHelp = {
    refresh: () => (state.loaded ? scheduleMount() : loadLibrary(true)),
    open,
    close,
    openLibrary,
    closeLibrary,
    toggleDots,
    setDotsVisible,
    onTabShown
  };

  function init() {
    bindGlobalEvents();
    startObserver();
    loadLibrary(false);
    handleQueryDeepLinks();
    // Retry shortly after web shell unlocks on initial login
    setTimeout(() => { if (!state.loaded) loadLibrary(true); }, 2500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
