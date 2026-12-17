import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// STATIC ASSERTIONS ONLY — không chạy DOM handler, không eval/Function constructor.
const APP_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'app.js');
const src = readFileSync(APP_PATH, 'utf8');

function sliceBetween(startMarker, endMarker, label) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `[${label}] không tìm thấy đoạn bắt đầu: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `[${label}] không tìm thấy đoạn kết thúc: ${endMarker}`);
  return src.slice(start, end);
}

const peerFormSeg = sliceBetween(
  "document.getElementById('peer-form').addEventListener('submit'",
  '// Wake-on-LAN, System Control & Remote Desktop',
  'peer-form submit'
);
const wakePeerSeg = sliceBetween(
  'window.wakePeer = async function',
  'window.editPeerMac = async function',
  'wakePeer'
);
const editMacSeg = sliceBetween(
  'window.editPeerMac = async function',
  'window.focusControlNode = function',
  'editPeerMac'
);

test('helper safeReadJson vẫn tồn tại trong public/app.js', () => {
  assert.match(src, /async function safeReadJson\(res\)/);
});

test('peer-form submit: safeReadJson + try/catch + guard !data.peer', () => {
  assert.match(peerFormSeg, /await safeReadJson\(res\)/);
  assert.doesNotMatch(peerFormSeg, /await\s+res\.json\(\)/);
  assert.match(peerFormSeg, /try\s*\{/);
  assert.match(peerFormSeg, /catch\s*\(err\)/);
  assert.match(peerFormSeg, /if\s*\(!res\.ok \|\| !data \|\| !data\.peer\)/);
  assert.match(peerFormSeg, /data\?\.error/);
  assert.match(peerFormSeg, /err\?\.message/);
  assert.match(peerFormSeg, /Không tìm thấy máy/);
});

test('wakePeer: safeReadJson cho res và retryRes + try/catch + optional chaining', () => {
  assert.match(wakePeerSeg, /await safeReadJson\(res\)/);
  assert.match(wakePeerSeg, /await safeReadJson\(retryRes\)/);
  assert.doesNotMatch(wakePeerSeg, /await\s+res\.json\(\)/);
  assert.doesNotMatch(wakePeerSeg, /await\s+retryRes\.json\(\)/);
  assert.match(wakePeerSeg, /try\s*\{/);
  assert.match(wakePeerSeg, /catch\s*\(err\)/);
  assert.match(wakePeerSeg, /if\s*\(res\.ok && data\)/);
  assert.match(wakePeerSeg, /if\s*\(!retryRes\.ok \|\| !retryData\)/);
  assert.match(wakePeerSeg, /retryData\?\.error/);
  assert.match(wakePeerSeg, /data\?\.error/);
  assert.match(wakePeerSeg, /err\?\.message/);
  assert.match(wakePeerSeg, /Không gửi được gói Wake-on-LAN\./);
});

test('editPeerMac: safeReadJson + try/catch + guard !data', () => {
  assert.match(editMacSeg, /await safeReadJson\(res\)/);
  assert.doesNotMatch(editMacSeg, /await\s+res\.json\(\)/);
  assert.match(editMacSeg, /try\s*\{/);
  assert.match(editMacSeg, /catch\s*\(err\)/);
  assert.match(editMacSeg, /if\s*\(!res\.ok \|\| !data\)/);
  assert.match(editMacSeg, /data\?\.error/);
  assert.match(editMacSeg, /err\?\.message/);
  assert.match(editMacSeg, /Không lưu được MAC/);
});

test('không còn .json() trần trong 3 đoạn Peer Probe / Wake-on-LAN / Edit MAC', () => {
  const segments = [
    ['peer-form submit', peerFormSeg],
    ['wakePeer', wakePeerSeg],
    ['editPeerMac', editMacSeg]
  ];
  for (const [label, seg] of segments) {
    assert.doesNotMatch(seg, /await\s+(res|retryRes)\.json\(\)/, `[${label}] vẫn còn gọi .json() trần`);
  }
});
