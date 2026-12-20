import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ObservationActionBudget,
  type ObservationBudgetInput,
} from '../src/autonomy/observationBudget.ts';

function input(
  kind: string,
  at: number,
  snapshotDhash: string | null,
  outcome: ObservationBudgetInput['outcome'] = 'progress',
): ObservationBudgetInput {
  return {
    action: { kind, target: { label: 'PRIVATE TARGET' } },
    outcome,
    snapshotDhash,
    at,
    physicalDispatches: kind === 'scroll' ? 1 : 0,
  };
}

test('observation budget: default snapshot is deterministic and secret-safe', () => {
  const budget = new ObservationActionBudget();
  const snapshot = budget.snapshot();
  assert.deepEqual(snapshot, budget.snapshot());
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.secretSafe, true);
  assert.equal(snapshot.enabled, true);
  assert.deepEqual(snapshot.limits, { maxActions: 6, maxMs: 12_000, maxNoGain: 3 });
  assert.equal(snapshot.usedActions, 0);
  assert.equal(snapshot.remainingActions, 6);
  assert.equal(snapshot.startedAt, null);
  assert.equal(snapshot.elapsedMs, 0);
  assert.equal(snapshot.remainingMs, 12_000);
  assert.deepEqual(snapshot.byKind, { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 });
  assert.deepEqual(snapshot.byOutcome, { progress: 0, no_effect: 0, regress: 0, error: 0 });
  assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE TARGET/);
});

test('observation budget: non-observation actions are allowed and do not consume budget', () => {
  const budget = new ObservationActionBudget({ maxActions: 1 });
  budget.record(input('click', 10, 'a'));
  const decision = budget.check({ kind: 'click' }, 20);
  assert.equal(decision.allowed, true);
  assert.equal(decision.reason, 'allowed');
  assert.equal(decision.remainingActions, 1);
  assert.equal(budget.snapshot().usedActions, 0);
  assert.equal(budget.snapshot().startedAt, null);
});

test('observation budget: action limit denies before execution and counts denial', () => {
  const budget = new ObservationActionBudget({ maxActions: 2 });
  assert.equal(budget.check({ kind: 'scroll' }, 1).allowed, true);
  budget.record(input('scroll', 1, 'a'));
  assert.equal(budget.check({ kind: 'inspect' }, 2).allowed, true);
  budget.record(input('inspect', 2, 'b'));
  const denied = budget.check({ kind: 'ask_vlm' }, 3);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'action-limit');
  assert.equal(denied.remainingActions, 0);
  const snapshot = budget.snapshot();
  assert.equal(snapshot.usedActions, 2);
  assert.equal(snapshot.denied, 1);
  assert.equal(snapshot.lastReason, 'action-limit');
});

test('observation budget: time limit starts at the first recorded observation', () => {
  const budget = new ObservationActionBudget({ maxMs: 100 });
  assert.equal(budget.check({ kind: 'scroll' }, 1_000).allowed, true);
  budget.record(input('scroll', 1_000, 'a'));
  const allowed = budget.check({ kind: 'inspect' }, 1_099);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.remainingMs, 1);
  const denied = budget.check({ kind: 'ask_vlm' }, 1_100);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'time-limit');
  assert.equal(denied.remainingMs, 0);
});

test('observation budget: consecutive no-gain limit is conservative for unknown frames', () => {
  const budget = new ObservationActionBudget({ maxNoGain: 2 });
  budget.record(input('scroll', 1, null, 'progress'));
  budget.record(input('inspect', 2, null, 'no_effect'));
  const denied = budget.check({ kind: 'ask_vlm' }, 3);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'no-gain-limit');
  assert.equal(denied.consecutiveNoGain, 2);
});

