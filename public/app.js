let meshData = null;
let selectedFiles = [];
let lastPendingFingerprint = '';
let lastDiscoveredFingerprint = '';

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3800);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function platformBadge(platform) {
  if (platform === 'win32') return '🪟 Windows';
  if (platform === 'linux') return '🐧 Linux/Ubuntu';
  if (platform === 'darwin') return '🍎 macOS';
  return `💻 ${platform || 'OS'}`;
}

async function fetchMesh() {
  try {
    const res = await fetch('/api/mesh/nodes');
    if (!res.ok) return;
    meshData = await res.json();
    renderAll();
  } catch {
    // ignore transient poll error
  }
}

function renderPending(pending) {
  const incoming = pending?.incoming || [];
  const outgoing = pending?.outgoing || [];
  const fingerprint = JSON.stringify({
    inIds: incoming.map((r) => ({ id: r.reqId, wc: r.waitingClaim, err: r.lastError })),
    outIds: outgoing.map((r) => r.reqId)
  });

  const section = document.getElementById('pending-section');
  if (incoming.length === 0 && outgoing.length === 0) {
    lastPendingFingerprint = fingerprint;
    section.classList.add('hidden');
    section.innerHTML = '';
    return;
  }

  if (fingerprint === lastPendingFingerprint) return;
  lastPendingFingerprint = fingerprint;
  section.classList.remove('hidden');

  const inHtml = incoming
    .map(
      (r) => `
      <div class="pending-card">
        <div class="pending-info">
          <strong>🔔 Yêu cầu liên kết từ ${escapeHtml(r.fromNodeName)} (${escapeHtml(r.fromUrl || 'Remote')} • ${platformBadge(r.fromPlatform)})</strong>
          <span class="muted">${
            r.waitingClaim
              ? '⏳ Đã lưu xác nhận — đang chờ máy kia (sau NAT) tự hoàn tất đồng bộ khóa...'
              : r.lastError
              ? `❌ ${escapeHtml(r.lastError)}`
              : `Máy này đã nhập đúng mật khẩu của bạn. Nhập mật khẩu của <strong>${escapeHtml(r.fromNodeName)}</strong> để xác nhận liên kết 2 chiều:`
          }</span>
        </div>
        <form class="pending-actions" onsubmit="approvePairing(event, '${escapeHtml(r.reqId)}')">
          <input id="approve-pw-${escapeHtml(r.reqId)}" type="text" placeholder="Mật khẩu của ${escapeHtml(r.fromNodeName)}" required />
          <button type="submit" class="btn btn-primary btn-xs">✅ Xác nhận liên kết</button>
          <button type="button" class="btn btn-danger-xs" onclick="rejectPairing('${escapeHtml(r.reqId)}')">❌ Từ chối</button>
        </form>
      </div>`
    )
    .join('');

  const outHtml = outgoing
    .map(
      (r) => `
      <div class="pending-card outgoing">
        <div class="pending-info">
          <strong>⏳ Đang chờ ${escapeHtml(r.targetNodeName)} (${escapeHtml(r.targetUrl || '')}) xác nhận...</strong>
          <span class="muted">Hãy sang máy <strong>${escapeHtml(r.targetNodeName)}</strong> và nhập mật khẩu của máy này: <code>${escapeHtml(meshData.pairPassword)}</code></span>
        </div>
        <div class="pending-actions">
          <button type="button" class="btn btn-ghost btn-xs" onclick="cancelOutgoing('${escapeHtml(r.reqId)}')">Hủy yêu cầu</button>
        </div>
      </div>`
    )
    .join('');

  section.innerHTML = inHtml + outHtml;
}

function renderDiscovered(discovered) {
  const fingerprint = JSON.stringify(
    discovered.map((d) => ({ id: d.nodeId, name: d.nodeName, url: d.endpointUrl, pub: d.publicUrl, p: d.platform }))
  );
  if (fingerprint === lastDiscoveredFingerprint) return;
  lastDiscoveredFingerprint = fingerprint;

  const el = document.getElementById('discovered-list');
  if (discovered.length === 0) {
    el.innerHTML = '<p class="muted">Chưa thấy máy chưa liên kết nào trong LAN. Bật TunLink trên máy khác cùng LAN hoặc nhập Domain từ xa ở ô dưới.</p>';
    return;
  }

  el.innerHTML = discovered
    .map(
      (d) => {
        const ep = d.endpointUrl || `http://${d.lanIp}:${d.httpPort}`;
        const srcBadge = d.source === 'remote-domain' ? '🌐 Domain' : '🏠 LAN';
        return `
      <div class="node-item">
        <div class="node-top">
          <span class="node-title">${escapeHtml(d.nodeName)}</span>
          <span class="pill pill-blue">${srcBadge} • ${platformBadge(d.platform)}</span>
        </div>
        <div class="node-meta">
          Địa chỉ: <code>${escapeHtml(ep)}</code>${d.publicUrl && d.publicUrl !== ep ? `<br/>Domain: <code>${escapeHtml(d.publicUrl)}</code>` : ''}
        </div>
        <form class="pair-inline-form" onsubmit="initiatePairing(event, '${escapeHtml(d.nodeId)}', '${escapeHtml(d.nodeName)}', '${escapeHtml(ep)}')">
          <input id="pair-pw-${escapeHtml(d.nodeId)}" type="text" placeholder="Nhập mật khẩu máy ${escapeHtml(d.nodeName)}..." required />
          <button type="submit" class="btn btn-primary btn-xs">🔗 Kết nối</button>
          <button type="button" class="btn btn-danger-xs" onclick="blockPeer('${escapeHtml(d.nodeId)}', '${escapeHtml(d.nodeName)}')">🚫 Ẩn</button>
        </form>
      </div>`;
      }
    )
    .join('');
}

