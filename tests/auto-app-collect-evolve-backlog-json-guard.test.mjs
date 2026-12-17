import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Static inspection ONLY: no new Function, no eval, no vm, no process.cwd().
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const appPath = join(repoRoot, 'public', 'app.js');
const appSrc = readFileSync(appPath, 'utf8');

const START_MARK = 'window.collectEvolveBacklog = async function';
const END_MARK = 'window.deleteSelfEvolveIssue';

function extractHandlerSrc() {
  const start = appSrc.indexOf(START_MARK);
  assert.notEqual(start, -1, 'Không tìm thấy window.collectEvolveBacklog trong public/app.js');
  const end = appSrc.indexOf(END_MARK, start + START_MARK.length);
  assert.notEqual(end, -1, 'Không tìm thấy mốc window.deleteSelfEvolveIssue sau handler collectEvolveBacklog');
  const region = appSrc.slice(start, end);
  // Thu hẹp đúng thân hàm collectEvolveBacklog: dừng tại `};` đầu tiên ở đầu dòng,
  // tránh lan sang các handler khác nằm giữa collectEvolveBacklog và deleteSelfEvolveIssue.
  const closeMatch = region.match(/\n\};/);
  if (!closeMatch) return region;
  return region.slice(0, closeMatch.index + closeMatch[0].length);
}

test('collectEvolveBacklog bọc try/catch để không vỡ khi fetch lỗi', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /try\s*\{/);
  assert.match(handlerSrc, /\}\s*catch\s*\(err\)\s*\{/);
  assert.match(handlerSrc, /err\?\.message/);
});

test('collectEvolveBacklog dùng safeReadJson thay cho await res.json()', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /await\s+safeReadJson\(res\)/);
  assert.equal(
    /await\s+res\.json\(\)/.test(handlerSrc),
    false,
    'Handler vẫn còn await res.json() — có thể ném lỗi khi response không phải JSON hợp lệ'
  );
});

test('collectEvolveBacklog dùng optional chaining cho data', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /data\?\.selfEvolve/);
  assert.match(handlerSrc, /data\?\.error/);
  const stripped = handlerSrc.replace(/data\?\.selfEvolve/g, '');
  assert.equal(
    /(^|[^.\w])data\.selfEvolve\b/.test(stripped),
    false,
    'Còn truy cập data.selfEvolve không an toàn — phải dùng data?.selfEvolve'
  );
});

test('collectEvolveBacklog phân nhánh thông báo theo res.ok && data', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /res\.ok\s*&&\s*data/);
  assert.match(handlerSrc, /Đã thu thập/);
  assert.match(handlerSrc, /Không thể thu thập backlog Self-Evolve/);
});

test('collectEvolveBacklog vẫn gọi đúng endpoint POST /api/evolve/backlog/collect', () => {
  const handlerSrc = extractHandlerSrc();
  assert.match(handlerSrc, /fetch\(\s*'\/api\/evolve\/backlog\/collect'/);
  assert.match(handlerSrc, /method:\s*'POST'/);
});
