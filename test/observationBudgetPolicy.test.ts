import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PolicyEngine, type PolicyContext } from '../src/autonomy/policyEngine.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { ObservationBudgetSnapshotInput, ObservationBudgetSnapshotV1 } from '../src/autonomy/observationBudget.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function snapshot(elements: WorldSnapshot['elements'] = []): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements,
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  };
}

function context(overrides: Partial<PolicyContext> = {}): PolicyContext {
  const spec = overrides.spec ?? { goal: 'g', successCriteria: ['never'], maxSteps: 10, timeBudgetSec: 30 };
  const goalMachine = new GoalStateMachine(spec, () => 1_000);
  goalMachine.begin();
  return {
    snapshot: snapshot(),
    spec,
    goal: goalMachine.progress,
    history: [],
    budgetRemaining: { steps: 10, ms: 30_000 },
    ...overrides,
  };
}

function budget(overrides: Partial<ObservationBudgetSnapshotV1> = {}): ObservationBudgetSnapshotV1 {
  return {
    version: 1,
    secretSafe: true,
    enabled: true,
    limits: { maxActions: 6, maxMs: 12_000, maxNoGain: 3 },
    usedActions: 0,
    remainingActions: 6,
    startedAt: null,
    lastAt: null,
    elapsedMs: 0,
    remainingMs: 12_000,
    consecutiveNoGain: 0,
    byKind: { scroll: 0, inspect: 0, ask_vlm: 0 },
    byOutcome: { progress: 0, no_effect: 0, regress: 0, error: 0 },
    denied: 0,
    lastReason: null,
    digest: 'a'.repeat(64),
    ...overrides,
  };
}

function client() {
  return {
    configured: true,
    chatJson: async () => ({ ok: true, value: { index: 0, reason: 'test' }, raw: '{"index":0}' }),
  } as any;
}

test('policy observation budget: default absence preserves ask_vlm fallback', async () => {
  const policy = new PolicyEngine({ client: client() });
  const decision = await policy.decide(context());
  assert.equal(decision.action.kind, 'ask_vlm');
});

test('policy observation budget: exhausted action/time/no-gain limits escalate observation decisions', async () => {
  const policy = new PolicyEngine({ client: client() });
  for (const [name, summary] of [
    ['action-limit', budget({ remainingActions: 0 })],
    ['time-limit', budget({ remainingMs: 0 })],
    ['no-gain-limit', budget({ consecutiveNoGain: 3 })],
  ] as const) {
    const decision = await policy.decide(context({ observationBudget: summary }));
    assert.equal(decision.action.kind, 'escalate', name);
    assert.deepEqual(decision.action.payload, { reason: 'observation-budget', budgetReason: name });
    assert.match(decision.action.rationale, new RegExp(name));
  }
});

test('policy observation budget: non-observation decisions are never blocked', async () => {
  const policy = new PolicyEngine({ client: client() });
  const decision = await policy.decide(context({
    snapshot: snapshot([{
      label: 'Save', role: 'button', bbox: { x0: 10, y0: 10, x1: 90, y1: 50 },
      center: { x: 50, y: 30 }, confidence: 0.9, source: 'vlm', interactive: true,
    }]),
    spec: { goal: 'save', successCriteria: ['Save'], maxSteps: 10, timeBudgetSec: 30 },
    observationBudget: budget({ remainingActions: 0, remainingMs: 0, consecutiveNoGain: 3 }),
  }));
  assert.equal(decision.action.kind, 'click');
});

test('policy observation budget: malformed summaries fail soft to the original decision', async () => {
  const policy = new PolicyEngine({ client: client() });
  const malformed = { ...budget(), limits: undefined } as unknown as ObservationBudgetSnapshotInput;
  const decision = await policy.decide(context({ observationBudget: malformed }));
  assert.equal(decision.action.kind, 'ask_vlm');
});

test('policy observation budget: allowed and disabled summaries preserve observation decisions', async () => {
  const policy = new PolicyEngine({ client: client() });
  const summaries = [
    budget(),
    { ...budget(), version: 2 },
    { ...budget(), secretSafe: false },
    { ...budget(), enabled: false },
  ] as unknown as ObservationBudgetSnapshotInput[];
  for (const summary of summaries) {
    const decision = await policy.decide(context({ observationBudget: summary }));
    assert.equal(decision.action.kind, 'ask_vlm');
  }
});
