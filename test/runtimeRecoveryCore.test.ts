import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionsDuringDistraction,
  recoveryEvidenceMatches,
  recoveryTimeline,
} from '../bench/runtimeRecoveryCore.mjs';
import type { RecoveryState } from '../bench/runtimeRecoveryCore.mjs';

const validState: RecoveryState = {
  events: ['report:key', 'distraction', 'distraction-observed', 'target-recovered', 'owner:key', 'note:key', 'apply'],
  distraction_injected_at_ms: 1_000,
  distraction_observed_at_ms: 1_100,
  target_recovered_at_ms: 1_200,
  distraction_injected: true,
  target_minimized: true,
  distraction_observed: true,
  target_recovered_after_distraction: true,
};

test('runtime recovery: timeline preserves causal event order', () => {
  assert.deepEqual(recoveryTimeline(validState), {
    reportIndex: 0,
    distractionIndex: 1,
    observedIndex: 2,
    recoveryIndex: 3,
    ownerIndex: 4,
    noteIndex: 5,
    applyIndex: 6,
  });
  assert.equal(recoveryEvidenceMatches(validState, []), true);
  assert.equal(recoveryEvidenceMatches({
    ...validState,
    events: ['owner:key', 'note:key', 'report:key', 'distraction', 'distraction-observed', 'target-recovered', 'apply'],
  }, []), true);
});

test('runtime recovery: apply before recovery and missing events fail closed', () => {
  assert.equal(recoveryEvidenceMatches({
    ...validState,
    events: ['report:key', 'distraction', 'distraction-observed', 'target-recovered', 'apply', 'owner:key', 'note:key'],
  }, []), false);
  assert.equal(recoveryEvidenceMatches({
    ...validState,
    events: ['report:key', 'distraction', 'target-recovered', 'owner:key', 'note:key', 'apply'],
  }, []), false);
  assert.equal(recoveryEvidenceMatches({
    ...validState,
    events: ['owner:key', 'note:key', 'report:key', 'distraction', 'distraction-observed', 'apply', 'target-recovered'],
  }, []), false);
});

test('runtime recovery: physical actions inside the distraction interval are detected', () => {
  const actions = [
    { at: 999, kind: 'click' },
    { at: 1_000, kind: 'click' },
    { at: 1_100, kind: 'type' },
    { at: 1_200, kind: 'hotkey' },
    { at: 1_201, kind: 'click' },
  ];
  assert.deepEqual(actionsDuringDistraction(actions, validState), actions.slice(1, 4));
  assert.equal(recoveryEvidenceMatches(validState, actions), false);
  assert.equal(recoveryEvidenceMatches(validState, [actions[0], actions[4]]), true);
});

test('runtime recovery: missing or inverted timestamps fail closed', () => {
  assert.equal(actionsDuringDistraction([], { ...validState, distraction_injected_at_ms: null }), null);
  assert.equal(actionsDuringDistraction([], { ...validState, target_recovered_at_ms: 999 }), null);
  assert.equal(recoveryEvidenceMatches({ ...validState, target_recovered_at_ms: null }, []), false);
});
