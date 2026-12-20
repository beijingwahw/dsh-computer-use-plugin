import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { ObservationActionLedger, type ObservationActionInput } from '../src/autonomy/observationAction.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(kind: PolicyAction['kind'], label = 'SECRET TARGET'): PolicyAction {
  return {
    kind,
    ...(label === '' ? {} : { target: { label, bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } } }),
    rationale: 'test',
    expectedEffect: 'test',
    utility: 0.5,
    riskTier: 'benign',
  };
}

function input(
  kind: PolicyAction['kind'],
  at: number,
  snapshotDhash: string | null,
  physicalDispatches?: number | null,
  label = 'SECRET TARGET',
): ObservationActionInput {
  return { action: action(kind, label), outcome: 'progress', snapshotDhash, at, physicalDispatches };
}

test('observation ledger: empty snapshot is deterministic and secret-safe', () => {
  const ledger = new ObservationActionLedger();
  const first = ledger.snapshot();
  const second = ledger.snapshot();
  assert.deepEqual(first, second);
  assert.equal(first.version, 2);
  assert.equal(first.secretSafe, true);
  assert.equal(first.total, 0);
  assert.equal(first.retained, 0);
  assert.equal(first.evicted, 0);
  assert.deepEqual(first.byKind, { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 });
  assert.deepEqual(first.byEvidenceGain, { 'new-frame': 0, 'changed-frame': 0, unchanged: 0, unknown: 0 });
  assert.match(first.digest, /^[0-9a-f]{64}$/);
});

test('observation ledger: records only observation actions while tracking every step baseline', () => {
  const ledger = new ObservationActionLedger();
  assert.equal(ledger.record(input('click', 100, 'a')), false);
  assert.equal(ledger.record(input('scroll', 150, 'b', 1)), true);
  assert.equal(ledger.record(input('inspect', 200, 'b', 0)), true);
  assert.equal(ledger.record(input('ask_vlm', 250, 'c')), true);
  assert.equal(ledger.record(input('scroll', 300, 'b', 2)), true);
  assert.equal(ledger.record(input('inspect', 350, null)), true);

  const snapshot = ledger.snapshot();
  assert.equal(snapshot.total, 5);
  assert.equal(snapshot.retained, 5);
  assert.deepEqual(snapshot.byKind, { scroll: 2, inspect: 2, ask_vlm: 1, zoom_inspect: 0, switch_window: 0 });
  assert.deepEqual(snapshot.byEvidenceGain, { 'new-frame': 2, 'changed-frame': 1, unchanged: 1, unknown: 1 });
  assert.deepEqual(snapshot.records.map(record => record.evidenceGain), [
    'new-frame', 'unchanged', 'new-frame', 'changed-frame', 'unknown',
  ]);
  assert.deepEqual(snapshot.records.map(record => record.costMs), [50, 50, 50, 50, 50]);
  assert.equal(snapshot.records[0].beforeDigest, 'a');
  assert.equal(snapshot.records[0].afterDigest, 'b');
  assert.equal(snapshot.totalCostMs, 250);
  assert.equal(snapshot.totalPhysicalDispatches, 3);
  assert.equal(snapshot.unknownPhysicalDispatches, 2);
});

test('observation ledger: action digests hide labels and normalize whitespace', () => {
  const ledger = new ObservationActionLedger();
  ledger.record(input('scroll', 1, 'a', 1, '  SECRET   TARGET  '));
  ledger.record(input('scroll', 2, 'b', 1, 'SECRET TARGET'));
  ledger.record(input('scroll', 3, 'c', 1, 'OTHER TARGET'));
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.records[0].actionDigest, snapshot.records[1].actionDigest);
  assert.notEqual(snapshot.records[0].actionDigest, snapshot.records[2].actionDigest);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET TARGET|OTHER TARGET/);
});

test('observation ledger: FIFO eviction preserves cumulative counters and deterministic digest', () => {
  const ledger = new ObservationActionLedger({ maxRecords: 2 });
  ledger.record(input('scroll', 1, 'a', 1));
  ledger.record(input('inspect', 2, 'b', 0));
  ledger.record(input('ask_vlm', 3, 'c'));
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.total, 3);
  assert.equal(snapshot.retained, 2);
  assert.equal(snapshot.evicted, 1);
  assert.deepEqual(snapshot.records.map(record => record.seq), [2, 3]);
  assert.equal(snapshot.byKind.scroll, 1);
  assert.equal(snapshot.byKind.inspect, 1);
  assert.equal(snapshot.byKind.ask_vlm, 1);
  assert.equal(snapshot.totalCostMs, 2);
  assert.equal(snapshot.totalPhysicalDispatches, 1);
  assert.equal(snapshot.unknownPhysicalDispatches, 1);
  assert.equal(snapshot.digest, ledger.snapshot().digest);
});

test('observation ledger: bounded frame history forgets old digests deterministically', () => {
  const ledger = new ObservationActionLedger({ maxFrames: 2 });
  ledger.record(input('scroll', 1, 'a', 1));
  ledger.record(input('scroll', 2, 'b', 1));
  ledger.record(input('scroll', 3, 'c', 1));
  ledger.record(input('scroll', 4, 'a', 1));
  const snapshot = ledger.snapshot();
  assert.deepEqual(snapshot.records.map(record => record.evidenceGain), [
    'unknown', 'new-frame', 'new-frame', 'new-frame',
  ]);
});

