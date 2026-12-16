import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readExplorerTextFile } from '../src/explorer.mjs';
import { resolveDownloadableFile } from '../src/files.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-read-validation-'));
const goodFile = path.join(tmp, 'hello.txt');
fs.writeFileSync(goodFile, 'xin chao\n', 'utf8');

const MSG_MISSING = /Thiếu tham số path cần đọc\./;
const MSG_DIR = /Đường dẫn là thư mục, không phải tệp văn bản\./;
const MSG_NOT_FOUND = /File không tồn tại/;

test('readExplorerTextFile: path rỗng/thiếu -> lỗi thiếu tham số (400)', () => {
  for (const bad of ['', '   ', '\t\n', null, undefined, 0, false]) {
    assert.throws(() => readExplorerTextFile(bad), MSG_MISSING);
  }
});

test('readExplorerTextFile: thư mục -> lỗi đường dẫn là thư mục (không còn 404 CWD)', () => {
  assert.throws(() => readExplorerTextFile(tmp), MSG_DIR);
  assert.throws(() => readExplorerTextFile('.'), MSG_DIR);
  assert.throws(() => readExplorerTextFile(path.dirname(goodFile)), MSG_DIR);
  // Không được rơi về thông báo 404 kiểu CWD nữa
  assert.throws(
    () => readExplorerTextFile(''),
    (err) => !/File không tồn tại/.test(err.message)
  );
});

test('readExplorerTextFile: file không tồn tại -> lỗi File không tồn tại (404 đúng nghĩa)', () => {
  const missing = path.join(tmp, 'khong-co.txt');
  assert.throws(() => readExplorerTextFile(missing), MSG_NOT_FOUND);
});

test('readExplorerTextFile: file hợp lệ vẫn đọc được', () => {
  const res = readExplorerTextFile(goodFile);
  assert.equal(res.name, 'hello.txt');
  assert.equal(res.content, 'xin chao\n');
  assert.equal(res.path, path.resolve(goodFile));
  assert.ok(res.size > 0);
});

test('resolveDownloadableFile: thiếu fileName & relPath -> lỗi thiếu tham số (400)', () => {
  const config = { inboxDir: tmp, projects: [] };
  const cases = [
    {},
    { fileName: '' },
    { relPath: '' },
    { fileName: '   ', relPath: '' },
    { fileName: null, relPath: undefined }
  ];
  for (const args of cases) {
    assert.throws(() => resolveDownloadableFile(config, args), /Thiếu tham số fileName hoặc relPath\./);
  }
});

test('resolveDownloadableFile: tên có nhưng không tồn tại -> vẫn báo 404 đúng nghĩa', () => {
  const config = { inboxDir: tmp, projects: [] };
  assert.throws(
    () => resolveDownloadableFile(config, { fileName: 'khong-co.txt' }),
    /Không tìm thấy file trong Inbox/
  );
});

test('resolveDownloadableFile: file thật trong Inbox vẫn resolve được', () => {
  const config = { inboxDir: tmp, projects: [] };
  const res = resolveDownloadableFile(config, { fileName: 'hello.txt' });
  assert.equal(res.name, 'hello.txt');
  assert.ok(res.size > 0);
});

test('server.mjs có guard 400 cho GET /api/mesh/fs/read', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const idxs = [...src.matchAll(/\/api\/mesh\/fs\/read/g)].map((m) => m.index);
  assert.ok(idxs.length > 0, 'thiếu route /api/mesh/fs/read trong server.mjs');
  assert.ok(
    idxs.some((i) => src.slice(i, i + 2000).includes('Thiếu tham số path cần đọc.')),
    'GET /api/mesh/fs/read phải chặn sớm tham số path rỗng bằng 400'
  );
});
