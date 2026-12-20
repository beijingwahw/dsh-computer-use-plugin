import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  consumePredictiveResidual,
  projectPredictiveResidual,
  setPredictiveResidual,
  type PredictiveResidualState,
} from '../src/autonomy/predictiveResidual.ts';
import type { PredictivePlannerResult } from '../src/autonomy/predictivePlanner.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function click(): PolicyAction {
  return {
    kind: 'click',
    target: {
      label: 'TOP-SECRET-LABEL',
      bbox: { x0: 100, y0: 80, x1: 180, y1: 130 },
      center: { x: 140, y: 105 },
    },
    payload: { text: 'TOP-SECRET-TEXT', approvalToken: 'TOP-SECRET-TOKEN' },
    rationale: 'click',
    expectedEffect: 'open',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function plan(overrides: Partial<PredictivePlannerResult> = {}): PredictivePlannerResult {
  const action = click();
  return {
    chosen: action,
    chosenSignature: 'click:test',
    ranked: [],
    path: [{
      action,
      signature: 'click:test',
      fromType: 'a'.repeat(16),
      toType: 'b'.repeat(16),
      probability: 0.4,
      utility: 0.5,
      modelEvidence: 4,
      conflicts: 0,
      modelBacked: true,
      baseUtility: 0.5,
      modelAdjustment: 0,
      evidenceAdjustment: 0,
      conflictPenalty: 0,
      reason: 'model transition',
    }],
    score: 0.5,
    reason: 'test',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 0, exhausted: false },
    ...overrides,
  };
}

const snapshot = { dhash: 'a'.repeat(16), width: 1_920, height: 1_080 };

test('predictive residual: only the model-backed chosen first step is projected', () => {
  const projected = projectPredictiveResidual(plan(), snapshot)!;
  assert.deepEqual(projected, {
    sourceType: 'a'.repeat(12) + '0000',
    expectedType: 'b'.repeat(12) + '0000',
    probability: 0.4,
    modelEvidence: 4,
    conflicts: 0,
    bbox: { x0: 100, y0: 80, x1: 180, y1: 130 },
    step: 1,
  });
  assert.doesNotMatch(JSON.stringify(projected), /TOP-SECRET|approvalToken|payload|rationale/);

  const noModel = plan();
  noModel.path[0]!.modelBacked = false;
  assert.equal(projectPredictiveResidual(noModel, snapshot), null);
  const wrongAction = plan();
  wrongAction.path[0]!.action = { ...click(), expectedEffect: 'different' };
  assert.equal(projectPredictiveResidual(wrongAction, snapshot), null);
  assert.equal(projectPredictiveResidual(plan(), { ...snapshot, width: 0 }), null);
});

test('predictive residual: confident matches are ignored while mismatch and uncertainty request observation', () => {
  const state: PredictiveResidualState = { current: null };
  const confident = plan();
  confident.path[0]!.probability = 0.95;
  setPredictiveResidual(state, projectPredictiveResidual(confident, snapshot));
  assert.deepEqual(consumePredictiveResidual(state, 'b'.repeat(16), 1_920, 1_080), []);
  assert.equal(state.current, null);

  setPredictiveResidual(state, projectPredictiveResidual(plan(), snapshot));
  const mismatch = consumePredictiveResidual(state, 'c'.repeat(16), 1_920, 1_080);
  assert.equal(mismatch.length, 1);
  const mismatchTarget = mismatch[0]!;
  assert.equal(mismatchTarget.label, 'predictive-residual');
  assert.ok((mismatchTarget.weight ?? 0) > 0.6);

  const uncertain = plan();
  uncertain.path[0]!.probability = 0.7;
  setPredictiveResidual(state, projectPredictiveResidual(uncertain, snapshot));
  const lowConfidence = consumePredictiveResidual(state, 'b'.repeat(16), 1_920, 1_080);
  assert.equal(lowConfidence.length, 1);
  assert.ok((lowConfidence[0]?.weight ?? 0) > 0.2);
});

test('predictive residual: evidence and conflicts are bounded and malformed state fails soft', () => {
  const state: PredictiveResidualState = { current: null };
  const conflicted = plan();
  conflicted.path[0]!.probability = 0.9;
  conflicted.path[0]!.modelEvidence = 1_000_000;
  conflicted.path[0]!.conflicts = 999;
  setPredictiveResidual(state, projectPredictiveResidual(conflicted, snapshot));
  const targets = consumePredictiveResidual(state, 'b'.repeat(16), 1_920, 1_080);
  assert.equal(targets.length, 1);
  assert.ok((targets[0]?.weight ?? 0) <= 1);
  assert.equal(state.current, null);

  state.current = {
    sourceType: 'a', expectedType: '', probability: Number.NaN, modelEvidence: -1,
    conflicts: -1, bbox: { x0: 0, y0: 0, x1: 0, y1: 0 }, step: 1,
  };
  assert.deepEqual(consumePredictiveResidual(state, 'b', 100, 100), []);
  assert.equal(state.current, null);
  assert.deepEqual(consumePredictiveResidual(null, 'b', 100, 100), []);
});

test('predictive residual: projection and consumption are deterministic across repeats', () => {
  const first = projectPredictiveResidual(plan(), snapshot);
  const second = projectPredictiveResidual(plan(), snapshot);
  assert.deepEqual(first, second);
  const a: PredictiveResidualState = { current: first };
  const b: PredictiveResidualState = { current: second };
  assert.deepEqual(
    consumePredictiveResidual(a, 'c'.repeat(16), 1_920, 1_080),
    consumePredictiveResidual(b, 'c'.repeat(16), 1_920, 1_080),
  );
});