function renderAll() {
  if (!meshData) return;
  const nodes = meshData.nodes || [];
  const discovered = meshData.discovered || [];
  const onlineNodes = nodes.filter((n) => n.online);

  // Stats
  document.getElementById('stat-nodes').textContent = `${onlineNodes.length}/${nodes.length}`;
  document.getElementById('stat-discovered').textContent = String(discovered.length);
  const totalRam = onlineNodes.reduce((s, n) => s + (n.ram?.totalGb || 0), 0);
  const totalVram = onlineNodes.reduce((s, n) => s + (n.gpu?.vramGb || 0), 0);
  document.getElementById('stat-resources').textContent = `${Math.round(totalRam)} GB RAM / ${Math.round(totalVram * 10) / 10} GB VRAM`;
  document.getElementById('stat-aihub').textContent = meshData.aiHub
    ? `${meshData.aiHub.nodeName} (${meshData.aiHub.model})`
    : 'Chưa có Ollama chạy';

  // Version & Auto-Update status
  if (meshData.version) {
    document.getElementById('badge-version').textContent = `v${meshData.version}`;
  }
  const upd = meshData.updater;
  if (upd) {
    const chk = document.getElementById('chk-autoupdate');
    if (chk && document.activeElement !== chk) {
      chk.checked = Boolean(upd.autoUpdate);
    }
    const pill = document.getElementById('update-pill');
    if (pill) {
      const commitTag = upd.currentCommit ? ` (${upd.currentCommit})` : '';
      if (upd.status === 'updating' || upd.status === 'restarting') {
        pill.className = 'pill pill-busy';
        pill.textContent = '⬆️ Đang cập nhật & khởi động lại...';
      } else if (upd.status === 'checking') {
        pill.className = 'pill pill-blue';
        pill.textContent = '🔄 Đang kiểm tra GitHub...';
      } else if (upd.status === 'update-available') {
        pill.className = 'pill pill-busy';
        pill.textContent = `⬆️ Có bản mới (+${upd.behindCount} commit)`;
      } else if (upd.status === 'dirty') {
        pill.className = 'pill pill-busy';
        pill.textContent = `⚠️ Có sửa đổi cục bộ${commitTag}`;
      } else if (upd.status === 'error') {
        pill.className = 'pill pill-err';
        pill.textContent = `⚠️ Lỗi kiểm tra cập nhật`;
      } else if (upd.status === 'unsupported') {
        pill.className = 'pill pill-off';
        pill.textContent = `Bản rời (chưa git clone)`;
      } else {
        pill.className = 'pill pill-idle';
        pill.textContent = upd.autoUpdate ? `Auto-Update: Bật${commitTag}` : `Auto-Update: Tắt${commitTag}`;
      }
      pill.title = upd.lastError || upd.latestMessage || (upd.lastCheckedAt ? `Kiểm tra lúc: ${new Date(upd.lastCheckedAt).toLocaleTimeString('vi-VN')}` : 'Tự động cập nhật từ GitHub');
    }
  }

  // Remote Domain & Tunnel state
  const rem = meshData.remote;
  if (rem) {
    const rPill = document.getElementById('remote-status-pill');
    const rBox = document.getElementById('active-remote-box');
    const rUrlEl = document.getElementById('active-remote-url');
    const pubInput = document.getElementById('input-public-url');
    const stopBtn = document.getElementById('btn-stop-tunnel');
    const quickBtn = document.getElementById('btn-quick-tunnel');

    if (pubInput && document.activeElement !== pubInput && !pubInput.value && rem.publicUrl) {
      pubInput.value = rem.publicUrl;
    }

    if (rem.activePublicUrl) {
      rBox.classList.remove('hidden');
      rUrlEl.textContent = rem.activePublicUrl;
      rPill.className = 'pill pill-idle';
      rPill.textContent = rem.mode === 'quick' ? '🌐 Quick Tunnel' : rem.mode === 'named' ? '🌐 Cloudflare Domain' : '🌐 Domain riêng';
    } else {
      rBox.classList.add('hidden');
      rPill.className = rem.status === 'error' ? 'pill pill-err' : 'pill pill-off';
      rPill.textContent = rem.status === 'error' ? '⚠️ Lỗi Tunnel' : '🏠 Chỉ LAN';
    }

    if (rem.mode === 'quick' || rem.mode === 'named') {
      stopBtn.classList.remove('hidden');
    } else {
      stopBtn.classList.add('hidden');
    }
    if (!rem.cloudflaredAvailable) {
      quickBtn.title = 'Cần cài cloudflared để dùng Quick Tunnel';
    }
  }

  // Pairing password & inbox path
  if (meshData.pairPassword) {
    document.getElementById('pair-password-display').textContent = meshData.pairPassword;
  }
  if (meshData.inboxDir) {
    document.getElementById('inbox-dir-display').textContent = meshData.inboxDir;
  }

  // Pending pairing banners
  renderPending(meshData.pending);

  // Linked / Trusted Nodes list
  const nodesList = document.getElementById('nodes-list');
  nodesList.innerHTML = nodes
    .map((n) => {
      const models = (n.ollama?.models || [])
        .map((m) => `<span class="tag tag-green">AI: ${escapeHtml(m.name)}</span>`)
        .join('');
      const agyTag = n.agy?.available ? `<span class="tag tag-blue">agy CLI</span>` : '';
      const selfTag = n.isSelf
        ? `<span class="tag">Máy này</span>`
        : n.routeType === 'tailscale'
        ? `<span class="tag tag-green">🛡️ Tailscale VPN</span>`
        : n.routeType === 'remote'
        ? `<span class="tag tag-blue">🌐 Remote (Internet)</span>`
        : n.online
        ? `<span class="tag tag-green">🏠 LAN tốc độ cao</span>`
        : `<span class="tag">Đã liên kết</span>`;
      const osTag = `<span class="tag">${platformBadge(n.platform)}</span>`;
      const tsTag = n.tailscaleIp || n.tailscale?.selfIp ? `<span class="tag tag-blue">TS: ${escapeHtml(n.tailscaleIp || n.tailscale?.selfIp)}</span>` : '';
      const rdTag = n.rustdeskId || n.rustdesk?.id ? `<span class="tag">🦀 ${escapeHtml(n.rustdeskId || n.rustdesk?.id)}</span>` : '';
      const statusPill = !n.online
        ? `<span class="pill pill-off">Offline</span>`
        : n.busy
        ? `<span class="pill pill-busy">Đang chạy...</span>`
        : `<span class="pill pill-idle">Online</span>`;

      const peerButtons = n.isSelf
        ? `
          <div class="node-actions">
            <button type="button" class="btn btn-secondary btn-xs" onclick="openRemoteDesktop('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}')">🖥️ Màn hình</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="openExplorerFor('${escapeHtml(n.nodeId)}')">🗂️ File</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="openTerminalFor('${escapeHtml(n.nodeId)}')">💻 Terminal</button>
          </div>`
        : n.online
        ? `
          <div class="node-actions">
            <button type="button" class="btn btn-primary btn-xs" onclick="openRemoteDesktop('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}')">🖥️ Remote</button>
            <button type="button" class="btn btn-accent btn-xs" onclick="openRdpModal('${escapeHtml(n.nodeId)}')">⚡ RDP</button>
            <button type="button" class="btn btn-secondary btn-xs" onclick="launchRustDeskPeer('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}')">🦀 RustDesk</button>
            <button type="button" class="btn btn-secondary btn-xs" onclick="openExplorerFor('${escapeHtml(n.nodeId)}')">🗂️ File</button>
            <button type="button" class="btn btn-secondary btn-xs" onclick="openTerminalFor('${escapeHtml(n.nodeId)}')">💻 Term</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="focusControlNode('${escapeHtml(n.nodeId)}')">🎮</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="editPeerRemote('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', '${escapeHtml(n.remoteUrl || '')}')">🌐</button>
            <button type="button" class="btn btn-warn-xs" onclick="removePeer('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', false)">🔓</button>
            <button type="button" class="btn btn-danger-xs" onclick="removePeer('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', true)">🚫</button>
          </div>`
        : `
          <div class="node-actions">
            <button type="button" class="btn btn-accent btn-xs" onclick="wakePeer('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', '${escapeHtml(n.macAddress || '')}')">⚡ Bật máy (Wake-on-LAN)</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="editPeerMac('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', '${escapeHtml(n.macAddress || '')}')">🖧 MAC</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="editPeerRemote('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', '${escapeHtml(n.remoteUrl || '')}')">🌐 Domain</button>
            <button type="button" class="btn btn-warn-xs" onclick="removePeer('${escapeHtml(n.nodeId)}', '${escapeHtml(n.nodeName)}', false)">🔓 Gỡ</button>
          </div>`;

      const remoteLine = n.remoteUrl ? `<br/>Domain: <code>${escapeHtml(n.remoteUrl)}</code>` : '';
      const macLine = n.macAddress ? ` • MAC: <code>${escapeHtml(n.macAddress)}</code>` : '';
      const lanText = n.lanIp ? `${escapeHtml(n.lanIp)}:${n.httpPort}` : (n.activeUrl || 'Remote');

      return `
        <div class="node-item ${n.online ? '' : 'offline'}">
          <div class="node-top">
            <span class="node-title">${escapeHtml(n.nodeName)}</span>
            ${statusPill}
          </div>
          <div class="node-meta">
            LAN: <code>${lanText}</code>${macLine}${n.online ? ` • RAM: ${n.ram?.totalGb || 0} GB` : ''}${remoteLine}<br/>
            ${n.online ? `GPU: ${escapeHtml(n.gpu?.name || 'CPU')} (${n.gpu?.vramGb || 0} GB VRAM)` : 'Máy đang tắt — bấm ⚡ Bật máy (Wake-on-LAN) để đánh thức'}
          </div>
          <div>${selfTag}${osTag}${tsTag}${rdTag}${agyTag}${models}</div>
          ${peerButtons}
        </div>`;
    })
    .join('');

  // Discovered unpaired nodes
  renderDiscovered(discovered);

  // Blocked peers
  const blocked = meshData.blockedPeers || [];
  const blockedDetails = document.getElementById('blocked-details');
  document.getElementById('blocked-count').textContent = String(blocked.length);
  if (blocked.length > 0) {
    blockedDetails.classList.remove('hidden');
    document.getElementById('blocked-list').innerHTML = blocked
      .map(
        (b) => `
        <div class="proj-item">
          <div>
            <strong>${escapeHtml(b.nodeName || b.nodeId)}</strong>
            <div class="proj-path">${escapeHtml(b.nodeId)}</div>
          </div>
          <button type="button" class="btn btn-ghost btn-xs" onclick="unblockPeer('${escapeHtml(b.nodeId)}')">👁️ Bỏ ẩn</button>
        </div>`
      )
      .join('');
  } else {
    blockedDetails.classList.add('hidden');
  }

  // Dropdowns for System Control, Explorer, Terminal & WoL Relay
  const remoteFirst = [...nodes.filter((n) => !n.isSelf), ...nodes.filter((n) => n.isSelf)];
  const populateNodeSelect = (elId) => {
    const el = document.getElementById(elId);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = remoteFirst
      .map(
        (n) =>
          `<option value="${escapeHtml(n.nodeId)}" ${n.online ? '' : 'disabled'}>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Máy này)' : ''}${n.online ? '' : ' [Offline]'}</option>`
      )
      .join('');
    if (prev && remoteFirst.some((n) => n.nodeId === prev)) {
      el.value = prev;
    }
  };
  populateNodeSelect('ctrl-target-node');
  populateNodeSelect('exp-target-node');
  populateNodeSelect('term-target-node');

  // Shared Notes & Auto Clipboard Sync UI
  const br = meshData.bridge;
  if (br) {
    const chkClip = document.getElementById('chk-clipboard-sync');
    if (chkClip && document.activeElement !== chkClip) {
      chkClip.checked = Boolean(br.clipboardSync);
    }
    const clipSt = document.getElementById('clip-sync-status');
    if (clipSt) {
      clipSt.textContent = br.lastSyncedAt
        ? `Đồng bộ gần nhất từ ${br.lastSyncedFrom} lúc ${new Date(br.lastSyncedAt).toLocaleTimeString('vi-VN')}`
        : br.clipboardSync
        ? 'Đang lắng nghe Clipboard...'
        : '';
    }
    renderSharedNotes(br.notes || []);
  }

  // Integrations (Tailscale, RustDesk, Local RDP Credentials)
  const integ = meshData.integrations;
  if (integ) {
    const ts = integ.tailscale;
    const tsPill = document.getElementById('ts-status-pill');
    const tsIp = document.getElementById('ts-ip-display');
    if (ts && tsPill && tsIp) {
      if (ts.running) {
        tsPill.className = 'pill pill-idle';
        tsPill.textContent = `Tailscale: ${ts.selfIp}`;
        tsIp.textContent = ts.dnsName ? `${ts.selfIp} (${ts.dnsName})` : ts.selfIp;
      } else if (ts.installed) {
        tsPill.className = 'pill pill-busy';
        tsPill.textContent = `Tailscale: ${ts.backendState || 'Đang tắt'}`;
        tsIp.textContent = 'Chưa bật';
      } else {
        tsPill.className = 'pill pill-off';
        tsPill.textContent = 'Tailscale: Chưa cài';
        tsIp.textContent = 'Chưa cài đặt';
      }
      const tsList = document.getElementById('ts-peers-list');
      if (tsList && ts.peers?.length > 0) {
        tsList.innerHTML = ts.peers
          .slice(0, 6)
          .map(
            (p) =>
              `<div class="proj-path">${p.online ? '🟢' : '⚪'} <strong>${escapeHtml(p.name)}</strong> (${escapeHtml(p.ip)} • ${escapeHtml(p.os)})</div>`
          )
          .join('');
      }
    }

    const rd = integ.rustdesk;
    const rdPill = document.getElementById('rd-status-pill');
    const rdIdInp = document.getElementById('input-rd-id');
    if (rd && rdPill) {
      if (rd.installed) {
        rdPill.className = 'pill pill-idle';
        rdPill.textContent = rd.id ? `ID: ${rd.id}` : 'Đã cài';
      } else {
        rdPill.className = 'pill pill-off';
        rdPill.textContent = 'Chưa cài';
      }
      if (rdIdInp && document.activeElement !== rdIdInp && !rdIdInp.value && rd.id) {
        rdIdInp.value = rd.id;
      }
    }

    const rdpCfg = integ.rdpCredentials;
    const rdpUserInp = document.getElementById('local-rdp-user');
    const rdpPill = document.getElementById('local-rdp-pill');
    if (rdpCfg && rdpPill) {
      rdpPill.textContent = rdpCfg.hasPassword ? `✅ Đã lưu (${rdpCfg.username} • cổng ${rdpCfg.port})` : `Cổng ${rdpCfg.port}`;
      if (rdpUserInp && document.activeElement !== rdpUserInp && !rdpUserInp.value && rdpCfg.username) {
        rdpUserInp.value = rdpCfg.username;
      }
    }
  }

  const wolRelay = document.getElementById('wol-relay-node');
  const prevRelay = wolRelay.value;
  const onlinePeers = nodes.filter((n) => n.online);
  wolRelay.innerHTML = onlinePeers
    .map(
      (n) =>
        `<option value="${escapeHtml(n.nodeId)}">${n.isSelf ? `Gửi trực tiếp từ máy này (${escapeHtml(n.nodeName)})` : `Gửi qua máy trung gian: ${escapeHtml(n.nodeName)}`}</option>`
    )
    .join('');
  if (prevRelay && onlinePeers.some((n) => n.nodeId === prevRelay)) {
    wolRelay.value = prevRelay;
  }

  // Dropdowns for Task Dispatch
  const selNode = document.getElementById('select-node');
  const prevNode = selNode.value;
  selNode.innerHTML = nodes
    .map(
      (n) =>
        `<option value="${escapeHtml(n.nodeId)}" ${n.online ? '' : 'disabled'}>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Máy này)' : ''}${n.online ? '' : ' [Offline]'}</option>`
    )
    .join('');
  if (prevNode && nodes.some((n) => n.nodeId === prevNode)) {
    selNode.value = prevNode;
  }
  updateProjectDropdown();

  // Dropdowns for File Bridge
  const fileNode = document.getElementById('file-target-node');
  const prevFileNode = fileNode.value;
  const remoteLinked = nodes.filter((n) => !n.isSelf);
  const fileTargets = remoteLinked.length > 0 ? [...remoteLinked, ...nodes.filter((n) => n.isSelf)] : nodes;
  fileNode.innerHTML = fileTargets
    .map(
      (n) =>
        `<option value="${escapeHtml(n.nodeId)}" ${n.online ? '' : 'disabled'}>${escapeHtml(n.nodeName)}${n.isSelf ? ' (Máy này)' : ''}${n.online ? '' : ' [Offline]'}</option>`
    )
    .join('');
  if (prevFileNode && fileTargets.some((n) => n.nodeId === prevFileNode)) {
    fileNode.value = prevFileNode;
  }
  updateFileDestDropdown();

  // Inbox Files
  const inboxFiles = meshData.inboxFiles || [];
  const inboxEl = document.getElementById('inbox-list');
  if (inboxFiles.length === 0) {
    inboxEl.innerHTML = '<p class="muted">Chưa có file nào trong hộp thư.</p>';
  } else {
    inboxEl.innerHTML = inboxFiles
      .map(
        (f) => `
        <div class="file-item">
          <div>
            <strong>${escapeHtml(f.name)}</strong>
            <div class="proj-path">${formatBytes(f.size)} • ${new Date(f.modifiedAt).toLocaleString('vi-VN')}</div>
          </div>
          <div class="btn-group">
            <a class="btn btn-xs btn-secondary" href="/api/files/download/${encodeURIComponent(f.name)}">⬇ Tải</a>
            <button type="button" class="btn btn-xs btn-ghost" onclick="copyText('${escapeHtml(f.path.replace(/\\/g, '\\\\'))}', 'Đã copy đường dẫn file!')">📋 Path</button>
            <button type="button" class="btn btn-danger-xs" onclick="deleteInboxFile('${escapeHtml(f.name)}')">Xoá</button>
          </div>
        </div>`
      )
      .join('');
  }

  // Files History
  const filesHist = meshData.filesHistory || [];
  const fhEl = document.getElementById('files-history');
  if (filesHist.length === 0) {
    fhEl.innerHTML = '<p class="muted">Chưa có lịch sử truyền file.</p>';
  } else {
    fhEl.innerHTML = filesHist
      .slice(0, 15)
      .map(
        (t) => `
        <div class="file-item">
          <div>
            <strong>${t.direction === 'sent' ? '📤 Đã gửi' : '📥 Đã nhận'}: ${escapeHtml(t.fileName)}</strong>
            <div class="proj-path">${escapeHtml(t.fromNodeName)} → ${escapeHtml(t.toNodeName)} (${escapeHtml(t.destinationName || 'Inbox')}) • ${formatBytes(t.size)}</div>
          </div>
          <span class="muted">${new Date(t.createdAt).toLocaleTimeString('vi-VN')}</span>
        </div>`
      )
      .join('');
  }

  // Local projects list
  const selfNode = nodes.find((n) => n.isSelf);
  const localProjects = document.getElementById('local-projects');
  const projs = selfNode?.projects || [];
  if (projs.length === 0) {
    localProjects.innerHTML = '<p class="muted">Chưa khai báo dự án nào. Vẫn có thể điều khiển bằng Shell (Home) bình thường.</p>';
  } else {
    localProjects.innerHTML = projs
      .map(
        (p) => `
        <div class="proj-item">
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            <div class="proj-path">${escapeHtml(p.path)}</div>
          </div>
          <button type="button" class="btn btn-danger-xs" onclick="deleteProject('${escapeHtml(p.id)}')">Xoá</button>
        </div>`
      )
      .join('');
  }

  // Task History
  const histEl = document.getElementById('history-list');
  const hist = meshData.history || [];
  if (hist.length === 0) {
    histEl.innerHTML = '<p class="muted">Chưa có tác vụ nào được chạy.</p>';
  } else {
    histEl.innerHTML = hist
      .map(
        (h) => `
        <div class="hist-item">
          <div class="hist-top">
            <span><strong>${escapeHtml(h.nodeName)}</strong> → ${escapeHtml(h.projectName)} (${escapeHtml(h.engine)})</span>
            <span class="pill ${h.status === 'success' ? 'pill-idle' : 'pill-err'}">${h.status} • ${(h.durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="hist-instr">${escapeHtml(h.instruction)}</div>
          <div class="hist-out">${escapeHtml((h.output || '').slice(0, 500))}</div>
        </div>`
      )
      .join('');
  }
}

