import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDurableInputHoldLifecycleId,
  durableInputHoldRef,
  durableInputHoldTargetDigest,
  recoverDurableInputHoldEvents,
  sanitizeDurableInputHoldEvent,
  type DurableInputHoldEvent,
  type DurableInputHoldWalRow,
  type InputHoldEventType,
} from '../src/inputHoldLifecycle.ts';

const ID = `IHL-${'a'.repeat(32)}`;
const OTHER_ID = `IHL-${'b'.repeat(32)}`;
const THIRD_ID = `IHL-${'c'.repeat(32)}`;
const DIGEST = '0123456789abcdef';
const OTHER_DIGEST = 'fedcba9876543210';
const HOLD_REF = '0011223344556677';
const OTHER_HOLD_REF = '8899aabbccddeeff';
const HASH = '0'.repeat(64);

function rawEvent(type: InputHoldEventType, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    v: 1,
    holdLifecycleId: ID,
    event: type,
    at: 1_000,
    kind: 'key',
    targetDigest: DIGEST,
    surface: 'host:0',
  };
  if (type === 'acquire-intent' || type === 'acquired') Object.assign(base, { ttlMs: 1_000, expiresAt: 2_000 });
  if (type === 'acquired') base.holdRef = HOLD_REF;
  if (type === 'release-intent') base.holdRef = HOLD_REF;
  if (type === 'released' || type === 'release-failed' || type === 'expiry-observed') {
    Object.assign(base, { holdRef: HOLD_REF, reasonCode: type });
  }
  if (type === 'release-all-intent') {
    delete base.kind;
    delete base.targetDigest;
    base.reasonCode = 'cleanup';
  }
  if (type === 'release-all-completed') {
    delete base.kind;
    delete base.targetDigest;
    Object.assign(base, { reasonCode: 'cleanup', releasedCount: 1 });
  }
  return { ...base, ...overrides };
}

function event(type: InputHoldEventType, overrides: Record<string, unknown> = {}): DurableInputHoldEvent {
  return rawEvent(type, overrides) as unknown as DurableInputHoldEvent;
}

function row(seq: number, value: DurableInputHoldEvent): DurableInputHoldWalRow {
  return { seq, hash: HASH, event: value };
}

function rows(...values: DurableInputHoldEvent[]): DurableInputHoldWalRow[] {
  return values.map((value, index) => row(index + 1, value));
}

test('input hold sanitizer accepts the closed schema and rejects malformed or secret-bearing rows', () => {
  const types: InputHoldEventType[] = [
    'acquire-intent', 'acquired', 'release-intent', 'released', 'release-failed',
    'expiry-observed', 'release-all-intent', 'release-all-completed',
  ];
  for (const type of types) assert.notEqual(sanitizeDurableInputHoldEvent(rawEvent(type)), null, type);

  const invalid: unknown[] = [
    null,
    [],
    { ...rawEvent('acquire-intent'), holdId: 'raw-hold-id' },
    { ...rawEvent('acquire-intent'), target: 'Ctrl+Secret' },
    { ...rawEvent('acquire-intent'), typedText: 'secret-text' },
    { ...rawEvent('acquire-intent'), url: 'https://secret.example' },
    { ...rawEvent('acquire-intent'), holdLifecycleId: 'IHL-short' },
    { ...rawEvent('acquire-intent'), surface: ' host:0' },
    { ...rawEvent('acquire-intent'), event: 'unknown' },
    { ...rawEvent('acquire-intent'), at: -1 },
    { ...rawEvent('acquire-intent'), at: 1.5 },
    { ...rawEvent('acquire-intent'), kind: 'keyboard' },
    { ...rawEvent('acquire-intent'), targetDigest: 'not-a-digest' },
    { ...rawEvent('acquired'), holdRef: 'raw-hold-ref' },
    { ...rawEvent('released'), reasonCode: 'Bad Reason' },
    { ...rawEvent('acquire-intent'), ttlMs: 0 },
    { ...rawEvent('acquire-intent'), ttlMs: 120_001 },
    { ...rawEvent('acquire-intent'), expiresAt: 1_000 },
    { ...rawEvent('acquire-intent'), holdRef: HOLD_REF },
    { ...rawEvent('acquired'), holdRef: undefined },
    { ...rawEvent('release-intent'), holdRef: undefined },
    { ...rawEvent('released'), reasonCode: undefined },
    { ...rawEvent('released'), releasedCount: 1 },
    { ...rawEvent('release-all-intent'), kind: 'key' },
    { ...rawEvent('release-all-intent'), targetDigest: DIGEST },
    { ...rawEvent('release-all-completed'), releasedCount: undefined },
    { ...rawEvent('release-all-completed'), releasedCount: 9 },
  ];
  for (const value of invalid) assert.equal(sanitizeDurableInputHoldEvent(value), null, JSON.stringify(value));
});

