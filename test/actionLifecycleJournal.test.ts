import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { queryDurableActionLifecycleRecovery } from '../src/actionLifecycleRecovery.ts';
import { queryDurableInputHoldRecovery } from '../src/inputHoldRecovery.ts';
import { evaluateAutonomyRecoveryGate } from '../src/autonomy/recoveryGate.ts';
import { evaluateAutonomyInputHoldRecoveryGate } from '../src/autonomy/inputHoldRecoveryGate.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createDurableActionLifecycleId,
  durableActionLifecycleBindingDigest,
  durableActionLifecycleRunId,
  recoverDurableActionLifecycleEvents,
  sanitizeDurableActionLifecycleEvent,
  type DurableActionLifecycleEvent,
  type DurableActionLifecycleStage,
  type DurableActionLifecycleWalRow,
} from '../src/actionLifecycleJournal.ts';
import {
  flushJournal,
  inspectJournalWal,
  journal,
  readDurableActionLifecycleWal,
} from '../src/journal.ts';

const ID = `ALC-${'a'.repeat(32)}`;
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-action-lifecycle-journal-'));
  journal.reset();
  journal.configure(true, '', 1000);
});

afterEach(() => {
  flushJournal();
  journal.reset();
  journal.configure(true, '', 1000);
  rmSync(dir, { recursive: true, force: true });
});

function event(stage: DurableActionLifecycleStage, overrides: Partial<DurableActionLifecycleEvent> = {}): DurableActionLifecycleEvent {
  const base: DurableActionLifecycleEvent = {
    v: 1,
    lifecycleId: ID,
    stage,
    at: 1_700_000_000_000,
    phase: stage === 'intent' ? 'preparing' : stage === 'boundary' ? 'dispatched' : 'settled',
    dangerous: true,
    dryRun: false,
    actionKey: 'click_mouse',
    tokenId: '0123abcd',
    planId: 'ESC-test',
    surface: 'host:0',
  };
  if (stage === 'boundary') Object.assign(base, { dispatched: true, boundaryCrossed: true });
  if (stage === 'settlement') Object.assign(base, { dispatched: true, boundaryCrossed: true, settlement: 'consumed' });
  return { ...base, ...overrides };
}

function row(seq: number, value: DurableActionLifecycleEvent): DurableActionLifecycleWalRow {
  return { seq, hash: seq.toString(16).padStart(64, '0'), event: value };
}

test('durable lifecycle sanitizer accepts closed events and rejects malformed or secret-bearing rows', () => {
  assert.equal(sanitizeDurableActionLifecycleEvent(event('intent'))?.stage, 'intent');
  assert.equal(sanitizeDurableActionLifecycleEvent(event('intent', { runId: '0123456789abcdef' }))?.runId, '0123456789abcdef');
  assert.equal(sanitizeDurableActionLifecycleEvent(event('intent', { runId: '0123456789ABCDEF' })), null);
  assert.equal(sanitizeDurableActionLifecycleEvent(event('intent', { runId: 'raw-pilot-token' })), null);
  assert.equal(sanitizeDurableActionLifecycleEvent(event('boundary'))?.boundaryCrossed, true);
  assert.equal(sanitizeDurableActionLifecycleEvent(event('settlement'))?.settlement, 'consumed');
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...event('intent'), text: 'secret-text' }), null);
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...event('intent'), surface: ' host:0' }), null);
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...event('intent'), tokenId: 'raw-token' }), null);
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...event('boundary'), settlement: 'consumed' }), null);
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...event('settlement'), boundaryCrossed: true, dispatched: false }), null);
  assert.match(createDurableActionLifecycleId(), /^ALC-[0-9a-f]{32}$/);
  const runId = durableActionLifecycleRunId('raw-pilot-token');
  assert.match(runId, /^[0-9a-f]{16}$/);
  assert.equal(runId, durableActionLifecycleRunId('raw-pilot-token'));
  assert.equal(runId.includes('raw-pilot-token'), false);
});

