import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('topology-flow.js includes resilient DOM element ID fallback selectors', () => {
  const filePath = path.resolve('public/topology-flow.js');
  const code = fs.readFileSync(filePath, 'utf8');
  assert.ok(code.includes('btn-topo-theme') || code.includes('topo-theme-btn'), 'topology-flow should reference theme buttons');
  assert.ok(code.includes('topo-stage'), 'topology-stage must be referenced');
});
