import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Config, type Config as ConfigType } from '../src/config.ts';
import {
  recoverDurableInputHoldEvents,
  type DurableInputHoldEvent,
  type DurableInputHoldWalRow,
  type InputHoldEventType,
  type InputHoldRecoveryClass,
} from '../src/inputHoldLifecycle.ts';
import {
  queryDurableInputHoldRecovery,
  type DurableInputHoldJournalRecovery,
} from '../src/inputHoldRecovery.ts';
import { flushJournal, journal, type DurableWalCapability } from '../src/journal.ts';
import { createExecutionRecoveryTool, createSelfDiagnoseTool, createVerifyJournalTool } from '../src/tools/observabilityTools.ts';
import { system } from '../src/system.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;
const ID = `IHL-${'a'.repeat(32)}`;
const OTHER_ID = `IHL-${'b'.repeat(32)}`;
const THIRD_ID = `IHL-${'c'.repeat(32)}`;
const DIGEST = '0123456789abcdef';
const OTHER_DIGEST = 'fedcba9876543210';
const HOLD_REF = '0011223344556677';
const OTHER_HOLD_REF = '8899aabbccddeeff';
const HASH = '0'.repeat(64);
const CAPABILITY: DurableWalCapability = {
  level: 'file-fsync', singleWriter: true, platform: 'win32', directoryFsync: 'unsupported',
  lock: 'acquired', adopted: true, walTip: 'b'.repeat(64), walSeq: 9, boot: 1, incompleteHistory: false,
};
let dir = '';
let wal = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-input-hold-recovery-'));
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

function event(type: InputHoldEventType, overrides: Record<string, unknown> = {}): DurableInputHoldEvent {
  const base: Record<string, unknown> = {
    v: 1, holdLifecycleId: ID, event: type, at: 1_000,
    kind: 'key', targetDigest: DIGEST, surface: 'host:0',
  };
  if (type === 'acquire-intent' || type === 'acquired') Object.assign(base, { ttlMs: 1_000, expiresAt: 2_000 });
  if (type === 'acquired') base.holdRef = HOLD_REF;
  if (type === 'release-intent') base.holdRef = HOLD_REF;
  if (type === 'released' || type === 'release-failed' || type === 'expiry-observed') {
    Object.assign(base, { holdRef: HOLD_REF, reasonCode: type });
  }
  if (type === 'release-all-intent' || type === 'release-all-completed') {
    delete base.kind;
    delete base.targetDigest;
    base.reasonCode = 'cleanup';
    if (type === 'release-all-completed') base.releasedCount = 1;
  }
  return { ...base, ...overrides } as unknown as DurableInputHoldEvent;
}

function row(seq: number, value: DurableInputHoldEvent): DurableInputHoldWalRow {
  return { seq, hash: HASH, event: value };
}

function recoveryOf(rows: DurableInputHoldWalRow[], incompleteHistory = false): DurableInputHoldJournalRecovery {
  const report = recoverDurableInputHoldEvents(rows, { incompleteHistory, now: 1_500 });
  return {
    ok: report.ok && !incompleteHistory,
    quarantined: 0,
    incompleteHistory,
    integrityIssues: incompleteHistory ? ['incomplete-history'] : [],
    report,
  };
}

function query(recovery: DurableInputHoldJournalRecovery, options: Parameters<typeof queryDurableInputHoldRecovery>[1] = {}) {
  return queryDurableInputHoldRecovery(undefined, {
    ...options,
    readWal: () => recovery,
    capability: () => CAPABILITY,
  });
}

function append(value: DurableInputHoldEvent): void {
  const result = journal.appendDurableInputHold(value);
  assert.equal(result.ok, true, 'error' in result ? result.error : undefined);
}

async function runTool(tool: unknown, args: unknown = {}): Promise<any> {
  return JSON.parse(await (tool as { execute: (input: unknown) => Promise<string> }).execute(args));
}

test('input-hold recovery query classifies held and expired leases without mutating the WAL', () => {
  append(event('acquire-intent'));
  append(event('acquired', { at: 1_100 }));
  const before = readFileSync(wal, 'utf8');
  const held = queryDurableInputHoldRecovery(wal, { now: 1_500, capability: () => CAPABILITY });
  assert.equal(held.status, 'DEGRADED');
  assert.equal(held.state_anchor.counts.held, 1);
  assert.equal(held.holds[0]?.classification, 'held');
  assert.equal(held.holds[0]?.recommendedAction, 'release-required');
  assert.match(held.next_step, /remains held/);
  const expired = queryDurableInputHoldRecovery(wal, { now: 2_001, capability: () => CAPABILITY });
  assert.equal(expired.holds[0]?.classification, 'expiry-unverified');
  assert.equal(expired.state_anchor.counts.expiry_unverified, 1);
  assert.equal(readFileSync(wal, 'utf8'), before);
});

