import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBehaviorNarrative,
  verifyBehaviorNarrative,
  type BehaviorNarrative,
} from '../src/autonomy/behaviorNarrative.ts';
import {
  buildBehaviorNarrativeJudgeRequest,
  judgeBehaviorNarratives,
  type BehaviorNarrativeCandidate,
  type BehaviorNarrativeJudgePort,
} from '../src/autonomy/behaviorNarrativeJudge.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(label = 'Save'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'click', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  };
}

function step(index: number, outcome: StepRecord['outcome'], dhash: string | null, dispatches = 1): StepRecord {
  return { stepIndex: index, action: action(index === 1 ? 'Submit' : 'Save'), outcome, snapshotDhash: dhash, at: 1_000 + index, physicalDispatches: dispatches };
}

function narrative(
  id: string,
  trajectory: StepRecord[],
  finalState: PilotResult['taskState'] extends never ? never : any = null,
): BehaviorNarrative {
  const result: PilotResult = {
    phase: finalState?.status === 'pass' ? 'achieved' : 'aborted',
    steps: trajectory.length,
    durationMs: 500,
    trajectory,
    summary: 'fixture',
    escalated: false,
  };
  const value = buildBehaviorNarrative(result, { goal: 'save report', finalState })!;
  assert.equal(verifyBehaviorNarrative(value), true, id);
  return value;
}

function candidates(): BehaviorNarrativeCandidate[] {
  return [
    { id: 'b', narrative: narrative('b', [step(0, 'progress', 'a'.repeat(64)), step(1, 'progress', 'b'.repeat(64))], { status: 'pass' }) },
    { id: 'a', narrative: narrative('a', [step(0, 'progress', 'a'.repeat(64)), step(1, 'no_effect', 'a'.repeat(64))], { status: 'fail' }) },
  ];
}

function judgeReturning(value: unknown): BehaviorNarrativeJudgePort {
  return { judge: () => value };
}

test('behavior narrative judge: request is bounded, ordered, and secret-safe', () => {
  const request = buildBehaviorNarrativeJudgeRequest(candidates())!;
  assert.equal(request.version, 1);
  assert.equal(request.goal, 'save report');
  assert.deepEqual(request.candidates.map(candidate => candidate.id), ['a', 'b']);
  assert.deepEqual(request.rules, {
    compareOnly: true,
    successAuthority: 'independent-final-state-only',
    liveDesktopConcurrency: false,
  });
  assert.equal(request.candidates[0]?.actionsOmitted, 0);
  assert.doesNotMatch(JSON.stringify(request), /approval_token|payload|screenshot|note/i);
});

test('behavior narrative judge: valid response yields deterministic relative preference only', async () => {
  const response = {
    version: 1,
    winnerId: 'b',
    confidence: 0.82,
    scores: [{ id: 'a', score: 0.4 }, { id: 'b', score: 0.9 }],
    reasonCodes: ['better-final-state', 'more-observed-progress'],
    rationale: 'FREE-FORM-SECRET',
  };
  const left = await judgeBehaviorNarratives(candidates(), judgeReturning(response));
  const right = await judgeBehaviorNarratives(candidates(), judgeReturning(response));
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.equal(left.winnerId, 'b');
  assert.equal(left.successDeclared, false);
  assert.equal(left.authority, 'relative-preference-only');
  assert.deepEqual(left.reasonCodes, ['better-final-state', 'more-observed-progress']);
  assert.ok(left.concerns.includes('final-state-fail'));
  assert.ok(left.concerns.includes('no-final-state') === false);
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(left), /FREE-FORM-SECRET/);
});

test('behavior narrative judge: malformed candidates and digest tampering fail closed', async () => {
  const valid = candidates();
  assert.equal(await judgeBehaviorNarratives([valid[0]!], judgeReturning({})), null);
  assert.equal(await judgeBehaviorNarratives([valid[0]!, valid[0]!], judgeReturning({})), null);
  const wrongGoal = { id: 'c', narrative: { ...valid[1]!.narrative, goal: 'other' } };
  assert.equal(buildBehaviorNarrativeJudgeRequest([valid[0]!, wrongGoal]), null);
  const tampered = { ...valid[1]!.narrative, goal: 'tampered' };
  assert.equal(verifyBehaviorNarrative(tampered), false);
  assert.equal(buildBehaviorNarrativeJudgeRequest([valid[0]!, { id: 'c', narrative: tampered }]), null);
  assert.equal(await judgeBehaviorNarratives(valid, null as never), null);
});

test('behavior narrative judge: malformed responses and winner contradictions are rejected', async () => {
  const valid = candidates();
  const base = {
    version: 1, winnerId: 'b', confidence: 0.8,
    scores: [{ id: 'a', score: 0.4 }, { id: 'b', score: 0.9 }],
    reasonCodes: ['tie'],
  };
  for (const response of [
    { ...base, version: 2 },
    { ...base, winnerId: 'missing' },
    { ...base, confidence: 2 },
    { ...base, scores: [{ id: 'a', score: 0.4 }] },
    { ...base, scores: [{ id: 'a', score: 0.4 }, { id: 'a', score: 0.9 }] },
    { ...base, scores: [{ id: 'a', score: 0.95 }, { id: 'b', score: 0.9 }] },
    { ...base, reasonCodes: ['free-form'] },
    { ...base, reasonCodes: [] },
  ]) {
    assert.equal(await judgeBehaviorNarratives(valid, judgeReturning(response)), null);
  }
});

test('behavior narrative judge: judge exceptions and timeouts return null', async () => {
  const throwing: BehaviorNarrativeJudgePort = { judge: () => { throw new Error('offline'); } };
  assert.equal(await judgeBehaviorNarratives(candidates(), throwing), null);
  const pending: BehaviorNarrativeJudgePort = { judge: () => new Promise(() => {}) };
  assert.equal(await judgeBehaviorNarratives(candidates(), pending, { timeoutMs: 5 }), null);
});

test('behavior narrative judge: long narratives are capped with explicit omitted counts', () => {
  const long = narrative('long', Array.from({ length: 100 }, (_, index) => step(index, index % 5 === 0 ? 'error' : 'progress', index % 2 ? 'a'.repeat(64) : 'b'.repeat(64))));
  const request = buildBehaviorNarrativeJudgeRequest([
    { id: 'long', narrative: long },
    { id: 'short', narrative: candidates()[1]!.narrative },
  ])!;
  const row = request.candidates.find(candidate => candidate.id === 'long')!;
  assert.equal(row.actions.length, 64);
  assert.equal(row.actionsOmitted, 36);
  assert.equal(row.failures.length, 20);
});
