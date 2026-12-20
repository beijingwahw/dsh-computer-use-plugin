import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approval,
  resetApproval,
  setConfirmCodeChannel,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { reversalEscrow } from '../src/reversalEscrow.ts';
import {
  ActionLifecycleMachine,
  runActionLifecycle,
  runActionLifecycleDeferred,
} from '../src/actionLifecycle.ts';
import { runActionSpine } from '../src/tools/actionSpine.ts';
import { journal } from '../src/journal.ts';
import { scoreJournalLines } from '../src/processScore.ts';
import { journalToProv, provSummary } from '../src/prov.ts';

const deliveries: ConfirmCodeDelivery[] = [];
const targetHint = { tool: 'click_mouse', x: 0.5, y: 0.5, target_description: 'delete order' } as const;

beforeEach(() => {
  resetApproval();
  reversalEscrow.reset();
  journal.reset();
  journal.configure(true, '', 1000);
  deliveries.length = 0;
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
});

afterEach(() => {
  resetApproval();
  reversalEscrow.reset();
  journal.reset();
  journal.configure(true, '', 1000);
  setConfirmCodeChannel(null);
});

function lifecycleAuditRows(): Array<Record<string, any>> {
  return journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
}

function grantedToken(): string {
  const pa = approval.request('delete order', { target: targetHint });
  const delivery = deliveries.find(item => item.token === pa.token);
  assert.ok(delivery);
  assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: delivery.confirmCode }).ok, true);
  return pa.token;
}

test('action lifecycle machine rejects illegal transitions and keeps bounded defensive traces', () => {
  const machine = new ActionLifecycleMachine({ maxTrace: 3, maxInvariants: 2, now: () => 7 });
  assert.equal(machine.dispatch({ phase: 'dispatched', kind: 'dispatch-boundary' }), false);
  assert.equal(machine.snapshot().phase, 'idle');
  assert.deepEqual(machine.snapshot().invariants, ['illegal:idle->dispatched:dispatch-boundary']);
  assert.equal(machine.dispatch({ phase: 'preparing', kind: 'prepare', actionKey: 'click:abc', token: 'secret-token' }), true);
  assert.equal(machine.dispatch({ phase: 'prepared', kind: 'prepared' }), true);
  assert.equal(machine.dispatch({ phase: 'reserving', kind: 'reserve' }), true);
  const snapshot = machine.snapshot();
  assert.equal(snapshot.trace.length, 3);
  assert.deepEqual(snapshot.trace.map(event => event.seq), [1, 2, 3]);
  assert.equal(JSON.stringify(snapshot.trace).includes('secret-token'), false);
  assert.equal(snapshot.trace[0]?.tokenId?.length, 8);
  snapshot.trace[0]!.actionKey = 'mutated';
  assert.equal(machine.snapshot().trace[0]?.actionKey, 'click:abc');
  assert.equal(machine.dispatch({ phase: 'reserved', kind: 'reserved' }), true);
  assert.deepEqual(machine.snapshot().trace.map(event => event.seq), [2, 3, 4]);
});

test('action lifecycle runner records an explicit dispatch boundary and finishes', async () => {
  const events: string[] = [];
  const out = await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:ok',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => ({ verified: true, available: true }),
    onEvent: event => events.push(event.kind),
  });
  assert.equal(out.ok, true);
  assert.equal(out.dispatched, true);
  assert.equal(out.boundaryCrossed, true);
  assert.equal(out.value, 'clicked');
  assert.equal(out.settlement, 'not-applicable');
  assert.equal(out.phase, 'finished');
  assert.deepEqual(events, [
    'prepare', 'prepared', 'reserve', 'reserved', 'dispatch-start',
    'dispatch-boundary', 'verify', 'settle', 'settle', 'finish',
  ]);
});

test('action lifecycle runner consumes a verified dangerous attempt exactly once', async () => {
  const token = grantedToken();
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(out.settlement, 'consumed');
  assert.equal(approval.status(token).present, false);
  assert.equal(out.trace.filter(event => event.kind === 'settle').length, 2);
});

test('action lifecycle runner settles verification exceptions instead of leaking reservations', async () => {
  const token = grantedToken();
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => { throw new Error('verifier exploded'); },
  });
  assert.equal(out.ok, true);
  assert.equal(out.verification.available, false);
  assert.equal(out.settlement, 'attempt-registered');
  assert.equal(approval.status(token).present, true);
  assert.equal(approval.status(token).attempts, 1);
  assert.ok(out.trace.some(event => event.kind === 'verify-failed'));
});

