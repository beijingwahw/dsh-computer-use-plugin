import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ObservationActionLedger, type ObservationActionInput } from '../src/autonomy/observationAction.ts';
import { ObservationActionStore } from '../src/autonomy/observationActionPersistence.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function input(kind: PolicyAction['kind'], at: number, dhash: string | null, outcome: ObservationActionInput['outcome'] = 'progress'): ObservationActionInput {
  return {
    action: { kind, target: { label: 'PRIVATE', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } } },
    outcome,
    snapshotDhash: dhash,
    at,
    physicalDispatches: kind === 'scroll' ? 1 : 0,
  };
}

function populatedLedger(): ObservationActionLedger {
  const ledger = new ObservationActionLedger();
  ledger.record(input('click', 0, 'a'));
  ledger.record(input('scroll', 10, 'b'));
  ledger.record(input('inspect', 20, 'b', 'no_effect'));
  ledger.record(input('ask_vlm', 30, 'c'));
  return ledger;
}

test('observation action persistence: snapshot round-trip restores records, baseline, frames, and counters', () => {
  const source = populatedLedger();
  const snapshot = source.snapshot();
  assert.deepEqual(snapshot.baseline, { at: 30, dhash: 'c' });
  assert.deepEqual(snapshot.frames, ['b', 'c']);
  const restored = new ObservationActionLedger();
  assert.deepEqual(restored.importSnapshot(snapshot), { ok: true });
  assert.deepEqual(restored.snapshot(), snapshot);
  restored.record(input('scroll', 40, 'd'));
  assert.equal(restored.snapshot().records.at(-1)?.seq, 4);
  assert.equal(restored.snapshot().baseline.dhash, 'd');
});

test('observation action persistence: invalid digest, counters, sequence, and frames are rejected atomically', () => {
  const source = populatedLedger();
  const snapshot = source.snapshot();
  const target = new ObservationActionLedger();
  target.record(input('scroll', 1, 'z'));
  const before = target.snapshot();
  const badDigest = { ...snapshot, digest: '0'.repeat(64) };
  assert.deepEqual(target.importSnapshot(badDigest), { ok: false, reason: 'invalid-snapshot' });
  assert.deepEqual(target.snapshot(), before);
  assert.deepEqual(target.importSnapshot({ ...snapshot, total: snapshot.total + 1 }), { ok: false, reason: 'invalid-snapshot' });
  assert.deepEqual(target.snapshot(), before);
  const badSeq = { ...snapshot, records: snapshot.records.map((row, index) => index === 0 ? { ...row, seq: 99 } : row) };
  assert.deepEqual(target.importSnapshot(badSeq), { ok: false, reason: 'invalid-snapshot' });
  assert.deepEqual(target.snapshot(), before);
  const badFrames = { ...snapshot, frames: ['b', 'b'] };
  assert.deepEqual(target.importSnapshot(badFrames), { ok: false, reason: 'invalid-snapshot' });
  assert.deepEqual(target.snapshot(), before);
});

test('observation action persistence: store writes atomically and restores only with matching token/surface', () => {
  const dir = mkdtempSync(join(tmpdir(), 'observation-action-store-'));
  try {
    const path = join(dir, 'ledger.json');
    const source = populatedLedger();
    const store = new ObservationActionStore(source, path, { now: () => 100 });
    assert.deepEqual(store.save({ sessionId: 'token', surface: 'host:0' }), { ok: true });
    assert.equal(readFileSync(path, 'utf8').includes('PRIVATE'), false);

    const restored = new ObservationActionLedger();
    const loader = new ObservationActionStore(restored, path, { now: () => 100 });
    assert.deepEqual(loader.load({ sessionId: 'other', surface: 'host:0' }), { ok: false, loaded: false, error: 'identity-mismatch' });
    assert.equal(restored.snapshot().total, 0);
    assert.deepEqual(loader.load({ sessionId: 'token', surface: 'host:0' }), { ok: true, loaded: true });
    assert.deepEqual(restored.snapshot(), source.snapshot());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('observation action persistence: v1 envelope migrates to v2 without restoring authority', () => {
  const dir = mkdtempSync(join(tmpdir(), 'observation-action-v1-'));
  try {
    const path = join(dir, 'ledger.json');
    const v2 = populatedLedger().snapshot();
    const { observationBaseline: _baseline, observations: _observations, digest: _digest, ...rest } = v2;
    const v1Base = { ...rest, version: 1, byKind: { scroll: 1, inspect: 1, ask_vlm: 1 } };
    const v1 = { ...v1Base, digest: createHash('sha256').update(canonicalJson(v1Base), 'utf8').digest('hex') };
    writeFileSync(path, JSON.stringify({
      version: 1, savedAt: 1, binding: { sessionId: 's', surface: 'host:0' }, observationActions: v1,
      digest: createHash('sha256').update(canonicalJson(v1), 'utf8').digest('hex'),
    }), 'utf8');
    const restored = new ObservationActionLedger();
    const loader = new ObservationActionStore(restored, path, { now: () => 100 });
    assert.deepEqual(loader.load({ sessionId: 's', surface: 'host:0' }), { ok: true, loaded: true });
    const snapshot = restored.snapshot();
    assert.equal(snapshot.version, 2);
    assert.deepEqual(snapshot.byKind, { scroll: 1, inspect: 1, ask_vlm: 1, zoom_inspect: 0, switch_window: 0 });
    assert.equal(snapshot.observationBaseline, null);
    assert.deepEqual(snapshot.observations, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('observation action persistence: corrupt and digest-mismatched files fail closed without partial hydration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'observation-action-store-'));
  try {
    const path = join(dir, 'ledger.json');
    const ledger = new ObservationActionLedger();
    const store = new ObservationActionStore(ledger, path, { now: () => 100 });
    writeFileSync(path, '{bad json', 'utf8');
    assert.deepEqual(store.load(), { ok: false, loaded: false, error: 'invalid-json' });
    writeFileSync(path, JSON.stringify({ version: 1, savedAt: 1, binding: { sessionId: 's', surface: null }, observationActions: populatedLedger().snapshot(), digest: '0'.repeat(64) }), 'utf8');
    assert.deepEqual(store.load(), { ok: false, loaded: false, error: 'digest-mismatch' });
    assert.equal(ledger.snapshot().total, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
