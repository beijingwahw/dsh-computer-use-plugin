import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTrajectoryTrust, type TrajectoryTrustInput } from '../src/autonomy/trajectoryTrust.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { buildBehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { auditEvidenceGraphSnapshot, summarizeEvidenceGraphAudit } from '../src/evidenceGraphAudit.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { GoalSpec } from '../src/autonomy/goalState.ts';

const spec: GoalSpec = { goal: 'save report', successCriteria: ['file:saved'], maxSteps: 1 };

function action(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
    payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
  };
}

function step(overrides: Partial<StepRecord> = {}): StepRecord {
  return {
    stepIndex: 0, action: action(), outcome: 'progress', snapshotDhash: 'b'.repeat(64),
    at: 101, physicalDispatches: 1, note: 'TOP-SECRET APR-SECRET', ...overrides,
  };
}

function evidenceAudit(): ReturnType<typeof summarizeEvidenceGraphAudit> {
  const graph = new EvidenceGraph({ now: () => 100 });
  graph.addNode({ kind: 'action', subject: 'action:save', claim: 'click', source: 'model', sessionId: 's1', surface: 'host:0', at: 101 });
  return summarizeEvidenceGraphAudit(auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 101 })!);
}

function fixture(): TrajectoryTrustInput {
  const result: PilotResult = {
    phase: 'achieved', steps: 1, durationMs: 10, trajectory: [step()],
    summary: 'ok', escalated: false,
  };
  const ledger = new TaskStateLedger({ now: () => 100 });
  ledger.begin({ spec, sessionId: 's1', surface: 'host:0', at: 100 });
  ledger.recordStep({ action: action(), outcome: 'progress', at: 101, physicalDispatches: 1 });
  ledger.recordFinalState({ status: 'pass', checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'SECRET-EVIDENCE' }] });
  const state = ledger.snapshot();
  state.phase = 'achieved';
  state.criteria[0]!.status = 'met';
  result.taskState = state;
  result.evidenceGraphAudit = evidenceAudit();
  const finalState = { status: 'pass' as const, evidence: 'SECRET-EVIDENCE' };
  const behaviorNarrative = buildBehaviorNarrative(result, { goal: spec.goal, finalState })!;
  return { result, spec, finalState, behaviorNarrative };
}

function codes(input: TrajectoryTrustInput): string[] {
  return evaluateTrajectoryTrust(input).violations.map(item => item.code);
}

test('trajectory trust gate: consistent sources pass deterministically without secret leakage', () => {
  const input = fixture();
  const left = evaluateTrajectoryTrust(input);
  const right = evaluateTrajectoryTrust(input);
  assert.deepEqual(left, right);
  assert.equal(left.ok, true);
  assert.equal(left.inputPhase, 'achieved');
  assert.equal(left.finalPhase, 'achieved');
  assert.deepEqual(left.violations, []);
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(left), /TOP-SECRET|APR-SECRET|SECRET-EVIDENCE/);
});

test('trajectory trust gate: independent final state is mandatory for achieved', () => {
  const input = fixture();
  input.finalState = undefined;
  const report = evaluateTrajectoryTrust(input);
  assert.equal(report.ok, false);
  assert.equal(report.finalPhase, 'failed');
  assert.ok(codes(input).includes('final-state-pass-required'));
  assert.ok(codes(input).includes('behavior-narrative-final-mismatch'));
});

test('trajectory trust gate: task state missing, zero revision, phase and criteria contradictions block', () => {
  const missing = fixture();
  missing.result.taskState = undefined;
  assert.ok(codes(missing).includes('task-state-missing'));

  const zero = fixture();
  zero.result.taskState!.revision = 0;
  assert.ok(codes(zero).includes('task-state-revision-zero'));

  const phase = fixture();
  phase.result.taskState!.phase = 'acting';
  assert.ok(codes(phase).includes('task-state-phase-mismatch'));

  const criteria = fixture();
  criteria.result.taskState!.criteria[0]!.text = 'different';
  assert.ok(codes(criteria).includes('task-state-criteria-mismatch'));

  const unmet = fixture();
  unmet.result.taskState!.criteria[0]!.status = 'unverified';
  assert.ok(codes(unmet).includes('task-state-unmet-criteria'));
});

test('trajectory trust gate: ledger final status and failed checkpoints contradict independent pass', () => {
  const final = fixture();
  final.result.taskState!.finalStatus = 'fail';
  assert.ok(codes(final).includes('task-state-final-mismatch'));

  const checkpoint = fixture();
  checkpoint.result.taskState!.checkpoints[0]!.status = 'fail';
  assert.ok(codes(checkpoint).includes('task-state-checkpoint-failure'));
});

test('trajectory trust gate: narrative missing, invalid, phase, steps, and final contradictions block', () => {
  const missing = fixture();
  missing.behaviorNarrative = null;
  assert.ok(codes(missing).includes('behavior-narrative-missing'));

  const invalid = fixture();
  invalid.behaviorNarrative = { ...invalid.behaviorNarrative!, goal: 'tampered' };
  assert.ok(codes(invalid).includes('behavior-narrative-invalid'));

  const phase = fixture();
  phase.behaviorNarrative = { ...phase.behaviorNarrative!, phase: 'acting' };
  assert.ok(codes(phase).includes('behavior-narrative-invalid'));

  const steps = fixture();
  steps.result.steps = 2;
  assert.ok(codes(steps).includes('behavior-narrative-steps-mismatch'));

  const final = fixture();
  final.finalState = { status: 'fail' };
  assert.ok(codes(final).includes('behavior-narrative-final-mismatch'));
});

