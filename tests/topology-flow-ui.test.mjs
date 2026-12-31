import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('topology-flow.js includes resilient DOM element ID fallback selectors', () => {
  const filePath = path.resolve('public/topology-flow.js');
  const code = fs.readFileSync(filePath, 'utf8');
  assert.ok(code.includes('btn-topo-theme') || code.includes('topo-theme-btn'), 'topology-flow should reference theme buttons');
  assert.ok(code.includes('topo-stage'), 'topology-stage must be referenced');
});

test('topology-flow.js defines isStageVisible and passes syntax check', () => {
  const filePath = path.resolve('public/topology-flow.js');
  const code = fs.readFileSync(filePath, 'utf8');
  assert.match(code, /function\s+isStageVisible\s*\(/, 'isStageVisible must be defined');
  execFileSync(process.execPath, ['--check', filePath]);
});

test('orchestrator-brain-picker.js has no undefined opt.appendChild and passes syntax check', () => {
  const filePath = path.resolve('public/orchestrator-brain-picker.js');
  const code = fs.readFileSync(filePath, 'utf8');
  assert.equal(/\bopt\.appendChild\s*\(/.test(code), false, 'must use pop.appendChild instead of undefined opt.appendChild');
  execFileSync(process.execPath, ['--check', filePath]);
});
