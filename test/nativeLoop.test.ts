import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NativeLoopMachine,
  NATIVE_LOOP_MAX_TRACE,
  createNativeLoopState,
  reduceNativeLoop,
  type NativeLoopEvent,
} from '../src/autonomy/nativeLoop.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function click(label = 'Save'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 10, y0: 10, x1: 90, y1: 50 }, center: { x: 50, y: 30 } },
    rationale: `click ${label}`,
    expectedEffect: 'state changes',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function lifecycle(): NativeLoopEvent[] {
  const action = click();
  return [
    { type: 'begin', at: 1_000, maxSteps: 4, maxMs: 10_000 },
    { type: 'tick', at: 1_050, step: 0, remainingSteps: 4, remainingMs: 9_950 },
    { type: 'observation', at: 1_100, dhash: 'a'.repeat(16) },
    { type: 'decision', at: 1_200, action, candidates: [action, click('Cancel')], uncertain: false, degraded: false },
    { type: 'gate', at: 1_300, allowed: true, riskTier: 'benign', reason: 'allowed' },
    { type: 'dispatch', at: 1_400, action },
    { type: 'outcome', at: 1_500, outcome: 'progress', physicalDispatches: 1 },
    { type: 'verification', at: 1_600, criteriaEvidence: [{ index: 0, status: 'met' }], finalStateStatus: null },
    { type: 'remember', at: 1_700 },
    { type: 'finish', at: 1_800, status: 'achieved' },
  ];
}

test('native loop: legal lifecycle records explicit phases, payloads, and final status', () => {
  const machine = new NativeLoopMachine();
  for (const event of lifecycle()) machine.dispatch(event);
  const state = machine.snapshot();
  assert.equal(state.phase, 'finished');
  assert.equal(state.status, 'achieved');
  assert.equal(state.cycle, 1);
  assert.equal(state.budget.maxSteps, 4);
  assert.equal(state.budget.elapsedMs, 800);
  assert.equal(state.invariants.length, 0);
  assert.deepEqual(machine.trace().map(entry => entry.type), lifecycle().map(event => event.type));
  assert.ok(machine.trace().every(entry => entry.accepted));
});

test('native loop: illegal transitions preserve phase and append bounded invariants', () => {
  const initial = createNativeLoopState();
  const reduced = reduceNativeLoop(initial, { type: 'observation', at: 1, dhash: 'a' });
  assert.equal(reduced.accepted, false);
  assert.equal(reduced.state.phase, 'idle');
  assert.equal(reduced.state.observation, null);
  assert.match(reduced.state.invariants[0]!, /observation: cannot observe from idle/);
  assert.equal(initial.invariants.length, 0, 'reducer does not mutate its input');
});

test('native loop: tick updates budget without changing phase', () => {
  const machine = new NativeLoopMachine();
  machine.dispatch({ type: 'begin', at: 1_000, maxSteps: 5, maxMs: 2_000 });
  machine.dispatch({ type: 'tick', at: 1_250, step: 2, remainingSteps: 3, remainingMs: 1_750 });
  const state = machine.snapshot();
  assert.equal(state.phase, 'observing');
  assert.equal(state.step, 2);
  assert.equal(state.budget.stepsUsed, 2);
  assert.equal(state.budget.elapsedMs, 250);
  assert.equal(state.budget.remainingSteps, 3);
  assert.equal(state.budget.remainingMs, 1_750);
});

test('native loop: trace is bounded FIFO and snapshots are defensive copies', () => {
  const machine = new NativeLoopMachine();
  machine.dispatch({ type: 'begin', at: 0, maxSteps: 1, maxMs: 100 });
  for (let i = 0; i < NATIVE_LOOP_MAX_TRACE + 10; i++) {
    machine.dispatch({ type: 'tick', at: i + 1, step: i, remainingSteps: 1, remainingMs: 100 - i });
  }
  const trace = machine.trace();
  assert.equal(trace.length, NATIVE_LOOP_MAX_TRACE);
  assert.equal(trace[0]!.seq, 12);
  assert.equal(machine.stats().evictedTraceEntries, 11);
  trace[0]!.detail = 'tampered';
  assert.notEqual(machine.trace()[0]!.detail, 'tampered');
  const state = machine.snapshot();
  state.budget.maxSteps = 999;
  state.invariants.push('tampered');
  assert.equal(machine.snapshot().budget.maxSteps, 1);
  assert.equal(machine.snapshot().invariants.length, 0);
});

test('native loop: reset restores initial state and sequence numbers', () => {
  const machine = new NativeLoopMachine();
  for (const event of lifecycle()) machine.dispatch(event);
  machine.reset();
  assert.equal(machine.snapshot().phase, 'idle');
  assert.equal(machine.trace().length, 0);
  assert.equal(machine.stats().revision, 0);
  machine.dispatch({ type: 'begin', at: 2_000, maxSteps: 2, maxMs: 500 });
  assert.equal(machine.trace()[0]!.seq, 1);
});

test('native loop: malformed events are fail-soft and never throw', () => {
  const machine = new NativeLoopMachine();
  assert.doesNotThrow(() => machine.dispatch(null as never));
  assert.doesNotThrow(() => machine.dispatch({ type: 'unknown', at: 0 } as never));
  assert.equal(machine.snapshot().phase, 'idle');
  assert.equal(machine.snapshot().invariants.length, 2);
  assert.equal(machine.trace().length, 2);
});

test('native loop: trace never retains typed text or approval tokens', () => {
  const machine = new NativeLoopMachine();
  const action: PolicyAction = {
    ...click('Password'),
    kind: 'type',
    payload: { text: 'TOP-SECRET-VALUE', approval_token: 'APR-SECRET-TOKEN' },
  };
  machine.dispatch({ type: 'begin', at: 0, maxSteps: 1, maxMs: 100 });
  machine.dispatch({ type: 'observation', at: 1, dhash: 'a' });
  machine.dispatch({ type: 'decision', at: 2, action, uncertain: false, degraded: false });
  const serialized = JSON.stringify({ state: machine.snapshot(), trace: machine.trace() });
  assert.doesNotMatch(serialized, /TOP-SECRET-VALUE|APR-SECRET-TOKEN/);
});

test('native loop: identical event sequences produce identical state and trace', () => {
  const left = new NativeLoopMachine();
  const right = new NativeLoopMachine();
  for (const event of lifecycle()) left.dispatch(event);
  for (const event of lifecycle()) right.dispatch(event);
  assert.deepEqual(left.snapshot(), right.snapshot());
  assert.deepEqual(left.trace(), right.trace());
});
