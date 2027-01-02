(() => {
  'use strict';

  const isNative = (() => {
    try {
      const qs = new URLSearchParams(window.location.search);
      return qs.get('native') === '1' || Boolean(window.TunLinkNative);
    } catch {
      return Boolean(window.TunLinkNative);
    }
  })();

  const state = {
    authenticated: false,
    activeTab: 'chat', // 'chat' | 'hub'
    mode: localStorage.getItem('ma_mode_v1') || 'swarm', // 'swarm' | 'direct'
    conversationId: localStorage.getItem('ma_conv_v1') || '',
    workspaceKey: localStorage.getItem('ma_ws_v1') || '',
    chatState: null,
    pendingAttachments: [],
    uploading: false,
    sending: false,
    pinnedToLatest: true,
    pollTimer: null,
    lastMsgFp: '',
    lastHubFp: '',
    recording: false,
    mediaRecorder: null,
    mediaChunks: [],
    speechRec: null,
    speakingMsgId: '',
    openSheetId: '',
    drawerOpen: false,
    toastTimer: null,
    failCount: 0,
    lastCodeTexts: [],
    profiles: [],
    activeProfileSlug: 'default',
    activeSwarmId: 'local',
    devSummary: null,
    lastDevFetchAt: 0
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function showToast(msg, duration = 2400) {
    const el = $('ma-toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function getMobileClientId() {
    try {
      return window.TunLinkProfileSession?.getClientId?.() || '';
    } catch {}
    return '';
  }

  function getActiveProfileToken() {
    try {
      return window.TunLinkProfileSession?.getToken?.(state.activeProfileSlug || 'default', state.activeSwarmId || 'local') || '';
    } catch {}
    return '';
  }

  function getProfileAuthHeaders() {
    try {
      if (window.TunLinkProfileSession?.getAuthHeaders) {
        return window.TunLinkProfileSession.getAuthHeaders(state.activeProfileSlug || '', state.activeSwarmId || 'local') || {};
      }
    } catch {}
    return {};
  }

  async function safeFetchJson(url, opts = {}) {
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        ...opts,
        headers: {
          Accept: 'application/json',
          ...getProfileAuthHeaders(),
          ...(opts.headers || {})
        }
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      return { ok: false, status: 0, data: { error: err?.message || 'Lỗi kết nối mạng' } };
    }
  }

  function setConnBanner(visible, text = '') {
    const b = $('ma-conn-banner');
    const t = $('ma-conn-banner-text');
    if (!b || !t) return;
    if (visible) {
      t.textContent = text || 'Không kết nối được tới Hub PC — đang thử lại...';
      b.classList.remove('hidden');
    } else {
      b.classList.add('hidden');
    }
  }

  function isJobRunning(job) {
    return Boolean(job && ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(job.status));
  }

  function getActiveRunningJob() {
    const jobs = state.chatState?.jobs || [];
    return jobs.find((j) => isJobRunning(j) && (!state.conversationId || !j.conversationId || j.conversationId === state.conversationId)) || null;
  }

  function copyText(text) {
    const s = String(text || '');
    if (window.TunLinkNative && typeof window.TunLinkNative.copyText === 'function') {
      try {
        window.TunLinkNative.copyText(s);
        showToast('✅ Đã sao chép');
        return;
      } catch {}
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(s).then(
        () => showToast('✅ Đã sao chép'),
        () => fallbackCopy(s)
      );
      return;
    }
    fallbackCopy(s);
  }

  function fallbackCopy(s) {
    try {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('✅ Đã sao chép');
    } catch {
      showToast('⚠️ Không sao chép được');
    }
  }

  /* XSS-safe Markdown renderer */
  function renderMarkdown(rawText) {
    const src = String(rawText || '');
    const renderApi = window.TunLinkChatRender;
    if (renderApi && typeof renderApi.renderOrderedSafeMarkdown === 'function') {
      const html = renderApi.renderOrderedSafeMarkdown(src, {
        esc,
        renderInlineMarkdown: (escapedText) => {
          let s = String(escapedText || '');
          s = s.replace(/`([^`\n]+)`/g, '<code class="ma-inline-code">$1</code>');
          s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
          s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
          s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
          s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
          return s;
        },
        renderCodeBlock: (lang, codeRaw) => {
          const cleanCode = String(codeRaw || '').replace(/\n$/, '');
          const idx = state.lastCodeTexts.length;
          state.lastCodeTexts.push(cleanCode);
          return `<div class="ma-code-block"><div class="ma-code-head"><span>${esc(lang || 'code')}</span><button type="button" class="ma-copy-btn" data-copy-idx="${idx}">📋 Copy</button></div><pre><code>${esc(cleanCode)}</code></pre></div>`;
        }
      });
      return `<div class="ma-md">${html}</div>`;
    }
    const codeBlocks = [];
    // 1. Pull out fenced code blocks before escaping
    const withPlaceholders = src.replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
      const idx = state.lastCodeTexts.length;
      state.lastCodeTexts.push(code.replace(/\n$/, ''));
      const html = `<div class="ma-code-block"><div class="ma-code-head"><span>${esc(lang || 'code')}</span><button type="button" class="ma-copy-btn" data-copy-idx="${idx}">📋 Copy</button></div><pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`;
      const token = `\u0000CODE${codeBlocks.length}\u0000`;
      codeBlocks.push(html);
      return token;
    });

    // 2. Escape remaining HTML
    let html = esc(withPlaceholders);

    // 3. Inline code
    html = html.replace(/`([^`\n]+)`/g, '<code class="ma-inline-code">$1</code>');
    // 4. Bold & italic
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    // 5. Safe http(s) links
    html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    html = html.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');

    // 6. Block-level formatting (headings, lists, blockquotes, paragraphs)
    const lines = html.split('\n');
    const out = [];
    let inUl = false;
    let inOl = false;
    const closeLists = () => {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    };

    for (const line of lines) {
      const trim = line.trim();
      if (/^\u0000CODE\d+\u0000$/.test(trim)) {
        closeLists();
        out.push(trim);
        continue;
      }
      if (!trim) {
        closeLists();
        continue;
      }
      const h = line.match(/^(#{1,4})\s+(.+)$/);
      if (h) {
        closeLists();
        const lvl = h[1].length;
        out.push(`<h${lvl}>${h[2]}</h${lvl}>`);
        continue;
      }
      const bq = line.match(/^&gt;\s?(.*)$/);
      if (bq) {
        closeLists();
        out.push(`<blockquote>${bq[1]}</blockquote>`);
        continue;
      }
      const ul = line.match(/^[-*]\s+(.+)$/);
      if (ul) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push(`<li>${ul[1]}</li>`);
        continue;
      }
      const ol = line.match(/^(\d+)[.)]\s+(.+)$/);
      if (ol) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        const num = parseInt(ol[1], 10) || 1;
        if (!inOl) { out.push(num === 1 ? '<ol>' : `<ol start="${num}">`); inOl = true; }
        out.push(`<li value="${num}">${ol[2]}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${line}</p>`);
    }
    closeLists();

    let result = out.join('');
    result = result.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codeBlocks[Number(i)] || '');
    return `<div class="ma-md">${result}</div>`;
  }

  /* Overlay controls (Drawer + Sheets) */
  function updateBackdrop() {
    const bd = $('ma-backdrop');
    if (!bd) return;
    bd.classList.toggle('hidden', !state.drawerOpen && !state.openSheetId);
  }

  function openDrawer() {
    closeAllSheets(false);
    state.drawerOpen = true;
    const d = $('ma-drawer');
    d?.classList.add('open');
    d?.setAttribute('aria-hidden', 'false');
    renderDrawerConversations();
    updateBackdrop();
  }

  function closeDrawer(updateBd = true) {
    state.drawerOpen = false;
    const d = $('ma-drawer');
    d?.classList.remove('open');
    d?.setAttribute('aria-hidden', 'true');
    if (updateBd) updateBackdrop();
  }

  function openSheet(id) {
    closeDrawer(false);
    if (state.openSheetId && state.openSheetId !== id) {
      const prev = $(state.openSheetId);
      prev?.classList.remove('open');
      prev?.setAttribute('aria-hidden', 'true');
    }
    state.openSheetId = id;
    const el = $(id);
    el?.classList.add('open');
    el?.setAttribute('aria-hidden', 'false');
    if (id === 'ma-model-sheet') renderModelSheet();
    if (id === 'ma-project-sheet') renderProjectSheet();
    if (id === 'ma-settings-sheet') renderSettingsSheet();
    if (id === 'ma-pair-sheet') loadPairInvite();
    updateBackdrop();
  }

  function closeAllSheets(updateBd = true) {
    document.querySelectorAll('.ma-sheet.open').forEach((s) => {
      s.classList.remove('open');
      s.setAttribute('aria-hidden', 'true');
    });
    state.openSheetId = '';
    if (updateBd) updateBackdrop();
  }

  function closeAllOverlays() {
    closeDrawer(false);
    closeAllSheets(false);
    updateBackdrop();
  }

  /* Tab switching */
  function setActiveTab(tab) {
    const next = tab === 'hub' ? 'hub' : 'chat';
    state.activeTab = next;
    $('view-chat')?.classList.toggle('active', next === 'chat');
    $('view-hub')?.classList.toggle('active', next === 'hub');
    document.querySelectorAll('#ma-pwa-nav .ma-nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === next);
    });
    if (next === 'hub') {
      renderHubView(true);
    }
  }

  /* Active Workspace / Project */
  function getActiveProject() {
    if (!state.workspaceKey) return null;
    const cat = state.chatState?.projectCatalog || [];
    return cat.find((p) => p.workspaceKey === state.workspaceKey) || null;
  }

  /* Model label helper */
  function getCurrentLeadDisplay() {
    const lead = state.chatState?.leadAi || {};
    const roster = state.chatState?.roster || [];
    if (!lead.nodeId || lead.nodeId === '__auto__' || lead.engine === 'auto-smart') {
      return { icon: '✨', label: 'Auto Swarm' };
    }
    const r = roster.find((n) => n.nodeId === lead.nodeId);
    const nodeName = r?.nodeName || '';
    if (lead.engine === 'local-ai') {
      return { icon: '🧠', label: lead.model || `Ollama (${nodeName})` };
    }
    if (lead.engine === 'strata') return { icon: '⚡', label: `Strata: ${lead.model || 'auto'}` };
    if (lead.engine === 'basalt') return { icon: '🪨', label: `Basalt: ${lead.model || 'auto'}` };
    if (lead.engine === 'magnitude') return { icon: '🧲', label: `Magnitude: ${lead.model || 'auto'}` };
    if (lead.engine === 'external-api') return { icon: '☁️', label: `Cloud API` };
    if (lead.engine === 'web-ai') return { icon: '🌐', label: `Web AI` };
    if (lead.engine === 'auto-rotate') return { icon: '🔄', label: `Auto-Rotate` };
    const cliNames = { agy: 'Antigravity', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', codex: 'Codex', openclaw: 'OpenClaw', hermes: 'Hermes' };
    return { icon: '⚡', label: cliNames[lead.engine] || lead.model || lead.engine || 'Local AI' };
  }

  function renderHeaderAndContext() {
    const st = state.chatState;
    if (!st) return;

    const lead = getCurrentLeadDisplay();
    $('ma-model-pill-icon').textContent = lead.icon;
    $('ma-model-pill-label').textContent = lead.label;

    const nodes = st.liveMatrix?.nodes || [];
    const realNodes = nodes.filter((n) => n && n.nodeId !== '__external_api__');
    const onlineCnt = realNodes.filter((n) => n.online).length;
    const dot = $('ma-hub-dot');
    dot.classList.toggle('online', onlineCnt > 0);
    dot.classList.toggle('offline', realNodes.length > 0 && onlineCnt === 0);
    $('ma-hub-pill-label').textContent = realNodes.length > 0 ? `${onlineCnt}/${realNodes.length} PC` : (st.nodeName || 'Hub');

    const proj = getActiveProject();
    $('ma-project-label').textContent = proj ? `${proj.projectName}` : 'Theo máy';
    $('ma-mode-label').textContent = state.mode === 'direct' ? '⚡ Local AI' : '🤖 Swarm';

    const ctxPct = Number(st.contextUsage?.percent ?? st.contextUsage?.usedPercent ?? 0);
    $('ma-ctx-label').textContent = Number.isFinite(ctxPct) ? `Ctx ${Math.round(ctxPct)}%` : 'Ctx 0%';

    $('ma-drawer-hub-name').textContent = st.nodeName || 'TunLink Hub';
    $('ma-drawer-ver').textContent = st.version ? `v${st.version}` : '';

    // Send / Stop toggle
    const running = getActiveRunningJob();
    const sendBtn = $('btn-send');
    if (running && !$('ma-input').value.trim() && state.pendingAttachments.length === 0) {
      sendBtn.textContent = '⏹';
      sendBtn.classList.add('stop');
      sendBtn.setAttribute('aria-label', 'Dừng tác vụ đang chạy');
    } else {
      sendBtn.textContent = state.sending ? '…' : '➤';
      sendBtn.classList.remove('stop');
      sendBtn.setAttribute('aria-label', 'Gửi lệnh');
    }
  }

  function renderStepsCard(steps, msgDownloads, job, activeRun) {
    const hasSteps = Array.isArray(steps) && steps.length > 0;
    const hasDls = Array.isArray(msgDownloads) && msgDownloads.length > 0;
    if (!hasSteps && !hasDls) return '';
    if (!activeRun && !hasDls) return '';

    const doneCnt = hasSteps ? steps.filter((s) => s.status === 'done' || s.status === 'warning').length : 0;
    const pct = hasSteps ? Math.max(10, Math.round((doneCnt / steps.length) * 100)) : 50;
    const elapsedSec = activeRun && job?.startedAt ? Math.max(0, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000)) : 0;
    const lastBeat = activeRun ? Date.parse(job?.lastActivityAt || job?.startedAt || '') : NaN;
    const idleSec = Number.isFinite(lastBeat) ? Math.max(0, Math.round((Date.now() - lastBeat) / 1000)) : 0;
    const isStalled = activeRun && idleSec >= 60;

    const actions = activeRun ? `
      <div class="ma-steps-actions">
        ${isStalled && job?.id ? `<button type="button" class="ma-btn ma-btn-warn ma-btn-sm" data-resume-job="${esc(job.id)}">▶ Tiếp</button>` : ''}
        <button type="button" class="ma-btn ma-btn-danger ma-btn-sm" data-stop-job="${esc(job?.id || '')}">⏹ Dừng</button>
      </div>` : '';

    const rows = hasSteps ? steps.map((s) => {
      const ic = s.status === 'done' ? '✅' : s.status === 'error' ? '❌' : s.status === 'cancelled' ? '⏹' : s.status === 'warning' ? '⚠️' : s.status === 'running' ? '⏳' : '🕒';
      return `<div class="ma-step-row st-${esc(s.status || 'pending')}"><span>${ic}</span><span>${esc(s.title)}${s.detail ? ` <span class="ma-step-detail">(${esc(s.detail)})</span>` : ''}</span></div>`;
    }).join('') : '';

    const dls = hasDls ? msgDownloads.map((d) => {
      const p = Number.isFinite(Number(d.percent)) ? ` ${Math.round(Number(d.percent))}%` : '';
      return `<div class="ma-dl-row">⬇️ ${esc(d.label || 'Đang tải')}${p}${d.detail ? ` • ${esc(d.detail)}` : ''}</div>`;
    }).join('') : '';

    return `
      <div class="ma-steps-card">
        <div class="ma-steps-head">
          <span>${activeRun ? (isStalled ? '⚠️ Tạm chậm' : '⚡ Đang thực thi') : '⬇️ Tải xuống'}${hasSteps ? ` ${doneCnt}/${steps.length}` : ''}${elapsedSec > 0 ? ` • ${elapsedSec}s` : ''}</span>
          ${actions}
        </div>
        ${hasSteps ? `<div class="ma-bar"><div class="ma-bar-fill${activeRun && pct < 20 ? ' pulse' : ''}" style="width:${pct}%"></div></div>` : ''}
        ${rows}${dls}
      </div>`;
  }

  function renderSubtasksCard(job) {
    if (!job || !Array.isArray(job.subtasks) || job.subtasks.length === 0) return '';
    const subs = job.subtasks;
    const termSubs = new Set(['done', 'warning', 'error', 'failed', 'cancelled']);
    const hasErr = subs.some((s) => s && (s.status === 'error' || s.status === 'failed'));
    const hasWarn = subs.some((s) => s && s.status === 'warning');
    const allTerm = subs.every((s) => termSubs.has(String(s?.status || '')));
    const st = String(job.status || '').toLowerCase();
    let pillClass = 'ma-pill-run';
    let pillTxt = 'Đang xử lý';
    if (st === 'error' || st === 'failed') { pillClass = 'ma-pill-err'; pillTxt = 'Thất bại'; }
    else if (['warning', 'partial', 'partial_failure', 'completed_with_errors'].includes(st) || (st === 'done' && hasErr)) {
      pillClass = 'ma-pill-warn'; pillTxt = 'Hoàn tất có lỗi';
    } else if (st === 'cancelled') { pillClass = 'ma-pill-err'; pillTxt = 'Đã dừng'; }
    else if (st === 'done') { pillClass = 'ma-pill-done'; pillTxt = 'Hoàn thành'; }
    else if (allTerm && !['reviewing', 'syncing', 'verifying'].includes(st)) {
      const doneCnt = subs.filter((s) => s.status === 'done').length;
      if (doneCnt === 0 && !hasWarn && hasErr) { pillClass = 'ma-pill-err'; pillTxt = 'Thất bại'; }
      else if (hasErr || hasWarn) { pillClass = 'ma-pill-warn'; pillTxt = 'Hoàn tất có lỗi'; }
      else { pillClass = 'ma-pill-done'; pillTxt = 'Hoàn thành'; }
    }
    const items = subs.map((s) => {
      const ic = s.status === 'done' ? '✅' : s.status === 'warning' ? '⚠️' : (s.status === 'error' || s.status === 'failed') ? '❌' : s.status === 'cancelled' ? '⏹' : s.status === 'running' ? '⏳' : '🕒';
      const preview = s.output || s.stderr || s.error || '';
      return `
        <div class="ma-subtask">
          <div class="ma-subtask-top">
            <strong>${ic} ${esc(s.title)}</strong>
            <span class="ma-subtask-node">${esc(s.targetNodeName || '')}</span>
          </div>
          ${s.modifiedFiles?.length ? `<div class="ma-subtask-files">📝 ${esc(s.modifiedFiles.join(', '))}</div>` : ''}
          ${preview ? `<div class="ma-subtask-out">${esc(String(preview).slice(0, 260))}</div>` : ''}
        </div>`;
    }).join('');
    return `
      <div class="ma-subtasks-card">
        <div class="ma-subtasks-head">
          <span>🔀 Phân bổ Swarm (${job.subtasks.length})</span>
          <span class="ma-pill ${pillClass}">${pillTxt}</span>
        </div>
        ${items}
      </div>`;
  }

  function renderMessages() {
    const stream = $('ma-chat-stream');
    if (!stream || !state.chatState) return;
    const messages = state.chatState.messages || [];
    const jobs = state.chatState.jobs || [];
    const jobMap = new Map(jobs.map((j) => [j.id, j]));

    const fp = JSON.stringify({
      c: state.conversationId,
      m: messages.map((x) => [x.id, x.text?.length, x.updatedAt || x.createdAt, x.meta?.status, (x.meta?.steps || []).map((s) => s.status).join('')]),
      j: jobs.slice(0, 10).map((j) => [j.id, j.status, j.finishedAt, (j.subtasks || []).map((s) => `${s.status}:${s.output?.length || 0}`)]),
      sp: state.speakingMsgId,
      tick: jobs.some((j) => isJobRunning(j)) ? Math.floor(Date.now() / 3000) : 0
    });
    if (fp === state.lastMsgFp) return;
    state.lastMsgFp = fp;

    if (messages.length === 0) {
      stream.innerHTML = `
        <div class="ma-welcome">
          <div class="ma-welcome-glow">✨</div>
          <h2>TunLink Local AI</h2>
          <p>Điều khiển Local AI &amp; AI Swarm trong Hub của bạn trực tiếp từ điện thoại.</p>
          <div class="ma-quick-grid">
            <button type="button" class="ma-quick-card" data-prompt="Kiểm tra tình trạng Hub, các máy đang online, GPU/VRAM và tài nguyên hiện tại.">
              <span class="ma-q-icon">📊</span>
              <span class="ma-q-title">Tình trạng Hub &amp; GPU</span>
              <span class="ma-q-desc">Xem máy online, tải CPU/VRAM</span>
            </button>
            <button type="button" class="ma-quick-card" data-prompt="Liệt kê các model Local AI (Ollama/Strata/Basalt/Magnitude) đang cài và đang nạp trên toàn bộ Hub.">
              <span class="ma-q-icon">🧠</span>
              <span class="ma-q-title">Kiểm tra Local AI</span>
              <span class="ma-q-desc">Model đã cài &amp; đang nạp VRAM</span>
            </button>
            <button type="button" class="ma-quick-card" data-prompt="Tóm tắt tiến độ công việc gần nhất trên dự án hiện tại và gợi ý bước tiếp theo.">
              <span class="ma-q-icon">🚀</span>
              <span class="ma-q-title">Tiếp tục dự án</span>
              <span class="ma-q-desc">Rà soát việc đang làm dở</span>
            </button>
            <button type="button" class="ma-quick-card" data-prompt="Tự kiểm tra các lỗi hoặc vấn đề đang mở trong hệ thống Hub và đề xuất cách sửa.">
              <span class="ma-q-icon">🛠️</span>
              <span class="ma-q-title">Tự kiểm tra &amp; sửa lỗi</span>
              <span class="ma-q-desc">Phát hiện &amp; xử lý vấn đề mở</span>
            </button>
          </div>
        </div>`;
      return;
    }

    const renderApi = window.TunLinkChatRender;
    const prevScrollTop = stream.scrollTop;
    const shouldStick = renderApi && typeof renderApi.computeShouldAutoScroll === 'function'
      ? renderApi.computeShouldAutoScroll({
          scrollHeight: stream.scrollHeight,
          scrollTop: stream.scrollTop,
          clientHeight: stream.clientHeight,
          userJustSent: Boolean(state.userJustSent),
          initialLoad: state.lastRenderedConvId !== state.conversationId,
          thresholdPx: 120
        })
      : Boolean(state.pinnedToLatest);

    if (state.lastRenderedConvId !== state.conversationId) {
      state.lastRenderedConvId = state.conversationId;
      stream.innerHTML = '';
    }

    const buildMobileMsg = (m) => {
      if (m.role === 'system' && m.meta?.kind === 'context-reset') {
        return { cls: 'ma-divider', html: `🧹 Đã xóa ngữ cảnh (${esc(formatTime(m.createdAt))})` };
      }
      const isUser = m.role === 'user';
      const job = m.jobId ? jobMap.get(m.jobId) : null;
      const msgStatus = m.meta?.status || job?.status || '';
      const activeRun = ['planning', 'running', 'reviewing', 'syncing', 'verifying'].includes(msgStatus);
      const steps = Array.isArray(m.meta?.steps) && m.meta.steps.length > 0
        ? m.meta.steps
        : (Array.isArray(job?.progressSteps) ? job.progressSteps : []);
      const dls = Array.isArray(job?.downloads) && job.downloads.length > 0
        ? job.downloads
        : (Array.isArray(m.meta?.downloads) ? m.meta.downloads : []);

      const attsHtml = Array.isArray(m.attachments) && m.attachments.length > 0
        ? `<div class="ma-msg-atts">${m.attachments.map((a) => {
            if (!a?.url) return '';
            return a.kind === 'video'
              ? `<video src="${esc(a.url)}" controls playsinline preload="metadata"></video>`
              : `<img src="${esc(a.url)}" alt="${esc(a.name || 'ảnh')}" loading="lazy" />`;
          }).join('')}</div>`
        : '';

      if (isUser) {
        return {
          cls: 'ma-msg ma-msg-user',
          html: `<div class="ma-msg-meta"><span>${esc(m.sender || 'Bạn')} • ${esc(formatTime(m.createdAt))}</span></div><div class="ma-bubble">${esc(m.text)}${attsHtml}</div>`
        };
      }

      const stepsHtml = renderStepsCard(steps, dls, job, activeRun);
      const subHtml = renderSubtasksCard(job);
      const isSpk = state.speakingMsgId === m.id;
      const speakBtn = m.text ? `<button type="button" class="ma-speak-btn" data-speak-id="${esc(m.id)}">${isSpk ? '⏹ Dừng' : '🔊 Nghe'}</button>` : '';
      const contentHtml = m.text ? renderMarkdown(m.text) : (activeRun ? '<em style="color:var(--text-dim)">Đang suy nghĩ...</em>' : '');
      const senderLabel = m.sender || (job?.leadModel ? `🤖 ${job.leadModel}` : '🤖 TunLink AI');

      return {
        cls: 'ma-msg ma-msg-assistant',
        html: `<div class="ma-msg-meta"><span>${esc(senderLabel)} • ${esc(formatTime(m.updatedAt || m.createdAt))}</span>${speakBtn}</div>${stepsHtml}<div class="ma-bubble">${contentHtml}${attsHtml}</div>${subHtml}`
      };
    };

    const items = messages.map((m, idx) => {
      const id = m.id || `m-${idx}`;
      const job = m.jobId ? jobMap.get(m.jobId) : null;
      const uiState = { isSpeaking: state.speakingMsgId === m.id };
      const renderKey = renderApi && typeof renderApi.computeMessageRenderKey === 'function'
        ? renderApi.computeMessageRenderKey(m, job, uiState)
        : JSON.stringify([id, m.text, m.updatedAt || m.createdAt, m.meta?.status, job?.status, uiState]);
      return { id, renderKey, msg: m };
    });

    if (renderApi && typeof renderApi.reconcileMessageList === 'function') {
      renderApi.reconcileMessageList(stream, items, {
        createNode: (item) => {
          const built = buildMobileMsg(item.msg);
          const el = document.createElement('div');
          el.className = built.cls;
          el.innerHTML = built.html;
          return el;
        },
        updateNode: (el, item) => {
          const built = buildMobileMsg(item.msg);
          el.className = built.cls;
          if (el.innerHTML !== built.html) el.innerHTML = built.html;
        }
      });
    } else {
      stream.innerHTML = '';
      for (const item of items) {
        const built = buildMobileMsg(item.msg);
        const el = document.createElement('div');
        el.className = built.cls;
        el.setAttribute('data-msg-id', item.id);
        el.innerHTML = built.html;
        stream.appendChild(el);
      }
    }

    if (shouldStick) {
      state.userJustSent = false;
      scrollToLatest(false);
    } else if (Math.abs(stream.scrollTop - prevScrollTop) > 1) {
      stream.scrollTop = prevScrollTop;
    }
  }

  function scrollToLatest(smooth = false) {
    const stream = $('ma-chat-stream');
    if (!stream) return;
    stream.scrollTo({ top: stream.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    state.pinnedToLatest = true;
    $('btn-jump-latest')?.classList.add('hidden');
  }

  function formatUptimeShort(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}g ${m}p`;
    if (m > 0) return `${m}p`;
    return `${s}s`;
  }

  function formatDurationShort(ms) {
    const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}p${r}s` : `${s}s`;
  }

  async function loadDevSummary(force = false) {
    const now = Date.now();
    if (!force && state.devSummary && now - state.lastDevFetchAt < 5000) {
      return;
    }
    state.lastDevFetchAt = now;
    const res = await safeFetchJson('/api/tunlink-dev/summary');
    if (res.ok && res.data) {
      state.devSummary = res.data;
      renderDevMonitor();
    } else if (!state.devSummary) {
      state.devSummary = { ok: false, running: false, error: res.data?.error || 'Không tải được dữ liệu' };
      renderDevMonitor();
    }
  }

  function renderDevMonitor() {
    const el = $('ma-dev-monitor');
    if (!el) return;
    const d = state.devSummary;
    if (!d) {
      el.innerHTML = '<div class="ma-empty-note">Đang tải trạng thái TunLink-Dev...</div>';
      return;
    }
    if (!d.running) {
      el.innerHTML = `<div class="ma-dev-card ma-dev-offline">
        <div class="ma-dev-top">
          <span class="ma-dev-badge off">🔴 Đang tắt</span>
          <span class="ma-dev-meta">${esc(d.error || 'Offline')}</span>
        </div>
      </div>`;
      return;
    }

    const hostTxt = d.hostNodeName ? `${d.hostNodeName} • ` : '';
    const loopTxt = d.loopRunning ? 'Loop ON' : 'Loop OFF';
    const upTxt = formatUptimeShort(d.uptimeSec);
    const verTxt = d.targetVersion ? `→ v${d.targetVersion}` : '';
    const stats = d.stats || { approved: 0, failed: 0, total: 0 };

    const activeRuns = Array.isArray(d.activeRuns) ? d.activeRuns : [];
    const activeWorkers = Array.isArray(d.activeWorkers) ? d.activeWorkers : [];
    const runsHtml = activeRuns.length === 0
      ? '<div class="ma-dev-empty">Không có task đang chạy.</div>'
      : activeRuns.map((r) => {
          const workers = activeWorkers.filter((w) => w.runId === r.id);
          const wTxt = workers.length > 0
            ? `<div class="ma-dev-workers">${workers.map((w) => `<span class="ma-dev-chip">${esc(w.nodeName || w.role)}${w.model ? ` • ${esc(w.model)}` : ''}</span>`).join('')}</div>`
            : '';
          const filesTxt = r.targetFiles?.length
            ? `<div class="ma-dev-files">${esc(r.targetFiles.join(', '))}</div>`
            : '';
          return `<div class="ma-dev-item">
            <div class="ma-dev-item-head">
              <strong>Lane ${esc(r.lane ?? '-')} • ${esc(r.stage || 'running')}</strong>
              <span class="ma-dev-time">R${esc(r.round ?? 0)}</span>
            </div>
            <div class="ma-dev-goal">${esc(r.goal || r.id)}</div>
            ${filesTxt}${wTxt}
          </div>`;
        }).join('');

    const nodes = Array.isArray(d.activeNodes) ? d.activeNodes : [];
    const onlineNodes = nodes.filter((n) => n.online || n.busy);
    const nodesHtml = onlineNodes.length === 0
      ? '<div class="ma-dev-empty">Chưa có node hoạt động.</div>'
      : `<div class="ma-dev-nodes">${onlineNodes.map((n) => {
          const dot = n.busy ? '🟡' : '🟢';
          const gpu = n.gpuUtilPercent !== null && n.gpuUtilPercent !== undefined ? ` • GPU ${n.gpuUtilPercent}%` : '';
          return `<span class="ma-dev-node${n.busy ? ' busy' : ''}">${dot} <strong>${esc(n.nodeName)}</strong>${n.activeTaskCount ? ` (${n.activeTaskCount})` : ''}${n.activeModel ? ` • ${esc(n.activeModel)}` : ''}${esc(gpu)}</span>`;
        }).join('')}</div>`;

    const history = (Array.isArray(d.history) ? d.history : []).slice(0, 6);
    const histHtml = history.length === 0
      ? '<div class="ma-dev-empty">Chưa có lịch sử hoàn thành.</div>'
      : history.map((h) => {
          const ok = h.status === 'approved' || h.status === 'done' || h.status === 'ok';
          const icon = ok ? '✅' : '❌';
          const dur = h.durationMs ? formatDurationShort(h.durationMs) : '';
          const meta = h.commit ? `#${h.commit}` : (h.changedFiles?.length ? h.changedFiles[0] : (h.error || h.status));
          return `<div class="ma-dev-hist-row">
            <span class="ma-dev-hist-icon">${icon}</span>
            <div class="ma-dev-hist-body">
              <div class="ma-dev-hist-goal">${esc(h.goal || h.id)}</div>
              <div class="ma-dev-hist-meta">${esc(formatTime(h.finishedAt))}${dur ? ` • ${esc(dur)}` : ''} • ${esc(meta)}</div>
            </div>
          </div>`;
        }).join('');

    el.innerHTML = `<div class="ma-dev-card">
      <div class="ma-dev-top">
        <span class="ma-dev-badge on">🟢 Đang chạy</span>
        <span class="ma-dev-meta">${esc(hostTxt)}${esc(loopTxt)} • ${esc(upTxt)} ${esc(verTxt)}</span>
      </div>
      <div class="ma-dev-stats">✅ ${stats.approved} &nbsp;•&nbsp; ❌ ${stats.failed} &nbsp;•&nbsp; ${stats.total} lượt</div>
      <div class="ma-dev-subhead">⚡ Đang làm (${activeRuns.length})</div>
      ${runsHtml}
      <div class="ma-dev-subhead">🖥️ Node hoạt động (${onlineNodes.length}/${nodes.length})</div>
      ${nodesHtml}
      <div class="ma-dev-subhead">📜 Lịch sử hoàn thành</div>
      ${histHtml}
    </div>`;
  }

  /* Hub & Local AI Control View */
  function renderHubView(force = false) {
    loadDevSummary(force);
    const st = state.chatState;
    if (!st) return;
    const fp = JSON.stringify({
      m: st.liveMatrix?.nodes?.map((n) => [n.nodeId, n.online, n.activeModel, n.state, n.loadedModels?.length, n.installedModels?.length]),
      j: (st.jobs || []).slice(0, 8).map((j) => [j.id, j.status, j.finishedAt]),
      t: (st.dailyTasks?.tasks || []).map((t) => [t.id, t.enabled, t.lastRunAt]),
      lead: st.leadAi
    });
    if (!force && fp === state.lastHubFp) return;
    state.lastHubFp = fp;

    const nodes = (st.liveMatrix?.nodes || []).filter((n) => n && n.nodeId !== '__external_api__');
    const onlineCnt = nodes.filter((n) => n.online).length;
    const totalModels = nodes.reduce((sum, n) => sum + (n.installedModels?.length || 0) + (n.strataModels?.length || 0) + (n.basaltModels?.length || 0) + (n.magnitudeModels?.length || 0), 0);
    const activeJobs = (st.jobs || []).filter((j) => isJobRunning(j));

    $('ma-hub-title').textContent = st.nodeName || 'TunLink Hub';
    $('ma-hub-sub').textContent = `Phiên bản v${st.version || '--'} • ${st.chatSource?.mode === 'host-proxy' ? 'Đồng bộ qua Host' : 'Trực tiếp từ Hub'}`;
    $('kpi-online').textContent = `${onlineCnt}/${nodes.length}`;
    $('kpi-models').textContent = String(totalModels);
    $('kpi-jobs').textContent = String(activeJobs.length);

    const lead = st.leadAi || {};
    const nodesEl = $('ma-hub-nodes');
    if (nodes.length === 0) {
      nodesEl.innerHTML = '<div class="ma-empty-note">Chưa có máy tính nào trong Hub.</div>';
    } else {
      nodesEl.innerHTML = nodes.map((n) => {
        const online = Boolean(n.online);
        const loadedSet = new Set((n.loadedModels || []).map((m) => m.name));
        const specParts = [];
        if (n.gpu) specParts.push(n.gpu);
        if (n.vramGb) specParts.push(`${n.vramGb}GB VRAM`);
        if (n.ramGb) specParts.push(`${n.ramGb}GB RAM`);
        const spec = specParts.join(' • ') || (n.platform || 'Node');

        const modelChips = [];
        for (const m of n.installedModels || []) {
          const isLoaded = loadedSet.has(m);
          const isAct = lead.nodeId === n.nodeId && lead.engine === 'local-ai' && lead.model === m;
          const lm = (n.loadedModels || []).find((x) => x.name === m);
          const vramTxt = lm?.vramGb ? ` (${lm.vramGb}G)` : '';
          modelChips.push(`<button type="button" class="ma-model-chip${isLoaded ? ' loaded' : ''}${isAct ? ' active' : ''}" data-pick-node="${esc(n.nodeId)}" data-pick-engine="local-ai" data-pick-model="${esc(m)}">${isLoaded ? '★ ' : '🧠 '}${esc(m)}${esc(vramTxt)}</button>`);
        }
        for (const sm of n.strataModels || []) {
          const isAct = lead.nodeId === n.nodeId && lead.engine === 'strata' && lead.model === sm;
          modelChips.push(`<button type="button" class="ma-model-chip${isAct ? ' active' : ''}" data-pick-node="${esc(n.nodeId)}" data-pick-engine="strata" data-pick-model="${esc(sm)}">⚡ ${esc(sm)}</button>`);
        }
        for (const bm of n.basaltModels || []) {
          const isAct = lead.nodeId === n.nodeId && lead.engine === 'basalt' && lead.model === bm;
          modelChips.push(`<button type="button" class="ma-model-chip${isAct ? ' active' : ''}" data-pick-node="${esc(n.nodeId)}" data-pick-engine="basalt" data-pick-model="${esc(bm)}">🪨 ${esc(bm)}</button>`);
        }
        for (const mm of n.magnitudeModels || []) {
          const isAct = lead.nodeId === n.nodeId && lead.engine === 'magnitude' && lead.model === mm;
          modelChips.push(`<button type="button" class="ma-model-chip${isAct ? ' active' : ''}" data-pick-node="${esc(n.nodeId)}" data-pick-engine="magnitude" data-pick-model="${esc(mm)}">🧲 ${esc(mm)}</button>`);
        }

        const cliChips = (n.clis || []).map((c) => `<span class="ma-cli-chip">${esc(c)}</span>`).join('');
        const wakeBtn = !online && n.platform !== 'android'
          ? `<button type="button" class="ma-btn ma-btn-warn ma-btn-sm" data-wake-node="${esc(n.nodeId)}" data-wake-name="${esc(n.nodeName)}">⚡ Bật PC</button>`
          : `<span class="ma-pill ${online ? 'ma-pill-done' : 'ma-pill-off'}">${online ? 'Online' : 'Offline'}</span>`;

        return `
          <div class="ma-node-card${online ? ' online' : ''}">
            <div class="ma-node-top">
              <div>
                <div class="ma-node-name">${esc(n.icon || '🖥️')} ${esc(n.nodeName || n.nodeId)}</div>
                <div class="ma-node-spec">${esc(spec)}</div>
              </div>
              ${wakeBtn}
            </div>
            <div class="ma-node-state">${esc(n.actionIcon || '')} ${esc(n.actionLabel || (online ? 'Sẵn sàng' : 'Đang tắt'))}</div>
            ${modelChips.length > 0 ? `<div class="ma-chips">${modelChips.join('')}</div>` : ''}
            ${cliChips ? `<div class="ma-chips">${cliChips}</div>` : ''}
          </div>`;
      }).join('');
    }

    // Jobs
    const jobsEl = $('ma-hub-jobs');
    const jobs = (st.jobs || []).slice(0, 8);
    if (jobs.length === 0) {
      jobsEl.innerHTML = '<div class="ma-empty-note">Chưa có tác vụ AI nào gần đây.</div>';
    } else {
      jobsEl.innerHTML = jobs.map((j) => {
        const running = isJobRunning(j);
        const pillCls = running ? 'ma-pill-run' : (j.status === 'done' ? 'ma-pill-done' : 'ma-pill-err');
        const title = String(j.prompt || j.planSummary || j.id).slice(0, 90);
        return `
          <div class="ma-job-card">
            <div class="ma-row-between">
              <strong style="font-size:13px;">${esc(title)}</strong>
              <span class="ma-pill ${pillCls}">${esc(j.status)}</span>
            </div>
            <div class="ma-row-between" style="font-size:11.5px;color:var(--text-dim);">
              <span>${esc(formatTime(j.startedAt))} ${j.subtasks?.length ? `• ${j.subtasks.length} subtask` : ''}</span>
              <span style="display:inline-flex;gap:6px;">
                ${running ? `<button type="button" class="ma-btn ma-btn-danger ma-btn-sm" data-stop-job="${esc(j.id)}">⏹ Dừng</button>` : ''}
                ${!running && (j.status === 'interrupted' || j.status === 'cancelled' || j.status === 'error') ? `<button type="button" class="ma-btn ma-btn-ghost ma-btn-sm" data-resume-job="${esc(j.id)}">▶ Tiếp</button>` : ''}
              </span>
            </div>
          </div>`;
      }).join('');
    }

    // Daily tasks
    const tasksEl = $('ma-daily-tasks');
    const tasks = st.dailyTasks?.tasks || [];
    if (tasks.length === 0) {
      tasksEl.innerHTML = '<div class="ma-empty-note">Chưa cấu hình nhiệm vụ tự động hàng ngày.</div>';
    } else {
      tasksEl.innerHTML = tasks.slice(0, 12).map((t) => `
        <div class="ma-task-card">
          <div class="ma-row-between">
            <strong style="font-size:13px;">${esc(t.name || t.title || t.id)}</strong>
            <span class="ma-pill ${t.enabled ? 'ma-pill-done' : 'ma-pill-off'}">${t.enabled ? 'BẬT' : 'TẮT'}</span>
          </div>
          <div class="ma-row-between" style="font-size:11.5px;color:var(--text-dim);">
            <span>${esc(t.schedule || t.cron || 'Tự động')}</span>
            <span style="display:inline-flex;gap:6px;">
              <button type="button" class="ma-btn ma-btn-ghost ma-btn-sm" data-toggle-task="${esc(t.id)}" data-task-enabled="${t.enabled ? '0' : '1'}">${t.enabled ? 'Tắt' : 'Bật'}</button>
              <button type="button" class="ma-btn ma-btn-primary ma-btn-sm" data-run-task="${esc(t.id)}">▶ Chạy</button>
            </span>
          </div>
        </div>`).join('');
    }
  }

  /* Drawer Conversations */
  function renderDrawerConversations() {
    const listEl = $('ma-conv-list');
    if (!listEl || !state.chatState) return;
    const q = ($('ma-conv-search')?.value || '').trim().toLowerCase();
    const convs = (state.chatState.conversations || []).filter((c) => {
      if (!q) return true;
      return `${c.title || ''} ${c.projectName || ''} ${c.nodeName || ''}`.toLowerCase().includes(q);
    });
    if (convs.length === 0) {
      listEl.innerHTML = '<div class="ma-empty-note">Không có hội thoại nào phù hợp.</div>';
      return;
    }
    const jobs = state.chatState.jobs || [];
    listEl.innerHTML = convs.map((c) => {
      const active = c.id === state.conversationId;
      const run = jobs.some((j) => j.conversationId === c.id && isJobRunning(j));
      const sub = [c.projectName ? `📁 ${c.projectName}` : '🖥️ Theo máy', c.nodeName || ''].filter(Boolean).join(' • ');
      return `
        <div class="ma-conv-item${active ? ' active' : ''}" data-conv-id="${esc(c.id)}">
          <div class="ma-conv-info">
            <div class="ma-conv-title">${run ? '🟢 ' : ''}${esc(c.title || 'Hội thoại mới')}</div>
            <div class="ma-conv-sub">${esc(sub)}</div>
          </div>
          <div class="ma-conv-btns">
            <button type="button" class="ma-mini-btn" data-rename-conv="${esc(c.id)}" data-conv-title="${esc(c.title || '')}" aria-label="Đổi tên">✏️</button>
            <button type="button" class="ma-mini-btn" data-del-conv="${esc(c.id)}" aria-label="Xóa">🗑️</button>
          </div>
        </div>`;
    }).join('');
  }

  /* Model & Mode Sheet */
  function renderModelSheet() {
    document.querySelectorAll('#ma-model-sheet .ma-mode-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.mode === state.mode);
    });
    const listEl = $('ma-roster-list');
    if (!listEl || !state.chatState) return;
    const roster = state.chatState.roster || [];
    const lead = state.chatState.leadAi || {};

    const localOpts = [];
    const cliOpts = [];
    const cloudOpts = [];

    for (const r of roster) {
      if (r.ollamaAvailable) {
        for (const m of r.models || []) {
          localOpts.push({
            nodeId: r.nodeId, engine: 'local-ai', model: m,
            title: `🧠 ${m}`, sub: `${r.nodeName} • Ollama`,
            loaded: m === r.activeModel
          });
        }
      }
      if (r.strataAvailable) {
        for (const sm of (r.strataModels?.length ? r.strataModels : ['auto'])) {
          localOpts.push({ nodeId: r.nodeId, engine: 'strata', model: sm, title: `⚡ ${sm}`, sub: `${r.nodeName} • Strata AI`, loaded: true });
        }
      }
      if (r.basaltAvailable) {
        for (const bm of (r.basaltModels?.length ? r.basaltModels : ['auto'])) {
          localOpts.push({ nodeId: r.nodeId, engine: 'basalt', model: bm, title: `🪨 ${bm}`, sub: `${r.nodeName} • Basalt AI`, loaded: true });
        }
      }
      if (r.magnitudeAvailable) {
        for (const mm of (r.magnitudeModels?.length ? r.magnitudeModels : ['auto'])) {
          localOpts.push({ nodeId: r.nodeId, engine: 'magnitude', model: mm, title: `🧲 ${mm}`, sub: `${r.nodeName} • Magnitude AI`, loaded: true });
        }
      }
      const cliPretty = { agy: 'Antigravity', claude: 'Claude Code', opencode: 'OpenCode', gemini: 'Gemini CLI', codex: 'Codex', openclaw: 'OpenClaw', hermes: 'Hermes' };
      for (const cli of r.clis || []) {
        cliOpts.push({ nodeId: r.nodeId, engine: cli, model: cli, title: `⚡ ${cliPretty[cli] || cli.toUpperCase()}`, sub: `${r.nodeName} • CLI Agent`, loaded: false });
      }
      if (Array.isArray(r.engines) && r.engines.includes('external-api')) {
        cloudOpts.push({ nodeId: r.nodeId, engine: 'external-api', model: '', title: '☁️ External API Pool', sub: r.nodeName, loaded: false });
      }
      if (Array.isArray(r.engines) && r.engines.includes('web-ai')) {
        cloudOpts.push({ nodeId: r.nodeId, engine: 'web-ai', model: '', title: '🌐 Web AI Bridge', sub: r.nodeName, loaded: false });
      }
      if (Array.isArray(r.engines) && r.engines.includes('auto-rotate')) {
        cloudOpts.push({ nodeId: r.nodeId, engine: 'auto-rotate', model: 'auto-rotate', title: '🔄 Auto-Rotate CLI', sub: r.nodeName, loaded: false });
      }
    }

    const renderGroup = (title, items) => {
      if (items.length === 0) return '';
      return `<div class="ma-group-lbl">${esc(title)}</div>` + items.map((o) => {
        const isAct = (o.nodeId === '__auto__' && (!lead.nodeId || lead.nodeId === '__auto__' || lead.engine === 'auto-smart')) ||
          (lead.nodeId === o.nodeId && lead.engine === o.engine && String(lead.model || '') === String(o.model || ''));
        return `
          <button type="button" class="ma-opt-row${isAct ? ' active' : ''}" data-pick-node="${esc(o.nodeId)}" data-pick-engine="${esc(o.engine)}" data-pick-model="${esc(o.model)}">
            <div class="ma-opt-main">
              <div class="ma-opt-title">${esc(o.title)}</div>
              <div class="ma-opt-sub">${esc(o.sub)}</div>
            </div>
            ${o.loaded ? '<span class="ma-badge-loaded">★ Đang nạp</span>' : ''}
          </button>`;
      }).join('');
    };

    const autoItems = [{ nodeId: '__auto__', engine: 'auto-smart', model: '', title: '✨ Tự động chọn AI tối ưu nhất', sub: 'Swarm tự chọn Local AI hoặc Agent phù hợp', loaded: false }];
    listEl.innerHTML =
      renderGroup('Local AI trên Hub', localOpts) +
      renderGroup('Tự động', autoItems) +
      renderGroup('CLI Agents', cliOpts) +
      renderGroup('Cloud & Web API', cloudOpts);
  }

  /* Project Sheet */
  function renderProjectSheet() {
    const el = $('ma-project-list');
    if (!el || !state.chatState) return;
    const catalog = state.chatState.projectCatalog || [];
    const baseRow = `
      <button type="button" class="ma-opt-row${!state.workspaceKey ? ' active' : ''}" data-pick-ws="">
        <div class="ma-opt-main">
          <div class="ma-opt-title">🖥️ Theo máy (Ngoài dự án)</div>
          <div class="ma-opt-sub">Hội thoại chung điều khiển toàn bộ Hub</div>
        </div>
      </button>`;
    const rows = catalog.map((p) => {
      const act = state.workspaceKey === p.workspaceKey;
      return `
        <button type="button" class="ma-opt-row${act ? ' active' : ''}" data-pick-ws="${esc(p.workspaceKey)}">
          <div class="ma-opt-main">
            <div class="ma-opt-title">${p.online ? '🟢' : '⚪'} ${esc(p.projectName)}</div>
            <div class="ma-opt-sub">${esc(p.nodeName)} ${p.projectPath ? `• ${esc(p.projectPath)}` : ''}</div>
          </div>
        </button>`;
    }).join('');
    el.innerHTML = baseRow + rows;
  }

  /* Settings & Profile Sheet */
  function syncSettingsModeLabel() {
    const lbl = $('ma-settings-mode-lbl');
    if (lbl) lbl.textContent = state.mode === 'direct' ? 'Chế độ: Trực tiếp' : 'Chế độ: Swarm';
  }

  async function loadMobileProfiles() {
    const res = await safeFetchJson('/api/memory/profiles');
    if (!res.ok || !res.data?.ok || !Array.isArray(res.data.profiles)) {
      if (state.openSheetId === 'ma-settings-sheet') {
        showToast(`⚠️ Không tải được danh sách hồ sơ (${res.status || 'lỗi mạng'})`);
      }
      return;
    }
    const swarmKey = res.data.activeSwarmId || 'local';
    state.activeSwarmId = swarmKey;
    state.profiles = res.data.profiles;
    let saved = 'default';
    if (window.TunLinkProfileSession?.getActiveProfile) {
      saved = window.TunLinkProfileSession.getActiveProfile(swarmKey) || 'default';
    }
    state.activeProfileSlug = state.profiles.some((p) => p.slug === saved)
      ? saved
      : (state.profiles[0]?.slug || 'default');
    renderSettingsSheet();
  }

  function renderSettingsSheet() {
    syncSettingsModeLabel();
    const nameEl = $('ma-settings-profile-name');
    const listEl = $('ma-profile-list');
    const list = state.profiles.length > 0
      ? state.profiles
      : [{ slug: 'default', name: 'Mặc định (Swarm)' }];
    const active = list.find((p) => p.slug === state.activeProfileSlug) || list[0];
    if (nameEl) nameEl.textContent = active?.name || active?.slug || 'Mặc định (Swarm)';
    if (!listEl) return;
    listEl.innerHTML = list.map((p) => {
      const isAct = p.slug === (active?.slug || 'default');
      const lockIcon = (p.isLocked || p.hasPassword) ? '🔒 ' : '';
      return `
        <button type="button" class="ma-profile-item${isAct ? ' active' : ''}" data-ma-profile-slug="${esc(p.slug)}">
          <span>${lockIcon}${esc(p.name || p.slug)}</span>
          <span class="ma-profile-meta">${isAct ? '✓ Đang dùng' : 'Chuyển'}</span>
        </button>`;
    }).join('');
  }

  async function switchMobileProfile(slug) {
    const targetSlug = String(slug || 'default');
    const prof = (state.profiles || []).find((p) => p.slug === targetSlug);
    if (window.TunLinkProfileSession?.switchProfile) {
      const out = await window.TunLinkProfileSession.switchProfile(targetSlug, {
        swarmKey: state.activeSwarmId || 'local',
        promptPassword: (ctx) => window.prompt(`${ctx?.error ? ctx.error + '\n' : ''}Nhập mật khẩu hồ sơ "${prof?.name || ctx?.profile || targetSlug}":`)
      });
      if (!out?.ok) {
        if (out?.error && !/hủy|cancel/i.test(out.error)) showToast(`⚠️ ${out.error}`);
        return;
      }
    }
    state.activeProfileSlug = targetSlug;
    state.conversationId = '';
    localStorage.removeItem('ma_conv_v1');
    state.lastMsgFp = '';
    renderSettingsSheet();
    closeAllSheets();
    showToast(`👤 Đã chuyển hồ sơ: ${prof?.name || targetSlug}`);
    await loadState(true);
  }

  /* Viewport / Soft Keyboard Sync (handles older Android WebView + 3-button nav + IME) */
  function initMobileViewportSync() {
    let baseHeight = window.innerHeight || 0;
    const apply = () => {
      const vv = window.visualViewport;
      const vh = Math.max(240, Math.round(vv?.height || window.innerHeight || 0));
      if (vh > baseHeight) baseHeight = vh;
      const isKbOpen = (baseHeight - vh) > 120;
      document.documentElement.style.setProperty('--ma-vh', `${vh}px`);
      const wasOpen = document.body.classList.contains('ma-kb-open');
      document.body.classList.toggle('ma-kb-open', isKbOpen);
      if (isKbOpen && !wasOpen) {
        setTimeout(() => scrollToLatest(false), 60);
      }
    };
    apply();
    window.visualViewport?.addEventListener('resize', apply);
    window.visualViewport?.addEventListener('scroll', apply);
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', () => {
      baseHeight = 0;
      setTimeout(apply, 120);
    });
    $('ma-input')?.addEventListener('focus', () => setTimeout(apply, 180));
    $('ma-input')?.addEventListener('blur', () => setTimeout(apply, 180));
  }

  /* Pending Attachments Strip */
  function renderPendingAttachments() {
    const wrap = $('ma-pending-atts');
    if (!wrap) return;
    if (state.pendingAttachments.length === 0) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    wrap.innerHTML = state.pendingAttachments.map((a, idx) => `
      <div class="ma-att-chip">
        ${a.uploading ? '<span>⏳</span>' : (a.kind === 'image' && (a.thumbUrl || a.url || a.previewUrl) ? `<img src="${esc(a.thumbUrl || a.url || a.previewUrl)}" alt="" />` : '<span>🎬</span>')}
        <span>${esc(a.name || 'media')}</span>
        <button type="button" class="ma-att-rm" data-rm-att="${idx}" aria-label="Xóa tệp">×</button>
      </div>`).join('');
  }

  /* API Actions */
  async function checkSession() {
    const res = await safeFetchJson('/api/chat/session');
    if (!res.ok) {
      setConnBanner(true, res.status === 502 ? 'Hub PC đang tắt hoặc không phản hồi.' : 'Không kết nối được tới Hub...');
      return false;
    }
    setConnBanner(false);
    if (res.data?.authenticated) {
      state.authenticated = true;
      $('ma-login-view')?.classList.add('hidden');
      $('ma-app')?.classList.remove('hidden');
      return true;
    }
    state.authenticated = false;
    $('ma-app')?.classList.add('hidden');
    $('ma-login-view')?.classList.remove('hidden');
    return false;
  }

  async function loadState(forceHub = false) {
    if (!state.authenticated) return;
    const params = new URLSearchParams();
    if (state.conversationId) params.set('conversationId', state.conversationId);
    const profSlug = state.activeProfileSlug || 'default';
    params.set('profile', profSlug);
    const cid = getMobileClientId();
    if (cid) params.set('clientId', cid);
    const qs = `?mobile=1&${params.toString()}`;
    const res = await safeFetchJson(`/api/chat/state${qs}`);
    if (res.status === 401 && res.data?.code === 'PROFILE_LOCKED') {
      showToast(`🔒 Hồ sơ "${res.data?.profile || profSlug}" đang khóa — vui lòng mở khóa trong Cài đặt.`);
      openSheet('ma-settings-sheet');
      await loadMobileProfiles();
      return;
    }
    if (res.status === 401) {
      state.authenticated = false;
      $('ma-app')?.classList.add('hidden');
      $('ma-login-view')?.classList.remove('hidden');
      return;
    }
    if (!res.ok || !res.data || typeof res.data !== 'object') {
      state.failCount++;
      if (state.failCount >= 2) {
        setConnBanner(true, res.data?.error || 'Mất kết nối Hub — đang tự nối lại...');
      }
      schedulePoll(3500);
      return;
    }
    state.failCount = 0;
    setConnBanner(false);
    state.chatState = res.data;

    // Ensure valid conversationId
    const convs = res.data.conversations || [];
    if (!state.conversationId && res.data.activeConversationId) {
      state.conversationId = res.data.activeConversationId;
    } else if (state.conversationId && convs.length > 0 && !convs.some((c) => c.id === state.conversationId)) {
      state.conversationId = convs[0].id;
    }
    if (state.conversationId) {
      localStorage.setItem('ma_conv_v1', state.conversationId);
    }

    renderHeaderAndContext();
    renderMessages();
    if (state.activeTab === 'hub' || forceHub) {
      renderHubView(forceHub);
    }
    if (state.drawerOpen) renderDrawerConversations();

    const anyRunning = (res.data.jobs || []).some((j) => isJobRunning(j));
    schedulePoll(anyRunning ? 1500 : 4000);
  }

  function schedulePoll(ms) {
    clearTimeout(state.pollTimer);
    if (document.hidden || !state.authenticated) return;
    state.pollTimer = setTimeout(() => loadState(false), ms);
  }

  async function selectLeadModel(nodeId, engine, model) {
    const res = await safeFetchJson('/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, engine, model })
    });
    if (res.ok) {
      if (state.chatState) state.chatState.leadAi = res.data.leadAi || { nodeId, engine, model };
      renderHeaderAndContext();
      renderHubView(true);
      closeAllSheets();
      showToast(`✅ Đã chọn: ${model || engine}`);
    } else {
      showToast(`❌ ${res.data?.error || 'Không đổi được model'}`);
    }
  }

  async function sendMessage(overrideText = '') {
    const input = $('ma-input');
    const text = String(overrideText || input?.value || '').trim();
    if (!text && state.pendingAttachments.length === 0) {
      const running = getActiveRunningJob();
      if (running) {
        await stopJob(running.id);
      }
      return;
    }
    if (state.sending || state.uploading) return;

    state.sending = true;
    renderHeaderAndContext();
    const proj = getActiveProject();
    const lead = state.chatState?.leadAi || {};
    const payload = {
      text,
      attachments: state.pendingAttachments,
      mode: state.mode,
      leadAi: lead.nodeId ? lead : undefined,
      hostNodeId: proj?.hostNodeId || '',
      projectId: proj?.projectId || '',
      conversationId: state.conversationId || '',
      profileSlug: state.activeProfileSlug || 'default',
      clientId: getMobileClientId(),
      profileToken: getActiveProfileToken(),
      sender: isNative ? 'Bạn (Android)' : 'Bạn (Mobile)'
    };

    const res = await safeFetchJson('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    state.sending = false;
    if (res.ok) {
      if (!overrideText && input) {
        input.value = '';
        input.style.height = 'auto';
      }
      state.pendingAttachments = [];
      renderPendingAttachments();
      if (res.data?.conversationId && res.data.conversationId !== state.conversationId) {
        state.conversationId = res.data.conversationId;
        localStorage.setItem('ma_conv_v1', state.conversationId);
      }
      state.pinnedToLatest = true;
      await loadState(false);
      scrollToLatest(true);
    } else {
      showToast(`❌ ${res.data?.error || 'Gửi tin nhắn thất bại'}`);
      renderHeaderAndContext();
    }
  }

  async function stopJob(jobId) {
    const res = await safeFetchJson('/api/chat/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: jobId || '', conversationId: state.conversationId || '' })
    });
    showToast(res.ok ? '⏹ Đã dừng tác vụ' : `⚠️ ${res.data?.error || 'Không dừng được'}`);
    await loadState(true);
  }

  async function resumeJob(jobId) {
    const res = await safeFetchJson('/api/chat/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: jobId || '', conversationId: state.conversationId || '' })
    });
    showToast(res.ok ? '▶ Đang tiếp tục tác vụ...' : `⚠️ ${res.data?.error || 'Không tiếp tục được'}`);
    await loadState(true);
  }

  async function createConversation() {
    const proj = getActiveProject();
    const res = await safeFetchJson('/api/chat/conversations/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostNodeId: proj?.hostNodeId || '',
        projectId: proj?.projectId || '',
        projectName: proj?.projectName || '',
        nodeName: proj?.nodeName || '',
        profileSlug: state.activeProfileSlug || 'default',
        clientId: getMobileClientId(),
        profileToken: getActiveProfileToken(),
        title: ''
      })
    });
    if (res.ok && res.data?.conversation?.id) {
      state.conversationId = res.data.conversation.id;
      localStorage.setItem('ma_conv_v1', state.conversationId);
      closeDrawer();
      setActiveTab('chat');
      await loadState(false);
      showToast('✨ Đã tạo hội thoại mới');
    } else {
      showToast(`❌ ${res.data?.error || 'Không tạo được hội thoại'}`);
    }
  }

  async function uploadFiles(fileList) {
    const helper = window.TunLinkMobileMedia;
    const rawFiles = Array.from(fileList || []).slice(0, 4);
    const files = helper ? rawFiles.filter((f) => helper.isAcceptedMediaFile(f)) : rawFiles;
    if (rawFiles.length === 0) return;
    if (files.length === 0) {
      showToast('⚠️ Định dạng tệp không được hỗ trợ.');
      return;
    }
    state.uploading = true;
    showToast(`⏳ Đang tải ${files.length} tệp...`, 5000);
    let okCount = 0;
    let lastError = '';
    for (const file of files) {
      const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      let previewUrl = '';
      try {
        if (!helper?.isVideoMediaFile?.(file) && typeof URL !== 'undefined' && URL.createObjectURL) {
          previewUrl = URL.createObjectURL(file);
        }
      } catch {}
      state.pendingAttachments.push({
        tempId,
        kind: helper?.isVideoMediaFile?.(file) ? 'video' : 'image',
        name: file.name || 'photo.jpg',
        previewUrl,
        uploading: true
      });
      renderPendingAttachments();

      let out;
      if (helper?.uploadMediaAttachment) {
        out = await helper.uploadMediaAttachment(file, {
          endpoint: '/api/chat/attachments/upload',
          extraHeaders: getProfileAuthHeaders()
        });
      } else {
        const mime = file.type || 'image/jpeg';
        const url = `/api/chat/attachments/upload?name=${encodeURIComponent(file.name || 'media')}&mimeType=${encodeURIComponent(mime)}`;
        const res = await safeFetchJson(url, {
          method: 'POST',
          headers: {
            'Content-Type': mime,
            'x-attachment-name': encodeURIComponent(file.name || 'media'),
            'x-attachment-mime': mime
          },
          body: file
        });
        out = {
          ok: Boolean(res.ok && (res.data?.attachment || res.data?.id)),
          attachment: res.data?.attachment || (res.data?.id ? res.data : null),
          error: res.data?.error || 'Tải tệp thất bại'
        };
      }

      const idx = state.pendingAttachments.findIndex((x) => x.tempId === tempId);
      if (previewUrl) {
        try { URL.revokeObjectURL(previewUrl); } catch {}
      }
      if (out.ok && out.attachment) {
        if (idx !== -1) state.pendingAttachments[idx] = out.attachment;
        else state.pendingAttachments.push(out.attachment);
        okCount += 1;
      } else {
        if (idx !== -1) state.pendingAttachments.splice(idx, 1);
        lastError = out.error || 'Tải tệp thất bại';
      }
      renderPendingAttachments();
    }
    state.uploading = false;
    renderPendingAttachments();
    renderHeaderAndContext();
    if (okCount > 0) {
      showToast(okCount === files.length ? `✅ Đã đính kèm ${okCount} tệp` : `✅ Đã đính kèm ${okCount}/${files.length} tệp`);
    } else {
      showToast(`❌ ${lastError || 'Tải tệp thất bại'}`);
    }
  }

  /* Voice input: MediaRecorder -> /api/chat/voice/transcribe, fallback Web Speech API */
  async function toggleVoiceInput() {
    const micBtn = $('btn-mic');
    if (state.recording) {
      state.recording = false;
      micBtn?.classList.remove('recording');
      if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
        state.mediaRecorder.stop();
      }
      if (state.speechRec) {
        try { state.speechRec.stop(); } catch {}
      }
      return;
    }

    if (navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        state.mediaChunks = [];
        const mr = new MediaRecorder(stream);
        state.mediaRecorder = mr;
        mr.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) state.mediaChunks.push(ev.data);
        };
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(state.mediaChunks, { type: mr.mimeType || 'audio/webm' });
          if (blob.size < 200) return;
          showToast('🎙️ Đang nhận diện giọng nói...', 5000);
          const reader = new FileReader();
          reader.onloadend = async () => {
            const b64 = String(reader.result || '').split(',')[1] || '';
            const res = await safeFetchJson('/api/chat/voice/transcribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ audioBase64: b64, mimeType: blob.type || 'audio/webm', language: 'vi' })
            });
            if (res.ok && res.data?.text) {
              const input = $('ma-input');
              input.value = (input.value ? `${input.value} ` : '') + res.data.text.trim();
              autoGrowInput();
              renderHeaderAndContext();
              showToast('✅ Đã chép giọng nói');
            } else {
              showToast(`⚠️ ${res.data?.error || 'Không nhận diện được giọng nói'}`);
            }
          };
          reader.readAsDataURL(blob);
        };
        mr.start();
        state.recording = true;
        micBtn?.classList.add('recording');
        showToast('🎤 Đang nghe... chạm lại để dừng');
        return;
      } catch {
        // fall through to SpeechRecognition
      }
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showToast('⚠️ Thiết bị chưa hỗ trợ ghi âm');
      return;
    }
    try {
      const rec = new SR();
      state.speechRec = rec;
      rec.lang = 'vi-VN';
      rec.interimResults = false;
      rec.onresult = (e) => {
        const txt = e.results?.[0]?.[0]?.transcript || '';
        if (txt) {
          const input = $('ma-input');
          input.value = (input.value ? `${input.value} ` : '') + txt;
          autoGrowInput();
          renderHeaderAndContext();
        }
      };
      rec.onend = () => {
        state.recording = false;
        micBtn?.classList.remove('recording');
      };
      rec.start();
      state.recording = true;
      micBtn?.classList.add('recording');
      showToast('🎤 Đang nghe (vi-VN)...');
    } catch {
      showToast('⚠️ Không mở được micro');
    }
  }

  function toggleSpeakMessage(msgId) {
    if (!('speechSynthesis' in window)) {
      showToast('⚠️ Trình duyệt không hỗ trợ đọc văn bản');
      return;
    }
    if (state.speakingMsgId === msgId) {
      window.speechSynthesis.cancel();
      state.speakingMsgId = '';
      renderMessages();
      return;
    }
    const msg = (state.chatState?.messages || []).find((m) => m.id === msgId);
    if (!msg?.text) return;
    window.speechSynthesis.cancel();
    const clean = String(msg.text).replace(/```[\s\S]*?```/g, ' ').replace(/[#*`>_]/g, ' ').slice(0, 1200);
    const utt = new SpeechSynthesisUtterance(clean);
    utt.lang = 'vi-VN';
    utt.onend = () => { state.speakingMsgId = ''; renderMessages(); };
    utt.onerror = () => { state.speakingMsgId = ''; renderMessages(); };
    state.speakingMsgId = msgId;
    window.speechSynthesis.speak(utt);
    renderMessages();
  }

  function wakeNode(nodeId, nodeName) {
    if (window.TunLinkNative && typeof window.TunLinkNative.wakeTarget === 'function') {
      try {
        window.TunLinkNative.wakeTarget(nodeId);
        showToast(`⚡ Đang gửi Wake-on-LAN tới ${nodeName || nodeId}...`);
        return;
      } catch {}
    }
    safeFetchJson('/api/mesh/wol', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId })
    }).then((res) => {
      showToast(res.ok ? `⚡ Đã gửi Wake-on-LAN tới ${nodeName || nodeId}` : `❌ ${res.data?.error || 'Không gửi được WoL'}`);
    });
  }

  function autoGrowInput() {
    const input = $('ma-input');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(120, input.scrollHeight)}px`;
  }

  function bindEvents() {
    // Login form
    $('ma-login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = $('ma-pin-input').value.trim();
      if (!pin) return;
      $('ma-login-err').textContent = '';
      const res = await safeFetchJson('/api/chat/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin })
      });
      if (res.ok && res.data?.authenticated) {
        state.authenticated = true;
        $('ma-login-view').classList.add('hidden');
        $('ma-app').classList.remove('hidden');
        await loadMobileProfiles();
        await loadState(true);
      } else {
        $('ma-login-err').textContent = res.data?.error || 'Mã PIN không đúng!';
      }
    });

    // Top bar
    $('btn-drawer')?.addEventListener('click', openDrawer);
    $('btn-close-drawer')?.addEventListener('click', () => closeDrawer());
    $('btn-model-sheet')?.addEventListener('click', () => openSheet('ma-model-sheet'));
    $('btn-ma-settings')?.addEventListener('click', () => {
      openSheet('ma-settings-sheet');
      loadMobileProfiles();
    });
    $('btn-hub-pill')?.addEventListener('click', () => {
      if (window.TunLinkNative && typeof window.TunLinkNative.switchTab === 'function') {
        window.TunLinkNative.switchTab(1);
      } else {
        setActiveTab(state.activeTab === 'hub' ? 'chat' : 'hub');
      }
    });
    $('btn-banner-retry')?.addEventListener('click', async () => {
      if (!state.authenticated) await checkSession();
      await loadState(true);
    });

    // Backdrop & sheet close
    $('ma-backdrop')?.addEventListener('click', closeAllOverlays);
    document.querySelectorAll('[data-close-sheet]').forEach((btn) => {
      btn.addEventListener('click', () => closeAllSheets());
    });

    // PWA bottom nav
    document.querySelectorAll('#ma-pwa-nav .ma-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
    });

    // Composer controls
    $('btn-project-sheet')?.addEventListener('click', () => openSheet('ma-project-sheet'));
    $('btn-mode-toggle')?.addEventListener('click', () => {
      state.mode = state.mode === 'direct' ? 'swarm' : 'direct';
      localStorage.setItem('ma_mode_v1', state.mode);
      renderHeaderAndContext();
      showToast(state.mode === 'direct' ? '⚡ Chế độ: Local AI trực tiếp' : '🤖 Chế độ: Swarm Agent');
    });
    $('btn-ctx-clear')?.addEventListener('click', async () => {
      if (!window.confirm('Xóa ngữ cảnh AI trong hội thoại này? (Tin nhắn cũ vẫn được giữ)')) return;
      const res = await safeFetchJson('/api/chat/context/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: state.conversationId || '' })
      });
      showToast(res.ok ? '🧹 Đã xóa ngữ cảnh hội thoại' : `⚠️ ${res.data?.error || 'Không xóa được'}`);
      await loadState(false);
    });

    $('btn-attach')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        $('ma-file-input')?.click();
      }
    });
    $('ma-file-input')?.addEventListener('change', (e) => {
      uploadFiles(e.target.files);
      e.target.value = '';
    });
    $('ma-pending-atts')?.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm-att]');
      if (!rm) return;
      state.pendingAttachments.splice(Number(rm.dataset.rmAtt), 1);
      renderPendingAttachments();
      renderHeaderAndContext();
    });

    $('ma-input')?.addEventListener('input', () => {
      autoGrowInput();
      renderHeaderAndContext();
    });
    $('ma-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendMessage();
      }
    });
    $('btn-mic')?.addEventListener('click', toggleVoiceInput);
    $('btn-send')?.addEventListener('click', () => sendMessage());
    $('btn-jump-latest')?.addEventListener('click', () => scrollToLatest(true));

    // Scroll tracking on chat stream
    $('ma-chat-stream')?.addEventListener('scroll', (e) => {
      const el = e.target;
      const renderApi = window.TunLinkChatRender;
      state.pinnedToLatest = renderApi && typeof renderApi.isNearBottom === 'function'
        ? renderApi.isNearBottom(el, 120)
        : (el.scrollHeight - el.scrollTop - el.clientHeight) <= 120;
      $('btn-jump-latest')?.classList.toggle('hidden', state.pinnedToLatest);
    });

    // Delegated clicks inside chat stream (quick cards, copy code, stop, resume, speak)
    $('ma-chat-stream')?.addEventListener('click', (e) => {
      const q = e.target.closest('[data-prompt]');
      if (q) { sendMessage(q.dataset.prompt); return; }
      const cp = e.target.closest('[data-copy-idx]');
      if (cp) { copyText(state.lastCodeTexts[Number(cp.dataset.copyIdx)] || ''); return; }
      const stop = e.target.closest('[data-stop-job]');
      if (stop) { stopJob(stop.dataset.stopJob); return; }
      const res = e.target.closest('[data-resume-job]');
      if (res) { resumeJob(res.dataset.resumeJob); return; }
      const spk = e.target.closest('[data-speak-id]');
      if (spk) { toggleSpeakMessage(spk.dataset.speakId); }
    });

    // Drawer events
    $('btn-new-conv')?.addEventListener('click', createConversation);
    $('ma-conv-search')?.addEventListener('input', renderDrawerConversations);
    $('ma-conv-list')?.addEventListener('click', async (e) => {
      const ren = e.target.closest('[data-rename-conv]');
      if (ren) {
        e.stopPropagation();
        const title = window.prompt('Đổi tên hội thoại:', ren.dataset.convTitle || '');
        if (title && title.trim()) {
          await safeFetchJson('/api/chat/conversations/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ conversationId: ren.dataset.renameConv, title: title.trim() })
          });
          await loadState(false);
        }
        return;
      }
      const del = e.target.closest('[data-del-conv]');
      if (del) {
        e.stopPropagation();
        if (!window.confirm('Xóa cuộc trò chuyện này?')) return;
        const r = await safeFetchJson('/api/chat/conversations/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: del.dataset.delConv })
        });
        if (r.ok && state.conversationId === del.dataset.delConv) {
          state.conversationId = '';
          localStorage.removeItem('ma_conv_v1');
        }
        await loadState(false);
        return;
      }
      const item = e.target.closest('[data-conv-id]');
      if (item) {
        state.conversationId = item.dataset.convId;
        localStorage.setItem('ma_conv_v1', state.conversationId);
        state.lastMsgFp = '';
        state.pinnedToLatest = true;
        closeDrawer();
        setActiveTab('chat');
        await loadState(false);
      }
    });

    // Model sheet clicks
    $('ma-model-sheet')?.addEventListener('click', (e) => {
      const mc = e.target.closest('[data-mode]');
      if (mc) {
        state.mode = mc.dataset.mode;
        localStorage.setItem('ma_mode_v1', state.mode);
        renderModelSheet();
        renderHeaderAndContext();
        return;
      }
      const opt = e.target.closest('[data-pick-node]');
      if (opt) {
        selectLeadModel(opt.dataset.pickNode, opt.dataset.pickEngine, opt.dataset.pickModel);
      }
    });

    // Project sheet clicks
    $('ma-project-sheet')?.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-pick-ws]');
      if (!opt) return;
      state.workspaceKey = opt.dataset.pickWs || '';
      localStorage.setItem('ma_ws_v1', state.workspaceKey);
      renderHeaderAndContext();
      closeAllSheets();
      showToast(state.workspaceKey ? '📁 Đã chuyển dự án' : '🖥️ Chế độ theo máy');
    });

    // Hub view clicks
    $('btn-hub-refresh')?.addEventListener('click', () => loadState(true));
    $('view-hub')?.addEventListener('click', async (e) => {
      const pick = e.target.closest('[data-pick-node]');
      if (pick) {
        await selectLeadModel(pick.dataset.pickNode, pick.dataset.pickEngine, pick.dataset.pickModel);
        return;
      }
      const wake = e.target.closest('[data-wake-node]');
      if (wake) {
        wakeNode(wake.dataset.wakeNode, wake.dataset.wakeName);
        return;
      }
      const stop = e.target.closest('[data-stop-job]');
      if (stop) { await stopJob(stop.dataset.stopJob); return; }
      const res = e.target.closest('[data-resume-job]');
      if (res) { await resumeJob(res.dataset.resumeJob); return; }
      const tog = e.target.closest('[data-toggle-task]');
      if (tog) {
        const r = await safeFetchJson('/api/chat/daily-tasks/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: tog.dataset.toggleTask, enabled: tog.dataset.taskEnabled === '1' })
        });
        showToast(r.ok ? '✅ Đã cập nhật nhiệm vụ' : `⚠️ ${r.data?.error || 'Lỗi'}`);
        await loadState(true);
        return;
      }
      const run = e.target.closest('[data-run-task]');
      if (run) {
        const r = await safeFetchJson('/api/chat/daily-tasks/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: run.dataset.runTask })
        });
        showToast(r.ok ? '▶ Đã kích hoạt nhiệm vụ' : `⚠️ ${r.data?.error || 'Lỗi'}`);
        await loadState(true);
      }
    });

    // Settings & Profile sheet clicks
    $('ma-settings-sheet')?.addEventListener('click', (e) => {
      const pItem = e.target.closest('[data-ma-profile-slug]');
      if (pItem) {
        switchMobileProfile(pItem.dataset.maProfileSlug);
        return;
      }
    });
    $('btn-settings-mode')?.addEventListener('click', () => {
      state.mode = state.mode === 'direct' ? 'swarm' : 'direct';
      localStorage.setItem('ma_mode_v1', state.mode);
      renderHeaderAndContext();
      syncSettingsModeLabel();
      showToast(state.mode === 'direct' ? '⚡ Chế độ: Local AI trực tiếp' : '🤖 Chế độ: Swarm Agent');
    });
    $('btn-settings-clear-ctx')?.addEventListener('click', () => {
      closeAllSheets();
      $('btn-ctx-clear')?.click();
    });
    $('btn-settings-pair')?.addEventListener('click', () => openSheet('ma-pair-sheet'));
    $('btn-settings-agent')?.addEventListener('click', () => {
      closeAllSheets();
      window.TunLinkNative?.openAgentSettings?.();
    });

    // Native Android buttons & Pair Sheet
    const openPair = () => openSheet('ma-pair-sheet');
    $('btn-drawer-pair')?.addEventListener('click', openPair);
    $('btn-quick-pair')?.addEventListener('click', openPair);
    $('btn-dev-refresh')?.addEventListener('click', () => loadDevSummary(true));
    $('btn-pair-regen')?.addEventListener('click', () => loadPairInvite());
    $('btn-pair-copy')?.addEventListener('click', () => {
      const uri = $('ma-pair-uri')?.value || '';
      if (uri) copyText(uri);
    });
    $('btn-drawer-agent')?.addEventListener('click', () => {
      closeDrawer();
      window.TunLinkNative?.openAgentSettings?.();
    });
    $('btn-quick-agent')?.addEventListener('click', () => window.TunLinkNative?.openAgentSettings?.());
    $('btn-quick-update')?.addEventListener('click', () => window.TunLinkNative?.checkForUpdate?.());

    // Visibility handling
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearTimeout(state.pollTimer);
      } else if (state.authenticated) {
        loadState(false);
      }
    });
  }

  async function loadPairInvite() {
    const qrBox = $('ma-pair-qr');
    const linkEl = $('ma-pair-deeplink');
    const uriEl = $('ma-pair-uri');
    const metaEl = $('ma-pair-meta');
    if (qrBox) qrBox.textContent = 'Đang tạo mã QR...';
    if (metaEl) metaEl.textContent = '';
    const res = await safeFetchJson('/api/chat/mobile-invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    if (!res.ok || !res.data?.joinUri) {
      if (qrBox) qrBox.textContent = res.data?.error || 'Không tạo được mã mời.';
      return;
    }
    const uri = res.data.joinUri;
    if (uriEl) uriEl.value = uri;
    if (linkEl) {
      const isAndroidBrowser = /Android/i.test(navigator.userAgent || '');
      if (isAndroidBrowser && uri.startsWith('tunlink://join?')) {
        const q = uri.slice('tunlink://join?'.length);
        linkEl.href = `intent://join?${q}#Intent;scheme=tunlink;package=com.tunlink.agent;end`;
      } else {
        linkEl.href = uri;
      }
    }
    if (qrBox) {
      if (window.TunLinkQR && typeof window.TunLinkQR.toSvg === 'function') {
        qrBox.innerHTML = window.TunLinkQR.toSvg(uri, 200);
      } else {
        qrBox.textContent = 'Đã tạo link ghép đôi bên dưới.';
      }
    }
    if (metaEl) {
      const exp = res.data.expiresAt ? formatTime(res.data.expiresAt) : '';
      metaEl.textContent = `Hub: ${res.data.nodeName || ''}${exp ? ` • Hết hạn lúc ${exp}` : ''} • Dùng được nhiều lần`;
    }
  }

  /* Expose hooks for Android native WebView wrapper */
  window.__tunlinkSetMobileTab = (tab) => {
    setActiveTab(tab);
  };
  window.__tunlinkHandleBack = () => {
    if (state.drawerOpen || state.openSheetId) {
      closeAllOverlays();
      return true;
    }
    return false;
  };
  window.__tunlinkReloadState = () => {
    loadState(true);
  };

  async function init() {
    const app = $('ma-app');
    app?.classList.toggle('is-native', isNative);
    app?.classList.toggle('is-pwa', !isNative);
    if (isNative) {
      $('btn-drawer-agent')?.classList.remove('hidden');
      $('btn-quick-agent')?.classList.remove('hidden');
      $('btn-quick-update')?.classList.remove('hidden');
      $('btn-settings-agent')?.classList.remove('hidden');
    }

    initMobileViewportSync();
    bindEvents();
    const ok = await checkSession();
    if (ok) {
      await loadMobileProfiles();
      await loadState(true);
      try {
        const qs = new URLSearchParams(window.location.search);
        if (qs.get('pair') === '1') openSheet('ma-pair-sheet');
      } catch {}
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
