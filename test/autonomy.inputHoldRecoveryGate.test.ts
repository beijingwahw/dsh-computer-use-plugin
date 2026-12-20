import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InputHoldRecovery, InputHoldRecoveryClass } from '../src/inputHoldLifecycle.ts';
import type { DurableInputHoldRecoveryQueryResult } from '../src/inputHoldRecovery.ts';
import {
  evaluateAutonomyInputHoldRecoveryGate,
  reviewAutonomyInputHoldRecovery,
} from '../src/autonomy/inputHoldRecoveryGate.ts';

const CAPABILITY: DurableInputHoldRecoveryQueryResult['state_anchor']['capability'] = {
  level: 'file-fsync',
  singleWriter: true,
  platform: 'win32',
  directoryFsync: 'unsupported',
  lock: 'acquired',
  adopted: true,
  walTip: 'a'.repeat(64),
  walSeq: 2,
  boot: 1,
  incompleteHistory: false,
};

function hold(classification: InputHoldRecoveryClass, overrides: Partial<InputHoldRecovery> = {}): InputHoldRecovery {
  return {
    holdLifecycleId: `IHL-${'a'.repeat(32)}`,
    classification,
    recommendedAction: classification === 'released' ? 'none' : 'inspect-input-holds',
    kind: 'key',
    targetDigest: '0123456789abcdef',
    holdRef: '0011223344556677',
    ttlMs: 1_000,
    expiresAt: 2_000,
    surface: 'host:0',
    firstAt: 1_000,
    lastAt: 1_100,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

function queryResult(holds: InputHoldRecovery[], overrides: Partial<DurableInputHoldRecoveryQueryResult> = {}): DurableInputHoldRecoveryQueryResult {
  const unresolved = holds.filter(item => item.classification !== 'released').length;
  return {
    status: unresolved > 0 ? 'DEGRADED' : 'SUCCESS',
    state_anchor: {
      durable: true,
      capability: { ...CAPABILITY },
      counts: {
        total: holds.length,
        acquire_unknown: holds.filter(item => item.classification === 'acquire-unknown').length,
        held: holds.filter(item => item.classification === 'held').length,
        expiry_unverified: holds.filter(item => item.classification === 'expiry-unverified').length,
        release_unknown: holds.filter(item => item.classification === 'release-unknown').length,
        release_failed: holds.filter(item => item.classification === 'release-failed').length,
        released: holds.filter(item => item.classification === 'released').length,
        orphan: holds.filter(item => item.classification === 'orphan').length,
        duplicate: holds.filter(item => item.classification === 'duplicate').length,
        incomplete: holds.filter(item => item.classification === 'incomplete').length,
      },
      quarantined: 0,
      evicted: 0,
      truncated: false,
    },
    holds,
    integrity_issues: [],
    next_step: 'test',
    ...overrides,
  };
}

test('input-hold recovery gate allows clean or released history', () => {
  assert.deepEqual(evaluateAutonomyInputHoldRecoveryGate({ query: () => queryResult([]) }), { ok: true, pending: [] });
  assert.deepEqual(evaluateAutonomyInputHoldRecoveryGate({ query: () => queryResult([hold('released')]) }), { ok: true, pending: [] });
});

test('input-hold recovery gate blocks every unresolved class except expiry-unverified', () => {
  const cases: Array<[InputHoldRecoveryClass, string]> = [
    ['acquire-unknown', 'input-hold-acquire-unknown'],
    ['held', 'input-hold-still-held'],
    ['release-unknown', 'input-hold-release-unknown'],
    ['release-failed', 'input-hold-release-failed'],
  ];
  for (const [classification, reasonCode] of cases) {
    const decision = evaluateAutonomyInputHoldRecoveryGate({ query: () => queryResult([hold(classification)]) });
    assert.equal(decision.ok, false, classification);
    assert.equal(!decision.ok && decision.kind, 'human-review', classification);
    assert.equal(!decision.ok && decision.reasonCode, reasonCode, classification);
  }
  for (const classification of ['orphan', 'duplicate', 'incomplete'] as const) {
    const decision = evaluateAutonomyInputHoldRecoveryGate({ query: () => queryResult([hold(classification)]) });
    assert.equal(decision.ok, false, classification);
    assert.equal(!decision.ok && decision.kind, 'integrity', classification);
  }
});

test('input-hold recovery gate returns only expiry-unverified records for physical review', () => {
  const pending = hold('expiry-unverified', { lastAt: 1_500 });
  const decision = evaluateAutonomyInputHoldRecoveryGate({
    query: () => queryResult([hold('released'), pending]),
  });
  assert.deepEqual(decision, { ok: true, pending: [pending] });
});

test('input-hold recovery gate fails closed on unreadable or integrity-unknown history', () => {
  const throwing = evaluateAutonomyInputHoldRecoveryGate({ query: () => { throw new Error('secret path'); } });
  assert.equal(throwing.ok, false);
  assert.equal(!throwing.ok && throwing.reasonCode, 'input-hold-history-unreadable');
  assert.equal(JSON.stringify(throwing).includes('secret path'), false);

  const base = queryResult([]);
  const variants: DurableInputHoldRecoveryQueryResult[] = [
    { ...base, status: 'FAILED', error: 'wal-missing' },
    { ...base, state_anchor: { ...base.state_anchor, quarantined: 1 } },
    { ...base, state_anchor: { ...base.state_anchor, evicted: 1 } },
    { ...base, state_anchor: { ...base.state_anchor, truncated: true } },
    { ...base, integrity_issues: [{ code: 'incomplete-history' }] },
    { ...base, state_anchor: { ...base.state_anchor, capability: { ...CAPABILITY, incompleteHistory: true } } },
    { ...base, state_anchor: { ...base.state_anchor, capability: { ...CAPABILITY, directoryFsync: 'failed' } } },
  ];
  for (const variant of variants) {
    const decision = evaluateAutonomyInputHoldRecoveryGate({ query: () => variant });
    assert.equal(decision.ok, false);
    assert.equal(!decision.ok && decision.kind, 'integrity');
  }
});

test('fresh empty host active holds acknowledge expiry-unverified without closing WAL facts', async () => {
  const pending = hold('expiry-unverified', { lastAt: 1_500 });
  const decision = await reviewAutonomyInputHoldRecovery({
    pending: [pending],
    getInputHolds: async () => [],
    surface: 'host:0',
    snapshotTakenAt: 1_500,
  });
  assert.deepEqual(decision, { ok: true });
  assert.equal(pending.classification, 'expiry-unverified');
});

test('active physical holds block autonomous dispatch', async () => {
  const decision = await reviewAutonomyInputHoldRecovery({
    pending: [hold('expiry-unverified')],
    getInputHolds: async () => [{ hold_id: 'raw-hold-id', kind: 'key', target: 'ctrl', ttl_ms: 1_000, remaining_ms: 100 }],
    surface: 'host:0',
    snapshotTakenAt: 2_000,
  });
  assert.equal(decision.ok, false);
  assert.equal(!decision.ok && decision.reasonCode, 'input-holds-still-active');
  assert.equal(JSON.stringify(decision).includes('raw-hold-id'), false);
});

test('unreadable or malformed physical hold state blocks autonomous dispatch', async () => {
  const thrown = await reviewAutonomyInputHoldRecovery({
    pending: [hold('expiry-unverified')],
    getInputHolds: async () => { throw new Error('secret physical error'); },
    surface: 'host:0',
    snapshotTakenAt: 2_000,
  });
  assert.equal(thrown.ok, false);
  assert.equal(!thrown.ok && thrown.reasonCode, 'input-hold-state-unreadable');
  assert.equal(JSON.stringify(thrown).includes('secret physical error'), false);

  const malformed = await reviewAutonomyInputHoldRecovery({
    pending: [hold('expiry-unverified')],
    getInputHolds: async () => null as never,
    surface: 'host:0',
    snapshotTakenAt: 2_000,
  });
  assert.equal(malformed.ok, false);
  assert.equal(!malformed.ok && malformed.reasonCode, 'input-hold-state-unreadable');
});

test('stale or unknown surface observations fail closed', async () => {
  let reads = 0;
  const stale = await reviewAutonomyInputHoldRecovery({
    pending: [hold('expiry-unverified', { lastAt: 1_500 })],
    getInputHolds: async () => { reads++; return []; },
    surface: 'host:0',
    snapshotTakenAt: 1_499,
  });
  assert.equal(stale.ok, false);
  assert.equal(!stale.ok && stale.reasonCode, 'input-hold-observation-stale');
  const unknown = await reviewAutonomyInputHoldRecovery({
    pending: [hold('expiry-unverified')],
    getInputHolds: async () => { reads++; return []; },
    surface: null,
    snapshotTakenAt: 2_000,
  });
  assert.equal(unknown.ok, false);
  assert.equal(!unknown.ok && unknown.reasonCode, 'input-hold-surface-unknown');
  assert.equal(reads, 0);
});

test('explicit Android surface makes host input-hold recovery non-applicable', async () => {
  let reads = 0;
  const decision = await reviewAutonomyInputHoldRecovery({
    pending: [hold('expiry-unverified')],
    getInputHolds: async () => { reads++; return []; },
    surface: 'android:device-1',
    snapshotTakenAt: 2_000,
  });
  assert.deepEqual(decision, { ok: true });
  assert.equal(reads, 0);
});
