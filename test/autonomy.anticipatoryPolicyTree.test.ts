import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnticipatoryPolicyTree } from '../src/autonomy/anticipatoryPolicyTree.ts';
import { actionSignature } from '../src/autonomy/counterfactual.ts';
import type { PredictivePlannerResult } from '../src/autonomy/predictivePlanner.ts';
import type { GoalSpec } from '../src/autonomy/goalState.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import { runAutonomousLoop, type AutonomyDeps } from '../src/autonomy/autoPilot.ts';

const spec: GoalSpec = { goal: 'continue', successCriteria: ['text:done'] };

function snapshot(dhash = 'aaaaaaaaaaaaaaaa'): WorldSnapshot {
  return {
    takenAt: 1000,
    width: 1000,
    height: 800,
    dhash,
    elements: [{
      label: 'Next', role: 'button', bbox: { x0: 200, y0: 100, x1: 300, y1: 140 },
      center: { x: 250, y: 120 }, confidence: 1, source: 'local', interactive: true,
    }],
    textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [],
  };
}

function action(label: string, x: number): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: x, y0: 100, x1: x + 100, y1: 140 }, center: { x: x + 50, y: 120 } },
    rationale: `click ${label}`,
    expectedEffect: `${label} activated`,
    utility: 0.8,
    riskTier: 'benign',
  };
}

function plan(first: PolicyAction, second: PolicyAction): PredictivePlannerResult {
  return {
    chosen: first,
    chosenSignature: actionSignature(first),
    ranked: [],
    path: [
      {
        action: first, signature: actionSignature(first), fromType: 'aaaaaaaaaaaa0000', toType: 'bbbbbbbbbbbb0000',
        probability: 0.95, utility: 1, modelEvidence: 4, conflicts: 0, modelBacked: true,
        baseUtility: 0.8, modelAdjustment: 0, evidenceAdjustment: 0, conflictPenalty: 0, reason: 'first',
      },
      {
        action: second, signature: actionSignature(second), fromType: 'bbbbbbbbbbbb0000', toType: 'cccccccccccc0000',
        probability: 0.9, utility: 1, modelEvidence: 4, conflicts: 0, modelBacked: true,
        baseUtility: 0.8, modelAdjustment: 0, evidenceAdjustment: 0, conflictPenalty: 0, reason: 'second',
      },
    ],
    score: 1, reason: 'compiled', budget: { depth: 2, nodes: 3, modelReads: 2, durationMs: 1, exhausted: false },
  };
}

test('anticipatory policy tree consumes a bound continuation once', () => {
  const tree = new AnticipatoryPolicyTree();
  const first = action('Start', 50);
  const second = action('Next', 200);
  const firstSnapshot = { ...snapshot(), dhash: 'aaaaaaaaaaaa0000', elements: [] };
  assert.equal(tree.arm({ plan: plan(first, second), snapshot: firstSnapshot, spec, executedAction: first,
    history: [{ action: first, outcome: 'progress' }], now: 1000 }), true);
  const hit = tree.consume({ snapshot: { ...snapshot('bbbbbbbbbbbb0000') }, spec,
    history: [{ action: first, outcome: 'progress' }], now: 1100 });
  assert.equal(hit?.actionSignature, actionSignature(second));
  assert.equal(tree.consume({ snapshot: { ...snapshot('bbbbbbbbbbbb0000') }, spec,
    history: [{ action: first, outcome: 'progress' }], now: 1200 }), null);
  assert.deepEqual(tree.snapshot(), { version: 1, secretSafe: true, armed: false, hits: 1, misses: 0, invalidations: 0,
    digest: tree.snapshot().digest });
});

