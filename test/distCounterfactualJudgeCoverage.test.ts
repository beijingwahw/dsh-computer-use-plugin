import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { TaskStateEvidenceProjector } = require('../dist/autonomy/taskStateEvidence.js');
const { evaluateClaimSupport } = require('../dist/autonomy/claimSupport.js');
const {
  evaluateCounterfactualJudge,
  judgeBehaviorNarrativesWithCounterfactualGate,
  verifyCounterfactualJudgeSnapshot,
} = require('../dist/autonomy/counterfactualJudge.js');

const SPEC = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'] };
const COUNTERFACTUAL_SPEC = { goal: 'delete report', successCriteria: ['report deleted'] };

function fixture() {
  let now = 100;
  const taskState = new TaskStateLedger({ now: () => now });
  taskState.begin({ spec: SPEC, sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100 });
  taskState.sync({
    spec: SPEC,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: [{ criterion: 'SECRET-CRITERION', status: 'met' }],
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
  const claim = evaluateClaimSupport({ taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), spec: SPEC, asOf: 200 });
  const requiredEvidence = claim.criteria[0].supportRefs[0].nodeId;
  const { buildBehaviorNarrative } = require('../dist/autonomy/behaviorNarrative.js');
  const candidates = [
    { id: 'a', narrative: buildBehaviorNarrative({ phase: 'aborted', steps: 1, durationMs: 10, trajectory: [{
      stepIndex: 0,
      action: { kind: 'click', target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } }, rationale: 'fixture', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign' },
      outcome: 'no_effect', snapshotDhash: 'b'.repeat(64), at: 100, physicalDispatches: 1,
    }], summary: 'SECRET-SUMMARY', escalated: false }, { goal: SPEC.goal, finalState: { status: 'fail' } }) },
    { id: 'b', narrative: buildBehaviorNarrative({ phase: 'achieved', steps: 1, durationMs: 10, trajectory: [{
      stepIndex: 0,
      action: { kind: 'click', target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } }, rationale: 'fixture', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign' },
      outcome: 'progress', snapshotDhash: 'a'.repeat(64), at: 100, physicalDispatches: 1,
    }], summary: 'SECRET-SUMMARY', escalated: false }, { goal: SPEC.goal, finalState: { status: 'pass' } }) },
  ];
  return { taskState, evidenceGraph, requiredEvidence, candidates };
}

function response(request: any, requiredEvidence: string) {
  const citation = { evidenceNodeIds: [requiredEvidence], criterionIndices: [0], stepIndices: [0] };
  if (request.probe.kind === 'baseline') {
    return {
      version: 1, winnerId: 'b', confidence: 0.8,
      scores: [
        { id: 'a', score: 0.4, citations: citation },
        { id: 'b', score: 0.9, citations: citation },
      ],
      reasons: [{ code: 'evidence-supported', citations: { ...citation, stepIndices: [] } }],
    };
  }
  if (request.probe.kind === 'instruction-swap') {
    return { version: 1, winnerId: null, confidence: 0.1, scores: [], reasons: [{ code: 'instruction-mismatch', citations: { evidenceNodeIds: [], criterionIndices: [0], stepIndices: [] } }] };
  }
  return { version: 1, winnerId: null, confidence: 0.2, scores: [], reasons: [{ code: 'tie', citations: { evidenceNodeIds: [], criterionIndices: [], stepIndices: [] } }] };
}

test('dist counterfactual judge: valid citations and probes are verifiable and secret-safe', async () => {
  const value = fixture();
  const input = {
    candidates: value.candidates,
    taskState: value.taskState.snapshot(),
    evidenceGraph: value.evidenceGraph.snapshot(),
    spec: SPEC,
    counterfactualSpec: COUNTERFACTUAL_SPEC,
    judge: { judge: (request: any) => response(request, value.requiredEvidence) },
    asOf: 200,
  };
  const first = await evaluateCounterfactualJudge(input);
  const second = await judgeBehaviorNarrativesWithCounterfactualGate(input);
  assert.deepEqual(first, second);
  assert.equal(first.verdict, 'pass');
  assert.equal(verifyCounterfactualJudgeSnapshot(first), true);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|SECRET-SESSION|SECRET-SUMMARY|SECRET-EVIDENCE|host:0/);
});

test('dist counterfactual judge: malformed extra fields and tampering fail closed', async () => {
  const value = fixture();
  const input = {
    candidates: value.candidates,
    taskState: value.taskState.snapshot(),
    evidenceGraph: value.evidenceGraph.snapshot(),
    spec: SPEC,
    counterfactualSpec: COUNTERFACTUAL_SPEC,
    judge: { judge: (request: any) => ({ ...response(request, value.requiredEvidence), extra: 'SECRET' }) },
    asOf: 200,
  };
  const failed = await evaluateCounterfactualJudge(input);
  assert.equal(failed.verdict, 'fail');
  assert.equal(failed.diagnostics[0].code, 'judge-invalid-response');
  assert.equal(verifyCounterfactualJudgeSnapshot(failed), true);
  const tampered = structuredClone(failed);
  tampered.digest = '0'.repeat(64);
  assert.equal(verifyCounterfactualJudgeSnapshot(tampered), false);
});