test('action lifecycle runner traces prepare failures through settlement before abort', async () => {
  const token = grantedToken();
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    prepare: async () => { throw new Error('prepare exploded'); },
    dispatch: async () => 'must not dispatch',
  });
  assert.equal(out.ok, false);
  assert.equal(out.dispatched, false);
  assert.equal(out.settlement, 'aborted-pre-dispatch');
  assert.equal(approval.status(token).attempts, 0);
  assert.deepEqual(out.trace.map(event => event.kind), [
    'prepare', 'prepare-failed', 'settle', 'settle', 'abort', 'finish',
  ]);
  assert.deepEqual(out.trace.map(event => event.phase), [
    'preparing', 'preparing', 'settling', 'settled', 'aborted', 'finished',
  ]);
});

test('action lifecycle runner traces reservation denial through settlement before abort', async () => {
  const token = grantedToken();
  assert.equal(approval.beginAttempt(token, { target: targetHint }), true);
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => 'must not dispatch',
  });
  assert.equal(out.ok, false);
  assert.equal(out.dispatched, false);
  assert.equal(out.settlement, 'aborted-pre-dispatch');
  assert.deepEqual(out.trace.map(event => event.kind), [
    'prepare', 'prepared', 'reserve', 'settle', 'settle', 'reserve-denied', 'finish',
  ]);
  assert.deepEqual(out.trace.map(event => event.phase), [
    'preparing', 'prepared', 'reserving', 'settling', 'settled', 'aborted', 'finished',
  ]);
  approval.attemptFailed(token, 'test cleanup');
});

test('action lifecycle runner distinguishes pre-boundary and post-boundary failures', async () => {
  const preToken = grantedToken();
  const pre = await runActionLifecycle({
    token: preToken,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => { throw new Error('guard failed'); },
  });
  assert.equal(pre.boundaryCrossed, false);
  assert.equal(pre.settlement, 'aborted-pre-dispatch');
  assert.equal(approval.status(preToken).attempts, 0);
  assert.deepEqual(pre.trace.map(event => event.kind), [
    'prepare', 'prepared', 'reserve', 'reserved', 'dispatch-start',
    'settle', 'settle', 'dispatch-failed', 'finish',
  ]);
  assert.deepEqual(pre.trace.map(event => event.phase), [
    'preparing', 'prepared', 'reserving', 'reserved', 'dispatching',
    'settling', 'settled', 'aborted', 'finished',
  ]);

  const postToken = grantedToken();
  const post = await runActionLifecycle({
    token: postToken,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); throw new Error('transport timeout'); },
  });
  assert.equal(post.boundaryCrossed, true);
  assert.equal(post.settlement, 'attempt-registered');
  assert.equal(approval.status(postToken).attempts, 1);
  assert.deepEqual(post.trace.map(event => event.kind), [
    'prepare', 'prepared', 'reserve', 'reserved', 'dispatch-start',
    'dispatch-boundary', 'settle', 'settle', 'dispatch-failed', 'finish',
  ]);
  assert.deepEqual(post.trace.map(event => event.phase), [
    'preparing', 'prepared', 'reserving', 'reserved', 'dispatching',
    'dispatched', 'settling', 'settled', 'failed', 'finished',
  ]);
});

test('deferred action lifecycle keeps the reservation until one explicit finalization', async () => {
  const token = grantedToken();
  const out = await runActionLifecycleDeferred({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
  });
  assert.equal(out.ok, true);
  assert.equal(out.dispatched, true);
  assert.equal(out.boundaryCrossed, true);
  assert.equal(out.phase, 'dispatched');
  assert.equal(out.trace.some(event => event.kind === 'settle'), false);
  assert.equal(approval.status(token).attempts, 1);

  const first = out.finalize({ worldVerified: true, available: true });
  const second = out.finalize({ worldVerified: false, available: true });
  assert.equal(first.settlement, 'consumed');
  assert.deepEqual(second, first);
  assert.equal(approval.status(token).present, false);
  assert.equal(first.trace.filter(event => event.kind === 'settle').length, 2);
  assert.equal(first.trace.filter(event => event.kind === 'finish').length, 1);
});

