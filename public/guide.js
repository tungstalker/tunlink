(function () {
  'use strict';

  const DEFAULT_AI_PROMPT = [
    'Hãy viết tài liệu Hướng dẫn sử dụng chi tiết và mô tả đầy đủ các tính năng của TunLink bằng tiếng Việt theo định dạng Markdown chuẩn (#, ##, ###, danh sách, bảng so sánh):',
    '1. Giới thiệu tổng quan & Yêu cầu hệ thống',
    '2. Cách cài đặt, khởi chạy và ghép đôi nhiều máy (Windows, Ubuntu/Linux, macOS, Mobile /1 /2 /3)',
    '3. Trang chủ (Live Topology giật điện), Điều khiển từ xa 60fps (RustDesk, CrossDesk, RDP), Duyệt File & Terminal',
    '4. Chat AI, AI Swarm đa máy, Workflow DAG & Test Local AI Model (Model Lab)',
    '5. Liên minh Swarm (Blockchain TLT / Nhóm bạn riêng) & Quản trị API ngoài (/v1)',
    '6. Cloud Backup, Watchdog tự sửa, Tùy biến Studio (Sandbox an toàn) & Mẹo sử dụng hiệu quả.'
  ].join('\n');

  const state = {
    loaded: false,
    loading: false,
    generating: false,
    saving: false,
    mode: 'view', // 'view' | 'edit'
    showAiPanel: false,
    autoSaveAi: true,
    tocCollapsed: (() => {
      try {
        return localStorage.getItem('tunlink_guide_toc_collapsed') === '1';
      } catch {
        return false;
      }
    })(),
    doc: {
      path: 'docs/USER_GUIDE.md',
      content: '',
      exists: false,
      updatedAt: null,
      sizeBytes: 0,
      defaultModel: ''
    },
    draftText: '',
    aiPrompt: DEFAULT_AI_PROMPT,
    selectedModel: '',
    banner: null // { type: 'success'|'error'|'info', text: string }
  };

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      try {
        window.showToast(msg);
      } catch {}
    }
  }

  function slugify(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'sec';
  }

  function formatInline(rawEscaped) {
    const codeTokens = [];
    let s = rawEscaped.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    // Links: only allow http(s):// or relative / paths
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const cleanUrl = url.replace(/&amp;/g, '&').trim();
      if (!/^(https?:\/\/|\/|#)/i.test(cleanUrl)) {
        return label;
      }
      const safeHref = esc(cleanUrl);
      const isExternal = /^https?:\/\//i.test(cleanUrl);
      return `<a href="${safeHref}"${isExternal ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`;
    });

    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
    return s;
  }

  function parseTableRow(line) {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((c) => c.trim());
  }

  function isTableDivider(line) {
    return /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(line) ||
      /^\s*\|\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
  }

  function renderMarkdownSafe(mdText) {
    const raw = String(mdText || '').replace(/\r\n/g, '\n');
    if (!raw.trim()) {
      return {
        html: '<p class="muted">Chưa có nội dung hướng dẫn. Bấm <strong>🤖 Kêu Local AI viết</strong> hoặc <strong>✏️ Chỉnh sửa</strong> để bắt đầu.</p>',
        toc: []
      };
    }

    const lines = raw.split('\n');
    const out = [];
    const toc = [];
    const usedSlugs = new Map();
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block ```
      const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1; // skip closing fence
        out.push(`<pre${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${esc(codeLines.join('\n'))}</code></pre>`);
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        out.push('<hr />');
        i += 1;
        continue;
      }

      // Heading # .. ####
      const hMatch = line.match(/^\s*(#{1,4})\s+(.+?)\s*#*\s*$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const rawHeading = hMatch[2];
        const baseSlug = slugify(rawHeading);
        const count = (usedSlugs.get(baseSlug) || 0) + 1;
        usedSlugs.set(baseSlug, count);
        const id = count === 1 ? `guide-${baseSlug}` : `guide-${baseSlug}-${count}`;
        if (level >= 2 && level <= 3) {
          toc.push({ level, id, text: rawHeading.replace(/[*_`]/g, '') });
        }
        out.push(`<h${level} id="${esc(id)}">${formatInline(esc(rawHeading))}</h${level}>`);
        i += 1;
        continue;
      }

      // Markdown table
      if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
        const headers = parseTableRow(line);
        i += 2; // skip header + divider
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(parseTableRow(lines[i]));
          i += 1;
        }
        const thHtml = headers.map((h) => `<th>${formatInline(esc(h))}</th>`).join('');
        const bodyHtml = rows
          .map((r) => {
            const cells = headers.map((_, idx) => `<td>${formatInline(esc(r[idx] ?? ''))}</td>`).join('');
            return `<tr>${cells}</tr>`;
          })
          .join('');
        out.push(`<div class="guide-table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
        continue;
      }

      // Blockquote >
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        out.push(`<blockquote><p>${formatInline(esc(quoteLines.join(' ')))}</p></blockquote>`);
        continue;
      }

      // Unordered list - or *
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${formatInline(esc(lines[i].replace(/^\s*[-*+]\s+/, '')))}</li>`);
          i += 1;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // Ordered list 1.
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          items.push(`<li>${formatInline(esc(lines[i].replace(/^\s*\d+[.)]\s+/, '')))}</li>`);
          i += 1;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^\s*```/.test(lines[i]) &&
        !/^\s*#{1,4}\s+/.test(lines[i]) &&
        !/^\s*>\s?/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+[.)]\s+/.test(lines[i]) &&
        !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])
      ) {
        pLines.push(lines[i].trim());
        i += 1;
      }
      out.push(`<p>${formatInline(esc(pLines.join(' ')))}</p>`);
    }

    return { html: out.join('\n'), toc };
  }

  function collectAvailableLocalModels() {
    const found = new Set();
    if (state.doc.defaultModel) found.add(state.doc.defaultModel);
    const nodes = window.meshData?.nodes || [];
    for (const n of nodes) {
      const list = Array.isArray(n?.ollamaModels)
        ? n.ollamaModels
        : Array.isArray(n?.models)
          ? n.models
          : [];
      for (const m of list) {
        const name = typeof m === 'string' ? m : (m?.name || m?.id || '');
        if (name) found.add(String(name));
      }
      if (n?.activeModel) found.add(String(n.activeModel));
    }
    return Array.from(found);
  }

  function formatUpdatedTime(iso) {
    if (!iso) return 'Chưa lưu lần nào';
    try {
      return new Date(iso).toLocaleString('vi-VN');
    } catch {
      return iso;
    }
  }

  function dispatchPromptToChatAi(text) {
    const promptText = String(text || '').trim();
    if (!promptText) return;
    const qInput = document.getElementById('qchat-input');
    const qSend = document.getElementById('btn-qchat-send');
    if (qInput && qSend) {
      if (typeof window.switchWorkspaceTab === 'function') {
        window.switchWorkspaceTab('tab-ai');
      }
      qInput.value = promptText;
      qInput.focus();
      qSend.click();
      notify('💬 Đã gửi yêu cầu viết hướng dẫn sang Chat AI!');
      return;
    }
    fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: promptText, mode: 'local-ai', sender: 'Hướng dẫn' })
    })
      .then((r) => {
        if (r.ok) notify('💬 Đã gửi yêu cầu viết hướng dẫn sang AI!');
        else notify('❌ Không thể gửi tới Chat AI.');
      })
      .catch(() => notify('❌ Lỗi kết nối Chat AI.'));
  }

  function render() {
    const root = document.getElementById('guide-root');
    if (!root) return;

    const { html: renderedHtml, toc } = renderMarkdownSafe(state.doc.content);
    const models = collectAvailableLocalModels();
    const currentModel = state.selectedModel || state.doc.defaultModel || '';
    const lineCount = state.draftText ? state.draftText.split('\n').length : 0;

    const bannerHtml = state.banner
      ? `<div class="guide-status-banner ${state.banner.type === 'error' ? 'is-error' : state.banner.type === 'success' ? 'is-success' : ''}">
           <span>${esc(state.banner.text)}</span>
           <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-dismiss-banner">✕</button>
         </div>`
      : '';

    const aiPanelHtml = state.showAiPanel
      ? `<section class="guide-ai-panel" id="guide-ai-panel">
           <div class="guide-ai-head">
             <strong>🤖 Nhờ Local AI viết &amp; cập nhật Hướng dẫn sử dụng</strong>
             <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-close-ai">Đóng</button>
           </div>
           <div class="guide-ai-controls">
             <label class="guide-ai-field">
               <span>Yêu cầu cho Local AI (bạn có thể chỉnh nội dung muốn AI viết)</span>
               <textarea id="guide-ai-prompt" rows="4">${esc(state.aiPrompt)}</textarea>
             </label>
             <label class="guide-ai-field">
               <span>Model Local AI (Ollama)</span>
               <select id="guide-ai-model">
                 <option value="">Tự động theo cấu hình (${esc(state.doc.defaultModel || 'Local AI')})</option>
                 ${models.map((m) => `<option value="${esc(m)}" ${currentModel === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
               </select>
             </label>
           </div>
           <div class="guide-ai-footer">
             <label class="guide-checkbox-label">
               <input type="checkbox" id="guide-ai-autosave" ${state.autoSaveAi ? 'checked' : ''} />
               <span>Tự động lưu vào <code>docs/USER_GUIDE.md</code> sau khi Local AI viết xong</span>
             </label>
             <div class="guide-actions">
               <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-copy-ai-prompt">📋 Copy lệnh cho AI</button>
               <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-send-chat">💬 Gửi sang Chat AI</button>
               <button type="button" class="btn btn-primary btn-xs" id="btn-guide-run-ai" ${state.generating ? 'disabled' : ''}>
                 ${state.generating ? '⏳ Local AI đang viết...' : '⚡ Gọi Local AI viết ngay'}
               </button>
             </div>
           </div>
         </section>`
      : '';

    const mainBodyHtml = state.mode === 'edit'
      ? `<section class="card guide-content-card">
           <div class="guide-editor-wrap">
             <div class="guide-editor-bar">
               <strong>✏️ Soạn thảo Markdown (<code>docs/USER_GUIDE.md</code>)</strong>
               <span class="muted small-text">${lineCount} dòng • ${state.draftText.length} ký tự</span>
             </div>
             <textarea id="guide-md-editor" class="guide-editor-textarea" placeholder="# Hướng dẫn sử dụng TunLink...">${esc(state.draftText)}</textarea>
             <div class="guide-editor-bar">
               <span class="muted small-text">Hệ thống tự động kiểm tra chống rò rỉ API key / mật khẩu trước khi lưu.</span>
               <div class="guide-actions">
                 <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-cancel-edit">✖ Hủy</button>
                 <button type="button" class="btn btn-primary btn-xs" id="btn-guide-save" ${state.saving ? 'disabled' : ''}>
                   ${state.saving ? '⏳ Đang lưu...' : '💾 Lưu hướng dẫn'}
                 </button>
               </div>
             </div>
           </div>
         </section>`
      : `<div class="guide-layout ${toc.length === 0 ? 'no-toc' : ''} ${state.tocCollapsed ? 'toc-collapsed' : ''}">
           ${toc.length > 0 && !state.tocCollapsed ? `
             <aside class="card guide-toc-card">
               <div class="guide-toc-head">
                 <h3 class="guide-toc-title">Mục lục</h3>
                 <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-toc-collapse" title="Thu gọn mục lục">◀</button>
               </div>
               <ul class="guide-toc-list">
                 ${toc.map((item) => `<li><button type="button" class="guide-toc-link lvl-${item.level}" data-guide-jump="${esc(item.id)}" title="${esc(item.text)}">${esc(item.text)}</button></li>`).join('')}
               </ul>
             </aside>
           ` : ''}
           <article class="card guide-content-card">
             <div class="guide-markdown-body" id="guide-markdown-body">
               ${renderedHtml}
             </div>
           </article>
         </div>`;

    root.innerHTML = `
      <div class="guide-shell">
        <section class="card guide-hero">
          <div class="guide-hero-top">
            <div class="guide-title-block">
              <div class="guide-title-row">
                <h2>📖 Hướng dẫn sử dụng &amp; Mô tả Tính năng</h2>
                <span class="guide-path-badge">${esc(state.doc.path || 'docs/USER_GUIDE.md')}</span>
              </div>
              <div class="guide-meta-row">
                <span>Cập nhật: <strong>${esc(formatUpdatedTime(state.doc.updatedAt))}</strong></span>
                <span>•</span>
                <span>Dung lượng: <strong>${Number(state.doc.sizeBytes || 0)} bytes</strong></span>
              </div>
            </div>
            <div class="guide-actions">
              ${state.mode === 'view' && toc.length > 0 ? `
                <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-toggle-toc" title="Thu gọn hoặc mở lại Mục lục để đọc thoải mái hơn">
                  ${state.tocCollapsed ? '📑 Hiện mục lục' : '◀ Thu gọn mục lục'}
                </button>
              ` : ''}
              <button type="button" class="btn btn-accent btn-xs" id="btn-guide-ask-ai-config" title="Chat với AI để cài đặt &amp; tùy chỉnh TunLink dựa theo tài liệu này">
                💬 Nhờ AI tùy chỉnh TunLink
              </button>
              <button type="button" class="btn ${state.showAiPanel ? 'btn-accent' : 'btn-primary'} btn-xs" id="btn-guide-toggle-ai">
                🤖 Kêu Local AI viết
              </button>
              <button type="button" class="btn ${state.mode === 'edit' ? 'btn-accent' : 'btn-ghost'} btn-xs" id="btn-guide-toggle-edit">
                ${state.mode === 'edit' ? '👁️ Xem bản hoàn chỉnh' : '✏️ Chỉnh sửa'}
              </button>
              <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-sync-library" ${state.loading ? 'disabled' : ''} title="Đồng bộ tài liệu theo các tính năng &amp; phiên bản mới nhất">
                ✨ Đồng bộ bản mới
              </button>
              <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-reload" ${state.loading ? 'disabled' : ''}>
                ${state.loading ? '⏳' : '🔄'} Tải lại
              </button>
              <button type="button" class="btn btn-ghost btn-xs" id="btn-guide-copy">📋 Copy</button>
            </div>
          </div>
          ${bannerHtml}
          ${aiPanelHtml}
        </section>
        ${mainBodyHtml}
      </div>
    `;

    bindEvents(root);
  }

  function bindEvents(root) {
    root.querySelector('#btn-guide-toggle-ai')?.addEventListener('click', () => {
      state.showAiPanel = !state.showAiPanel;
      render();
    });

    root.querySelector('#btn-guide-close-ai')?.addEventListener('click', () => {
      state.showAiPanel = false;
      render();
    });

    root.querySelector('#btn-guide-dismiss-banner')?.addEventListener('click', () => {
      state.banner = null;
      render();
    });

    root.querySelector('#btn-guide-toggle-edit')?.addEventListener('click', () => {
      if (state.mode === 'view') {
        state.draftText = state.doc.content || '';
        state.mode = 'edit';
      } else {
        state.mode = 'view';
      }
      render();
    });

    root.querySelector('#btn-guide-cancel-edit')?.addEventListener('click', () => {
      state.mode = 'view';
      render();
    });

    const toggleToc = () => {
      state.tocCollapsed = !state.tocCollapsed;
      try {
        localStorage.setItem('tunlink_guide_toc_collapsed', state.tocCollapsed ? '1' : '0');
      } catch {}
      render();
    };
    root.querySelector('#btn-guide-toggle-toc')?.addEventListener('click', toggleToc);
    root.querySelector('#btn-guide-toc-collapse')?.addEventListener('click', toggleToc);

    root.querySelector('#btn-guide-ask-ai-config')?.addEventListener('click', () => {
      const qInput = document.getElementById('qchat-input');
      if (qInput && window.innerWidth >= 920) {
        if (typeof window.setSideDockCollapsed === 'function') {
          window.setSideDockCollapsed(false);
        }
        qInput.value = 'Dựa theo Hướng dẫn sử dụng TunLink, hãy giúp tôi cài đặt / tùy chỉnh: ';
        qInput.focus();
        qInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        notify('💬 Hãy nhập tính năng bạn muốn tùy chỉnh vào ô Chat nhanh bên phải!');
      } else {
        window.location.href = '/chat';
      }
    });

    root.querySelector('#btn-guide-reload')?.addEventListener('click', () => {
      load(true);
    });

    root.querySelector('#btn-guide-sync-library')?.addEventListener('click', async () => {
      await syncFromLibrary();
    });

    root.querySelector('#btn-guide-copy')?.addEventListener('click', async () => {
      const text = state.mode === 'edit' ? state.draftText : (state.doc.content || '');
      const ok = window.tunlinkCopyText ? await window.tunlinkCopyText(text) : false;
      if (ok) {
        notify('📋 Đã copy nội dung Markdown hướng dẫn!');
      } else {
        state.banner = { type: 'info', text: 'Hãy chọn văn bản trong chế độ Chỉnh sửa để copy thủ công.' };
        render();
      }
    });

    root.querySelector('#guide-md-editor')?.addEventListener('input', (e) => {
      state.draftText = e.target.value;
    });

    root.querySelector('#btn-guide-save')?.addEventListener('click', async () => {
      await saveGuide(state.draftText);
    });

    root.querySelector('#guide-ai-prompt')?.addEventListener('input', (e) => {
      state.aiPrompt = e.target.value;
    });

    root.querySelector('#guide-ai-model')?.addEventListener('change', (e) => {
      state.selectedModel = e.target.value;
    });

    root.querySelector('#guide-ai-autosave')?.addEventListener('change', (e) => {
      state.autoSaveAi = Boolean(e.target.checked);
    });

    root.querySelector('#btn-guide-copy-ai-prompt')?.addEventListener('click', async () => {
      const fullCmd = `Hãy đọc toàn bộ dự án TunLink (README.md, package.json, src/, public/) và viết hướng dẫn sử dụng + mô tả đầy đủ tính năng lưu vào docs/USER_GUIDE.md:\n\n${state.aiPrompt}`;
      const ok = window.tunlinkCopyText ? await window.tunlinkCopyText(fullCmd) : false;
      notify(ok ? '📋 Đã copy lệnh viết hướng dẫn cho AI!' : 'Không thể copy tự động trên trình duyệt này.');
    });

    root.querySelector('#btn-guide-send-chat')?.addEventListener('click', () => {
      const fullCmd = `Hãy đọc code TunLink và viết tài liệu hướng dẫn sử dụng chi tiết cho docs/USER_GUIDE.md:\n\n${state.aiPrompt}`;
      dispatchPromptToChatAi(fullCmd);
    });

    root.querySelector('#btn-guide-run-ai')?.addEventListener('click', async () => {
      await runLocalAiWriter();
    });

    root.querySelectorAll('[data-guide-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-guide-jump');
        const targetEl = targetId ? document.getElementById(targetId) : null;
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  async function load(forceToast = false) {
    state.loading = true;
    render();
    try {
      const res = await fetch('/api/guide');
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || (res.ok ? 'Phản hồi không phải JSON (proxy/CDN trả HTML lỗi).' : `HTTP ${res.status}`));
      }
      state.doc = {
        path: data.path || 'docs/USER_GUIDE.md',
        content: String(data.content || ''),
        exists: Boolean(data.exists),
        updatedAt: data.updatedAt || null,
        sizeBytes: Number(data.sizeBytes || 0),
        defaultModel: data.defaultModel || ''
      };
      if (state.mode === 'view') {
        state.draftText = state.doc.content;
      }
      state.loaded = true;
      if (forceToast) notify('🔄 Đã tải lại Hướng dẫn sử dụng.');
    } catch (err) {
      state.banner = { type: 'error', text: `Không tải được hướng dẫn: ${err.message}` };
    } finally {
      state.loading = false;
      render();
    }
  }

  async function saveGuide(content) {
    state.saving = true;
    state.banner = null;
    render();
    try {
      const res = await fetch('/api/guide', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: String(content || '') })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || (res.ok ? 'Phản hồi không phải JSON (proxy/CDN trả HTML lỗi).' : `HTTP ${res.status}`));
      }
      state.doc = {
        ...state.doc,
        content: String(data.content || ''),
        exists: Boolean(data.exists),
        updatedAt: data.updatedAt || null,
        sizeBytes: Number(data.sizeBytes || 0)
      };
      state.draftText = state.doc.content;
      state.mode = 'view';
      state.banner = { type: 'success', text: '✅ Đã lưu Hướng dẫn sử dụng vào docs/USER_GUIDE.md!' };
      notify('✅ Đã lưu Hướng dẫn sử dụng!');
    } catch (err) {
      state.banner = { type: 'error', text: `❌ Lỗi lưu hướng dẫn: ${err.message}` };
    } finally {
      state.saving = false;
      render();
    }
  }

  async function runLocalAiWriter() {
    state.generating = true;
    state.banner = null;
    render();
    try {
      const res = await fetch('/api/guide/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: state.aiPrompt,
          model: state.selectedModel,
          autoSave: state.autoSaveAi
        })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || (res.ok ? 'Phản hồi không phải JSON (proxy/CDN trả HTML lỗi).' : `HTTP ${res.status}`));
      }
      const draft = String(data.draft || '');
      state.draftText = draft;
      if (data.saved && data.state) {
        state.doc = {
          ...state.doc,
          content: String(data.state.content || draft),
          exists: true,
          updatedAt: data.state.updatedAt || new Date().toISOString(),
          sizeBytes: Number(data.state.sizeBytes || draft.length)
        };
        state.mode = 'view';
        state.banner = {
          type: 'success',
          text: `✅ Local AI (${data.modelUsed || 'local-ai'}) đã viết xong và lưu vào docs/USER_GUIDE.md!`
        };
      } else {
        state.mode = 'edit';
        state.banner = {
          type: 'info',
          text: `✨ Local AI (${data.modelUsed || 'local-ai'}) đã viết xong bản nháp! Hãy xem lại và bấm Lưu hướng dẫn.`
        };
      }
      notify('🤖 Local AI đã viết xong hướng dẫn!');
    } catch (err) {
      state.banner = {
        type: 'error',
        text: `⚠️ Chưa gọi được Local AI (${err.message}). Bạn có thể bấm "💬 Gửi sang Chat AI" hoặc "📋 Copy lệnh cho AI".`
      };
    } finally {
      state.generating = false;
      render();
    }
  }

  async function syncFromLibrary() {
    state.loading = true;
    state.banner = null;
    render();
    try {
      const res = await fetch('/api/guide/sync-library', { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || (res.ok ? 'Phản hồi không phải JSON (proxy/CDN trả HTML lỗi).' : `HTTP ${res.status}`));
      }
      if (data.state) {
        state.doc = {
          ...state.doc,
          content: String(data.state.content || ''),
          exists: Boolean(data.state.exists),
          updatedAt: data.state.updatedAt || null,
          sizeBytes: Number(data.state.sizeBytes || 0),
          defaultModel: data.state.defaultModel || state.doc.defaultModel || ''
        };
        state.draftText = state.doc.content;
        state.loaded = true;
      }
      state.mode = 'view';
      state.banner = {
        type: 'success',
        text: `✅ Đã đồng bộ Thư viện Hướng dẫn Nhanh (${data.entriesCount || 0} mục) theo phiên bản v${data.version || ''}!`
      };
      notify('✨ Đã đồng bộ hướng dẫn theo phiên bản mới!');
    } catch (err) {
      state.banner = { type: 'error', text: `❌ Lỗi đồng bộ hướng dẫn: ${err.message}` };
    } finally {
      state.loading = false;
      render();
    }
  }

  function normalizeGuideMatch(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .trim();
  }

  async function jumpToHeadingText(query) {
    const cleanQ = normalizeGuideMatch(query);
    if (!cleanQ) return;
    if (!state.loaded) {
      await load(false);
    } else if (state.mode !== 'view') {
      state.mode = 'view';
      render();
    }
    requestAnimationFrame(() => {
      const headings = document.querySelectorAll('#guide-markdown-body h2, #guide-markdown-body h3, #guide-markdown-body h4');
      let best = null;
      for (const h of headings) {
        const text = normalizeGuideMatch(h.textContent || '');
        if (text === cleanQ || text.includes(cleanQ) || cleanQ.includes(text)) {
          best = h;
          break;
        }
      }
      if (!best) {
        const words = cleanQ.split(/\s+/).filter((w) => w.length >= 3);
        let maxHits = 0;
        for (const h of headings) {
          const text = normalizeGuideMatch(h.textContent || '');
          let hits = 0;
          for (const w of words) {
            if (text.includes(w)) hits += 1;
          }
          if (hits > maxHits) {
            maxHits = hits;
            best = h;
          }
        }
      }
      if (best) {
        best.scrollIntoView({ behavior: 'smooth', block: 'start' });
        best.classList.add('guide-jump-flash');
        setTimeout(() => best.classList.remove('guide-jump-flash'), 1800);
      }
    });
  }

  function onTabShown() {
    if (!state.loaded) {
      load(false);
    } else {
      render();
    }
  }

  function openEditor() {
    state.mode = 'edit';
    state.draftText = state.doc.content || '';
    if (!state.loaded) {
      load(false);
    } else {
      render();
    }
  }

  function openAiWriter() {
    state.showAiPanel = true;
    if (!state.loaded) {
      load(false);
    } else {
      render();
    }
  }

  window.TunLinkGuide = {
    load,
    onTabShown,
    openEditor,
    openAiWriter,
    syncFromLibrary,
    jumpToHeadingText
  };
})();