test('hold correlation helpers are deterministic, bounded and do not retain raw targets or ids', () => {
  assert.match(createDurableInputHoldLifecycleId(), /^IHL-[0-9a-f]{32}$/);
  assert.notEqual(createDurableInputHoldLifecycleId(), createDurableInputHoldLifecycleId());
  const digest = durableInputHoldTargetDigest('  Ctrl+Secret  ');
  assert.match(digest, /^[0-9a-f]{16}$/);
  assert.equal(digest, durableInputHoldTargetDigest('ctrl+secret'));
  assert.equal(digest.includes('Ctrl+Secret'), false);
  const ref = durableInputHoldRef('raw-hold-id');
  assert.match(ref, /^[0-9a-f]{16}$/);
  assert.equal(ref, durableInputHoldRef('raw-hold-id'));
  assert.equal(ref.includes('raw-hold-id'), false);
});

test('recovery classifies every open and terminal hold state with a safe recommendation', () => {
  const cases: Array<[DurableInputHoldEvent[], number, string, string]> = [
    [[event('acquire-intent')], 1_500, 'acquire-unknown', 'inspect-input-holds'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 })], 1_500, 'held', 'release-required'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 })], 2_001, 'expiry-unverified', 'inspect-input-holds'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 }), event('expiry-observed', { at: 2_100 })], 2_100, 'expiry-unverified', 'inspect-input-holds'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 }), event('release-intent', { at: 1_200 })], 1_500, 'release-unknown', 'inspect-input-holds'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 }), event('release-intent', { at: 1_200 }), event('release-failed', { at: 1_300 })], 1_500, 'release-failed', 'human-review-required'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 }), event('release-intent', { at: 1_200 }), event('released', { at: 1_300 })], 1_500, 'released', 'none'],
    [[event('acquire-intent'), event('acquired', { at: 1_100 }), event('release-intent', { at: 1_200 }), event('release-failed', { at: 1_300 }), event('release-intent', { at: 1_400 }), event('released', { at: 1_500 })], 1_500, 'released', 'none'],
  ];
  for (const [events, now, classification, recommendedAction] of cases) {
    const report = recoverDurableInputHoldEvents(rows(...events), { now });
    assert.equal(report.ok, true, JSON.stringify(report.integrityIssues));
    assert.equal(report.holds[0]?.classification, classification);
    assert.equal(report.holds[0]?.recommendedAction, recommendedAction);
  }
});

test('recovery isolates orphan, incomplete, duplicate, illegal and identity-mismatched histories', () => {
  const orphan = recoverDurableInputHoldEvents(rows(event('acquired')));
  assert.equal(orphan.holds[0]?.classification, 'orphan');
  assert.ok(orphan.integrityIssues.some(issue => issue.code === 'orphan-event'));

  const incomplete = recoverDurableInputHoldEvents(rows(event('acquired')), { incompleteHistory: true });
  assert.equal(incomplete.holds[0]?.classification, 'incomplete');
  assert.ok(incomplete.integrityIssues.some(issue => issue.code === 'incomplete-history'));

  const duplicate = recoverDurableInputHoldEvents(rows(
    event('acquire-intent'), event('acquired', { at: 1_100 }), event('release-intent', { at: 1_200 }),
    event('released', { at: 1_300 }), event('released', { at: 1_400 }),
  ));
  assert.equal(duplicate.holds[0]?.classification, 'duplicate');
  assert.ok(duplicate.integrityIssues.some(issue => issue.code === 'duplicate-terminal'));

  const duplicateStage = recoverDurableInputHoldEvents(rows(event('acquire-intent'), event('acquire-intent', { at: 1_100 })));
  assert.equal(duplicateStage.ok, false);
  assert.ok(duplicateStage.integrityIssues.some(issue => issue.code === 'duplicate-stage'));

  const illegal = recoverDurableInputHoldEvents(rows(event('acquire-intent'), event('release-intent', { at: 1_100 })));
  assert.equal(illegal.ok, false);
  assert.ok(illegal.integrityIssues.some(issue => issue.code === 'illegal-transition'));

  const mismatch = recoverDurableInputHoldEvents(rows(event('acquire-intent'), event('acquired', { at: 1_100, targetDigest: OTHER_DIGEST })));
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.integrityIssues.some(issue => issue.code === 'identity-mismatch'));
  assert.equal(mismatch.holds[0]?.classification, 'acquire-unknown');

  const timestampRegression = recoverDurableInputHoldEvents(rows(
    event('acquire-intent', { at: 1_000 }), event('acquired', { at: 999 }),
  ));
  assert.equal(timestampRegression.ok, false);
  assert.ok(timestampRegression.integrityIssues.some(issue => issue.code === 'timestamp-regression'));
  assert.equal(timestampRegression.holds[0]?.classification, 'acquire-unknown');
});

