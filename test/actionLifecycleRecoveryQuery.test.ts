import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recoverDurableActionLifecycleEvents,
  type DurableActionLifecycleEvent,
  type DurableActionLifecycleRecoveryClass,
  type DurableActionLifecycleRecoveryReport,
  type DurableActionLifecycleWalRow,
} from '../src/actionLifecycleJournal.ts';
import {
  queryDurableActionLifecycleRecovery,
  type DurableActionLifecycleJournalRecovery,
} from '../src/actionLifecycleRecovery.ts';
import type { DurableWalCapability } from '../src/journal.ts';

const ID = `ALC-${'a'.repeat(32)}`;
const CAPABILITY: DurableWalCapability = {
  level: 'file-fsync',
  singleWriter: true,
  platform: 'win32',
  directoryFsync: 'unsupported',
  lock: 'acquired',
  adopted: true,
  walTip: 'b'.repeat(64),
  walSeq: 9,
  boot: 1,
  incompleteHistory: false,
};

function event(stage: DurableActionLifecycleEvent['stage'], overrides: Partial<DurableActionLifecycleEvent> = {}): DurableActionLifecycleEvent {
  const base: DurableActionLifecycleEvent = {
    v: 1,
    lifecycleId: ID,
    stage,
    at: 1_700_000_000_000,
    phase: stage === 'intent' ? 'preparing' : stage === 'boundary' ? 'dispatched' : 'settled',
    dangerous: false,
    dryRun: false,
    actionKey: 'click_mouse',
    surface: 'host:0',
  };
  if (stage === 'boundary') Object.assign(base, { dispatched: true, boundaryCrossed: true });
  if (stage === 'settlement') Object.assign(base, { dispatched: true, boundaryCrossed: true, settlement: 'consumed' });
  return { ...base, ...overrides };
}

function row(seq: number, value: DurableActionLifecycleEvent): DurableActionLifecycleWalRow {
  return { seq, hash: seq.toString(16).padStart(64, '0'), event: value };
}

function recoveryOf(rows: DurableActionLifecycleWalRow[], incompleteHistory = false): DurableActionLifecycleJournalRecovery {
  const report = recoverDurableActionLifecycleEvents(rows, { incompleteHistory });
  return {
    ok: report.ok && !incompleteHistory,
    quarantined: 0,
    incompleteHistory,
    integrityIssues: incompleteHistory ? ['incomplete-history'] : [],
    report,
  };
}

function query(recovery: DurableActionLifecycleJournalRecovery, options: Parameters<typeof queryDurableActionLifecycleRecovery>[1] = {}) {
  return queryDurableActionLifecycleRecovery(undefined, {
    ...options,
    readWal: () => recovery,
    capability: () => CAPABILITY,
  });
}

test('recovery query maps every classification to a safe recommended action', () => {
  const cases: Array<[DurableActionLifecycleEvent[], DurableActionLifecycleRecoveryClass, string]> = [
    [[event('intent')], 'aborted-or-not-dispatched', 'verify-not-dispatched'],
    [[event('intent'), event('boundary')], 'interrupted-post-boundary', 're-perceive-same-surface'],
    [[event('intent', { dangerous: true }), event('boundary', { dangerous: true })], 'interrupted-post-boundary', 'human-review-required'],
    [[event('intent'), event('boundary'), event('settlement')], 'settled', 'none'],
    [[event('settlement')], 'orphan-settlement', 'integrity-review-required'],
    [[event('boundary')], 'orphan-event', 'integrity-review-required'],
    [[event('intent'), event('settlement'), event('settlement')], 'duplicate-terminal', 'integrity-review-required'],
  ];
  for (const [events, classification, recommendedAction] of cases) {
    const result = query(recoveryOf(events.map((value, index) => row(index + 1, value))), { includeSettled: true });
    assert.equal(result.recoveries[0]?.classification, classification);
    assert.equal(result.recoveries[0]?.recommendedAction, recommendedAction);
    if (classification === 'orphan-event' || classification === 'orphan-settlement') assert.equal(result.status, 'DEGRADED');
  }
  const incomplete = query(recoveryOf([row(1, event('boundary'))], true));
  assert.equal(incomplete.recoveries[0]?.classification, 'incomplete-history');
  assert.equal(incomplete.recoveries[0]?.recommendedAction, 'integrity-review-required');
  assert.equal(incomplete.status, 'DEGRADED');
});

test('recovery query filters, sorts, bounds and reports truncation', () => {
  const rows = [
    row(1, event('intent', { lifecycleId: `ALC-${'1'.repeat(32)}`, at: 100, surface: 'host:0' })),
    row(2, event('intent', { lifecycleId: `ALC-${'2'.repeat(32)}`, at: 300, surface: 'host:1' })),
    row(3, event('intent', { lifecycleId: `ALC-${'3'.repeat(32)}`, at: 200, surface: 'host:0' })),
    row(4, event('intent', { lifecycleId: `ALC-${'4'.repeat(32)}`, at: 400, surface: 'host:0' })),
    row(5, event('boundary', { lifecycleId: `ALC-${'4'.repeat(32)}`, at: 401, surface: 'host:0' })),
    row(6, event('settlement', { lifecycleId: `ALC-${'4'.repeat(32)}`, at: 402, surface: 'host:0' })),
  ];
  const recovery = recoveryOf(rows);
  const filtered = query(recovery, { surface: 'host:0', limit: 1 });
  assert.deepEqual(filtered.recoveries.map(item => item.lifecycleId), [`ALC-${'3'.repeat(32)}`]);
  assert.equal(filtered.state_anchor.truncated, true);
  assert.equal(filtered.state_anchor.counts.total, 4);
  assert.equal(filtered.state_anchor.counts.settled, 1);
  assert.equal(filtered.recoveries.some(item => item.classification === 'settled'), false);
  const withSettled = query(recovery, { surface: 'host:0', includeSettled: true, limit: 50 });
  assert.equal(withSettled.recoveries[0]?.classification, 'settled');
  assert.equal(withSettled.state_anchor.truncated, false);
  const byClass = query(recovery, { classification: 'interrupted-post-boundary', includeSettled: true });
  assert.equal(byClass.recoveries.length, 0);
});

