import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { TaskStateStore } = require('../dist/autonomy/taskStatePersistence.js');

function action() {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y2: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  };
}

function populated() {
  const ledger = new TaskStateLedger({ now: () => 100, maxActions: 1, maxEvents: 3, maxFacts: 1 });
  ledger.begin({ spec: { goal: 'save', successCriteria: ['text:saved'] }, sessionId: 'p1', surface: 'host:0', at: 100 });
  ledger.recordStep({ action: action(), outcome: 'no_effect', at: 110, physicalDispatches: 1 });
  ledger.recordStep({ action: action(), outcome: 'error', at: 120, physicalDispatches: 0 });
  ledger.recordFinalState({ status: 'fail', checkpoints: [{ index: 0, kind: 'fileExists', status: 'fail', evidence: 'missing' }] });
  return ledger;
}

test('dist task state persistence: round-trip, digest rejection, and resume sanitization', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dist-task-state-store-'));
  try {
    const file = path.join(dir, 'task-state.json');
    const ledger = populated();
    const before = ledger.snapshot();
    assert.deepEqual(new TaskStateStore(ledger, file, { now: () => 130 }).save(), { ok: true });
    const restored = new TaskStateLedger({ now: () => 130, maxActions: 1, maxEvents: 3, maxFacts: 1 });
    assert.deepEqual(new TaskStateStore(restored, file, { now: () => 130 }).load(), { ok: true, loaded: true });
    assert.deepEqual(restored.snapshot(), before);

    const validText = readFileSync(file, 'utf8');
    const valid = JSON.parse(validText);
    const variants: Array<[unknown, string]> = [
      [{ ...valid, version: 2 }, 'unsupported-version'],
      [{ ...valid, savedAt: 'bad' }, 'invalid-saved-at'],
      [{ ...valid, taskState: null }, 'invalid-task-state'],
      [{ ...valid, digest: 'bad' }, 'invalid-digest'],
    ];
    for (const [envelope, error] of variants) {
      writeFileSync(file, JSON.stringify(envelope), 'utf8');
      const rejected = new TaskStateLedger({ now: () => 130, maxActions: 1, maxEvents: 3, maxFacts: 1 });
      assert.deepEqual(new TaskStateStore(rejected, file).load(), { ok: false, loaded: false, error });
    }
    writeFileSync(file, '{bad json', 'utf8');
    assert.deepEqual(new TaskStateStore(restored, file).load(), { ok: false, loaded: false, error: 'invalid-json' });
    const raw = JSON.parse(validText);
    raw.taskState.goal = 'tampered';
    writeFileSync(file, JSON.stringify(raw), 'utf8');
    assert.deepEqual(new TaskStateStore(restored, file).load(), { ok: false, loaded: false, error: 'digest-mismatch' });

    const resumed = new TaskStateLedger({ now: () => 140, maxActions: 1, maxEvents: 3, maxFacts: 1 });
    assert.deepEqual(resumed.importSnapshot(before, {
      expected: { sessionId: 'p1', surface: 'host:0', goal: before.goal, successCriteria: before.criteria.map((row: { text: string }) => row.text) },
      resumeAt: 140,
    }), { ok: true });
    assert.equal(resumed.snapshot().finalStatus, null);
    assert.deepEqual(resumed.snapshot().checkpoints, []);
    assert.ok(resumed.snapshot().recentEvents.some((event: { type: string }) => event.type === 'resume'));
    assert.deepEqual(resumed.importSnapshot(before, { expected: { sessionId: 'other' } }), { ok: false, reason: 'identity-mismatch' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
