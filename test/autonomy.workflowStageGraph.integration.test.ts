import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { system } from '../src/system.ts';
import { canonicalDigest } from '../src/contentDigest.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import {
  buildAutonomyStack,
  CommitContractLedger,
  createExecute,
  createWorkflowStageRecoveryPolicy,
  GoalStateMachine,
  PilotStore,
  runAutonomousLoop,
  TaskStateLedger,
  WorkflowStageLedger,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import {
  verifyWorkflowStageSnapshot,
  type WorkflowStageLedgerPort,
  type WorkflowStagePlan,
} from '../src/autonomy/workflowStageGraph.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { inspectionConfig as config, inspectionLoopDeps as loopDeps, inspect, snapshot } from './lib/autonomyLoop.ts';

function workflowPlan(evidenceNodeIds: string[] = []): WorkflowStagePlan {
  return {
    version: 1,
    stages: [{
      id: 'prepare', kind: 'prepare', title: 'SECRET-TITLE', required: true,
      dependsOn: [], entryCriteria: [], exitCriteria: [0], requiredCheckpointIds: [],
      evidenceNodeIds, requiredEvidenceKinds: evidenceNodeIds.length > 0 ? ['fact'] : [],
    }],
    terminalStageIds: ['prepare'],
  };
}

test('workflow integration: default off adds no stack port, policy context, result, or anchor', async () => {
  const deps: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, workflowStagePlan: workflowPlan() };
  const stack = buildAutonomyStack(config({ autonomyWorkflowStages: false }), deps);
  assert.equal(stack.workflowStages, undefined);
  assert.equal(stack.workflowStagePlan, undefined);
  assert.equal(deps.workflowStages, undefined);

  let seen: PolicyContext['workflowStages'];
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    policy: { decide: async ctx => { seen = ctx.workflowStages; return { action: inspect(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(seen, undefined);
  assert.equal(Object.hasOwn(result, 'workflowStages'), false);
  assert.equal(Object.hasOwn(result, 'stageContract'), false);

  const offAnchor = await runAnchor('autonomous_run', false);
  assert.equal(Object.hasOwn(offAnchor.state_anchor, 'workflow_stages'), false);
  assert.equal(Object.hasOwn(offAnchor.state_anchor, 'stage_contract'), false);
});

test('workflow integration: opt-in requires a valid plan and both dependencies; explicit injection wins', () => {
  const base = { now: () => 1_000, sleep: async () => {}, workflowStagePlan: workflowPlan() };
  const missingPlan = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: true, autonomyWorkflowStages: true,
  }), { now: () => 1_000, sleep: async () => {} });
  assert.equal(missingPlan.workflowStages, undefined);

  const invalidPlan = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: true, autonomyWorkflowStages: true,
  }), { ...base, workflowStagePlan: { ...workflowPlan(), extra: true } as WorkflowStagePlan });
  assert.equal(invalidPlan.workflowStages, undefined);

  const missingGraph = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: false, autonomyWorkflowStages: true,
  }), { ...base });
  assert.equal(missingGraph.workflowStages, undefined);

  const missingTask = buildAutonomyStack(config({
    autonomyTaskStateLedger: false, autonomyEvidenceGraph: true, autonomyWorkflowStages: true,
  }), { ...base });
  assert.equal(missingTask.workflowStages, undefined);

  const onDeps: RuntimeDeps = { ...base };
  const on = buildAutonomyStack(config({
    autonomyTaskStateLedger: true, autonomyEvidenceGraph: true, autonomyWorkflowStages: true,
  }), onDeps);
  assert.ok(on.workflowStages instanceof WorkflowStageLedger);
  assert.equal(onDeps.workflowStages, on.workflowStages);
  assert.equal(on.workflowStagePlan, onDeps.workflowStagePlan);

  const injected = new WorkflowStageLedger({ now: () => 1_000 });
  const explicit = buildAutonomyStack(config({ autonomyWorkflowStages: false }), {
    ...base, workflowStages: injected,
  });
  assert.equal(explicit.workflowStages, injected);
  assert.equal(explicit.workflowStagePlan, base.workflowStagePlan);
});

