import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildBehaviorNarrative, verifyBehaviorNarrative } = require('../dist/autonomy/behaviorNarrative.js');
const { buildBehaviorNarrativeJudgeRequest, judgeBehaviorNarratives } = require('../dist/autonomy/behaviorNarrativeJudge.js');

function step(index: number, outcome: string, dhash: string) {
  return {
    stepIndex: index,
    action: {
      kind: 'click',
      target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
      rationale: 'click', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
    },
    outcome,
    snapshotDhash: dhash,
    at: 1_000 + index,
    physicalDispatches: 1,
  };
}

function narrative(outcome: string, dhash: string, status: string) {
  const value = buildBehaviorNarrative({
    phase: status === 'pass' ? 'achieved' : 'aborted',
    steps: 1,
    durationMs: 100,
    trajectory: [step(0, outcome, dhash)],
    summary: 'fixture',
    escalated: false,
  }, { goal: 'save', finalState: { status } });
  assert.equal(verifyBehaviorNarrative(value), true);
  return value;
}

function candidates() {
  return [
    { id: 'a', narrative: narrative('no_effect', 'a'.repeat(64), 'fail') },
    { id: 'b', narrative: narrative('progress', 'b'.repeat(64), 'pass') },
  ];
}

test('dist behavior narrative judge: public API returns relative preference only', async () => {
  const request = buildBehaviorNarrativeJudgeRequest(candidates());
  assert.ok(request);
  assert.deepEqual(request.candidates.map((candidate: { id: string }) => candidate.id), ['a', 'b']);
  const response = {
    version: 1,
    winnerId: 'b',
    confidence: 0.9,
    scores: [{ id: 'a', score: 0.2 }, { id: 'b', score: 0.95 }],
    reasonCodes: ['better-final-state'],
  };
  const judgment = await judgeBehaviorNarratives(candidates(), { judge: () => response });
  assert.ok(judgment);
  assert.equal(judgment.winnerId, 'b');
  assert.equal(judgment.successDeclared, false);
  assert.equal(judgment.authority, 'relative-preference-only');
  assert.match(judgment.digest, /^[0-9a-f]{64}$/);
});

test('dist behavior narrative judge: malformed candidates and responses fail closed', async () => {
  const valid = candidates();
  assert.equal(buildBehaviorNarrativeJudgeRequest([valid[0]]), null);
  const tampered = { ...valid[0].narrative, goal: 'tampered' };
  assert.equal(verifyBehaviorNarrative(tampered), false);
  assert.equal(await judgeBehaviorNarratives(valid, { judge: () => ({ version: 1, winnerId: 'missing', confidence: 1, scores: [], reasonCodes: ['tie'] }) }), null);
  assert.equal(await judgeBehaviorNarratives(valid, { judge: () => { throw new Error('offline'); } }), null);
});
