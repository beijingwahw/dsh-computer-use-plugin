import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function click(label = 'Save'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'click',
    expectedEffect: 'saved',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function step(index: number, outcome: StepRecord['outcome'], dhash: string | null, physicalDispatches?: number): StepRecord {
  return {
    stepIndex: index,
    action: click(index === 1 ? 'Submit' : 'Save'),
    outcome,
    snapshotDhash: dhash,
    at: 1_000 + index,
    ...(physicalDispatches !== undefined ? { physicalDispatches } : {}),
  };
}

function result(trajectory: StepRecord[]): PilotResult {
  return {
    phase: 'aborted',
    steps: trajectory.length,
    durationMs: 500,
    trajectory,
    summary: '终局 aborted',
    escalated: false,
  };
}

test('behavior narrative: compresses actions and distinguishes observed change from unsupported progress', () => {
  const narrative = buildBehaviorNarrative(result([
    step(0, 'progress', 'a'.repeat(64), 1),
    step(1, 'progress', 'b'.repeat(64), 1),
    step(2, 'progress', 'b'.repeat(64), 1),
    step(3, 'no_effect', 'b'.repeat(64), 1),
  ]), { goal: 'save report' })!;
  assert.equal(narrative.goal, 'save report');
  assert.equal(narrative.steps, 4);
  assert.deepEqual(narrative.actions.map(action => action.effect), [
    'reported-progress-unverified',
    'observed-change',
    'reported-progress-no-frame-change',
    'no-change',
  ]);
  assert.equal(narrative.failures.length, 2);
  assert.equal(narrative.finalState.status, null);
  assert.match(narrative.digest, /^[0-9a-f]{64}$/);
});

test('behavior narrative: typed text, payloads, notes, and approval tokens are never retained', () => {
  const secret: PolicyAction = {
    ...click('Password'),
    kind: 'type',
    payload: { text: 'TOP-SECRET-VALUE', approval_token: 'APR-SECRET-TOKEN' },
  };
  const trajectory: StepRecord[] = [{
    stepIndex: 0,
    action: secret,
    outcome: 'progress',
    snapshotDhash: 'a'.repeat(64),
    at: 1,
    note: 'TOP-SECRET-VALUE APR-SECRET-TOKEN',
    physicalDispatches: 1,
  }];
  const narrative = buildBehaviorNarrative(result(trajectory))!;
  const serialized = JSON.stringify(narrative);
  assert.doesNotMatch(serialized, /TOP-SECRET-VALUE|APR-SECRET-TOKEN/);
  assert.equal(narrative.actions[0]?.kind, 'type');
  assert.equal(narrative.actions[0]?.target, 'Password');
});

test('behavior narrative: long trajectories retain the newest bounded window and aggregate all actions', () => {
  const trajectory = Array.from({ length: 20 }, (_, index) => step(index, index % 3 === 0 ? 'error' : 'progress', index % 2 === 0 ? 'a'.repeat(64) : 'b'.repeat(64), 1));
  const narrative = buildBehaviorNarrative(result(trajectory), { maxSteps: 5, maxFailures: 2 })!;
  assert.equal(narrative.steps, 20);
  assert.equal(narrative.retainedSteps, 5);
  assert.equal(narrative.truncated, true);
  assert.equal(narrative.stepsOmitted, 15);
  assert.deepEqual(narrative.actions.map(action => action.index), [15, 16, 17, 18, 19]);
  assert.equal(narrative.failures.length, 2);
  assert.equal(narrative.actionCounts.reduce((sum, row) => sum + row.count, 0), 20);
});

test('behavior narrative: final-state checkpoints are secret-safe and output is deterministic', () => {
  const input = result([step(0, 'progress', 'a'.repeat(64), 1)]);
  const options = {
    goal: 'g',
    finalState: {
      status: 'pass' as const,
      evidence: 'SECRET-EVIDENCE',
      checkpoints: [{ index: 0, kind: 'fileContains', status: 'pass' as const, evidence: 'SECRET-CHECKPOINT' }],
      partialScore: { passed: 1, total: 1, score: 1 },
    },
  };
  const left = buildBehaviorNarrative(input, options)!;
  const right = buildBehaviorNarrative(input, options)!;
  assert.deepEqual(left, right);
  assert.equal(left.finalState.checkpoints[0]?.evidenceLength, 'SECRET-CHECKPOINT'.length);
  assert.doesNotMatch(JSON.stringify(left), /SECRET-EVIDENCE|SECRET-CHECKPOINT/);
});

test('behavior narrative: malformed results return null instead of throwing', () => {
  assert.equal(buildBehaviorNarrative(null as never), null);
  assert.equal(buildBehaviorNarrative({} as never), null);
});

test('behavior narrative: zero-dispatch ROI observation is no-change, not unverified progress', () => {
  const observation: StepRecord = {
    stepIndex: 0,
    action: { kind: 'zoom_inspect', rationale: 'observe', expectedEffect: 'roi', utility: 0.4, riskTier: 'benign' },
    outcome: 'no_effect',
    snapshotDhash: 'a'.repeat(64),
    at: 1,
    physicalDispatches: 0,
  };
  const narrative = buildBehaviorNarrative(result([observation]))!;
  assert.equal(narrative.actions[0]?.effect, 'no-change');
  assert.equal(narrative.failures[0]?.effect, 'no-change');
  assert.equal(narrative.failures.some(row => row.effect === 'dispatch-unverified'), false);
});