test('observation ledger: snapshots are defensive and reset clears all state', () => {
  const ledger = new ObservationActionLedger();
  ledger.record(input('scroll', 10, 'a', 1));
  const snapshot = ledger.snapshot();
  snapshot.records[0].kind = 'inspect';
  snapshot.byKind.scroll = 99;
  const fresh = ledger.snapshot();
  assert.equal(fresh.records[0].kind, 'scroll');
  assert.equal(fresh.byKind.scroll, 1);
  ledger.reset();
  const empty = ledger.snapshot();
  assert.equal(empty.total, 0);
  assert.equal(empty.records.length, 0);
  assert.equal(empty.digest, new ObservationActionLedger().snapshot().digest);
});

test('observation ledger: malformed inputs are ignored without throwing', () => {
  const ledger = new ObservationActionLedger();
  assert.equal(ledger.record(null as unknown as ObservationActionInput), false);
  assert.equal(ledger.record({ ...input('scroll', 1, 'a'), at: Number.NaN }), false);
  assert.equal(ledger.record({ ...input('scroll', 1, 'a'), outcome: 'bad' as 'progress' }), false);
  assert.equal(ledger.record({ ...input('scroll', 1, 'a'), physicalDispatches: -1 }), true);
  assert.equal(ledger.snapshot().records[0].physicalDispatches, null);
});

test('observation ledger: zoom ROI novelty stays separate from full-screen frames', () => {
  const ledger = new ObservationActionLedger();
  const zoom = (at: number, digest: string | null): ObservationActionInput => ({
    action: { ...action('zoom_inspect', ''), payload: { x: 0.5, y: 0.5, half_size: 0.15 } },
    outcome: 'no_effect',
    snapshotDhash: null,
    at,
    physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: digest },
  });
  assert.equal(ledger.record(zoom(1, 'a'.repeat(64))), true);
  assert.equal(ledger.record(zoom(2, 'a'.repeat(64))), true);
  assert.equal(ledger.record(zoom(3, 'b'.repeat(64))), true);
  assert.equal(ledger.record(zoom(4, null)), true);
  const snapshot = ledger.snapshot();
  assert.deepEqual(snapshot.records.map(row => row.evidenceGain), ['new-frame', 'unchanged', 'new-frame', 'unknown']);
  assert.deepEqual(snapshot.frames, []);
  assert.deepEqual(snapshot.observations, ['a'.repeat(64), 'b'.repeat(64)]);
  assert.equal(snapshot.observationBaseline, null);
  assert.equal(snapshot.totalPhysicalDispatches, 0);
  assert.equal(snapshot.unknownPhysicalDispatches, 0);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET TARGET|payload/);
});

test('observation ledger: switch evidence hashes window ids and preserves handoff without raw identity', () => {
  const ledger = new ObservationActionLedger();
  const before = createHash('sha256').update('win32:1').digest('hex');
  const after = createHash('sha256').update('win32:2').digest('hex');
  const make = (windowId: string): ObservationActionInput => ({
    action: { ...action('switch_window', ''), payload: { windowId } },
    outcome: 'progress',
    snapshotDhash: 'b'.repeat(64),
    at: 10,
    physicalDispatches: 1,
    observationEvidence: { domain: 'full-screen', beforeWindowDigest: before, afterWindowDigest: after, handoff: 'verified' },
  });
  ledger.record(make('win32:1'));
  ledger.record(make('win32:2'));
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.byKind.switch_window, 2);
  assert.notEqual(snapshot.records[0].actionDigest, snapshot.records[1].actionDigest);
  assert.deepEqual(snapshot.records[0].observationEvidence, {
    domain: 'full-screen', beforeWindowDigest: before, afterWindowDigest: after, handoff: 'verified',
  });
  assert.doesNotMatch(JSON.stringify(snapshot), /win32:1|win32:2/);
});

test('observation ledger: v1 snapshots migrate only after their original digest is verified', () => {
  const current = new ObservationActionLedger();
  current.record(input('scroll', 10, 'a', 1));
  const v2 = current.snapshot();
  const { observationBaseline: _baseline, observations: _observations, digest: _digest, ...rest } = v2;
  const v1Base = {
    ...rest,
    version: 1,
    byKind: { scroll: 1, inspect: 0, ask_vlm: 0 },
  };
  const v1 = { ...v1Base, digest: createHash('sha256').update(canonicalJson(v1Base), 'utf8').digest('hex') };
  const restored = new ObservationActionLedger();
  assert.deepEqual(restored.importSnapshot(v1), { ok: true });
  const migrated = restored.snapshot();
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.byKind, { scroll: 1, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 });
  assert.equal(migrated.observationBaseline, null);
  assert.deepEqual(migrated.observations, []);
  assert.deepEqual(restored.importSnapshot({ ...v1, digest: '0'.repeat(64) }), { ok: false, reason: 'invalid-snapshot' });
});

test('observation ledger: malformed observation evidence is rejected atomically', () => {
  const source = new ObservationActionLedger();
  source.record({
    action: { ...action('zoom_inspect', ''), payload: { x: 0.5, y: 0.5 } },
    outcome: 'no_effect', snapshotDhash: null, at: 1, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: 'a'.repeat(64) },
  });
  const snapshot = source.snapshot();
  const target = new ObservationActionLedger();
  target.record(input('scroll', 1, 'z', 1));
  const before = target.snapshot();
  const bad = {
    ...snapshot,
    records: [{ ...snapshot.records[0], observationEvidence: { domain: 'full-screen', observationDigest: 'a'.repeat(64) } }],
  };
  assert.deepEqual(target.importSnapshot(bad), { ok: false, reason: 'invalid-snapshot' });
  assert.deepEqual(target.snapshot(), before);
});
