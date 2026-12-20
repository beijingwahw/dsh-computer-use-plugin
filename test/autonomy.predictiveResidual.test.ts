import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { PredictivePlannerResult } from '../src/autonomy/predictivePlanner.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { PredictiveResidualState } from '../src/autonomy/predictiveResidual.ts';
import { actionSignature } from '../src/autonomy/counterfactual.ts';

function snapshot(dhash = 'a'.repeat(16)) {
  return {
    takenAt: 1_000, width: 1_920, height: 1_080, dhash,
    elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [],
  };
}

function click(label: string, x: number): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: x, y0: 100, x1: x + 80, y1: 140 }, center: { x: x + 40, y: 120 } },
    rationale: `click ${label}`,
    expectedEffect: `${label} activated`,
    utility: 0.8,
    riskTier: 'benign',
  };
}

function planFor(chosen: PolicyAction, candidates: PolicyAction[], modelBacked = true): PredictivePlannerResult {
  const chosenSignature = actionSignature(chosen);
  return {
    chosen,
    chosenSignature,
    ranked: candidates.map((action, index) => ({
      rank: index + 1, action, signature: actionSignature(action),
      baseUtility: index === 0 ? 0.5 : 0.4, modelAdjustment: 0, evidenceAdjustment: 0,
      conflictPenalty: 0, score: index === 0 ? 0.5 : 0.4, reason: 'test plan',
    })),
    path: [{
      action: chosen, signature: chosenSignature, fromType: 'a'.repeat(16), toType: 'b'.repeat(16),
      probability: 0.4, utility: 0.5, modelEvidence: 4, conflicts: 0, modelBacked,
      baseUtility: 0.5, modelAdjustment: 0, evidenceAdjustment: 0, conflictPenalty: 0, reason: 'test transition',
    }],
    score: 0.5,
    reason: 'test plan',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 0, exhausted: false },
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click('Alpha', 100), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('autonomy predictive residual: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyPredictiveResidualRoi: false }), offDeps);
  assert.equal(off.predictiveResidualState, undefined);
  assert.equal(offDeps.predictiveResidualState, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyPredictiveResidualRoi: true }), onDeps);
  assert.ok(on.predictiveResidualState);
  assert.equal(onDeps.predictiveResidualState, on.predictiveResidualState);

  const injected: PredictiveResidualState = { current: null };
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, predictiveResidualState: injected };
  const explicit = buildAutonomyStack(config({ autonomyPredictiveResidualRoi: true }), explicitDeps);
  assert.equal(explicit.predictiveResidualState, injected);
});

test('autonomy predictive residual: a model-backed chosen path arms the next perception exactly once', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const state: PredictiveResidualState = { current: null };
  let observedInsideExecute: unknown = null;
  const result = await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta], true) },
    predictiveResidualState: state,
    execute: async () => {
      observedInsideExecute = state.current;
      return { outcome: 'no_effect' };
    },
  }));
  assert.equal(result.phase, 'aborted');
  assert.ok(observedInsideExecute);
  assert.equal((observedInsideExecute as { expectedType: string }).expectedType, 'b'.repeat(12) + '0000');
  assert.equal(state.current, null);
});

test('autonomy predictive residual: neutral priors, planner failures, and replaced actions never arm perception', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const neutralState: PredictiveResidualState = { current: null };
  await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta], false) },
    predictiveResidualState: neutralState,
  }));
  assert.equal(neutralState.current, null);

  const failedState: PredictiveResidualState = { current: null };
  await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => { throw new Error('offline'); } },
    predictiveResidualState: failedState,
  }));
  assert.equal(failedState.current, null);

  const replacedState: PredictiveResidualState = { current: null };
  await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta], true) },
    predictiveResidualState: replacedState,
    exploration: { advise: () => ({ action: click('Gamma', 500), reason: 'explore', note: 'explore' }), observe: () => {} },
  }));
  assert.equal(replacedState.current, null);
});
