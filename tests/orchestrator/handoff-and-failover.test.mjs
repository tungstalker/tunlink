import { strict as assert } from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prepareSubtaskExecutionInput, buildInterAiHandoffBlock, isThirdPartyAuthError, isLocalCapableRosterNode, isCliOrShellFailoverEligible } from '../../src/orchestrator/handoff-and-failover.mjs';

describe('prepareSubtaskExecutionInput', () => {
  it('should handle shell engine correctly', () => {
    const sub = { engine: 'shell', command: 'echo test' };
    const result = prepareSubtaskExecutionInput(sub);
    assert.equal(result.isShell, true);
    assert.equal(result.command, 'echo test');
  });

  it('should handle non-shell engine with context', () => {
    const sub = { instruction: 'Test instruction' };
    const ctx = { workerProjectCtx: 'Project context', interAiBlock: 'AI block' };
    const result = prepareSubtaskExecutionInput(sub, ctx);
    assert.equal(result.isShell, false);
    assert.equal(result.instruction, 'Project context\n\nTest instruction\n\nAI block');
  });
});

describe('buildInterAiHandoffBlock', () => {
  it('should generate handoff block with completed upstream tasks', () => {
    const job = { instruction: 'User request', planSummary: 'Plan summary' };
    const sub = { id: 'sub1', title: 'Task 1', deps: ['sub2'], waveIndex: 2 };
    const subById = new Map([['sub2', { id: 'sub2', status: 'SUCCESS', output: 'Output' }]]);
    const roster = [{ nodeName: 'Node1', platform: 'pc', gpu: 'NVIDIA', vramGb: 8 }];
    const result = buildInterAiHandoffBlock(job, sub, subById, roster);
    assert.match(result, /=== BẢNG GIAO TIẾP SWARM/);
    assert.match(result, /User request/);
    assert.match(result, /Plan summary/);
    assert.match(result, /Node1/);
  });
});

describe('isThirdPartyAuthError', () => {
  it('should detect authentication errors', () => {
    assert.equal(isThirdPartyAuthError('Authentication failed'), true);
    assert.equal(isThirdPartyAuthError('Invalid API key'), true);
    assert.equal(isThirdPartyAuthError('Success'), false);
  });
});

describe('isLocalCapableRosterNode', () => {
  it('should identify capable nodes', () => {
    const capableNode = { online: true, ollamaAvailable: true, models: ['model1'] };
    const incapableNode = { online: false, deviceType: 'mobile' };
    assert.equal(isLocalCapableRosterNode(capableNode), true);
    assert.equal(isLocalCapableRosterNode(incapableNode), false);
  });
});

describe('isCliOrShellFailoverEligible', () => {
  it('should determine failover eligibility', () => {
    const eligible = { engine: 'claude', workerRes: { ok: false } };
    const notEligible = { engine: 'local-ai', workerRes: { ok: true } };
    assert.equal(isCliOrShellFailoverEligible(eligible.engine, eligible.workerRes), true);
    assert.equal(isCliOrShellFailoverEligible(notEligible.engine, notEligible.workerRes), false);
  });
});
