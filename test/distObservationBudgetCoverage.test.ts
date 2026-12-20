import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ObservationActionBudget } = require('../dist/autonomy/observationBudget.js');
const { PolicyEngine } = require('../dist/autonomy/policyEngine.js');

function action(kind: string) {
  return { kind, target: { label: 'PRIVATE TARGET' } };
}

test('dist observation budget: enforces action/time/no-gain limits with secret-safe snapshots', () => {
  const budget = new ObservationActionBudget({ maxActions: 1, maxMs: 100, maxNoGain: 1 });
  assert.equal(budget.check(action('click'), 0).allowed, true);
  assert.equal(budget.check(action('scroll'), 1_000).allowed, true);
  budget.record({ action: action('scroll'), outcome: 'no_effect', snapshotDhash: null, at: 1_000, physicalDispatches: 1 });
  const denied = budget.check(action('inspect'), 1_001);
  assert.equal(denied.allowed, false);
  assert.equal(denied.reason, 'action-limit');
  const snapshot = budget.snapshot();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.usedActions, 1);
  assert.equal(snapshot.denied, 1);
  assert.equal(snapshot.consecutiveNoGain, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE TARGET/);
  assert.equal(snapshot.digest, budget.snapshot().digest);
});

test('dist observation budget: built-in policy escalates exhausted observation decisions', async () => {
  const budget = new ObservationActionBudget({ maxActions: 1 });
  budget.record({ action: action('scroll'), outcome: 'no_effect', snapshotDhash: null, at: 1, physicalDispatches: 1 });
  const policy = new PolicyEngine({
    client: { configured: true, chatJson: async () => ({ ok: true, value: { index: 0 }, raw: '{"index":0}' }) },
  });
  const decision = await policy.decide({
    snapshot: { takenAt: 1, width: 100, height: 100, dhash: 'a', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] },
    spec: { goal: 'g', successCriteria: ['never'], maxSteps: 10, timeBudgetSec: 30 },
    goal: { phase: 'acting', stepIndex: 0, criteriaStatus: [{ index: 0, criterion: 'never', status: 'unverified' }], startedAt: 0, lastUpdateAt: 0, blockers: [] },
    history: [],
    budgetRemaining: { steps: 10, ms: 30_000 },
    observationBudget: budget.snapshot(),
  });
  assert.equal(decision.action.kind, 'escalate');
  assert.deepEqual(decision.action.payload, { reason: 'observation-budget', budgetReason: 'action-limit' });
});

test('dist observation budget: built-in policy preserves allowed and disabled summaries', async () => {
  const policy = new PolicyEngine({
    client: { configured: true, chatJson: async () => ({ ok: true, value: { index: 0 }, raw: '{"index":0}' }) },
  });
  const allowed = new ObservationActionBudget().snapshot();
  for (const observationBudget of [allowed, { ...allowed, enabled: false }]) {
    const decision = await policy.decide({
      snapshot: { takenAt: 1, width: 100, height: 100, dhash: 'a', elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] },
      spec: { goal: 'g', successCriteria: ['never'], maxSteps: 10, timeBudgetSec: 30 },
      goal: { phase: 'acting', stepIndex: 0, criteriaStatus: [{ index: 0, criterion: 'never', status: 'unverified' }], startedAt: 0, lastUpdateAt: 0, blockers: [] },
      history: [],
      budgetRemaining: { steps: 10, ms: 30_000 },
      observationBudget,
    });
    assert.equal(decision.action.kind, 'ask_vlm');
  }
});

test('dist observation budget: reset and malformed input fail soft', () => {
  const budget = new ObservationActionBudget({ maxMs: 10 });
  budget.record(null);
  budget.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'a', at: Number.NaN });
  assert.equal(budget.snapshot().usedActions, 0);
  budget.record({ action: action('scroll'), outcome: 'progress', snapshotDhash: 'a', at: 1 });
  assert.equal(budget.check(action('inspect'), 11).reason, 'time-limit');
  budget.reset();
  assert.equal(budget.snapshot().usedActions, 0);
  assert.equal(budget.snapshot().denied, 0);
});