function updateProjectDropdown() {
  if (!meshData) return;
  const selNodeId = document.getElementById('select-node').value;
  const node = (meshData.nodes || []).find((n) => n.nodeId === selNodeId);
  const selProj = document.getElementById('select-project');
  const prevProj = selProj.value;
  const projs = node?.projects || [];
  const options = [
    `<option value="__system__">🖥️ Toàn máy / Thư mục Home (Shell)</option>`,
    ...projs.map((p) => `<option value="${escapeHtml(p.id)}">📁 ${escapeHtml(p.name)}</option>`)
  ];
  selProj.innerHTML = options.join('');
  if (prevProj && (prevProj === '__system__' || projs.some((p) => p.id === prevProj))) {
    selProj.value = prevProj;
  }
}

function updateFileDestDropdown() {
  if (!meshData) return;
  const selNodeId = document.getElementById('file-target-node').value;
  const node = (meshData.nodes || []).find((n) => n.nodeId === selNodeId);
  const selDest = document.getElementById('file-target-dest');
  const prevDest = selDest.value;
  const projs = node?.projects || [];
  const options = [
    `<option value="__inbox__">📥 Hộp thư nhận file (Inbox)</option>`,
    ...projs.map((p) => `<option value="${escapeHtml(p.id)}">📁 Dự án: ${escapeHtml(p.name)}</option>`)
  ];
  selDest.innerHTML = options.join('');
  if (prevDest && (prevDest === '__inbox__' || projs.some((p) => p.id === prevDest))) {
    selDest.value = prevDest;
  }
}

// ==========================================
// Pairing Actions
// ==========================================
window.initiatePairing = async function (event, targetNodeId, targetNodeName, targetUrl) {
  event.preventDefault();
  const input = document.getElementById(`pair-pw-${targetNodeId}`);
  const targetPassword = input ? input.value.trim() : '';
  if (!targetPassword) return showToast('Vui lòng nhập mật khẩu của máy đích.');

  const res = await fetch('/api/pair/initiate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, targetNodeName, targetUrl, targetPassword })
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(`❌ ${data.error || 'Kết nối thất bại'}`);
    return;
  }
  if (input) input.value = '';
  lastPendingFingerprint = '';
  lastDiscoveredFingerprint = '';
  showToast(data.paired ? `🎉 ${data.message || 'Đã liên kết thành công!'}` : `✅ ${data.message}`);
  fetchMesh();
  if (data.paired) setTimeout(fetchMesh, 1400);
};

window.editPeerRemote = async function (nodeId, nodeName, currentUrl) {
  const next = prompt(`Nhập Domain từ xa cho máy "${nodeName}" (vd: nitro5.ksna.site, để trống để xóa):`, currentUrl || '');
  if (next === null) return;
  const res = await fetch('/api/peers/update-remote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, remoteUrl: next.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(data.remoteUrl ? `🌐 Đã gán Domain cho ${nodeName}: ${data.remoteUrl}` : `Đã xóa Domain từ xa của ${nodeName}.`);
  fetchMesh();
};

window.approvePairing = async function (event, reqId) {
  event.preventDefault();
  const input = document.getElementById(`approve-pw-${reqId}`);
  const requesterPassword = input ? input.value.trim() : '';
  if (!requesterPassword) return showToast('Vui lòng nhập mật khẩu của máy gửi yêu cầu.');

  const res = await fetch('/api/pair/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reqId, requesterPassword })
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(`❌ ${data.error || 'Mật khẩu không đúng!'}`);
    return;
  }
  if (data.waitingClaim) {
    showToast(`⏳ ${data.message}`);
  } else {
    showToast(`🎉 Đã liên kết thành công với ${data.peer?.nodeName || 'máy kia'}! Từ giờ không cần nhập mật khẩu nữa.`);
  }
  lastPendingFingerprint = '';
  lastDiscoveredFingerprint = '';
  fetchMesh();
};

window.rejectPairing = async function (reqId) {
  await fetch('/api/pair/reject', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reqId })
  });
  showToast('Đã từ chối yêu cầu liên kết.');
  lastPendingFingerprint = '';
  fetchMesh();
};

window.cancelOutgoing = async function (reqId) {
  await fetch('/api/pair/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reqId })
  });
  showToast('Đã hủy yêu cầu liên kết.');
  lastPendingFingerprint = '';
  fetchMesh();
};

