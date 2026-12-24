(function () {
  'use strict';

  let lastStatus = null;
  let isFetchingStatus = false;
  const installingIds = new Set();
  const toolProgressMap = new Map(); // toolId -> { status, percent, stage }

  function renderToolProgressHtml(toolId) {
    const st = toolProgressMap.get(String(toolId || ''));
    if (!st || st.status === 'idle') {
      return `<div class="tool-progress-wrap hidden" data-tool-progress="${esc(toolId)}">
        <div class="tool-progress-track"><div class="tool-progress-fill" style="width:0%"></div></div>
        <div class="tool-progress-meta"><span class="tool-progress-stage"></span><span class="tool-progress-pct">0%</span></div>
      </div>`;
    }
    const pct = Math.max(0, Math.min(100, Math.round(Number(st.percent) || 0)));
    const cls = st.status === 'done' ? 'is-done' : (st.status === 'error' ? 'is-error' : 'is-running');
    return `<div class="tool-progress-wrap" data-tool-progress="${esc(toolId)}">
      <div class="tool-progress-track"><div class="tool-progress-fill ${cls}" style="width:${pct}%"></div></div>
      <div class="tool-progress-meta"><span class="tool-progress-stage">${esc(st.stage || '')}</span><span class="tool-progress-pct">${pct}%</span></div>
    </div>`;
  }

  function updateToolCardProgressDom(toolId, state) {
    const cleanId = String(toolId || '').trim();
    if (!cleanId) return;
    if (!state || state.status === 'idle') toolProgressMap.delete(cleanId);
    else toolProgressMap.set(cleanId, state);

    const card = document.querySelector(`#tool-installer-grid .tool-card[data-tool-id="${CSS.escape(cleanId)}"]`);
    if (!card) return;
    const wrap = card.querySelector(`[data-tool-progress="${CSS.escape(cleanId)}"]`);
    if (wrap) {
      if (!state || state.status === 'idle') {
        wrap.classList.add('hidden');
      } else {
        wrap.classList.remove('hidden');
        const pct = Math.max(0, Math.min(100, Math.round(Number(state.percent) || 0)));
        const fill = wrap.querySelector('.tool-progress-fill');
        const stageEl = wrap.querySelector('.tool-progress-stage');
        const pctEl = wrap.querySelector('.tool-progress-pct');
        if (fill) {
          fill.className = `tool-progress-fill ${state.status === 'done' ? 'is-done' : (state.status === 'error' ? 'is-error' : 'is-running')}`;
          fill.style.width = `${pct}%`;
        }
        if (stageEl) stageEl.textContent = state.stage || '';
        if (pctEl) pctEl.textContent = `${pct}%`;
      }
    }
    const installBtn = card.querySelector(`[data-install-tool="${CSS.escape(cleanId)}"]`);
    const pill = card.querySelector('.tool-card-top .pill');
    if (state?.status === 'installing') {
      card.classList.add('is-installing');
      if (installBtn) {
        installBtn.disabled = true;
        installBtn.textContent = '⏳ Đang cài đặt...';
      }
      if (pill) {
        pill.className = 'pill pill-warn';
        pill.textContent = '⏳ Đang cài đặt...';
      }
    } else if (state?.status === 'done') {
      card.classList.remove('is-installing');
      card.classList.add('is-installed');
      if (installBtn) {
        installBtn.disabled = false;
        installBtn.textContent = '🔄 Cài lại';
      }
      if (pill) {
        pill.className = 'pill pill-ok';
        pill.textContent = '✅ Đã cài đặt';
      }
    } else if (state?.status === 'error') {
      card.classList.remove('is-installing');
      if (installBtn) {
        installBtn.disabled = false;
        installBtn.textContent = '⬇️ Cài đặt';
      }
    }
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
    }
  }

  function getEls() {
    return {
      grid: document.getElementById('tool-installer-grid'),
      gpuBadge: document.getElementById('tool-installer-gpu-badge'),
      countBadge: document.getElementById('tool-installer-count-badge'),
      pathHint: document.getElementById('tool-installer-path-hint'),
      refreshBtn: document.getElementById('btn-refresh-tools-status'),
      termWrap: document.getElementById('tool-installer-terminal-wrap'),
      termTitle: document.getElementById('tool-installer-terminal-title'),
      termDot: document.getElementById('tool-installer-terminal-dot'),
      termLog: document.getElementById('tool-installer-terminal-log'),
      termClearBtn: document.getElementById('btn-clear-tool-terminal'),
      termCloseBtn: document.getElementById('btn-close-tool-terminal')
    };
  }

  function appendTerminalLine(text, kind = 'stdout') {
    const { termWrap, termLog } = getEls();
    if (!termWrap || !termLog) return;
    termWrap.classList.remove('hidden');
    const span = document.createElement('span');
    span.className = `tool-log-line ${
      kind === 'stderr'
        ? 'is-stderr'
        : kind === 'sys'
          ? 'is-sys'
          : kind === 'ok'
            ? 'is-ok'
            : ''
    }`;
    span.textContent = `${String(text ?? '')}\n`;
    termLog.appendChild(span);
    termLog.scrollTop = termLog.scrollHeight;
  }

  function setTerminalHeader(title, dotState = 'idle') {
    const { termWrap, termTitle, termDot } = getEls();
    if (termWrap) termWrap.classList.remove('hidden');
    if (termTitle) termTitle.textContent = title;
    if (termDot) {
      termDot.className = 'tool-term-dot';
      if (dotState === 'running') termDot.classList.add('is-running');
      else if (dotState === 'ok') termDot.classList.add('is-ok');
      else if (dotState === 'err') termDot.classList.add('is-err');
    }
  }

  function renderStatus(data) {
    lastStatus = data;
    const { grid, gpuBadge, countBadge, pathHint } = getEls();
    if (!grid) return;

    const tools = Array.isArray(data?.tools) ? data.tools : [];
    const installedCount = tools.filter((t) => t.installed).length;

    if (countBadge) {
      countBadge.textContent = `${installedCount}/${tools.length} Đã cài đặt`;
      countBadge.className = `pill ${installedCount === tools.length && tools.length > 0 ? 'pill-ok' : 'pill-blue'}`;
    }

    if (gpuBadge) {
      if (data?.gpu?.available) {
        gpuBadge.textContent = `🟢 NVIDIA GPU: ${data.gpu.summary}`;
        gpuBadge.className = 'pill pill-ok';
      } else {
        gpuBadge.textContent = '⚪ Không phát hiện NVIDIA GPU';
        gpuBadge.className = 'pill pill-off';
      }
    }

    if (pathHint && data?.toolsDir) {
      pathHint.textContent = `Thư mục cài đặt độc lập (không cần sudo/admin): ${data.toolsDir}`;
    }

    if (tools.length === 0) {
      grid.innerHTML = '<p class="muted small-text">Không có công cụ nào trong manifest.</p>';
      return;
    }

    grid.innerHTML = tools
      .map((tool) => {
        const isInstalling = Boolean(tool.installing || installingIds.has(tool.id));
        const isInstalled = Boolean(tool.installed);
        const gpuBlocked = Boolean(tool.requires_gpu && !tool.gpu_supported);

        let statusPill = '<span class="pill pill-off">Chưa cài đặt</span>';
        if (isInstalling) {
          statusPill = '<span class="pill pill-warn">⏳ Đang cài đặt...</span>';
        } else if (isInstalled) {
          statusPill = '<span class="pill pill-ok">✅ Đã cài đặt</span>';
        }

        const tags = [
          `<span class="tool-tag">${esc(tool.category || 'tool')}</span>`,
          tool.optional ? '<span class="tool-tag">Tùy chọn</span>' : '<span class="tool-tag">Khuyên dùng</span>'
        ];
        if (tool.requires_gpu) {
          tags.push(
            gpuBlocked
              ? '<span class="tool-tag tool-tag-gpu">⚠️ Cần NVIDIA GPU</span>'
              : '<span class="tool-tag">🎮 NVIDIA GPU OK</span>'
          );
        }

        const btnLabel = isInstalling
          ? '⏳ Đang cài đặt...'
          : isInstalled
            ? '🔄 Cài lại'
            : '⬇️ Cài đặt';
        const btnClass = isInstalled ? 'btn btn-secondary btn-xs' : 'btn btn-primary btn-xs';
        const btnDisabled = isInstalling || !tool.installable ? 'disabled' : '';
        const btnTitle = !tool.installable
          ? 'Hệ điều hành này chưa hỗ trợ cài tự động công cụ này'
          : isInstalled
            ? 'Kiểm tra / cài lại công cụ'
            : 'Bấm để tải và cài đặt tự động';

        return `
          <article class="tool-card ${isInstalled ? 'is-installed' : ''} ${isInstalling ? 'is-installing' : ''}" data-tool-id="${esc(tool.id)}">
            <div>
              <div class="tool-card-top">
                <div class="tool-card-title-wrap">
                  <span class="tool-card-icon">${esc(tool.icon || '🧰')}</span>
                  <div>
                    <div class="tool-card-name">${esc(tool.name)}</div>
                    <div class="tool-card-tags">${tags.join('')}</div>
                  </div>
                </div>
                ${statusPill}
              </div>
              <p class="tool-card-desc mt-8">${esc(tool.description)}</p>
            </div>
            <div>
              <div class="tool-card-detail" title="${esc(tool.detail || '')}">
                ${esc(tool.detail || (isInstalled ? 'Sẵn sàng' : 'Chưa cài đặt'))}
              </div>
              <div class="tool-card-footer mt-8">
                <span class="muted small-text">ID: <code>${esc(tool.id)}</code></span>
                <button
                  type="button"
                  class="${btnClass}"
                  data-install-tool="${esc(tool.id)}"
                  title="${esc(btnTitle)}"
                  ${btnDisabled}
                >${btnLabel}</button>
              </div>
              ${isInstalled ? `
              <div class="tool-quick-actions">
                <button type="button" class="btn btn-ghost btn-xs" data-tool-action="recheck" data-tool-id="${esc(tool.id)}">🔍 Kiểm tra lại</button>
                <button type="button" class="btn btn-ghost btn-xs" data-tool-action="copy-id" data-tool-id="${esc(tool.id)}">📋 Copy ID</button>
                ${tool.detail && /[\\/]/.test(String(tool.detail)) ? `<button type="button" class="btn btn-ghost btn-xs" data-tool-action="copy-path" data-tool-path="${esc(tool.detail)}">📂 Copy đường dẫn</button>` : ''}
              </div>` : ''}
              ${renderToolProgressHtml(tool.id)}
            </div>
          </article>
        `;
      })
      .join('');
  }

  async function loadStatus({ force = false, silent = false } = {}) {
    if (isFetchingStatus) return lastStatus;
    isFetchingStatus = true;
    const { grid, refreshBtn } = getEls();
    if (refreshBtn) refreshBtn.disabled = true;
    if (grid && !lastStatus && !silent) {
      grid.innerHTML = '<p class="muted small-text">⏳ Đang kiểm tra các công cụ trên máy...</p>';
    }
    try {
      const res = await fetch(`/api/tools/status${force ? '?refresh=1' : ''}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (grid) {
          grid.innerHTML = `<p class="muted small-text">❌ Không tải được trạng thái công cụ: ${esc(data.error || res.statusText)}</p>`;
        }
        return null;
      }
      renderStatus(data);
      return data;
    } catch (err) {
      if (grid) {
        grid.innerHTML = `<p class="muted small-text">❌ Lỗi kết nối kiểm tra công cụ: ${esc(err.message)}</p>`;
      }
      return null;
    } finally {
      isFetchingStatus = false;
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  function updateLocalToolCardState(updatedTool) {
    if (!lastStatus || !Array.isArray(lastStatus.tools) || !updatedTool?.id) return;
    lastStatus.tools = lastStatus.tools.map((t) =>
      t.id === updatedTool.id ? { ...t, ...updatedTool, installing: false } : t
    );
    renderStatus(lastStatus);
  }

  async function installTool(toolId) {
    const cleanId = String(toolId || '').trim();
    if (!cleanId || installingIds.has(cleanId)) return;

    const toolObj = (lastStatus?.tools || []).find((t) => t.id === cleanId);
    const displayName = toolObj?.name || cleanId;

    installingIds.add(cleanId);
    let estPct = 10;
    updateToolCardProgressDom(cleanId, { status: 'installing', percent: estPct, stage: 'Đang chuẩn bị cài đặt...' });

    const { termLog } = getEls();
    if (termLog) termLog.textContent = '';
    setTerminalHeader(`Terminal cài đặt: ${displayName} (${cleanId})`, 'running');
    appendTerminalLine(`▶ Bắt đầu cài đặt ${displayName}...`, 'sys');

    try {
      const res = await fetch(`/api/tools/install/${encodeURIComponent(cleanId)}`, {
        method: 'POST',
        headers: { Accept: 'text/event-stream' }
      });

      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || !ct.includes('text/event-stream') || !res.body) {
        const errData = await res.json().catch(() => ({}));
        const msg = errData.error || `HTTP ${res.status} ${res.statusText}`;
        setTerminalHeader(`Cài đặt thất bại: ${displayName}`, 'err');
        appendTerminalLine(`❌ Lỗi: ${msg}`, 'stderr');
        notify(`❌ Cài đặt ${displayName} thất bại: ${msg}`);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let sseBuffer = '';
      let finishedEvent = null;

      const handleSseBlock = (block) => {
        const lines = block.split(/\r?\n/);
        let eventName = 'message';
        const dataParts = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataParts.push(line.slice(5).trimStart());
          }
        }
        if (dataParts.length === 0) return;
        let payload = null;
        try {
          payload = JSON.parse(dataParts.join('\n'));
        } catch {
          appendTerminalLine(dataParts.join('\n'), 'stdout');
          return;
        }

        if (eventName === 'start' || payload.type === 'start') {
          estPct = Math.max(estPct, 15);
          updateToolCardProgressDom(cleanId, { status: 'installing', percent: estPct, stage: 'Đang khởi chạy cài đặt...' });
          if (payload.command) {
            appendTerminalLine(`$ ${payload.command}`, 'sys');
          }
        } else if (eventName === 'log' || payload.type === 'log') {
          const lineTxt = String(payload.line || '');
          const pctMatch = lineTxt.match(/(\d{1,3})\s*%/);
          if (pctMatch) {
            const p = Number(pctMatch[1]);
            if (p >= 0 && p <= 99) estPct = Math.max(estPct, p);
          } else {
            estPct = Math.min(90, estPct + 2);
          }
          const stageTxt = /download|fetching|tải/i.test(lineTxt)
            ? 'Đang tải gói...'
            : /extract|unpack|giải nén/i.test(lineTxt)
              ? 'Đang giải nén...'
              : /install|setting up|cài/i.test(lineTxt)
                ? 'Đang cài đặt...'
                : 'Đang xử lý...';
          updateToolCardProgressDom(cleanId, { status: 'installing', percent: estPct, stage: stageTxt });
          appendTerminalLine(lineTxt, payload.stream === 'stderr' ? 'stderr' : 'stdout');
        } else if (eventName === 'error' || payload.type === 'error') {
          updateToolCardProgressDom(cleanId, { status: 'error', percent: 100, stage: `❌ ${String(payload.message || 'Lỗi cài đặt').slice(0, 80)}` });
          setTerminalHeader(`Lỗi cài đặt: ${displayName}`, 'err');
          appendTerminalLine(`❌ ${payload.message || 'Lỗi không xác định'}`, 'stderr');
          notify(`❌ ${displayName}: ${payload.message || 'Cài đặt lỗi'}`);
        } else if (eventName === 'done' || payload.type === 'done') {
          finishedEvent = payload;
          if (payload.ok && payload.installed) {
            updateToolCardProgressDom(cleanId, { status: 'done', percent: 100, stage: '✅ Cài đặt hoàn tất!' });
            setTerminalHeader(`✅ Cài đặt hoàn tất: ${displayName}`, 'ok');
            appendTerminalLine(`✅ Đã cài đặt thành công ${displayName}!`, 'ok');
            notify(`✅ Đã cài đặt xong ${displayName}`);
            setTimeout(() => {
              const cur = toolProgressMap.get(cleanId);
              if (cur?.status === 'done') updateToolCardProgressDom(cleanId, { status: 'idle', percent: 0, stage: '' });
            }, 6000);
          } else {
            updateToolCardProgressDom(cleanId, { status: 'error', percent: 100, stage: `❌ Exit ${payload.exitCode}` });
            setTerminalHeader(`⚠️ Cài đặt kết thúc (exit=${payload.exitCode})`, 'err');
            appendTerminalLine(
              `❌ Quá trình cài đặt kết thúc với mã lỗi ${payload.exitCode}. Kiểm tra log ở trên để biết chi tiết.`,
              'stderr'
            );
            notify(`❌ Cài đặt ${displayName} chưa thành công (exit ${payload.exitCode})`);
          }
          if (payload.tool) {
            updateLocalToolCardState(payload.tool);
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        const blocks = sseBuffer.split(/\r?\n\r?\n/);
        sseBuffer = blocks.pop() || '';
        for (const blk of blocks) {
          if (blk.trim()) handleSseBlock(blk);
        }
      }
      if (sseBuffer.trim()) {
        handleSseBlock(sseBuffer);
      }
      if (!finishedEvent) {
        setTerminalHeader(`Hoàn tất stream: ${displayName}`, 'idle');
      }
    } catch (err) {
      updateToolCardProgressDom(cleanId, { status: 'error', percent: 100, stage: `❌ ${String(err.message || 'Lỗi SSE').slice(0, 80)}` });
      setTerminalHeader(`Lỗi kết nối: ${displayName}`, 'err');
      appendTerminalLine(`❌ Lỗi kết nối SSE: ${err.message}`, 'stderr');
      notify(`❌ Lỗi kết nối khi cài ${displayName}`);
    } finally {
      installingIds.delete(cleanId);
      await loadStatus({ force: true, silent: true });
    }
  }

  function bindEvents() {
    const { grid, refreshBtn, termClearBtn, termCloseBtn, termWrap, termLog } = getEls();
    if (grid && grid.dataset.bound !== '1') {
      grid.dataset.bound = '1';
      grid.addEventListener('click', (e) => {
        const actBtn = e.target.closest('[data-tool-action]');
        if (actBtn) {
          const act = actBtn.getAttribute('data-tool-action');
          if (act === 'recheck') {
            loadStatus({ force: true, silent: true });
            notify('🔍 Đã kiểm tra lại trạng thái công cụ.');
            return;
          }
          if (act === 'copy-id') {
            const tid = actBtn.getAttribute('data-tool-id') || '';
            if (tid && typeof window.tunlinkCopyText === 'function') window.tunlinkCopyText(tid);
            notify(`📋 Đã copy ID: ${tid}`);
            return;
          }
          if (act === 'copy-path') {
            const p = actBtn.getAttribute('data-tool-path') || '';
            if (p && typeof window.tunlinkCopyText === 'function') window.tunlinkCopyText(p);
            notify(`📂 Đã copy đường dẫn công cụ!`);
            return;
          }
        }
        const btn = e.target.closest('[data-install-tool]');
        if (!btn || btn.disabled) return;
        const toolId = btn.getAttribute('data-install-tool');
        if (toolId) installTool(toolId);
      });
    }
    if (refreshBtn && refreshBtn.dataset.bound !== '1') {
      refreshBtn.dataset.bound = '1';
      refreshBtn.addEventListener('click', () => loadStatus({ force: true }));
    }
    if (termClearBtn && termClearBtn.dataset.bound !== '1') {
      termClearBtn.dataset.bound = '1';
      termClearBtn.addEventListener('click', () => {
        if (termLog) termLog.textContent = '';
      });
    }
    if (termCloseBtn && termCloseBtn.dataset.bound !== '1') {
      termCloseBtn.dataset.bound = '1';
      termCloseBtn.addEventListener('click', () => {
        if (termWrap) termWrap.classList.add('hidden');
      });
    }
  }

  function onTabShown() {
    bindEvents();
    loadStatus({ force: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindEvents);
  } else {
    bindEvents();
  }

  window.TunLinkToolInstaller = {
    loadStatus,
    installTool,
    onTabShown
  };
})();
