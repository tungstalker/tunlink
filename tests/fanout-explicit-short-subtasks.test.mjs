import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFanOutSubtasks } from '../src/swarm-stability-guards.mjs';

describe('normalizeFanOutSubtasks explicit short subtasks guard', () => {
  it('keeps short explicit prompts when callerExplicit is true', () => {
    const res = normalizeFanOutSubtasks(
      [
        { id: 's1', prompt: 'short task' },
        { id: 's2', prompt: 'deep task' }
      ],
      '',
      { minRealChars: 40, callerExplicit: true }
    );
    assert.equal(res.reason, 'fan-out');
    assert.equal(res.collapsedToSingle, false);
    assert.equal(res.plan.length, 2);
    assert.equal(res.plan[0].prompt, 'short task');
    assert.equal(res.plan[1].prompt, 'deep task');
  });

  it('still rejects bare identifiers and single-line headings even when callerExplicit is true', () => {
    const res = normalizeFanOutSubtasks(
      [
        { id: 's1', prompt: 'node-alpha-01' },
        { id: 's2', prompt: '### Section A' }
      ],
      '',
      { minRealChars: 40, callerExplicit: true }
    );
    assert.equal(res.plan.length, 0);
    assert.equal(res.reason, 'empty');
  });

  it('rejects short auto-decomposed prompts unless item.allowShort is true', () => {
    const res = normalizeFanOutSubtasks(
      [
        { id: 's1', prompt: 'short auto task' },
        { id: 's2', prompt: 'short allowed task', allowShort: true }
      ],
      '',
      { minRealChars: 40, callerExplicit: false }
    );
    assert.equal(res.plan.length, 1);
    assert.equal(res.plan[0].prompt, 'short allowed task');
  });
});
