import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reversalEscrow, type EscrowStorage } from '../src/reversalEscrow.ts';
import { CompensationTracker } from '../src/compensationTracker.ts';

const HASH_A = '0'.repeat(64);

beforeEach(() => {
  reversalEscrow.reset();
});

afterEach(() => {
  reversalEscrow.reset();
});

test('compensation tracker: track is idempotent and snapshots are defensive', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  const first = await tracker.track({ planId: 'ESC-1', actionKey: 'click:delete', tokenId: 'abcdef12' });
  const second = await tracker.track({ planId: 'ESC-1' });
  assert.equal(first.snapshot.phase, 'requested');
  assert.equal(second.snapshot.phase, 'requested');
  assert.equal(tracker.snapshot('ESC-1')?.stats.requests, 1);
  first.snapshot.trace[0]!.actionKey = 'tampered';
  assert.equal(tracker.snapshot('ESC-1')?.trace[0]?.actionKey, 'click:delete');
});

test('compensation tracker: receipt snapshot is live and idempotent across terminal transition', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  const receipt = tracker.track({ planId: 'ESC-LIVE' });
  assert.equal(receipt.snapshot.phase, 'requested');
  tracker.record({ kind: 'claim', planId: 'ESC-LIVE' });
  tracker.record({ kind: 'step-start', planId: 'ESC-LIVE', stepIndex: 0, stepMethod: 'hotkey' });
  tracker.record({ kind: 'verify-start', planId: 'ESC-LIVE' });
  tracker.record({ kind: 'verify-pass', planId: 'ESC-LIVE' });
  assert.equal(receipt.snapshot.phase, 'verified');
  assert.equal(receipt.snapshot.outcome, 'verified');
  assert.equal(tracker.track({ planId: 'ESC-LIVE' }).snapshot.phase, 'verified');
});

test('compensation tracker: observer auto-requests, records steps, and resolves done', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  assert.equal(tracker.record({ kind: 'claim', planId: 'ESC-2', trigger: 'no-effect' }), true);
  assert.equal(tracker.record({ kind: 'step-start', planId: 'ESC-2', stepIndex: 0, stepMethod: 'hotkey' }), true);
  assert.equal(tracker.record({ kind: 'step-ok', planId: 'ESC-2', stepIndex: 0, stepMethod: 'hotkey' }), true);
  assert.equal(tracker.record({ kind: 'verify-start', planId: 'ESC-2' }), true);
  assert.equal(tracker.record({ kind: 'verify-pass', planId: 'ESC-2' }), true);
  const snapshot = await tracker.wait('ESC-2', 1_000);
  assert.equal(snapshot?.outcome, 'verified');
  assert.equal(snapshot?.executedSteps, 1);
  assert.equal(snapshot?.verification, 'passed');
  const receipt = await tracker.track({ planId: 'ESC-2' });
  assert.equal((await receipt.done).outcome, 'verified');
});

test('compensation tracker: wait is bounded and unknown plans return null', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  await tracker.track({ planId: 'ESC-3' });
  const snapshot = await tracker.wait('ESC-3', 5);
  assert.equal(snapshot?.phase, 'requested');
  assert.equal(await tracker.wait('ESC-MISSING', 5), null);
});

test('reversalEscrow observer maps compensated-verified', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  reversalEscrow.arm({
    now: () => 2_000,
    hashPort: { capture: async () => HASH_A },
    executorPort: { execute: async () => ({ ok: true }) },
    compensationObserver: tracker.record,
  });
  const minted = await reversalEscrow.mintPlan({ semantics: 'text-input', approvalToken: 'APR-VERIFIED' });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  await tracker.track({ planId: minted.plan.planId, actionKey: 'type:text', tokenId: 'abcdef12' });
  await reversalEscrow.settleFailed('APR-VERIFIED', 'no-effect');
  await reversalEscrow.idle();
  const snapshot = tracker.snapshot(minted.plan.planId);
  assert.equal(snapshot?.phase, 'verified');
  assert.equal(snapshot?.outcome, 'verified');
  assert.equal(snapshot?.humanAttention, false);
});