window.removePeer = async function (nodeId, nodeName, hideMutual) {
  const msg = hideMutual
    ? `Xóa liên kết và ẨN HAI CHIỀU với "${nodeName}"? Hai máy sẽ không còn thấy nhau nữa.`
    : `Gỡ liên kết với "${nodeName}"? Sau khi gỡ, muốn kết nối lại sẽ phải nhập mật khẩu 2 chiều.`;
  if (!confirm(msg)) return;

  const res = await fetch('/api/pair/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, nodeName, hide: hideMutual, hideMutual })
  });
  if (res.ok) {
    showToast(hideMutual ? `🚫 Đã xóa và ẩn hai chiều với ${nodeName}.` : `🔓 Đã gỡ liên kết với ${nodeName}.`);
    lastDiscoveredFingerprint = '';
    fetchMesh();
  }
};

window.blockPeer = async function (nodeId, nodeName) {
  await fetch('/api/pair/block', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, nodeName })
  });
  showToast(`🚫 Đã ẩn máy ${nodeName} khỏi danh sách.`);
  lastDiscoveredFingerprint = '';
  fetchMesh();
};

window.unblockPeer = async function (nodeId) {
  await fetch('/api/pair/unblock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId })
  });
  showToast('👁️ Đã bỏ ẩn máy. Máy sẽ hiện lại khi có tín hiệu LAN.');
  lastDiscoveredFingerprint = '';
  fetchMesh();
};

window.copyText = function (text, toastMsg) {
  navigator.clipboard.writeText(text);
  showToast(toastMsg || 'Đã copy!');
};

window.deleteProject = async function (id) {
  await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  showToast('Đã xoá dự án khỏi danh sách.');
  fetchMesh();
};

window.deleteInboxFile = async function (name) {
  if (!confirm(`Xóa file "${name}" khỏi hộp thư?`)) return;
  const res = await fetch(`/api/files/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (res.ok) {
    showToast(`Đã xóa file ${name}.`);
    fetchMesh();
  }
};

// ==========================================
// Event Listeners
// ==========================================
document.getElementById('select-node').addEventListener('change', updateProjectDropdown);
document.getElementById('file-target-node').addEventListener('change', updateFileDestDropdown);

// Remote Domain & Tunnel Handlers
document.getElementById('remote-config-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const publicUrl = document.getElementById('input-public-url').value.trim();
  const cfTunnelToken = document.getElementById('input-cf-token').value.trim();
  const tunnelMode = cfTunnelToken ? 'named' : (meshData?.remote?.hasCfToken && meshData?.remote?.configuredMode === 'named' ? 'named' : 'manual');

  const res = await fetch('/api/remote/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicUrl, cfTunnelToken, tunnelMode })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-cf-token').value = '';
  if (data.remote?.status === 'error') {
    showToast(`⚠️ Đã lưu Domain nhưng Tunnel báo lỗi: ${data.remote.lastError}`);
  } else {
    showToast(data.remote?.activePublicUrl ? `🌐 Đã lưu Domain từ xa: ${data.remote.activePublicUrl}` : 'Đã xóa cấu hình Domain từ xa.');
  }
  fetchMesh();
});

document.getElementById('btn-quick-tunnel').addEventListener('click', async () => {
  const btn = document.getElementById('btn-quick-tunnel');
  btn.disabled = true;
  btn.textContent = '⏳ Đang mở & xác thực DNS (5-15s)...';
  try {
    const res = await fetch('/api/remote/quick-tunnel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'start' })
    });
    const data = await res.json();
    if (!data.ok) {
      showToast(`❌ ${data.remote?.lastError || 'Không mở được Quick Tunnel'}`);
    } else if (data.remote?.lastError) {
      showToast(`⚠️ ${data.remote.activePublicUrl} — ${data.remote.lastError}`);
    } else {
      showToast(`🚀 Quick Tunnel đã sẵn sàng & xác thực HTTPS: ${data.remote.activePublicUrl}`);
    }
    fetchMesh();
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 Quick Tunnel miễn phí';
  }
});

document.getElementById('btn-stop-tunnel').addEventListener('click', async () => {
  await fetch('/api/remote/quick-tunnel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'stop' })
  });
  showToast('⏹️ Đã dừng Cloudflare Tunnel.');
  fetchMesh();
});

document.getElementById('btn-copy-remote').addEventListener('click', () => {
  const u = meshData?.remote?.activePublicUrl;
  if (!u) return;
  navigator.clipboard.writeText(u);
  showToast(`Đã copy địa chỉ từ xa: ${u}`);
});

document.getElementById('btn-test-remote').addEventListener('click', async () => {
  const btn = document.getElementById('btn-test-remote');
  btn.disabled = true;
  btn.textContent = '⏳ Đang test...';
  try {
    const res = await fetch('/api/remote/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(`❌ ${data.error}`);
    } else {
      const shield = data.dashboardProtected ? 'Bảo vệ Dashboard: OK (403)' : 'Cảnh báo: kiểm tra lại header proxy';
      showToast(`✅ Kết nối Domain thành công tới ${data.nodeName}! ${shield}`);
    }
  } finally {
    btn.disabled = false;
    btn.textContent = '🧪 Kiểm tra';
  }
});

document.getElementById('btn-check-update').addEventListener('click', async () => {
  const btn = document.getElementById('btn-check-update');
  btn.disabled = true;
  btn.textContent = '🔄 Đang kiểm tra...';
  try {
    const res = await fetch('/api/update/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apply: true })
    });
    const data = await res.json();
    if (data.restarting) {
      showToast(`🚀 ${data.message}`);
      setTimeout(() => window.location.reload(), 2800);
    } else if (data.deferred) {
      showToast(`⏳ ${data.message}`);
    } else if (data.error || data.state?.status === 'error') {
      showToast(`⚠️ ${data.error || data.state?.lastError}`);
    } else if (data.state?.status === 'dirty') {
      showToast(`⚠️ ${data.state.lastError}`);
    } else if (data.state?.status === 'unsupported') {
      showToast(`ℹ️ ${data.state.lastError}`);
    } else {
      showToast(`✅ TunLink đã là bản mới nhất (${data.state?.currentCommit || 'main'})!`);
    }
    fetchMesh();
  } catch (err) {
    showToast(`❌ Lỗi kiểm tra cập nhật: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🔄 Kiểm tra cập nhật';
  }
});

document.getElementById('chk-autoupdate').addEventListener('change', async (e) => {
  const autoUpdate = e.target.checked;
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoUpdate })
  });
  if (res.ok) {
    showToast(autoUpdate ? '✅ Đã bật tự động cập nhật từ GitHub.' : '⏸️ Đã tắt tự động cập nhật.');
    fetchMesh();
  }
});

document.getElementById('btn-copy-pass').addEventListener('click', () => {
  if (!meshData?.pairPassword) return;
  navigator.clipboard.writeText(meshData.pairPassword);
  showToast('Đã copy mật khẩu kết nối của máy này!');
});

document.getElementById('btn-regen-pass').addEventListener('click', async () => {
  const res = await fetch('/api/pair/regenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  const data = await res.json();
  if (res.ok) {
    showToast(`🔄 Đã tạo mật khẩu mới: ${data.pairPassword} (các máy đã liên kết vẫn giữ nguyên)`);
    fetchMesh();
  }
});

document.getElementById('custom-pass-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const customPassword = document.getElementById('input-custom-pass').value.trim();
  const res = await fetch('/api/pair/regenerate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customPassword })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-custom-pass').value = '';
  showToast(`✅ Đã cập nhật mật khẩu riêng: ${data.pairPassword}`);
  fetchMesh();
});

document.getElementById('nodename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nodeName = document.getElementById('input-node-name').value.trim();
  if (!nodeName) return;
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeName })
  });
  if (res.ok) {
    document.getElementById('input-node-name').value = '';
    showToast(`✅ Đã đổi tên máy thành "${nodeName}"`);
    fetchMesh();
  }
});

// Task dispatch submit
document.getElementById('task-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const targetNodeId = document.getElementById('select-node').value;
  const projectId = document.getElementById('select-project').value;
  const engine = document.getElementById('select-engine').value;
  const instruction = document.getElementById('input-instruction').value.trim();
  const continueLast = document.getElementById('chk-continue').checked;

  if (!instruction) return showToast('Vui lòng nhập lệnh hoặc yêu cầu.');

  const btn = document.getElementById('btn-run-task');
  const pill = document.getElementById('dispatch-status');
  btn.disabled = true;
  pill.className = 'pill pill-busy';
  pill.textContent = 'Đang thực thi...';

  try {
    const res = await fetch('/api/mesh/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId, projectId, engine, instruction, continueLast })
    });
    const data = await res.json();
    const box = document.getElementById('live-result');
    box.classList.remove('hidden');

    if (!res.ok) {
      document.getElementById('res-title').textContent = '❌ Có lỗi xảy ra';
      document.getElementById('res-meta').textContent = '';
      document.getElementById('res-output').textContent = data.error || 'Unknown error';
      document.getElementById('res-git').classList.add('hidden');
      pill.className = 'pill pill-err';
      pill.textContent = 'Lỗi';
    } else {
      document.getElementById('res-title').textContent = `✅ Hoàn thành trên ${data.nodeName} (${data.projectName})`;
      document.getElementById('res-meta').textContent = `${(data.durationMs / 1000).toFixed(1)}s${data.aiModel ? ` • ${data.aiModel}` : ''}`;
      document.getElementById('res-output').textContent = data.output || '(Không có nội dung)';
      const gitEl = document.getElementById('res-git');
      if (data.git?.isGit && (data.git.status || data.git.diffStat)) {
        gitEl.classList.remove('hidden');
        gitEl.textContent = `Git (${data.git.branch}):\n${data.git.status}\n${data.git.diffStat}`.trim();
      } else {
        gitEl.classList.add('hidden');
      }
      pill.className = 'pill pill-idle';
      pill.textContent = 'Hoàn thành';
      fetchMesh();
    }
  } catch (err) {
    showToast(`Lỗi kết nối: ${err.message}`);
    pill.className = 'pill pill-err';
    pill.textContent = 'Lỗi mạng';
  } finally {
    btn.disabled = false;
  }
});

// File picker & drag-drop
const fileInput = document.getElementById('file-input');
const dropzone = document.getElementById('dropzone');

