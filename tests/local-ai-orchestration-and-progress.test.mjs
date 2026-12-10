import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const {
  parseShellDownloadProgress,
  looksLikeNaturalLanguageProse,
  downloadFileWithProgress
} = await import('../src/executor.mjs');
const {
  normalizePlannedEngine,
  buildInterAiHandoffBlock
} = await import('../src/swarm.mjs');

test('parseShellDownloadProgress extracts percentage, speed, and ETA across curl/wget/ollama/yt-dlp', () => {
  const yt = parseShellDownloadProgress('[download]  45.2% of ~120.50MiB at  12.34MiB/s ETA 00:05');
  assert.equal(yt.percent, 45);
  assert.equal(yt.speedText, '12.34MiB/s');
  assert.equal(yt.etaText, '00:05');

  const ol = parseShellDownloadProgress('pulling manifest: 68% 120 MB/s 4s');
  assert.equal(ol.percent, 68);
  assert.equal(ol.speedText, '120 MB/s');

  const aria = parseShellDownloadProgress('[#1a2b 24MiB/100MiB(24%) CN:4 DL:8.5MiB ETA:9s]');
  assert.equal(aria.percent, 24);
  assert.equal(aria.etaText, '9s');

  const pip = parseShellDownloadProgress('Downloading torch-2.4.0.whl (80%) 45.2 MB/s eta 0:00:12');
  assert.equal(pip.percent, 80);
  assert.equal(pip.speedText, '45.2 MB/s');

  assert.equal(parseShellDownloadProgress('Just normal log output without percent'), null);
});

test('looksLikeNaturalLanguageProse distinguishes natural requests from shell commands', () => {
  assert.equal(looksLikeNaturalLanguageProse('Hãy kiểm tra dung lượng ổ đĩa và card GPU đang chạy'), true);
  assert.equal(looksLikeNaturalLanguageProse('Tải giúp anh model qwen3.6 về máy này'), true);
  assert.equal(looksLikeNaturalLanguageProse('download latest ubuntu iso from releases'), true);

  assert.equal(looksLikeNaturalLanguageProse('nvidia-smi --query-gpu=name --format=csv'), false);
  assert.equal(looksLikeNaturalLanguageProse('curl -fsSL https://example.com/file.zip -o out.zip'), false);
  assert.equal(looksLikeNaturalLanguageProse('git status --short && npm test'), false);
});

test('normalizePlannedEngine maps Local AI planner aliases & model names cleanly', () => {
  const node = { nodeId: 'n1', models: ['qwen4:35b-a3b', 'llama3.3:70b'] };
  assert.equal(normalizePlannedEngine('ollama', node), 'local-ai');
  assert.equal(normalizePlannedEngine('local_ai', node), 'local-ai');
  assert.equal(normalizePlannedEngine('qwen4:35b-a3b', node), 'local-ai');
  assert.equal(normalizePlannedEngine('deepseek-r1:32b', node), 'local-ai');
  assert.equal(normalizePlannedEngine('bash', node), 'shell');
  assert.equal(normalizePlannedEngine('PowerShell', node), 'shell');
  assert.equal(normalizePlannedEngine('strata-ai', node), 'strata');
});

test('buildInterAiHandoffBlock builds shared Swarm blackboard from upstream steps & peer roster', () => {
  const sub1 = {
    id: 'sub-1',
    title: 'Kiểm tra GPU & model',
    waveIndex: 1,
    status: 'done',
    targetNodeName: 'tun-ubun-3080',
    engine: 'local-ai',
    model: 'qwen4:35b-a3b',
    handoffNote: '2x GPU sẵn sàng (24GB VRAM total)',
    output: 'RTX 3080 + RTX 3060 đều active',
    modifiedFiles: ['report.md'],
    downloads: [{ label: 'test.bin', status: 'done' }]
  };
  const sub2 = {
    id: 'sub-2',
    title: 'Tối ưu cấu hình',
    waveIndex: 2,
    deps: ['sub-1'],
    targetNodeName: 'Tung-PC',
    engine: 'local-ai',
    model: 'qwen3:8b'
  };
  const job = {
    instruction: 'Kiểm tra hệ thống và ghi báo cáo',
    planSummary: 'Khảo sát rồi ghi báo cáo',
    subtasks: [sub1, sub2]
  };
  const subById = new Map([[sub1.id, sub1], [sub2.id, sub2]]);
  const block = buildInterAiHandoffBlock(job, sub2, subById, [
    { nodeName: 'tun-ubun-3080', platform: 'linux', gpu: 'RTX 3080 + RTX 3060', vramGb: 24, activeModel: 'qwen4:35b-a3b', engines: ['local-ai'] }
  ]);
  assert.match(block, /BẢNG GIAO TIẾP SWARM/);
  assert.match(block, /2x GPU sẵn sàng/);
  assert.match(block, /report\.md/);
  assert.match(block, /Tung-PC/);
});

test('downloadFileWithProgress streams HTTP file to disk and emits byte progress callbacks', async () => {
  const payload = Buffer.alloc(64 * 1024, 'A');
  const server = http.createServer((req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(payload.length)
    });
    res.end(payload);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-dlprog-'));
  const destFile = path.join(tmpDir, 'sample.bin');
  const events = [];

  try {
    const out = await downloadFileWithProgress(`http://127.0.0.1:${port}/sample.bin`, destFile, {
      label: 'Tải sample.bin',
      nodeName: 'Test-Node',
      onDownload: (ev) => events.push(ev)
    });
    assert.equal(out.ok, true);
    assert.equal(out.downloadedBytes, payload.length);
    assert.equal(fs.readFileSync(destFile).length, payload.length);
    assert.ok(events.some((e) => e.status === 'downloading'));
    const finalEv = events[events.length - 1];
    assert.equal(finalEv.status, 'done');
    assert.equal(finalEv.percent, 100);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Server peer timeouts, remote computer-control AI brain, and Chat UI progress bar wiring are present', () => {
  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src/server.mjs'), 'utf8');
  const tunnelJs = fs.readFileSync(path.join(ROOT_DIR, 'src/agent-tunnel.mjs'), 'utf8');
  const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
  const chatJs = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.js'), 'utf8');
  const chatCss = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.css'), 'utf8');

  assert.match(serverJs, /\/swarm\/worker-run[\s\S]{0,300}600000/);
  assert.match(serverJs, /\/api\/swarm\/computer-control[\s\S]{0,400}callAiBrain/);
  assert.match(serverJs, /activeDownloads:\s*\[\.\.\.swarmDownloads,\s*\.\.\.modelDownloads\]/);
  assert.match(tunnelJs, /\/swarm\/worker-run[\s\S]{0,300}600000/);

  assert.match(chatHtml, /id="chat-live-downloads-bar"/);
  assert.match(chatHtml, /id="composer-active-ai-pill"/);
  assert.match(chatJs, /renderDownloadProgressCards/);
  assert.match(chatJs, /renderLiveDownloadsBar/);
  assert.match(chatJs, /copyAssistantMsg/);
  assert.match(chatJs, /retryAssistantMsg/);
  assert.match(chatJs, /msg-steps-bar-fill/);
  assert.match(chatCss, /\.dl-progress-track/);
  assert.match(chatCss, /\.dl-progress-fill\.indeterminate/);
});
