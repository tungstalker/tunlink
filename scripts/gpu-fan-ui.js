// ==== GPU FAN CONTROL (san 70%, >75C full, giu 10 phut) ====
async function loadGpuFan(targetNodeId) {
  const box = document.getElementById('gpu-fan-box');
  if (!box) return;
  const pill = document.getElementById('gpu-fan-pill');
  const listEl = document.getElementById('gpu-fan-gpus');
  const msg = document.getElementById('gpu-fan-msg');
  const selfId = (meshData && meshData.selfNodeId) || '';
  const nodeId = targetNodeId || (document.getElementById('ctrl-target-node') || {}).value || '';
  const viewer = (typeof getViewerNode === 'function') ? ((getViewerNode((meshData && meshData.nodes) || []) || {}).nodeId || selfId) : selfId;
  if (nodeId && nodeId !== selfId && nodeId !== viewer) {
    if (pill) { pill.className = 'pill pill-off'; pill.textContent = 'Mo tren may do'; }
    if (listEl) listEl.innerHTML = '';
    if (msg) msg.textContent = 'Quat chi chinh duoc tren chinh may co GPU. Hay mo TunLink tren may do roi bam Lam moi.';
    return;
  }
  try {
    const res = await fetch('/api/gpu/fan', { cache: 'no-store' });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status));
    const c = d.config || {};
    if (pill) {
      pill.className = 'pill ' + (c.enabled ? 'pill-ok' : 'pill-off');
      pill.textContent = c.enabled ? (c.mode === 'manual' ? 'Dang chay - thu cong' : 'Dang chay - tu dong') : 'Dang tat';
    }
    if (listEl) {
      const chips = (d.gpus || []).map(function (g) {
        var t = (g.tempC != null) ? (' - ' + g.tempC + ' do C') : '';
        var f = (g.fanPct != null) ? (' - ' + g.fanPct + '% quat') : ' - quat N/A';
        return '<span class="tele-chip green">VGA #' + g.index + ': ' + escapeHtml(g.name) + t + f + '</span>';
      });
      if (d.holdRemainSec > 0) chips.push('<span class="tele-chip">Giu full con ' + Math.ceil(d.holdRemainSec / 60) + ' phut</span>');
      listEl.innerHTML = chips.join('') || '<span class="muted small-text">Khong thay GPU.</span>';
    }
    const modeSel = document.getElementById('gpu-fan-mode');
    if (modeSel && document.activeElement !== modeSel) modeSel.value = c.mode || 'auto';
    const pctEl = document.getElementById('gpu-fan-pct');
    if (pctEl && document.activeElement !== pctEl) pctEl.value = String(c.mode === 'manual' ? (c.manualPct || 70) : (c.floor || 70));
    const lbl = document.getElementById('gpu-fan-pct-val');
    if (lbl) lbl.textContent = String(pctEl ? pctEl.value : 70) + '%';
    if (msg) msg.textContent = d.lastError ? ('Loi: ' + d.lastError) : (d.supported ? '' : ('Thong tin: ' + (d.readOnlyReason || '')));
  } catch (err) {
    if (pill) { pill.className = 'pill pill-err'; pill.textContent = 'Loi'; }
    if (msg) msg.textContent = 'Loi: ' + err.message;
  }
}

async function saveGpuFan(action) {
  const msg = document.getElementById('gpu-fan-msg');
  const mode = ((document.getElementById('gpu-fan-mode') || {}).value) || 'auto';
  const pct = Number(((document.getElementById('gpu-fan-pct') || {}).value) || 70);
  const body = (action === 'reset')
    ? { action: 'reset' }
    : { action: 'save', enabled: true, mode: mode, manualPct: pct, floor: pct, fullTemp: 75, holdMinutes: 10 };
  try {
    if (msg) msg.textContent = 'Dang ap dung...';
    const res = await fetch('/api/gpu/fan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status));
    await loadGpuFan();
    if (msg) msg.textContent = (action === 'reset') ? 'Da tra quat ve che do mac dinh cua hang.' : ('Da ap dung. ' + (d.lastError ? ('Loi: ' + d.lastError) : ''));
  } catch (err) {
    if (msg) msg.textContent = 'Loi: ' + err.message;
  }
}

document.getElementById('gpu-fan-pct')?.addEventListener('input', function (e) {
  const l = document.getElementById('gpu-fan-pct-val');
  if (l) l.textContent = e.target.value + '%';
});
document.getElementById('btn-gpu-fan-apply')?.addEventListener('click', function () { saveGpuFan('save'); });
document.getElementById('btn-gpu-fan-auto')?.addEventListener('click', function () { saveGpuFan('reset'); });
document.getElementById('btn-gpu-fan-refresh')?.addEventListener('click', function () { loadGpuFan(); });
