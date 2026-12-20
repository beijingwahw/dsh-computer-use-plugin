import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { TaskStateLedger, type TaskStateSnapshot } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import {
  ContinuationCarrierLedger,
  verifyContinuationCarrierSnapshot,
  type ContinuationCarrierSnapshot,
} from '../src/autonomy/continuationCarriers.ts';
import {
  ContinuationCompactionGate,
  auditContinuationCompaction,
  verifyContinuationCompactionSnapshot,
  type ContinuationCompactionInput,
} from '../src/autonomy/continuationCompaction.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function progress(criteria: string[], statuses: Array<'unverified' | 'met' | 'violated'> = criteria.map(() => 'unverified')) {
  return {
    phase: 'acting' as const,
    stepIndex: 0,
    criteriaStatus: criteria.map((criterion, index) => ({ criterion, status: statuses[index] ?? 'unverified' as const })),
    startedAt: 100,
    lastUpdateAt: 100,
    blockers: [],
  };
}

function begin(options: { sessionId?: string; surface?: string | null; criteria?: string[]; now?: () => number } = {}) {
  let now = 100;
  const clock = options.now ?? (() => now);
  const ledger = new TaskStateLedger({ now: clock });
  const criteria = options.criteria ?? ['SECRET-CRITERION'];
  const spec = { goal: 'SECRET-GOAL', successCriteria: criteria };
  const sessionId = options.sessionId ?? 'session-secret';
  const surface = options.surface ?? 'host:0';
  ledger.begin({ spec, sessionId, surface, at: now });
  ledger.sync({ spec, progress: progress(criteria), sessionId, surface, at: now });
  return { ledger, criteria, spec, sessionId, surface, setNow: (value: number) => { now = value; } };
}

function action(label = 'SECRET-TARGET'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 1, y0: 1, x1: 2, y2: 2 } as never, center: { x: 1.5, y: 1.5 } },
    rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function fold(
  task: TaskStateSnapshot,
  graph: EvidenceGraph,
  carriers: ContinuationCarrierLedger,
  asOf: number,
): ContinuationCarrierSnapshot {
  const snapshot = carriers.fold({ taskState: task, evidenceGraph: graph.snapshot(), asOf });
  assert.ok(snapshot);
  assert.equal(verifyContinuationCarrierSnapshot(snapshot), true);
  return snapshot;
}

function input(
  before: ContinuationCarrierSnapshot | null,
  after: ContinuationCarrierSnapshot,
  task: TaskStateSnapshot,
  graph: EvidenceGraph,
  asOf: number,
): ContinuationCompactionInput {
  return { before, after, taskState: task, evidenceGraph: graph.snapshot(), asOf };
}

function reseal(snapshot: ContinuationCarrierSnapshot): ContinuationCarrierSnapshot {
  const { digest: _digest, ...base } = snapshot;
  const digest = createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex');
  return { ...snapshot, digest };
}

function resealCarrier(carrier: ContinuationCarrierSnapshot['carriers'][number]): ContinuationCarrierSnapshot['carriers'][number] {
  const { digest: _digest, ...base } = carrier;
  const digest = createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex');
  return { ...carrier, digest };
}

function codes(snapshot: ReturnType<typeof auditContinuationCompaction>): string[] {
  return snapshot.diagnostics.map(row => row.code);
}

test('continuation compaction: baseline is deterministic, secret-safe, verifiable, and defensive', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const after = fold(ledger.snapshot(), graph, carriers, 100);
  const gate = new ContinuationCompactionGate();
  const first = gate.audit(input(null, after, ledger.snapshot(), graph, 100));
  const second = gate.audit(input(null, after, ledger.snapshot(), graph, 100));
  assert.deepEqual(first, second);
  assert.equal(first.verdict, 'pass');
  assert.equal(first.baseline, true);
  assert.equal(verifyContinuationCompactionSnapshot(first), true);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|session-secret|host:0/);
  first.summary.checks = 999;
  assert.notEqual(gate.snapshot()?.summary.checks, 999);
  gate.reset();
  assert.equal(gate.snapshot(), null);
});

