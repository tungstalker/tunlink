import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_PATH = join(ROOT, 'public', 'model-lab.js');
const src = readFileSync(SRC_PATH, 'utf8');

const MARKERS = [
  'async function exportTrainingDataset()',
  'async function prepareLoraJob()',
  'async function abortLoraTraining()',
  'window._startLoraJob = async function',
  'window._evaluateLoraJob = async function'
];

const REGION_START = src.indexOf(MARKERS[0]);
const REGION_END = REGION_START > -1 ? src.indexOf('window.onModelLabTabShown', REGION_START) : -1;
const REGION = (REGION_START > -1 && REGION_END > REGION_START) ? src.slice(REGION_START, REGION_END) : '';

function sliceFor(marker) {
  const i = src.indexOf(marker);
  assert.notEqual(i, -1, 'Thiếu hàm trong public/model-lab.js: ' + marker);
  const candidates = MARKERS.filter((m) => m !== marker).map((m) => src.indexOf(m)).filter((x) => x > i);
  if (REGION_END > i) candidates.push(REGION_END);
  const next = candidates.sort((a, b) => a - b)[0];
  const end = Number.isFinite(next) ? next : Math.min(src.length, i + 1600);
  return src.slice(i, end);
}

test('model-lab.js: không còn .json() thiếu .catch() trong 5 hàm dataset/LoRA', () => {
  assert.ok(REGION.length > 0, 'Không trích được vùng 5 hàm dataset/LoRA (exportTrainingDataset.._evaluateLoraJob)');
  const bad = [];
  const re = /\.json\(\)(?!\s*\.catch\()/g;
  let m = re.exec(REGION);
  while (m) {
    bad.push(REGION.slice(0, m.index).split('\n').length);
    m = re.exec(REGION);
  }
  assert.deepEqual(bad, [], 'Còn .json() thiếu .catch(() => null) tại dòng tương đối: ' + bad.join(', '));
});

test('model-lab.js: cả 5 hàm đều bọc .json().catch(() => null)', () => {
  for (const marker of MARKERS) {
    assert.match(sliceFor(marker), /\.json\(\)\.catch\(\(\)\s*=>\s*null\)/, marker + ' chưa bọc .catch(() => null)');
  }
});

test('model-lab.js: truy cập data an toàn bằng optional chaining', () => {
  const unsafe = /\bdata\.(ok|error|aborted|started|promoted|warning|count|format|job|message|promotedModel)\b/;
  for (const marker of MARKERS) {
    const body = sliceFor(marker);
    const hit = body.match(unsafe);
    assert.equal(hit, null, marker + ' vẫn truy cập data.' + (hit ? hit[1] : '') + ' không an toàn');
    assert.match(body, /\bdata\?\./, marker + ' thiếu truy cập data?.');
  }
});

test('model-lab.js: toàn file có ít nhất 5 chỗ guard .json().catch(() => null)', () => {
  const n = (src.match(/\.json\(\)\.catch\(\(\)\s*=>\s*null\)/g) || []).length;
  assert.ok(n >= 5, 'Chỉ tìm thấy ' + n + ' chỗ guard trong public/model-lab.js');
});

function buildApi(fetchImpl) {
  assert.ok(REGION.length > 0, 'Không trích được vùng mã nguồn để chạy thử');
  const toasts = [];
  const win = {};
  let refreshes = 0;
  const factory = new Function(
    'fetch', '$', 'toast', 'refreshDatasetAndLora', 'window',
    REGION + '\nreturn { exportTrainingDataset, prepareLoraJob, abortLoraTraining, startLoraJob: window._startLoraJob, evaluateLoraJob: window._evaluateLoraJob };'
  );
  const api = factory(fetchImpl, () => null, (msg) => toasts.push(String(msg)), () => { refreshes += 1; }, win);
  return { api, toasts, refreshCount: () => refreshes };
}

const CALLS = [
  ['exportTrainingDataset', []],
  ['prepareLoraJob', []],
  ['abortLoraTraining', []],
  ['startLoraJob', ['job-1']],
  ['evaluateLoraJob', ['job-1']]
];

// exportTrainingDataset() và prepareLoraJob() CHỈ gọi refreshDatasetAndLora()
// trong nhánh thành công (if (res.ok && data?.ok)); nhánh else chỉ toast.
// Vì vậy khi JSON hỏng, số lần refresh tối đa chắc chắn là 3
// (abortLoraTraining, _startLoraJob, _evaluateLoraJob luôn refresh).
const MIN_REFRESH_ON_ERROR = 3;

const BROKEN = { ok: false, status: 500, json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')) };

test('model-lab.js: JSON hỏng (HTML 500) không làm crash 5 hàm', async () => {
  const { api, toasts, refreshCount } = buildApi(async () => BROKEN);
  for (const [name, args] of CALLS) await api[name](...args);
  assert.equal(toasts.length, CALLS.length, 'Mỗi hàm phải toast đúng 1 lần');
  for (const t of toasts) assert.equal(typeof t, 'string');
  assert.ok(
    refreshCount() >= MIN_REFRESH_ON_ERROR,
    'refreshDatasetAndLora không được gọi đủ: ' + refreshCount() + ' < ' + MIN_REFRESH_ON_ERROR
  );
});

test('model-lab.js: từng hàm dataset/LoRA không ném lỗi khi JSON hỏng', async () => {
  for (const [name, args] of CALLS) {
    const { api, toasts } = buildApi(async () => BROKEN);
    await assert.doesNotReject(Promise.resolve(api[name](...args)), name + ' ném lỗi khi JSON hỏng');
    assert.equal(toasts.length, 1, name + ' phải toast đúng 1 lần khi JSON hỏng');
  }
});

test('model-lab.js: body null không làm crash 5 hàm', async () => {
  const nullBody = { ok: true, status: 200, json: () => Promise.resolve(null) };
  const { api, toasts } = buildApi(async () => nullBody);
  for (const [name, args] of CALLS) await api[name](...args);
  assert.equal(toasts.length, CALLS.length);
});

test('model-lab.js: phản hồi lỗi có error vẫn hiển thị message', async () => {
  const errBody = { ok: false, status: 400, json: () => Promise.resolve({ error: 'boom' }) };
  const { api, toasts } = buildApi(async () => errBody);
  for (const [name, args] of CALLS) await api[name](...args);
  assert.match(toasts[0], /boom/);
  assert.match(toasts[1], /boom/);
  assert.match(toasts[3], /boom/);
  assert.match(toasts[4], /boom/);
  assert.equal(typeof toasts[2], 'string');
});

test('model-lab.js: phản hồi hợp lệ vẫn hiển thị đúng', async () => {
  const okBody = {
    ok: true,
    status: 200,
    json: () => Promise.resolve({
      ok: true,
      aborted: true,
      started: true,
      promoted: true,
      count: 7,
      format: 'sharegpt',
      promotedModel: 'qwen-lora:7b',
      job: { ollamaModel: 'qwen-lora:7b' }
    })
  };
  const { api, toasts } = buildApi(async () => okBody);
  await api.exportTrainingDataset();
  assert.match(toasts[0], /Đã xuất 7 mẫu/);
  await api.prepareLoraJob();
  assert.match(toasts[1], /QLoRA/);
  await api.abortLoraTraining();
  assert.match(toasts[2], /Đã dừng/);
  await api.startLoraJob('job-1');
  assert.match(toasts[3], /Đã bắt đầu/);
  await api.evaluateLoraJob('job-1');
  assert.match(toasts[4], /Promote/);
});
