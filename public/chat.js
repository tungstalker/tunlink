let chatState = null;
let isLocalClient = false;
let lastMsgFingerprint = '';
let lastRosterFingerprint = '';
let pollTimer = null;

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__t);
  window.__t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function init() {
  try {
    const res = await fetch('/api/chat/session');
    const sess = await res.json();
    isLocalClient = Boolean(sess.isLocal);
    if (!sess.authenticated) {
      document.getElementById('login-sub').textContent = `Máy chủ: ${sess.nodeName} • Nhập mã PIN điện thoại (xem trên Dashboard PC) để kết nối.`;
      document.getElementById('login-view').classList.remove('hidden');
      document.getElementById('chat-view').classList.add('hidden');
      return;
    }
    showChatView();
  } catch (err) {
    showToast(`Lỗi kết nối: ${err.message}`);
  }
}

function showChatView() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('chat-view').classList.remove('hidden');
  if (!isLocalClient) {
    document.getElementById('btn-logout').classList.remove('hidden');
  }
  fetchChatState();
  clearInterval(pollTimer);
  pollTimer = setInterval(fetchChatState, 2500);
}

async function fetchChatState() {
  try {
    const res = await fetch('/api/chat/state');
    if (res.status === 401) {
      clearInterval(pollTimer);
      document.getElementById('chat-view').classList.add('hidden');
      document.getElementById('login-view').classList.remove('hidden');
      return;
    }
    if (!res.ok) return;
    chatState = await res.json();
    renderState();
  } catch {}
}

function renderState() {
  if (!chatState) return;
  const roster = chatState.roster || [];
  const aiCount = roster.reduce((acc, r) => acc + r.models.length + r.clis.length, 0);
  const androidCount = roster.filter((r) => r.deviceType === 'mobile' || r.platform === 'android').length;
  const pcCount = roster.length - androidCount;
  document.getElementById('hdr-sub').textContent = `${pcCount} PC${androidCount ? ` + ${androidCount} 📱 Android` : ''} online • ${aiCount} model/AI sẵn sàng`;

  renderRosterControls(roster, chatState.leadAi);
  renderMessages(chatState.messages || [], chatState.jobs || []);
  renderChatMatrix(chatState.liveMatrix);

  const badge = document.getElementById('chat-bridge-badge');
  const cb = chatState.chatBridge;
  if (badge && cb) {
    const active = [];
    if (cb.telegram?.connected) active.push('✈️ TG');
    if (cb.discord?.connected) active.push('💬 DC');
    badge.textContent = active.length > 0 ? `🟢 ${active.join(' + ')}` : '✈️ TG / Discord';
  }
}

let chatMatrixPinned = false;
document.getElementById('btn-toggle-matrix')?.addEventListener('click', () => {
  const drawer = document.getElementById('chat-matrix-drawer');
  if (!drawer) return;
  const nowHidden = drawer.classList.toggle('hidden');
  chatMatrixPinned = !nowHidden;
});

function renderChatMatrix(mat) {
  if (!mat) return;
  const drawer = document.getElementById('chat-matrix-drawer');
  const pill = document.getElementById('chat-matrix-pill');
  const nodesEl = document.getElementById('chat-matrix-nodes');
  const flowsEl = document.getElementById('chat-matrix-flows');
  if (!drawer || !nodesEl || !flowsEl) return;

  // Auto-open live matrix strip whenever AI is actively running!
  if ((mat.activeCount || 0) > 0 && drawer.classList.contains('hidden')) {
    drawer.classList.remove('hidden');
  }

  if (pill) {
    pill.textContent = mat.summary || '🟢 Sẵn sàng';
    pill.className = `pill ${(mat.activeCount || 0) > 0 ? 'pill-run' : 'pill-done'}`;
  }

  nodesEl.innerHTML = (mat.nodes || []).map((n) => `
    <div class="cm-node ${n.state === 'running' ? 'running' : ''}">
      <div class="cm-node-top">
        <span>${esc(n.icon || '💻')} ${esc(n.nodeName)}</span>
        <span>${n.state === 'running' ? '⚡' : (n.online ? '🟢' : '⚪')}</span>
      </div>
      <div class="cm-model">🧠 ${esc(n.activeModel || 'Sẵn sàng')}</div>
      <div class="cm-act">${esc(n.actionIcon || '💤')} ${esc(n.actionLabel || 'Rảnh')}</div>
    </div>
  `).join('');

  const flows = (mat.flows || []).slice(0, 4);
  if (flows.length === 0) {
    flowsEl.innerHTML = '';
  } else {
    flowsEl.innerHTML = flows.map((f) => `
      <div class="cm-flow ${f.status === 'running' ? 'running' : ''}">
        <span>${esc(f.icon || '⚡')} <strong>${esc(f.fromNodeName)}</strong> → <strong>${esc(f.toNodeName)}</strong>: ${esc(f.actionLabel)}${f.model ? ` (${esc(f.model)})` : ''}</span>
        <span>${f.status === 'running' ? '⏳' : (f.status === 'error' ? '❌' : '✅')} ${(((f.liveDurationMs || f.durationMs || 0) / 1000).toFixed(1))}s</span>
      </div>
    `).join('');
  }
}