test('deferred action lifecycle aborts a step that never crossed the physical boundary', async () => {
  const token = grantedToken();
  const out = await runActionLifecycleDeferred({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => 'blocked before dispatch',
  });
  assert.equal(out.ok, true);
  assert.equal(out.dispatched, false);
  assert.equal(out.boundaryCrossed, false);
  const final = out.finalize({ worldVerified: null, available: false, reason: 'guard-blocked' });
  assert.equal(final.settlement, 'aborted-pre-dispatch');
  assert.equal(approval.status(token).attempts, 0);
  assert.deepEqual(final.trace.map(event => event.kind), [
    'prepare', 'prepared', 'reserve', 'reserved', 'dispatch-start',
    'settle', 'settle', 'abort', 'finish',
  ]);
});

test('deferred action lifecycle settles post-boundary dispatch uncertainty automatically', async () => {
  const token = grantedToken();
  const out = await runActionLifecycleDeferred({
    token,
    dangerous: true,
    targetHint,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); throw new Error('transport lost'); },
  });
  assert.equal(out.ok, false);
  assert.equal(out.dispatched, true);
  assert.equal(out.phase, 'finished');
  assert.equal(approval.status(token).attempts, 1);
  const final = out.finalize({ worldVerified: true, available: true });
  assert.equal(final.settlement, 'attempt-registered');
  assert.equal(final.trace.filter(event => event.kind === 'finish').length, 1);
  assert.equal(final.trace.filter(event => event.kind === 'settle').length, 2);
});

test('action lifecycle audit is opt-in and writes one chain-safe marker outside the action view', async () => {
  await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:audit-off',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(lifecycleAuditRows().length, 0, 'default off adds no journal row');

  await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:audit-on',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => ({ verified: true, available: true }),
  });
  const rows = lifecycleAuditRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.status, 'MARKER');
  assert.equal(rows[0]?.args.ok, true);
  assert.equal(rows[0]?.args.phase, 'finished');
  assert.equal(rows[0]?.args.dispatched, true);
  assert.equal(rows[0]?.args.boundaryCrossed, true);
  assert.equal(rows[0]?.args.settlement, 'not-applicable');
  assert.equal(rows[0]?.args.trace.length, 10);
  assert.equal(journal.verify().ok, true);
  assert.equal(journal.list(true).some(entry => entry.tool === 'ACTION_LIFECYCLE'), false);

  const score = scoreJournalLines(journal.list(false));
  assert.equal(score.totals.marker_lines, 1);
  assert.equal(score.totals.action_steps, 0);
  assert.equal(score.totals.lines_unscored_tool, 0);
  const prov = journalToProv(journal.list(false));
  assert.equal(Object.keys(prov.activity).length, 0);
  assert.deepEqual(provSummary(journal.list(false)), {
    entries: 1, actions: 0, markers: 1, derivedEdges: 0,
  });
});

test('action lifecycle audit records every automatic failure path exactly once', async () => {
  journal.reset();
  const prepared = await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:prepare-failed',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    prepare: async () => { throw new Error('prepare exploded'); },
    dispatch: async () => 'must not dispatch',
  });
  assert.equal(prepared.ok, false);
  assert.equal(lifecycleAuditRows().length, 1);
  assert.equal(lifecycleAuditRows()[0]?.args.settlement, 'not-applicable');
  assert.equal(lifecycleAuditRows()[0]?.args.trace.some((event: any) => event.phase === 'aborted'), true);
  assert.equal(lifecycleAuditRows()[0]?.args.trace.some((event: any) => event.reason === 'prepare-failed'), true);

  journal.reset();
  const token = grantedToken();
  assert.equal(approval.beginAttempt(token, { target: targetHint }), true);
  const denied = await runActionLifecycle({
    token,
    dangerous: true,
    targetHint,
    actionKey: 'click:reserve-denied',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async () => 'must not dispatch',
  });
  assert.equal(denied.ok, false);
  assert.equal(lifecycleAuditRows().length, 1);
  assert.equal(lifecycleAuditRows()[0]?.args.settlement, 'aborted-pre-dispatch');
  assert.equal(lifecycleAuditRows()[0]?.args.trace.some((event: any) => event.kind === 'reserve-denied'), true);
  approval.attemptFailed(token, 'test cleanup');

  journal.reset();
  const pre = await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:pre-boundary',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async () => { throw new Error('guard failed'); },
  });
  assert.equal(pre.ok, false);
  assert.equal(lifecycleAuditRows().length, 1);
  assert.equal(lifecycleAuditRows()[0]?.args.boundaryCrossed, false);
  assert.equal(lifecycleAuditRows()[0]?.args.settlement, 'not-applicable');
  assert.equal(lifecycleAuditRows()[0]?.args.trace.some((event: any) => event.phase === 'aborted'), true);

  journal.reset();
  const post = await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:post-boundary',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); throw new Error('transport lost'); },
  });
  assert.equal(post.ok, false);
  assert.equal(lifecycleAuditRows().length, 1);
  assert.equal(lifecycleAuditRows()[0]?.args.boundaryCrossed, true);
  assert.equal(lifecycleAuditRows()[0]?.args.settlement, 'not-applicable');
  assert.equal(lifecycleAuditRows()[0]?.args.trace.some((event: any) => event.phase === 'failed'), true);

  journal.reset();
  const verifyFailed = await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:verify-failed',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => { throw new Error('verifier exploded'); },
  });
  assert.equal(verifyFailed.ok, true);
  assert.equal(lifecycleAuditRows().length, 1);
  assert.equal(lifecycleAuditRows()[0]?.args.trace.some((event: any) => event.reason === 'verification-error'), true);
});

