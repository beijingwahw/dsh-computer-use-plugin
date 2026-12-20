import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { TaskStateStore } from '../src/autonomy/taskStatePersistence.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  };
}

function populated(): TaskStateLedger {
  const ledger = new TaskStateLedger({ now: () => 100, maxActions: 2, maxEvents: 4, maxFacts: 1 });
  ledger.begin({ spec: { goal: 'save report', successCriteria: ['file:saved', 'text:Q4'] }, sessionId: 'pilot-a', surface: 'host:0', at: 100 });
  ledger.recordStep({ action: action(), outcome: 'no_effect', at: 110, physicalDispatches: 1 });
  ledger.recordStep({ action: action(), outcome: 'error', at: 120, physicalDispatches: 0 });
  ledger.recordStep({ action: action(), outcome: 'progress', at: 130, physicalDispatches: 1 });
  ledger.applySemanticUpdate({
    id: 'u1', source: 'teamchat', receivedAt: 140, goal: 'save report', text: 'owner changed',
    amendments: [{ index: 0, from: 'file:saved', to: 'file:saved-by-Bob' }], invalidate: [1],
  });
  ledger.recordFinalState({
    status: 'fail',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'fail', evidence: 'missing' }],
  });
  return ledger;
}

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'task-state-store-'));
  try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('task state persistence: atomic round-trip preserves rows, stats, and counters after eviction', () => {
  withTempDir(dir => {
    const file = path.join(dir, 'task-state.json');
    const ledger = populated();
    const before = ledger.snapshot();
    assert.equal(before.stats.evictedActions, 1);
    assert.equal(before.stats.evictedFacts, 1);
    assert.deepEqual(new TaskStateStore(ledger, file, { now: () => 150 }).save(), { ok: true });
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(raw.version, 1);
    assert.match(raw.digest, /^[0-9a-f]{64}$/);

    const restored = new TaskStateLedger({ now: () => 150, maxActions: 2, maxEvents: 4, maxFacts: 1 });
    assert.deepEqual(new TaskStateStore(restored, file, { now: () => 150 }).load(), { ok: true, loaded: true });
    assert.deepEqual(restored.snapshot(), before);
    restored.recordStep({ action: action(), outcome: 'error', at: 160, physicalDispatches: 1 });
    assert.equal(restored.snapshot().recentActions.at(-1)?.seq, before.counters.nextActionSeq);
    assert.ok(restored.snapshot().counters.nextId > before.counters.nextId);
  });
});

test('task state persistence: malformed snapshots reject atomically and preserve current state', () => {
  const ledger = populated();
  const before = ledger.snapshot();
  const variants: unknown[] = [
    null,
    { ...before, sessionId: '' },
    { ...before, phase: 'unknown' },
    { ...before, criteria: [{ ...before.criteria[0], index: -1 }, before.criteria[1]] },
    { ...before, criteria: [before.criteria[1], before.criteria[0]] },
    { ...before, constraints: [{ ...before.constraints[0], id: 'fact:1' }] },
    { ...before, recentActions: [{ ...before.recentActions[0], seq: 0 }] },
    { ...before, recentEvents: [{ ...before.recentEvents[0], seq: 0 }] },
    { ...before, counters: { ...before.counters, nextId: 1 } },
    { ...before, stats: { ...before.stats, actions: 99 } },
  ];
  for (const variant of variants) {
    assert.equal(ledger.importSnapshot(variant).ok, false);
    assert.deepEqual(ledger.snapshot(), before);
  }
  const throwing = { get sessionId() { throw new Error('bad getter'); } } as unknown;
  assert.equal(ledger.importSnapshot(throwing).ok, false);
  assert.deepEqual(ledger.snapshot(), before);
});

test('task state persistence: malformed envelopes and IO failures fail closed', () => {
  withTempDir(dir => {
    const file = path.join(dir, 'task-state.json');
    const ledger = populated();
    new TaskStateStore(ledger, file, { now: () => 150 }).save();
    const valid = JSON.parse(readFileSync(file, 'utf8'));
    const variants: Array<[unknown, string]> = [
      [{ ...valid, version: 2 }, 'unsupported-version'],
      [{ ...valid, savedAt: 'bad' }, 'invalid-saved-at'],
      [{ ...valid, taskState: null }, 'invalid-task-state'],
      [{ ...valid, digest: 'bad' }, 'invalid-digest'],
    ];
    for (const [envelope, error] of variants) {
      writeFileSync(file, JSON.stringify(envelope), 'utf8');
      const restored = new TaskStateLedger({ now: () => 150, maxActions: 2, maxEvents: 4, maxFacts: 1 });
      assert.deepEqual(new TaskStateStore(restored, file, { now: () => 150 }).load(), { ok: false, loaded: false, error });
      assert.equal(restored.snapshot().revision, 0);
    }
    writeFileSync(file, '{bad json', 'utf8');
    assert.deepEqual(new TaskStateStore(ledger, file).load(), { ok: false, loaded: false, error: 'invalid-json' });
    const readFailure = { existsSync: () => true, readFileSync: () => { throw new Error('read failed'); } } as any;
    assert.deepEqual(new TaskStateStore(ledger, file, { fs: readFailure }).load(), { ok: false, loaded: false, error: 'read-failed' });
    const brokenLedger = { snapshot: () => { throw new Error('snapshot failed'); } } as any;
    assert.deepEqual(new TaskStateStore(brokenLedger, file).save(), { ok: false, error: 'serialize-failed' });
    assert.deepEqual(new TaskStateStore(ledger, '').load(), { ok: false, loaded: false, error: 'not-configured' });
    assert.deepEqual(new TaskStateStore(ledger, '').save(), { ok: false, error: 'not-configured' });
  });
});

test('task state persistence: identity matching and resume sanitization are explicit', () => {
  const source = populated();
  const snapshot = source.snapshot();
  const restored = new TaskStateLedger({ now: () => 150, maxActions: 2, maxEvents: 4, maxFacts: 1 });
  assert.deepEqual(restored.importSnapshot(snapshot, {
    expected: { sessionId: 'other', surface: 'host:0', goal: snapshot.goal, successCriteria: snapshot.criteria.map(row => row.text) },
  }), { ok: false, reason: 'identity-mismatch' });
  assert.equal(restored.snapshot().revision, 0);
  assert.deepEqual(restored.importSnapshot(snapshot, {
    expected: { sessionId: 'pilot-a', surface: 'host:0', goal: snapshot.goal, successCriteria: snapshot.criteria.map(row => row.text) },
    resumeAt: 150,
  }), { ok: true });
  const resumed = restored.snapshot();
  assert.equal(resumed.finalStatus, null);
  assert.deepEqual(resumed.checkpoints, []);
  assert.equal(resumed.revision, snapshot.revision + 1);
  assert.equal(resumed.recentEvents.at(-1)?.type, 'resume');
  assert.equal(resumed.recentEvents.at(-1)?.detail, 'task state resumed');
});