test('workflow integration: policy receives a secret-safe summary and host transitions are revalidated', async () => {
  const graph = new EvidenceGraph({ now: () => 1_000 });
  const evidence = graph.addNode({
    kind: 'fact', subject: 'stage-evidence', claim: 'SECRET', source: 'verifier',
    sessionId: 'session-secret', surface: 'host:0', at: 1_000,
  });
  assert.ok(evidence);
  const workflow = new WorkflowStageLedger({ now: () => 1_000 });
  const contexts: Array<PolicyContext['workflowStages']> = [];
  let executeCalls = 0;
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: graph,
    evidenceGraphAudit: true,
    pilotId: 'session-secret',
    evidenceSurface: () => 'host:0',
    workflowStagePlan: workflowPlan([evidence.id]),
    workflowStages: workflow,
    policy: { decide: async ctx => {
      contexts.push(ctx.workflowStages);
      assert.equal(ctx.stageContract?.terminalReady, false);
      assert.equal(ctx.stageContract?.stages[0]?.exitMet, false);
      assert.ok(Object.isFrozen(ctx.stageContract?.stages[0]));
      assert.equal(workflow.recordTransition({
        stageId: 'prepare', status: 'verified', evidenceRefs: [evidence.id], at: 1_000,
      }), true);
      return { action: inspect(), uncertain: false, degraded: false };
    } },
    execute: async () => { executeCalls++; return { outcome: 'no_effect', physicalDispatches: 0 }; },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
  assert.equal(executeCalls, 1);
  assert.ok(contexts.length > 0);
  assert.ok(contexts.every(context => context !== undefined));
  assert.equal(contexts[0]?.total, 1);
  assert.deepEqual(contexts[0]?.readyStageIndexes, [0]);
  assert.equal(contexts[0]?.terminalReady, false);
  assert.doesNotMatch(JSON.stringify(contexts), /SECRET-GOAL|SECRET-CRITERION|SECRET-TITLE|SECRET-RATIONALE|SECRET-EFFECT/);
  assert.ok(result.workflowStages);
  assert.equal(verifyWorkflowStageSnapshot(result.workflowStages), true);
  assert.equal(result.stageContract?.workflowDigest, result.workflowStages.digest);
  assert.equal(result.workflowStages.stages[0]?.status, 'ready');
  assert.equal(result.workflowStages.summary.terminalReady, false);
  assert.match(result.workflowStages.behaviorNarrativeDigest ?? '', /^[0-9a-f]{64}$/);
  assert.match(result.workflowStages.evidenceAuditDigest ?? '', /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(result.workflowStages), /SECRET-GOAL|SECRET-CRITERION|SECRET-TITLE|SECRET-RATIONALE|SECRET-EFFECT|session-secret|host:0/);
});