function renderRosterControls(roster, leadAi) {
  const fp = JSON.stringify({ roster, leadAi });
  if (fp === lastRosterFingerprint) return;
  lastRosterFingerprint = fp;

  // Build Lead AI options (Smart Auto-Router FIRST + every machine's Ollama, External API, Rotate & CLIs!)
  const leadSel = document.getElementById('sel-lead-ai');
  const prevLead = leadSel.value;
  const autoOpt = {
    val: JSON.stringify({ nodeId: '__auto__', engine: 'auto-smart', model: '' }),
    label: '✨ Tự chọn AI tối ưu (Local AI ↔ API ↔ Xoay vòng)'
  };
  const leadOptions = [autoOpt];
  for (const r of roster) {
    if (Array.isArray(r.engines) && r.engines.includes('external-api')) {
      const val = JSON.stringify({ nodeId: r.nodeId, engine: 'external-api', model: '' });
      leadOptions.push({ val, label: `☁️ ${r.nodeName} • External API Pool (0% RAM/GPU)` });
    }
    if (Array.isArray(r.engines) && r.engines.includes('auto-rotate')) {
      const val = JSON.stringify({ nodeId: r.nodeId, engine: 'auto-rotate', model: 'auto-rotate' });
      leadOptions.push({ val, label: `🔄 ${r.nodeName} • Tự xoay vòng CLI / Tài khoản` });
    }
    if (r.ollamaAvailable) {
      for (const m of r.models) {
        const val = JSON.stringify({ nodeId: r.nodeId, engine: 'local-ai', model: m });
        leadOptions.push({ val, label: `🧠 ${r.nodeName} • Ollama: ${m}${m === r.activeModel ? ' ★' : ''}` });
      }
    }
    for (const cli of r.clis) {
      const val = JSON.stringify({ nodeId: r.nodeId, engine: cli, model: cli });
      leadOptions.push({ val, label: `⚡ ${r.nodeName} • CLI: ${cli.toUpperCase()}` });
    }
  }
  if (leadOptions.length === 0) {
    leadSel.innerHTML = '<option value="">(Chưa có máy nào bật Ollama/CLI)</option>';
  } else {
    leadSel.innerHTML = leadOptions.map((o) => `<option value="${esc(o.val)}">${esc(o.label)}</option>`).join('');
    if (prevLead && leadOptions.some((o) => o.val === prevLead)) {
      leadSel.value = prevLead;
    } else if (leadAi?.nodeId) {
      const match = leadOptions.find((o) => {
        const p = JSON.parse(o.val);
        return p.nodeId === leadAi.nodeId && p.engine === leadAi.engine && (!leadAi.model || p.model === leadAi.model);
      });
      if (match) leadSel.value = match.val;
    }
  }

  // Build Target Host Project dropdown across ALL linked machines
  const projSel = document.getElementById('sel-project');
  const prevProj = projSel.value;
  const projOpts = ['<option value="">💬 Hỏi đáp / Điều phối tự do</option>'];
  for (const r of roster) {
    for (const p of r.projects || []) {
      const val = JSON.stringify({ hostNodeId: r.nodeId, projectId: p.id });
      projOpts.push(`<option value="${esc(val)}">📁 ${esc(r.nodeName)} / ${esc(p.name)}</option>`);
    }
  }
  projSel.innerHTML = projOpts.join('');
  if (prevProj) {
    const exists = Array.from(projSel.options).some((o) => o.value === prevProj);
    if (exists) projSel.value = prevProj;
  }

  // Per-machine quick model switcher right on phone!
  const machEl = document.getElementById('mobile-machines');
  machEl.innerHTML = roster
    .map((r) => {
      const cliBadges = r.clis.length > 0 ? ` • CLI: ${r.clis.join(', ')}` : '';
      if (!r.ollamaAvailable) {
        return `
          <div class="machine-row">
            <div><strong>${esc(r.nodeName)}</strong> <span class="hdr-sub">(${esc(r.gpu)}${esc(cliBadges)})</span></div>
            <button type="button" class="btn btn-xs btn-accent" onclick="startOllamaOn('${esc(r.nodeId)}')">▶ Bật Ollama</button>
          </div>`;
      }
      const opts = r.models
        .map((m) => `<option value="${esc(m)}" ${m === r.activeModel ? 'selected' : ''}>${esc(m)}</option>`)
        .join('');
      return `
        <div class="machine-row">
          <div><strong>${esc(r.nodeName)}</strong> <span class="hdr-sub">(${r.vramGb}GB VRAM${esc(cliBadges)})</span></div>
          <div style="display:flex;gap:6px;align-items:center;">
            <select id="m-sel-${esc(r.nodeId)}">${opts || '<option value="">Chưa có model</option>'}</select>
            <button type="button" class="btn btn-xs btn-primary" onclick="switchModelOn('${esc(r.nodeId)}')">Đổi</button>
          </div>
        </div>`;
    })
    .join('');
}

