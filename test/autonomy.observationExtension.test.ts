import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import {
  buildAutonomyStack,
  createExecute,
  runAutonomousLoop,
  GoalStateMachine,
  ObservationActionBudget,
  ObservationActionLedger,
  classifyExpectedVisualEffect,
  type RuntimeDeps,
  type RuntimePolicyAction,
} from '../src/autonomy/index.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { AutonomyDeps } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import { system } from '../src/system.ts';

const HASH_A = 'a'.repeat(16);
const HASH_B = 'b'.repeat(16);
const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

function config(overrides: Partial<ConfigType> = {}): ConfigType {
  return resolve({
    autonomyEnabled: true,
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    ...overrides,
  });
}

function snapshot(dhash = HASH_A): WorldSnapshot {
  return composeSnapshot({ width: 512, height: 384, dhash, now: 1_000 });
}

type RuntimeTestDeps = RuntimeDeps & {
  spec: { goal: string; successCriteria: string[] };
  width: number;
  height: number;
};

function runtimeDeps(overrides: Partial<RuntimeTestDeps> = {}): RuntimeTestDeps {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async buffer => buffer[0] === 2 ? HASH_B : HASH_A,
    readWords: async () => [],
    now: () => 1_000,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    spec: { goal: 'g', successCriteria: [] },
    width: 512,
    height: 384,
    ...overrides,
  };
}

function zoomAction(payload: Record<string, unknown> = { x: 0.5, y: 0.5 }): PolicyAction {
  return { kind: 'zoom_inspect', payload, rationale: 'observe', expectedEffect: 'roi evidence', utility: 0.4, riskTier: 'benign' };
}

function switchAction(payload: Record<string, unknown> = { windowId: 'win32:2' }, riskTier: 'benign' | 'sensitive' = 'sensitive'): PolicyAction {
  return { kind: 'switch_window', payload, rationale: 'switch', expectedEffect: 'target foreground', utility: 0.4, riskTier };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 1 }, () => 1_000),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: zoomAction(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: 0, observationEvidence: { domain: 'roi', observationDigest: 'c'.repeat(64) } }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('observation extension: production ports are default-off, opt-in, and explicit injection wins', () => {
  const offDeps: RuntimeDeps = {};
  buildAutonomyStack(config(), offDeps);
  assert.equal(offDeps.zoomInspect, undefined);
  assert.equal(offDeps.switchWindow, undefined);

  const onDeps: RuntimeDeps = {};
  const on = buildAutonomyStack(config({ autonomyObservationZoomInspect: true, autonomyObservationWindowSwitch: true }), onDeps);
  assert.equal(typeof onDeps.zoomInspect?.inspect, 'function');
  assert.equal(typeof onDeps.switchWindow?.switchById, 'function');

  const zoomInspect = { inspect: async () => ({ ok: true }) };
  const switchWindow = { switchById: async () => ({ dispatched: false, handoff: 'unavailable' as const }) };
  const explicitDeps: RuntimeDeps = { zoomInspect, switchWindow };
  const explicit = buildAutonomyStack(config({ autonomyObservationZoomInspect: true, autonomyObservationWindowSwitch: true }), explicitDeps);
  assert.equal(explicitDeps.zoomInspect, zoomInspect);
  assert.equal(explicitDeps.switchWindow, switchWindow);
});

test('observation extension: production switch polls bounded foreground identity before verifying', async () => {
  const originalGetIdentity = system.getForegroundWindowIdentity;
  const originalSwitch = system.switchWindowById;
  const sleeps: number[] = [];
  let reads = 0;
  let switched = '';
  system.getForegroundWindowIdentity = async () => {
    reads++;
    if (reads === 1) return { title: 'A', windowId: 'win32:1' };
    if (reads === 2) return null;
    return { title: 'B', windowId: 'win32:2' };
  };
  system.switchWindowById = async windowId => {
    switched = windowId;
    return { method: 'native', matched: 'B', windowId };
  };
  try {
    const deps: RuntimeDeps = { targetWindowId: 'win32:2', sleep: async ms => { sleeps.push(ms); } };
    buildAutonomyStack(config({ autonomyObservationWindowSwitch: true }), deps);
    const out = await deps.switchWindow!.switchById({ windowId: 'win32:2' });
    assert.equal(out.dispatched, true);
    assert.equal(out.handoff, 'verified');
    assert.equal(switched, 'win32:2');
    assert.deepEqual(sleeps, [4]);
    sleeps.length = 0;
    assert.equal((await deps.switchWindow!.switchById({ windowId: 'win32:2' })).handoff, 'verified');
    assert.deepEqual(sleeps, []);
    let probe = 0;
    system.getForegroundWindowIdentity = async () => ({
      title: 'B', windowId: 'win32:2', surface: probe++ ? 'host:1' : 'host:0',
    });
    assert.equal((await deps.switchWindow!.switchById({ windowId: 'win32:2' })).handoff, 'mismatch');
  } finally {
    system.getForegroundWindowIdentity = originalGetIdentity;
    system.switchWindowById = originalSwitch;
  }
});

