(function () {
  'use strict';

  const THEME_KEY = 'tunlink_theme_v1';
  const FONT_SCALE_KEY = 'tunlink_font_scale_v1';
  const VALID_THEMES = new Set(['light', 'dark', 'auto']);
  const VALID_SCALES = new Set(['compact', 'normal', 'comfortable']);

  const SUN_SVG =
    '<svg class="theme-ic theme-ic-sun" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="4"/>' +
    '<path d="M12 2v2"/><path d="M12 20v2"/>' +
    '<path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/>' +
    '<path d="M2 12h2"/><path d="M20 12h2"/>' +
    '<path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>' +
    '</svg>';

  const MOON_SVG =
    '<svg class="theme-ic theme-ic-moon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>' +
    '</svg>';

  let transitionTimer = null;

  function readStorage(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      return val || fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {}
  }

  function getPreference() {
    const raw = readStorage(THEME_KEY, 'dark');
    return VALID_THEMES.has(raw) ? raw : 'dark';
  }

  function getSystemTheme() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    } catch {
      return 'dark';
    }
  }

  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    return getSystemTheme();
  }

  function getResolvedTheme() {
    return resolveTheme(getPreference());
  }

  function getFontScale() {
    const raw = readStorage(FONT_SCALE_KEY, 'normal');
    return VALID_SCALES.has(raw) ? raw : 'normal';
  }

  function getLang() {
    try {
      if (window.TunLinkI18n && typeof window.TunLinkI18n.getLang === 'function') {
        return window.TunLinkI18n.getLang();
      }
      return document.documentElement.lang === 'en' ? 'en' : 'vi';
    } catch {
      return 'vi';
    }
  }

  function updateMetaThemeColor(resolved) {
    const color = resolved === 'light' ? '#f3f6fb' : '#090d16';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', color);
    }
  }

  function syncThemeControls() {
    const pref = getPreference();
    const resolved = resolveTheme(pref);
    const scale = getFontScale();
    const isEn = getLang() === 'en';
    const isDark = resolved === 'dark';

    const label = isEn
      ? (isDark ? 'Night' : 'Day')
      : (isDark ? 'Đêm' : 'Ngày');
    const title = isEn
      ? (isDark ? 'Night mode active — Click to switch to Day (Light) mode' : 'Day mode active — Click to switch to Night (Dark) mode')
      : (isDark ? 'Đang ở chế độ Đêm — Bấm để chuyển sang chế độ Ngày (Sáng)' : 'Đang ở chế độ Ngày — Bấm để chuyển sang chế độ Đêm (Tối)');

    document.querySelectorAll('[data-theme-toggle]').forEach((el) => {
      const compact = el.dataset.themeCompact === '1';
      const menuMode = el.classList.contains('menu-item');
      el.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      el.setAttribute('title', title);
      el.dataset.resolvedTheme = resolved;

      if (menuMode) {
        const txt = isEn
          ? (isDark ? 'Appearance: Night (Dark)' : 'Appearance: Day (Light)')
          : (isDark ? 'Giao diện: Chế độ Đêm' : 'Giao diện: Chế độ Ngày');
        el.innerHTML =
          `<span class="mi-ic theme-mi-ic">${isDark ? MOON_SVG : SUN_SVG}</span>` +
          `<span class="mi-txt">${txt}</span>`;
      } else if (compact) {
        el.innerHTML =
          `${isDark ? MOON_SVG : SUN_SVG}` +
          `<span class="theme-toggle-label theme-label-compact">${label}</span>`;
      } else {
        el.innerHTML =
          `${isDark ? MOON_SVG : SUN_SVG}` +
          `<span class="theme-toggle-label">${label}</span>`;
      }
    });

    document.querySelectorAll('[data-theme-option]').forEach((btn) => {
      const opt = btn.getAttribute('data-theme-option');
      const active = opt === pref;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    document.querySelectorAll('[data-font-scale]').forEach((btn) => {
      const val = btn.getAttribute('data-font-scale');
      const active = val === scale;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyTheme(pref, animate) {
    const validPref = VALID_THEMES.has(pref) ? pref : 'dark';
    const resolved = resolveTheme(validPref);
    const root = document.documentElement;

    if (animate) {
      root.classList.add('theme-transitioning');
      if (transitionTimer) clearTimeout(transitionTimer);
      transitionTimer = setTimeout(() => {
        root.classList.remove('theme-transitioning');
        transitionTimer = null;
      }, 240);
    }

    root.dataset.theme = resolved;
    root.dataset.themePref = validPref;
    root.style.colorScheme = resolved;
    updateMetaThemeColor(resolved);
    syncThemeControls();
  }

  function setTheme(mode) {
    const validPref = VALID_THEMES.has(mode) ? mode : 'dark';
    writeStorage(THEME_KEY, validPref);
    applyTheme(validPref, true);
    const resolved = resolveTheme(validPref);
    try {
      window.dispatchEvent(new CustomEvent('tunlink:themechange', {
        detail: { preference: validPref, theme: resolved }
      }));
    } catch {}
    return resolved;
  }

  function toggleTheme() {
    const currentResolved = getResolvedTheme();
    const next = currentResolved === 'dark' ? 'light' : 'dark';
    return setTheme(next);
  }

  function applyFontScale(scale) {
    const validScale = VALID_SCALES.has(scale) ? scale : 'normal';
    document.documentElement.dataset.fontScale = validScale;
    syncThemeControls();
  }

  function setFontScale(scale) {
    const validScale = VALID_SCALES.has(scale) ? scale : 'normal';
    writeStorage(FONT_SCALE_KEY, validScale);
    applyFontScale(validScale);
    try {
      window.dispatchEvent(new CustomEvent('tunlink:fontscalechange', {
        detail: { fontScale: validScale }
      }));
    } catch {}
    return validScale;
  }

  function bindEvents() {
    document.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-theme-toggle]');
      if (toggleBtn) {
        e.preventDefault();
        toggleTheme();
        return;
      }
      const optBtn = e.target.closest('[data-theme-option]');
      if (optBtn) {
        e.preventDefault();
        setTheme(optBtn.getAttribute('data-theme-option'));
        return;
      }
      const scaleBtn = e.target.closest('[data-font-scale]');
      if (scaleBtn) {
        e.preventDefault();
        setFontScale(scaleBtn.getAttribute('data-font-scale'));
      }
    });

    window.addEventListener('tunlink:langchange', () => {
      syncThemeControls();
    });

    try {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onOsChange = () => {
        if (getPreference() === 'auto') {
          applyTheme('auto', true);
          try {
            window.dispatchEvent(new CustomEvent('tunlink:themechange', {
              detail: { preference: 'auto', theme: getResolvedTheme() }
            }));
          } catch {}
        }
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onOsChange);
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(onOsChange);
      }
    } catch {}
  }

  window.TunLinkTheme = {
    getPreference,
    getResolvedTheme,
    setTheme,
    toggleTheme,
    getFontScale,
    setFontScale,
    syncControls: syncThemeControls
  };

  function boot() {
    applyFontScale(getFontScale());
    applyTheme(getPreference(), false);
    bindEvents();
  }

  if (document.readyState === 'loading') {
    applyFontScale(getFontScale());
    applyTheme(getPreference(), false);
    document.addEventListener('DOMContentLoaded', () => {
      syncThemeControls();
      bindEvents();
    });
  } else {
    boot();
  }
})();
