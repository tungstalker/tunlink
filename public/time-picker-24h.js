/* =====================================================================
   TunLink Reusable 24-Hour Virtual Touch/Mouse Time Picker (HH:MM, 00-23)
   No AM/PM. Auto-enhances all inputs with [data-time-24h="true"].
   ===================================================================== */
(function () {
  if (window.TunLinkTimePicker24h) return;

  const STYLE_ID = 'tunlink-tp24-styles';
  const MODAL_ID = 'tunlink-tp24-modal';

  function pad2(n) {
    return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, '0');
  }

  function normalize(raw, fallback = '08:00') {
    const s = String(raw ?? '').trim();
    if (!s) return fallback;
    // Match HH:MM or H:M
    const colon = s.match(/^(\d{1,2})\s*:\s*(\d{1,2})$/);
    if (colon) {
      const h = Math.min(23, Math.max(0, Number(colon[1])));
      const m = Math.min(59, Math.max(0, Number(colon[2])));
      return `${pad2(h)}:${pad2(m)}`;
    }
    // Match 3-4 digits like 830 or 1430
    const digits = s.replace(/\D/g, '');
    if (digits.length === 4) {
      const h = Math.min(23, Math.max(0, Number(digits.slice(0, 2))));
      const m = Math.min(59, Math.max(0, Number(digits.slice(2, 4))));
      return `${pad2(h)}:${pad2(m)}`;
    }
    if (digits.length === 3) {
      const h = Math.min(23, Math.max(0, Number(digits.slice(0, 1))));
      const m = Math.min(59, Math.max(0, Number(digits.slice(1, 3))));
      return `${pad2(h)}:${pad2(m)}`;
    }
    if (digits.length === 1 || digits.length === 2) {
      const h = Math.min(23, Math.max(0, Number(digits)));
      return `${pad2(h)}:00`;
    }
    return fallback;
  }

  function parseHM(raw, fallback = '08:00') {
    const norm = normalize(raw, fallback);
    const [h, m] = norm.split(':').map((x) => Number(x) || 0);
    return { h, m };
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .tp24-input-wrap {
        position: relative;
        display: flex;
        align-items: center;
        width: 100%;
      }
      .tp24-input-wrap input[data-time-24h="true"] {
        font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
        font-variant-numeric: tabular-nums;
        font-weight: 700;
        letter-spacing: 0.04em;
        padding-right: 40px !important;
        cursor: pointer;
      }
      .tp24-trigger-btn {
        position: absolute;
        right: 4px;
        top: 50%;
        transform: translateY(-50%);
        border: 1px solid var(--border, rgba(148,163,184,0.22));
        background: var(--panel, #111827);
        color: var(--text, #e6edf7);
        border-radius: 7px;
        width: 30px;
        height: 28px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        font-size: 0.88rem;
        padding: 0;
        transition: border-color 0.15s ease, background 0.15s ease;
      }
      .tp24-trigger-btn:hover {
        border-color: var(--primary, #3b82f6);
        background: var(--primary-soft, rgba(59,130,246,0.18));
      }
      .tp24-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2950;
        background: rgba(5, 8, 17, 0.72);
        backdrop-filter: blur(3px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 14px;
      }
      .tp24-backdrop.hidden { display: none !important; }
      .tp24-dialog {
        width: min(440px, 96vw);
        max-height: 92vh;
        overflow-y: auto;
        background: var(--panel, #111827);
        border: 1px solid var(--primary-border, rgba(96,165,250,0.45));
        border-radius: 16px;
        box-shadow: 0 18px 48px rgba(2, 6, 23, 0.6);
        color: var(--text, #e6edf7);
        display: flex;
        flex-direction: column;
      }
      .tp24-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 10px;
        padding: 12px 16px;
        border-bottom: 1px solid var(--border, rgba(148,163,184,0.16));
        background: var(--panel-2, #172033);
      }
      .tp24-head-title {
        font-weight: 700;
        font-size: 0.94rem;
        color: var(--text-strong, var(--text));
      }
      .tp24-body {
        padding: 14px 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .tp24-display-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 12px;
        background: var(--panel-2, #172033);
        border: 1px solid var(--border, rgba(148,163,184,0.16));
      }
      .tp24-readout {
        font-family: var(--font-mono, ui-monospace, monospace);
        font-variant-numeric: tabular-nums;
        font-size: 1.75rem;
        font-weight: 800;
        letter-spacing: 0.06em;
        color: var(--primary-ink, #93c5fd);
      }
      .tp24-badge-24h {
        font-size: 0.72rem;
        font-weight: 700;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--primary-soft, rgba(59,130,246,0.18));
        border: 1px solid var(--primary-border, rgba(96,165,250,0.42));
        color: var(--primary-ink, #93c5fd);
      }
      .tp24-steppers {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .tp24-step-btn {
        min-height: 32px;
        padding: 4px 9px;
        border-radius: 8px;
        border: 1px solid var(--border, rgba(148,163,184,0.2));
        background: var(--panel, #111827);
        color: var(--text, #e6edf7);
        font-size: 0.78rem;
        font-weight: 600;
        cursor: pointer;
        user-select: none;
      }
      .tp24-step-btn:hover {
        border-color: var(--primary, #3b82f6);
        background: var(--primary-soft, rgba(59,130,246,0.18));
      }
      .tp24-section-label {
        font-size: 0.78rem;
        font-weight: 700;
        color: var(--muted, #94a3b8);
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .tp24-hours-grid {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 6px;
      }
      .tp24-mins-grid {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: 6px;
      }
      .tp24-num-btn {
        min-height: 36px;
        border-radius: 9px;
        border: 1px solid var(--border, rgba(148,163,184,0.18));
        background: var(--panel-2, #172033);
        color: var(--text, #e6edf7);
        font-family: var(--font-mono, ui-monospace, monospace);
        font-variant-numeric: tabular-nums;
        font-size: 0.88rem;
        font-weight: 600;
        cursor: pointer;
        user-select: none;
        transition: background 0.12s ease, border-color 0.12s ease, transform 0.08s ease;
      }
      .tp24-num-btn:hover {
        border-color: var(--primary, #3b82f6);
        background: var(--primary-soft, rgba(59,130,246,0.18));
      }
      .tp24-num-btn:active {
        transform: scale(0.96);
      }
      .tp24-num-btn.is-active {
        background: var(--primary, #3b82f6);
        border-color: var(--primary, #3b82f6);
        color: #ffffff;
        font-weight: 800;
        box-shadow: 0 2px 10px rgba(59, 130, 246, 0.35);
      }
      .tp24-presets {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .tp24-foot {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        padding: 10px 16px 14px;
        border-top: 1px solid var(--border, rgba(148,163,184,0.16));
      }
      @media (max-width: 420px) {
        .tp24-hours-grid, .tp24-mins-grid { gap: 5px; }
        .tp24-num-btn { min-height: 38px; font-size: 0.85rem; }
      }
    `;
    document.head.appendChild(style);
  }

  let activeInput = null;
  let selHour = 8;
  let selMin = 0;

  function ensureModal() {
    let modal = document.getElementById(MODAL_ID);
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = MODAL_ID;
    modal.className = 'tp24-backdrop hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Chọn giờ 24h');

    const hourBtns = Array.from({ length: 24 }, (_, h) =>
      `<button type="button" class="tp24-num-btn" data-tp24-h="${h}">${pad2(h)}</button>`
    ).join('');
    const minBtns = Array.from({ length: 12 }, (_, i) => {
      const m = i * 5;
      return `<button type="button" class="tp24-num-btn" data-tp24-m="${m}">${pad2(m)}</button>`;
    }).join('');
    const quickPresets = ['00:00', '06:00', '08:00', '12:00', '18:00', '22:00', '23:59']
      .map((t) => `<button type="button" class="tp24-step-btn" data-tp24-preset="${t}">${t}</button>`)
      .join('');

    modal.innerHTML = `
      <div class="tp24-dialog">
        <div class="tp24-head">
          <span class="tp24-head-title" id="tp24-title">🕒 Chọn thời gian (24 giờ)</span>
          <button type="button" class="tp24-step-btn" id="tp24-close">✕</button>
        </div>
        <div class="tp24-body">
          <div class="tp24-display-row">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="tp24-readout" id="tp24-readout">08:00</span>
              <span class="tp24-badge-24h">24H</span>
            </div>
            <div class="tp24-steppers">
              <button type="button" class="tp24-step-btn" data-tp24-dh="-1">−1g</button>
              <button type="button" class="tp24-step-btn" data-tp24-dh="1">+1g</button>
              <button type="button" class="tp24-step-btn" data-tp24-dm="-1">−1p</button>
              <button type="button" class="tp24-step-btn" data-tp24-dm="1">+1p</button>
            </div>
          </div>

          <div>
            <div class="tp24-section-label"><span>Giờ (00 – 23)</span></div>
            <div class="tp24-hours-grid" style="margin-top:6px;">${hourBtns}</div>
          </div>

          <div>
            <div class="tp24-section-label">
              <span>Phút (00 – 59)</span>
              <span>Dùng −1p / +1p để chỉnh từng phút</span>
            </div>
            <div class="tp24-mins-grid" style="margin-top:6px;">${minBtns}</div>
          </div>

          <div>
            <div class="tp24-section-label"><span>Chọn nhanh</span></div>
            <div class="tp24-presets" style="margin-top:6px;">${quickPresets}</div>
          </div>
        </div>
        <div class="tp24-foot">
          <button type="button" class="tp24-step-btn" id="tp24-cancel">Hủy</button>
          <button type="button" class="btn btn-primary btn-xs" id="tp24-apply">✅ Chọn giờ này</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) {
        close();
        return;
      }
      const hBtn = e.target.closest('[data-tp24-h]');
      if (hBtn) {
        selHour = Number(hBtn.dataset.tp24H) || 0;
        syncDisplay();
        return;
      }
      const mBtn = e.target.closest('[data-tp24-m]');
      if (mBtn) {
        selMin = Number(mBtn.dataset.tp24M) || 0;
        syncDisplay();
        return;
      }
      const dhBtn = e.target.closest('[data-tp24-dh]');
      if (dhBtn) {
        selHour = (selHour + Number(dhBtn.dataset.tp24Dh) + 24) % 24;
        syncDisplay();
        return;
      }
      const dmBtn = e.target.closest('[data-tp24-dm]');
      if (dmBtn) {
        selMin = (selMin + Number(dmBtn.dataset.tp24Dm) + 60) % 60;
        syncDisplay();
        return;
      }
      const preBtn = e.target.closest('[data-tp24-preset]');
      if (preBtn) {
        const parsed = parseHM(preBtn.dataset.tp24Preset);
        selHour = parsed.h;
        selMin = parsed.m;
        syncDisplay();
        return;
      }
    });

    modal.querySelector('#tp24-close')?.addEventListener('click', close);
    modal.querySelector('#tp24-cancel')?.addEventListener('click', close);
    modal.querySelector('#tp24-apply')?.addEventListener('click', applyAndClose);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        e.stopImmediatePropagation();
        close();
      }
    }, true);

    return modal;
  }

  function syncDisplay() {
    const modal = document.getElementById(MODAL_ID);
    if (!modal) return;
    const readout = modal.querySelector('#tp24-readout');
    if (readout) readout.textContent = `${pad2(selHour)}:${pad2(selMin)}`;
    modal.querySelectorAll('[data-tp24-h]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.tp24H) === selHour);
    });
    modal.querySelectorAll('[data-tp24-m]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.tp24M) === selMin);
    });
  }

  function open(inputEl) {
    if (!inputEl) return;
    injectStyles();
    const modal = ensureModal();
    activeInput = inputEl;
    const parsed = parseHM(inputEl.value, '08:00');
    selHour = parsed.h;
    selMin = parsed.m;
    const titleEl = modal.querySelector('#tp24-title');
    if (titleEl) {
      titleEl.textContent = `🕒 ${inputEl.dataset.timeLabel || 'Chọn thời gian (24 giờ)'}`;
    }
    syncDisplay();
    modal.classList.remove('hidden');
  }

  function applyAndClose() {
    if (activeInput) {
      const val = `${pad2(selHour)}:${pad2(selMin)}`;
      activeInput.value = val;
      activeInput.dispatchEvent(new Event('input', { bubbles: true }));
      activeInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
    close();
  }

  function close() {
    const modal = document.getElementById(MODAL_ID);
    if (modal) modal.classList.add('hidden');
    activeInput = null;
  }

  function enhanceInput(inputEl) {
    if (!inputEl || inputEl.dataset.tp24Bound === '1') return;
    inputEl.dataset.tp24Bound = '1';
    inputEl.value = normalize(inputEl.value, inputEl.placeholder || '08:00');

    const parent = inputEl.parentElement;
    if (parent && !parent.classList.contains('tp24-input-wrap')) {
      const wrap = document.createElement('div');
      wrap.className = 'tp24-input-wrap';
      parent.insertBefore(wrap, inputEl);
      wrap.appendChild(inputEl);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tp24-trigger-btn';
      btn.title = 'Mở bàn phím chọn giờ 24h';
      btn.textContent = '🕒';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        open(inputEl);
      });
      wrap.appendChild(btn);
    }

    inputEl.addEventListener('click', () => open(inputEl));
    inputEl.addEventListener('blur', () => {
      inputEl.value = normalize(inputEl.value, inputEl.placeholder || '08:00');
    });
  }

  function enhance(root = document) {
    injectStyles();
    root.querySelectorAll('input[data-time-24h="true"]').forEach(enhanceInput);
  }

  window.TunLinkTimePicker24h = {
    normalize,
    open,
    close,
    enhance
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => enhance(document));
  } else {
    enhance(document);
  }
})();
