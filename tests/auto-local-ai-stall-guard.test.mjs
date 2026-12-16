import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { callOllamaChatGuarded } from '../src/executor.mjs';

// Regression cho sự cố: POST /api/swarm/worker-run -> 500
// "Không kết nối được AI (http://127.0.0.1:11434/api/chat): Quá thời gian chờ (Không nhận được dữ liệu trong 300s)"
// Ollama nhận TCP nhưng không đẩy dòng NDJSON đầu tiên -> phải fail nhanh + có code rõ ràng.

test('callOllamaChatGuarded: Ollama treo thì fail nhanh với LOCAL_AI_UNAVAILABLE (không chờ 300s)', async () => {
  const server = http.createServer(() => { /* cố tình không phản hồi gì cả */ });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const t0 = Date.now();
  await assert.rejects(
    () => callOllamaChatGuarded(
      `http://127.0.0.1:${port}/api/chat`,
      null,
      'qwen3:7b',
      [{ role: 'user', content: 'ping' }],
      { probeTimeoutMs: 1500, idleTimeoutMs: 15000 }
    ),
    (err) => !!(err && err.code === 'LOCAL_AI_UNAVAILABLE')
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 8000, `phải fail nhanh thay vì treo (thực tế ${elapsed}ms)`);
  await new Promise((resolve) => server.close(resolve));
});

test('callOllamaChatGuarded: server khoẻ (/api/version 200) thì không báo LOCAL_AI_UNAVAILABLE', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.9.9' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ model: 'qwen3:7b', message: { role: 'assistant', content: 'pong' }, done: true })}\n`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  let caught = null;
  try {
    await callOllamaChatGuarded(
      `http://127.0.0.1:${port}/api/chat`,
      null,
      'qwen3:7b',
      [{ role: 'user', content: 'ping' }],
      { probeTimeoutMs: 1500, idleTimeoutMs: 15000 }
    );
  } catch (err) {
    caught = err;
  }
  assert.ok(!caught || caught.code !== 'LOCAL_AI_UNAVAILABLE', 'probe 200 thì không được báo server không khả dụng');
  await new Promise((resolve) => server.close(resolve));
});
