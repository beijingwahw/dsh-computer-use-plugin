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
import { NativeLoopMachine, type NativeLoopPort } from '../src/autonomy/nativeLoop.ts';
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

function click(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 }, center: { x: 140, y: 120 } },
    rationale: 'save',
    expectedEffect: 'saved',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 }, () => 0),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect' }),
    sleep: async () => {},
    now: () => 0,
    ...overrides,
  };
}

test('autonomy native loop: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyNativeLoop: false }), offDeps);
  assert.equal(off.nativeLoop, undefined);
  assert.equal(offDeps.nativeLoop, undefined);

  const onDeps: RuntimeDeps = { now: () => 0, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyNativeLoop: true }), onDeps);
  assert.ok(on.nativeLoop instanceof NativeLoopMachine);
  assert.equal(onDeps.nativeLoop, on.nativeLoop);

  const injected = new NativeLoopMachine();
  const explicitDeps: RuntimeDeps = { now: () => 0, sleep: async () => {}, nativeLoop: injected };
  const explicit = buildAutonomyStack(config({ autonomyNativeLoop: true }), explicitDeps);
  assert.equal(explicit.nativeLoop, injected);
});

test('autonomy native loop: real autonomous run emits ordered typed events and final state', async () => {
  const machine = new NativeLoopMachine();
  const result = await runAutonomousLoop(loopDeps({ nativeLoop: machine }));
  assert.equal(result.phase, 'aborted');
  assert.deepEqual(machine.trace().map(entry => entry.type), [
    'begin', 'tick', 'observation', 'decision', 'gate', 'dispatch', 'outcome', 'verification', 'finish',
  ]);
  assert.ok(machine.trace().every(entry => entry.accepted));
  const state = machine.snapshot();
  assert.equal(state.phase, 'finished');
  assert.equal(state.status, 'aborted');
  assert.equal(state.step, 0);
  assert.equal(state.budget.maxSteps, 1);
  assert.equal(state.observation?.dhash, 'a'.repeat(16));
  assert.equal(state.decision?.actionSignature, 'click:save');
  assert.equal(state.gate?.allowed, true);
  assert.equal(state.action?.signature, 'click:save');
  assert.equal(state.outcome?.outcome, 'no_effect');
  assert.equal(state.verification?.at, 0);
  assert.equal(state.invariants.length, 0);
});

test('autonomy native loop: throwing sidecar methods never block the autonomous run', async () => {
  const throwing = {
    dispatch: () => { throw new Error('native loop offline'); },
    snapshot: () => { throw new Error('native loop offline'); },
    trace: () => [],
    reset: () => { throw new Error('native loop offline'); },
  } as NativeLoopPort;
  const result = await runAutonomousLoop(loopDeps({ nativeLoop: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
});

test('autonomy native loop: early terminal decisions still finish the typed state', async () => {
  const machine = new NativeLoopMachine();
  const action = click();
  const result = await runAutonomousLoop(loopDeps({
    nativeLoop: machine,
    policy: { decide: async () => ({ action, uncertain: false, degraded: false }) },
    constitution: { check: () => ({ allowed: false, riskTier: 'benign', requiresApproval: false, reason: 'blocked' }) },
  }));
  assert.equal(result.phase, 'acting');
  assert.equal(result.escalated, true);
  assert.equal(machine.snapshot().phase, 'finished');
  assert.equal(machine.snapshot().status, 'failed');
  assert.equal(machine.trace().at(-1)?.type, 'finish');
});
