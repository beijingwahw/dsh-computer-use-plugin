import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildBehaviorNarrative } = require('../dist/autonomy/behaviorNarrative.js');
const { proposeFailureCurriculum } = require('../dist/autonomy/failureCurriculum.js');

function narrative(offset = 0) {
  const action = {
    kind: 'click', target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'fixture', expectedEffect: 'changed', utility: 0.7, riskTier: 'benign',
    payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
  };
  return buildBehaviorNarrative({
    phase: 'aborted', steps: 2, durationMs: 20,
    trajectory: [
      { stepIndex: 0, action, outcome: 'no_effect', snapshotDhash: 'a'.repeat(64), at: 100 + offset, physicalDispatches: 1, note: 'TOP-SECRET' },
      { stepIndex: 1, action: { ...action, kind: 'type' }, outcome: 'error', snapshotDhash: 'b'.repeat(64), at: 101 + offset, physicalDispatches: 1 },
    ],
    summary: 'SECRET-SUMMARY', escalated: false,
  }, { goal: 'SECRET-GOAL', finalState: { status: 'fail' } });
}

test('dist failure curriculum: public API is deterministic, split-bound, and secret-safe', () => {
  const sources = Array.from({ length: 8 }, (_, index) => ({ narrative: narrative(index) }));
  const left = proposeFailureCurriculum({ sources, seed: 'dist-seed', validationRatio: 0.25, maxTasks: 16 });
  const right = proposeFailureCurriculum({ sources, seed: 'dist-seed', validationRatio: 0.25, maxTasks: 16 });
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.ok(left.tasks.length > 0);
  assert.ok(left.split.train + left.split.validation === left.tasks.length);
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(left), /TOP-SECRET|APR-SECRET|SECRET-GOAL|SECRET-SUMMARY/);
});

test('dist failure curriculum: malformed and duplicate sources fail closed', () => {
  const value = narrative();
  assert.equal(proposeFailureCurriculum({ sources: [], seed: 's' }), null);
  assert.equal(proposeFailureCurriculum({ sources: [{ narrative: value }, { narrative: value }], seed: 's' }), null);
  assert.equal(proposeFailureCurriculum({ sources: [{ narrative: { ...value, goal: 'tampered' } }], seed: 's' }), null);
  assert.equal(proposeFailureCurriculum({ sources: [{ narrative: value }], seed: 's', validationRatio: 0.01 }), null);
});
