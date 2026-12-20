import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  ObservationActionBudget,
  PilotStore,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { ObservationBudgetPort } from '../src/autonomy/observationBudget.ts';
import type { PolicyAction, PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

function config(overrides: Partial<ConfigType> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyMaxSteps: 3,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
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

function scroll(): PolicyAction {
  return { kind: 'scroll', rationale: 'observe', expectedEffect: 'new content', utility: 0.4, riskTier: 'benign' };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 3 }, () => 1_000),
    perceive: async () => snapshot('a', 1_000),
    policy: { decide: async () => ({ action: scroll(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', physicalDispatches: 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('autonomy observation budget: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyObservationActionBudget: false }), offDeps);
  assert.equal(off.observationBudget, undefined);
  assert.equal(offDeps.observationBudget, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({
    autonomyObservationActionBudget: true,
    autonomyObservationActionMaxActions: 2,
    autonomyObservationActionMaxMs: 500,
    autonomyObservationActionMaxNoGain: 1,
  }), onDeps);
  assert.ok(on.observationBudget instanceof ObservationActionBudget);
  assert.equal(onDeps.observationBudget, on.observationBudget);
  assert.deepEqual(on.observationBudget.snapshot().limits, { maxActions: 2, maxMs: 500, maxNoGain: 1 });

  const injected = new ObservationActionBudget({ maxActions: 9 });
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, observationBudget: injected };
  const explicit = buildAutonomyStack(config({ autonomyObservationActionBudget: true }), explicitDeps);
  assert.equal(explicit.observationBudget, injected);
});

test('autonomy observation budget: exhausted action limit escalates before a second execution', async () => {
  const budget = new ObservationActionBudget({ maxActions: 1 });
  let executions = 0;
  let perceived = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 3 }, () => 1_000),
    observationBudget: budget,
    perceive: async () => snapshot(perceived++ === 0 ? 'a' : 'b', 1_000),
    execute: async () => { executions++; return { outcome: 'progress', physicalDispatches: 1 }; },
  }));
  assert.equal(executions, 1);
  assert.equal(result.steps, 2);
  assert.equal(result.escalated, true);
  assert.equal(result.escalateReason, 'policy-escalate');
  assert.equal(result.trajectory[1].action.kind, 'escalate');
  assert.match(result.trajectory[1].action.rationale, /action-limit/);
  assert.equal(result.observationBudget?.usedActions, 1);
  assert.equal(result.observationBudget?.denied, 1);
  assert.equal(result.observationBudget?.lastReason, 'action-limit');
});

test('autonomy observation budget: no-gain limit escalates and unknown frames count conservatively', async () => {
  const budget = new ObservationActionBudget({ maxNoGain: 1 });
  let executions = 0;
  const result = await runAutonomousLoop(loopDeps({
    observationBudget: budget,
    execute: async () => { executions++; return { outcome: 'no_effect', physicalDispatches: 1 }; },
  }));
  assert.equal(executions, 1);
  assert.equal(result.escalated, true);
  assert.equal(result.observationBudget?.consecutiveNoGain, 1);
  assert.equal(result.observationBudget?.lastReason, 'no-gain-limit');
});

test('autonomy observation budget: policy receives a secret-safe summary and default-off stays unchanged', async () => {
  const seen: Array<PolicyContext['observationBudget']> = [];
  const budget = new ObservationActionBudget({ maxActions: 1 });
  const result = await runAutonomousLoop(loopDeps({
    observationBudget: budget,
    policy: { decide: async ctx => { seen.push(ctx.observationBudget); return { action: scroll(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(result.escalated, true);
  assert.equal(seen[0]?.usedActions, 0);
  assert.equal(seen[1]?.usedActions, 1);
  assert.doesNotMatch(JSON.stringify(seen), /PRIVATE|payload|approval_token/i);

  let executions = 0;
  const off = await runAutonomousLoop(loopDeps({
    execute: async () => { executions++; return { outcome: 'progress', physicalDispatches: 1 }; },
  }));
  assert.equal(off.observationBudget, undefined);
  assert.equal(off.escalated, false);
  assert.equal(executions, 3);
});

test('autonomy observation budget: throwing port fails closed for observations without crashing', async () => {
  const throwing: ObservationBudgetPort = {
    check: () => { throw new Error('offline'); },
    record: () => { throw new Error('offline'); },
    snapshot: () => { throw new Error('offline'); },
    reset: () => { throw new Error('offline'); },
  };
  let executions = 0;
  const result = await runAutonomousLoop(loopDeps({
    observationBudget: throwing,
    execute: async () => { executions++; return { outcome: 'progress', physicalDispatches: 1 }; },
  }));
  assert.equal(executions, 0);
  assert.equal(result.escalated, true);
  assert.equal(result.trajectory[0].action.kind, 'escalate');
  assert.equal(result.observationBudget, undefined);
});

async function runAnchor(enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: config({
      autonomyObservationActionBudget: enabled,
      autonomyMaxSteps: 1,
    }),
    deps: { now: () => 0, sleep: async () => {} },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy observation budget: autonomous_run anchor is default-off and opt-in', async () => {
  const off = await runAnchor(false);
  assert.equal(Object.hasOwn(off.state_anchor, 'observation_budget'), false);
  const on = await runAnchor(true);
  const snapshot = on.state_anchor.observation_budget;
  assert.ok(snapshot);
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.usedActions, 0);
  assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
});
