import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import {
  normalizePullModelInput,
  startPullOllamaModelVerified,
  getPullProgressByModel
} from '../src/ai-models.mjs';

test('normalizePullModelInput strips CLI prefixes, URLs, quotes, and rejects invalid inputs', () => {
  assert.equal(normalizePullModelInput('qwen3:8b'), 'qwen3:8b');
  assert.equal(normalizePullModelInput('  "ollama run qwen2.5-coder:7b"  '), 'qwen2.5-coder:7b');
  assert.equal(normalizePullModelInput('ollama pull deepseek-r1:8b'), 'deepseek-r1:8b');
  assert.equal(normalizePullModelInput('https://ollama.com/library/qwen3:8b?ref=test'), 'qwen3:8b');
  assert.equal(normalizePullModelInput('https://huggingface.co/bartowski/Qwen3-8B-GGUF'), 'hf.co/bartowski/Qwen3-8B-GGUF');

  for (const bad of ['', '   ', '\n', '\t', '  \t\n', 'qwen3 8b']) {
    assert.throws(() => normalizePullModelInput(bad));
  }
});

test('startPullOllamaModelVerified rejects immediate NDJSON error, HTTP error, and closed port', async () => {
  // 1. NDJSON error chunk
  const errSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(JSON.stringify({ error: 'pull model manifest: file does not exist' }) + '\n');
  });
  await new Promise((r) => errSrv.listen(0, '127.0.0.1', r));
  const errPort = errSrv.address().port;
  try {
    const out = await startPullOllamaModelVerified(`http://127.0.0.1:${errPort}`, 'bad-manifest-model', {
      autoStartOllama: false,
      verifyTimeoutMs: 3000
    });
    assert.equal(out.ok, false);
    assert.match(out.error || '', /file does not exist/i);
    assert.equal(getPullProgressByModel('bad-manifest-model')?.status, 'error');
  } finally {
    errSrv.close();
  }

  // 2. HTTP 500 error
  const httpSrv = http.createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('ollama internal boom');
  });
  await new Promise((r) => httpSrv.listen(0, '127.0.0.1', r));
  const httpPort = httpSrv.address().port;
  try {
    const out = await startPullOllamaModelVerified(`http://127.0.0.1:${httpPort}`, 'http-err-model', {
      autoStartOllama: false,
      verifyTimeoutMs: 3000
    });
    assert.equal(out.ok, false);
    assert.match(out.error || '', /HTTP 500/i);
  } finally {
    httpSrv.close();
  }

  // 3. Closed port
  const closedSrv = http.createServer();
  await new Promise((r) => closedSrv.listen(0, '127.0.0.1', r));
  const closedPort = closedSrv.address().port;
  await new Promise((r) => closedSrv.close(r));
  const closedOut = await startPullOllamaModelVerified(`http://127.0.0.1:${closedPort}`, 'closed-port-model', {
    autoStartOllama: false,
    verifyTimeoutMs: 3000
  });
  assert.equal(closedOut.ok, false);
  assert.ok(closedOut.error);
});

test('startPullOllamaModelVerified confirms valid pull on first chunk and finishes with 100%', async () => {
  const okSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
    setTimeout(() => {
      res.write(JSON.stringify({ status: 'pulling layer', completed: 50, total: 100 }) + '\n');
      res.write(JSON.stringify({ status: 'success', completed: 100, total: 100 }) + '\n');
      res.end();
    }, 30);
  });
  await new Promise((r) => okSrv.listen(0, '127.0.0.1', r));
  const port = okSrv.address().port;
  try {
    const donePromise = new Promise((resolve) => {
      startPullOllamaModelVerified(`http://127.0.0.1:${port}`, 'valid-stream-model', {
        autoStartOllama: false,
        verifyTimeoutMs: 3000,
        onComplete: resolve
      }).then((started) => {
        assert.equal(started.ok, true);
        assert.equal(started.verified, true);
      });
    });
    const finalState = await donePromise;
    assert.equal(finalState.status, 'success');
    assert.equal(finalState.percent, 100);
  } finally {
    okSrv.close();
  }
});

test('server, model-lab, and frontend wiring for verified pull and live progress UI', () => {
  const serverMjs = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const modelLabMjs = fs.readFileSync(new URL('../src/model-lab.mjs', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const discoverJs = fs.readFileSync(new URL('../public/discover-models.js', import.meta.url), 'utf8');

  assert.ok(serverMjs.includes("'/api/ai-control/pull-status'"));
  assert.ok(serverMjs.includes("'/api/ai-control/pull-cancel'"));
  assert.ok(serverMjs.includes('startPullOllamaModelVerified'));
  assert.ok(modelLabMjs.includes('startPullOllamaModelVerified'));
  assert.ok(appJs.includes('ollama-pulls-'));
  assert.ok(appJs.includes('startPollingNodePullStatus'));
  assert.ok(appJs.includes('window.cancelPullNodeModel'));
  assert.ok(!appJs.includes('ở chế độ nền...'));
  assert.ok(discoverJs.includes('out.pull?.status === \'error\''));
});
