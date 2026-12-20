import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  runBehaviorBestOfN,
  type BehaviorBestOfNRequest,
  type BehaviorRolloutPort,
} from '../src/autonomy/behaviorBestOfN.ts';
import type { PilotResult } from '../src/autonomy/autoPilot.ts';
import type { BehaviorNarrativeJudgePort } from '../src/autonomy/behaviorNarrativeJudge.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import { evaluateClaimSupport } from '../src/autonomy/claimSupport.ts';
import {
  verifyCounterfactualJudgeSnapshot,
  type CounterfactualJudgePort,
  type CounterfactualJudgeRequest,
  type CounterfactualJudgeResponse,
} from '../src/autonomy/counterfactualJudge.ts';

function result(index: number): PilotResult {
  return {
    phase: index % 2 === 0 ? 'achieved' : 'aborted',
    steps: 1,
    durationMs: 10 + index,
    trajectory: [{
      stepIndex: 0,
      action: {
        kind: 'click',
        target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
        rationale: 'fixture', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
        payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
      },
      outcome: index % 2 === 0 ? 'progress' : 'no_effect',
      snapshotDhash: index % 2 ? 'a'.repeat(64) : 'b'.repeat(64),
      at: 100 + index,
      physicalDispatches: 1,
      note: 'TOP-SECRET APR-SECRET',
    }],
    summary: 'SECRET-SUMMARY',
    escalated: false,
  };
}

function request(overrides: Partial<BehaviorBestOfNRequest> = {}): BehaviorBestOfNRequest {
  return {
    goal: 'SECRET-GOAL',
    successCriteria: ['text:saved'],
    rollouts: 3,
    runner: { run: async () => ({ result: result(0), finalState: { status: 'pass', evidence: 'SECRET-EVIDENCE' } }) },
    judge: {
      judge: () => ({
        version: 1,
        winnerId: 'rollout-1',
        confidence: 0.8,
        scores: [
          { id: 'rollout-1', score: 0.9 },
          { id: 'rollout-2', score: 0.5 },
          { id: 'rollout-3', score: 0.4 },
        ],
        reasonCodes: ['better-final-state'],
      }),
    },
    ...overrides,
  };
}

function counterfactualFixture() {
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['text:saved'] };
  let now = 100;
  const taskState = new TaskStateLedger({ now: () => now });
  taskState.begin({ spec, sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100 });
  taskState.sync({
    spec,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: [{ criterion: 'text:saved', status: 'met' }],
      startedAt: 100, lastUpdateAt: 100, blockers: [],
    },
    sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100,
  });
  now = 200;
  taskState.recordFinalState({
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'final', status: 'pass', evidence: 'SECRET-EVIDENCE' }],
  });
  const evidenceGraph = new EvidenceGraph({ now: () => 200 });
  const projector = new TaskStateEvidenceProjector(evidenceGraph, { now: () => 200 });
  projector.project(taskState.snapshot(), { at: 200 });
  const claim = evaluateClaimSupport({ taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), spec, asOf: 200 });
  const requiredEvidence = claim.criteria[0]?.supportRefs[0]?.nodeId ?? '';
  assert.ok(requiredEvidence);
  return { taskState, evidenceGraph, requiredEvidence };
}

function counterfactualResponse(requestValue: CounterfactualJudgeRequest, requiredEvidence: string): CounterfactualJudgeResponse {
  const citation = { evidenceNodeIds: [requiredEvidence], criterionIndices: [0], stepIndices: [0] };
  if (requestValue.probe.kind === 'baseline') {
    return {
      version: 1,
      winnerId: 'rollout-1',
      confidence: 0.8,
      scores: requestValue.candidates.map(candidate => ({
        id: candidate.id,
        score: candidate.id === 'rollout-1' ? 0.9 : 0.4,
        citations: citation,
      })),
      reasons: [{ code: 'evidence-supported', citations: { ...citation, stepIndices: [] } }],
    };
  }
  if (requestValue.probe.kind === 'instruction-swap') {
    return {
      version: 1,
      winnerId: null,
      confidence: 0.1,
      scores: [],
      reasons: [{ code: 'instruction-mismatch', citations: { evidenceNodeIds: [], criterionIndices: [0], stepIndices: [] } }],
    };
  }
  return {
    version: 1,
    winnerId: null,
    confidence: 0.2,
    scores: [],
    reasons: [{ code: 'tie', citations: { evidenceNodeIds: [], criterionIndices: [], stepIndices: [] } }],
  };
}

