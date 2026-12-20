import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  ObservationActionLedger,
  ObservationActionStore,
  PilotStore,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { ObservationActionStorePort } from '../src/autonomy/observationActionPersistence.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

function config(overrides: Partial<ConfigType> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyMaxSteps: 1,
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

function snapshot(dhash: string): WorldSnapshot {
  return {
    takenAt: 1_000,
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
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 1 }, () => 1_000),
    perceive: async () => snapshot('a'),
    policy: { decide: async () => ({ action: scroll(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', physicalDispatches: 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

function sourceLedger(): ObservationActionLedger {
  const ledger = new ObservationActionLedger();
  ledger.record({
    action: scroll(),
    outcome: 'progress',
    snapshotDhash: 'a',
    at: 10,
    physicalDispatches: 1,
  });
  return ledger;
}

test('autonomy observation action persistence: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({
    autonomyObservationActionLedger: true,
    autonomyObservationActionPersistence: false,
    autonomyObservationActionPath: 'unused.json',
  }), offDeps);
  assert.equal(off.observationActionStore, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({
    autonomyObservationActionLedger: true,
    autonomyObservationActionPersistence: true,
    autonomyObservationActionPath: 'unused.json',
  }), onDeps);
  assert.ok(on.observationActionStore instanceof ObservationActionStore);
  assert.equal(onDeps.observationActionStore, on.observationActionStore);

  const injected = new ObservationActionStore(new ObservationActionLedger(), 'injected.json', { now: () => 0 });
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, observationActionStore: injected };
  const explicit = buildAutonomyStack(config({
    autonomyObservationActionLedger: true,
    autonomyObservationActionPersistence: true,
    autonomyObservationActionPath: 'unused.json',
  }), explicitDeps);
  assert.equal(explicit.observationActionStore, injected);
});

test('autonomy observation action persistence: explicit initial snapshot restores history and end-of-run save binds token/surface', async () => {
  const source = sourceLedger();
  const ledger = new ObservationActionLedger();
  const saved: Array<{ sessionId: string; surface: string | null }> = [];
  const store: ObservationActionStorePort = {
    load: () => ({ ok: true, loaded: false }),
    save: binding => { saved.push(binding); return { ok: true }; },
  };
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 1 }, () => 1_000),
    observationActions: ledger,
    observationActionStore: store,
    evidenceSurface: () => 'host:0',
    pilotId: 'token',
  }), { initialObservationActions: source.snapshot() });
  assert.equal(result.phase, 'aborted');
  assert.equal(result.observationActions?.total, 2);
  assert.equal(result.observationActions?.records[0]?.seq, 1);
  assert.equal(result.observationActions?.records[1]?.seq, 2);
  assert.deepEqual(saved, [{ sessionId: 'token', surface: 'host:0' }]);
});

test('autonomy observation action persistence: absent or throwing store never changes the run', async () => {
  const absent = await runAutonomousLoop(loopDeps({ observationActions: new ObservationActionLedger() }));
  assert.equal(absent.phase, 'aborted');
  assert.equal(absent.observationActions?.total, 1);

  const throwing: ObservationActionStorePort = {
    load: () => { throw new Error('offline'); },
    save: () => { throw new Error('offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({
    observationActions: new ObservationActionLedger(),
    observationActionStore: throwing,
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
});

test('autonomy observation action persistence: autonomy_resume loads only the matching token/surface snapshot', async () => {
  const source = sourceLedger();
  const ledger = new ObservationActionLedger();
  const expected: Array<{ sessionId: string; surface: string | null }> = [];
  const store: ObservationActionStorePort = {
    load: binding => {
      if (binding) expected.push(binding);
      const restored = ledger.importSnapshot(source.snapshot());
      return restored.ok ? { ok: true, loaded: true } : { ok: false, loaded: false, error: restored.reason };
    },
    save: () => ({ ok: true }),
  };
  const pilotStore = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = pilotStore.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomy_resume',
    config: config({
      autonomyObservationActionLedger: true,
      autonomyObservationActionPersistence: true,
    }),
    deps: {
      now: () => 0,
      sleep: async () => {},
      observationActions: ledger,
      observationActionStore: store,
      evidenceSurface: () => 'host:0',
    },
    spec,
    goalMachine: goal,
    store: pilotStore,
    token,
  });
  const parsed = JSON.parse(out);
  assert.deepEqual(expected, [{ sessionId: token, surface: 'host:0' }]);
  assert.equal(parsed.state_anchor.observation_actions.total, 1);
  assert.equal(parsed.state_anchor.observation_actions.records[0]?.seq, 1);
});
