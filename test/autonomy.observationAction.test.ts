import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { Config as ConfigSchema } from '../src/config.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  ObservationActionLedger,
  PilotStore,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { ObservationActionPort } from '../src/autonomy/observationAction.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function config(overrides: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 3,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableSelfModel: false,
    enableProphecy: false,
    ...overrides,
  } as Config;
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

function observation(kind: 'scroll' | 'inspect' | 'ask_vlm'): PolicyAction {
  return { kind, rationale: 'observe', expectedEffect: 'new evidence', utility: 0.4, riskTier: 'benign' };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 3 }, () => 1_000),
    perceive: async () => snapshot('a', 1_000),
    policy: { decide: async () => ({ action: observation('scroll'), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 0 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('autonomy observation ledger: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyObservationActionLedger: false }), offDeps);
  assert.equal(off.observationActions, undefined);
  assert.equal(offDeps.observationActions, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyObservationActionLedger: true }), onDeps);
  assert.ok(on.observationActions instanceof ObservationActionLedger);
  assert.equal(onDeps.observationActions, on.observationActions);

  const injected = new ObservationActionLedger();
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, observationActions: injected };
  const explicit = buildAutonomyStack(config({ autonomyObservationActionLedger: true }), explicitDeps);
  assert.equal(explicit.observationActions, injected);
});

test('autonomy observation ledger: result carries only observation actions with frame novelty and cost', async () => {
  const ledger = new ObservationActionLedger();
  const frames = ['a', 'b', 'c'];
  const actions = ['scroll', 'inspect', 'ask_vlm'] as const;
  let perceived = 0;
  let decided = 0;
  let clock = 1_000;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 3 }, () => clock),
    observationActions: ledger,
    now: () => clock,
    perceive: async () => snapshot(frames[Math.min(perceived++, frames.length - 1)], clock),
    policy: { decide: async () => ({ action: observation(actions[Math.min(decided++, actions.length - 1)]), uncertain: false, degraded: false }) },
    execute: async action => {
      clock += action.kind === 'scroll' ? 10 : 5;
      return { outcome: 'progress', physicalDispatches: action.kind === 'scroll' ? 1 : 0 };
    },
  }));

  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 3);
  assert.ok(result.observationActions);
  assert.equal(result.observationActions.total, 3);
  assert.deepEqual(result.observationActions.byKind, { scroll: 1, inspect: 1, ask_vlm: 1, zoom_inspect: 0, switch_window: 0 });
  assert.deepEqual(result.observationActions.byEvidenceGain, { 'new-frame': 2, 'changed-frame': 0, unchanged: 0, unknown: 1 });
  assert.equal(result.observationActions.totalPhysicalDispatches, 1);
  assert.equal(result.observationActions.unknownPhysicalDispatches, 0);
  assert.doesNotMatch(JSON.stringify(result.observationActions), /observe|new evidence/);
});

test('autonomy observation ledger: absent or throwing sidecar never changes the run', async () => {
  const absent = await runAutonomousLoop(loopDeps());
  assert.equal(absent.phase, 'aborted');
  assert.equal(absent.observationActions, undefined);

  const throwing: ObservationActionPort = {
    record: () => { throw new Error('offline'); },
    snapshot: () => { throw new Error('offline'); },
    importSnapshot: () => { throw new Error('offline'); },
    reset: () => { throw new Error('offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({ observationActions: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 3);
  assert.equal(result.observationActions, undefined);
});

async function runAnchor(enabled: boolean): Promise<Record<string, any>> {
  const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: resolve({
      autonomyEnabled: true,
      autonomyObservationActionLedger: enabled,
      autonomyW1Exec: false,
      autonomyW1FrameGate: false,
      enableProphecy: false,
      enableSelfModel: false,
      enableEpistemicGate: false,
    }),
    deps: { now: () => 0, sleep: async () => {} },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy observation ledger: autonomous_run anchor is default-off and opt-in', async () => {
  const off = await runAnchor(false);
  assert.equal(Object.hasOwn(off.state_anchor, 'observation_actions'), false);

  const on = await runAnchor(true);
  const snapshot = on.state_anchor.observation_actions;
  assert.ok(snapshot);
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.secretSafe, true);
  assert.equal(snapshot.total, 0);
  assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(snapshot), /approval_token|payload|screenshot/i);
});
