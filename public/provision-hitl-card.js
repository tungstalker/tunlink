/**
 * TunLink Web UI HITL Provision Approval Card.
 * Polls `/api/provision/approvals?status=pending` and renders compact approval
 * cards with "Duyệt tải" / "Từ chối" buttons (no Telegram, XSS-safe DOM).
 */

export function hitlCardStateToActions(card, isSubmitting = false) {
  const status = card?.status || 'pending';
  const disabled = isSubmitting || status !== 'pending';
  return {
    status,
    disabled,
    approveText: isSubmitting ? 'Đang duyệt...' : 'Duyệt tải',
    rejectText: 'Từ chối',
    canApprove: !disabled,
    canReject: !disabled
  };
}

(function () {
  if (typeof window === 'undefined' || window.__tlProvisionHitlMounted) return;
  window.__tlProvisionHitlMounted = true;

  const CONTAINER_ID = 'tl-provision-hitl-dock';
  const POLL_MS = 4000;
  let container = null;

  function ensureStyles() {
    if (document.getElementById('tl-provision-hitl-style')) return;
    const style = document.createElement('style');
    style.id = 'tl-provision-hitl-style';
    style.textContent = [
      `#${CONTAINER_ID}{position:fixed;right:16px;bottom:16px;z-index:9990;display:flex;flex-direction:column;gap:10px;max-width:360px;width:calc(100vw - 32px);pointer-events:none;}`,
      '.tl-hitl-card{pointer-events:auto;background:#141a24;border:1px solid #2b3b55;border-radius:10px;padding:12px 14px;color:#e8eef8;font:13px/1.45 system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45);}',
      '.tl-hitl-title{font-weight:600;margin-bottom:6px;display:flex;justify-content:space-between;gap:8px;}',
      '.tl-hitl-badge{font-size:11px;padding:1px 6px;border-radius:6px;background:#2a3548;color:#9fc5ff;}',
      '.tl-hitl-meta{font-size:12px;color:#c3cee0;display:grid;grid-template-columns:1fr 1fr;gap:3px 8px;margin-bottom:6px;}',
      '.tl-hitl-reason{font-size:12px;color:#9fb0c8;margin-bottom:10px;word-break:break-word;}',
      '.tl-hitl-actions{display:flex;gap:8px;justify-content:flex-end;}',
      '.tl-hitl-btn{border:0;border-radius:6px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;}',
      '.tl-hitl-btn-approve{background:#1f8f5f;color:#fff;}',
      '.tl-hitl-btn-reject{background:#3a4354;color:#e2e8f0;}',
      '.tl-hitl-btn:disabled{opacity:.6;cursor:wait;}',
      '.tl-hitl-status{margin-top:6px;font-size:12px;color:#7dd3a8;}'
    ].join('');
    document.head.appendChild(style);
  }

  function ensureContainer() {
    if (container && document.body.contains(container)) return container;
    ensureStyles();
    container = document.createElement('div');
    container.id = CONTAINER_ID;
    document.body.appendChild(container);
    return container;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function renderCards(items) {
    const dock = ensureContainer();
    dock.replaceChildren();
    for (const card of Array.isArray(items) ? items : []) {
      const box = el('div', 'tl-hitl-card');
      box.dataset.cardId = card.id;

      const title = el('div', 'tl-hitl-title');
      title.appendChild(el('span', '', `Duyệt tải model (${card.capability || 'capability'})`));
      title.appendChild(el('span', 'tl-hitl-badge', card.status || 'pending'));
      box.appendChild(title);

      const meta = el('div', 'tl-hitl-meta');
      meta.appendChild(el('div', '', `Node: ${card.target_node_id || '-'}`));
      meta.appendChild(el('div', '', `Slot: ${card.target_slot_id || '-'}`));
      meta.appendChild(el('div', '', `Model: ${card.model_id || '-'}`));
      meta.appendChild(el('div', '', `VRAM/Disk: ${card.estimated_vram_gb || 0} / ${card.estimated_disk_gb || 0} GB`));
      box.appendChild(meta);

      box.appendChild(el('div', 'tl-hitl-reason', card.reasoning || (card.reasons || []).join('; ') || 'Cần xác nhận trước khi tải.'));

      const statusLine = el('div', 'tl-hitl-status', '');
      const actions = el('div', 'tl-hitl-actions');
      const actionMeta = hitlCardStateToActions(card, false);
      const btnReject = el('button', 'tl-hitl-btn tl-hitl-btn-reject', actionMeta.rejectText);
      const btnApprove = el('button', 'tl-hitl-btn tl-hitl-btn-approve', actionMeta.approveText);
      btnReject.type = 'button';
      btnApprove.type = 'button';
      btnReject.disabled = actionMeta.disabled;
      btnApprove.disabled = actionMeta.disabled;

      let abortController = new AbortController();

      btnApprove.addEventListener('click', async () => {
        if (btnApprove.disabled) return;
        btnApprove.disabled = true;
        btnReject.disabled = true;
        btnApprove.textContent = 'Đang duyệt...';
        statusLine.textContent = 'Đang tải & kiểm tra smoke test...';
        try {
          const resp = await fetch(`/api/provision/approvals/${encodeURIComponent(card.id)}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
            signal: abortController.signal
          });
          const data = await resp.json().catch(() => ({}));
          statusLine.textContent = data.ok ? 'Đã duyệt & kích hoạt thành công.' : `Lỗi: ${data.error || 'không thể tải'}`;
          if (data.ok) {
            setTimeout(pollApprovals, 1200);
          } else {
            btnApprove.disabled = false;
            btnReject.disabled = false;
            btnApprove.textContent = 'Duyệt tải';
          }
        } catch (err) {
          if (err?.name === 'AbortError') return;
          statusLine.textContent = `Lỗi kết nối: ${err?.message || 'network'}`;
          btnApprove.disabled = false;
          btnReject.disabled = false;
          btnApprove.textContent = 'Duyệt tải';
        }
      }, { signal: abortController.signal });

      btnReject.addEventListener('click', async () => {
        if (btnReject.disabled) return;
        btnApprove.disabled = true;
        btnReject.disabled = true;
        try {
          await fetch(`/api/provision/approvals/${encodeURIComponent(card.id)}/reject`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ reason: 'user_rejected' }),
            signal: abortController.signal
          });
          abortController.abort();
          box.remove();
        } catch (err) {
          if (err?.name === 'AbortError') return;
          btnApprove.disabled = false;
          btnReject.disabled = false;
        }
      }, { signal: abortController.signal });

      actions.appendChild(btnReject);
      actions.appendChild(btnApprove);
      box.appendChild(actions);
      box.appendChild(statusLine);
      dock.appendChild(box);
    }
  }

  async function pollApprovals() {
    try {
      const resp = await fetch('/api/provision/approvals?status=pending', { cache: 'no-store' });
      if (!resp.ok) return;
      const data = await resp.json().catch(() => null);
      if (data?.ok) renderCards(data.items || []);
    } catch {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      pollApprovals();
      setInterval(pollApprovals, POLL_MS);
    });
  } else {
    pollApprovals();
    setInterval(pollApprovals, POLL_MS);
  }
})();