test('lifecycle binding digest is deterministic and closed-schema validated', () => {
  const base = event('intent', { runId: '0123456789abcdef', windowId: 'window-1' });
  const bindingDigest = durableActionLifecycleBindingDigest({
    lifecycleId: base.lifecycleId,
    dangerous: base.dangerous,
    dryRun: base.dryRun,
    actionKey: base.actionKey,
    tokenId: base.tokenId,
    runId: base.runId,
    windowId: base.windowId,
  });
  assert.equal(bindingDigest, durableActionLifecycleBindingDigest({
    lifecycleId: base.lifecycleId,
    dangerous: base.dangerous,
    dryRun: base.dryRun,
    actionKey: base.actionKey,
    tokenId: base.tokenId,
    runId: base.runId,
    windowId: base.windowId,
  }));
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...base, bindingDigest })?.bindingDigest, bindingDigest);
  assert.equal(sanitizeDurableActionLifecycleEvent({ ...base, bindingDigest: 'bad' }), null);
});

test('recovery rejects a forged binding digest even when each row is otherwise valid', () => {
  const first = event('intent', { runId: '0123456789abcdef', bindingDigest: 'a'.repeat(64) });
  const second = event('boundary', { runId: '0123456789abcdef', bindingDigest: 'a'.repeat(64) });
  const report = recoverDurableActionLifecycleEvents([row(1, first), row(2, second)]);
  assert.equal(report.ok, false);
  assert.equal(report.lifecycles[0]?.classification, 'incomplete-history');
  assert.ok(report.integrityIssues.some(issue => issue.code === 'invalid-binding-digest'));
});

test('journal rejects a mismatched digest before any row is published', () => {
  const file = path.join(dir, 'journal.jsonl');
  journal.configure(true, file, 1000);
  const intent = event('intent');
  const bindingDigest = durableActionLifecycleBindingDigest(intent);
  assert.deepEqual(journal.appendDurableActionLifecycle({ ...intent, bindingDigest, tokenId: '1234abcd' }),
    { ok: false, error: 'invalid-action-lifecycle-event' });
  assert.equal(journal.appendDurableActionLifecycle({ ...intent, bindingDigest }).ok, true);
  const read = readDurableActionLifecycleWal(file + '.wal');
  assert.deepEqual(read.rows.map(r => r.event.bindingDigest), [bindingDigest]);
});

test('late-bound target may settle once, repeated dispatch or dropped binding requires review', () => {
  const bindingDigest = durableActionLifecycleBindingDigest(event('intent'));
  const intent = event('intent', { bindingDigest, surface: undefined, planId: undefined });
  const boundary = event('boundary', { bindingDigest });
  const settled = event('settlement', { bindingDigest });
  const classify = (...events: DurableActionLifecycleEvent[]) =>
    recoverDurableActionLifecycleEvents(events.map((e, i) => row(i + 1, e))).lifecycles[0];
  assert.equal(classify(intent, boundary, settled).classification, 'settled');
  for (const result of [classify(intent, boundary, boundary, settled),
    classify(intent, boundary, event('settlement')), classify(intent, boundary, { ...settled, surface: 'host:1' })]) {
    assert.equal(result.classification, 'incomplete-history');
    assert.equal(result.recommendedAction, 'integrity-review-required');
  }
});

test('recovery classifies intent-only, interrupted, settled, orphan and duplicate terminal histories', () => {
  const cases: Array<[DurableActionLifecycleEvent[], string]> = [
    [[event('intent', { runId: '0123456789abcdef' })], 'aborted-or-not-dispatched'],
    [[event('boundary', { runId: '0123456789abcdef' })], 'orphan-event'],
    [[event('intent', { runId: '0123456789abcdef' }), event('boundary', { runId: '0123456789abcdef' })], 'interrupted-post-boundary'],
    [[event('intent', { runId: '0123456789abcdef' }), event('boundary', { runId: '0123456789abcdef' }), event('settlement', { runId: '0123456789abcdef' })], 'settled'],
    [[event('settlement', { runId: '0123456789abcdef' })], 'orphan-settlement'],
    [[event('intent', { runId: '0123456789abcdef' }), event('settlement', { runId: '0123456789abcdef' }), event('settlement', { runId: '0123456789abcdef' })], 'duplicate-terminal'],
  ];
  for (const [events, expected] of cases) {
    const report = recoverDurableActionLifecycleEvents(events.map((value, index) => row(index + 1, value)));
    assert.equal(report.lifecycles[0]?.classification, expected);
    assert.equal(report.lifecycles[0]?.runId, '0123456789abcdef');
  }
  for (const orphan of [event('boundary'), event('settlement')]) {
    const report = recoverDurableActionLifecycleEvents([row(1, orphan)]);
    assert.equal(report.ok, false);
    assert.ok(report.integrityIssues.some(issue => issue.code === report.lifecycles[0]?.classification));
  }
  const incomplete = recoverDurableActionLifecycleEvents([row(1, event('boundary'))], { incompleteHistory: true });
  assert.equal(incomplete.lifecycles[0]?.classification, 'incomplete-history');
  assert.ok(incomplete.integrityIssues.some(issue => issue.code === 'incomplete-history'));
});