function updateSelectedFilesUi() {
  const info = document.getElementById('selected-files-info');
  if (selectedFiles.length === 0) {
    info.textContent = 'Chưa chọn file nào';
    return;
  }
  const total = selectedFiles.reduce((s, f) => s + f.size, 0);
  info.textContent = `Đã chọn ${selectedFiles.length} file (${formatBytes(total)}): ${selectedFiles.map((f) => f.name).join(', ')}`;
}

document.getElementById('btn-pick-files').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  selectedFiles = Array.from(fileInput.files || []);
  updateSelectedFilesUi();
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  selectedFiles = Array.from(e.dataTransfer.files || []);
  updateSelectedFilesUi();
});

document.getElementById('file-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (selectedFiles.length === 0) return showToast('Vui lòng chọn ít nhất 1 file để gửi.');
  const targetNodeId = document.getElementById('file-target-node').value;
  const projectId = document.getElementById('file-target-dest').value;
  const subDir = document.getElementById('file-subdir').value.trim();
  const btn = document.getElementById('btn-send-files');
  const prog = document.getElementById('upload-progress-text');

  btn.disabled = true;
  let successCount = 0;
  try {
    for (let i = 0; i < selectedFiles.length; i++) {
      const file = selectedFiles[i];
      prog.textContent = `Đang gửi (${i + 1}/${selectedFiles.length}): ${file.name} (${formatBytes(file.size)})...`;
      const res = await fetch('/api/mesh/files/upload', {
        method: 'POST',
        headers: {
          'X-Target-Node': encodeURIComponent(targetNodeId),
          'X-File-Name': encodeURIComponent(file.name),
          'X-Project-Id': encodeURIComponent(projectId),
          'X-Sub-Dir': encodeURIComponent(subDir)
        },
        body: file
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(`❌ Lỗi gửi ${file.name}: ${data.error}`);
      } else {
        successCount += 1;
      }
    }
    if (successCount > 0) {
      showToast(`✅ Đã gửi thành công ${successCount}/${selectedFiles.length} file!`);
      selectedFiles = [];
      fileInput.value = '';
      updateSelectedFilesUi();
      fetchMesh();
    }
  } catch (err) {
    showToast(`❌ Lỗi truyền file: ${err.message}`);
  } finally {
    prog.textContent = '';
    btn.disabled = false;
  }
});

// Projects & Manual Probe
document.getElementById('project-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('proj-name').value.trim();
  const p = document.getElementById('proj-path').value.trim();
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, path: p })
  });
  if (res.ok) {
    document.getElementById('proj-name').value = '';
    document.getElementById('proj-path').value = '';
    showToast(`Đã thêm dự án "${name}"!`);
    fetchMesh();
  }
});

document.getElementById('peer-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = document.getElementById('input-peer-url').value.trim();
  if (!url) return;
  const res = await fetch('/api/peers/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-peer-url').value = '';
  showToast(`📡 Đã tìm thấy máy "${data.peer.nodeName}"! Nhập mật khẩu của máy đó để liên kết.`);
  lastDiscoveredFingerprint = '';
  fetchMesh();
});

// ==========================================
// Wake-on-LAN, System Control & Remote Desktop
// ==========================================
window.wakePeer = async function (nodeId, nodeName, macAddress) {
  let mac = macAddress;
  if (!mac) {
    mac = prompt(`Máy "${nodeName}" chưa có địa chỉ MAC. Nhập MAC để bật máy (vd: AA:BB:CC:DD:EE:FF):`);
    if (!mac || !mac.trim()) return;
    await fetch('/api/peers/update-mac', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, macAddress: mac.trim() })
    });
  }
  const relayNodeId = document.getElementById('wol-relay-node')?.value || '';
  const res = await fetch('/api/mesh/wol', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, macAddress: mac, relayNodeId })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  const via = data.relayedBy ? ` (qua máy ${data.relayedBy})` : '';
  showToast(`⚡ Đã gửi gói Wake-on-LAN tới ${nodeName} [${data.mac}]${via}! Đợi máy khởi động...`);
};

window.editPeerMac = async function (nodeId, nodeName, currentMac) {
  const next = prompt(`Nhập địa chỉ MAC cho "${nodeName}" (vd: AA:BB:CC:DD:EE:FF):`, currentMac || '');
  if (next === null) return;
  const res = await fetch('/api/peers/update-mac', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nodeId, macAddress: next.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(data.macAddress ? `✅ Đã lưu MAC cho ${nodeName}: ${data.macAddress}` : `Đã xóa MAC của ${nodeName}.`);
  fetchMesh();
};

window.focusControlNode = function (nodeId) {
  switchWorkspaceTab('tab-control');
  const sel = document.getElementById('ctrl-target-node');
  if (sel) sel.value = nodeId;
  loadTelemetry();
};

window.openExplorerFor = function (nodeId) {
  switchWorkspaceTab('tab-explorer');
  const sel = document.getElementById('exp-target-node');
  if (sel) sel.value = nodeId;
  loadExplorerDir('');
};

window.openTerminalFor = function (nodeId) {
  switchWorkspaceTab('tab-terminal');
  const sel = document.getElementById('term-target-node');
  if (sel) sel.value = nodeId;
  document.getElementById('term-input')?.focus();
};

function switchWorkspaceTab(tabId) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-pane').forEach((p) => {
    const active = p.id === tabId;
    p.classList.toggle('active', active);
    p.classList.toggle('hidden', !active);
  });
  if (tabId === 'tab-explorer' && !explorerState.loaded) {
    loadExplorerDir('');
  }
}

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchWorkspaceTab(btn.dataset.tab));
});

// ==========================================
// Full Remote File Explorer
// ==========================================
const explorerState = {
  loaded: false,
  currentPath: '',
  parentPath: null
};

async function loadExplorerDir(dirPath) {
  const nodeId = document.getElementById('exp-target-node').value;
  if (!nodeId) return;
  const listEl = document.getElementById('exp-list');
  listEl.innerHTML = '<p class="muted">Đang tải thư mục...</p>';
  try {
    const res = await fetch(`/api/mesh/fs/list?nodeId=${encodeURIComponent(nodeId)}&path=${encodeURIComponent(dirPath || '')}`);
    const data = await res.json();
    if (!res.ok) {
      listEl.innerHTML = `<p class="muted">⚠️ ${escapeHtml(data.error || 'Không mở được thư mục')}</p>`;
      return;
    }
    explorerState.loaded = true;
    explorerState.currentPath = data.currentPath;
    explorerState.parentPath = data.parentPath;
    document.getElementById('exp-path-input').value = data.currentPath;

    document.getElementById('exp-roots').innerHTML = (data.roots || [])
      .map(
        (r) =>
          `<button type="button" class="chip-btn" onclick="browseExplorerPath('${escapeHtml(r.path.replace(/\\/g, '\\\\'))}')">${escapeHtml(r.label)}</button>`
      )
      .join('');

    const entries = data.entries || [];
    if (entries.length === 0) {
      listEl.innerHTML = '<p class="muted">Thư mục trống.</p>';
      return;
    }
    listEl.innerHTML = entries
      .map((item) => {
        const safePath = escapeHtml(item.path.replace(/\\/g, '\\\\'));
        const icon = item.isDirectory ? '📁' : '📄';
        const meta = item.isDirectory ? 'Thư mục' : formatBytes(item.size);
        const actions = item.isDirectory
          ? `<button type="button" class="btn btn-xs btn-secondary" onclick="browseExplorerPath('${safePath}')">Mở</button>`
          : `<button type="button" class="btn btn-xs btn-secondary" onclick="openRemoteEditor('${safePath}')">✏️ Xem/Sửa</button>
             <a class="btn btn-xs btn-ghost" href="/api/mesh/fs/download?nodeId=${encodeURIComponent(nodeId)}&path=${encodeURIComponent(item.path)}">⬇ Tải</a>`;
        return `
          <div class="exp-row">
            <div class="exp-name" onclick="${item.isDirectory ? `browseExplorerPath('${safePath}')` : `openRemoteEditor('${safePath}')`}">
              <span>${icon}</span>
              <div>
                <strong>${escapeHtml(item.name)}</strong>
                <div class="proj-path">${meta} • ${new Date(item.modifiedAt).toLocaleString('vi-VN')}</div>
              </div>
            </div>
            <div class="btn-group">
              ${actions}
              <button type="button" class="btn btn-xs btn-ghost" onclick="renameRemoteEntry('${safePath}', '${escapeHtml(item.name)}')">Đổi tên</button>
              <button type="button" class="btn btn-danger-xs" onclick="deleteRemoteEntry('${safePath}', '${escapeHtml(item.name)}')">Xoá</button>
            </div>
          </div>`;
      })
      .join('');
  } catch (err) {
    listEl.innerHTML = `<p class="muted">⚠️ Lỗi: ${escapeHtml(err.message)}</p>`;
  }
}

window.browseExplorerPath = function (p) {
  loadExplorerDir(p);
};

let editorContext = { nodeId: '', path: '' };
window.openRemoteEditor = async function (filePath) {
  const nodeId = document.getElementById('exp-target-node').value;
  const res = await fetch(`/api/mesh/fs/read?nodeId=${encodeURIComponent(nodeId)}&path=${encodeURIComponent(filePath)}`);
  const data = await res.json();
  if (!res.ok) return showToast(`⚠️ ${data.error}`);
  editorContext = { nodeId, path: data.path };
  document.getElementById('editor-title').textContent = `✏️ ${data.name}`;
  document.getElementById('editor-path').textContent = data.path;
  document.getElementById('editor-content').value = data.content || '';
  document.getElementById('editor-modal').classList.remove('hidden');
};

document.getElementById('btn-editor-close').addEventListener('click', () => {
  document.getElementById('editor-modal').classList.add('hidden');
});
document.getElementById('btn-editor-save').addEventListener('click', async () => {
  const content = document.getElementById('editor-content').value;
  const res = await fetch('/api/mesh/fs/write', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: editorContext.nodeId, path: editorContext.path, content })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`💾 Đã lưu file ${data.name} (${formatBytes(data.size)})!`);
  loadExplorerDir(explorerState.currentPath);
});

