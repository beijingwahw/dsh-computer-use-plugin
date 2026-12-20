import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inputHoldVerifierReport,
  isInputHoldAction,
  isPhysicalInputHoldAction,
  type PhysicalInputHoldActionKind,
} from '../src/autonomy/inputHoldVerifier.ts';
import type { ExecOutcome } from '../src/autonomy/runtime.types.ts';

const LIFECYCLE_ID = `IHL-${'a'.repeat(32)}`;

function action(kind: PhysicalInputHoldActionKind) {
  return { kind, payload: {}, rationale: 'test', expectedEffect: 'test', utility: 0.5, riskTier: 'benign' as const };
}

function outcome(overrides: Partial<ExecOutcome> = {}): ExecOutcome {
  return { outcome: 'progress', ...overrides };
}

function anchor(state: string, reasonCode?: string): Record<string, unknown> {
  return {
    lifecycle_id: LIFECYCLE_ID,
    state,
    ...(reasonCode !== undefined ? { reason_code: reasonCode } : {}),
  };
}

test('input-hold verifier: only the four physical lease actions are eligible', () => {
  for (const kind of ['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds'] as const) {
    assert.equal(isPhysicalInputHoldAction(kind), true);
  }
  for (const kind of ['input_holds', 'input_hold_audit', 'click', '', null, undefined]) {
    assert.equal(isPhysicalInputHoldAction(kind), false);
  }
  assert.equal(isInputHoldAction('input_holds'), true);
  assert.equal(isInputHoldAction('input_hold_audit'), true);
  assert.equal(isInputHoldAction('click'), false);
});

test('input-hold verifier: legacy progress without a durable anchor remains a pass', () => {
  for (const kind of ['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds'] as const) {
    const report = inputHoldVerifierReport(action(kind), outcome(), { step: 3, at: 10, surface: 'host:0' });
    assert.equal(report?.status, 'pass');
    assert.equal(report?.summary, 'state=legacy-success');
  }
});

test('input-hold verifier: durable held and released states pass only for matching actions', () => {
  assert.equal(inputHoldVerifierReport(action('hold_key'), outcome({ inputHold: anchor('held') }), { step: 1, at: 10, surface: null })?.status, 'pass');
  assert.equal(inputHoldVerifierReport(action('hold_mouse'), outcome({ inputHold: anchor('held') }), { step: 1, at: 10, surface: null })?.status, 'pass');
  assert.equal(inputHoldVerifierReport(action('release_hold'), outcome({ inputHold: anchor('released') }), { step: 1, at: 10, surface: null })?.status, 'pass');
  assert.equal(inputHoldVerifierReport(action('release_all_holds'), outcome({ inputHold: anchor('released') }), { step: 1, at: 10, surface: null })?.status, 'pass');
  assert.equal(inputHoldVerifierReport(action('hold_key'), outcome({ inputHold: anchor('released') }), { step: 1, at: 10, surface: null })?.status, 'fail');
  assert.equal(inputHoldVerifierReport(action('release_hold'), outcome({ inputHold: anchor('held') }), { step: 1, at: 10, surface: null })?.status, 'fail');
});

test('input-hold verifier: uncertainty and release failure are trusted failures', () => {
  for (const state of ['acquire-unknown', 'release-unknown', 'release-failed', 'release-all-unknown', 'expiry-unverified', 'orphan']) {
    const report = inputHoldVerifierReport(action('release_hold'), outcome({
      outcome: 'error',
      inputHold: anchor(state, state),
    }), { step: 2, at: 20, surface: 'host:0' });
    assert.equal(report?.status, 'fail', state);
    assert.equal(report?.trusted, true);
    assert.equal(report?.independent, true);
  }
});

test('input-hold verifier: non-progress without an anchor fails closed', () => {
  for (const kind of ['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds'] as const) {
    for (const value of ['error', 'no_effect', 'regress'] as const) {
      assert.equal(inputHoldVerifierReport(action(kind), outcome({ outcome: value }), { step: 1, at: 10, surface: null })?.status, 'fail');
    }
  }
});

test('input-hold verifier: malformed durable anchors never authorize a pass', () => {
  const malformed = [
    null,
    {},
    { lifecycle_id: LIFECYCLE_ID, state: 'unknown-state' },
    { lifecycle_id: 'bad-id', state: 'held' },
    { lifecycle_id: LIFECYCLE_ID, state: 'held', reason_code: 'RAW SECRET VALUE' },
  ];
  for (const inputHold of malformed) {
    const report = inputHoldVerifierReport(action('hold_key'), outcome({ inputHold: inputHold as Record<string, unknown> }), { step: 1, at: 10, surface: null });
    assert.equal(report?.status, 'fail');
  }
});

test('input-hold verifier: reports retain only closed secret-safe fields', () => {
  const report = inputHoldVerifierReport(action('hold_key'), outcome({
    outcome: 'error',
    inputHold: {
      ...anchor('acquire-unknown', 'acquire-unknown'),
      hold_id: 'raw-hold-id', target: 'TOP-SECRET-KEY', note: 'secret exception text',
    },
  }), { step: 7, at: 70, surface: ' host:0 ' });
  assert.equal(report?.sourceRef, 'autonomy:input-hold:7');
  assert.equal(report?.surface, 'host:0');
  assert.equal(report?.summary, 'state=acquire-unknown reason=acquire-unknown');
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /raw-hold-id|TOP-SECRET-KEY|secret exception text/);
});

test('input-hold verifier: observational and malformed action inputs produce no report', () => {
  const context = { step: 1, at: 10, surface: null };
  assert.equal(inputHoldVerifierReport({ kind: 'input_holds' }, outcome(), context), null);
  assert.equal(inputHoldVerifierReport({ kind: 'input_hold_audit' }, outcome(), context), null);
  assert.equal(inputHoldVerifierReport(null, outcome(), context), null);
});