function renderMessages(messages, jobs) {
  const jobMap = new Map(jobs.map((j) => [j.id, j]));
  const fp = JSON.stringify({
    m: messages.map((x) => [x.id, x.text, x.meta?.status]),
    j: jobs.slice(0, 8).map((j) => [j.id, j.status, j.subtasks.map((s) => [s.id, s.status, s.modifiedFiles?.length])])
  });
  if (fp === lastMsgFingerprint) return;
  lastMsgFingerprint = fp;

  const stream = document.getElementById('chat-stream');
  const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 120;

  if (messages.length === 0) {
    stream.innerHTML = `
      <div class="msg assistant">
        <div class="msg-meta">🤖 TunLink AI Swarm</div>
        <div class="bubble">Xin chào! Chọn <strong>AI Điều phối trưởng</strong> ở thanh <strong>⚙️ AI & Model</strong> phía trên, chọn dự án đích (nếu cần sửa code) rồi nhắn yêu cầu — AI Điều phối sẽ tự động chia nhỏ công việc cho các máy AI khác và cập nhật file về máy chủ dự án cho anh!</div>
      </div>`;
    return;
  }

  stream.innerHTML = messages
    .map((m) => {
      const job = m.jobId ? jobMap.get(m.jobId) : null;
      let jobHtml = '';
      if (job && job.subtasks && job.subtasks.length > 0) {
        const stPill =
          job.status === 'done'
            ? '<span class="pill pill-done">Hoàn thành</span>'
            : job.status === 'error'
            ? '<span class="pill pill-err">Có lỗi</span>'
            : `<span class="pill pill-run">${esc(job.status)}...</span>`;
        const subHtml = job.subtasks
          .map((s) => {
            const ic = s.status === 'done' ? '✅' : s.status === 'error' ? '❌' : s.status === 'running' ? '⏳' : '🕒';
            const filesTag = s.modifiedFiles?.length ? ` • 📝 ${esc(s.modifiedFiles.join(', '))}` : '';
            return `
              <div class="subtask-item">
                <div class="subtask-top">
                  <strong>${ic} ${esc(s.title)}</strong>
                  <span class="hdr-sub">${esc(s.targetNodeName)} (${esc(s.model || s.engine)})</span>
                </div>
                ${filesTag ? `<div class="hdr-sub">${filesTag}</div>` : ''}
                ${s.output ? `<div class="subtask-out">${esc(s.output.slice(0, 260))}</div>` : ''}
              </div>`;
          })
          .join('');
        jobHtml = `
          <div class="swarm-card">
            <div class="swarm-head">
              <strong>🔀 Phân bổ đa máy (${job.subtasks.length} việc con)</strong>
              ${stPill}
            </div>
            ${subHtml}
          </div>`;
      }
      return `
        <div class="msg ${m.role === 'user' ? 'user' : 'assistant'}">
          <div class="msg-meta">${esc(m.sender)} • ${new Date(m.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</div>
          <div class="bubble">${esc(m.text)}</div>
          ${jobHtml}
        </div>`;
    })
    .join('');

  if (nearBottom || messages.length <= 2) {
    stream.scrollTop = stream.scrollHeight;
  }
}

