import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  approval,
  resetApproval,
  setConfirmCodeChannel,
  type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { reversalEscrow } from '../src/reversalEscrow.ts';
import {
  CompensationTracker,
  configureCompensationTracker,
  getCompensationTracker,
  type CompensationTrackerPort,
} from '../src/compensationTracker.ts';
import { runActionLifecycle, runActionLifecycleDeferred } from '../src/actionLifecycle.ts';
import { journal } from '../src/journal.ts';
import { scoreJournalLines } from '../src/processScore.ts';
import { journalToProv, provSummary } from '../src/prov.ts';
import { defaultReplayGateConfig, gatedReplayOne } from '../src/replayGate.ts';

const HASH_A = '0'.repeat(64);

function grantedToken(description = 'replace text'): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(delivery => { deliveries.push({ ...delivery }); });
  const requested = approval.request(description, { maxAttempts: 3 });
  assert.equal(approval.grantDetailed(requested.token, true, {
    confirmCode: deliveries.find(delivery => delivery.token === requested.token)?.confirmCode,
  }).ok, true);
  return requested.token;
}

async function mintPlan(token: string): Promise<string> {
  const minted = await reversalEscrow.mintPlan({
    semantics: 'text-input',
    approvalToken: token,
    tool: 'type_text',
    description: 'TOP-SECRET typed text and OCR snippet',
  });
  assert.equal(minted.ok, true, JSON.stringify(minted));
  if (!minted.ok) throw new Error('unreachable');
  return minted.plan.planId;
}

function armEscrow(tracker: CompensationTracker): void {
  reversalEscrow.arm({
    now: () => Date.now(),
    hashPort: { capture: async () => HASH_A },
    executorPort: { execute: async () => ({ ok: true }) },
    compensationObserver: tracker.record,
  });
}

function compensationRows(): Array<Record<string, any>> {
  return journal.list(false).filter(entry => entry.tool === 'ACTION_COMPENSATION');
}

async function flushSidecars(): Promise<void> {
  await new Promise<void>(resolve => setImmediate(resolve));
}

beforeEach(() => {
  resetApproval();
  reversalEscrow.reset();
  journal.reset();
  journal.configure(true, '', 1000);
  configureCompensationTracker(null);
});

afterEach(() => {
  resetApproval();
  reversalEscrow.reset();
  journal.reset();
  journal.configure(true, '', 1000);
  configureCompensationTracker(null);
  setConfirmCodeChannel(null);
});

test('compensation lifecycle integration: default off adds no tracker or marker', async () => {
  const tracker = new CompensationTracker();
  armEscrow(tracker);
  const token = grantedToken();
  const planId = await mintPlan(token);
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    escrowPlanId: planId,
    actionKey: 'type:text',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
    verify: async () => ({ verified: false, available: true }),
  });
  await reversalEscrow.idle();
  await flushSidecars();
  assert.equal(out.settlement, 'attempt-registered');
  assert.equal(out.compensation, undefined);
  assert.equal(compensationRows().length, 0);
  assert.equal(getCompensationTracker(), null);
});

test('compensation lifecycle integration: automatic runner waits only when configured', async () => {
  const tracker = new CompensationTracker({ now: () => 2_000 });
  configureCompensationTracker(tracker);
  const token = grantedToken();
  const planId = 'ESC-AUTO-WAIT';
  const timer = setTimeout(() => {
    tracker.record({ kind: 'claim', planId, trigger: 'acceptance-failed' });
    tracker.record({ kind: 'step-start', planId, stepIndex: 0, stepMethod: 'hotkey' });
    tracker.record({ kind: 'verify-start', planId });
    tracker.record({ kind: 'verify-pass', planId });
  }, 5);
  try {
    const waited = await runActionLifecycle({
      token,
      dangerous: true,
      escrowPlanId: planId,
      actionKey: 'type:text',
      dryRun: false,
      verifyActions: true,
      allowUnverifiedDangerous: false,
      compensationWaitMs: 1_000,
      dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
      verify: async () => ({ verified: false, available: true }),
    });
    assert.equal(waited.compensation?.snapshot.phase, 'verified');
  } finally {
    clearTimeout(timer);
  }

  const immediateToken = grantedToken();
  const immediate = await runActionLifecycle({
    token: immediateToken,
    dangerous: true,
    escrowPlanId: 'ESC-NO-WAIT',
    actionKey: 'type:text',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    compensationWaitMs: 0,
    dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
    verify: async () => ({ verified: false, available: true }),
  });
  assert.equal(immediate.compensation?.snapshot.phase, 'requested');
});

