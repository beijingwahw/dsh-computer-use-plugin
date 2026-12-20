import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { canonicalDigest } from '../src/contentDigest.ts';
import { auditEvidenceGraphSnapshot, summarizeEvidenceGraphAudit } from '../src/evidenceGraphAudit.ts';
import { TaskStateLedger, type TaskStateSnapshot } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import { buildBehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import {
  WorkflowStageLedger,
  validateWorkflowStagePlan,
  verifyWorkflowStageSnapshot,
  type WorkflowStageFoldInput,
  type WorkflowStagePlan,
} from '../src/autonomy/workflowStageGraph.ts';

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
  const ledger = new TaskStateLedger({ now: options.now ?? (() => now) });
  const criteria = options.criteria ?? ['SECRET-CRITERION'];
  const spec = { goal: 'SECRET-GOAL', successCriteria: criteria };
  const sessionId = options.sessionId ?? 'session-secret';
  const surface = options.surface ?? 'host:0';
  ledger.begin({ spec, sessionId, surface, at: now });
  ledger.sync({ spec, progress: progress(criteria), sessionId, surface, at: now });
  return { ledger, criteria, spec, sessionId, surface, setNow: (value: number) => { now = value; } };
}

function stage(overrides: Partial<WorkflowStagePlan['stages'][number]> = {}): WorkflowStagePlan['stages'][number] {
  return {
    id: 'prepare', kind: 'prepare', title: 'SECRET-TITLE', required: true,
    dependsOn: [], entryCriteria: [], exitCriteria: [0], requiredCheckpointIds: [],
    evidenceNodeIds: [], requiredEvidenceKinds: [],
    ...overrides,
  };
}

function plan(stages: WorkflowStagePlan['stages'] = [stage()], terminalStageIds = [stages[0]!.id]): WorkflowStagePlan {
  return { version: 1, stages, terminalStageIds };
}

function input(taskState: TaskStateSnapshot, graph: EvidenceGraph, workflowPlan: WorkflowStagePlan, extra: Partial<WorkflowStageFoldInput> = {}): WorkflowStageFoldInput {
  return { plan: workflowPlan, taskState, evidenceGraph: graph.snapshot(), ...extra };
}

function action(): PolicyAction {
  return {
    kind: 'click', target: { label: 'SECRET-TARGET', bbox: { x0: 1, y0: 1, x1: 2, y2: 2 } as never, center: { x: 1.5, y: 1.5 } },
    rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.8, riskTier: 'benign',
  };
}

function narrative(): ReturnType<typeof buildBehaviorNarrative> {
  const step: StepRecord = { stepIndex: 0, action: action(), outcome: 'progress', snapshotDhash: 'a'.repeat(64), at: 100, physicalDispatches: 1 };
  const result: PilotResult = { phase: 'acting', steps: 1, durationMs: 1, trajectory: [step], summary: 'SECRET-SUMMARY', escalated: false };
  return buildBehaviorNarrative(result, { goal: 'SECRET-GOAL' });
}

test('workflow stage graph: plan validation rejects duplicates, unknown/self dependencies, cycles, and bad terminals', () => {
  assert.equal(validateWorkflowStagePlan(plan()), true);
  assert.equal(validateWorkflowStagePlan(plan([stage(), stage()])), false);
  assert.equal(validateWorkflowStagePlan(plan([stage({ dependsOn: ['missing'] })])), false);
  assert.equal(validateWorkflowStagePlan(plan([stage({ dependsOn: ['prepare'] })])), false);
  assert.equal(validateWorkflowStagePlan(plan([
    stage({ id: 'a', dependsOn: ['b'] }),
    stage({ id: 'b', dependsOn: ['a'] }),
  ], ['a'])), false);
  assert.equal(validateWorkflowStagePlan(plan([stage()], ['missing'])), false);
  assert.equal(validateWorkflowStagePlan({ ...plan(), extra: true } as WorkflowStagePlan), false);
});

test('workflow stage graph: fold is deterministic, secret-safe, verifiable, and defensive', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const workflow = new WorkflowStageLedger({ now: () => 120 });
  const first = workflow.fold(input(ledger.snapshot(), graph, plan(), { asOf: 120 }));
  assert.ok(first);
  assert.equal(verifyWorkflowStageSnapshot(first), true);
  assert.equal(first.authority, 'observation-and-planning-only');
  assert.equal(first.stages[0]?.status, 'ready');
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|SECRET-TITLE|session-secret|host:0/);
  assert.deepEqual(new WorkflowStageLedger({ now: () => 120 }).fold(input(ledger.snapshot(), graph, plan(), { asOf: 120 })), first);
  first.stages[0]!.titleDigest = '0'.repeat(64);
  assert.notEqual(workflow.snapshot()?.stages[0]?.titleDigest, '0'.repeat(64));
});