test('continuation compaction: unchanged fold passes and identity/fold/time regressions fail closed', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const before = fold(ledger.snapshot(), graph, carriers, 100);
  const after = fold(ledger.snapshot(), graph, carriers, 110);
  const ok = auditContinuationCompaction(input(before, after, ledger.snapshot(), graph, 110));
  assert.equal(ok.verdict, 'pass');
  assert.equal(ok.baseline, false);
  assert.equal(verifyContinuationCompactionSnapshot(ok), true);

  const wrongTask = structuredClone(ledger.snapshot());
  wrongTask.sessionId = 'other-session';
  assert.ok(codes(auditContinuationCompaction(input(before, after, wrongTask, graph, 110))).includes('identity-mismatch'));

  const wrongFold = structuredClone(after);
  wrongFold.stats.folds = before.stats.folds;
  const foldMismatch = auditContinuationCompaction(input(before, reseal(wrongFold), ledger.snapshot(), graph, 110));
  assert.ok(codes(foldMismatch).includes('fold-sequence-mismatch'));

  const wrongTime = structuredClone(after);
  wrongTime.foldedAt = 90;
  const timeMismatch = auditContinuationCompaction(input(before, reseal(wrongTime), ledger.snapshot(), graph, 110));
  assert.ok(codes(timeMismatch).includes('clock-rollback'));
});

test('continuation compaction: unresolved and established carriers cannot disappear', () => {
  const unresolved = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100, limits: { maxCarriers: 1 } });
  const before = fold(unresolved.ledger.snapshot(), graph, carriers, 100);
  unresolved.setNow(110);
  unresolved.ledger.recordStep({ action: action(), outcome: 'progress', at: 110, physicalDispatches: 1 });
  const after = fold(unresolved.ledger.snapshot(), graph, carriers, 110);
  const missingUnresolved = auditContinuationCompaction(input(before, after, unresolved.ledger.snapshot(), graph, 110));
  assert.equal(missingUnresolved.verdict, 'fail');
  assert.ok(codes(missingUnresolved).includes('unresolved-carrier-missing'));

  const established = begin();
  established.ledger.sync({
    spec: established.spec, progress: progress(established.criteria, ['met']),
    sessionId: established.sessionId, surface: established.surface, at: 100,
  });
  const establishedGraph = new EvidenceGraph({ now: () => 100 });
  const establishedCarriers = new ContinuationCarrierLedger({ now: () => 100, limits: { maxCarriers: 1 } });
  const establishedBefore = fold(established.ledger.snapshot(), establishedGraph, establishedCarriers, 100);
  established.setNow(110);
  established.ledger.recordStep({ action: action(), outcome: 'progress', at: 110, physicalDispatches: 1 });
  const establishedAfter = fold(established.ledger.snapshot(), establishedGraph, establishedCarriers, 110);
  const missingEstablished = auditContinuationCompaction(input(
    establishedBefore, establishedAfter, established.ledger.snapshot(), establishedGraph, 110,
  ));
  assert.equal(missingEstablished.verdict, 'fail');
  assert.ok(codes(missingEstablished).includes('established-carrier-missing'));
});

test('continuation compaction: active constraints and bound evidence cannot be silently lost', () => {
  const constrained = begin({ criteria: [] });
  constrained.ledger.applySemanticUpdate({
    id: 'u1', source: 'host', receivedAt: 100, goal: 'SECRET-GOAL', text: 'SECRET-CONSTRAINT', amendments: [], invalidate: [],
  });
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100, limits: { maxCarriers: 1 } });
  const before = fold(constrained.ledger.snapshot(), graph, carriers, 100);
  constrained.setNow(110);
  constrained.ledger.recordStep({ action: action(), outcome: 'progress', at: 110, physicalDispatches: 1 });
  const after = fold(constrained.ledger.snapshot(), graph, carriers, 110);
  const missingConstraint = auditContinuationCompaction(input(before, after, constrained.ledger.snapshot(), graph, 110));
  assert.equal(missingConstraint.verdict, 'fail');
  assert.ok(codes(missingConstraint).includes('active-constraint-missing'));

  const bound = begin();
  const boundGraph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(boundGraph, { now: () => 100 });
  projector.project(bound.ledger.snapshot(), { at: 100 });
  const boundCarriers = new ContinuationCarrierLedger({ now: () => 100 });
  const boundBefore = fold(bound.ledger.snapshot(), boundGraph, boundCarriers, 100);
  assert.equal(boundBefore.carriers.find(carrier => carrier.kind === 'criterion')?.evidenceStatus, 'bound');
  const emptyGraph = new EvidenceGraph({ now: () => 110 });
  const boundAfter = fold(bound.ledger.snapshot(), emptyGraph, boundCarriers, 110);
  const lostEvidence = auditContinuationCompaction(input(boundBefore, boundAfter, bound.ledger.snapshot(), emptyGraph, 110));
  assert.equal(lostEvidence.verdict, 'fail');
  assert.ok(codes(lostEvidence).includes('evidence-binding-lost'));
});