test('compensation lifecycle integration: enabled tracker writes one secret-safe terminal marker', async () => {
  const tracker = new CompensationTracker();
  configureCompensationTracker(tracker);
  armEscrow(tracker);
  const token = grantedToken();
  const planId = await mintPlan(token);
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    escrowPlanId: planId,
    actionKey: 'type:text',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
    verify: async () => ({ verified: false, available: true }),
  });
  await reversalEscrow.idle();
  await tracker.wait(planId, 1_000);
  await flushSidecars();
  assert.equal(out.settlement, 'attempt-registered');
  assert.equal(out.compensation?.planId, planId);
  const rows = compensationRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.args.outcome, 'verified');
  assert.equal(rows[0]?.args.planId, planId);
  assert.equal(rows[0]?.args.executedSteps, 1);
  const serialized = JSON.stringify(rows);
  assert.doesNotMatch(serialized, /TOP-SECRET|typed text and OCR snippet/);
  assert.equal(serialized.includes(token), false);
  assert.equal(scoreJournalLines(journal.list(false)).totals.action_steps, 0);
  assert.equal(scoreJournalLines(journal.list(false)).totals.marker_lines, 2);
  assert.equal(Object.keys(journalToProv(journal.list(false)).activity).length, 0);
  assert.deepEqual(provSummary(journal.list(false)), {
    entries: 2, actions: 0, markers: 2, derivedEdges: 1,
  });
});

test('compensation lifecycle integration: audit off keeps tracker but writes no marker', async () => {
  const tracker = new CompensationTracker();
  configureCompensationTracker(tracker);
  armEscrow(tracker);
  const token = grantedToken();
  const planId = await mintPlan(token);
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    escrowPlanId: planId,
    actionKey: 'type:text',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
    verify: async () => ({ verified: false, available: true }),
  });
  await reversalEscrow.idle();
  await tracker.wait(planId, 1_000);
  await flushSidecars();
  assert.equal(out.compensation?.planId, planId);
  assert.equal(compensationRows().length, 0);
});

test('compensation lifecycle integration: deferred finalize is exactly once for tracking and audit', async () => {
  const tracker = new CompensationTracker();
  configureCompensationTracker(tracker);
  armEscrow(tracker);
  const token = grantedToken();
  const planId = await mintPlan(token);
  const out = await runActionLifecycleDeferred({
    token,
    dangerous: true,
    escrowPlanId: planId,
    actionKey: 'type:text',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
  });
  const first = out.finalize({ worldVerified: false, available: true, reason: 'no-effect' });
  const second = out.finalize({ worldVerified: true, available: true, reason: 'duplicate' });
  assert.deepEqual(second, first);
  await reversalEscrow.idle();
  await tracker.wait(planId, 1_000);
  await flushSidecars();
  assert.equal(first.compensation?.planId, planId);
  assert.equal(compensationRows().length, 1);
});