test('workflow stage graph: criteria and exact session/surface evidence drive ready, active, and verified states', () => {
  const { ledger, criteria, spec, sessionId, surface, setNow } = begin({ criteria: ['entry', 'exit'] });
  const graph = new EvidenceGraph({ now: () => 100 });
  const evidence = graph.addNode({ kind: 'fact', subject: 'stage-evidence', claim: 'SECRET', source: 'verifier', sessionId, surface, at: 100 });
  assert.ok(evidence);
  const workflowPlan = plan([stage({ entryCriteria: [0], exitCriteria: [1], evidenceNodeIds: [evidence.id] })]);
  const workflow = new WorkflowStageLedger({ now: () => 100 });

  setNow(110);
  ledger.sync({ spec, progress: progress(criteria, ['met', 'unverified']), sessionId, surface, at: 110 });
  const ready = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 110 }))!;
  assert.equal(ready.stages[0]?.status, 'ready');

  assert.equal(workflow.recordTransition({ stageId: 'prepare', status: 'active', evidenceRefs: [evidence.id], at: 120 }), true);
  setNow(120);
  const active = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 120 }))!;
  assert.equal(active.stages[0]?.status, 'active');

  setNow(130);
  ledger.sync({ spec, progress: progress(criteria, ['met', 'met']), sessionId, surface, at: 130 });
  const verified = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 130 }))!;
  assert.equal(verified.stages[0]?.status, 'verified');
  assert.equal(verified.stages[0]?.verifiedAt, 130);
  assert.equal(verified.summary.terminalReady, true);
});

test('workflow stage graph: dependency violations and failures propagate without authorizing later stages', () => {
  const { ledger, criteria, spec, sessionId, surface, setNow } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const workflowPlan = plan([
    stage({ id: 'prepare', exitCriteria: [0] }),
    stage({ id: 'operate', dependsOn: ['prepare'], exitCriteria: [] }),
  ], ['operate']);
  const workflow = new WorkflowStageLedger({ now: () => 100 });
  setNow(110);
  ledger.sync({ spec, progress: progress(criteria, ['violated']), sessionId, surface, at: 110 });
  const snapshot = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 110 }))!;
  assert.equal(snapshot.stages[0]?.status, 'failed');
  assert.equal(snapshot.stages[1]?.status, 'failed');
  assert.ok(snapshot.diagnostics.some(row => row.code === 'dependency-not-verified' && row.stageIndex === 1));
  assert.ok(snapshot.diagnostics.some(row => row.code === 'error-propagation' && row.stageIndex === 1));
});

test('workflow stage graph: terminal omission, required skip, optional skip, and invalid transitions are explicit', () => {
  const { ledger, criteria, spec, sessionId, surface, setNow } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const workflowPlan = plan([
    stage({ id: 'required', exitCriteria: [0] }),
    stage({ id: 'optional', required: false, exitCriteria: [] }),
  ], ['required']);
  const workflow = new WorkflowStageLedger({ now: () => 100 });
  assert.equal(workflow.recordTransition({ stageId: 'required', status: 'skipped', reasonCode: 'not-needed' }), true);
  assert.equal(workflow.recordTransition({ stageId: 'optional', status: 'skipped', reasonCode: 'not-needed' }), true);
  setNow(110);
  ledger.sync({ spec, progress: { ...progress(criteria), phase: 'achieved' }, sessionId, surface, at: 110 });
  const snapshot = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 110 }))!;
  assert.equal(snapshot.stages[0]?.status, 'blocked');
  assert.equal(snapshot.stages[1]?.status, 'skipped');
  assert.ok(snapshot.diagnostics.some(row => row.code === 'required-stage-skipped'));
  assert.ok(snapshot.diagnostics.some(row => row.code === 'stage-omitted'));
  assert.ok(snapshot.diagnostics.some(row => row.code === 'unverified-terminal'));
});

