import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  PilotStore,
  PredictiveOutcomeLedger,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { recordSnapshotEvidence, snapshotEvidenceSubject } from '../src/autonomy/evidenceGraphAdapters.ts';
import { actionSignature } from '../src/autonomy/counterfactual.ts';
import type { PredictivePlannerResult } from '../src/autonomy/predictivePlanner.ts';
import type { PredictiveCalibrationFeedback } from '../src/autonomy/predictiveOutcome.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';

const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

function config(overrides: Partial<ConfigType> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyMaxSteps: 2,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    autonomyPredictivePlanner: true,
    autonomyPredictiveOutcome: true,
    ...overrides,
  });
}

function snapshot(dhash: string, takenAt: number): WorldSnapshot {
  return {
    takenAt,
    width: 1_920,
    height: 1_080,
    dhash,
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

function escalate(): PolicyAction {
  return { kind: 'escalate', rationale: 'stuck', expectedEffect: 'human review', utility: 0.1, riskTier: 'benign' };
}

function planFor(chosen: PolicyAction, candidates: PolicyAction[], modelBacked = true): PredictivePlannerResult {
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
      fromType: A,
      toType: B,
      probability: 0.8,
      utility: 0.5,
      modelEvidence: 4,
      conflicts: 0,
      modelBacked,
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
  return {
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 2 }, () => 1_000),
    perceive: async () => snapshot(A, 1_000),
    policy: { decide: async () => ({ action: click('Alpha', 100), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('autonomy predictive outcome: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyPredictiveOutcome: false }), offDeps);
  assert.equal(off.predictiveOutcome, undefined);
  assert.equal(offDeps.predictiveOutcome, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config(), onDeps);
  assert.ok(on.predictiveOutcome instanceof PredictiveOutcomeLedger);
  assert.equal(onDeps.predictiveOutcome, on.predictiveOutcome);

  const injected = new PredictiveOutcomeLedger({ now: () => 0 });
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, predictiveOutcome: injected };
  const explicit = buildAutonomyStack(config(), explicitDeps);
  assert.equal(explicit.predictiveOutcome, injected);

  const noPlanner = buildAutonomyStack(config({ autonomyPredictivePlanner: false }), { now: () => 0, sleep: async () => {} });
  assert.equal(noPlanner.predictiveOutcome, undefined);
});

test('autonomy predictive calibration feedback: default off, opt-in and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyPredictiveCalibrationFeedback: false }), offDeps);
  assert.equal(off.predictiveCalibrationFeedback, undefined);
  assert.equal(offDeps.predictiveCalibrationFeedback, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyPredictiveCalibrationFeedback: true }), onDeps);
  assert.equal(on.predictiveCalibrationFeedback, true);
  assert.equal(onDeps.predictiveCalibrationFeedback, true);

  const explicitOffDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, predictiveCalibrationFeedback: false };
  const explicitOff = buildAutonomyStack(config({ autonomyPredictiveCalibrationFeedback: true }), explicitOffDeps);
  assert.equal(explicitOff.predictiveCalibrationFeedback, undefined);
  assert.equal(explicitOffDeps.predictiveCalibrationFeedback, false);

  const explicitOnDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, predictiveCalibrationFeedback: true };
  const explicitOn = buildAutonomyStack(config({ autonomyPredictiveCalibrationFeedback: false }), explicitOnDeps);
  assert.equal(explicitOn.predictiveCalibrationFeedback, true);

  const noOutcome = buildAutonomyStack(config({
    autonomyPredictiveOutcome: false,
    autonomyPredictiveCalibrationFeedback: true,
  }), { now: () => 0, sleep: async () => {} });
  assert.equal(noOutcome.predictiveCalibrationFeedback, undefined);
});

test('autonomy predictive calibration feedback: planner receives observed reliability and records it', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const ledger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  const graph = new EvidenceGraph({ now: () => 1_000 });
  const calibrations: Array<PredictiveCalibrationFeedback | undefined> = [];
  let perceptions = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 5 }, () => 1_000),
    perceive: async () => {
      const snap = snapshot(perceptions++ === 0 ? A : B, 1_000 + perceptions * 100);
      recordSnapshotEvidence(graph, snap, { sessionId: 'p1', surface: 'host:0', at: snap.takenAt });
      return snap;
    },
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: request => {
      calibrations.push(request.calibration ?? undefined);
      const planned = planFor(beta, [alpha, beta]);
      if (request.calibration) planned.calibration = request.calibration;
      return planned;
    } },
    predictiveOutcome: ledger,
    predictiveCalibrationFeedback: true,
    evidenceGraph: graph,
    evidenceSurface: () => 'host:0',
    pilotId: 'p1',
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 1 }),
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(calibrations.length, 5);
  assert.equal(calibrations[0]?.applied, false);
  assert.equal(calibrations[4]?.applied, true);
  assert.equal(calibrations[4]?.observed, 4);
  assert.equal(calibrations[4]?.reason, 'calibrated');
  const predictions = graph.query({ sessionId: 'p1', surface: 'host:0', kinds: ['prediction'] });
  assert.equal(predictions.length, 5);
  assert.equal((predictions[4]?.value.calibration as PredictiveCalibrationFeedback | undefined)?.applied, true);
});