window.fillPrompt = function (txt) {
  const inp = document.getElementById('chat-input');
  inp.value = txt;
  inp.focus();
};

window.switchModelOn = async function (nodeId) {
  const sel = document.getElementById(`m-sel-${nodeId}`);
  const model = sel ? sel.value : '';
  if (!model) return;
  showToast(`⏳ Đang nạp model ${model}...`);
  const res = await fetch('/api/chat/switch-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, model, preload: true, unloadOthers: true })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã chuyển sang model ${model}!`);
  lastRosterFingerprint = '';
  fetchChatState();
};

window.startOllamaOn = async function (nodeId) {
  showToast('⏳ Đang khởi động Ollama...');
  const res = await fetch('/api/chat/start-ollama', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId })
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) return showToast(`❌ ${data.error}`);
  showToast(`✅ ${data.message}`);
  lastRosterFingerprint = '';
  fetchChatState();
};

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const secret = document.getElementById('pin-input').value.trim();
  const errEl = document.getElementById('login-err');
  errEl.textContent = '';

  // Try Web Password login first (remembers trusted device across full website + /chat!), then fallback to legacy PIN
  let res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: secret, remember: true })
  });
  if (!res.ok) {
    res = await fetch('/api/chat/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: secret })
    });
  }
  const data = await res.json();
  if (!res.ok) {
    errEl.textContent = data.error || 'Sai mật khẩu hoặc mã PIN!';
    return;
  }
  document.getElementById('pin-input').value = '';
  showChatView();
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.reload();
});

document.getElementById('btn-toggle-cfg').addEventListener('click', () => {
  document.getElementById('config-drawer').classList.toggle('hidden');
});

document.getElementById('btn-clear-chat').addEventListener('click', async () => {
  if (!confirm('Xóa lịch sử cuộc trò chuyện?')) return;
  await fetch('/api/chat/clear', { method: 'POST' });
  lastMsgFingerprint = '';
  fetchChatState();
});

document.getElementById('sel-lead-ai').addEventListener('change', async (e) => {
  if (!e.target.value) return;
  try {
    const lead = JSON.parse(e.target.value);
    await fetch('/api/chat/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lead)
    });
    showToast(`🧠 Đã đặt AI Điều phối trưởng: ${lead.model || lead.engine}`);
  } catch {}
});

const chatInput = document.getElementById('chat-input');
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    document.getElementById('chat-form').requestSubmit();
  }
});

document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;

  const btn = document.getElementById('btn-send');
  const mode = document.getElementById('sel-mode').value;
  let leadAi = null;
  try { leadAi = JSON.parse(document.getElementById('sel-lead-ai').value); } catch {}
  let proj = { hostNodeId: '', projectId: '' };
  try { proj = JSON.parse(document.getElementById('sel-project').value || '{}'); } catch {}

  btn.disabled = true;
  chatInput.value = '';
  try {
    const res = await fetch('/api/chat/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        mode,
        leadAi,
        hostNodeId: proj.hostNodeId || '',
        projectId: proj.projectId || ''
      })
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(`❌ ${data.error}`);
      chatInput.value = text;
      return;
    }
    lastMsgFingerprint = '';
    fetchChatState();
  } finally {
    btn.disabled = false;
  }
});

init();
