import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createDurableInputHoldLifecycleId,
  durableInputHoldRef,
  durableInputHoldTargetDigest,
  type DurableInputHoldEvent,
  type InputHoldEventType,
} from '../src/inputHoldLifecycle.ts';
import {
  flushJournal,
  journal,
  readDurableActionLifecycleWal,
  readDurableInputHoldWal,
} from '../src/journal.ts';
import { scoreJournalLines } from '../src/processScore.ts';

const ID = `IHL-${'a'.repeat(32)}`;
const DIGEST = '0123456789abcdef';
const HOLD_REF = '0011223344556677';
let dir = '';
let wal = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-input-hold-journal-'));
  wal = path.join(dir, 'journal.jsonl.wal');
  journal.reset();
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
});

afterEach(() => {
  flushJournal();
  journal.reset();
  journal.configure(true, '', 1000);
  rmSync(dir, { recursive: true, force: true });
});

function event(type: InputHoldEventType, overrides: Partial<DurableInputHoldEvent> = {}): DurableInputHoldEvent {
  const base = {
    v: 1 as const,
    holdLifecycleId: ID,
    event: type,
    at: 1_000,
    kind: 'key' as const,
    targetDigest: DIGEST,
    surface: 'host:0' as const,
  };
  if (type === 'acquire-intent' || type === 'acquired') Object.assign(base, { ttlMs: 1_000, expiresAt: 2_000 });
  if (type === 'acquired') Object.assign(base, { holdRef: HOLD_REF });
  if (type === 'release-intent') Object.assign(base, { holdRef: HOLD_REF });
  if (type === 'released' || type === 'release-failed' || type === 'expiry-observed') {
    Object.assign(base, { holdRef: HOLD_REF, reasonCode: type });
  }
  if (type === 'release-all-intent') {
    delete (base as { kind?: unknown }).kind;
    delete (base as { targetDigest?: unknown }).targetDigest;
    Object.assign(base, { reasonCode: 'cleanup' });
  }
  if (type === 'release-all-completed') {
    delete (base as { kind?: unknown }).kind;
    delete (base as { targetDigest?: unknown }).targetDigest;
    Object.assign(base, { reasonCode: 'cleanup', releasedCount: 1 });
  }
  return { ...base, ...overrides } as DurableInputHoldEvent;
}

function append(value: DurableInputHoldEvent): void {
  const result = journal.appendDurableInputHold(value);
  assert.equal(result.ok, true, 'error' in result ? result.error : undefined);
}

test('journal commits ordered input-hold WAL rows without making them replayable actions', () => {
  append(event('acquire-intent'));
  append(event('acquired', { at: 1_100 }));
  append(event('release-intent', { at: 1_200 }));
  append(event('released', { at: 1_300 }));

  const read = readDurableInputHoldWal(wal);
  assert.equal(read.ok, true, JSON.stringify(read.integrityIssues));
  assert.deepEqual(read.rows.map(row => row.event.event), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.deepEqual(read.rows.map(row => row.seq), [1, 2, 3, 4]);
  assert.equal(readDurableActionLifecycleWal(wal).rows.length, 0);
  assert.equal(journal.list(true).some(entry => entry.tool === 'INPUT_HOLD_EVENT'), false);
  assert.equal(journal.list(false).some(entry => entry.tool === 'INPUT_HOLD_EVENT'), true);
  assert.equal(scoreJournalLines(journal.list(false)).totals.action_steps, 0);
});

test('journal rejects malformed input-hold events before writing and fails closed without a disk path', () => {
  assert.deepEqual(journal.appendDurableInputHold({ ...event('acquire-intent'), target: 'Ctrl+Secret' } as never), {
    ok: false, error: 'invalid-input-hold-event',
  });
  assert.equal(existsSync(wal), false);

  journal.reset();
  journal.configure(true, '', 1000);
  assert.deepEqual(journal.appendDurableInputHold(event('acquire-intent')), {
    ok: false, error: 'durability-unavailable',
  });
});

test('input-hold WAL reader quarantines a bad tail while retaining earlier valid rows', () => {
  append(event('acquire-intent'));
  append(event('acquired', { at: 1_100 }));
  appendFileSync(wal, '{broken\n', 'utf8');
  const read = readDurableInputHoldWal(wal);
  assert.equal(read.ok, false);
  assert.equal(read.quarantined, 1);
  assert.deepEqual(read.rows.map(row => row.event.event), ['acquire-intent', 'acquired']);
});

test('action and input-hold readers isolate their own event families in a mixed WAL', () => {
  append(event('acquire-intent'));
  const action = journal.appendDurableActionLifecycle({
    v: 1,
    lifecycleId: `ALC-${'b'.repeat(32)}`,
    stage: 'intent',
    at: 1_100,
    phase: 'preparing',
    dangerous: false,
    dryRun: false,
    actionKey: 'hold_key',
    surface: 'host:0',
  });
  assert.equal(action.ok, true, 'error' in action ? action.error : undefined);
  append(event('acquired', { at: 1_200 }));

  assert.deepEqual(readDurableInputHoldWal(wal).rows.map(row => row.event.event), ['acquire-intent', 'acquired']);
  const actions = readDurableActionLifecycleWal(wal);
  assert.equal(actions.ok, true, JSON.stringify(actions.integrityIssues));
  assert.deepEqual(actions.rows.map(row => row.event.stage), ['intent']);
});

test('input-hold correlation values are secret-safe and never persist raw targets or lease ids', () => {
  const target = 'Ctrl+Secret';
  const holdId = 'raw-hold-id';
  const targetDigest = durableInputHoldTargetDigest(target);
  const holdRef = durableInputHoldRef(holdId);
  append(event('acquire-intent', { targetDigest }));
  append(event('acquired', { at: 1_100, targetDigest, holdRef }));
  const text = readFileSync(wal, 'utf8');
  assert.equal(text.includes(target), false);
  assert.equal(text.includes(holdId), false);
  assert.equal(text.includes(targetDigest), true);
  assert.equal(text.includes(holdRef), true);
  assert.match(createDurableInputHoldLifecycleId(), /^IHL-[0-9a-f]{32}$/);
});