test('behavior best-of-n: default execution is serial and output is secret-safe', async () => {
  let active = 0;
  let maxActive = 0;
  const runner: BehaviorRolloutPort = {
    run: async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      return { result: result(0), finalState: { status: 'pass', evidence: 'SECRET-EVIDENCE' } };
    },
  };
  const out = (await runBehaviorBestOfN(request({ runner })))!;
  assert.equal(maxActive, 1);
  assert.equal(out.isolation, 'serial-live');
  assert.equal(out.completedCount, 3);
  assert.equal(out.failedCount, 0);
  assert.equal(out.judgment?.winnerId, 'rollout-1');
  assert.equal(Object.hasOwn(out, 'counterfactual'), false);
  assert.equal(out.successDeclared, false);
  assert.equal(out.authority, 'relative-preference-only');
  assert.match(out.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET|APR-SECRET|SECRET-GOAL|SECRET-SUMMARY|SECRET-EVIDENCE/);
});

test('behavior best-of-n: parallel execution requires explicit isolated snapshots', async () => {
  let calls = 0;
  const runner: BehaviorRolloutPort = { run: async () => { calls++; return { result: result(0) }; } };
  assert.equal(await runBehaviorBestOfN(request({ runner, concurrency: 2 })), null);
  assert.equal(calls, 0);
  assert.equal(await runBehaviorBestOfN(request({
    runner,
    concurrency: 2,
    isolation: { mode: 'isolated-snapshots', namespace: 'vm', allowConcurrent: false },
  })), null);
  assert.equal(calls, 0);
});

test('behavior best-of-n: isolated concurrency is bounded and snapshot ids are unique', async () => {
  let active = 0;
  let maxActive = 0;
  const snapshotIds: string[] = [];
  const runner: BehaviorRolloutPort = {
    run: async input => {
      active++;
      maxActive = Math.max(maxActive, active);
      snapshotIds.push(input.isolationSnapshotId ?? '');
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return { result: result(0) };
    },
  };
  const out = (await runBehaviorBestOfN(request({
    runner,
    concurrency: 2,
    isolation: { mode: 'isolated-snapshots', namespace: 'vm-a', allowConcurrent: true },
  })))!;
  assert.equal(maxActive, 2);
  assert.equal(out.isolation, 'isolated-snapshots');
  assert.deepEqual(snapshotIds.sort(), ['vm-a:rollout-1', 'vm-a:rollout-2', 'vm-a:rollout-3']);
});

test('behavior best-of-n: timeout, runner errors, and invalid results become bounded failures', async () => {
  const timeout = (await runBehaviorBestOfN(request({
    rollouts: 2,
    timeoutMs: 5,
    runner: { run: () => new Promise(() => {}) },
  })))!;
  assert.equal(timeout.completedCount, 0);
  assert.deepEqual(timeout.failures.map(item => item.code), ['timeout', 'timeout']);
  assert.equal(timeout.judgment, null);

  const error = (await runBehaviorBestOfN(request({
    rollouts: 2,
    runner: { run: () => { throw new Error('offline'); } },
  })))!;
  assert.deepEqual(error.failures.map(item => item.code), ['runner-error', 'runner-error']);

  const invalid = (await runBehaviorBestOfN(request({
    rollouts: 2,
    runner: { run: () => ({ result: {} as PilotResult }) },
  })))!;
  assert.deepEqual(invalid.failures.map(item => item.code), ['invalid-result', 'invalid-result']);
});

test('behavior best-of-n: judge failure is honest and fewer than two candidates cannot win', async () => {
  const noJudge = (await runBehaviorBestOfN(request({
    judge: { judge: () => ({ version: 1, winnerId: 'missing', confidence: 1, scores: [], reasonCodes: ['tie'] }) },
  })))!;
  assert.equal(noJudge.completedCount, 3);
  assert.equal(noJudge.judgment, null);

  const one = (await runBehaviorBestOfN(request({
    rollouts: 2,
    runner: { run: async input => input.candidateId === 'rollout-1' ? { result: result(0) } : { result: {} as PilotResult } },
  })))!;
  assert.equal(one.completedCount, 1);
  assert.equal(one.judgment, null);
});