test('workflow stage graph: evidence status preserves stale, conflicted, invalidated, superseded, expired, and partial states', () => {
  const cases = [
    { status: 'stale' as const, expected: 'stale' },
    { status: 'conflicted' as const, expected: 'conflicted' },
    { status: 'invalidated' as const, expected: 'invalidated' },
    { status: 'superseded' as const, expected: 'superseded' },
    { status: 'active' as const, expected: 'expired', expiresAt: 50 },
  ];
  for (const item of cases) {
    const { ledger, sessionId, surface } = begin();
    const graph = new EvidenceGraph({ now: () => 100 });
    const node = graph.addNode({ kind: 'fact', subject: 'evidence', source: 'verifier', sessionId, surface, at: 40, status: item.status, ...(item.expiresAt ? { expiresAt: item.expiresAt } : {}) });
    const workflowPlan = plan([stage({ exitCriteria: [], evidenceNodeIds: [node!.id], requiredEvidenceKinds: ['fact'] })]);
    const snapshot = new WorkflowStageLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 100 }))!;
    assert.equal(snapshot.stages[0]?.evidenceStatus, item.expected);
  }
  const { ledger, sessionId, surface } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  graph.addNode({ kind: 'fact', subject: 'evidence', source: 'verifier', sessionId, surface, at: 100 });
  const partial = new WorkflowStageLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph,
    plan([stage({ exitCriteria: [], evidenceNodeIds: [], requiredEvidenceKinds: ['fact'] })]), { asOf: 100 }))!;
  assert.equal(partial.stages[0]?.evidenceStatus, 'missing');
});

test('workflow stage graph: checkpoints bind by id and missing or failed checkpoints block verification', () => {
  const { ledger, sessionId, surface } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  ledger.recordFinalState({ status: 'pass', evidence: 'SECRET', checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'SECRET' }] });
  projector.project(ledger.snapshot(), { at: 100 });
  const checkpointId = ledger.snapshot().checkpoints[0]!.id;
  const workflowPlan = plan([stage({ exitCriteria: [], requiredCheckpointIds: [checkpointId] })]);
  const verified = new WorkflowStageLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 100 }))!;
  assert.equal(verified.stages[0]?.status, 'verified');

  const missing = new WorkflowStageLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph,
    plan([stage({ exitCriteria: [], requiredCheckpointIds: ['checkpoint:999'] })]), { asOf: 100 }))!;
  assert.equal(missing.stages[0]?.status, 'blocked');
  assert.ok(missing.diagnostics.some(row => row.code === 'checkpoint-missing'));
});

test('workflow stage graph: unchanged folds inherit versions while evidence changes create supersedes chains', () => {
  const { ledger, sessionId, surface, setNow } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({ kind: 'fact', subject: 'evidence', source: 'verifier', sessionId, surface, at: 100 });
  const workflowPlan = plan([stage({ exitCriteria: [], evidenceNodeIds: [node!.id] })]);
  const workflow = new WorkflowStageLedger({ now: () => 100 });
  const first = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 100 }))!;
  setNow(110);
  const second = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 110 }))!;
  assert.equal(second.stages[0]?.version, first.stages[0]?.version);
  assert.equal(second.stages[0]?.firstSeenAt, first.stages[0]?.firstSeenAt);
  graph.invalidateNode(node!.id, { at: 110 });
  const third = workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf: 110 }))!;
  assert.equal(third.stages[0]?.status, 'stale');
  assert.equal(third.stages[0]?.verifiedAt, null);
  assert.equal(third.summary.terminalReady, false);
  assert.equal(third.stages[0]?.version, first.stages[0]!.version + 1);
  assert.equal(third.stages[0]?.supersedes, second.stages[0]?.digest);
});

test('workflow stage graph: expiry revokes the entire reverse-ordered dependency chain at its boundary', () => {
  const { ledger, sessionId, surface } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const fact = (subject: string, expiresAt?: number) => graph.addNode({
    kind: 'fact', source: 'verifier', subject, sessionId, surface, at: 100, expiresAt,
  })!.id;
  const stable = fact('stable');
  const transient = fact('transient', 110);
  const workflowPlan = plan(['finish', 'edit', 'start'].map((id, index, ids) => stage({
    id, dependsOn: index < 2 ? [ids[index + 1]!] : [], exitCriteria: [],
    evidenceNodeIds: [index < 2 ? stable : transient],
  })));
  const workflow = new WorkflowStageLedger();
  const fold = (asOf: number) => workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf }))!;
  assert.equal(fold(109).summary.terminalReady, true);
  const revoked = fold(110);
  assert.equal(revoked.summary.terminalReady, false);
  assert.deepEqual(revoked.summary.staleStageIndexes, [0, 1, 2]);
  assert.ok(revoked.stages.every(row => row.verifiedAt === null));
  assert.ok(verifyWorkflowStageSnapshot(revoked));
  const { digest, ...forged } = structuredClone(revoked);
  forged.summary.terminalReady = true;
  assert.equal(verifyWorkflowStageSnapshot({ ...forged, digest: canonicalDigest(forged) }), false);
  forged.summary.terminalReady = false;
  forged.summary.unmetRequiredStageIndexes = [];
  assert.equal(verifyWorkflowStageSnapshot({ ...forged, digest: canonicalDigest(forged) }), false);
  assert.equal(fold(111).summary.terminalReady, false);
});

