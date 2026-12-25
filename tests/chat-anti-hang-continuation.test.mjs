import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectTruncatedReply,
  stitchContinuationText,
  SwarmOrchestrator
} from '../src/swarm.mjs';

test('detectTruncatedReply catches length limit, unclosed code fence, and trailing connectors', () => {
  assert.equal(detectTruncatedReply('Done cleanly.', { doneReason: 'stop' }), false);
  assert.equal(detectTruncatedReply('Halfway output', { doneReason: 'length' }), true);
  assert.equal(detectTruncatedReply('```js\nconst a = 1;\n', {}), true);
  assert.equal(detectTruncatedReply('```js\nconst a = 1;\n```\nOK', {}), false);
  assert.equal(detectTruncatedReply('Bước tiếp theo:\n- ', {}), true);
});

test('stitchContinuationText merges seamlessly and removes overlap', () => {
  const base = 'const x = 1;\nconst y = 2;\nconsole.log(x + y);';
  const extra = 'console.log(x + y);\nreturn x + y;';
  const out = stitchContinuationText(base, extra);
  assert.equal(out, 'const x = 1;\nconst y = 2;\nconsole.log(x + y);\nreturn x + y;');
});

test('reapStaleJobs protects actively heartbeating long job and reaps idle stalled job', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-reap-'));
  try {
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    const oldStart = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const freshBeat = new Date(Date.now() - 10 * 1000).toISOString();
    const staleBeat = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    sw.jobs = [
      { id: 'active-job', status: 'running', startedAt: oldStart, lastActivityAt: freshBeat },
      { id: 'stalled-job', status: 'running', startedAt: oldStart, lastActivityAt: staleBeat }
    ];
    sw.activeJobIds.add('active-job');
    sw.activeJobIds.add('stalled-job');

    const reaped = sw.reapStaleJobs(20 * 60 * 1000, { inactivityMs: 5 * 60 * 1000 });
    assert.equal(reaped, 1);
    assert.equal(sw.jobs.find((j) => j.id === 'active-job').status, 'running');
    assert.equal(sw.jobs.find((j) => j.id === 'stalled-job').status, 'error');
    assert.equal(sw.jobs.find((j) => j.id === 'stalled-job').resumable, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('callNodeAi auto-continues truncated replies and resumeInterruptedJob preserves checkpoints', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-cont-'));
  try {
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    let calls = 0;
    sw._callNodeAiCore = async () => {
      calls += 1;
      if (calls === 1) return { reply: '```js\nfunction add(a, b) {', doneReason: 'length', nodeName: 'N1' };
      return { reply: ' return a + b; }\n```', doneReason: 'stop', nodeName: 'N1' };
    };
    const res = await sw.callNodeAi({ targetNodeId: 'n1', engine: 'local-ai', prompt: 'write add' });
    assert.equal(calls, 2);
    assert.equal(res.autoContinuations, 1);
    assert.match(res.reply, /function add\(a, b\)/);
    assert.match(res.reply, /```$/);

    sw.jobs = [{
      id: 'job-int-1',
      status: 'error',
      instruction: 'Build module',
      conversationId: 'c1',
      subtasks: [
        { id: 's1', title: 'Step 1', status: 'done', output: 'Created foo.mjs' },
        { id: 's2', title: 'Step 2', status: 'error', error: 'timeout' }
      ]
    }];
    const resumed = await sw.resumeInterruptedJob('job-int-1');
    assert.equal(resumed.ok, true);
    assert.equal(resumed.completedCount, 1);
    assert.equal(resumed.pendingCount, 1);
    assert.match(resumed.resumeInstruction, /KHÔNG làm lại/);
    assert.match(resumed.resumeInstruction, /Step 2/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('public/chat.js renders stalled heartbeat warning and resume button after 60s inactivity', () => {
  const src = fs.readFileSync(new URL('../public/chat.js', import.meta.url), 'utf8');
  assert.match(src, /isStalled\s*=\s*activeRun\s*&&\s*idleSec\s*>=\s*60/);
  assert.match(src, /resumeChatJob/);
  assert.match(src, /chưa có nhịp mới/);
});

test('_reconcileInterruptedJobs flags resumable jobs and autoResumeInterruptedJobs resumes once', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-restart-'));
  try {
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    sw.jobs = [{
      id: 'job-rst-1',
      status: 'running',
      conversationId: 'conv-1',
      instruction: 'Finish task',
      subtasks: [
        { id: 's1', title: 'Part 1', status: 'done', output: 'ok' },
        { id: 's2', title: 'Part 2', status: 'running' }
      ]
    }];
    sw._reconcileInterruptedJobs();
    assert.equal(sw.jobs[0].status, 'error');
    assert.equal(sw.jobs[0].interruptedByRestart, true);
    assert.equal(sw.jobs[0].resumable, true);
    const list = sw.getResumableJobs('conv-1');
    assert.equal(list.length, 1);
    assert.equal(list[0].completedSteps, 1);
    assert.equal(list[0].totalSteps, 2);

    const autoRes = await sw.autoResumeInterruptedJobs({ maxCount: 2 });
    assert.equal(autoRes.count, 1);
    assert.equal(autoRes.resumed[0].ok, true);
    assert.equal(sw.getResumableJobs('conv-1').length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('chat.html and chat.js wire resumable interrupted jobs banner', () => {
  const html = fs.readFileSync(new URL('../public/chat.html', import.meta.url), 'utf8');
  assert.match(html, /id="chat-resumable-banner"/);
  const js = fs.readFileSync(new URL('../public/chat.js', import.meta.url), 'utf8');
  assert.match(js, /window\.refreshResumableBanner/);
  assert.match(js, /\/api\/chat\/resumable/);
});

test('Swarm drain mode checkpoints active jobs cleanly for seamless restart-resume', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-drain-'));
  try {
    const sw = new SwarmOrchestrator({
      jobsFile: path.join(tmp, 'jobs.json'),
      getConfig: () => ({ nodeId: 'n1', nodeName: 'N1' })
    });
    sw.jobs = [{ id: 'job-dr-1', status: 'running', conversationId: 'c1', instruction: 'Deploy update', subtasks: [] }];
    const st = sw.setDrainMode(true, { reason: 'rolling-update' });
    assert.equal(st.draining, true);
    assert.equal(st.activeJobs, 1);
    assert.equal(sw.jobs[0].resumable, true);
    assert.equal(sw.jobs[0].interruptedByRestart, true);
    assert.ok(sw.jobs[0].lastCheckpointAt);
    const cleared = sw.setDrainMode(false);
    assert.equal(cleared.draining, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
