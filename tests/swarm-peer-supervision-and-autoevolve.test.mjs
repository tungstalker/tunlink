import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  migrateLegacySelfEvolveSettings,
  selectHealthyFailoverPeersForRequeue
} from '../src/evolution/index.mjs';
import { SelfEvolveManager } from '../src/self-evolve.mjs';
import { TaskLeaseManager } from '../src/task-lease-manager.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('Autonomous Self-Evolve defaults & legacy migration', () => {
  it('upgrades legacy unconfigured review/disabled state to autoFixEnabled=true canary', () => {
    const out = migrateLegacySelfEvolveSettings(
      { autoCaptureErrors: true, autoFixEnabled: false, mode: 'review' },
      { autoFixEnabled: true, mode: 'canary' }
    );
    assert.equal(out.autoFixEnabled, true);
    assert.equal(out.autoPublishOnPass, true);
    assert.equal(out.autoBumpVersion, true);
    assert.equal(out.mode, 'canary');
  });

  it('strictly preserves explicit userConfigured=true choices', () => {
    const out = migrateLegacySelfEvolveSettings(
      { userConfigured: true, autoFixEnabled: false, mode: 'review' },
      { autoFixEnabled: true, mode: 'canary' }
    );
    assert.equal(out.autoFixEnabled, false);
    assert.equal(out.mode, 'review');
  });

  it('SelfEvolveManager defaults to autoFixEnabled=true, mode=canary and stamps userConfigured', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-evolve-def-'));
    try {
      const mgr = new SelfEvolveManager({ dataDir: tmp, getConfig: () => ({ nodeId: 'node-self' }) });
      assert.equal(mgr.state.settings.autoFixEnabled, true);
      assert.equal(mgr.state.settings.mode, 'canary');
      mgr.updateSettings({ autoFixEnabled: false, mode: 'review' });
      assert.equal(mgr.state.settings.userConfigured, true);

      const reloaded = new SelfEvolveManager({ dataDir: tmp, getConfig: () => ({ nodeId: 'node-self' }) });
      assert.equal(reloaded.state.settings.autoFixEnabled, false);
      assert.equal(reloaded.state.settings.mode, 'review');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Zero-lost-task lease failover & peer supervision', () => {
  it('selectHealthyFailoverPeersForRequeue skips crashed node and keeps macOS Splash + Linux Ollama peers', () => {
    const nodes = [
      { nodeId: 'node-dead', online: true, ollama: { available: true } },
      { nodeId: 'node-mac', online: true, splashAvailable: true, platform: 'darwin' },
      { nodeId: 'node-gpu', online: true, ollama: { available: true } },
      { nodeId: 'node-offline', online: false, ollama: { available: true } }
    ];
    const picked = selectHealthyFailoverPeersForRequeue(nodes, 'node-dead');
    assert.deepEqual(picked.map((n) => n.nodeId), ['node-mac', 'node-gpu']);

    const fallback = selectHealthyFailoverPeersForRequeue(
      [{ nodeId: 'node-self', isSelf: true, online: true }],
      'node-self'
    );
    assert.deepEqual(fallback.map((n) => n.nodeId), ['node-self']);
  });

  it('TaskLeaseManager invokes onTaskRequeued with resumeCheckpoint on handleNodeDisconnected', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-lease-requeue-'));
    let requeuedInfo = null;
    try {
      const tlm = new TaskLeaseManager({
        dataDir: tmp,
        config: { leaseTtlMs: 25000, maxAttempts: 3 },
        onTaskRequeued: (task, info) => {
          requeuedInfo = { taskId: task.taskId, ...info };
        }
      });
      const created = tlm.createTask({ instruction: 'Swarm job', maxAttempts: 3 });
      const taskId = created.task.taskId;
      const lease = tlm.acquireLease(taskId, 'node-worker-a');
      tlm.saveCheckpoint(taskId, lease.attemptId, { step_index: 2, output: 'halfway' });
      tlm.handleNodeDisconnected('node-worker-a', 'WS_DISCONNECTED');

      assert.ok(requeuedInfo, 'Expected onTaskRequeued to be invoked');
      assert.equal(requeuedInfo.taskId, taskId);
      assert.equal(requeuedInfo.previousNodeId, 'node-worker-a');
      assert.equal(requeuedInfo.resumeCheckpoint?.step_index, 2);
      tlm.stopSweeper();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('static wiring in src/server.mjs covers onTaskRequeued, includeHubSiblings, and darwin probe', () => {
    const srv = fs.readFileSync(path.join(ROOT, 'src', 'server.mjs'), 'utf8');
    assert.ok(srv.includes('onTaskRequeued:'));
    assert.ok(srv.includes('selectHealthyFailoverPeersForRequeue'));
    assert.ok(srv.includes("h?.platform !== 'darwin'"));
    assert.ok(srv.includes("process.platform === 'darwin'"));
  });
});