test('reversalEscrow observer maps compensated-unverified without a verification channel', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  reversalEscrow.arm({
    now: () => 2_000,
    executorPort: { execute: async () => ({ ok: true }) },
    compensationObserver: tracker.record,
  });
  const minted = await reversalEscrow.mintPlan({ semantics: 'text-input', approvalToken: 'APR-UNVERIFIED' });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  await tracker.track({ planId: minted.plan.planId });
  await reversalEscrow.settleFailed('APR-UNVERIFIED', 'no-effect');
  await reversalEscrow.idle();
  const snapshot = tracker.snapshot(minted.plan.planId);
  assert.equal(snapshot?.phase, 'unverified');
  assert.equal(snapshot?.verification, 'unavailable');
  assert.equal(snapshot?.humanAttention, false);
});

test('reversalEscrow observer maps degraded-record-only', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  reversalEscrow.arm({
    now: () => 2_000,
    compensationObserver: tracker.record,
  });
  const minted = await reversalEscrow.mintPlan({ semantics: 'text-input', approvalToken: 'APR-DEGRADED' });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  await tracker.track({ planId: minted.plan.planId });
  await reversalEscrow.settleFailed('APR-DEGRADED', 'no-effect');
  await reversalEscrow.idle();
  const snapshot = tracker.snapshot(minted.plan.planId);
  assert.equal(snapshot?.phase, 'degraded');
  assert.equal(snapshot?.outcome, 'degraded');
  assert.equal(snapshot?.humanAttention, false);
});

test('reversalEscrow observer maps compensation-failed to human attention', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  reversalEscrow.arm({
    now: () => 2_000,
    executorPort: { execute: async () => ({ ok: false, detail: 'denied' }) },
    compensationObserver: tracker.record,
  });
  const minted = await reversalEscrow.mintPlan({ semantics: 'text-input', approvalToken: 'APR-FAILED' });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  await tracker.track({ planId: minted.plan.planId });
  await reversalEscrow.settleFailed('APR-FAILED', 'no-effect');
  await reversalEscrow.idle();
  const snapshot = tracker.snapshot(minted.plan.planId);
  assert.equal(snapshot?.phase, 'human-attention');
  assert.equal(snapshot?.outcome, 'human-attention');
  assert.equal(snapshot?.humanAttention, true);
  assert.equal(snapshot?.trace.some(event => event.kind === 'step-failed'), true);
  assert.equal(snapshot?.trace.some(event => event.kind === 'escalate'), true);
});

test('reversalEscrow observer maps crash recovery to human attention', async () => {
  let stored: string | null = null;
  const storage: EscrowStorage = {
    load: () => stored,
    save: text => { stored = text; return { ok: true }; },
    append: line => { stored = `${stored ?? ''}${line}`; return { ok: true }; },
  };
  reversalEscrow.arm({ now: () => 2_000, storage });
  const minted = await reversalEscrow.mintPlan({ semantics: 'text-input' });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;

  reversalEscrow.reset();
  const tracker = new CompensationTracker({ now: () => 3_000 });
  reversalEscrow.arm({ now: () => 3_000, storage, compensationObserver: tracker.record });
  const recovered = reversalEscrow.recover();
  assert.equal(recovered.recovered, 1);
  const snapshot = tracker.snapshot(minted.plan.planId);
  assert.equal(snapshot?.phase, 'human-attention');
  assert.equal(snapshot?.humanAttention, true);
  assert.equal(snapshot?.trace.some(event => event.trigger === 'crash-recovery'), true);
});

test('reversalEscrow observer failures are fail-open', async () => {
  reversalEscrow.arm({
    now: () => 2_000,
    hashPort: { capture: async () => HASH_A },
    executorPort: { execute: async () => ({ ok: true }) },
    compensationObserver: () => { throw new Error('observer exploded'); },
  });
  const minted = await reversalEscrow.mintPlan({ semantics: 'text-input', approvalToken: 'APR-FAIL-OPEN' });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  await assert.doesNotReject(async () => {
    await reversalEscrow.settleFailed('APR-FAIL-OPEN', 'no-effect');
    await reversalEscrow.idle();
  });
  assert.equal(reversalEscrow.dumpLedger()[0]?.outcome, 'compensated-verified');
});
