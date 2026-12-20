import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import { evaluateClaimSupport } from '../src/autonomy/claimSupport.ts';
import {
  buildBehaviorNarrative,
  mutateBehaviorNarrative,
  verifyBehaviorNarrative,
  type BehaviorNarrative,
} from '../src/autonomy/behaviorNarrative.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import {
  CounterfactualJudgeGate,
  evaluateCounterfactualJudge,
  verifyCounterfactualJudgeSnapshot,
  type CounterfactualJudgeInput,
  type CounterfactualJudgePort,
  type CounterfactualJudgeRequest,
  type CounterfactualJudgeResponse,
} from '../src/autonomy/counterfactualJudge.ts';

const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';
const SPEC = { goal: 'save report', successCriteria: ['report saved'] };
const COUNTERFACTUAL_SPEC = { goal: 'delete report', successCriteria: ['report deleted'] };

function action(label: string): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.8, riskTier: 'benign',
  };
}

function step(index: number, outcome: StepRecord['outcome'], dhash: string): StepRecord {
  return { stepIndex: index, action: action(index === 0 ? 'Save' : 'Submit'), outcome, snapshotDhash: dhash, at: 1_000 + index, physicalDispatches: 1 };
}

function narrative(id: string, good: boolean): BehaviorNarrative {
  const result: PilotResult = {
    phase: good ? 'achieved' : 'aborted',
    steps: good ? 2 : 1,
    durationMs: 500,
    trajectory: good
      ? [step(0, 'progress', 'a'.repeat(64)), step(1, 'progress', 'b'.repeat(64))]
      : [step(0, 'no_effect', 'a'.repeat(64))],
    summary: 'SECRET-SUMMARY',
    escalated: false,
  };
  const value = buildBehaviorNarrative(result, {
    goal: SPEC.goal,
    finalState: { status: good ? 'pass' : 'fail' },
  });
  assert.ok(value, id);
  assert.equal(verifyBehaviorNarrative(value), true);
  return value;
}

function fixture(options: { checkpoint?: boolean } = {}) {
  const taskState = new TaskStateLedger({ now: () => 200 });
  taskState.begin({ spec: SPEC, sessionId: SESSION, surface: SURFACE, at: 100 });
  taskState.sync({
    spec: SPEC,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: [{ criterion: 'report saved', status: 'met' }],
      startedAt: 100, lastUpdateAt: 100, blockers: [],
    },
    sessionId: SESSION, surface: SURFACE, at: 100,
  });
  if (options.checkpoint !== false) {
    taskState.recordFinalState({
      status: 'pass',
      checkpoints: [{ index: 0, kind: 'final', status: 'pass', evidence: 'SECRET-EVIDENCE' }],
    });
  }
  const evidenceGraph = new EvidenceGraph({ now: () => 200 });
  const projector = new TaskStateEvidenceProjector(evidenceGraph, { now: () => 200 });
  projector.project(taskState.snapshot(), { at: 200 });
  const claim = evaluateClaimSupport({ taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), spec: SPEC, asOf: 200 });
  const requiredEvidence = claim.criteria[0]?.supportRefs[0]?.nodeId ?? '';
  if (options.checkpoint !== false) assert.ok(requiredEvidence);
  return { taskState, evidenceGraph, requiredEvidence };
}

function response(request: CounterfactualJudgeRequest, requiredEvidence: string): CounterfactualJudgeResponse {
  const citation = { evidenceNodeIds: [requiredEvidence], criterionIndices: [0], stepIndices: [0] };
  if (request.probe.kind === 'baseline') {
    return {
      version: 1,
      winnerId: 'b',
      confidence: 0.8,
      scores: [
        { id: 'a', score: 0.4, citations: citation },
        { id: 'b', score: 0.9, citations: citation },
      ],
      reasons: [{ code: 'evidence-supported', citations: { ...citation, stepIndices: [] } }],
    };
  }
  if (request.probe.kind === 'instruction-swap') {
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
    reasons: [{ code: 'tie', citations: { evidenceNodeIds: [], criterionIndices: [], stepIndices: [0] } }],
  };
}

function inputFor(
  fixtureValue: ReturnType<typeof fixture>,
  judge: CounterfactualJudgePort,
  overrides: Partial<CounterfactualJudgeInput> = {},
): CounterfactualJudgeInput {
  return {
    candidates: [
      { id: 'a', narrative: narrative('a', false) },
      { id: 'b', narrative: narrative('b', true) },
    ],
    taskState: fixtureValue.taskState.snapshot(),
    evidenceGraph: fixtureValue.evidenceGraph.snapshot(),
    spec: SPEC,
    counterfactualSpec: COUNTERFACTUAL_SPEC,
    judge,
    asOf: 200,
    ...overrides,
  };
}

