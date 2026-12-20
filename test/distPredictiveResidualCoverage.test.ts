import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  projectPredictiveResidual,
  consumePredictiveResidual,
  setPredictiveResidual,
} = require('../dist/autonomy/predictiveResidual.js');

function plan(modelBacked = true) {
  const action = {
    kind: 'click',
    target: { label: 'SECRET', bbox: { x0: 10, y0: 20, x1: 90, y1: 60 }, center: { x: 50, y: 40 } },
    payload: { text: 'SECRET', approvalToken: 'SECRET' },
    rationale: 'secret', expectedEffect: 'open', utility: 0.8, riskTier: 'benign',
  };
  return {
    chosen: action,
    chosenSignature: 'click:test',
    ranked: [],
    path: [{
      action, signature: 'click:test', fromType: 'a'.repeat(16), toType: 'b'.repeat(16),
      probability: 0.4, utility: 0.5, modelEvidence: 4, conflicts: 0, modelBacked,
      baseUtility: 0.5, modelAdjustment: 0, evidenceAdjustment: 0, conflictPenalty: 0, reason: 'test',
    }],
    score: 0.5, reason: 'test',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 0, exhausted: false },
  };
}

const snapshot = { dhash: 'a'.repeat(16), width: 800, height: 600 };

test('dist predictive residual: model-backed projection is deterministic and secret-safe', () => {
  const first = projectPredictiveResidual(plan(), snapshot);
  const second = projectPredictiveResidual(plan(), snapshot);
  assert.deepEqual(first, second);
  assert.equal(first.expectedType, 'b'.repeat(12) + '0000');
  assert.deepEqual(first.bbox, { x0: 10, y0: 20, x1: 90, y1: 60 });
  assert.doesNotMatch(JSON.stringify(first), /SECRET|approvalToken|payload|rationale/);
  assert.equal(projectPredictiveResidual(plan(false), snapshot), null);
  assert.equal(projectPredictiveResidual(plan(), { ...snapshot, width: 0 }), null);
});

test('dist predictive residual: one-shot consumption honors match, mismatch, and uncertainty', () => {
  const state = { current: projectPredictiveResidual(plan(), snapshot) };
  setPredictiveResidual(state, state.current);
  const mismatch = consumePredictiveResidual(state, 'c'.repeat(16), 800, 600);
  assert.equal(mismatch.length, 1);
  assert.equal(mismatch[0].label, 'predictive-residual');
  assert.ok(mismatch[0].weight > 0.6);
  assert.equal(state.current, null);

  setPredictiveResidual(state, projectPredictiveResidual(plan(), snapshot));
  assert.deepEqual(consumePredictiveResidual(state, 'c'.repeat(16), 800, 600), mismatch);
  assert.equal(state.current, null);

  const confident = plan();
  confident.path[0].probability = 0.95;
  setPredictiveResidual(state, projectPredictiveResidual(confident, snapshot));
  assert.deepEqual(consumePredictiveResidual(state, 'b'.repeat(16), 800, 600), []);

  const uncertain = plan();
  uncertain.path[0].probability = 0.7;
  setPredictiveResidual(state, projectPredictiveResidual(uncertain, snapshot));
  assert.equal(consumePredictiveResidual(state, 'b'.repeat(16), 800, 600).length, 1);
});

test('dist predictive residual: malformed state and absent slots fail soft', () => {
  const state = { current: {
    sourceType: 'a', expectedType: '', probability: Number.NaN, modelEvidence: -1,
    conflicts: -1, bbox: { x0: 0, y0: 0, x1: 0, y1: 0 }, step: 1,
  } };
  assert.deepEqual(consumePredictiveResidual(state, 'b', 100, 100), []);
  assert.equal(state.current, null);
  assert.deepEqual(consumePredictiveResidual(null, 'b', 100, 100), []);
});