test('behavior best-of-n: malformed configuration fails before running', async () => {
  let calls = 0;
  const runner: BehaviorRolloutPort = { run: async () => { calls++; return { result: result(0) }; } };
  assert.equal(await runBehaviorBestOfN(request({ runner, rollouts: 1 })), null);
  assert.equal(await runBehaviorBestOfN(request({ runner, successCriteria: [] })), null);
  assert.equal(await runBehaviorBestOfN(request({ runner, goal: '   ' })), null);
  assert.equal(await runBehaviorBestOfN(request({ runner, concurrency: 9 })), null);
  assert.equal(calls, 0);
  assert.equal(await runBehaviorBestOfN(null as never), null);
});

test('behavior best-of-n: identical inputs and outputs are deterministic', async () => {
  const left = await runBehaviorBestOfN(request());
  const right = await runBehaviorBestOfN(request());
  assert.deepEqual(left, right);
});

test('behavior best-of-n: optional counterfactual gate attaches evidence without changing the winner', async () => {
  const fixtureValue = counterfactualFixture();
  const judge: CounterfactualJudgePort = {
    judge: requestValue => counterfactualResponse(requestValue, fixtureValue.requiredEvidence),
  };
  const control = (await runBehaviorBestOfN(request()))!;
  const out = (await runBehaviorBestOfN(request({
    counterfactual: {
      taskState: fixtureValue.taskState.snapshot(),
      evidenceGraph: fixtureValue.evidenceGraph.snapshot(),
      counterfactualSpec: { goal: 'delete report', successCriteria: ['report deleted'] },
      judge,
    },
  })))!;
  assert.deepEqual(out.judgment, control.judgment);
  assert.deepEqual(out.candidates, control.candidates);
  assert.equal(out.judgment?.winnerId, 'rollout-1');
  assert.equal(out.counterfactual?.verdict, 'pass');
  assert.equal(out.counterfactual?.baseline.winnerId, 'rollout-1');
  assert.equal(verifyCounterfactualJudgeSnapshot(out.counterfactual), true);
  assert.equal(out.successDeclared, false);
  assert.doesNotMatch(JSON.stringify(out), /TOP-SECRET|APR-SECRET|SECRET-GOAL|SECRET-SUMMARY|SECRET-EVIDENCE|SECRET-SESSION|host:0/);
});

test('behavior best-of-n: counterfactual judge failure is attached fail-closed without extra rollouts', async () => {
  const fixtureValue = counterfactualFixture();
  let calls = 0;
  const runner: BehaviorRolloutPort = {
    run: async () => { calls++; return { result: result(0), finalState: { status: 'pass', evidence: 'SECRET-EVIDENCE' } }; },
  };
  const out = (await runBehaviorBestOfN(request({
    runner,
    counterfactual: {
      taskState: fixtureValue.taskState.snapshot(),
      evidenceGraph: fixtureValue.evidenceGraph.snapshot(),
      counterfactualSpec: { goal: 'delete report', successCriteria: ['report deleted'] },
      judge: { judge: () => { throw new Error('SECRET-FAULT'); } },
    },
  })))!;
  assert.equal(calls, 3);
  assert.equal(out.judgment?.winnerId, 'rollout-1');
  assert.equal(out.counterfactual?.verdict, 'fail');
  assert.equal(out.counterfactual?.diagnostics[0]?.code, 'judge-error');
  assert.equal(out.successDeclared, false);
});

test('behavior best-of-n: invalid counterfactual configuration fails before running', async () => {
  const fixtureValue = counterfactualFixture();
  let calls = 0;
  const runner: BehaviorRolloutPort = { run: async () => { calls++; return { result: result(0) }; } };
  const valid = {
    taskState: fixtureValue.taskState.snapshot(),
    evidenceGraph: fixtureValue.evidenceGraph.snapshot(),
    counterfactualSpec: { goal: 'delete report', successCriteria: ['report deleted'] },
    judge: { judge: () => ({}) },
  };
  assert.equal(await runBehaviorBestOfN(request({ runner, counterfactual: { ...valid, judge: undefined } as never })), null);
  assert.equal(await runBehaviorBestOfN(request({
    runner,
    counterfactual: { ...valid, counterfactualSpec: { goal: 'SECRET-GOAL', successCriteria: ['text:saved'] } },
  })), null);
  assert.equal(calls, 0);
});
