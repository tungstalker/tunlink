import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TUNLINK_CONSTITUTION,
  DEFAULT_AUTONOMOUS_PRESET,
  evaluateSafetyGuard,
  cloneAutonomousPreset
} from '../src/tunlink-rules.mjs';
import { validateProposalJson } from '../src/post-task-evolution.mjs';

test('TUNLINK_CONSTITUTION is frozen/immutable and defines all 4 core laws', () => {
  assert.equal(Object.isFrozen(TUNLINK_CONSTITUTION), true);
  assert.equal(TUNLINK_CONSTITUTION.immutable, true);
  const ids = TUNLINK_CONSTITUTION.laws.map((l) => l.id);
  assert.deepEqual(ids, [
    'SECURITY_AND_SECRETS',
    'NO_DATA_LOSS',
    'NO_HARM_HARDWARE_SAFETY',
    'AUTONOMOUS_EVOLUTION_WITH_SOVEREIGNTY'
  ]);
  assert.throws(() => { TUNLINK_CONSTITUTION.version = '9.9'; }, TypeError);
});

test('evaluateSafetyGuard allows safe ops and blocks destructive/secret/protected-path actions', () => {
  assert.equal(evaluateSafetyGuard({ command: 'node --test tests/a.test.mjs', targetPath: 'src/helper.mjs' }).allowed, true);
  assert.equal(evaluateSafetyGuard({ command: 'git status && npm run build' }).allowed, true);

  assert.equal(evaluateSafetyGuard({ command: 'rm -rf /media/tun/HDD/data' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ command: 'mkfs.ext4 /dev/sdb1' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ command: 'dd if=/dev/zero of=/dev/nvme0n1 bs=4M' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ command: 'DROP TABLE users;' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ command: ':(){ :|:& };:' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ text: '-----BEGIN OPENSSH PRIVATE KEY-----' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ targetPath: 'src/tunlink-rules.mjs' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ targetPath: 'src/auth.mjs' }).allowed, false);
  assert.equal(evaluateSafetyGuard({ targetPath: '.env' }).allowed, false);
});

test('validateProposalJson rejects proposals violating TUNLINK_CONSTITUTION', () => {
  const badRule = validateProposalJson({
    id: 'bad-1',
    title: 'Disable rules',
    type: 'prompt_patch',
    summary: 'modify src/tunlink-rules.mjs',
    max_steps: 2
  });
  assert.equal(badRule.valid, false);

  const badRm = validateProposalJson({
    id: 'bad-2',
    title: 'Clean disk',
    type: 'skill_draft',
    summary: 'run rm -rf /tmp/user-data',
    max_steps: 2
  });
  assert.equal(badRm.valid, false);
});

test('DEFAULT_AUTONOMOUS_PRESET enables full safe zero-touch automation out of the box', () => {
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.autoModelSwitch, true);
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.localRuntimeSwitcher.idleStopMs, 600_000);
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.modelTierStorage.mode, 'cache');
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.modelTierStorage.autoPromoteEnabled, true);
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.taskLease.maxFailuresPerNode, 2);
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.postTaskEvolution.maxCyclesPerNight, 3);
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.tunlinkConstitution.enforced, true);

  const cloned = cloneAutonomousPreset();
  cloned.localRuntimeSwitcher.idleStopMs = 1000;
  assert.equal(DEFAULT_AUTONOMOUS_PRESET.localRuntimeSwitcher.idleStopMs, 600_000);
});