test('observation extension: production switch handoff polling is bounded and fails closed', async () => {
  const originalGetIdentity = system.getForegroundWindowIdentity;
  const originalSwitch = system.switchWindowById;
  const sleeps: number[] = [];
  let reads = 0;
  system.getForegroundWindowIdentity = async () => { reads++; return { title: 'A', windowId: 'win32:1' }; };
  system.switchWindowById = async windowId => ({ method: 'native', matched: 'A', windowId });
  try {
    const deps: RuntimeDeps = { targetWindowId: 'win32:2', sleep: async ms => { sleeps.push(ms); } };
    buildAutonomyStack(config({ autonomyObservationWindowSwitch: true }), deps);
    const out = await deps.switchWindow!.switchById({ windowId: 'win32:2' });
    assert.equal(out.dispatched, true);
    assert.equal(out.handoff, 'mismatch');
    assert.equal(reads, 41);
    assert.equal(sleeps.length, 39);
    assert.deepEqual(sleeps.slice(0, 6), [4, 8, 16, 32, 50, 50]);
  } finally {
    system.getForegroundWindowIdentity = originalGetIdentity;
    system.switchWindowById = originalSwitch;
  }
});

test('observation extension: runtime zoom is zero-dispatch and keeps ROI evidence', async () => {
  const absent = createExecute(runtimeDeps());
  assert.deepEqual(await absent(zoomAction()), {
    outcome: 'no_effect', note: 'zoom_inspect:unavailable', physicalDispatches: 0,
    verification: { roiChanged: null, expectedHit: null, roiOcrChanged: null, fullscreenChanged: null, noise: false, steady: null, steadyPolls: 0, retries: 0, degraded: [] },
  });

  let calls = 0;
  const execute = createExecute(runtimeDeps({
    zoomInspect: { inspect: async input => {
      calls++;
      assert.deepEqual(input, { x: 0.5, y: 0.5, halfSize: 0.15, autoDescend: true });
      return { ok: true, observationDigest: 'c'.repeat(64), frameId: 7, surface: null, windowIdDigest: 'd'.repeat(64) };
    } },
  }));
  const invalid = await execute(zoomAction({ x: Number.NaN, y: 0.5 }));
  assert.equal(invalid.outcome, 'no_effect');
  assert.equal(invalid.physicalDispatches, 0);
  assert.equal(calls, 0);
  const observed = await execute(zoomAction());
  assert.equal(observed.outcome, 'no_effect');
  assert.equal(observed.physicalDispatches, 0);
  assert.deepEqual(observed.observationEvidence, { domain: 'roi', observationDigest: 'c'.repeat(64), afterWindowDigest: 'd'.repeat(64) });
  assert.equal(calls, 1);
});

test('observation extension: runtime zoom capture failure is zero-dispatch error', async () => {
  const execute = createExecute(runtimeDeps({
    zoomInspect: { inspect: async () => ({ ok: false, errorCode: 'capture-failed' }) },
  }));
  const out = await execute(zoomAction());
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, 0);
  assert.equal(out.note, 'zoom_inspect:capture-failed');
});

test('observation extension: runtime switch rejects benign, fuzzy, and absent targets before dispatch', async () => {
  let calls = 0;
  const execute = createExecute(runtimeDeps({
    switchWindow: { switchById: async () => { calls++; return { dispatched: true, handoff: 'verified' }; } },
  }));
  const benign = await execute(switchAction({ windowId: 'win32:2' }, 'benign'));
  assert.equal(benign.outcome, 'no_effect');
  assert.equal(benign.physicalDispatches, 0);
  const fuzzy = await execute(switchAction({ titleKeyword: 'Target' }));
  assert.equal(fuzzy.outcome, 'no_effect');
  assert.equal(fuzzy.physicalDispatches, 0);
  const invalid = await execute(switchAction({ windowId: 'not-a-window' }));
  assert.equal(invalid.outcome, 'no_effect');
  assert.equal(invalid.physicalDispatches, 0);
  assert.equal(calls, 0);

  const absent = createExecute(runtimeDeps());
  const out = await absent(switchAction());
  assert.equal(out.outcome, 'no_effect');
  assert.equal(out.physicalDispatches, 0);
  assert.equal(out.note, 'switch_window:unavailable');
});

