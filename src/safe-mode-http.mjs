/**
 * Tier-2 ultra-minimal Safe-Mode Recovery HTTP Server (< 100 LOC, pure node:http).
 * Keeps :48788 alive with a recovery UI if the main TunLink server fails to boot.
 */
import http from 'node:http';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderSafeModeHtml({ errorLog = '', recoveryPlan = null, lastKnownGoodSha = '', lastKnownGoodVersion = '' } = {}) {
  const ap = recoveryPlan?.activeFailure?.actionPlan || {};
  const errCode = ap.errorCode || recoveryPlan?.activeFailure?.errorCode || 'BOOT_CRASH';
  const summary = ap.userSummary || 'Server TunLink chính không thể khởi động sau khi tự cập nhật/rollback. Chế độ cứu hộ đang giữ cổng để bạn khôi phục an toàn.';
  const fixCmd = ap.fixCommand || 'cd ~/TunLink && git fetch origin main --no-tags && git status -sb && systemctl --user restart tunlink.service';
  const goodLabel = lastKnownGoodVersion ? `v${lastKnownGoodVersion}` : (lastKnownGoodSha ? lastKnownGoodSha.slice(0, 7) : 'bản ổn định gần nhất');
  const logText = String(errorLog || recoveryPlan?.activeFailure?.lastError || 'Không có log lỗi chi tiết.').slice(0, 3000);
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TunLink — Chế độ Cứu Hộ (Safe-Mode)</title>
<style>body{margin:0;background:#0b1120;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif;padding:24px;display:flex;justify-content:center}
.card{max-width:720px;width:100%;background:#111827;border:1px solid #ef444480;border-radius:14px;padding:22px;box-shadow:0 12px 32px #0008}
h1{margin:0 0 8px;font-size:1.3rem;color:#fca5a5}.badge{display:inline-block;padding:2px 8px;border-radius:6px;background:#ef444430;color:#fecaca;font-size:.78rem;font-weight:700;margin-bottom:10px}
pre{background:#020617;border:1px solid #334155;border-radius:8px;padding:12px;overflow:auto;font-size:.82rem;color:#bae6fd;white-space:pre-wrap;word-break:break-word}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}button{cursor:pointer;border:0;border-radius:8px;padding:10px 14px;font-weight:600;font-size:.9rem}
.btn-primary{background:#2563eb;color:#fff}.btn-ghost{background:#1e293b;color:#e2e8f0;border:1px solid #475569}.status{margin-top:12px;font-size:.88rem;color:#fde68a}</style></head>
<body><main class="card"><h1>🛡️ TunLink — Chế độ Cứu Hộ (Safe-Mode)</h1><span class="badge">${esc(errCode)}</span>
<p>${esc(summary)}</p><h3>Log lỗi cuối cùng</h3><pre>${esc(logText)}</pre>
<h3>Lệnh sửa dứt điểm</h3><pre id="cmd">${esc(fixCmd)}</pre>
<div class="row"><button class="btn-primary" id="rb">↩️ Rollback bản tốt gần nhất (${esc(goodLabel)})</button>
<button class="btn-ghost" id="cp">📋 Copy lệnh</button></div><div class="status" id="st"></div></main>
<script>const st=document.getElementById('st'),cmd=document.getElementById('cmd').textContent;
document.getElementById('cp').onclick=async()=>{try{await navigator.clipboard.writeText(cmd);st.textContent='✅ Đã copy lệnh vào clipboard.';}catch{st.textContent='Hãy chọn và copy thủ công khung lệnh ở trên.';}};
document.getElementById('rb').onclick=async(e)=>{e.target.disabled=true;st.textContent='⏳ Đang yêu cầu rollback và khởi động lại TunLink...';
try{await fetch('/api/safe-mode/rollback',{method:'POST'});}catch{}
const poll=setInterval(async()=>{try{const r=await fetch('/api/health',{cache:'no-store'});if(r.status===200){clearInterval(poll);location.href='/';}}catch{}},1200);};
</script></body></html>`;
}

export function startSafeModeRecoveryServer({
  port = 48788,
  host = '0.0.0.0',
  errorLog = '',
  recoveryPlan = null,
  lastKnownGoodSha = '',
  lastKnownGoodVersion = '',
  onRollbackAndRetry = null
} = {}) {
  let rollbackTriggered = false;
  const html = renderSafeModeHtml({ errorLog, recoveryPlan, lastKnownGoodSha, lastKnownGoodVersion });
  const server = http.createServer((req, res) => {
    const pathname = String(req.url || '/').split('?')[0];
    if (req.method === 'GET' && pathname === '/api/health') {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        ok: false,
        app: 'TunLink',
        safeMode: true,
        status: 'safe-mode',
        error: String(errorLog || '').slice(0, 240)
      }));
      return;
    }
    if (req.method === 'POST' && pathname === '/api/safe-mode/rollback') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, message: 'Đang rollback bản tốt gần nhất và khởi động lại TunLink...' }));
      if (!rollbackTriggered && typeof onRollbackAndRetry === 'function') {
        rollbackTriggered = true;
        setTimeout(() => { Promise.resolve(onRollbackAndRetry()).catch(() => {}); }, 250);
      }
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        port: actualPort,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}