test('observation budget: observed frame change with progress resets no-gain streak', () => {
  const budget = new ObservationActionBudget({ maxNoGain: 2 });
  budget.record(input('scroll', 1, 'a', 'no_effect'));
  assert.equal(budget.snapshot().consecutiveNoGain, 1);
  budget.record(input('inspect', 2, 'b', 'progress'));
  assert.equal(budget.snapshot().consecutiveNoGain, 0);
  budget.record(input('ask_vlm', 3, 'b', 'no_effect'));
  assert.equal(budget.snapshot().consecutiveNoGain, 1);
  assert.equal(budget.check({ kind: 'scroll' }, 4).allowed, true);
});

test('observation budget: snapshots are defensive and reset clears all state', () => {
  const budget = new ObservationActionBudget({ maxActions: 2 });
  budget.record(input('scroll', 10, 'a'));
  const snapshot = budget.snapshot();
  snapshot.limits.maxActions = 99;
  snapshot.byKind.scroll = 99;
  const fresh = budget.snapshot();
  assert.equal(fresh.limits.maxActions, 2);
  assert.equal(fresh.byKind.scroll, 1);
  budget.reset();
  assert.equal(budget.snapshot().usedActions, 0);
  assert.equal(budget.snapshot().denied, 0);
  assert.equal(budget.snapshot().digest, new ObservationActionBudget({ maxActions: 2 }).snapshot().digest);
});

test('observation budget: malformed records fail soft and invalid options clamp', () => {
  const budget = new ObservationActionBudget({ maxActions: 0, maxMs: -1, maxNoGain: 99 });
  assert.deepEqual(budget.snapshot().limits, { maxActions: 1, maxMs: 1, maxNoGain: 16 });
  budget.record(null as unknown as ObservationBudgetInput);
  budget.record({ ...input('scroll', 1, 'a'), at: Number.NaN });
  budget.record({ ...input('scroll', 1, 'a'), outcome: 'bad' as 'progress' });
  assert.equal(budget.snapshot().usedActions, 0);
});

test('observation budget: new zoom ROI is gain even with no physical effect, duplicate ROI is not', () => {
  const budget = new ObservationActionBudget({ maxNoGain: 1 });
  const zoom = (at: number, digest: string): ObservationBudgetInput => ({
    action: { kind: 'zoom_inspect' },
    outcome: 'no_effect',
    snapshotDhash: null,
    at,
    physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: digest },
  });
  budget.record(zoom(1, 'a'.repeat(64)));
  assert.equal(budget.snapshot().consecutiveNoGain, 0);
  assert.equal(budget.check({ kind: 'zoom_inspect' }, 2).allowed, true);
  budget.record(zoom(2, 'a'.repeat(64)));
  assert.equal(budget.snapshot().consecutiveNoGain, 1);
  assert.equal(budget.check({ kind: 'zoom_inspect' }, 3).reason, 'no-gain-limit');
  assert.deepEqual(budget.snapshot().byKind, { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 2, switch_window: 0 });
});

test('observation budget: switch window consumes budget and only verified changed frames count as gain', () => {
  const budget = new ObservationActionBudget({ maxNoGain: 1 });
  budget.record({ action: { kind: 'click' }, outcome: 'no_effect', snapshotDhash: 'a', at: 1, physicalDispatches: 1 });
  budget.record({
    action: { kind: 'switch_window' }, outcome: 'progress', snapshotDhash: 'b', at: 2, physicalDispatches: 1,
    observationEvidence: { domain: 'full-screen', handoff: 'verified' },
  });
  assert.equal(budget.snapshot().consecutiveNoGain, 0);
  budget.record({
    action: { kind: 'switch_window' }, outcome: 'no_effect', snapshotDhash: 'c', at: 3, physicalDispatches: 1,
    observationEvidence: { domain: 'full-screen', handoff: 'unavailable' },
  });
  assert.equal(budget.snapshot().consecutiveNoGain, 1);
  assert.equal(budget.check({ kind: 'switch_window' }, 4).reason, 'no-gain-limit');
  assert.equal(budget.snapshot().byKind.switch_window, 2);
});
