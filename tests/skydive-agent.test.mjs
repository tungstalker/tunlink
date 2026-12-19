import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSkyDiveAction,
  assessSkyDiveActionRisk,
  SkyDiveAgentManager
} from '../src/skydive-agent.mjs';
import { handleTunLinkMcpRpc, STUDIO_TOOL_CATALOG } from '../src/studio-products.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

test('parseSkyDiveAction & assessSkyDiveActionRisk enforce safety guardrails', () => {
  const act = parseSkyDiveAction('```json\n{"thought":"click ok","action":"click","nx":0.25,"ny":0.75}\n```');
  assert.equal(act.action, 'click');
  assert.equal(act.nx, 0.25);
  assert.equal(act.ny, 0.75);

  // Destructive typing blocked
  const badType = assessSkyDiveActionRisk({ action: 'type', text: 'rm -rf /' }, { title: 'Terminal' });
  assert.equal(badType.blocked, true);

  // Sensitive hotkey requires approval
  const hotkey = assessSkyDiveActionRisk({ action: 'key', key: 'alt+f4' }, { title: 'Editor' });
  assert.equal(hotkey.requiresApproval, true);
  assert.equal(hotkey.blocked, false);

  // Payment/password window requires approval
  const payWin = assessSkyDiveActionRisk({ action: 'click', nx: 0.5, ny: 0.5 }, { title: 'Checkout - Payment Page' });
  assert.equal(payWin.requiresApproval, true);

  // CAPTCHA window blocked
  const capWin = assessSkyDiveActionRisk({ action: 'click', nx: 0.5, ny: 0.5 }, { title: 'reCAPTCHA Verification' });
  assert.equal(capWin.blocked, true);
});

test('SkyDiveAgentManager runs dry-run, live mock actions, mid-task interrupt, approval & emergency stop', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-skydive-'));
  try {
    const inputs = [];
    const mgr = new SkyDiveAgentManager({
      dataDir: tmpDir,
      osOps: {
        getActiveDesktopWindow: async () => ({ title: 'Desktop Workspace' }),
        listDesktopWindows: async () => [{ title: 'Desktop Workspace' }],
        captureScreenJpeg: async () => ({ buffer: Buffer.from('FAKE_JPEG'), width: 640, height: 360 }),
        sendRemoteInput: async (payload) => { inputs.push(payload); },
        focusDesktopWindow: async () => {},
        openUrlOnMachine: async () => {}
      }
    });

    // 1. Dry-run must NOT dispatch OS input
    const drySession = await mgr.startSession({
      goal: 'Click icon rồi xong',
      maxSteps: 3,
      dryRun: true,
      awaitCompletion: true,
      callAiFn: async ({ prompt }) => {
        if (prompt.includes('#1:')) return { reply: JSON.stringify({ action: 'done', summary: 'Done dry-run' }) };
        return { reply: JSON.stringify({ action: 'click', nx: 0.2, ny: 0.3 }) };
      }
    });
    assert.equal(drySession.status, 'done');
    assert.equal(inputs.length, 0);
    assert.equal(drySession.steps[0].status, 'dry-run');
    assert.ok(mgr.getLatestFrame(drySession.id)?.base64);

    // 2. Live with requireApproval + approveStep
    let calls = 0;
    const live = mgr.startSession({
      goal: 'Click once live',
      maxSteps: 2,
      dryRun: false,
      requireApproval: true,
      callAiFn: async () => {
        calls += 1;
        if (calls === 1) return { reply: JSON.stringify({ action: 'click', nx: 0.4, ny: 0.6 }) };
        return { reply: JSON.stringify({ action: 'done', summary: 'Clicked' }) };
      }
    });
    await new Promise((r) => setTimeout(r, 40));
    mgr.interruptSession(live.id, 'Sau khi click hãy dừng lại');
    mgr.approveStep(live.id, true);
    await new Promise((r) => setTimeout(r, 80));
    const after = mgr.getSession(live.id);
    assert.equal(after.status, 'done');
    assert.equal(inputs.length, 1);
    assert.equal(after.interruptQueue[0], 'Sau khi click hãy dừng lại');

    // 3. Emergency stop halts waiting session
    const waitSess = mgr.startSession({
      goal: 'Hold approval',
      maxSteps: 2,
      dryRun: false,
      requireApproval: true,
      callAiFn: async () => ({ reply: JSON.stringify({ action: 'click', nx: 0.1, ny: 0.1 }) })
    });
    await new Promise((r) => setTimeout(r, 40));
    const estop = mgr.emergencyStopAll();
    assert.ok(estop.stopped >= 1);
    assert.equal(mgr.getSession(waitSess.id).status, 'stopped');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SkyDive MCP tools, catalog entry, server routes & Products UI are wired', async () => {
  assert.ok(STUDIO_TOOL_CATALOG.some((t) => t.id === 'skydive'));
  const mockMgr = {
    getStatus: () => ({ ok: true, activeCount: 0, sessions: [] }),
    getSession: () => null,
    interruptSession: (id, instruction) => ({ id, interruptQueue: [instruction] }),
    emergencyStopAll: () => ({ ok: true, stopped: 1 })
  };
  const ctx = {
    skyDiveAgent: mockMgr,
    startSkyDive: ({ goal }) => ({ id: 'sky-test', status: 'running', goal })
  };

  const rStart = await handleTunLinkMcpRpc({
    body: { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'tunlink_skydive_start', arguments: { goal: 'Open app' } } },
    ctx
  });
  assert.equal(rStart.result.structuredContent.session.id, 'sky-test');

  const rStop = await handleTunLinkMcpRpc({
    body: { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'tunlink_skydive_stop', arguments: {} } },
    ctx
  });
  assert.equal(rStop.result.structuredContent.stopped, 1);

  const serverJs = fs.readFileSync(path.join(ROOT_DIR, 'src', 'server.mjs'), 'utf8');
  const prodHtml = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.html'), 'utf8');
  const prodJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'products.js'), 'utf8');
  assert.match(serverJs, /\/api\/studio\/skydive\/start/);
  assert.match(serverJs, /\/api\/studio\/skydive\/frame/);
  assert.match(prodHtml, /id="skydive-panel"/);
  assert.match(prodJs, /\/api\/studio\/skydive\/start/);
});