test('workflow stage graph: an idle task cannot pin freshness and a future transition cannot supply proof', () => {
  const { ledger, sessionId, surface } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({ kind: 'fact', source: 'verifier', subject: 'current', sessionId, surface, at: 100, expiresAt: 110 })!;
  const args = input(ledger.snapshot(), graph, plan([stage({ exitCriteria: [] })]));
  let clock = 100;
  const workflow = new WorkflowStageLedger({ now: () => clock });
  assert.ok(workflow.recordTransition({ stageId: 'prepare', status: 'verified', evidenceRefs: [node.id], at: 105 }));
  assert.equal(workflow.fold(args)?.summary.terminalReady, false);
  clock = 105;
  assert.equal(workflow.fold(args)?.summary.terminalReady, true);
  clock = 110;
  assert.equal(workflow.fold(args)?.summary.terminalReady, false);
  assert.equal(workflow.fold({ ...args, asOf: NaN }), null);
});

test('workflow stage graph: host-bound evidence is subject to contradiction and invalidation edges', () => {
  for (const relation of ['invalidates', 'contradicts', 'supersedes'] as const) {
    const { ledger, sessionId, surface } = begin();
    const graph = new EvidenceGraph({ now: () => 100 });
    const fact = (subject: string) => graph.addNode({ kind: 'fact', source: 'verifier', subject, sessionId, surface, at: 100 })!;
    const proof = fact('proof');
    const correction = fact('correction');
    const workflow = new WorkflowStageLedger({ now: () => 100 });
    const workflowPlan = plan([stage({ exitCriteria: [] })]);
    assert.ok(workflow.recordTransition({ stageId: 'prepare', status: 'verified', evidenceRefs: [proof.id] }));
    assert.equal(workflow.fold(input(ledger.snapshot(), graph, workflowPlan))?.summary.terminalReady, true);
    graph.addEdge({ relation, from: correction.id, to: proof.id, at: 100 });
    const view = workflow.fold(input(ledger.snapshot(), graph, workflowPlan));
    assert.equal(view?.summary.terminalReady, false, relation);
    assert.equal(view?.stages[0]?.status, 'stale');
  }
});

test('workflow stage graph: same-time criterion updates compare numeric ev:9 and ev:10 in either input order', () => {
  const { ledger, criteria, spec, sessionId, surface } = begin();
  ledger.sync({ spec, progress: progress(criteria, ['met']), sessionId, surface, at: 100 });
  const graph = new EvidenceGraph({ now: () => 100 });
  for (let i = 1; i <= 10; i++) graph.addNode({
    kind: 'fact', source: 'verifier', sessionId, surface, at: 100,
    subject: i < 9 ? 'noise' : 'task-criterion:' + sessionId + ':' + surface + ':0',
    status: i === 9 ? 'invalidated' : 'active',
  });
  const args = input(ledger.snapshot(), graph, plan(), { asOf: 100 });
  for (const nodes of [args.evidenceGraph.nodes, [...args.evidenceGraph.nodes].reverse()]) {
    const view = new WorkflowStageLedger().fold({ ...args, evidenceGraph: { ...args.evidenceGraph, nodes } });
    assert.equal(view?.stages[0]?.evidenceRefs[0]?.nodeId, 'ev:10');
    assert.equal(view?.summary.terminalReady, true);
  }
});

test('workflow stage graph: fresh criteria reverify a required nonterminal branch without a host transition', () => {
  const { ledger, spec, criteria, sessionId, surface } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const evidenceNodeIds = [graph.addNode({ kind: 'fact', subject: 'fresh', source: 'verifier', sessionId, surface, at: 101 })!.id];
  const workflowPlan = plan([stage({ id: 'finish', exitCriteria: [], evidenceNodeIds }), stage({ evidenceNodeIds })]);
  const workflow = new WorkflowStageLedger();
  const fold = (asOf: number) => workflow.fold(input(ledger.snapshot(), graph, workflowPlan, { asOf }))!;
  assert.equal(fold(100).summary.verified, 0);
  assert.equal(fold(101).summary.terminalReady, false);
  for (const [at, status] of [[102, 'met'], [103, 'unverified'], [104, 'met']] as const) {
    ledger.sync({ spec, progress: progress(criteria, [status]), sessionId, surface, at });
    const view = fold(at);
    assert.equal(view.summary.terminalReady, status === 'met');
    assert.equal(view.stages[1]?.verifiedAt, status === 'met' ? at : null);
    assert.ok(verifyWorkflowStageSnapshot(view));
  }
  assert.equal(fold(100).summary.terminalReady, false);
});

