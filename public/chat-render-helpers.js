/**
 * Incremental Chat Rendering, Smart Stick-to-Bottom Scroll & Ordered Markdown Helpers.
 * Zero dependencies; exposes `globalThis.TunLinkChatRender` for browser & Node vm tests.
 */
(function initTunLinkChatRender(root) {
  'use strict';

  const SMART_SCROLL_THRESHOLD_PX = 120;

  function defaultEsc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function defaultRenderInlineMarkdown(escapedText) {
    let out = String(escapedText ?? '');
    out = out.replace(/`([^`\n]+)`/g, '<code class="md-inline-code">$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    out = out.replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a class="md-link" href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );
    return out;
  }

  function defaultRenderCodeBlock(lang, codeRaw, escFn) {
    const safeLang = escFn(lang || 'code');
    const safeCode = escFn(codeRaw || '');
    return `<div class="md-code-wrap"><div class="md-code-head"><span>${safeLang}</span></div><pre><code>${safeCode}</code></pre></div>`;
  }

  function isNearBottom(metrics, thresholdPx = SMART_SCROLL_THRESHOLD_PX) {
    const m = metrics || {};
    const scrollHeight = Number(m.scrollHeight) || 0;
    const scrollTop = Number(m.scrollTop) || 0;
    const clientHeight = Number(m.clientHeight) || 0;
    if (scrollHeight <= clientHeight) return true;
    const limit = Number.isFinite(Number(thresholdPx)) ? Number(thresholdPx) : SMART_SCROLL_THRESHOLD_PX;
    return (scrollHeight - scrollTop - clientHeight) <= limit;
  }

  function computeShouldAutoScroll({
    scrollHeight = 0,
    scrollTop = 0,
    clientHeight = 0,
    userJustSent = false,
    initialLoad = false,
    thresholdPx = SMART_SCROLL_THRESHOLD_PX
  } = {}) {
    if (initialLoad || userJustSent) return true;
    return isNearBottom({ scrollHeight, scrollTop, clientHeight }, thresholdPx);
  }

  function computeMessageRenderKey(msg, job = null, uiState = {}) {
    const m = msg || {};
    const meta = m.meta || {};
    const ui = uiState || {};
    const j = job || null;
    const orch = meta.orchestration && typeof meta.orchestration === 'object'
      ? {
          id: orchVal(meta.orchestration.id),
          status: orchVal(meta.orchestration.status),
          pct: Number(meta.orchestration.pct) || 0,
          subs: Array.isArray(meta.orchestration.subtasks)
            ? meta.orchestration.subtasks.map((s) => [
                s?.id || '',
                s?.status || '',
                Number(s?.pct) || 0,
                Array.isArray(s?.artifacts) ? s.artifacts.length : 0,
                s?.error || ''
              ])
            : []
        }
      : null;

    function orchVal(v) {
      return v == null ? '' : String(v);
    }

    const payload = {
      id: m.id || '',
      role: m.role || '',
      sender: m.sender || '',
      text: m.text || '',
      ts: m.updatedAt || m.createdAt || '',
      status: meta.status || '',
      streaming: Boolean(meta.streaming),
      thinking: Boolean(meta.thinking),
      att: Array.isArray(m.attachments) ? m.attachments.length : 0,
      fc: Array.isArray(meta.fileChanges) ? meta.fileChanges.length : 0,
      steps: Array.isArray(meta.steps)
        ? meta.steps.map((s) => `${s?.id || ''}:${s?.status || ''}:${s?.detail || ''}`)
        : [],
      dl: Array.isArray(meta.downloads)
        ? meta.downloads.map((d) => `${d?.id || ''}:${d?.status || ''}:${d?.percent ?? ''}:${d?.downloadedBytes || 0}`)
        : [],
      orch,
      bu: Array.isArray(meta.brainUpdates)
        ? meta.brainUpdates.map((u) => `${u?.kind || ''}:${u?.action || ''}:${u?.id || u?.name || ''}`)
        : [],
      bt: meta.brainToast || '',
      sp: meta.suggestedProject ? `${meta.suggestedProject.projectId || ''}:${meta.suggestedProject.projectName || ''}` : '',
      job: j
        ? {
            id: j.id || '',
            status: j.status || '',
            finishedAt: j.finishedAt || '',
            planSummary: j.planSummary || '',
            error: j.error || '',
            subs: Array.isArray(j.subtasks)
              ? j.subtasks.map((s) => [s?.id || '', s?.status || '', s?.output?.length || 0, s?.modifiedFiles?.length || 0])
              : [],
            steps: Array.isArray(j.progressSteps)
              ? j.progressSteps.map((s) => `${s?.id || ''}:${s?.status || ''}:${s?.detail || ''}`)
              : [],
            dl: Array.isArray(j.downloads)
              ? j.downloads.map((d) => `${d?.id || ''}:${d?.status || ''}:${d?.percent ?? ''}:${d?.downloadedBytes || 0}`)
              : []
          }
        : null,
      ui: {
        isLatest: Boolean(ui.isLatest),
        unread: Boolean(ui.unread),
        isSpeaking: Boolean(ui.isSpeaking),
        isExpanded: Boolean(ui.isExpanded),
        trayOpen: Boolean(ui.trayOpen),
        vote: ui.vote || '',
        voteNote: ui.voteNote || '',
        dislikeOpen: Boolean(ui.dislikeOpen),
        activeReviewPath: ui.activeReviewPath || ''
      }
    };
    return JSON.stringify(payload);
  }

  function getElAttr(el, name, datasetKey) {
    if (!el) return '';
    if (datasetKey && el.dataset && typeof el.dataset[datasetKey] === 'string' && el.dataset[datasetKey]) {
      return el.dataset[datasetKey];
    }
    if (typeof el.getAttribute === 'function') {
      const v = el.getAttribute(name);
      return v == null ? '' : String(v);
    }
    return '';
  }

  function setElAttr(el, name, datasetKey, val) {
    if (!el) return;
    const str = String(val ?? '');
    if (typeof el.setAttribute === 'function') el.setAttribute(name, str);
    if (datasetKey && el.dataset) el.dataset[datasetKey] = str;
  }

  function getChildList(container) {
    if (!container) return [];
    const src = container.children || container.childNodes || [];
    return Array.from(src);
  }

  function reconcileMessageList(container, items, { createNode, updateNode } = {}) {
    const stats = { appended: 0, updated: 0, removed: 0, unchanged: 0 };
    if (!container) return stats;
    const list = Array.isArray(items) ? items : [];
    const wantedIds = new Set(list.map((it) => String(it.id)));
    const existingById = new Map();

    // Remove placeholders (when list is non-empty) and stale message nodes
    for (const child of getChildList(container)) {
      const msgId = getElAttr(child, 'data-msg-id', 'msgId');
      if (!msgId) {
        if (list.length > 0 && typeof container.removeChild === 'function') {
          container.removeChild(child);
        }
        continue;
      }
      if (!wantedIds.has(msgId)) {
        if (typeof container.removeChild === 'function') {
          container.removeChild(child);
          stats.removed += 1;
        }
      } else {
        existingById.set(msgId, child);
      }
    }

    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      const id = String(item.id);
      const nextKey = String(item.renderKey ?? '');
      const existing = existingById.get(id);
      const currentChildren = getChildList(container);
      const refNode = currentChildren[i] || null;

      if (existing) {
        const prevKey = getElAttr(existing, 'data-render-key', 'renderKey');
        if (prevKey === nextKey) {
          stats.unchanged += 1;
        } else {
          if (typeof updateNode === 'function') updateNode(existing, item);
          setElAttr(existing, 'data-render-key', 'renderKey', nextKey);
          stats.updated += 1;
        }
        if (refNode !== existing) {
          if (typeof container.insertBefore === 'function' && refNode) {
            container.insertBefore(existing, refNode);
          } else if (typeof container.appendChild === 'function') {
            container.appendChild(existing);
          }
        }
      } else {
        const created = typeof createNode === 'function' ? createNode(item) : null;
        if (!created) continue;
        setElAttr(created, 'data-msg-id', 'msgId', id);
        setElAttr(created, 'data-render-key', 'renderKey', nextKey);
        if (refNode && typeof container.insertBefore === 'function') {
          container.insertBefore(created, refNode);
        } else if (typeof container.appendChild === 'function') {
          container.appendChild(created);
        }
        stats.appended += 1;
      }
    }
    return stats;
  }

  function renderOrderedProseBlock(rawProse, { escFn, inlineFn }) {
    const lines = String(rawProse || '').split(/\r?\n/);
    const html = [];
    let listTag = null;
    let olExpectedNext = 1;
    let quoteLines = [];
    let paraLines = [];

    const flushPara = () => {
      if (paraLines.length === 0) return;
      html.push(`<p>${inlineFn(escFn(paraLines.join('\n')))}</p>`);
      paraLines = [];
    };
    const flushList = () => {
      if (!listTag) return;
      html.push(`</${listTag}>`);
      listTag = null;
      olExpectedNext = 1;
    };
    const flushQuote = () => {
      if (quoteLines.length === 0) return;
      html.push(`<blockquote>${inlineFn(escFn(quoteLines.join('\n')))}</blockquote>`);
      quoteLines = [];
    };

    const peekNextNonEmpty = (fromIdx) => {
      for (let j = fromIdx + 1; j < lines.length; j += 1) {
        const t = lines[j].trim();
        if (t) return lines[j];
      }
      return null;
    };

    const olRe = /^\s*(\d+)[.)]\s+(.+)$/;
    const ulRe = /^\s*[-*•+]\s+(.+)$/;

    for (let i = 0; i < lines.length; i += 1) {
      const ln = lines[i];
      const trimmed = ln.trim();
      if (!trimmed) {
        flushPara();
        flushQuote();
        if (listTag === 'ol') {
          const nextLn = peekNextNonEmpty(i);
          if (nextLn && olRe.test(nextLn)) {
            continue;
          }
        }
        flushList();
        continue;
      }

      const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        flushPara();
        flushList();
        flushQuote();
        const lvl = hMatch[1].length;
        html.push(`<h${lvl}>${inlineFn(escFn(hMatch[2]))}</h${lvl}>`);
        continue;
      }

      const qMatch = ln.match(/^\s*>\s?(.*)$/);
      if (qMatch) {
        flushPara();
        flushList();
        quoteLines.push(qMatch[1]);
        continue;
      }
      flushQuote();

      const ulMatch = ln.match(ulRe);
      if (ulMatch) {
        flushPara();
        if (listTag !== 'ul') {
          flushList();
          listTag = 'ul';
          html.push('<ul>');
        }
        html.push(`<li>${inlineFn(escFn(ulMatch[1]))}</li>`);
        continue;
      }

      const olMatch = ln.match(olRe);
      if (olMatch) {
        flushPara();
        const num = parseInt(olMatch[1], 10);
        if (listTag !== 'ol') {
          flushList();
          listTag = 'ol';
          olExpectedNext = Number.isFinite(num) ? num : 1;
          html.push(olExpectedNext === 1 ? '<ol>' : `<ol start="${olExpectedNext}">`);
        }
        const safeNum = Number.isFinite(num) ? num : olExpectedNext;
        const liAttr = safeNum !== olExpectedNext ? ` value="${safeNum}"` : '';
        html.push(`<li${liAttr}>${inlineFn(escFn(olMatch[2]))}</li>`);
        olExpectedNext = safeNum + 1;
        continue;
      }

      flushList();
      paraLines.push(ln);
    }

    flushPara();
    flushList();
    flushQuote();
    return html.join('');
  }

  function renderOrderedSafeMarkdown(mdText, options = {}) {
    const text = String(mdText || '');
    if (!text.trim()) return '';
    const escFn = typeof options.esc === 'function' ? options.esc : defaultEsc;
    const inlineFn = typeof options.renderInlineMarkdown === 'function'
      ? options.renderInlineMarkdown
      : defaultRenderInlineMarkdown;
    const codeFn = typeof options.renderCodeBlock === 'function'
      ? options.renderCodeBlock
      : (lang, codeRaw) => defaultRenderCodeBlock(lang, codeRaw, escFn);

    const parts = [];
    const codeFenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
    let lastIdx = 0;
    let match;
    while ((match = codeFenceRe.exec(text)) !== null) {
      if (match.index > lastIdx) {
        parts.push(renderOrderedProseBlock(text.slice(lastIdx, match.index), { escFn, inlineFn }));
      }
      const lang = (match[1] || 'code').trim();
      const codeRaw = match[2] || '';
      parts.push(codeFn(lang, codeRaw));
      lastIdx = codeFenceRe.lastIndex;
    }
    if (lastIdx < text.length) {
      parts.push(renderOrderedProseBlock(text.slice(lastIdx), { escFn, inlineFn }));
    }
    return parts.join('');
  }

  const api = {
    SMART_SCROLL_THRESHOLD_PX,
    isNearBottom,
    computeShouldAutoScroll,
    computeMessageRenderKey,
    reconcileMessageList,
    renderOrderedSafeMarkdown
  };

  root.TunLinkChatRender = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
