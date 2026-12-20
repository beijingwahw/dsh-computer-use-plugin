import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WorkflowStageLedger, validateWorkflowStagePlan, verifyWorkflowStageSnapshot } = require('../dist/autonomy/workflowStageGraph.js');
const { createWorkflowStageRecoveryPolicy } = require('../dist/autonomy/workflowStageRecoveryPolicy.js');
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { EvidenceGraph } = require('../dist/evidenceGraph.js');

function fixture() {
  const taskState = new TaskStateLedger({ now: () => 100 });
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'] };
  taskState.begin({ spec, sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100 });
  taskState.sync({
    spec,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: [{ criterion: 'SECRET-CRITERION', status: 'unverified' }],
      startedAt: 100, lastUpdateAt: 100, blockers: [],
    },
    sessionId: 'SECRET-SESSION', surface: 'host:0', at: 100,
  });
  const plan = {
    version: 1,
    stages: [{
      id: 'prepare', kind: 'prepare', title: 'SECRET-TITLE', required: true,
      dependsOn: [], entryCriteria: [], exitCriteria: [0], requiredCheckpointIds: [],
      evidenceNodeIds: [], requiredEvidenceKinds: [],
    }],
    terminalStageIds: ['prepare'],
  };
  return { taskState, evidenceGraph: new EvidenceGraph({ now: () => 100 }), plan };
}

test('dist workflow stage graph: fold is deterministic, secret-safe, verifiable, and defensive', () => {
  const { taskState, evidenceGraph, plan } = fixture();
  assert.equal(validateWorkflowStagePlan(plan), true);
  const input = { plan, taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), asOf: 110 };
  const ledger = new WorkflowStageLedger({ now: () => 110 });
  const first = ledger.fold(input);
  assert.ok(first);
  assert.equal(verifyWorkflowStageSnapshot(first), true);
  assert.deepEqual(new WorkflowStageLedger({ now: () => 110 }).fold(input), first);
  assert.equal(first.authority, 'observation-and-planning-only');
  assert.equal(first.stages[0].status, 'ready');
  assert.equal(first.summary.terminalReady, false);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|SECRET-TITLE|SECRET-SESSION|host:0/);
  first.stages[0].titleDigest = '0'.repeat(64);
  assert.notEqual(ledger.snapshot().stages[0].titleDigest, '0'.repeat(64));
});

test('dist workflow stage recovery: exact targets execute and rationale stays secret-safe', async () => {
  const plan = {
    version: 1,
    stages: [{
      id: 'name', kind: 'operate', title: 'name', required: true,
      dependsOn: [], entryCriteria: [], exitCriteria: [0], requiredCheckpointIds: [],
      evidenceNodeIds: [], requiredEvidenceKinds: [],
      recoveryActions: [{ kind: 'type', label: 'NAME', role: 'input', text: 'SECRET-TEXT', criterionIndex: 0 }],
    }],
    terminalStageIds: ['name'],
  };
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => ({ action: { kind: 'escalate' } }) }, plan);
  const ctx = {
    snapshot: { takenAt: 100, elements: [{ label: 'NAME', role: 'input', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } }] },
    spec: { goal: 'goal', successCriteria: ['SECRET-CRITERION'] },
    history: [], taskState: { unmetCriteria: ['SECRET-CRITERION'] },
    workflowStages: { taskRevision: 1, staleStageIndexes: [0] },
  };
  const decision = await policy.decide(ctx);
  assert.equal(decision.action.kind, 'type');
  assert.equal(decision.action.target.label, 'NAME');
  assert.doesNotMatch(decision.action.rationale, /SECRET-TEXT/);
  const wrong = await createWorkflowStageRecoveryPolicy({ decide: async () => ({ action: { kind: 'escalate' } }) }, plan)
    .decide({ ...ctx, snapshot: { elements: [{ label: 'OTHER', role: 'input' }] } });
  assert.equal(wrong.action.kind, 'escalate');
  assert.equal(wrong.action.payload.reason, 'workflow-recovery-target-unavailable');
});

test('dist workflow stage graph: malformed input preserves state and tampered snapshots fail closed', () => {
  const { taskState, evidenceGraph, plan } = fixture();
  const ledger = new WorkflowStageLedger({ now: () => 110 });
  const first = ledger.fold({ plan, taskState: taskState.snapshot(), evidenceGraph: evidenceGraph.snapshot(), asOf: 110 });
  assert.ok(first);
  assert.equal(ledger.fold({
    plan,
    taskState: { ...taskState.snapshot(), revision: -1 },
    evidenceGraph: evidenceGraph.snapshot(),
    asOf: 110,
  }), null);
  assert.deepEqual(ledger.snapshot(), first);
  assert.equal(verifyWorkflowStageSnapshot({ ...first, secret: 'SECRET' }), false);
  const tampered = structuredClone(first);
  tampered.summary.terminalReady = true;
  assert.equal(verifyWorkflowStageSnapshot(tampered), false);
  const stageTampered = structuredClone(first);
  stageTampered.stages[0].digest = '0'.repeat(64);
  assert.equal(verifyWorkflowStageSnapshot(stageTampered), false);
  ledger.reset();
  assert.equal(ledger.snapshot(), null);
});
