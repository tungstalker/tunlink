import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_SRC = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');

test('Section 2 auth gate allows all 6 previously-missing Menu/Agent routes and /api/feedback/* subpaths', () => {
  const gateStart = SERVER_SRC.indexOf('// 2. AUTHENTICATED WEB PORTAL & ORCHESTRATOR ENDPOINTS');
  assert.ok(gateStart > 0, 'Section 2 comment anchor missing');
  const gateEnd = SERVER_SRC.indexOf('getWebAuthContext(req, pathname)', gateStart);
  assert.ok(gateEnd > gateStart, 'Section 2 getWebAuthContext anchor missing');
  const gateBlock = SERVER_SRC.slice(gateStart, gateEnd);

  const requiredExact = [
    '/api/feedback/export',
    '/api/auth-assist',
    '/api/browser-agent',
    '/api/desktop-agent',
    '/api/cli-autopilot',
    '/api/ai-control/auto-model-switch'
  ];
  for (const route of requiredExact) {
    assert.ok(gateBlock.includes(`'${route}'`), `Missing exact route in Section 2 gate: ${route}`);
    assert.ok(SERVER_SRC.includes(`pathname === '${route}'`), `Handler missing in server.mjs: ${route}`);
  }

  assert.ok(
    gateBlock.includes("pathname.startsWith('/api/feedback/')"),
    'Missing /api/feedback/ prefix in Section 2 gate for DELETE /api/feedback/:id'
  );
  assert.ok(SERVER_SRC.includes("req.method === 'DELETE' && pathname.startsWith('/api/feedback/')"));
});
