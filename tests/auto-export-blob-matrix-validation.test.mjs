/* =====================================================================
   Regression — Chuẩn hoá 400 cho tham số rỗng (Coach Round 2)
   - GET /api/peer-ai/model-lab/export-blob  (thiếu digest)
   - GET /api/swarm/project-matrix           (thiếu projectId)
   Yêu cầu:
     * guard 400 phải nằm NGAY SAU dòng đọc tham số
     * guard 400 phải chạy TRƯỚC phần dò blob / dò project
     * nhánh 404 "không tìm thấy" phải còn nguyên
   ===================================================================== */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_PATH = resolve(ROOT, 'src', 'server.mjs');
const SRC = readFileSync(SRC_PATH, 'utf8');
const LINES = SRC.split(/\r?\n/);

const EXPORT_ROUTE_SRC = readFileSync(resolve(ROOT, 'src', 'routes', 'peer-ai-modellab-routes.mjs'), 'utf8');
const EXPORT_LINES = EXPORT_ROUTE_SRC.split(/\r?\n/);
const EXPORT_ROUTE = "pathname === '/api/peer-ai/model-lab/export-blob'";
const MATRIX_ROUTE = "pathname === '/api/swarm/project-matrix'";
const EXPORT_GUARD = "if (!digest) return sendJson(res, 400, { ok: false, error: 'Thiếu tham số digest blob.' });";
const MATRIX_GUARD = "if (!String(projectId).trim()) return sendJson(res, 400, { ok: false, error: 'Thiếu tham số projectId.' });";

function indexOfLine(needle, from = 0, lines = LINES) {
  const idx = lines.findIndex((line, i) => i >= from && line.includes(needle));
  assert.ok(idx >= 0, `Không tìm thấy dòng chứa: ${needle}`);
  return idx;
}

function indentOf(line) {
  return line.length - line.trimStart().length;
}

function extractBlock(startIdx, maxLines = 400, lines = LINES) {
  let depth = 0;
  let opened = false;
  const limit = Math.min(lines.length, startIdx + maxLines);
  for (let i = startIdx; i < limit; i += 1) {
    for (const ch of lines[i]) {
      if (ch === '{') { depth += 1; opened = true; }
      else if (ch === '}') { depth -= 1; }
    }
    if (opened && depth <= 0) {
      return { start: startIdx, end: i, text: lines.slice(startIdx, i + 1).join('\n') };
    }
  }
  throw new Error(`Không xác định được phạm vi handler bắt từ dòng ${startIdx + 1}`);
}

const exportRouteIdx = indexOfLine(EXPORT_ROUTE, 0, EXPORT_LINES);
const matrixRouteIdx = indexOfLine(MATRIX_ROUTE);
const exportBlock = extractBlock(exportRouteIdx, 400, EXPORT_LINES);
const matrixBlock = extractBlock(matrixRouteIdx);

test('export-blob: guard 400 nằm ngay sau dòng đọc digest', () => {
  const digestIdx = indexOfLine("const digest = String(url.searchParams.get('digest')", exportRouteIdx, EXPORT_LINES);
  const guardIdx = digestIdx + 1;
  assert.equal(EXPORT_LINES[guardIdx].trim(), EXPORT_GUARD);
  assert.equal(indentOf(EXPORT_LINES[guardIdx]), 4, 'Guard phải thụt 4 khoảng trắng (cùng cấp dòng digest)');
});

test('export-blob: guard 400 chạy TRƯỚC phần dò blob', () => {
  const guardPos = exportBlock.text.indexOf(EXPORT_GUARD);
  const extraPos = exportBlock.text.indexOf('const extraDirs');
  assert.ok(guardPos >= 0, 'Thiếu guard 400 trong handler export-blob');
  assert.ok(extraPos > guardPos, 'Guard phải đứng trước dòng khai báo extraDirs');
  const before = exportBlock.text.slice(0, guardPos);
  for (const probe of ['readdir', 'readFile', 'createReadStream', 'existsSync', 'stat(', 'findBlob', 'resolveBlob']) {
    assert.ok(!before.includes(probe), `Không được dò/đọc blob (${probe}) trước guard 400`);
  }
});

test('export-blob: giữ nguyên nhánh 404 khi không tìm thấy blob', () => {
  assert.ok(exportBlock.text.includes('404'), 'Nhánh 404 đã bị mất trong handler export-blob');
  assert.match(exportBlock.text, /sendJson\(\s*res\s*,\s*400/);
});

test('project-matrix: guard 400 nằm ngay sau dòng đọc projectId', () => {
  const pidIdx = indexOfLine("const projectId = url.searchParams.get('projectId')", matrixRouteIdx);
  const guardIdx = pidIdx + 1;
  assert.equal(LINES[guardIdx].trim(), MATRIX_GUARD);
  assert.equal(indentOf(LINES[guardIdx]), 10, 'Guard phải thụt 10 khoảng trắng (bên trong khối try)');
});

test('project-matrix: guard 400 chạy TRƯỚC phần dò project', () => {
  const guardPos = matrixBlock.text.indexOf(MATRIX_GUARD);
  const projPos = matrixBlock.text.indexOf('const proj = (config.projects || []).find(');
  assert.ok(guardPos >= 0, 'Thiếu guard 400 trong handler project-matrix');
  assert.ok(projPos > guardPos, 'Guard phải đứng trước dòng find project');
  const before = matrixBlock.text.slice(0, guardPos);
  for (const probe of ['analyzeProjectDependencyMatrix', 'peerFetch', 'findLinkedTarget', 'readFile', 'readdir']) {
    assert.ok(!before.includes(probe), `Không được dò project (${probe}) trước guard 400`);
  }
});

test('project-matrix: giữ nguyên nhánh 404 khi không tìm thấy project', () => {
  assert.ok(matrixBlock.text.includes('404'), 'Nhánh 404 đã bị mất trong handler project-matrix');
  assert.match(matrixBlock.text, /sendJson\(\s*res\s*,\s*400/);
});

test('không sinh guard trùng lặp cho 2 endpoint', () => {
  const count = (text, needle) => text.split(needle).length - 1;
  assert.equal(count(EXPORT_ROUTE_SRC, EXPORT_GUARD), 1);
  assert.equal(count(SRC, MATRIX_GUARD), 1);
});

test('mô phỏng hành vi: tham số rỗng -> 400, có giá trị -> đi tiếp', () => {
  const exportHandler = (raw) => {
    const digest = String(raw || '').trim().toLowerCase();
    if (!digest) return { status: 400, body: { ok: false, error: 'Thiếu tham số digest blob.' } };
    return { status: 200, body: { ok: true, digest } };
  };
  const matrixHandler = (raw) => {
    const projectId = raw || '';
    if (!String(projectId).trim()) return { status: 400, body: { ok: false, error: 'Thiếu tham số projectId.' } };
    return { status: 200, body: { ok: true, projectId } };
  };

  assert.equal(exportHandler('').status, 400);
  assert.equal(exportHandler('   ').status, 400);
  assert.equal(exportHandler(null).status, 400);
  assert.equal(exportHandler('ABC123').status, 200);

  assert.equal(matrixHandler(null).status, 400);
  assert.equal(matrixHandler('').status, 400);
  assert.equal(matrixHandler('  ').status, 400);
  assert.equal(matrixHandler('proj-1').status, 200);
});