test('autonomy predictive outcome: real dispatch arms after execute and the next fresh frame settles', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const ledger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  const graph = new EvidenceGraph({ now: () => 1_000 });
  let perceptions = 0;
  let decisions = 0;
  let recordsInsideExecute = -1;
  let executeCalls = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 2 }, () => 1_000),
    perceive: async () => {
      const snap = snapshot(perceptions++ === 0 ? A : B, 1_000 + perceptions * 100);
      recordSnapshotEvidence(graph, snap, { sessionId: 'p1', surface: 'host:0', at: snap.takenAt });
      return snap;
    },
    policy: { decide: async () => {
      decisions++;
      return decisions === 1
        ? { action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }
        : { action: alpha, candidates: [alpha], uncertain: false, degraded: false };
    } },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta]) },
    predictiveOutcome: ledger,
    evidenceGraph: graph,
    evidenceSurface: () => 'host:0',
    pilotId: 'p1',
    execute: async () => {
      if (executeCalls++ === 0) recordsInsideExecute = ledger.summary().totalRecords;
      return { outcome: 'no_effect', physicalDispatches: 1 };
    },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(recordsInsideExecute, 0);
  assert.equal(result.predictiveOutcome?.byStatus.matched, 1);
  assert.equal(result.predictiveOutcome?.observed, 1);
  assert.equal(result.predictiveOutcome?.matchRate, 1);
  const outcomes = graph.query({ sessionId: 'p1', surface: 'host:0', kinds: ['prediction-outcome'] });
  assert.equal(outcomes.length, 1);
  const prediction = graph.query({ sessionId: 'p1', surface: 'host:0', kinds: ['prediction'] })[0];
  assert.ok(prediction);
  assert.ok(graph.snapshot().edges.some(edge =>
    edge.from === outcomes[0]!.id && edge.to === prediction.id && edge.relation === 'supports'));
  assert.equal(graph.conflicts({ sessionId: 'p1', surface: 'host:0' }).length, 0);
  assert.equal(graph.latest(snapshotEvidenceSubject('p1', 'host:0'), {
    sessionId: 'p1', surface: 'host:0', kind: 'observation',
  })?.frameId, B);
});

test('autonomy predictive outcome: zero dispatch is recorded but never calibrated', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const ledger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta]) },
    predictiveOutcome: ledger,
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 0 }),
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.predictiveOutcome?.byStatus['not-dispatched'], 1);
  assert.equal(result.predictiveOutcome?.observed, 0);
  assert.equal(result.predictiveOutcome?.matchRate, null);
});

test('autonomy predictive outcome: replaced and constitution-blocked actions never arm', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const gamma = click('Gamma', 500);
  const stuck = escalate();
  const replacedLedger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  const replaced = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    policy: { decide: async () => ({ action: stuck, candidates: [stuck, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(stuck, [stuck, beta]) },
    predictiveOutcome: replacedLedger,
    exploration: {
      enabled: true,
      advise: () => ({ action: gamma, reason: 'explore', note: 'explore' }),
      observe: () => {},
    },
  }));
  assert.equal(replaced.phase, 'aborted');
  assert.equal(replaced.predictiveOutcome?.totalRecords, 0);

  const blockedLedger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  const blocked = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta]) },
    predictiveOutcome: blockedLedger,
    constitution: { check: () => ({ allowed: false, riskTier: 'benign', requiresApproval: false, reason: 'blocked' }) },
  }));
  assert.equal(blocked.escalateReason, 'constitution-veto');
  assert.equal(blocked.steps, 0);
  assert.equal(blocked.predictiveOutcome?.totalRecords, 0);
});

test('autonomy predictive outcome: neutral priors and planner failures never arm', async () => {
  const alpha = click('Alpha', 100);
  const beta = click('Beta', 1_000);
  const neutralLedger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => planFor(beta, [alpha, beta], false) },
    predictiveOutcome: neutralLedger,
  }));
  assert.equal(neutralLedger.summary().totalRecords, 0);

  const failedLedger = new PredictiveOutcomeLedger({ now: () => 1_000 });
  await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'choose', successCriteria: ['text:done'], maxSteps: 1 }, () => 1_000),
    policy: { decide: async () => ({ action: alpha, candidates: [alpha, beta], uncertain: false, degraded: false }) },
    predictivePlanner: { plan: () => { throw new Error('offline'); } },
    predictiveOutcome: failedLedger,
  }));
  assert.equal(failedLedger.summary().totalRecords, 0);
});

async function runAnchor(enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: config({ autonomyPredictiveOutcome: enabled }),
    deps: {
      now: () => 0,
      sleep: async () => {},
      ...(enabled ? { predictiveOutcome: new PredictiveOutcomeLedger({ now: () => 0 }) } : {}),
    },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy predictive outcome: autonomous_run anchor is opt-in and secret-safe', async () => {
  const off = await runAnchor(false);
  assert.equal(Object.hasOwn(off.state_anchor, 'predictive_outcome'), false);
  const on = await runAnchor(true);
  const summary = on.state_anchor.predictive_outcome;
  assert.ok(summary);
  assert.equal(summary.version, 1);
  assert.equal(summary.secretSafe, true);
  assert.equal(summary.totalRecords, 0);
  assert.match(summary.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(summary), /approval_token|payload|screenshot|secret-target/i);
});