test('recovery rejects a lifecycle whose event timestamps move backwards', () => {
  const intent = event('intent', { at: 200 });
  const boundary = event('boundary', { at: 199 });
  const report = recoverDurableActionLifecycleEvents([row(1, intent), row(2, boundary)]);
  assert.equal(report.ok, false);
  assert.equal(report.lifecycles[0]?.classification, 'incomplete-history');
  assert.ok(report.integrityIssues.some(issue => issue.code === 'invalid-stage-transition'));
});

test('recovery is bounded, isolates invalid rows and never mutates input events', () => {
  const rows = [1, 2, 3].map(index => row(index, event('intent', { lifecycleId: `ALC-${index.toString(16).repeat(32)}` })));
  const before = JSON.stringify(rows);
  const report = recoverDurableActionLifecycleEvents(rows, { maxLifecycles: 2 });
  assert.equal(report.evicted, 1);
  assert.equal(report.lifecycles.length, 2);
  assert.equal(JSON.stringify(rows), before);
  const invalid = recoverDurableActionLifecycleEvents([row(1, event('intent')), { ...row(2, event('boundary')), hash: 'bad' }]);
  assert.equal(invalid.lifecycles[0]?.classification, 'aborted-or-not-dispatched');
  assert.ok(invalid.integrityIssues.some(issue => issue.code === 'invalid-wal-row'));
});

test('journal commits intent, boundary and settlement in order without changing AUDIT_PRE schema', () => {
  const wal = path.join(dir, 'journal.jsonl.wal');
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 1, y: 2 }).ok, true);
  assert.equal(journal.appendDurableActionLifecycle(event('intent')).ok, true);
  assert.equal(journal.appendDurableActionLifecycle(event('boundary')).ok, true);
  assert.equal(journal.appendDurableActionLifecycle(event('settlement')).ok, true);
  const inspection = inspectJournalWal(wal);
  assert.equal(inspection.ok, true);
  assert.equal(inspection.quarantined, 0);
  assert.equal(journal.verify().ok, true);
  assert.equal(journal.list(true).some(entry => entry.tool === 'ACTION_LIFECYCLE_EVENT'), false);

  const lines = readFileSync(wal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const pre = lines.find(line => line.tool === 'click_mouse');
  assert.deepEqual(pre.args, { x: 1, y: 2 });
  assert.equal('kind' in pre, false);
  const read = readDurableActionLifecycleWal(wal);
  assert.equal(read.ok, true);
  assert.deepEqual(read.rows.map(value => value.event.stage), ['intent', 'boundary', 'settlement']);
  assert.deepEqual(read.rows.map(value => value.seq), [2, 3, 4]);
});

test('durable journal fails closed without a disk path and rejects invalid events before writing', () => {
  assert.deepEqual(journal.appendDurableActionLifecycle(event('intent')), { ok: false, error: 'durability-unavailable' });
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  assert.deepEqual(journal.appendDurableActionLifecycle({ ...event('intent'), typedText: 'secret' } as never), {
    ok: false, error: 'invalid-action-lifecycle-event',
  });
  assert.equal(existsSync(path.join(dir, 'journal.jsonl.wal')), false);
});

test('WAL reader quarantines a bad tail while retaining earlier valid lifecycle rows', () => {
  const wal = path.join(dir, 'journal.jsonl.wal');
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  journal.appendDurableActionLifecycle(event('intent'));
  journal.appendDurableActionLifecycle(event('boundary'));
  appendFileSync(wal, '{broken\n', 'utf8');
  const read = readDurableActionLifecycleWal(wal);
  assert.equal(read.ok, false);
  assert.equal(read.quarantined, 1);
  assert.deepEqual(read.rows.map(value => value.event.stage), ['intent', 'boundary']);
});

