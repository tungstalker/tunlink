import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const APP_URL = new URL('../public/app.js', import.meta.url);
const src = readFileSync(APP_URL, 'utf8');

const START = "container.querySelectorAll('.cli-drag-tag').forEach((tag) => {";
const END = "function bindCardDragReorder(container, kind) {";

function cliOrderDragBlock() {
  const start = src.indexOf(START);
  assert.ok(start >= 0, 'START marker not found in public/app.js');
  let end = src.indexOf(END, start);
  if (end < 0) end = src.length;
  assert.ok(end > start, 'END marker must come after START marker');
  return src.slice(start, end);
}

test('cli order drag-drop guard wraps reorder fetch in try/catch', () => {
  const block = cliOrderDragBlock();
  assert.ok(block.includes('try {'), 'expected try { in cli order drag-drop handler');
  assert.ok(block.includes('catch (err)'), 'expected catch (err) in cli order drag-drop handler');
});

test('cli order drag-drop guard parses error body via safeReadJson', () => {
  const block = cliOrderDragBlock();
  assert.ok(block.includes('safeReadJson(res)'), 'expected safeReadJson(res) call');
  assert.ok(block.includes('out?.error'), 'expected out?.error fallback in error toast');
  assert.ok(block.includes('HTTP ${res.status}'), 'expected HTTP ${res.status} fallback in error toast');
});

test('cli order drag-drop guard reports network failure message', () => {
  const block = cliOrderDragBlock();
  assert.ok(block.includes('err?.message'), 'expected err?.message in catch branch');
});

test('cli order drag-drop guard still posts reorder payload', () => {
  const block = cliOrderDragBlock();
  assert.ok(block.includes("'/api/ai-pool/reorder'"), 'expected reorder endpoint call');
  assert.ok(block.includes("kind: 'cliOrder'"), 'expected cliOrder kind in payload');
});