test('workflow integration: throwing sidecar never changes the autonomous outcome', async () => {
  const throwing: WorkflowStageLedgerPort = {
    fold: () => { throw new Error('offline'); },
    recordTransition: () => { throw new Error('offline'); },
    snapshot: () => { throw new Error('offline'); },
    reset: () => { throw new Error('offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({
    taskState: new TaskStateLedger({ now: () => 1_000 }),
    evidenceGraph: new EvidenceGraph({ now: () => 1_000 }),
    workflowStagePlan: workflowPlan(),
    workflowStages: throwing,
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
  assert.equal(Object.hasOwn(result, 'workflowStages'), false);
});

async function runAnchor(toolName: 'autonomous_run' | 'autonomy_resume', enabled: boolean): Promise<Record<string, any>> {
  const store = new PilotStore();
  const spec = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName,
    config: config({
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphAudit: true,
      autonomyWorkflowStages: enabled,
      autonomyBehaviorNarrative: true,
    }),
    deps: { now: () => 0, sleep: async () => {}, workflowStagePlan: workflowPlan() },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('workflow integration: autonomous_run and autonomy_resume anchors carry the final bound snapshot', async () => {
  for (const toolName of ['autonomous_run', 'autonomy_resume'] as const) {
    const out = await runAnchor(toolName, true);
    const snapshot = out.state_anchor.workflow_stages;
    assert.ok(snapshot, toolName);
    assert.equal(verifyWorkflowStageSnapshot(snapshot), true);
    assert.equal(out.state_anchor.stage_contract.workflowDigest, snapshot.digest);
    assert.equal(out.state_anchor.stage_contract.taskRevision, snapshot.taskRevision);
    assert.equal(snapshot.behaviorNarrativeDigest, out.state_anchor.behavior_narrative.digest);
    assert.match(snapshot.evidenceAuditDigest, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(snapshot), /SECRET-GOAL|SECRET-CRITERION|SECRET-TITLE|approval_token|payload|screenshot/i);
  }
});

for (const mode of ['verified', 'missing', 'expired', 'stale-frame', 'zero', 'drift', 'undispatched',
  'queued-invalidation', 'queued-expiry', 'queued-edge', 'uncovered', 'unrelated-update', 'unconfigured',
  'exception', 'no-effect-after-dispatch'] as const) {
  test(`workflow integration: live recovery requires this dispatch and a newer observation (${mode})`, async t => {
    let clock = 1_000;
    const now = () => clock;
    const sessionId = 'pilot';
    const surface = 'host:0';
    const spec = { goal: 'wizard', successCriteria: ['saved', 'other'], maxSteps: 5 };
    const graph = new EvidenceGraph({ now });
    const proof = graph.addNode({ kind: 'fact', source: 'verifier', subject: 'wizard', sessionId, surface,
      at: 999, expiresAt: mode === 'expired' ? 1_001 : 9_000 })!;
    const plan = workflowPlan([proof.id]);
    plan.stages[0]!.recoveryActions = [{ kind: 'click', label: 'Back' }, { kind: 'click', label: 'Save' }];
    const observed = { ...snapshot(), width: 512, height: 384, dhash: 'a'.repeat(16), elements: ['Back', 'Save'].map((label, i) => ({
      label, role: 'button', confidence: 1, source: 'local' as const, interactive: true,
      bbox: { x0: 20 + 80 * i, y0: 10, x1: 60 + 80 * i, y1: 50 }, center: { x: 40 + 80 * i, y: 30 },
    })) };
    let attempts = 0, clicks = 0, explored = 0;
    t.mock.method(system, 'getScreenSize', async () => ({ width: 512, height: 384 }));
    t.mock.method(system, 'clickMouse', async (...args: unknown[]) => {
      if (mode === 'queued-invalidation') graph.invalidateNode(proof.id, { at: now() });
      if (mode === 'queued-edge') {
        const change = graph.addNode({ kind: 'fact', source: 'verifier', subject: 'new', sessionId, surface, at: now() })!;
        graph.addEdge({ from: change.id, to: proof.id, relation: 'contradicts', at: now() });
      }
      if (mode === 'queued-expiry') clock = 9_000;
      await (args[6] as (() => Promise<unknown>) | undefined)?.();
      clicks++;
      clock++;
    });
    const raw = createExecute({
      spec, now, pilotId: sessionId, evidenceGraph: graph, evidenceSurface: () => surface, sleep: async () => {},
      capture: async () => Buffer.from([1]), imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async () => 'b'.repeat(16), readWords: async () => [], lastSnapshotRef: { current: observed },
      commitContracts: mode === 'unconfigured' ? undefined : new CommitContractLedger({ now }),
      commitContractRegistry: { resolve: ({ action }) => mode === 'uncovered' ? null : ({
        version: 1, id: 'recovery-' + attempts, action, issuedAt: 900, expiresAt: 3_000,
        maxUses: 1, maxPhysicalDispatches: 1, expectedPreconditionRevision: 'a'.repeat(64), maxPreconditionAgeMs: 100,
        preconditions: [{ id: 'ready', channel: 'gui', kind: 'revision-equals', expectedRevision: 'a'.repeat(64), required: true }],
        postconditions: [{ id: 'changed', channel: 'gui', kind: 'changed', required: true }],
        readbackChannels: ['gui'], maxReadbackAgeMs: 100, evidenceRefs: [],
      }) },
      commitStateObserver: { observe: ({ phase, action: { sessionDigest } }) => ({
        surface, sessionDigest, observations: [{ channel: 'gui', surface, sessionDigest, available: true, observedAt: now(),
          revision: (phase === 'precondition' ? 'a' : 'b').repeat(64), stateDigest: 'c'.repeat(64), evidenceRefs: [] }],
      }) },
    });
    const policy = createWorkflowStageRecoveryPolicy({ decide: async () => ({
      action: { ...inspect(), kind: 'wait' }, uncertain: false, degraded: false,
    }) }, plan);
    const outcome = await runAutonomousLoop(loopDeps({
      goal: new GoalStateMachine(spec, now), now, pilotId: sessionId, policy,
      taskState: new TaskStateLedger({ now }), workflowStages: new WorkflowStageLedger({ now }),
      workflowStagePlan: plan, evidenceGraph: graph, evidenceSurface: () => surface,
      perceive: async () => ({ ...observed, takenAt: mode === 'stale-frame' && attempts ? now() : ++clock }),
      exploration: { enabled: true, advise: () => { explored++; return { action: inspect(), note: 'explore' }; }, observe() {} },
      constitution: { check: () => {
        if (mode === 'drift') graph.invalidateNode(proof.id, { at: now() });
        return { allowed: true, reason: 'test', riskTier: 'benign', requiresApproval: false };
      } },
      execute: async action => {
        attempts++;
        if (mode === 'exception') throw new Error('lost delivery receipt');
        if (mode === 'no-effect-after-dispatch') return { outcome: 'no_effect', physicalDispatches: 1 };
        if (mode === 'undispatched') return { outcome: 'no_effect', physicalDispatches: 0 };
        if (mode === 'missing' || mode === 'zero') return {
          outcome: 'progress', physicalDispatches: mode === 'zero' ? 0 : 1, criteriaEvidence: [{ index: 0, status: 'met' }],
        };
        return raw(action);
      },
    }), {
      initialTrajectory: [{ stepIndex: 0, action: { ...inspect(), payload: { criterion: 'saved' } },
        outcome: 'progress', at: 998, snapshotDhash: null }],
      initialSemanticUpdates: [{ id: 'fix', source: 'host-user', goal: spec.goal, receivedAt: 999, text: 'redo',
        invalidate: [mode === 'unrelated-update' ? 1 : 0] }],
    });
    const trace = JSON.stringify(outcome.trajectory.map(rec => [rec.action.kind, rec.action.payload?.reason, rec.note]));
    assert.equal(explored, 0, trace);
    assert.equal(outcome.workflowRecoveryCommit, ['missing', 'zero', 'exception', 'no-effect-after-dispatch'].includes(mode)
      ? 'unknown' : undefined, trace);
    assert.equal(attempts, ['expired', 'drift', 'unrelated-update'].includes(mode) ? 0 :
      ['verified', 'undispatched'].includes(mode) ? 2 : 1, trace);
    assert.equal(clicks, mode === 'verified' ? 2 : mode === 'stale-frame' ? 1 : 0, trace);
    if (mode === 'unrelated-update') {
      assert.ok(outcome.trajectory.slice(1).every(row => row.action.kind === 'wait'), trace);
    } else if (['missing', 'zero', 'drift', 'queued-invalidation', 'queued-expiry', 'queued-edge', 'uncovered', 'unconfigured',
      'exception', 'no-effect-after-dispatch'].includes(mode)) {
      assert.equal(outcome.phase, 'blocked', trace);
      assert.equal(outcome.stageContract?.terminalReady, false);
    } else if (mode === 'verified') {
      assert.deepEqual(outcome.trajectory.slice(1, 3).map(row => row.action.target?.label), ['Back', 'Save']);
      const outcomes = graph.snapshot().nodes.filter(n => n.kind === 'outcome');
      assert.equal(outcomes.length, 2);
      for (const row of outcomes) {
        assert.equal((row.value.actionEvidenceContract as { stageId: string }).stageId, canonicalDigest('prepare'));
      }
    } else assert.equal(outcome.escalated, true, trace);
  });
}
