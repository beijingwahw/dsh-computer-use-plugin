import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CompensationLifecycleMachine } from '../src/compensationLifecycle.ts';
import { compensationRecoveryOf, compensationStateAnchor, waitForCompensation } from '../src/compensationRecovery.ts';
import { CompensationTracker } from '../src/compensationTracker.ts';
import { Config as ConfigSchemaValue } from '../src/config.ts';

function machineAt(phase: 'requested' | 'executing' | 'verifying' | 'verified' | 'unverified' | 'degraded' | 'failed' | 'human-attention' | 'finished') {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  machine.dispatch({ kind: 'request', planId: 'ESC-RECOVERY' });
  if (phase === 'requested') return machine;
  machine.dispatch({ kind: 'claim', at: 2_001 });
  if (phase === 'executing') {
    machine.dispatch({ kind: 'step-start', at: 2_002, stepIndex: 0, stepMethod: 'hotkey' });
    return machine;
  }
  machine.dispatch({ kind: 'step-start', at: 2_002, stepIndex: 0, stepMethod: 'hotkey' });
  if (phase === 'degraded') {
    machine.dispatch({ kind: 'degrade', at: 2_003, reason: 'no-executor-port' });
    return machine;
  }
  machine.dispatch({ kind: 'step-ok', at: 2_003, stepIndex: 0, stepMethod: 'hotkey' });
  machine.dispatch({ kind: 'verify-start', at: 2_004 });
  if (phase === 'verifying') return machine;
  if (phase === 'verified') machine.dispatch({ kind: 'verify-pass', at: 2_005 });
  if (phase === 'unverified') machine.dispatch({ kind: 'verify-unavailable', at: 2_005 });
  if (phase === 'failed' || phase === 'human-attention') {
    machine.dispatch({ kind: 'verify-fail', at: 2_005 });
    if (phase === 'human-attention') machine.dispatch({ kind: 'escalate', at: 2_006 });
    return machine;
  }
  if (phase === 'finished') machine.dispatch({ kind: 'finish', at: 2_006 });
  return machine;
}

test('compensation recovery: in-flight phases require waiting', () => {
  for (const phase of ['requested', 'executing', 'verifying'] as const) {
    const recovery = compensationRecoveryOf(machineAt(phase).snapshot());
    assert.equal(recovery?.disposition, 'wait');
    assert.equal(recovery?.reasonCode, 'compensation-in-flight');
  }
});

test('compensation recovery: verified compensation allows a fresh retry decision', () => {
  const recovery = compensationRecoveryOf(machineAt('verified').snapshot());
  assert.equal(recovery?.disposition, 'retry-allowed');
  assert.equal(recovery?.reasonCode, 'compensation-verified');
});

test('compensation recovery: unverified and degraded compensation block blind retry', () => {
  const unverified = compensationRecoveryOf(machineAt('unverified').snapshot());
  assert.equal(unverified?.disposition, 'blocked');
  assert.equal(unverified?.reasonCode, 'compensation-unverified');
  const degraded = compensationRecoveryOf(machineAt('degraded').snapshot());
  assert.equal(degraded?.disposition, 'blocked');
  assert.equal(degraded?.reasonCode, 'compensation-degraded');
});

test('compensation recovery: failed and human-attention states require a human', () => {
  const failed = compensationRecoveryOf(machineAt('human-attention').snapshot());
  assert.equal(failed?.disposition, 'human-required');
  assert.equal(failed?.reasonCode, 'compensation-human-attention');
  assert.equal(failed?.acknowledgedAt, null);
});

test('compensation recovery: finished snapshots preserve their outcome', () => {
  const machine = machineAt('verified');
  machine.dispatch({ kind: 'finish', at: 2_006 });
  const recovery = compensationRecoveryOf(machine.snapshot());
  assert.equal(recovery?.status, 'finished');
  assert.equal(recovery?.disposition, 'retry-allowed');
});

test('compensation recovery: missing or malformed status fails closed', () => {
  assert.equal(compensationRecoveryOf(null), null);
  assert.equal(compensationRecoveryOf({ planId: '', phase: 'verified' } as never), null);
  assert.equal(compensationRecoveryOf({ planId: 'ESC-X', phase: 'idle' } as never)?.disposition, 'unknown');
});

