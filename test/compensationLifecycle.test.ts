import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CompensationLifecycleMachine,
  COMPENSATION_LIFECYCLE_MAX_TRACE,
  type CompensationLifecycleEventInput,
} from '../src/compensationLifecycle.ts';

function request(planId = 'ESC-1'): CompensationLifecycleEventInput {
  return { kind: 'request', planId, at: 1_000, actionKey: 'click:delete', tokenId: 'abcdef12' };
}

function verifiedLifecycle(): CompensationLifecycleEventInput[] {
  return [
    request(),
    { kind: 'claim', at: 1_010, trigger: 'acceptance-failed' },
    { kind: 'step-start', at: 1_020, stepIndex: 0, stepMethod: 'hotkey' },
    { kind: 'step-ok', at: 1_030, stepIndex: 0, stepMethod: 'hotkey' },
    { kind: 'verify-start', at: 1_040 },
    { kind: 'verify-pass', at: 1_050 },
    { kind: 'finish', at: 1_060 },
  ];
}

test('compensation lifecycle: legal path records explicit phases and verified outcome', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  for (const event of verifiedLifecycle()) assert.equal(machine.dispatch(event), true);
  const snapshot = machine.snapshot();
  assert.equal(snapshot.phase, 'finished');
  assert.equal(snapshot.outcome, 'verified');
  assert.equal(snapshot.verification, 'passed');
  assert.equal(snapshot.executedSteps, 1);
  assert.equal(snapshot.lastStepMethod, 'hotkey');
  assert.equal(snapshot.humanAttention, false);
  assert.deepEqual(snapshot.invariants, []);
  assert.deepEqual(snapshot.trace.map(event => event.kind), verifiedLifecycle().map(event => event.kind));
});

test('compensation lifecycle: illegal transitions preserve phase and append invariants', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  assert.equal(machine.dispatch({ kind: 'claim', at: 1 }), false);
  assert.equal(machine.snapshot().phase, 'idle');
  assert.match(machine.snapshot().invariants[0]!, /request must precede/);
  assert.equal(machine.dispatch(request()), true);
  assert.equal(machine.dispatch({ kind: 'verify-pass', at: 2 }), false);
  assert.equal(machine.snapshot().phase, 'requested');
  assert.match(machine.snapshot().invariants[1]!, /cannot verify-pass from requested/);
});

test('compensation lifecycle: request and terminal events are idempotent', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  assert.equal(machine.dispatch(request()), true);
  assert.equal(machine.dispatch(request()), true);
  assert.equal(machine.snapshot().stats.requests, 1);
  assert.equal(machine.snapshot().trace.filter(event => event.kind === 'request').length, 1);
  assert.equal(machine.dispatch(request('ESC-2')), false);

  machine.dispatch({ kind: 'claim', at: 1 });
  machine.dispatch({ kind: 'step-start', at: 2, stepIndex: 0, stepMethod: 'hotkey' });
  machine.dispatch({ kind: 'verify-start', at: 3 });
  assert.equal(machine.dispatch({ kind: 'verify-pass', at: 4 }), true);
  assert.equal(machine.dispatch({ kind: 'verify-pass', at: 5 }), true);
  assert.equal(machine.snapshot().trace.filter(event => event.kind === 'verify-pass').length, 1);
  assert.equal(machine.dispatch({ kind: 'finish', at: 6 }), true);
  assert.equal(machine.dispatch({ kind: 'finish', at: 7 }), true);
  assert.equal(machine.snapshot().trace.filter(event => event.kind === 'finish').length, 1);
});

test('compensation lifecycle: plan id mismatch cannot mutate another plan', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  machine.dispatch(request('ESC-A'));
  assert.equal(machine.dispatch({ kind: 'claim', planId: 'ESC-B', at: 1 }), false);
  assert.equal(machine.snapshot().phase, 'requested');
  assert.equal(machine.snapshot().planId, 'ESC-A');
  assert.match(machine.snapshot().invariants[0]!, /planId mismatch/);
});

