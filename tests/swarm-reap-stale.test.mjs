import assert from 'node:assert/strict';
import test from 'node:test';
import { SwarmOrchestrator } from '../src/swarm.mjs';

function makeSwarmStub(jobs = []) {
  const swarm = Object.create(SwarmOrchestrator.prototype);
  swarm.jobs = jobs;
  swarm.activeJobIds = new Set(jobs.map((j) => j.id));
  swarm.cancelledJobs = new Set();
  swarm._jobAbortControllers = new Map();
  swarm.saveJobs = () => {};
  swarm._setWorkflowStage = () => {};
  swarm.updateChatByJobId = () => {};
  swarm.onJobFinished = () => {};
  return swarm;
}

test('reapStaleJobs does not reap active job idle for 4 minutes with default options', () => {
  const fourMinAgo = new Date(Date.now() - 4 * 60 * 1000).toISOString();
  const job = {
    id: 'job-idle-4m',
    status: 'running',
    startedAt: fourMinAgo,
    lastActivityAt: fourMinAgo,
    progressSteps: []
  };
  const swarm = makeSwarmStub([job]);

  const reaped = swarm.reapStaleJobs();
  assert.equal(reaped, 0);
  assert.equal(job.status, 'running');
  assert.equal(job.error, undefined);
  assert.equal(swarm.activeJobIds.has(job.id), true);
});

test('reapStaleJobs reaps active job idle for > 10 minutes with expected error', () => {
  const elevenMinAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
  const job = {
    id: 'job-idle-11m',
    status: 'running',
    startedAt: elevenMinAgo,
    lastActivityAt: elevenMinAgo,
    progressSteps: []
  };
  const swarm = makeSwarmStub([job]);

  const reaped = swarm.reapStaleJobs();
  assert.equal(reaped, 1);
  assert.equal(job.status, 'error');
  assert.equal(job.error, 'Bị treo không có tín hiệu hoạt động mới (auto-reaped)');
  assert.equal(swarm.activeJobIds.has(job.id), false);
});

test('touchJobActivity refreshes lastActivityAt and prevents reaping', () => {
  const elevenMinAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
  const job = {
    id: 'job-touched',
    status: 'running',
    startedAt: elevenMinAgo,
    lastActivityAt: elevenMinAgo,
    progressSteps: []
  };
  const swarm = makeSwarmStub([job]);

  swarm.touchJobActivity(job);
  const reaped = swarm.reapStaleJobs();
  assert.equal(reaped, 0);
  assert.equal(job.status, 'running');
  assert.ok(new Date(job.lastActivityAt).getTime() > Date.now() - 5000);
});