function existsSync(value: string): boolean {
  try { readFileSync(value); return true; } catch { return false; }
}

test('missing WAL key blocks both recovery gates and a read never creates a replacement', () => {
  const wal = path.join(dir, 'journal.jsonl.wal');
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  assert.equal(journal.appendDurableActionLifecycle(event('intent')).ok, true);
  const before = readFileSync(wal);
  rmSync(wal + '.key');
  assert.equal(inspectJournalWal(wal).genesis?.mac, null);
  const action = queryDurableActionLifecycleRecovery(wal);
  const hold = queryDurableInputHoldRecovery(wal);
  for (const result of [action, hold]) {
    assert.equal(result.status, 'DEGRADED');
    assert.deepEqual(result.integrity_issues, [{ code: 'wal-integrity-failed' }]);
  }
  assert.equal(evaluateAutonomyRecoveryGate({ token: 'test', toolName: 'autonomous_run', query: () => action }).ok, false);
  assert.equal(evaluateAutonomyInputHoldRecoveryGate({ query: () => hold }).ok, false);
  assert.equal(existsSync(wal + '.key'), false);
  assert.deepEqual(readFileSync(wal), before);
});

test('individually valid events cannot rewrite authority, intent, or dispatch history', () => {
  const a = event('intent', { runId: '0123456789abcdef' });
  const b = event('boundary', { runId: a.runId });
  const c = event('settlement', { runId: a.runId });
  for (const events of [
    [a, { ...b, dangerous: false }], [a, { ...b, runId: undefined }], [a, { ...b, dryRun: true }],
    [a, { ...b, tokenId: '22222222' }], [a, { ...b, windowId: 'other' }], [a, { ...b, actionKey: 'new' }],
    [b, a], [a, c], [a, c, b], [a, b, { ...c, surface: 'host:1' }],
    [a, b, { ...c, planId: 'other' }], [a, b, { ...c, dispatched: false, boundaryCrossed: false }],
  ]) {
    const result = recoverDurableActionLifecycleEvents(events.map((e, i) => row(i + 1, e)));
    assert.equal(result.ok, false);
    assert.equal(result.lifecycles[0].classification, 'incomplete-history');
    assert.equal(result.lifecycles[0].dangerous, true);
    assert.equal(result.lifecycles[0].runId, a.runId);
    assert.equal(result.lifecycles[0].recommendedAction, 'integrity-review-required');
  }
  const prepared = recoverDurableActionLifecycleEvents([
    row(1, { ...a, planId: undefined, surface: undefined, traceDigest: '1'.repeat(64) }),
    row(2, { ...b, traceDigest: '2'.repeat(64) }), row(3, c),
  ]);
  assert.equal(prepared.ok, true);
  const aborted = recoverDurableActionLifecycleEvents([row(1, a), row(2, {
    ...c, dispatched: false, boundaryCrossed: false, phase: 'aborted', settlement: 'aborted-pre-dispatch',
  })]);
  assert.equal(aborted.ok, true);
});

test('real WAL with a risk downgrade is blocked even through a different run filter', () => {
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  for (const e of [event('intent'), event('boundary', { dangerous: false })]) {
    assert.equal(journal.appendDurableActionLifecycle(e).ok, true);
  }
  const result = evaluateAutonomyRecoveryGate({ token: 'other', toolName: 'autonomy_resume', startedAt: 0 });
  assert.equal(!result.ok && result.kind, 'integrity');
});

test('a partial final row is quarantined without performing writer salvage', () => {
  const wal = path.join(dir, 'journal.jsonl.wal');
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  assert.equal(journal.appendDurableActionLifecycle(event('intent')).ok, true);
  appendFileSync(wal, '{"seq":');
  const before = readFileSync(wal);
  assert.equal(queryDurableActionLifecycleRecovery(wal).state_anchor.quarantined, 1);
  assert.equal(queryDurableInputHoldRecovery(wal).state_anchor.quarantined, 1);
  assert.deepEqual(readFileSync(wal), before);
});