test('deferred action lifecycle audit waits for one idempotent finalization', async () => {
  const out = await runActionLifecycleDeferred({
    dangerous: false,
    actionKey: 'replay:audit',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
  });
  assert.equal(lifecycleAuditRows().length, 0);
  const first = out.finalize({ worldVerified: true, available: true, reason: 'replay-step-verified' });
  const second = out.finalize({ worldVerified: false, available: true, reason: 'duplicate-finalize' });
  assert.deepEqual(second, first);
  assert.equal(lifecycleAuditRows().length, 1);
  assert.equal(lifecycleAuditRows()[0]?.args.settlement, 'not-applicable');
  assert.equal(lifecycleAuditRows()[0]?.args.trace.filter((event: any) => event.kind === 'finish').length, 1);
});

test('action lifecycle audit hardens reasons and never persists raw tokens or exception text', async () => {
  const rawToken = 'secret-token-value';
  const secretText = 'typed password and OCR snippet';
  const out = await runActionLifecycle({
    token: rawToken,
    dangerous: false,
    actionKey: 'click:secret-safe',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    prepare: async () => { throw new Error(`${secretText} ${rawToken}`); },
    dispatch: async () => 'must not dispatch',
  });
  assert.equal(out.ok, false);
  assert.match(out.error ?? '', /secret-token-value/);
  const rows = lifecycleAuditRows();
  assert.equal(rows.length, 1);
  const serialized = JSON.stringify(rows);
  assert.equal(serialized.includes(rawToken), false);
  assert.equal(serialized.includes(secretText), false);
  assert.equal(rows[0]?.args.tokenId?.length, 8);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason === 'prepare-failed'), true);
  assert.equal(rows[0]?.args.trace.some((event: any) => event.reason?.includes('secret')), false);

  journal.reset();
  const deferred = await runActionLifecycleDeferred({
    dangerous: false,
    actionKey: 'replay:invalid-reason',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
  });
  deferred.finalize({ worldVerified: true, available: true, reason: `free text ${secretText}` });
  const invalidRows = lifecycleAuditRows();
  assert.equal(invalidRows.length, 1);
  assert.equal(JSON.stringify(invalidRows).includes(secretText), false);
  assert.equal(invalidRows[0]?.args.trace.some((event: any) => event.reason === 'invalid-reason'), true);
});

test('action lifecycle audit failure is fail-open', async t => {
  t.mock.method(journal, 'appendMarker', async () => { throw new Error('journal disk full'); });
  const out = await runActionLifecycle({
    dangerous: false,
    actionKey: 'click:audit-failure',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'clicked'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(out.ok, true);
  assert.equal(out.phase, 'finished');
  assert.equal(out.settlement, 'not-applicable');
});

test('action spine reservation denial aborts the minted escrow plan without compensation', async () => {
  reversalEscrow.arm({});
  const token = grantedToken();
  const minted = await reversalEscrow.mintPlan({
    semantics: 'text-input',
    approvalToken: token,
    tool: 'type_text',
  });
  assert.equal(minted.ok, true);
  if (!minted.ok) return;
  assert.equal(approval.beginAttempt(token, { target: targetHint, escrow: { planId: minted.plan.planId } }), true);
  const out = await runActionSpine({
    token,
    dangerous: true,
    targetHint,
    escrowPlanId: minted.plan.planId,
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    dispatch: async () => 'must not dispatch',
  });
  await reversalEscrow.idle();
  assert.equal(out.ok, false);
  assert.equal(out.dispatched, false);
  assert.equal(out.settlement, 'aborted-pre-dispatch');
  assert.equal(reversalEscrow.stats().inFlight, 0);
  approval.attemptFailed(token, 'test cleanup');
});