test('workflow stage graph: plan drift stales stages and orphan evidence is diagnosed without raw subjects', () => {
  const { ledger, sessionId, surface, setNow } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const workflow = new WorkflowStageLedger({ now: () => 100 });
  const first = workflow.fold(input(ledger.snapshot(), graph, plan(), { asOf: 100 }))!;
  setNow(110);
  const drifted = workflow.fold(input(ledger.snapshot(), graph, plan([stage({ title: 'CHANGED' })]), { asOf: 110 }))!;
  assert.equal(drifted.summary.planDrift, true);
  assert.equal(drifted.stages[0]?.status, 'stale');
  assert.ok(drifted.diagnostics.some(row => row.code === 'plan-drift'));

  graph.addNode({ kind: 'fact', subject: 'workflow-stage:deadbeef:99:SECRET-ORPHAN', source: 'memory', sessionId, surface, at: 110 });
  const orphan = workflow.fold(input(ledger.snapshot(), graph, plan([stage({ title: 'CHANGED' })]), { asOf: 110 }))!;
  assert.ok(orphan.diagnostics.some(row => row.code === 'orphan-evidence'));
  assert.doesNotMatch(JSON.stringify(orphan), /deadbeef|SECRET-ORPHAN|CHANGED/);
  assert.notEqual(first.digest, drifted.digest);
});

test('workflow stage graph: malformed input preserves state, audit/narrative digests bind, and tampering fails closed', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const workflow = new WorkflowStageLedger({ now: () => 100 });
  const audit = summarizeEvidenceGraphAudit(auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 100 })!);
  const story = narrative();
  assert.ok(story);
  const first = workflow.fold(input(ledger.snapshot(), graph, plan(), { asOf: 100, evidenceAudit: audit, behaviorNarrative: story }))!;
  assert.equal(first.evidenceAuditDigest, audit.digest);
  assert.equal(first.behaviorNarrativeDigest, story.digest);
  assert.equal(workflow.fold(input({ ...ledger.snapshot(), revision: -1 }, graph, plan(), { asOf: 100 })), null);
  assert.deepEqual(workflow.snapshot(), first);
  assert.equal(verifyWorkflowStageSnapshot({ ...first, secret: 'SECRET' }), false);
  const legacySummary = structuredClone(first);
  Reflect.deleteProperty(legacySummary.summary, 'staleStageIndexes');
  assert.equal(verifyWorkflowStageSnapshot(legacySummary), false);
  const tampered = structuredClone(first);
  tampered.stages[0]!.digest = '0'.repeat(64);
  assert.equal(verifyWorkflowStageSnapshot(tampered), false);
  workflow.reset();
  assert.equal(workflow.snapshot(), null);
});

test('workflow stage graph: evidence and diagnostic caps report omissions deterministically', () => {
  const { ledger, sessionId, surface } = begin({ criteria: ['a', 'b', 'c', 'd'] });
  const graph = new EvidenceGraph({ now: () => 100 });
  const ids: string[] = [];
  for (let index = 0; index < 4; index++) ids.push(graph.addNode({ kind: 'fact', subject: `evidence-${index}`, source: 'verifier', sessionId, surface, at: 100 })!.id);
  const workflow = new WorkflowStageLedger({ now: () => 100, limits: { maxEvidenceRefs: 1, maxDiagnostics: 1 } });
  const snapshot = workflow.fold(input(ledger.snapshot(), graph, plan([stage({
    exitCriteria: [], evidenceNodeIds: ids, requiredCheckpointIds: ['checkpoint:999'],
  })]), { asOf: 100 }))!;
  assert.equal(snapshot.stages[0]?.evidenceRefs.length, 1);
  assert.equal(snapshot.stages[0]?.evidenceOmitted, 3);
  assert.ok(snapshot.stats.omittedDiagnostics >= 1);
  assert.equal(verifyWorkflowStageSnapshot(snapshot), true);
});