test('counterfactual judge: valid citations and sensitive probes yield deterministic secret-safe pass', async () => {
  const fixtureValue = fixture();
  const judge: CounterfactualJudgePort = { judge: request => response(request, fixtureValue.requiredEvidence) };
  const gate = new CounterfactualJudgeGate();
  const first = await gate.evaluate(inputFor(fixtureValue, judge));
  const second = await gate.evaluate(inputFor(fixtureValue, judge));
  assert.deepEqual(first, second);
  assert.equal(first.verdict, 'pass');
  assert.equal(first.baseline.winnerId, 'b');
  assert.equal(first.citations.precision, 1);
  assert.equal(first.citations.recall, 1);
  assert.equal(first.probes.every(probe => probe.status === 'sensitive'), true);
  assert.equal(first.crossJudge.status, 'not-requested');
  assert.equal(verifyCounterfactualJudgeSnapshot(first), true);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-SESSION|SECRET-RATIONALE|SECRET-EFFECT|SECRET-SUMMARY|host:0/);
  first.summary.citations = 999;
  assert.notEqual(gate.snapshot()?.summary.citations, 999);
});

test('counterfactual judge: missing and cross-scope citations fail closed', async () => {
  const fixtureValue = fixture();
  const missing: CounterfactualJudgePort = {
    judge: request => {
      const value = response(request, fixtureValue.requiredEvidence);
      value.scores = value.scores.map(score => ({ ...score, citations: { ...score.citations, evidenceNodeIds: ['ev:9999'] } }));
      return value;
    },
  };
  const missingResult = await evaluateCounterfactualJudge(inputFor(fixtureValue, missing));
  assert.equal(missingResult.verdict, 'fail');
  assert.ok(missingResult.diagnostics.some(row => row.code === 'citation-node-missing'));

  const cross: CounterfactualJudgePort = {
    judge: request => {
      const value = response(request, fixtureValue.requiredEvidence);
      value.scores = value.scores.map(score => ({ ...score, citations: { evidenceNodeIds: [], criterionIndices: [], stepIndices: [] } }));
      return value;
    },
  };
  const emptyResult = await evaluateCounterfactualJudge(inputFor(fixtureValue, cross));
  assert.equal(emptyResult.verdict, 'fail');
  assert.ok(emptyResult.diagnostics.some(row => row.code === 'citation-empty'));
});

test('counterfactual judge: insensitive probes and cross-judge disagreement are critical', async () => {
  const fixtureValue = fixture();
  const insensitive: CounterfactualJudgePort = { judge: request => response(request, fixtureValue.requiredEvidence) };
  const failed = await evaluateCounterfactualJudge(inputFor(fixtureValue, insensitive, {
    probes: { evidenceAblation: false, instructionSwap: false, narrativePerturbation: false },
  }));
  assert.equal(failed.verdict, 'warn');
  assert.ok(failed.diagnostics.some(row => row.code === 'probe-skipped'));

  const disagreeing: CounterfactualJudgePort = {
    judge: request => {
      const value = response(request, fixtureValue.requiredEvidence);
      if (request.probe.kind === 'baseline') {
        value.winnerId = 'a';
        value.scores = [
          { id: 'a', score: 0.95, citations: value.scores[0]!.citations },
          { id: 'b', score: 0.2, citations: value.scores[1]!.citations },
        ];
      }
      return value;
    },
  };
  const disagreed = await evaluateCounterfactualJudge(inputFor(fixtureValue, insensitive, { secondJudge: disagreeing }));
  assert.equal(disagreed.verdict, 'fail');
  assert.ok(disagreed.diagnostics.some(row => row.code === 'cross-judge-disagreement'));
});

test('counterfactual judge: claim support failure and judge errors fail closed', async () => {
  const unsupported = fixture({ checkpoint: false });
  const judge: CounterfactualJudgePort = { judge: request => response(request, unsupported.requiredEvidence) };
  const claimFailure = await evaluateCounterfactualJudge(inputFor(unsupported, judge));
  assert.equal(claimFailure.verdict, 'fail');
  assert.equal(claimFailure.diagnostics[0]?.code, 'claim-support-failed');

  const supported = fixture();
  const throwing: CounterfactualJudgePort = { judge: () => { throw new Error('SECRET-FAULT'); } };
  const failed = await evaluateCounterfactualJudge(inputFor(supported, throwing));
  assert.equal(failed.verdict, 'fail');
  assert.equal(failed.diagnostics[0]?.code, 'judge-error');
});

test('counterfactual judge: narrative mutation reseals digests and snapshot tampering is rejected', () => {
  const original = narrative('b', true);
  const mutated = mutateBehaviorNarrative(original, 'final-state-pass-to-fail');
  assert.ok(mutated);
  assert.notEqual(mutated.digest, original.digest);
  assert.equal(mutated.finalState.status, 'fail');
  assert.equal(verifyBehaviorNarrative(mutated), true);

  const fixtureValue = fixture();
  const judge: CounterfactualJudgePort = { judge: request => response(request, fixtureValue.requiredEvidence) };
  return evaluateCounterfactualJudge(inputFor(fixtureValue, judge)).then(value => {
    assert.equal(verifyCounterfactualJudgeSnapshot(value), true);
    assert.equal(verifyCounterfactualJudgeSnapshot({ ...value, extra: 'SECRET' }), false);
    const tampered = structuredClone(value);
    tampered.digest = '0'.repeat(64);
    assert.equal(verifyCounterfactualJudgeSnapshot(tampered), false);
  });
});