window.renameRemoteEntry = async function (oldPath, currentName) {
  const newName = prompt(`Đổi tên "${currentName}" thành:`, currentName);
  if (!newName || newName.trim() === currentName) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  const res = await fetch('/api/mesh/fs/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, oldPath, newName: newName.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã đổi tên thành ${data.name}`);
  loadExplorerDir(explorerState.currentPath);
};

window.deleteRemoteEntry = async function (targetPath, name) {
  if (!confirm(`Xóa vĩnh viễn "${name}" trên máy đích?`)) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  const res = await fetch('/api/mesh/fs/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, path: targetPath })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🗑️ Đã xóa ${name}`);
  loadExplorerDir(explorerState.currentPath);
};

document.getElementById('exp-target-node').addEventListener('change', () => loadExplorerDir(''));
document.getElementById('exp-path-form').addEventListener('submit', (e) => {
  e.preventDefault();
  loadExplorerDir(document.getElementById('exp-path-input').value.trim());
});
document.getElementById('btn-exp-up').addEventListener('click', () => {
  if (explorerState.parentPath) loadExplorerDir(explorerState.parentPath);
});
document.getElementById('btn-exp-mkdir').addEventListener('click', async () => {
  const name = prompt('Tên thư mục mới:');
  if (!name || !name.trim()) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  const res = await fetch('/api/mesh/fs/mkdir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, parentPath: explorerState.currentPath, name: name.trim() })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`📁 Đã tạo thư mục ${data.name}`);
  loadExplorerDir(explorerState.currentPath);
});

const expUploadInput = document.getElementById('exp-upload-input');
document.getElementById('btn-exp-upload').addEventListener('click', () => expUploadInput.click());
expUploadInput.addEventListener('change', async () => {
  const files = Array.from(expUploadInput.files || []);
  if (files.length === 0) return;
  const targetNodeId = document.getElementById('exp-target-node').value;
  for (const f of files) {
    showToast(`⬆️ Đang upload ${f.name}...`);
    const res = await fetch('/api/mesh/fs/upload', {
      method: 'POST',
      headers: {
        'X-Target-Node': encodeURIComponent(targetNodeId),
        'X-Target-Dir': encodeURIComponent(explorerState.currentPath),
        'X-File-Name': encodeURIComponent(f.name)
      },
      body: f
    });
    const data = await res.json();
    if (!res.ok) showToast(`❌ Lỗi upload ${f.name}: ${data.error}`);
  }
  expUploadInput.value = '';
  showToast(`✅ Đã upload xong ${files.length} file vào ${explorerState.currentPath}!`);
  loadExplorerDir(explorerState.currentPath);
});

// ==========================================
// Stateful Live Terminal
// ==========================================
const termHistory = [];
let termHistIdx = -1;
const termCwds = {};

async function executeTerminalCommand(cmd) {
  const targetNodeId = document.getElementById('term-target-node').value;
  if (!targetNodeId) return;
  const outEl = document.getElementById('term-output');
  const btn = document.getElementById('btn-term-run');
  const node = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
  const label = node?.nodeName || targetNodeId;

  const cmdDiv = document.createElement('div');
  cmdDiv.className = 'term-cmd';
  cmdDiv.textContent = `[${label}] ${termCwds[targetNodeId] || '~'}> ${cmd}`;
  outEl.appendChild(cmdDiv);
  outEl.scrollTop = outEl.scrollHeight;

  btn.disabled = true;
  try {
    const res = await fetch('/api/mesh/terminal/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetNodeId,
        sessionId: `web-${targetNodeId}`,
        command: cmd,
        cwd: termCwds[targetNodeId] || ''
      })
    });
    const data = await res.json();
    if (!res.ok) {
      const errDiv = document.createElement('div');
      errDiv.className = 'term-stderr';
      errDiv.textContent = `Lỗi: ${data.error}`;
      outEl.appendChild(errDiv);
    } else {
      if (data.cwd) {
        termCwds[targetNodeId] = data.cwd;
        document.getElementById('term-cwd-label').textContent = data.cwd;
      }
      if (data.stdout) {
        const sDiv = document.createElement('div');
        sDiv.className = 'term-stdout';
        sDiv.textContent = data.stdout;
        outEl.appendChild(sDiv);
      }
      if (data.stderr) {
        const eDiv = document.createElement('div');
        eDiv.className = 'term-stderr';
        eDiv.textContent = data.stderr;
        outEl.appendChild(eDiv);
      }
    }
    outEl.scrollTop = outEl.scrollHeight;
  } catch (err) {
    const errDiv = document.createElement('div');
    errDiv.className = 'term-stderr';
    errDiv.textContent = `Lỗi mạng: ${err.message}`;
    outEl.appendChild(errDiv);
  } finally {
    btn.disabled = false;
  }
}

window.runQuickTerm = function (cmd) {
  executeTerminalCommand(cmd);
};

document.getElementById('term-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = document.getElementById('term-input');
  const cmd = inp.value.trim();
  if (!cmd) return;
  termHistory.unshift(cmd);
  termHistIdx = -1;
  inp.value = '';
  executeTerminalCommand(cmd);
});

document.getElementById('term-input').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' && termHistory.length > 0) {
    e.preventDefault();
    termHistIdx = Math.min(termHistory.length - 1, termHistIdx + 1);
    e.target.value = termHistory[termHistIdx];
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    termHistIdx = Math.max(-1, termHistIdx - 1);
    e.target.value = termHistIdx >= 0 ? termHistory[termHistIdx] : '';
  }
});

document.getElementById('term-target-node').addEventListener('change', (e) => {
  document.getElementById('term-cwd-label').textContent = termCwds[e.target.value] || '~';
});

document.getElementById('btn-term-clear').addEventListener('click', () => {
  document.getElementById('term-output').innerHTML = '';
});

// ==========================================
// Shared Notes & Auto Clipboard Sync
// ==========================================
let lastNotesFp = '';
function renderSharedNotes(notes) {
  const fp = JSON.stringify(notes.map((n) => n.id));
  if (fp === lastNotesFp) return;
  lastNotesFp = fp;

  const el = document.getElementById('notes-list');
  if (!el) return;
  if (notes.length === 0) {
    el.innerHTML = '<p class="muted">Chưa có ghi chú chia sẻ nào.</p>';
    return;
  }
  el.innerHTML = notes
    .map((n) => {
      const safeText = escapeHtml(n.text);
      const openBtn = n.isUrl
        ? `<a class="btn btn-xs btn-secondary" href="${escapeHtml(n.text)}" target="_blank" rel="noopener">🌐 Mở link</a>`
        : '';
      return `
        <div class="note-item">
          <div class="hist-top">
            <strong>${escapeHtml(n.fromNodeName)}</strong>
            <span class="muted">${new Date(n.createdAt).toLocaleString('vi-VN')}</span>
          </div>
          <div class="note-body">${safeText}</div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-ghost" onclick="copyNoteById('${escapeHtml(n.id)}')">📋 Copy</button>
            ${openBtn}
            <button type="button" class="btn btn-danger-xs" onclick="deleteSharedNote('${escapeHtml(n.id)}')">Xoá</button>
          </div>
        </div>`;
    })
    .join('');
}

window.copyNoteById = function (id) {
  const found = (meshData?.bridge?.notes || []).find((n) => n.id === id);
  if (!found) return;
  navigator.clipboard.writeText(found.text);
  showToast('📋 Đã copy ghi chú vào Clipboard!');
};

window.deleteSharedNote = async function (id) {
  await fetch(`/api/mesh/bridge/note/${encodeURIComponent(id)}`, { method: 'DELETE' });
  lastNotesFp = '';
  fetchMesh();
};

document.getElementById('note-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = document.getElementById('note-input');
  const text = inp.value.trim();
  if (!text) return;
  const res = await fetch('/api/mesh/bridge/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  });
  if (res.ok) {
    inp.value = '';
    lastNotesFp = '';
    showToast('📨 Đã gửi ghi chú tới tất cả các máy đã liên kết!');
    fetchMesh();
  }
});

document.getElementById('note-input').addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'Enter') {
    e.preventDefault();
    document.getElementById('note-form').requestSubmit();
  }
});

document.getElementById('chk-clipboard-sync').addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  const res = await fetch('/api/mesh/bridge/clipboard-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled })
  });
  if (res.ok) {
    showToast(enabled ? '🔄 Đã bật tự động đồng bộ Clipboard 2 chiều!' : '⏸️ Đã tắt tự động đồng bộ Clipboard.');
    fetchMesh();
  }
});

document.getElementById('btn-sync-now').addEventListener('click', async () => {
  const btn = document.getElementById('btn-sync-now');
  btn.disabled = true;
  try {
    await fetch('/api/mesh/sync', { method: 'POST' });
    lastDiscoveredFingerprint = '';
    await fetchMesh();
    showToast('📡 Đã quét lại LAN và đồng bộ trạng thái các máy!');
  } finally {
    btn.disabled = false;
  }
});

function formatUptime(sec) {
  const s = Number(sec) || 0;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${d > 0 ? `${d}d ` : ''}${h}h ${m}m`;
}

async function loadTelemetry() {
  const nodeId = document.getElementById('ctrl-target-node').value;
  if (!nodeId) return;
  const strip = document.getElementById('telemetry-strip');
  strip.innerHTML = '<span class="muted">Đang đo thông số trực tiếp...</span>';
  try {
    const res = await fetch(`/api/mesh/telemetry?nodeId=${encodeURIComponent(nodeId)}`);
    const data = await res.json();
    if (!res.ok) {
      strip.innerHTML = `<span class="muted">⚠️ ${escapeHtml(data.error || 'Không lấy được thông số')}</span>`;
      return;
    }
    const chips = [
      `<span class="tele-chip">CPU: ${data.cpuPercent}% (${data.cpuCores} luồng)</span>`,
      `<span class="tele-chip">RAM: ${data.ramUsedGb}/${data.ramTotalGb} GB (${data.ramPercent}%)</span>`,
      `<span class="tele-chip">Uptime: ${formatUptime(data.uptimeSec)}</span>`
    ];
    if (data.gpu) {
      chips.push(
        `<span class="tele-chip green">GPU: ${data.gpu.utilPercent}% • ${data.gpu.tempC}°C • VRAM ${data.gpu.vramUsedGb}/${data.gpu.vramTotalGb} GB</span>`
      );
    }
    if (data.battery) {
      chips.push(`<span class="tele-chip green">🔋 Pin: ${data.battery.percent}% (${escapeHtml(data.battery.status)})</span>`);
    }
    strip.innerHTML = chips.join('');
  } catch (err) {
    strip.innerHTML = `<span class="muted">⚠️ Lỗi: ${escapeHtml(err.message)}</span>`;
  }
}

window.sendControlAction = async function (action, needConfirm = false) {
  const targetNodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === targetNodeId);
  const label = node?.nodeName || targetNodeId;
  if (needConfirm && !confirm(`Xác nhận gửi lệnh "${action}" tới máy "${label}"?`)) return;

  const res = await fetch('/api/mesh/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, action })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ ${data.message || `Đã gửi lệnh ${action} tới ${label}`}`);
};