test('release-all closes only known active holds and reports malformed batch history', () => {
  const batch = recoverDurableInputHoldEvents(rows(
    event('acquire-intent'),
    event('acquired', { at: 1_100 }),
    event('acquire-intent', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST }),
    event('acquired', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, holdRef: OTHER_HOLD_REF, at: 1_200 }),
    event('release-all-intent', { holdLifecycleId: THIRD_ID, at: 1_300 }),
    event('release-all-completed', { holdLifecycleId: THIRD_ID, at: 1_400, releasedCount: 2 }),
  ));
  assert.equal(batch.ok, true, JSON.stringify(batch.integrityIssues));
  assert.deepEqual(batch.holds.map(item => item.classification), ['released', 'released']);
  assert.ok(batch.holds.every(item => item.reasonCode === 'cleanup'));

  const countMismatch = recoverDurableInputHoldEvents(rows(
    event('acquire-intent'),
    event('acquired', { at: 1_100 }),
    event('acquire-intent', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST }),
    event('acquired', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, holdRef: OTHER_HOLD_REF, at: 1_200 }),
    event('release-all-intent', { holdLifecycleId: THIRD_ID, at: 1_300 }),
    event('release-all-completed', { holdLifecycleId: THIRD_ID, at: 1_400, releasedCount: 1 }),
  ));
  assert.equal(countMismatch.ok, false);
  assert.ok(countMismatch.integrityIssues.some(issue => issue.code === 'release-all-count-mismatch'));
  assert.deepEqual(countMismatch.holds.map(item => item.classification), ['held', 'held']);

  const orphanBatch = recoverDurableInputHoldEvents(rows(
    event('acquire-intent'), event('acquired', { at: 1_100 }),
    event('release-all-completed', { holdLifecycleId: THIRD_ID, at: 1_200 }),
  ));
  assert.equal(orphanBatch.ok, false);
  assert.ok(orphanBatch.integrityIssues.some(issue => issue.code === 'orphan-release-all'));
  assert.equal(orphanBatch.holds[0]?.classification, 'held');

  const duplicateIntent = recoverDurableInputHoldEvents(rows(
    event('release-all-intent', { holdLifecycleId: THIRD_ID }),
    event('release-all-intent', { holdLifecycleId: THIRD_ID, at: 1_100 }),
  ));
  assert.equal(duplicateIntent.ok, false);
  assert.ok(duplicateIntent.integrityIssues.some(issue => issue.code === 'duplicate-release-all-intent'));

  const regressedBatch = recoverDurableInputHoldEvents(rows(
    event('acquire-intent'), event('acquired', { at: 1_100 }),
    event('release-all-intent', { holdLifecycleId: THIRD_ID, at: 1_300 }),
    event('release-all-completed', { holdLifecycleId: THIRD_ID, at: 1_200, releasedCount: 1 }),
  ));
  assert.equal(regressedBatch.ok, false);
  assert.ok(regressedBatch.integrityIssues.some(issue => issue.code === 'timestamp-regression'));
  assert.equal(regressedBatch.holds[0]?.classification, 'held');
});

test('recovery is bounded, deterministic, input-immutable and secret-safe', () => {
  const input = rows(
    event('acquire-intent', { holdLifecycleId: THIRD_ID, targetDigest: OTHER_DIGEST, at: 300 }),
    event('acquire-intent', { holdLifecycleId: ID, at: 100 }),
    event('acquire-intent', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, at: 200 }),
  );
  const before = JSON.stringify(input);
  const report = recoverDurableInputHoldEvents(input, { maxHolds: 2, now: 500 });
  assert.equal(JSON.stringify(input), before);
  assert.equal(report.evicted, 1);
  assert.equal(report.holds.length, 2);
  assert.deepEqual(report.holds.map(item => item.holdLifecycleId), [ID, OTHER_ID]);
  assert.equal(report.ok, false);

  const invalidRows = Array.from({ length: 60 }, (_, index) => ({ ...row(index + 1, event('acquire-intent')), hash: 'bad' }));
  const boundedIssues = recoverDurableInputHoldEvents(invalidRows);
  assert.equal(boundedIssues.integrityIssues.length, 50);

  const secretInput = rows(
    event('acquire-intent', { targetDigest: durableInputHoldTargetDigest('Ctrl+Secret') }),
    event('acquired', { at: 1_100, targetDigest: durableInputHoldTargetDigest('Ctrl+Secret'), holdRef: durableInputHoldRef('raw-hold-id') }),
  );
  const secretReport = recoverDurableInputHoldEvents(secretInput, { now: 1_500 });
  const serialized = JSON.stringify(secretReport);
  assert.equal(serialized.includes('Ctrl+Secret'), false);
  assert.equal(serialized.includes('raw-hold-id'), false);
  assert.equal(serialized.includes('secret-text'), false);
  assert.deepEqual(recoverDurableInputHoldEvents([], { now: 1 }), { ok: true, holds: [], integrityIssues: [], evicted: 0 });
});
