import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(kind: PolicyAction['kind'] = 'click', label = 'Save'): PolicyAction {
  return {
    kind,
    ...(kind === 'click' || kind === 'type' ? { target: { label, bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } } } : {}),
    rationale: 'test',
    expectedEffect: 'changed',
    utility: 0.5,
    riskTier: 'benign',
  };
}

test('task state: begin and sync expose unmet criteria without claiming completion authority', () => {
  const ledger = new TaskStateLedger({ now: () => 100 });
  const spec = { goal: 'save report', successCriteria: ['file:saved', 'text:Q4'], maxSteps: 4 };
  const goal = new GoalStateMachine(spec, () => 100);
  goal.begin();
  ledger.begin({ spec, sessionId: 'pilot-a', surface: 'win32:1', at: 100 });
  ledger.sync({ spec, progress: goal.progress, specRevision: 'revision:0', at: 110 });
  assert.equal(ledger.snapshot().goal, 'save report');
  assert.equal(ledger.snapshot().phase, 'acting');
  assert.deepEqual(ledger.pending().unmetCriteria, ['file:saved', 'text:Q4']);
  goal.recordCriterion(0, 'met');
  ledger.sync({ spec, progress: goal.progress, specRevision: 'revision:0', at: 120 });
  assert.deepEqual(ledger.pending().unmetCriteria, ['text:Q4']);
});

test('task state: semantic updates amend and invalidate criteria and stale derived facts', () => {
  const ledger = new TaskStateLedger({ now: () => 200 });
  const spec = { goal: 'submit report', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 4 };
  const goal = new GoalStateMachine(spec, () => 200);
  ledger.begin({ spec, at: 200 });
  ledger.recordStep({ action: action('click', 'Submit'), outcome: 'no_effect', at: 210, physicalDispatches: 1 });
  assert.equal(ledger.snapshot().facts.length, 1);
  ledger.applySemanticUpdate({
    id: 'u1', source: 'teamchat', receivedAt: 220, goal: 'submit report', text: 'owner changed',
    amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }],
    invalidate: [1],
  });
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.criteria[0]?.text, 'owner:Bob');
  assert.equal(snapshot.criteria[0]?.status, 'unverified');
  assert.equal(snapshot.criteria[1]?.status, 'unverified');
  assert.equal(snapshot.facts[0]?.status, 'stale');
  assert.equal(snapshot.constraints[0]?.source, 'teamchat');
  assert.match(snapshot.recentEvents.map(event => event.type).join(','), /semantic-update/);
});

test('task state: action records are secret-safe and bounded', () => {
  const ledger = new TaskStateLedger({ now: () => 300, maxActions: 2, maxEvents: 3, maxFacts: 2 });
  ledger.begin({ spec: { goal: 'g', successCriteria: ['c'] }, at: 300 });
  const secret: PolicyAction = {
    ...action('type', 'Password'),
    payload: { text: 'TOP-SECRET-VALUE', approval_token: 'APR-SECRET-TOKEN' },
  };
  for (let i = 0; i < 5; i++) ledger.recordStep({ action: secret, outcome: i % 2 === 0 ? 'progress' : 'error', at: 301 + i });
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.recentActions.length, 2);
  assert.equal(snapshot.recentEvents.length, 3);
  assert.equal(snapshot.stats.evictedActions, 3);
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /TOP-SECRET-VALUE|APR-SECRET-TOKEN/);
  assert.equal(snapshot.recentActions[0]?.targetLabel, 'Password');
});

test('task state: final-state checkpoints are bounded, defensive, and reset cleanly', () => {
  const ledger = new TaskStateLedger({ now: () => 400, maxCheckpoints: 2 });
  ledger.begin({ spec: { goal: 'g', successCriteria: ['c'] }, at: 400 });
  ledger.recordFinalState({
    status: 'pass',
    checkpoints: [
      { index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' },
      { index: 1, kind: 'fileContains', status: 'pass', evidence: 'matched' },
      { index: 2, kind: 'windowExists', status: 'pass', evidence: 'visible' },
    ],
    partialScore: { passed: 3, total: 3, score: 1 },
  });
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.finalStatus, 'pass');
  assert.equal(snapshot.checkpoints.length, 2);
  assert.equal(snapshot.checkpoints[0]?.evidenceLength, 7);
  snapshot.criteria.push({ index: 99, text: 'tampered', status: 'met', updatedAt: 0, evidenceRefs: [] });
  assert.equal(ledger.snapshot().criteria.length, 1);
  ledger.reset();
  assert.equal(ledger.snapshot().revision, 0);
  assert.equal(ledger.snapshot().finalStatus, null);
});