test('compensation recovery: output excludes trace text and secrets', () => {
  const machine = new CompensationLifecycleMachine({ now: () => 2_000 });
  machine.dispatch({
    kind: 'request',
    planId: 'ESC-SAFE',
    actionKey: 'click:TOP-SECRET-VALUE',
    tokenId: 'APR-SECRET-TOKEN',
    reason: 'free text password=TOP-SECRET-VALUE',
  });
  const recovery = compensationRecoveryOf(machine.snapshot());
  const serialized = JSON.stringify(recovery);
  assert.doesNotMatch(serialized, /TOP-SECRET|APR-SECRET|free text/);
  assert.deepEqual(Object.keys(recovery!).sort(), ['acknowledgedAt', 'disposition', 'planId', 'reasonCode', 'status']);
});

test('compensation recovery: bounded wait returns terminal early and current snapshot on timeout', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  const receipt = tracker.track({ planId: 'ESC-WAIT' });
  tracker.record({ kind: 'claim', planId: 'ESC-WAIT' });
  tracker.record({ kind: 'step-start', planId: 'ESC-WAIT', stepIndex: 0, stepMethod: 'hotkey' });
  tracker.record({ kind: 'verify-start', planId: 'ESC-WAIT' });
  tracker.record({ kind: 'verify-pass', planId: 'ESC-WAIT' });
  assert.equal((await waitForCompensation(receipt, 1_000)).phase, 'verified');

  const pending = tracker.track({ planId: 'ESC-TIMEOUT' });
  assert.equal((await waitForCompensation(pending, 5)).phase, 'requested');
  assert.equal((await waitForCompensation(pending, 0)).phase, 'requested');
});

test('compensation recovery: wait config defaults to zero and enforces bounds', () => {
  const resolve = (value: unknown): Record<string, unknown> =>
    (ConfigSchemaValue as unknown as (input: unknown) => Record<string, unknown>)(value);
  assert.equal(resolve({}).actionSpineCompensationWaitMs, 0);
  assert.equal(resolve({ actionSpineCompensationWaitMs: 5_000 }).actionSpineCompensationWaitMs, 5_000);
  assert.throws(() => resolve({ actionSpineCompensationWaitMs: -1 }), /expected number/);
  assert.throws(() => resolve({ actionSpineCompensationWaitMs: 5_001 }), /expected number/);
});

test('compensation recovery: state anchor is compact, disposition-aware, and secret-safe', () => {
  assert.deepEqual(compensationStateAnchor(undefined), {});
  const tracker = new CompensationTracker({ now: () => 2_000 });
  const receipt = tracker.track({
    planId: 'ESC-ANCHOR',
    actionKey: 'click:TOP-SECRET-VALUE',
    tokenId: 'APR-SECRET-TOKEN',
    reasonCode: 'free text password=TOP-SECRET-VALUE',
  });
  assert.deepEqual(compensationStateAnchor(receipt), {
    compensation: {
      plan_id: 'ESC-ANCHOR',
      status: 'requested',
      disposition: 'wait',
      reason_code: 'compensation-in-flight',
    },
  });
  tracker.record({ kind: 'claim', planId: 'ESC-ANCHOR' });
  tracker.record({ kind: 'step-start', planId: 'ESC-ANCHOR', stepIndex: 0, stepMethod: 'hotkey' });
  tracker.record({ kind: 'verify-start', planId: 'ESC-ANCHOR' });
  tracker.record({ kind: 'verify-pass', planId: 'ESC-ANCHOR' });
  const anchor = compensationStateAnchor(receipt);
  assert.deepEqual(anchor, {
    compensation: {
      plan_id: 'ESC-ANCHOR',
      status: 'verified',
      disposition: 'retry-allowed',
      reason_code: 'compensation-verified',
    },
  });
  assert.doesNotMatch(JSON.stringify(anchor), /TOP-SECRET|APR-SECRET|free text/);
});