test('anticipatory policy tree fails closed on target drift and goal revision', () => {
  const tree = new AnticipatoryPolicyTree();
  const first = action('Start', 50);
  const second = action('Next', 200);
  const firstSnapshot = { ...snapshot(), dhash: 'aaaaaaaaaaaa0000', elements: [] };
  assert.equal(tree.arm({ plan: plan(first, second), snapshot: firstSnapshot, spec, executedAction: first,
    history: [{ action: first, outcome: 'progress' }], now: 1000 }), true);
  assert.equal(tree.consume({ snapshot: { ...snapshot('bbbbbbbbbbbb0000'), elements: [{ ...snapshot().elements[0], bbox: { x0: 201, y0: 100, x1: 301, y1: 140 }, center: { x: 251, y: 120 } }] },
    spec, history: [{ action: first, outcome: 'progress' }], now: 1100 }), null);
  assert.equal(tree.snapshot().misses, 1);

  assert.equal(tree.arm({ plan: plan(first, second), snapshot: firstSnapshot, spec, executedAction: first,
    history: [{ action: first, outcome: 'progress' }], now: 1000 }), true);
  assert.equal(tree.consume({ snapshot: { ...snapshot('bbbbbbbbbbbb0000') },
    spec: { ...spec, goal: 'changed' }, history: [{ action: first, outcome: 'progress' }], now: 1100 }), null);
  assert.equal(tree.snapshot().misses, 2);
});

test('anticipatory policy tree rejects ambiguous target geometry while arming', () => {
  const tree = new AnticipatoryPolicyTree();
  const first = action('Start', 50);
  const second = action('Next', 200);
  const ambiguous = { ...snapshot(), dhash: 'aaaaaaaaaaaa0000', elements: [
    ...snapshot().elements,
    { ...snapshot().elements[0], bbox: { x0: 400, y0: 100, x1: 500, y1: 140 }, center: { x: 450, y: 120 } },
  ] };
  assert.equal(tree.arm({ plan: plan(first, second), snapshot: ambiguous, spec, executedAction: first,
    history: [{ action: first, outcome: 'progress' }], now: 1000 }), false);
  assert.equal(tree.snapshot().armed, false);
});

test('anticipatory policy tree rejects duplicate target geometry while arming', () => {
  const tree = new AnticipatoryPolicyTree();
  const first = action('Start', 50);
  const second = action('Next', 200);
  const duplicate = { ...snapshot(), dhash: 'aaaaaaaaaaaa0000', elements: [
    ...snapshot().elements,
    { ...snapshot().elements[0] },
  ] };
  assert.equal(tree.arm({ plan: plan(first, second), snapshot: duplicate, spec, executedAction: first,
    history: [{ action: first, outcome: 'progress' }], now: 1000 }), false);
  assert.equal(tree.snapshot().armed, false);
});

test('autonomous loop consumes the compiled continuation before asking policy again', async () => {
  const first = action('Start', 50);
  const second = action('Next', 200);
  const firstFrame = snapshot('aaaaaaaaaaaa0000');
  const secondFrame = snapshot('bbbbbbbbbbbb0000');
  const frames = [firstFrame, secondFrame];
  let policyCalls = 0;
  const executed: PolicyAction[] = [];
  const goal = new GoalStateMachine({ goal: 'continue', successCriteria: ['text:done'], maxSteps: 2 }, () => 0);
  const tree = new AnticipatoryPolicyTree();
  const deps: AutonomyDeps = {
    goal,
    now: () => 1000,
    sleep: async () => {},
    perceive: async () => frames.shift() ?? secondFrame,
    policy: { decide: async () => {
      policyCalls += 1;
      return { action: first, candidates: [first, second], uncertain: false, degraded: false };
    } },
    predictivePlanner: { plan: request => plan(first, second) },
    anticipatoryPolicyTree: tree,
    execute: async actionValue => {
      executed.push(actionValue);
      return { outcome: 'progress' };
    },
  };
  const result = await runAutonomousLoop(deps);
  assert.equal(result.phase, 'aborted');
  assert.equal(policyCalls, 1);
  assert.deepEqual(executed, [first, second]);
  assert.equal(result.anticipatoryPolicyTree?.hits, 1);
});