test('continuation compaction: status upgrades require fresh support and duplicate actions warn', () => {
  const upgraded = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const before = fold(upgraded.ledger.snapshot(), graph, carriers, 100);
  upgraded.setNow(110);
  upgraded.ledger.sync({
    spec: upgraded.spec, progress: progress(upgraded.criteria, ['met']),
    sessionId: upgraded.sessionId, surface: upgraded.surface, at: 110,
  });
  const after = fold(upgraded.ledger.snapshot(), graph, carriers, 110);
  const unsupported = auditContinuationCompaction(input(before, after, upgraded.ledger.snapshot(), graph, 110));
  assert.equal(unsupported.verdict, 'fail');
  assert.ok(codes(unsupported).includes('status-upgrade-without-evidence'));

  const repeated = begin({ criteria: [] });
  const repeatedGraph = new EvidenceGraph({ now: () => 100 });
  const repeatedCarriers = new ContinuationCarrierLedger({ now: () => 100 });
  repeated.setNow(110);
  repeated.ledger.recordStep({ action: action(), outcome: 'progress', at: 110, physicalDispatches: 1 });
  const repeatedBefore = fold(repeated.ledger.snapshot(), repeatedGraph, repeatedCarriers, 110);
  repeated.setNow(120);
  repeated.ledger.recordStep({ action: action(), outcome: 'progress', at: 120, physicalDispatches: 1 });
  const repeatedAfter = fold(repeated.ledger.snapshot(), repeatedGraph, repeatedCarriers, 120);
  const duplicate = auditContinuationCompaction(input(
    repeatedBefore, repeatedAfter, repeated.ledger.snapshot(), repeatedGraph, 120,
  ));
  assert.equal(duplicate.verdict, 'warn');
  assert.ok(codes(duplicate).includes('duplicate-action-risk'));
  assert.equal(duplicate.summary.duplicateActionRisks, 1);
});

