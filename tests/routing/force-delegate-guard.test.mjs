import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECT_MODE_ANTI_FABRICATION_RULE,
  FORCE_DELEGATE_COMMAND_RE,
  EXPLANATORY_QUESTION_RE,
  FAKE_EXECUTION_TRACE_RE,
  hasSimulatedSystemTable,
  resolveTargetNodeFromPrompt,
  deriveDeterministicShellCommand,
  evaluateForceDelegateGuard,
  countExecutedSubtasks,
  hasSimulatedCheckStatusTable,
  detectSimulatedCommandReport
} from '../../src/routing/force-delegate-guard.mjs';

test('force-delegate-guard: constants and rules are defined', () => {
  assert.ok(typeof DIRECT_MODE_ANTI_FABRICATION_RULE === 'string');
  assert.ok(FORCE_DELEGATE_COMMAND_RE instanceof RegExp);
  assert.ok(EXPLANATORY_QUESTION_RE instanceof RegExp);
  assert.ok(FAKE_EXECUTION_TRACE_RE instanceof RegExp);
});

test('hasSimulatedSystemTable: detects fake disk and gpu tables', () => {
  const fakeDisk = `| Filesystem | Size | Used | Avail | Use% | Mounted on |
| --- | --- | --- | --- | --- | --- |
| /dev/sda1 | 50G | 20G | 30G | 42% | / |`;
  assert.strictEqual(hasSimulatedSystemTable(fakeDisk), true);

  const normalTable = `| Feature | Status |
| --- | --- |
| Auth | OK |`;
  assert.strictEqual(hasSimulatedSystemTable(normalTable), false);
});

test('resolveTargetNodeFromPrompt: handles roster selection and fallbacks', () => {
  const roster = [
    { nodeId: 'node-1', nodeName: 'MacBook', platform: 'darwin', online: true },
    { nodeId: 'node-2', nodeName: 'LinuxBox', platform: 'linux', online: true }
  ];

  const resolvedMac = resolveTargetNodeFromPrompt('kiểm tra trên MacBook', roster);
  assert.equal(resolvedMac?.nodeId, 'node-1');

  const resolvedDefault = resolveTargetNodeFromPrompt('kiểm tra ổ đĩa', roster);
  assert.ok(resolvedDefault);
});

test('deriveDeterministicShellCommand: generates correct commands', () => {
  const cmdDf = deriveDeterministicShellCommand('kiểm tra df -h');
  assert.ok(cmdDf.includes('df -h'));

  const cmdGpu = deriveDeterministicShellCommand('kiểm tra gpu');
  assert.ok(typeof cmdGpu === 'string' && cmdGpu.length > 0);
});

test('evaluateForceDelegateGuard: evaluates prompt and suggests subtasks', () => {
  const roster = [{ nodeId: 'n1', nodeName: 'Host1', platform: 'linux', online: true, isSelf: true }];
  const res = evaluateForceDelegateGuard('kiểm tra dung lượng ổ đĩa', { roster });
  assert.equal(res.forceDelegate, true);
  assert.ok(Array.isArray(res.suggestedSubtasks));
  assert.equal(res.suggestedSubtasks.length, 1);
  assert.equal(res.suggestedSubtasks[0].engine, 'shell');
});

test('countExecutedSubtasks: counts completed subtasks accurately', () => {
  const subtasks = [
    { status: 'pending' },
    { status: 'success', commandOutputs: ['ok'] },
    { status: 'completed', durationMs: 150 },
    { status: 'skipped' },
    null
  ];
  assert.equal(countExecutedSubtasks(subtasks), 2);
  assert.equal(countExecutedSubtasks(null), 0);
});

test('hasSimulatedCheckStatusTable: detects simulated status tables', () => {
  const text = `Kết quả kiểm tra cụm:
| Máy | Trạng thái |
| --- | --- |
| Node1 | Online |
| Node2 | Offline |`;
  assert.strictEqual(hasSimulatedCheckStatusTable(text), true);
  assert.strictEqual(hasSimulatedCheckStatusTable('random text'), false);
});

test('detectSimulatedCommandReport: detects fake command outputs and traces', () => {
  const traceText = 'Step 1/2 -> shell';
  assert.strictEqual(detectSimulatedCommandReport(traceText), true);
  assert.strictEqual(detectSimulatedCommandReport(''), false);
});
