import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { canonicalDigest } from '../src/contentDigest.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import {
  WorkflowStageLedger, verifyWorkflowStageSnapshot, type WorkflowStagePlan,
  type WorkflowStageSnapshotStage,
} from '../src/autonomy/workflowStageGraph.ts';
import { foldWorkflowStages, projectStageContract, verifyStageContract } from '../src/autonomy/stageContract.ts';

const surface = 'host:0';
const sessionId = 'SECRET-SESSION';
const now = () => 120;

function fixture(checkpoint: 'pass' | 'fail' | 'missing' = 'pass', exit: 'met' | 'unverified' = 'met') {
  const task = new TaskStateLedger({ now });
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-ENTRY', 'SECRET-EXIT'] };
  task.begin({ spec, sessionId, surface, at: 100 });
  task.sync({
    spec, sessionId, surface, at: 110,
    progress: {
      phase: 'acting', stepIndex: 1, startedAt: 100, lastUpdateAt: 110, blockers: [],
      criteriaStatus: [
        { criterion: spec.successCriteria[0], status: 'met' },
        { criterion: spec.successCriteria[1], status: exit },
      ],
    },
  });
  if (checkpoint !== 'missing') task.recordFinalState({
    status: checkpoint, evidence: 'SECRET-STATE',
    checkpoints: [{ index: 1, kind: 'fileExists', status: checkpoint, evidence: 'SECRET-RESULT' }],
  });
  const taskState = task.snapshot();
  const graph = new EvidenceGraph({ now });
  new TaskStateEvidenceProjector(graph, { now }).project(taskState, { at: now() });
  const proof = graph.addNode({ kind: 'fact', subject: 'SECRET-PROOF', source: 'verifier',
    sessionId, surface, at: now(), expiresAt: 130 });
  assert.ok(proof);
  const plan: WorkflowStagePlan = {
    version: 1, terminalStageIds: ['finish'],
    stages: [{
      id: 'prepare', kind: 'prepare', title: 'SECRET-TITLE', required: true,
      dependsOn: [], entryCriteria: [0], exitCriteria: [1], requiredCheckpointIds: [],
      evidenceNodeIds: [proof.id], requiredEvidenceKinds: ['fact'],
      recoveryActions: [{ kind: 'click', label: 'SECRET-RECOVERY' }],
    }, {
      id: 'finish', kind: 'verify', title: 'SECRET-VERIFY', required: true,
      dependsOn: ['prepare'], entryCriteria: [1], exitCriteria: [],
      requiredCheckpointIds: [taskState.checkpoints[0]?.id ?? 'checkpoint:999'],
      evidenceNodeIds: [], requiredEvidenceKinds: ['final-state'],
    }],
  };
  const input = { plan, taskState, evidenceGraph: graph.snapshot(), asOf: now() };
  const ledger = new WorkflowStageLedger({ now });
  const workflow = ledger.fold(input);
  assert.ok(workflow);
  return { ledger, input, workflow };
}

test('stage contract binds both stages and the exact checkpoint to a frozen, redacted view', () => {
  const { input, workflow } = fixture();
  const source = { ...input, workflow };
  const before = structuredClone(source);
  const view = projectStageContract(source);
  assert.ok(view);
  assert.equal(view.workflowDigest, workflow.digest);
  assert.equal(view.taskRevision, input.taskState.revision);
  assert.equal(view.terminalReady, true);
  assert.equal(view.planDrift, false);
  assert.equal(view.stages.length, 2);
  assert.ok(view.stages.every(row => row.status === 'verified' && row.evidenceStatus === 'bound' &&
    row.entryMet && row.exitMet && row.dependenciesVerified && row.checkpointsMet));
  assert.ok(Object.isFrozen(view) && Object.isFrozen(view.stages) && view.stages.every(Object.isFrozen));
  assert.doesNotMatch(JSON.stringify(view), /SECRET|host:0|checkpoint:|prepare|finish/);
  assert.equal(verifyStageContract(JSON.parse(JSON.stringify(view)), source), true);
  assert.equal(verifyStageContract({ ...view, terminalReady: false }, source), false);
  const stages = [{ ...view.stages[0], exitMet: false }, view.stages[1]];
  assert.equal(verifyStageContract({ ...view, stages }, source), false);
  assert.equal(verifyStageContract({ ...view, payload: 'SECRET' }, source), false);
  assert.equal(verifyStageContract({ ...view, payload: undefined }, source), false);
  assert.deepEqual(source, before);
});

function rehash(value: { digest: string }) {
  const { digest: _, ...base } = value;
  value.digest = canonicalDigest(base);
}