test('compensation lifecycle: unavailable verification is distinct from failure', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  machine.dispatch(request());
  machine.dispatch({ kind: 'claim', at: 1 });
  machine.dispatch({ kind: 'step-start', at: 2, stepIndex: 0, stepMethod: 'menu' });
  machine.dispatch({ kind: 'verify-start', at: 3 });
  machine.dispatch({ kind: 'verify-unavailable', at: 4 });
  assert.equal(machine.snapshot().outcome, 'unverified');
  assert.equal(machine.snapshot().verification, 'unavailable');
  assert.equal(machine.snapshot().humanAttention, false);
});

test('compensation lifecycle: failure escalates to persistent human attention and acknowledgement', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  machine.dispatch(request());
  machine.dispatch({ kind: 'claim', at: 1 });
  machine.dispatch({ kind: 'step-start', at: 2, stepIndex: 0, stepMethod: 'hotkey' });
  machine.dispatch({ kind: 'step-failed', at: 3, reason: 'executor-denied' });
  assert.equal(machine.snapshot().outcome, 'failed');
  assert.equal(machine.dispatch({ kind: 'finish', at: 4 }), false);
  machine.dispatch({ kind: 'escalate', at: 5, reason: 'human-required' });
  assert.equal(machine.snapshot().phase, 'human-attention');
  assert.equal(machine.snapshot().humanAttention, true);
  machine.dispatch({ kind: 'acknowledge', at: 6 });
  assert.equal(machine.snapshot().acknowledgedAt, 6);
  machine.dispatch({ kind: 'finish', at: 7 });
  assert.equal(machine.snapshot().phase, 'finished');
  assert.equal(machine.snapshot().outcome, 'human-attention');
  assert.equal(machine.snapshot().humanAttention, true);
});

test('compensation lifecycle: trace is bounded FIFO and snapshots are defensive copies', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000, maxTrace: 4, maxInvariants: 2 });
  machine.dispatch(request());
  machine.dispatch({ kind: 'claim', at: 1 });
  for (let index = 0; index < 8; index++) {
    machine.dispatch({ kind: 'step-start', at: index + 2, stepIndex: index, stepMethod: 'custom' });
    machine.dispatch({ kind: 'step-ok', at: index + 2, stepIndex: index, stepMethod: 'custom' });
  }
  const snapshot = machine.snapshot();
  assert.equal(snapshot.trace.length, 4);
  assert.equal(snapshot.stats.evictedTraceEntries, 14);
  assert.equal(snapshot.trace[0]!.seq, 15);
  snapshot.trace[0]!.reason = 'tampered';
  snapshot.invariants.push('tampered');
  assert.notEqual(machine.snapshot().trace[0]!.reason, 'tampered');
  assert.deepEqual(machine.snapshot().invariants, []);
});

test('compensation lifecycle: malformed input is fail-soft and secrets are not retained', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  assert.doesNotThrow(() => machine.dispatch(null as never));
  assert.doesNotThrow(() => machine.dispatch({ kind: 'unknown', at: 0 } as never));
  assert.equal(machine.snapshot().invariants.length, 2);
  machine.reset();
  machine.dispatch({
    ...request('ESC-SECRET'),
    actionKey: 'click:TOP-SECRET-VALUE',
    tokenId: 'APR-SECRET-TOKEN',
    reason: 'free text password=TOP-SECRET-VALUE',
  });
  const serialized = JSON.stringify(machine.snapshot());
  assert.doesNotMatch(serialized, /TOP-SECRET-VALUE|APR-SECRET-TOKEN|free text/);
  assert.equal(machine.snapshot().trace[0]?.reason, 'invalid-reason');
});

test('compensation lifecycle: reset restores idle state and sequence numbers', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  for (const event of verifiedLifecycle()) machine.dispatch(event);
  machine.reset();
  assert.equal(machine.snapshot().phase, 'idle');
  assert.equal(machine.snapshot().planId, null);
  assert.equal(machine.snapshot().trace.length, 0);
  machine.dispatch(request('ESC-RESET'));
  assert.equal(machine.snapshot().trace[0]?.seq, 1);
});
