import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_JS = path.resolve(__dirname, '..', 'public', 'app.js');
const src = readFileSync(APP_JS, 'utf8');

// Tách nguyên văn thân hàm window.<name> = async function (...) {...} bằng cách đếm ngoặc.
function extractFn(name) {
  const marker = `window.${name} = async function`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `không tìm thấy ${marker} trong public/app.js`);
  const open = src.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`không tìm thấy dấu đóng của ${name}`);
}

// Mô phỏng helper safeReadJson đã có sẵn (public/app.js:381): body không phải JSON -> null.
const safeReadJson = async (res) => {
  try {
    return await res.json();
  } catch {
    return null;
  }
};

function runFn(name, { fetchImpl, documentImpl = { getElementById: () => null, querySelector: () => null } } = {}) {
  const toasts = [];
  const pullStates = [];
  const window = {};
  const body = extractFn(name);
  const factory = new Function(
    'window',
    'fetch',
    'showToast',
    'safeReadJson',
    'document',
    'fetchMesh',
    'lastAiFleetFp',
    'lastHomeGridFp',
    'setLocalOllamaPullState',
    'startPollingNodePullStatus',
    `${body}\nreturn window.${name};`
  );
  const fn = factory(
    window,
    fetchImpl,
    (msg) => toasts.push(msg),
    safeReadJson,
    documentImpl,
    async () => {},
    'fp-old',
    'fp-old',
    (nid, st) => pullStates.push({ nid, st }),
    () => {}
  );
  return { fn, toasts, pullStates };
}

test('helper safeReadJson vẫn còn trong public/app.js', () => {
  assert.match(src, /safeReadJson\s*=|function\s+safeReadJson/);
});

test('unloadNodeModel: body không phải JSON (502 HTML) -> toast lỗi, không throw', async () => {
  const { fn, toasts } = runFn('unloadNodeModel', {
    fetchImpl: async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      }
    })
  });
  await fn('node-1');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Không xả được VRAM/);
});

test('unloadNodeModel: fetch reject (mất kết nối) -> bắt trong catch, có toast', async () => {
  const { fn, toasts } = runFn('unloadNodeModel', {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  await fn('node-1');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Failed to fetch/);
});

test('unloadNodeModel: thành công vẫn báo đã xả VRAM', async () => {
  const { fn, toasts } = runFn('unloadNodeModel', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ unloaded: ['qwen3:8b'] }) })
  });
  await fn('node-1');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /qwen3:8b/);
});

test('submitPullNodeModel: fetch reject -> không throw, có toast lỗi', async () => {
  const { fn, toasts } = runFn('submitPullNodeModel', {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  await fn('node-1', 'Máy 1', 'qwen3:8b');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Failed to fetch/);
});

test('submitPullNodeModel: server trả body không phải JSON -> toast mặc định', async () => {
  const { fn, toasts } = runFn('submitPullNodeModel', {
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      }
    })
  });
  await fn('node-1', 'Máy 1', 'qwen3:8b');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Không tải được model/);
});

test('submitPullNodeModel: thành công xoá input và ghi trạng thái tiến trình inline', async () => {
  const input = { value: 'qwen3:8b' };
  const documentImpl = {
    getElementById: (id) => (id === 'pull-input-node-1' ? input : null),
    querySelector: () => null
  };
  const { fn, toasts, pullStates } = runFn('submitPullNodeModel', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }),
    documentImpl
  });
  await fn('node-1', 'Máy 1', '');
  assert.equal(input.value, '');
  assert.equal(pullStates.length, 1);
  assert.equal(pullStates[0].st.model, 'qwen3:8b');
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /đang tải/i);
});

test('submitPullNodeModel: model rỗng vẫn chặn sớm, không gọi fetch', async () => {
  let calls = 0;
  const { fn, toasts } = runFn('submitPullNodeModel', {
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, json: async () => ({ ok: true }) };
    }
  });
  await fn('node-1', 'Máy 1', '');
  assert.equal(calls, 0);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /Vui lòng nhập tên model/);
});

test('emergencyStopAndCleanNode không bị sửa trong lần fix này', () => {
  const body = extractFn('emergencyStopAndCleanNode');
  assert.match(body, /nodeControlFetch/);
  assert.match(body, /\/api\/ai-control\/emergency-stop/);
});