test('recomputing snapshot and stage digests cannot change plan constraints or terminal readiness', () => {
  const { input, workflow } = fixture('missing', 'unverified');
  const changes: Partial<WorkflowStageSnapshotStage>[] = [
    { dependsOn: [] }, { requiredCheckpointDigests: [] }, { kind: 'custom' },
    { titleLength: 0 }, { titleDigest: '0'.repeat(64) }, { entryCriteria: [] },
    { exitCriteria: [0] }, { requiredEvidenceKinds: [] },
  ];
  for (const change of changes) {
    const changed = structuredClone(workflow);
    Object.assign(changed.stages[1], change);
    rehash(changed.stages[1]);
    rehash(changed);
    assert.ok(verifyWorkflowStageSnapshot(changed), JSON.stringify(change));
    assert.equal(projectStageContract({ ...input, workflow: changed }), null, JSON.stringify(change));
  }
  const ready = fixture();
  const altered = structuredClone(ready.workflow);
  const proof = altered.stages[0].evidenceRefs.find(ref => ref.nodeId === ready.input.plan.stages[0].evidenceNodeIds[0]);
  assert.ok(proof);
  proof.nodeId = 'ev:999';
  rehash(altered.stages[0]);
  rehash(altered);
  assert.ok(verifyWorkflowStageSnapshot(altered));
  assert.equal(projectStageContract({ ...ready.input, workflow: altered }), null);
  ready.workflow.summary.terminalReady = false;
  rehash(ready.workflow);
  assert.equal(projectStageContract({ ...ready.input, workflow: ready.workflow }), null);
});

test('missing and failed checkpoints block terminal readiness independently of met criteria', () => {
  for (const checkpoint of ['missing', 'fail'] as const) {
    const { input, workflow } = fixture(checkpoint);
    const view = projectStageContract({ ...input, workflow });
    assert.ok(view);
    assert.equal(view.stages[1].checkpointsMet, false);
    assert.equal(view.stages[1].status, checkpoint === 'missing' ? 'blocked' : 'failed');
    assert.equal(view.terminalReady, false);
  }
  const { input, workflow } = fixture('missing', 'unverified');
  const view = projectStageContract({ ...input, workflow });
  assert.ok(view);
  assert.equal(view.stages[0].entryMet, true);
  assert.equal(view.stages[0].exitMet, false);
  assert.equal(view.stages[1].entryMet, false);
  assert.equal(view.stages[1].dependenciesVerified, false);
});

test('a verified snapshot cannot be paired with mismatched or newer task state, plan or digest', () => {
  const { input, workflow } = fixture();
  const source = { ...input, workflow };
  const view = projectStageContract(source);
  assert.ok(view);
  const t = input.taskState;
  for (const change of [
    { revision: t.revision + 1 }, { surface: 'host:1' }, { sessionId: 'other' }, { goal: 'other' },
    { updatedAt: workflow.foldedAt + 1 }, { updatedAt: NaN }, { checkpoints: [] },
    { criteria: t.criteria.map(row => ({ ...row, status: 'unverified' as const })) },
  ]) {
    const changed = { ...source, taskState: { ...t, ...change } };
    assert.equal(projectStageContract(changed), null);
    assert.equal(verifyStageContract(view, changed), false);
  }
  const plan = structuredClone(input.plan);
  plan.stages[0].title = 'changed';
  assert.equal(projectStageContract({ ...source, plan }), null);
  assert.equal(projectStageContract({ ...source, workflow: { ...workflow, digest: '0'.repeat(64) } }), null);
});

test('proof expiry revokes readiness across dependencies and a changed plan produces a stale fold', () => {
  const { ledger, input, workflow } = fixture();
  assert.equal(workflow.summary.terminalReady, true);
  const expired = foldWorkflowStages(ledger, { ...input, asOf: 130 }, surface);
  assert.ok(expired);
  assert.equal(expired.stageContract.stages[0].evidenceStatus, 'expired');
  assert.equal(expired.stageContract.stages[0].status, 'stale');
  assert.equal(expired.stageContract.stages[1].dependenciesVerified, false);
  assert.equal(expired.stageContract.terminalReady, false);
  assert.equal(expired.stageContract.planDrift, false);

  const plan = structuredClone(input.plan);
  plan.stages[0].title = 'changed';
  const drift = foldWorkflowStages(ledger, { ...input, plan, asOf: 131 }, surface);
  assert.ok(drift);
  assert.equal(drift.stageContract.planDrift, true);
  assert.ok(drift.stageContract.stages.every(row => row.status === 'stale'));
  assert.equal(drift.stageContract.terminalReady, false);
});

test('fold refuses a different live surface before mutating the ledger and rejects replayed fold timestamps', () => {
  const { ledger, input, workflow } = fixture();
  assert.equal(foldWorkflowStages(ledger, input, 'host:1'), undefined);
  assert.equal(foldWorkflowStages(ledger, input, null), undefined);
  assert.deepEqual(ledger.snapshot(), workflow);
  const current = foldWorkflowStages(ledger, input, surface);
  assert.ok(current);
  assert.equal(current.stageContract.foldedAt, input.asOf);
  assert.equal(current.stageContract.workflowDigest, current.workflowStages.digest);
  ledger.fold = () => workflow;
  assert.equal(foldWorkflowStages(ledger, { ...input, asOf: 121 }, surface), undefined);
  ledger.fold = () => null;
  assert.equal(foldWorkflowStages(ledger, input, surface), undefined);
});

