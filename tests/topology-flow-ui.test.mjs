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

test('topology-flow.css drives directional 60fps wire pulse animation with period 44', () => {
  const css = fs.readFileSync(path.resolve('public/topology-flow.css'), 'utf8');
  assert.match(css, /\.topo-edge-pulse\s*\{[^}]*stroke-dasharray:\s*18\s+26/s);
  assert.match(css, /\.topo-edge-pulse\s*\{[^}]*animation:\s*topoDashOutbound\s+[\d.]+s\s+linear\s+infinite/s);
  assert.match(css, /\[data-direction="inbound"\]\s+\.topo-edge-pulse\s*\{[^}]*animation-name:\s*topoDashInbound/s);
  assert.match(css, /@keyframes\s+topoDashOutbound\s*\{[\s\S]*?stroke-dashoffset:\s*44[\s\S]*?\}\s*\}/);
  assert.match(css, /@keyframes\s+topoDashInbound\s*\{[\s\S]*?stroke-dashoffset:\s*44[\s\S]*?\}\s*\}/);
});