window.pushClipboardToTarget = async function (overrideNodeId = null) {
  const targetNodeId = overrideNodeId || document.getElementById('ctrl-target-node').value;
  let text = '';
  try {
    text = await navigator.clipboard.readText();
  } catch {
    text = prompt('Trình duyệt chặn đọc Clipboard tự động — dán nội dung muốn gửi sang máy kia:') || '';
  }
  if (!text) return showToast('Clipboard đang trống.');
  const res = await fetch('/api/mesh/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, action: 'clipboard_set', value: text })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`📋 Đã gửi Clipboard (${text.length} ký tự) sang máy đích!`);
};

window.pullClipboardFromTarget = async function (overrideNodeId = null) {
  const targetNodeId = overrideNodeId || document.getElementById('ctrl-target-node').value;
  const res = await fetch('/api/mesh/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, action: 'clipboard_get' })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  try {
    await navigator.clipboard.writeText(data.text || '');
    showToast(`📥 Đã chép Clipboard máy kia về máy này (${(data.text || '').length} ký tự)!`);
  } catch {
    prompt('Nội dung Clipboard từ máy kia (Ctrl+C để copy):', data.text || '');
  }
};

window.killRemoteProcess = async function (pid, name) {
  const targetNodeId = document.getElementById('ctrl-target-node').value;
  if (!confirm(`Dừng tiến trình "${name}" (PID ${pid})?`)) return;
  const res = await fetch('/api/mesh/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, action: 'kill_process', pid })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`✅ Đã dừng ${name} (PID ${pid}).`);
  document.getElementById('btn-load-procs').click();
};

// Remote Desktop Viewer State
const remoteState = {
  open: false,
  nodeId: null,
  nodeName: '',
  timer: null,
  fetching: false,
  lastBlobUrl: null,
  width: 1920,
  height: 1080
};

window.openRemoteDesktop = function (nodeId, nodeName) {
  remoteState.open = true;
  remoteState.nodeId = nodeId;
  remoteState.nodeName = nodeName;
  document.getElementById('remote-title').textContent = `🖥️ Remote Desktop — ${nodeName}`;
  document.getElementById('remote-meta').textContent = 'Đang kết nối...';
  document.getElementById('remote-overlay-msg').classList.add('hidden');
  document.getElementById('remote-modal').classList.remove('hidden');
  document.getElementById('remote-stage').focus();
  scheduleRemoteFrame(true);
};

function closeRemoteDesktop() {
  remoteState.open = false;
  clearTimeout(remoteState.timer);
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  document.getElementById('remote-modal').classList.add('hidden');
}

async function scheduleRemoteFrame(immediate = false) {
  if (!remoteState.open) return;
  clearTimeout(remoteState.timer);
  const delay = immediate ? 0 : Number(document.getElementById('remote-fps').value) || 200;
  remoteState.timer = setTimeout(async () => {
    if (!remoteState.open || remoteState.fetching) return;
    remoteState.fetching = true;
    const t0 = performance.now();
    try {
      const [q, mw] = (document.getElementById('remote-quality').value || '65|1280').split('|');
      const res = await fetch(
        `/api/mesh/remote/screen?nodeId=${encodeURIComponent(remoteState.nodeId)}&quality=${q}&maxWidth=${mw}`
      );
      if (!res.ok) {
        let err = {};
        try { err = await res.json(); } catch {}
        const ov = document.getElementById('remote-overlay-msg');
        ov.textContent = `⚠️ ${err.error || 'Không thể lấy hình ảnh màn hình'}`;
        ov.classList.remove('hidden');
        document.getElementById('remote-meta').textContent = 'Lỗi kết nối';
      } else {
        document.getElementById('remote-overlay-msg').classList.add('hidden');
        remoteState.width = Number(res.headers.get('x-screen-width')) || 1920;
        remoteState.height = Number(res.headers.get('x-screen-height')) || 1080;
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const img = document.getElementById('remote-img');
        img.src = url;
        if (remoteState.lastBlobUrl) URL.revokeObjectURL(remoteState.lastBlobUrl);
        remoteState.lastBlobUrl = url;
        const ms = Math.round(performance.now() - t0);
        document.getElementById('remote-meta').textContent = `${remoteState.width}×${remoteState.height} • ${ms}ms • ${(blob.size / 1024).toFixed(0)} KB`;
      }
    } catch (err) {
      document.getElementById('remote-meta').textContent = `Mất kết nối: ${err.message}`;
    } finally {
      remoteState.fetching = false;
      if (remoteState.open) scheduleRemoteFrame(false);
    }
  }, delay);
}

async function postRemoteInput(payload) {
  if (!remoteState.open || !remoteState.nodeId) return;
  try {
    const res = await fetch('/api/mesh/remote/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetNodeId: remoteState.nodeId, ...payload })
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.error) showToast(`⚠️ ${data.error}`);
    }
  } catch {}
}

window.sendRemoteHotkey = function (key) {
  postRemoteInput({ cmd: 'key', key });
};

function getNormalizedCoords(evt) {
  const img = document.getElementById('remote-img');
  const rect = img.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const nx = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (evt.clientY - rect.top) / rect.height));
  return { nx, ny };
}

const remoteImg = document.getElementById('remote-img');
let dragState = { down: false, button: 'left', startX: 0, startY: 0, moved: false, lastMoveAt: 0 };

remoteImg.addEventListener('mousedown', (e) => {
  if (e.button === 2) return; // handled by contextmenu
  const c = getNormalizedCoords(e);
  if (!c) return;
  dragState = {
    down: true,
    button: e.button === 1 ? 'middle' : 'left',
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    lastMoveAt: 0
  };
  document.getElementById('remote-stage').focus();
});

remoteImg.addEventListener('mousemove', (e) => {
  if (!dragState.down) return;
  const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
  const now = performance.now();
  const c = getNormalizedCoords(e);
  if (!c) return;
  if (!dragState.moved && dist > 6) {
    dragState.moved = true;
    const sc = getNormalizedCoords({ clientX: dragState.startX, clientY: dragState.startY });
    if (sc) postRemoteInput({ cmd: 'mousedown', button: dragState.button, ...sc });
  }
  if (dragState.moved && now - dragState.lastMoveAt > 45) {
    dragState.lastMoveAt = now;
    postRemoteInput({ cmd: 'move', ...c });
  }
});

window.addEventListener('mouseup', (e) => {
  if (!dragState.down) return;
  const wasMoved = dragState.moved;
  const btn = dragState.button;
  dragState.down = false;
  dragState.moved = false;
  const c = getNormalizedCoords(e);
  if (!c) return;
  if (wasMoved) {
    postRemoteInput({ cmd: 'mouseup', button: btn, ...c });
  } else {
    postRemoteInput({ cmd: 'click', button: btn, ...c });
  }
});

remoteImg.addEventListener('dblclick', (e) => {
  const c = getNormalizedCoords(e);
  if (c) postRemoteInput({ cmd: 'dblclick', button: 'left', ...c });
});
remoteImg.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const c = getNormalizedCoords(e);
  if (c) postRemoteInput({ cmd: 'click', button: 'right', ...c });
});
remoteImg.addEventListener('wheel', (e) => {
  e.preventDefault();
  postRemoteInput({ cmd: 'wheel', delta: e.deltaY > 0 ? -120 : 120 });
}, { passive: false });

document.getElementById('remote-stage').addEventListener('keydown', (e) => {
  if (!remoteState.open || !document.getElementById('chk-direct-keys').checked) return;
  if (document.activeElement === document.getElementById('remote-type-input')) return;
  e.preventDefault();
  const mods = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  if (e.shiftKey && e.key.length > 1) mods.push('shift');
  const special = {
    Enter: 'enter', Backspace: 'backspace', Tab: 'tab', Escape: 'escape',
    Delete: 'delete', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown'
  };
  if (special[e.key]) {
    postRemoteInput({ cmd: 'key', key: [...mods, special[e.key]].join('+') });
  } else if (mods.length > 0 && e.key.length === 1) {
    postRemoteInput({ cmd: 'key', key: [...mods, e.key.toLowerCase()].join('+') });
  } else if (e.key.length === 1) {
    postRemoteInput({ cmd: 'type', text: e.key });
  }
});

document.getElementById('remote-type-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = document.getElementById('remote-type-input');
  const text = inp.value;
  if (!text) return;
  await postRemoteInput({ cmd: 'type', text });
  inp.value = '';
});

document.getElementById('btn-remote-close').addEventListener('click', closeRemoteDesktop);
document.getElementById('btn-remote-full').addEventListener('click', () => {
  const modal = document.getElementById('remote-modal');
  if (!document.fullscreenElement) modal.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});
// ==========================================
// RDP Auto-Login Modal + RustDesk + Tailscale
// ==========================================
let rdpModalNodeId = null;

window.openRdpModal = function (nodeId) {
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node || node.isSelf) return showToast('Hãy chọn một máy đã liên kết khác để kết nối RDP.');
  rdpModalNodeId = nodeId;
  const host = node.routeType === 'tailscale' && node.tailscaleIp ? node.tailscaleIp : (node.lanIp || node.tailscaleIp || '');
  const port = node.rdp?.port || (node.platform === 'darwin' ? 5900 : 3389);
  const user = node.rdp?.username || node.osUser || '';

  document.getElementById('rdp-modal-title').textContent = `⚡ Remote Desktop 60 FPS → ${node.nodeName} (${platformBadge(node.platform)})`;
  document.getElementById('rdp-host').value = host;
  document.getElementById('rdp-port').value = String(port);
  document.getElementById('rdp-user').value = user;
  document.getElementById('rdp-pass').value = '';
  document.getElementById('rdp-apply-target').checked = node.platform === 'linux';
  document.getElementById('rdp-cred-hint').textContent = node.rdp?.hasPassword
    ? '✅ Máy đích đã có sẵn tài khoản RDP — bấm Kết nối ngay (hoặc nhập mới để đổi).'
    : node.platform === 'linux'
    ? '💡 Nhập tài khoản & mật khẩu bất kỳ + giữ dấu tích "Cấp lên máy đích" để tự cấp tài khoản Ubuntu RDP!'
    : '💡 Nhập tài khoản & mật khẩu máy đích để tự động đăng nhập (được lưu cho lần sau).';
  document.getElementById('rdp-modal').classList.remove('hidden');
};

