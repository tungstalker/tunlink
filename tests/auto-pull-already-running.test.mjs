// Regression: iss-3cfa149b
// startPullOllamaModel() gọi lần 2 khi pull đang chạy (alreadyRunning) trước đây
// bỏ qua onComplete của người gọi mới -> _pullModelAndWait() chờ mãi mãi (treo test).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startPullOllamaModel } from '../src/ai-models.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listen(srv) {
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

async function makeFakeOllama(delayMs = 300) {
  const srv = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.method === 'POST' && urlPath === '/api/pull') {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'pulling', total: 1000, completed: 100 }) + '\n');
      setTimeout(() => {
        res.write(JSON.stringify({ status: 'pulling', total: 1000, completed: 900 }) + '\n');
        res.write(JSON.stringify({ status: 'success' }) + '\n');
        res.end();
      }, delayMs);
      return;
    }
    if (req.method === 'HEAD') { res.writeHead(404); res.end(); return; }
    if (urlPath === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.9.9' }));
      return;
    }
    if (urlPath === '/api/tags' || urlPath === '/api/ps') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await listen(srv);
  return { srv, url: 'http://127.0.0.1:' + srv.address().port };
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(label);
    await sleep(40);
  }
}

test('startPullOllamaModel: 2 lời gọi song song cùng 1 model đều nhận onComplete', async () => {
  const { srv, url } = await makeFakeOllama(300);
  const model = 'auto-pull-already-running:parallel';
  const seen = [];
  try {
    const first = startPullOllamaModel(url, model, {
      onComplete: (st) => seen.push({ caller: 'first', status: st && st.status })
    });
    assert.equal(first.ok, true);
    assert.ok(!first.alreadyRunning, 'Lời gọi đầu tiên phải tự khởi tạo pull mới');

    const second = startPullOllamaModel(url, model, {
      onComplete: (st) => seen.push({ caller: 'second', status: st && st.status })
    });
    assert.equal(second.ok, true);
    assert.equal(second.alreadyRunning, true, 'Lời gọi thứ 2 phải dùng lại pull đang chạy');
    assert.equal(second.pull, first.pull, 'Phải trả về đúng state pull đang chạy');

    await waitFor(
      () => seen.length >= 2,
      20000,
      'Treо: onComplete của lời gọi thứ 2 (alreadyRunning) không bao giờ được gọi'
    );

    assert.equal(seen.length, 2);
    assert.deepEqual(seen.map((s) => s.caller).sort(), ['first', 'second']);
    assert.ok(
      seen.every((s) => s.status === 'success'),
      'Cả 2 người gọi phải nhận trạng thái success: ' + JSON.stringify(seen)
    );
  } finally {
    srv.closeAll?.();
    srv.close();
  }
});

test('startPullOllamaModel: mỗi listener chỉ được gọi đúng 1 lần (không gọi lặp sau khi xong)', async () => {
  const { srv, url } = await makeFakeOllama(200);
  const model = 'auto-pull-already-running:no-dup';
  let count = 0;
  try {
    startPullOllamaModel(url, model, { onComplete: () => { count += 1; } });
    startPullOllamaModel(url, model, { onComplete: () => { count += 1; } });
    await waitFor(() => count >= 2, 20000, 'Chưa nhận đủ onComplete cho 2 người gọi');
    await sleep(400);
    assert.equal(count, 2, 'Mỗi người gọi chỉ được nhận đúng 1 onComplete');
  } finally {
    srv.closeAll?.();
    srv.close();
  }
});
