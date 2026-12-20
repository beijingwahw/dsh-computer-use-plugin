import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { actionSignature } from '../src/autonomy/counterfactual.ts';
import { snapshotEvidenceSubject } from '../src/autonomy/evidenceGraphAdapters.ts';
import type { PredictivePlannerResult } from '../src/autonomy/predictivePlanner.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function snapshot(): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(16),
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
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

function planFor(chosen: PolicyAction, candidates: PolicyAction[]): PredictivePlannerResult {
  const chosenSignature = actionSignature(chosen);
  return {
    chosen,
    chosenSignature,
    ranked: candidates.map((action, index) => ({
      rank: index + 1,
      action,
      signature: actionSignature(action),
      baseUtility: index === 0 ? 0.5 : 0.4,
      modelAdjustment: 0,
      evidenceAdjustment: 0,
      conflictPenalty: 0,
      score: index === 0 ? 0.5 : 0.4,
      reason: 'test plan',
    })),
    path: [{
      action: chosen,
      signature: chosenSignature,
      fromType: 'screen-a',
      toType: 'screen-b',
      probability: 0.8,
      utility: 0.5,
      modelEvidence: 2,
      conflicts: 0,
      baseUtility: 0.5,
      modelAdjustment: 0,
      evidenceAdjustment: 0,
      conflictPenalty: 0,
      reason: 'test transition',
    }],
    score: 0.5,
    reason: 'test plan',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 0, exhausted: false },
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  const goal = new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 0);
  return {
    goal,
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click('Alpha', 100), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' }),
    sleep: async () => {},
    now: () => 0,
    ...overrides,
  };
}

test('autonomy predictive planner: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyPredictivePlanner: false }), offDeps);
  assert.equal(off.predictivePlanner, undefined);
  assert.equal(offDeps.predictivePlanner, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyPredictivePlanner: true }), onDeps);
  assert.ok(on.predictivePlanner);
  assert.equal(onDeps.predictivePlanner, on.predictivePlanner);

  const injected = { plan: () => null };
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, predictivePlanner: injected };
  const explicit = buildAutonomyStack(config({ autonomyPredictivePlanner: true }), explicitDeps);
  assert.equal(explicit.predictivePlanner, injected);
});

test('autonomy predictive planner: multi-candidate choice reaches constitution and records prediction evidence', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const graph = new EvidenceGraph({ now: () => 1_000 });
  const observation = graph.addNode({
    kind: 'observation', subject: snapshotEvidenceSubject('p1', 'win32:1'), claim: 'frame-a',
    source: 'perception', sessionId: 'p1', surface: 'win32:1', at: 1_000,
  })!;
  let planned = 0;
  let executed: PolicyAction | null = null;
  const constitutionSeen: PolicyAction[] = [];
  const deps = loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: request => {
      planned++;
      assert.equal(request.candidates.length, 2);
      return planFor(beta, [alpha, beta]);
    } },
    execute: async action => { executed = action; return { outcome: 'no_effect' }; },
    constitution: { check: action => {
      constitutionSeen.push(action);
      return { allowed: true, riskTier: 'benign', requiresApproval: false, reason: 'test' };
    } },
    evidenceGraph: graph,
    evidenceSurface: () => 'win32:1',
    pilotId: 'p1',
  });
  const result = await runAutonomousLoop(deps);
  assert.equal(result.phase, 'aborted');
  assert.equal(planned, 1);
  assert.equal(executed, beta);
  assert.deepEqual(constitutionSeen, [beta]);
  const predictions = graph.query({ sessionId: 'p1', surface: 'win32:1', kinds: ['prediction'] });
  assert.equal(predictions.length, 1);
  assert.equal(predictions[0]?.claim, `choose:${actionSignature(beta)}`);
  assert.equal(graph.snapshot().edges.some(edge =>
    edge.from === predictions[0]!.id && edge.to === observation.id && edge.relation === 'derived-from'), true);
});

test('autonomy predictive planner: single-candidate decisions skip the planner', async () => {
  const alpha = click('Alpha', 100);
  let calls = 0;
  const result = await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => { calls++; return null; } },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(calls, 0);
});

test('autonomy predictive planner: planner failures and invalid choices preserve the policy action', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  let executed: PolicyAction | null = null;
  const result = await runAutonomousLoop(loopDeps({
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => { throw new Error('planner offline'); } },
    execute: async action => { executed = action; return { outcome: 'no_effect' }; },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(executed, alpha);
});