test('observation extension: runtime switch requires independent verified handoff and fresh frame', async () => {
  const before = '1'.repeat(64);
  const after = '2'.repeat(64);
  const execute = createExecute(runtimeDeps({
    capture: async () => Buffer.from([2]),
    switchWindow: { switchById: async () => ({ dispatched: true, handoff: 'verified', beforeWindowDigest: before, afterWindowDigest: after, surface: null }) },
  }));
  const out = await execute(switchAction());
  assert.equal(out.outcome, 'progress');
  assert.equal(out.physicalDispatches, 1);
  assert.deepEqual(out.observationEvidence, { domain: 'full-screen', beforeWindowDigest: before, afterWindowDigest: after, handoff: 'verified' });
  assert.equal(out.verification?.fullscreenChanged, true);
});

test('observation extension: runtime switch mismatch keeps dispatch count but never claims progress', async () => {
  const execute = createExecute(runtimeDeps({
    switchWindow: { switchById: async () => ({ dispatched: true, handoff: 'mismatch', beforeWindowDigest: '1'.repeat(64), afterWindowDigest: '2'.repeat(64), surface: null }) },
  }));
  const out = await execute(switchAction());
  assert.equal(out.outcome, 'no_effect');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.note, 'switch_window:handoff-mismatch');
  assert.equal(out.observationEvidence?.handoff, 'mismatch');
});

test('observation extension: runtime switch preflight denial is zero-dispatch and stale dispatch fails closed', async () => {
  const denied = createExecute(runtimeDeps({
    switchWindow: { switchById: async () => ({ dispatched: false, handoff: 'unavailable', errorCode: 'unauthorized', surface: null }) },
  }));
  const deniedOut = await denied(switchAction());
  assert.equal(deniedOut.outcome, 'no_effect');
  assert.equal(deniedOut.physicalDispatches, 0);
  assert.equal(deniedOut.note, 'switch_window:unauthorized');

  let calls = 0;
  const stale = createExecute(runtimeDeps({
    preDispatchFrameHash: async () => HASH_B,
    switchWindow: { switchById: async () => { calls++; return { dispatched: true, handoff: 'verified' }; } },
  }));
  const staleOut = await stale(switchAction());
  assert.equal(staleOut.outcome, 'no_effect');
  assert.equal(staleOut.physicalDispatches, 0);
  assert.equal(staleOut.dispatchFreshness, 'stale');
  assert.equal(calls, 0);
});

test('observation extension: runtime switch port exception leaves dispatch unknown rather than fabricating zero', async () => {
  const execute = createExecute(runtimeDeps({
    switchWindow: { switchById: async () => { throw new Error('offline'); } },
  }));
  const out = await execute(switchAction());
  assert.equal(out.outcome, 'error');
  assert.equal(out.physicalDispatches, undefined);
  assert.equal(out.note, 'switch_window:dispatch-failed');
});

test('observation extension: expected visual effect distinguishes ROI observation from focus change', () => {
  assert.equal(classifyExpectedVisualEffect(zoomAction()), 'no-impact');
  assert.equal(classifyExpectedVisualEffect(switchAction()), 'must-change');
  assert.equal(classifyExpectedVisualEffect(switchAction({ windowId: 'win32:2' }, 'benign')), 'may-change');
  assert.equal(classifyExpectedVisualEffect(switchAction({ titleKeyword: 'Target' })), 'no-impact');
  assert.equal(classifyExpectedVisualEffect(switchAction({ windowId: 'not-a-window' })), 'no-impact');
  assert.equal(classifyExpectedVisualEffect(switchAction({ windowId: 'win32:0' })), 'no-impact');
  assert.equal(classifyExpectedVisualEffect(switchAction({ windowId: 'win32:4294967296' })), 'no-impact');
});

test('observation extension: autoPilot passes ROI evidence into ledger and budget', async () => {
  const ledger = new ObservationActionLedger();
  const budget = new ObservationActionBudget({ maxNoGain: 1 });
  const result = await runAutonomousLoop(loopDeps({ observationActions: ledger, observationBudget: budget }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.observationActions?.total, 1);
  assert.equal(result.observationActions?.records[0]?.observationEvidence?.domain, 'roi');
  assert.equal(result.observationBudget?.usedActions, 1);
  assert.equal(result.observationBudget?.consecutiveNoGain, 0);
  assert.equal(result.trajectory[0]?.observationEvidence?.observationDigest, 'c'.repeat(64));
});

test('observation extension: autoPilot budget gate covers zoom before execution', async () => {
  const budget = new ObservationActionBudget({ maxActions: 1 });
  let executions = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'observe', successCriteria: ['never'], maxSteps: 2 }, () => 1_000),
    observationBudget: budget,
    execute: async () => { executions++; return { outcome: 'no_effect', physicalDispatches: 0 }; },
  }));
  assert.equal(executions, 1);
  assert.equal(result.escalated, true);
  assert.equal(result.trajectory[1]?.action.kind, 'escalate');
  assert.equal(result.trajectory[1]?.action.payload?.budgetReason, 'action-limit');
});