test('continuation compaction: revision regression, silent evidence drop, omission, and status regression are diagnosed', () => {
  const revision = begin();
  const revisionGraph = new EvidenceGraph({ now: () => 100 });
  const revisionCarriers = new ContinuationCarrierLedger({ now: () => 100 });
  const revisionBefore = fold(revision.ledger.snapshot(), revisionGraph, revisionCarriers, 100);
  const revisionAfter = fold(revision.ledger.snapshot(), revisionGraph, revisionCarriers, 110);
  const regressedTask = structuredClone(revision.ledger.snapshot());
  regressedTask.revision = Math.max(0, revisionBefore.taskRevision - 1);
  const regressedAfter = structuredClone(revisionAfter);
  regressedAfter.taskRevision = regressedTask.revision;
  regressedAfter.executionContext.taskRevision = regressedTask.revision;
  const regression = auditContinuationCompaction(input(
    revisionBefore, reseal(regressedAfter), regressedTask, revisionGraph, 110,
  ));
  assert.ok(codes(regression).includes('revision-regression'));

  const evidence = begin();
  const evidenceGraph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(evidenceGraph, { now: () => 100 });
  projector.project(evidence.ledger.snapshot(), { at: 100 });
  const criterionNode = evidenceGraph.snapshot().nodes.find(node => node.subject === 'task-criterion:session-secret:host:0:0');
  assert.ok(criterionNode);
  const support = evidenceGraph.addNode({
    kind: 'fact', subject: 'SECRET-SUPPORT', claim: 'SECRET-CLAIM', value: {}, source: 'memory',
    sessionId: 'session-secret', surface: 'host:0', at: 100,
  });
  assert.ok(support);
  assert.ok(evidenceGraph.addEdge({ from: support.id, to: criterionNode.id, relation: 'supports', at: 100 }));
  const evidenceCarriers = new ContinuationCarrierLedger({ now: () => 100 });
  const evidenceBefore = fold(evidence.ledger.snapshot(), evidenceGraph, evidenceCarriers, 100);
  const priorCriterion = evidenceBefore.carriers.find(carrier => carrier.kind === 'criterion')!;
  assert.equal(priorCriterion.evidenceRefs.length, 2);
  const droppedAfter = structuredClone(evidenceBefore);
  droppedAfter.stats.folds++;
  droppedAfter.foldedAt = 110;
  droppedAfter.stats.evidenceRefs--;
  const droppedCriterion = droppedAfter.carriers.find(carrier => carrier.kind === 'criterion')!;
  droppedCriterion.evidenceRefs = droppedCriterion.evidenceRefs.slice(0, 1);
  droppedAfter.carriers = droppedAfter.carriers.map(carrier => carrier.id === droppedCriterion.id ? resealCarrier(carrier) : carrier);
  const dropped = auditContinuationCompaction(input(
    evidenceBefore, reseal(droppedAfter), evidence.ledger.snapshot(), evidenceGraph, 110,
  ));
  assert.ok(codes(dropped).includes('evidence-ref-silently-dropped'));

  const omittedAfter = structuredClone(evidenceBefore);
  omittedAfter.stats.folds++;
  omittedAfter.foldedAt = 110;
  omittedAfter.stats.omitted++;
  const omittedCriterion = omittedAfter.carriers.find(carrier => carrier.kind === 'criterion')!;
  omittedCriterion.evidenceOmitted++;
  omittedCriterion.evidenceStatus = 'partial';
  omittedAfter.carriers = omittedAfter.carriers.map(carrier => carrier.id === omittedCriterion.id ? resealCarrier(carrier) : carrier);
  omittedAfter.evidence.boundCarriers--;
  omittedAfter.evidence.partialCarriers++;
  const omitted = auditContinuationCompaction(input(
    evidenceBefore, reseal(omittedAfter), evidence.ledger.snapshot(), evidenceGraph, 110,
  ));
  assert.equal(omitted.verdict, 'warn');
  assert.ok(codes(omitted).includes('evidence-omission-increased'));

  const status = begin();
  status.ledger.sync({
    spec: status.spec, progress: progress(status.criteria, ['met']),
    sessionId: status.sessionId, surface: status.surface, at: 100,
  });
  const statusGraph = new EvidenceGraph({ now: () => 100 });
  const statusCarriers = new ContinuationCarrierLedger({ now: () => 100 });
  const statusBefore = fold(status.ledger.snapshot(), statusGraph, statusCarriers, 100);
  status.setNow(110);
  status.ledger.sync({
    spec: status.spec, progress: progress(status.criteria, ['unverified']),
    sessionId: status.sessionId, surface: status.surface, at: 110,
  });
  const statusAfter = fold(status.ledger.snapshot(), statusGraph, statusCarriers, 110);
  const statusRegression = auditContinuationCompaction(input(
    statusBefore, statusAfter, status.ledger.snapshot(), statusGraph, 110,
  ));
  assert.equal(statusRegression.verdict, 'warn');
  assert.ok(codes(statusRegression).includes('status-regression'));
});

test('continuation compaction: live-tail truncation and capacity omission warn without inventing failure', () => {
  const tail = begin({ criteria: [] });
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100, limits: { maxLiveTail: 3 } });
  tail.setNow(110);
  tail.ledger.recordStep({ action: action('SECRET-TARGET-A'), outcome: 'progress', at: 110, physicalDispatches: 1 });
  const before = fold(tail.ledger.snapshot(), graph, carriers, 110);
  tail.setNow(120);
  tail.ledger.recordStep({ action: action('SECRET-TARGET-B'), outcome: 'progress', at: 120, physicalDispatches: 1 });
  const after = fold(tail.ledger.snapshot(), graph, carriers, 120);
  const result = auditContinuationCompaction(input(before, after, tail.ledger.snapshot(), graph, 120));
  assert.equal(result.verdict, 'warn');
  assert.ok(codes(result).includes('capacity-omission'));
  assert.ok(codes(result).includes('live-tail-truncated'));
});

test('continuation compaction: malformed input and digest tampering fail closed', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const after = fold(ledger.snapshot(), graph, carriers, 100);
  const valid = auditContinuationCompaction(input(null, after, ledger.snapshot(), graph, 100));
  assert.equal(verifyContinuationCompactionSnapshot(valid), true);
  assert.equal(auditContinuationCompaction({ ...input(null, after, ledger.snapshot(), graph, 100), extra: true }).verdict, 'fail');
  const tampered = structuredClone(valid);
  tampered.digest = '0'.repeat(64);
  assert.equal(verifyContinuationCompactionSnapshot(tampered), false);
  assert.equal(auditContinuationCompaction(input(null, { ...after, digest: '0'.repeat(64) }, ledger.snapshot(), graph, 100)).verdict, 'fail');
});
