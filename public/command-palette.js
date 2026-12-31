(function () {
  'use strict';

  if (new URLSearchParams(window.location.search || '').get('embed') === '1') return;

  const BASE_COMMANDS = [
    { id: 'go-home', icon: '🏠', label: 'Trang chủ', hint: 'Chuyển tới', run: () => { location.href = '/'; } },
    { id: 'go-chat', icon: '💬', label: 'Chat AI', hint: 'Mở màn hình', run: () => { location.href = '/chat'; } },
    { id: 'tab-chat', icon: '💬', label: 'Mở Chat AI ở Tab mới', hint: 'Đa tab', run: () => window.TunLinkWorkspaceTabs?.openTab('/chat', 'Chat AI', '💬') },
    { id: 'tab-ai', icon: '🧠', label: 'Mở AI Swarm & Model ở Tab mới', hint: 'Đa tab', run: () => window.TunLinkWorkspaceTabs?.openTab('/ai', 'AI Swarm', '🧠') },
    { id: 'tab-models', icon: '🧪', label: 'Mở Test Local AI Model ở Tab mới', hint: 'Đa tab', run: () => window.TunLinkWorkspaceTabs?.openTab('/models', 'Test Model', '🧪') },
    { id: 'tab-terminal', icon: '💻', label: 'Mở Terminal ở Tab mới', hint: 'Đa tab', run: () => window.TunLinkWorkspaceTabs?.openTab('/terminal', 'Terminal', '💻') },
    { id: 'tab-explorer', icon: '🗂️', label: 'Mở Duyệt File ở Tab mới', hint: 'Đa tab', run: () => window.TunLinkWorkspaceTabs?.openTab('/explorer', 'Duyệt File', '🗂️') },
    { id: 'tab-watchdog', icon: '🐕', label: 'Mở Watchdog & Tự sửa ở Tab mới', hint: 'Đa tab', run: () => window.TunLinkWorkspaceTabs?.openTab('/watchdog', 'Watchdog', '🐕') },
    { id: 'split', icon: '◫', label: 'Bật / Tắt Chia đôi màn hình (Split)', hint: 'Bố cục', run: () => window.TunLinkWorkspaceTabs?.toggleSplit() },
    { id: 'go-ai', icon: '🧠', label: 'AI Swarm & Model', hint: 'Chuyển tới', run: () => { location.href = '/ai'; } },
    { id: 'go-models', icon: '🧪', label: 'Test Local AI Model', hint: 'Chuyển tới', run: () => { location.href = '/models'; } },
    { id: 'go-workflow', icon: '🔀', label: 'Workflow', hint: 'Chuyển tới', run: () => { location.href = '/workflow'; } },
    { id: 'go-daily', icon: '📅', label: 'Daily Task', hint: 'Chuyển tới', run: () => { location.href = '/daily'; } },
    { id: 'go-watchdog', icon: '🐕', label: 'Watchdog & Tự sửa', hint: 'Chuyển tới', run: () => { location.href = '/watchdog'; } },
    { id: 'go-security', icon: '⚙️', label: 'Cài đặt & Bảo mật', hint: 'Chuyển tới', run: () => { location.href = '/security'; } },
    { id: 'scan-bugs', icon: '🔎', label: 'Quét lỗi TunLink ngay (Auto-Bug-Loop)', hint: 'Tự sửa', run: () => { location.href = '/watchdog'; setTimeout(() => window.scanAutoBugsNow?.(), 400); } },
    { id: 'plan-evo', icon: '🗺️', label: 'Local AI lập kế hoạch tiến hóa', hint: 'Tiến hóa', run: () => { location.href = '/watchdog'; setTimeout(() => window.planEvolutionRoadmapNow?.(), 400); } }
  ];

  let modal = null;
  let input = null;
  let listEl = null;
  let selectedIdx = 0;
  let filtered = [];
  let isRunning = false;
  let initialized = false;

  function esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  function getAllCommands() {
    const nodes = (typeof window.getTunLinkMeshData === 'function' ? window.getTunLinkMeshData()?.nodes : []) || [];
    const machineCmds = nodes
      .filter((n) => n && n.slot && Number(n.slot) >= 1)
      .map((n) => ({
        id: `slot-${n.slot}`,
        icon: n.online ? '🟢' : '⚫',
        label: `Chuyển tới Máy /${n.slot} — ${n.nodeName}`,
        hint: 'Máy',
        run: () => { location.href = `/${n.slot}`; }
      }));
    return [...BASE_COMMANDS, ...machineCmds];
  }

  function render() {
    if (!listEl) return;
if (!input) return;
    const q = norm(input?.value || '').trim();
    if (!q || filtered.length === 0) {
      listEl.innerHTML = `<div class="tl-cmd-empty">${!q ? 'Nhập từ khóa để tìm kiếm lệnh...' : 'Không tìm thấy lệnh phù hợp.'}</div>`;
      return;
    }
    if (selectedIdx >= filtered.length) selectedIdx = 0;
    if (selectedIdx < 0) selectedIdx = filtered.length - 1;
    listEl.innerHTML = filtered.map((c, i) => `
      <button type="button" class="tl-cmd-item ${i === selectedIdx ? 'active' : ''}" data-idx="${i}" ${isRunning ? 'disabled' : ''}>
        <span class="tl-cmd-ic">${esc(c.icon)}</span>
        <span class="tl-cmd-lbl">${esc(c.label)}</span>
        <span class="tl-cmd-hint">${esc(c.hint || '')}</span>
      </button>
    `).join('');
    listEl.querySelectorAll('.tl-cmd-item').forEach((btn) => {
      if (!isRunning) {
        if (btn) btn.addEventListener('click', () => runAt(Number(btn.dataset.idx)));
      }
    });
  }

  function filterList() {
    const q = norm(input?.value || '').trim();
    const all = getAllCommands();
    filtered = q ? all.filter((c) => norm(`${c.label} ${c.hint}`).includes(q)) : all;
    selectedIdx = 0;
    render();
  }

  async function runAt(idx) {
    if (isRunning) return;
    const item = filtered[idx];
    if (!item) return;
    isRunning = true;
    render();
    try {
      close();
      await Promise.resolve(item.run?.());
    } catch (err) {
      console.error('[CommandPalette] Run error:', err);
    } finally {
      isRunning = false;
      render();
    }
  }

  function ensureModal() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'tl-cmd-palette';
    modal.className = 'tl-cmd-backdrop hidden';
    modal.innerHTML = `
      <div class="tl-cmd-dialog" role="dialog" aria-label="Tìm nhanh TunLink">
        <div class="tl-cmd-input-wrap">
          <span>⌘K</span>
          <input id="tl-cmd-input" type="text" placeholder="Gõ tên màn hình, máy (/1, /3...), tab mới, quét lỗi..." autocomplete="off" />
          <button type="button" class="tl-ws-tab-x" id="tl-cmd-close">ESC</button>
        </div>
        <div id="tl-cmd-list" class="tl-cmd-list"></div>
      </div>
    `;
    document.body.appendChild(modal);
    input = modal.querySelector('#tl-cmd-input');
    listEl = modal.querySelector('#tl-cmd-list');
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    const closeButton = modal.querySelector('#tl-cmd-close');
if (closeButton) closeButton.addEventListener('click', close);
    input.addEventListener('input', filterList);
    if (input) input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); selectedIdx += 1; render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selectedIdx -= 1; render(); }
      else if (e.key === 'Enter') { e.preventDefault(); runAt(selectedIdx); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
  }

  function open() {
    ensureModal();
    modal.classList.remove('hidden');
    input.value = '';
    filterList();
    setTimeout(() => input.focus(), 20);
  }

  function close() {
    if (modal) modal.classList.add('hidden');
  }

  if (!window._tlCmdPaletteKeybound) {
    window._tlCmdPaletteKeybound = true;
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (modal && !modal.classList.contains('hidden')) close();
        else open();
      }
    });
  }

  window.TunLinkCommandPalette = { open, close };
})();