test('input-hold recovery query filters, includes released leases and reports truncation', () => {
  const recovery = recoveryOf([
    row(1, event('acquire-intent')),
    row(2, event('acquired', { at: 1_100 })),
    row(3, event('acquire-intent', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, at: 1_200 })),
    row(4, event('acquired', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, holdRef: OTHER_HOLD_REF, at: 1_300 })),
    row(5, event('release-intent', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, holdRef: OTHER_HOLD_REF, at: 1_400 })),
    row(6, event('released', { holdLifecycleId: OTHER_ID, targetDigest: OTHER_DIGEST, holdRef: OTHER_HOLD_REF, at: 1_500 })),
  ]);
  const open = query(recovery);
  assert.equal(open.holds.length, 1);
  assert.equal(open.holds[0]?.holdLifecycleId, ID);
  assert.equal(open.state_anchor.counts.total, 2);
  assert.equal(open.state_anchor.counts.released, 1);
  const released = query(recovery, { classification: 'released', includeReleased: true });
  assert.equal(released.holds[0]?.holdLifecycleId, OTHER_ID);
  const truncated = query(recovery, { includeReleased: true, limit: 1 });
  assert.equal(truncated.holds.length, 1);
  assert.equal(truncated.state_anchor.truncated, true);
});

test('invalid input-hold filters return before invoking the WAL reader', () => {
  let reads = 0;
  const result = queryDurableInputHoldRecovery(undefined, {
    classification: 'not-a-class' as never,
    readWal: () => { reads++; throw new Error('must-not-read'); },
    capability: () => CAPABILITY,
  });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.error, 'invalid-query');
  assert.equal(reads, 0);
});

test('missing and integrity-damaged input-hold history fail closed without leaking paths or raw targets', () => {
  const missing = queryDurableInputHoldRecovery(path.join(dir, 'missing.jsonl.wal'), { capability: () => CAPABILITY });
  assert.equal(missing.status, 'FAILED');
  assert.equal(missing.error, 'wal-missing');
  assert.equal(JSON.stringify(missing).includes(dir), false);

  const damaged = query(recoveryOf([row(1, event('acquired'))], true));
  assert.equal(damaged.status, 'DEGRADED');
  assert.equal(damaged.holds[0]?.classification, 'incomplete');
  assert.ok(damaged.integrity_issues.some(issue => issue.code === 'incomplete-history'));
  const serialized = JSON.stringify(damaged);
  assert.equal(serialized.includes('Ctrl+Secret'), false);
  assert.equal(serialized.includes('raw-hold-id'), false);
});

test('execution_recovery exposes secret-safe input-hold recovery alongside action recovery', async () => {
  const now = Date.now();
  append(event('acquire-intent', { at: now, expiresAt: now + 60_000 }));
  append(event('acquired', { at: now + 1, expiresAt: now + 60_000 }));
  const before = readFileSync(wal, 'utf8');
  const tool = createExecutionRecoveryTool(resolve({
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: true,
  }));
  const result = await runTool(tool, { limit: 10 });
  assert.equal(result.status, 'DEGRADED');
  assert.equal(result.input_holds.status, 'DEGRADED');
  assert.equal(result.input_holds.holds[0]?.classification, 'held');
  assert.equal(JSON.stringify(result).includes(dir), false);
  assert.equal(readFileSync(wal, 'utf8'), before);

  const legacyTool = createExecutionRecoveryTool(resolve({
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: false,
  }));
  const legacy = await runTool(legacyTool, { limit: 10, hold_classification: 'held' });
  assert.equal(legacy.input_holds, undefined);
  assert.equal('hold_classification' in (legacyTool as any).parameters, false);
  assert.equal(readFileSync(wal, 'utf8'), before);
});

test('verify_journal and self_diagnose gate input-hold summaries behind the opt-in flag', async t => {
  t.mock.method(system, 'captureScreen', async () => Buffer.from([0]));
  const now = Date.now();
  append(event('acquire-intent', { at: now, expiresAt: now + 60_000 }));
  append(event('acquired', { at: now + 1, expiresAt: now + 60_000 }));
  const legacy = await runTool(createVerifyJournalTool(resolve({ actionSpineLifecycleDurable: true, actionSpineInputHoldLifecycle: false })));
  assert.equal(legacy.state_anchor.durable_wal.input_holds, undefined);
  const enabled = await runTool(createVerifyJournalTool(resolve({ actionSpineLifecycleDurable: true, actionSpineInputHoldLifecycle: true })));
  assert.equal(enabled.status, 'DEGRADED');
  assert.equal(enabled.state_anchor.durable_wal.input_holds.counts.held, 1);

  const disabled = await runTool(createSelfDiagnoseTool(resolve({ actionSpineLifecycleDurable: true, actionSpineInputHoldLifecycle: false })));
  assert.equal(disabled.checks.some((check: any) => check.subsystem === 'durable-input-hold'), false);
  const on = await runTool(createSelfDiagnoseTool(resolve({ actionSpineLifecycleDurable: true, actionSpineInputHoldLifecycle: true })));
  const check = on.checks.find((item: any) => item.subsystem === 'durable-input-hold');
  assert.equal(check?.status, 'AMBER');
  assert.match(check?.detail ?? '', /1 held/);
});