test('compensation lifecycle integration: tracker failure is fail-open', async () => {
  const token = grantedToken();
  const planId = await mintPlan(token);
  const throwingTracker: CompensationTrackerPort = {
    track: () => { throw new Error('tracker unavailable'); },
    snapshot: () => null,
    wait: async () => null,
  };
  const out = await runActionLifecycle({
    token,
    dangerous: true,
    escrowPlanId: planId,
    actionKey: 'type:text',
    dryRun: false,
    verifyActions: true,
    allowUnverifiedDangerous: false,
    audit: true,
    compensationTracker: throwingTracker,
    dispatch: async boundary => { boundary.markDispatched(); return 'typed'; },
    verify: async () => ({ verified: false, available: true }),
  });
  await reversalEscrow.idle();
  await flushSidecars();
  assert.equal(out.settlement, 'attempt-registered');
  assert.equal(out.compensation, undefined);
  assert.equal(compensationRows().length, 0);
});

test('compensation lifecycle integration: replay without an escrow plan never queries the tracker', async () => {
  let trackerCalls = 0;
  const tracker: CompensationTrackerPort = {
    track: () => {
      trackerCalls++;
      throw new Error('replay without a plan must not track compensation');
    },
    snapshot: () => {
      trackerCalls++;
      return null;
    },
    wait: async () => {
      trackerCalls++;
      return null;
    },
  };
  configureCompensationTracker(tracker);
  const token = grantedToken('delete order');
  const out = await gatedReplayOne({
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: 'delete order' },
  }, { ...defaultReplayGateConfig(), actionSpineLifecycle: true }, {
    approvalToken: token,
    exec: async (_step, boundary) => {
      boundary?.markDispatched();
      return 'clicked';
    },
    verifyEffect: async () => true,
  });
  assert.equal(out.ok, true, out.line);
  assert.equal(trackerCalls, 0);
  assert.equal((out as unknown as Record<string, unknown>).compensation, undefined);
});

test('compensation lifecycle integration: root composition wiring is present and opt-in', () => {
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(source, /actionSpineCompensationLifecycle === true/);
  assert.match(source, /new CompensationTracker\(/);
  assert.match(source, /compensationObserver: compensationTracker\.record/);
  assert.match(source, /configureCompensationTracker\(null\)/);

  for (const file of ['clickElement.ts', 'typeText.ts', 'scrollPage.ts', 'pressHotkey.ts']) {
    const tool = readFileSync(new URL(`../src/tools/${file}`, import.meta.url), 'utf8');
    assert.match(tool, /compensationStateAnchor\(/, `${file} consumes the recovery anchor helper`);
    assert.match(tool, /compensationWaitMs: config\??\.actionSpineCompensationWaitMs/, `${file} forwards the bounded wait config`);
  }

  for (const file of ['clickMouse.ts', 'dragMouse.ts']) {
    const tool = readFileSync(new URL(`../src/tools/${file}`, import.meta.url), 'utf8');
    assert.match(tool, /compensationStateAnchor\(lifecycleFinalization\.compensation\)/, `${file} consumes the deferred finalization receipt`);
    assert.match(tool, /runActionLifecycleDeferred/, `${file} keeps deferred settlement ownership`);
    assert.match(tool, /targetHint: approvalTargetHint/, `${file} mints with the current action binding`);
  }

  const helper = readFileSync(new URL('../src/replayCompensation.ts', import.meta.url), 'utf8');
  assert.match(helper, /gateByReversibility\(/, 'replay compensation must mint through the shared reversibility spine');
  assert.match(helper, /targetHint: replayTargetHintOf\(/, 'replay mint binds the validated current step');
  assert.match(helper, /prepareReplayCompensation\(/, 'replay compensation helper is present');
  assert.doesNotMatch(helper, /input\.args\??\.(?:escrowPlanId|plan_id)|args\[['"](?:escrowPlanId|plan_id)['"]\]/,
    'replay input must never supply a plan id');

  for (const file of ['../src/tools/replayActions.ts', '../src/replayGate.ts']) {
    const replay = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(replay, /prepareReplayCompensation\(/, `${file} uses the trusted mint helper`);
    assert.doesNotMatch(replay, /args\??\.(?:escrowPlanId|plan_id)|\[['"](?:escrowPlanId|plan_id)['"]\]/,
      `${file} must not read a plan id from replay input`);
  }
});