test('trajectory trust gate: physical progress requires dispatch evidence', () => {
  const zero = fixture();
  zero.result.trajectory[0]!.physicalDispatches = 0;
  zero.behaviorNarrative = buildBehaviorNarrative(zero.result, { goal: spec.goal, finalState: zero.finalState })!;
  assert.ok(codes(zero).includes('progress-without-physical-dispatch'));
  assert.ok(codes(zero).includes('behavior-dispatch-unverified'));

  const unknown = fixture();
  unknown.result.trajectory[0]!.physicalDispatches = undefined;
  unknown.behaviorNarrative = buildBehaviorNarrative(unknown.result, { goal: spec.goal, finalState: unknown.finalState })!;
  const report = evaluateTrajectoryTrust(unknown);
  assert.ok(report.violations.some(item => item.code === 'progress-dispatch-unknown' && item.severity === 'warning'));
  assert.equal(report.ok, true);
});

test('trajectory trust gate: switch window is physical and requires dispatch evidence', () => {
  const input = fixture();
  input.result.trajectory[0]!.action = { ...action(), kind: 'switch_window', riskTier: 'sensitive' };
  input.result.trajectory[0]!.physicalDispatches = 0;
  input.behaviorNarrative = buildBehaviorNarrative(input.result, { goal: spec.goal, finalState: input.finalState })!;
  assert.ok(codes(input).includes('progress-without-physical-dispatch'));
});

test('trajectory trust gate: evidence audit missing, invalid, empty, and critical diagnostics block', () => {
  const missing = fixture();
  missing.result.evidenceGraphAudit = undefined;
  assert.ok(codes(missing).includes('evidence-audit-missing'));

  const invalid = fixture();
  invalid.result.evidenceGraphAudit = { ...invalid.result.evidenceGraphAudit!, digest: 'bad' };
  assert.ok(codes(invalid).includes('evidence-audit-invalid'));

  const empty = fixture();
  empty.result.evidenceGraphAudit = { ...empty.result.evidenceGraphAudit!, counts: { ...empty.result.evidenceGraphAudit!.counts, nodes: 0 } };
  assert.ok(codes(empty).includes('evidence-graph-empty'));

  const critical = fixture();
  critical.result.evidenceGraphAudit = {
    ...critical.result.evidenceGraphAudit!,
    diagnostics: [{ code: 'edge-before-endpoint', severity: 'critical', refs: ['ed:1'] }],
  };
  assert.ok(codes(critical).includes('evidence-audit-critical'));
});

test('trajectory trust gate: evidence conflicts and cycles are critical while softer diagnostics are retained', () => {
  const input = fixture();
  input.result.evidenceGraphAudit = {
    ...input.result.evidenceGraphAudit!,
    diagnostics: [
      { code: 'unresolved-conflict', severity: 'warning', refs: ['ed:1'] },
      { code: 'causal-cycle', severity: 'warning', refs: ['ev:1'] },
      { code: 'expired-active', severity: 'warning', refs: ['ev:2'] },
      { code: 'cross-session-causal', severity: 'warning', refs: ['ed:2'] },
      { code: 'cross-surface-causal', severity: 'warning', refs: ['ed:3'] },
      { code: 'future-evidence-omitted', severity: 'info', refs: [] },
    ],
  };
  const report = evaluateTrajectoryTrust(input);
  const found = new Set(report.violations.map(item => item.code));
  assert.ok(found.has('evidence-unresolved-conflict'));
  assert.ok(found.has('evidence-causal-cycle'));
  assert.ok(found.has('evidence-expired-active'));
  assert.ok(found.has('evidence-cross-session-causal'));
  assert.ok(found.has('evidence-cross-surface-causal'));
  assert.ok(found.has('evidence-future-omitted'));
  assert.equal(report.finalPhase, 'failed');
});

test('trajectory trust gate: non-achieved phases are not rewritten and violations are bounded', () => {
  const input = fixture();
  input.result.phase = 'aborted';
  input.result.taskState!.phase = 'aborted';
  input.behaviorNarrative = buildBehaviorNarrative(input.result, { goal: spec.goal, finalState: { status: 'fail' } })!;
  input.finalState = { status: 'fail' };
  const report = evaluateTrajectoryTrust(input);
  assert.equal(report.finalPhase, 'aborted');

  const many = fixture();
  many.result.trajectory = Array.from({ length: 300 }, (_, index) => step({ stepIndex: index, physicalDispatches: 0 }));
  many.result.steps = 300;
  const bounded = evaluateTrajectoryTrust(many);
  assert.equal(bounded.violations.length, 256);
  assert.equal(bounded.counts.critical, 256);
});

test('trajectory trust gate: unexpected getters fail closed with a deterministic error report', () => {
  const input = fixture();
  Object.defineProperty(input.result, 'taskState', { get() { throw new Error('bad getter'); } });
  const report = evaluateTrajectoryTrust(input);
  assert.equal(report.ok, false);
  assert.equal(report.finalPhase, 'failed');
  assert.deepEqual(report.violations.map(item => item.code), ['trust-gate-error']);
});