document.getElementById('btn-rdp-close').addEventListener('click', () => {
  document.getElementById('rdp-modal').classList.add('hidden');
});

document.getElementById('rdp-connect-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!rdpModalNodeId) return;
  const btn = document.getElementById('btn-rdp-launch');
  btn.disabled = true;
  try {
    const res = await fetch('/api/mesh/remote/rdp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetNodeId: rdpModalNodeId,
        host: document.getElementById('rdp-host').value.trim(),
        port: Number(document.getElementById('rdp-port').value) || 3389,
        username: document.getElementById('rdp-user').value.trim(),
        password: document.getElementById('rdp-pass').value,
        applyOnTarget: document.getElementById('rdp-apply-target').checked,
        saveForPeer: document.getElementById('rdp-save-peer').checked
      })
    });
    const data = await res.json();
    if (!res.ok) return showToast(`❌ ${data.error}`);
    document.getElementById('rdp-modal').classList.add('hidden');
    const extra = data.provisionedMsg ? ` • ${data.provisionedMsg}` : '';
    showToast(`⚡ Đã mở ${data.client} tới ${data.nodeName} (${data.target})${data.autoLogin ? ' [Tự đăng nhập]' : ''}${extra}`);
    fetchMesh();
  } finally {
    btn.disabled = false;
  }
});

window.launchRustDeskPeer = async function (nodeId, nodeName) {
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  let targetId = node?.rustdesk?.id || node?.rustdeskId || '';
  const res = await fetch('/api/mesh/remote/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId: nodeId, targetId })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`🦀 Đã mở RustDesk kết nối tới ${nodeName || data.nodeName} (${data.target})!`);
};

document.getElementById('btn-remote-rdp').addEventListener('click', () => {
  if (!remoteState.nodeId) return;
  closeRemoteDesktop();
  openRdpModal(remoteState.nodeId);
});

document.getElementById('btn-open-rdp').addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  openRdpModal(nodeId);
});

document.getElementById('btn-open-rustdesk').addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node || node.isSelf) return showToast('Hãy chọn một máy đã liên kết khác.');
  launchRustDeskPeer(node.nodeId, node.nodeName);
});

document.getElementById('local-rdp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('local-rdp-user').value.trim();
  const password = document.getElementById('local-rdp-pass').value;
  const res = await fetch('/api/integrations/rdp-creds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('local-rdp-pass').value = '';
  showToast(`✅ ${data.message}`);
  fetchMesh();
});

document.getElementById('rustdesk-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('input-rd-id').value.trim();
  const password = document.getElementById('input-rd-pass').value;
  const res = await fetch('/api/integrations/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, password })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('input-rd-pass').value = '';
  showToast(`🦀 Đã lưu cấu hình RustDesk (ID: ${data.rustdesk?.id || 'tự động'})!`);
  fetchMesh();
});

document.getElementById('btn-rd-install').addEventListener('click', async () => {
  const res = await fetch('/api/integrations/rustdesk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'install' })
  });
  const data = await res.json();
  showToast(data.ok ? `⬇️ ${data.message}` : `💡 ${data.error}`);
});

async function runTailscaleAction(action) {
  const res = await fetch('/api/integrations/tailscale', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action })
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) return showToast(`⚠️ ${data.error || 'Lỗi Tailscale'}`);
  if (action === 'scan') {
    showToast(`🛡️ Đã quét ${data.scanned} máy Tailscale — tìm thấy ${data.found?.length || 0} máy TunLink!`);
    lastDiscoveredFingerprint = '';
  } else if (data.authUrl) {
    window.open(data.authUrl, '_blank');
    showToast(`🛡️ Mở link đăng nhập Tailscale: ${data.authUrl}`);
  } else {
    showToast(`🛡️ ${data.message || 'Hoàn tất!'}`);
  }
  fetchMesh();
}

document.getElementById('btn-ts-up').addEventListener('click', () => runTailscaleAction('up'));
document.getElementById('btn-ts-down').addEventListener('click', () => runTailscaleAction('down'));
document.getElementById('btn-ts-scan').addEventListener('click', () => runTailscaleAction('scan'));
document.getElementById('btn-ts-install').addEventListener('click', () => runTailscaleAction('install'));

document.getElementById('btn-remote-clip-send').addEventListener('click', () => pushClipboardToTarget(remoteState.nodeId));
document.getElementById('btn-remote-clip-get').addEventListener('click', () => pullClipboardFromTarget(remoteState.nodeId));
document.getElementById('btn-remote-snap').addEventListener('click', () => {
  if (!remoteState.lastBlobUrl) return;
  const a = document.createElement('a');
  a.href = remoteState.lastBlobUrl;
  a.download = `tunlink-${remoteState.nodeName || 'screen'}-${Date.now()}.jpg`;
  a.click();
});

document.getElementById('btn-open-remote').addEventListener('click', () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const node = (meshData?.nodes || []).find((n) => n.nodeId === nodeId);
  if (!node || !node.online) return showToast('Vui lòng chọn một máy đang Online.');
  openRemoteDesktop(node.nodeId, node.nodeName);
});

document.getElementById('btn-refresh-telemetry').addEventListener('click', loadTelemetry);
document.getElementById('ctrl-target-node').addEventListener('change', loadTelemetry);

document.getElementById('btn-ctrl-open-url').addEventListener('click', async () => {
  const targetNodeId = document.getElementById('ctrl-target-node').value;
  const val = document.getElementById('ctrl-open-url').value.trim();
  if (!val) return showToast('Vui lòng nhập URL cần mở (https://...)');
  const res = await fetch('/api/mesh/control', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetNodeId, action: 'open_url', value: val })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  document.getElementById('ctrl-open-url').value = '';
  showToast(`🌐 Đã mở ${val} trên máy đích!`);
});

document.getElementById('btn-load-procs').addEventListener('click', async () => {
  const nodeId = document.getElementById('ctrl-target-node').value;
  const list = document.getElementById('procs-list');
  list.innerHTML = '<p class="muted">Đang tải danh sách tiến trình...</p>';
  const res = await fetch(`/api/mesh/processes?nodeId=${encodeURIComponent(nodeId)}`);
  const data = await res.json();
  if (!res.ok) {
    list.innerHTML = `<p class="muted">⚠️ ${escapeHtml(data.error)}</p>`;
    return;
  }
  const procs = data.processes || [];
  list.innerHTML = procs
    .map(
      (p) => `
      <div class="file-item">
        <div>
          <strong>${escapeHtml(p.name)}</strong> <span class="muted">(PID ${p.pid})</span>
          <div class="proj-path">RAM: ${p.memMb} MB${p.title ? ` • ${escapeHtml(p.title.slice(0, 60))}` : ''}</div>
        </div>
        <button type="button" class="btn btn-danger-xs" onclick="killRemoteProcess(${p.pid}, '${escapeHtml(p.name)}')">Dừng</button>
      </div>`
    )
    .join('');
});

document.getElementById('wol-manual-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const macAddress = document.getElementById('wol-mac-input').value.trim();
  const relayNodeId = document.getElementById('wol-relay-node').value;
  const res = await fetch('/api/mesh/wol', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ macAddress, relayNodeId })
  });
  const data = await res.json();
  if (!res.ok) return showToast(`❌ ${data.error}`);
  showToast(`⚡ Đã gửi gói Magic Packet tới ${data.mac}${data.relayedBy ? ` qua ${data.relayedBy}` : ''}!`);
});

// Copy NOD integration prompt
document.getElementById('btn-copy-nod').addEventListener('click', () => {
  const promptText = [
    'Hãy ghi nhớ TunLink v2 Bridge cục bộ tại http://127.0.0.1:48788 để điều khiển và trao đổi file với các máy đã liên kết (như Ubuntu Nitro 5):',
    '1) Xem danh sách các máy đã liên kết và dự án: GET http://127.0.0.1:48788/api/mesh/nodes',
    '2) Chạy lệnh hoặc giao việc trên máy bất kỳ: POST http://127.0.0.1:48788/api/mesh/dispatch',
    '   Body JSON: {"targetNodeId": "<tên máy hoặc nodeId>", "projectId": "__system__" (hoặc tên dự án), "engine": "shell" | "local-ai" | "agy", "instruction": "<lệnh hoặc yêu cầu>"}',
    '3) Gửi file từ máy này sang máy đã liên kết: POST http://127.0.0.1:48788/api/mesh/files/send-path',
    '   Body JSON: {"targetNodeId": "<tên máy>", "localPath": "<đường dẫn file máy này>", "projectId": "__inbox__" (hoặc tên dự án)}',
    '4) Lấy file từ máy kia về máy này: POST http://127.0.0.1:48788/api/mesh/files/pull',
    '   Body JSON: {"sourceNodeId": "<tên máy>", "fileName": "<tên file>", "sourceProjectId": "__inbox__"}',
    '5) Xem danh sách file trong Inbox của máy bất kỳ: GET http://127.0.0.1:48788/api/mesh/files/list?nodeId=<tên máy>',
    '6) Bật máy từ xa (Wake-on-LAN): POST http://127.0.0.1:48788/api/mesh/wol  Body: {"targetNodeId": "<tên máy>"}',
    '7) Điều khiển máy (khóa/ngủ/tắt/clipboard/mở web): POST http://127.0.0.1:48788/api/mesh/control  Body: {"targetNodeId": "<tên máy>", "action": "lock"|"sleep"|"restart"|"shutdown"|"clipboard_get"|"clipboard_set"|"open_url", "value": "..."}',
    '8) Xem thông số CPU/RAM/GPU trực tiếp: GET http://127.0.0.1:48788/api/mesh/telemetry?nodeId=<tên máy>'
  ].join('\n');
  navigator.clipboard.writeText(promptText);
  showToast('Đã copy hướng dẫn tích hợp TunLink v2 cho Nod!');
});

fetchMesh();
setInterval(fetchMesh, 3000);