test('recovery query filters by secret-safe runId without cross-run leakage', () => {
  const rows = [
    row(1, event('intent', { lifecycleId: `ALC-${'1'.repeat(32)}`, runId: '1111111111111111', at: 100 })),
    row(2, event('boundary', { lifecycleId: `ALC-${'1'.repeat(32)}`, runId: '1111111111111111', at: 101 })),
    row(3, event('intent', { lifecycleId: `ALC-${'2'.repeat(32)}`, runId: '2222222222222222', at: 200 })),
    row(4, event('boundary', { lifecycleId: `ALC-${'2'.repeat(32)}`, runId: '2222222222222222', at: 201 })),
  ];
  const result = query(recoveryOf(rows), { runId: '2222222222222222' });
  assert.deepEqual(result.recoveries.map(item => item.lifecycleId), [`ALC-${'2'.repeat(32)}`]);
  assert.equal(result.recoveries[0]?.runId, '2222222222222222');
  assert.equal(JSON.stringify(result).includes('raw-pilot-token'), false);
});

test('invalid recovery filters return before invoking the WAL reader', () => {
  let reads = 0;
  const result = queryDurableActionLifecycleRecovery(undefined, {
    surface: ' host:0',
    readWal: () => { reads++; throw new Error('must-not-read'); },
    capability: () => CAPABILITY,
  });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error, 'invalid-query');
  assert.equal(reads, 0);
  const badClass = queryDurableActionLifecycleRecovery(undefined, {
    classification: 'not-a-class' as never,
    readWal: () => { reads++; throw new Error('must-not-read'); },
    capability: () => CAPABILITY,
  });
  assert.equal(badClass.error, 'invalid-query');
  assert.equal(reads, 0);
  const badRun = queryDurableActionLifecycleRecovery(undefined, {
    runId: 'raw-pilot-token',
    readWal: () => { reads++; throw new Error('must-not-read'); },
    capability: () => CAPABILITY,
  });
  assert.equal(badRun.error, 'invalid-query');
  assert.equal(reads, 0);
});

test('wal failures map to closed codes and never expose raw error text or paths', () => {
  const missing = query({
    ok: false, quarantined: 0, incompleteHistory: true, integrityIssues: ['wal-missing'],
    report: { ok: false, lifecycles: [], integrityIssues: [], evicted: 0 },
    error: 'wal unreadable: no retained generation at C:/secret/path',
  });
  assert.equal(missing.error, 'wal-missing');
  assert.deepEqual(missing.integrity_issues, [{ code: 'wal-missing' }]);
  assert.equal(JSON.stringify(missing).includes('C:/secret/path'), false);
  const unreadable = query({
    ok: false, quarantined: 1, incompleteHistory: true, integrityIssues: ['wal-generation-unreadable'],
    report: { ok: false, lifecycles: [], integrityIssues: [{ code: 'bad-row' }], evicted: 0 },
    error: 'EACCES C:/secret/path',
  });
  assert.equal(unreadable.error, 'wal-unreadable');
  assert.deepEqual(unreadable.integrity_issues, [{ code: 'wal-unreadable' }]);
  assert.equal(JSON.stringify(unreadable).includes('EACCES'), false);
});

test('recovery query is secret-safe and does not mutate WAL rows or reports', () => {
  const rows = [
    row(1, event('intent', { tokenId: 'deadbeef', windowId: 'window-1', traceDigest: 'c'.repeat(64) })),
    row(2, event('boundary', { tokenId: 'deadbeef', windowId: 'window-1', traceDigest: 'c'.repeat(64), reasonCode: 'dispatch-failed' })),
  ];
  const recovery = recoveryOf(rows);
  const before = JSON.stringify(recovery);
  const result = query(recovery);
  assert.equal(JSON.stringify(recovery), before);
  assert.equal(result.recoveries[0]?.tokenId, 'deadbeef');
  assert.equal(result.recoveries[0]?.windowId, 'window-1');
  assert.equal(result.recoveries[0]?.traceDigest, 'c'.repeat(64));
  assert.equal(result.recoveries[0]?.reasonCode, 'dispatch-failed');
  assert.equal(JSON.stringify(result).includes('raw-secret-token'), false);
  assert.equal(result.status, 'DEGRADED');
  assert.match(result.next_step, /Re-perceive/);
});

test('dangerous interrupted lifecycles dominate the next-step guidance even when filtered', () => {
  const dangerous = [
    row(1, event('intent', { lifecycleId: `ALC-${'d'.repeat(32)}`, dangerous: true, surface: 'host:1' })),
    row(2, event('boundary', { lifecycleId: `ALC-${'d'.repeat(32)}`, dangerous: true, surface: 'host:1' })),
  ];
  const result = query(recoveryOf(dangerous), { surface: 'host:0' });
  assert.equal(result.recoveries.length, 0);
  assert.match(result.next_step, /human review/);
});
