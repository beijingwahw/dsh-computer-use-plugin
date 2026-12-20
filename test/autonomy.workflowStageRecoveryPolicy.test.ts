import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WorkflowStageLedger,
  WORKFLOW_STAGE_RECOVERY_LIMITS,
  validateWorkflowStagePlan,
  verifyWorkflowStageSnapshot,
  type WorkflowStagePlan,
} from '../src/autonomy/workflowStageGraph.ts';
import { createWorkflowStageRecoveryPolicy } from '../src/autonomy/workflowStageRecoveryPolicy.ts';
import { applyDisabledGeometry } from '../src/autonomy/disabledControls.ts';
import { buildAutonomyStack } from '../src/autonomy/index.ts';
import { PolicyEngine } from '../src/autonomy/policyEngine.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import type { PolicyContext, PolicyDecision } from '../src/autonomy/policyEngine.ts';
import type { Config } from '../src/config.ts';

const element = (label: string, role: string, source: 'local' | 'vlm' | 'fusion', x0: number) => ({
  label,
  role,
  source,
  interactive: true,
  confidence: source === 'local' ? 0.98 : 0.9,
  bbox: { x0, y0: 10, x1: x0 + 40, y1: 50 },
  center: { x: x0 + 20, y: 30 },
});

const plan = (): WorkflowStagePlan => ({
  version: 1,
  stages: [{
    id: 'name', kind: 'operate', title: 'Enter customer name', required: true,
    dependsOn: [], entryCriteria: [0], exitCriteria: [0, 1],
    requiredCheckpointIds: [], evidenceNodeIds: [], requiredEvidenceKinds: ['action', 'outcome'],
    recoveryActions: [
      { kind: 'click', label: 'BACK', role: 'button' },
      { kind: 'type', label: 'NAME', role: 'input', text: 'BETA', criterionIndex: 0 },
      { kind: 'click', label: 'NEXT NAME', role: 'button', criterionIndex: 1 },
    ],
  }],
  terminalStageIds: ['name'],
});

const context = (overrides: Partial<PolicyContext> = {}): PolicyContext => ({
  snapshot: {
    takenAt: 1_000,
    width: 320,
    height: 240,
    dhash: 'a'.repeat(64),
    elements: [
      element('BACK', 'button', 'local', 100),
      element('NAME', 'input', 'local', 10),
      element('NEXT NAME', 'button', 'local', 150),
    ],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  },
  spec: { goal: 'goal', successCriteria: ['ENTER "BETA" NAME', 'CLICK NEXT NAME'], maxSteps: 8, timeBudgetSec: 60 },
  goal: {
    phase: 'acting', stepIndex: 0,
    criteriaStatus: [
      { criterion: 'ENTER "BETA" NAME', status: 'unverified' },
      { criterion: 'CLICK NEXT NAME', status: 'unverified' },
    ],
    startedAt: 1_000, lastUpdateAt: 1_000, blockers: [],
  },
  history: [],
  workflowStages: {
    phase: 'acting', stepIndex: 0, taskRevision: 2,
    total: 1, required: 1, verified: 0, active: 0, blocked: 0, failed: 0, skipped: 0,
    stale: 1, staleStageIndexes: [0], readyStageIndexes: [], activeStageIndexes: [],
    unmetRequiredStageIndexes: [0], terminalReady: false, planDrift: false,
  },
  ...overrides,
});

const delegated: PolicyDecision = {
  action: { kind: 'escalate', payload: { reason: 'inner' }, rationale: 'inner', expectedEffect: 'inner', utility: 0.1, riskTier: 'benign' },
  uncertain: false,
  degraded: false,
};

let nextOutcomeSnapshotAt = 1_001;

const withOutcome = (ctx: PolicyContext, action: PolicyDecision['action'], outcome: 'progress' | 'no_effect' = 'progress'): PolicyContext => ({
  ...ctx,
  // Test calls intentionally rebuild the rest of the context. Keep the
  // observation clock monotonic so each synthetic outcome represents a fresh
  // perception while the stale-snapshot test can still override it explicitly.
  snapshot: { ...ctx.snapshot, takenAt: nextOutcomeSnapshotAt++ },
  history: [...ctx.history, { action, outcome }],
});

test('workflow recovery: plan validation accepts bounded host actions and rejects malformed actions', () => {
  assert.equal(validateWorkflowStagePlan(plan()), true);
  assert.equal(WORKFLOW_STAGE_RECOVERY_LIMITS.maxActions, 16);
  assert.equal(WORKFLOW_STAGE_RECOVERY_LIMITS.maxLabel, 80);
  assert.equal(WORKFLOW_STAGE_RECOVERY_LIMITS.maxText, 2000);
  assert.equal(WORKFLOW_STAGE_RECOVERY_LIMITS.maxKeys, 8);
  const invalid = [
    { kind: 'click', label: '' },
    { kind: 'click', label: 'X', extra: true },
    { kind: 'type', label: 'X', text: '' },
    { kind: 'hotkey', keys: [] },
    { kind: 'hotkey', keys: ['BAD KEY'] },
    { kind: 'unknown', label: 'X' },
  ];
  for (const action of invalid) {
    const value = plan();
    value.stages[0]!.recoveryActions = [action as never];
    assert.equal(validateWorkflowStagePlan(value), false);
  }
  const tooMany = plan();
  tooMany.stages[0]!.recoveryActions = Array.from({ length: 17 }, () => ({ kind: 'click', label: 'X' }));
  assert.equal(validateWorkflowStagePlan(tooMany), false);
});

test('workflow recovery: stale stage indexes are summary-bound and snapshot-verifiable', () => {
  const now = { value: 100 };
  const task = new TaskStateLedger({ now: () => now.value });
  const spec = { goal: 'goal', successCriteria: ['ENTER "BETA" NAME', 'CLICK NEXT NAME'] };
  task.begin({ spec, sessionId: 's1', surface: 'host:0', at: 100 });
  task.sync({
    spec, sessionId: 's1', surface: 'host:0', at: 100,
    progress: {
      phase: 'acting', stepIndex: 0,
      criteriaStatus: spec.successCriteria.map(criterion => ({ criterion, status: 'unverified' })),
      startedAt: 100, lastUpdateAt: 100, blockers: [],
    },
  });
  const graph = new EvidenceGraph({ now: () => now.value });
  const workflow = new WorkflowStageLedger({ now: () => now.value });
  const first = workflow.fold({ plan: plan(), taskState: task.snapshot(), evidenceGraph: graph.snapshot(), asOf: 100 });
  assert.ok(first);
  assert.deepEqual(first.summary.staleStageIndexes, []);
  now.value = 110;
  const driftedPlan = plan();
  driftedPlan.stages[0]!.title = 'Changed title';
  const drifted = workflow.fold({ plan: driftedPlan, taskState: task.snapshot(), evidenceGraph: graph.snapshot(), asOf: 110 });
  assert.ok(drifted);
  assert.deepEqual(drifted.summary.staleStageIndexes, [0]);
  assert.equal(verifyWorkflowStageSnapshot(drifted), true);
});

test('workflow recovery: policy executes only declared actions then delegates', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const back = await policy.decide(context());
  assert.equal(back.action.kind, 'click');
  assert.equal(back.action.target?.label, 'BACK');
  assert.equal(back.action.payload?.criterion, undefined, '导航动作不得隐式结算阶段退出判据');
  const type = await policy.decide(withOutcome(context(), back.action));
  assert.equal(type.action.kind, 'type');
  assert.equal(type.action.payload?.text, 'BETA');
  assert.equal(type.action.payload?.clearFirst, true);
  assert.doesNotMatch(type.action.rationale, /BETA/);
  const next = await policy.decide(withOutcome(context(), type.action));
  assert.equal(next.action.kind, 'click');
  assert.equal(next.action.target?.label, 'NEXT NAME');
  assert.equal(await policy.decide(withOutcome(context(), next.action)), delegated);
});

test('workflow recovery: explicit negatives prevail over identical reports and block targeted type', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const ctx = context();
  ctx.snapshot.elements.push({ ...element('BACK', 'button', 'fusion', 100), interactive: false });
  assert.equal((await policy.decide(ctx)).action.payload?.reason, 'workflow-recovery-target-unavailable');
  const back = await policy.decide(context());
  const next = withOutcome(context(), back.action);
  next.snapshot.elements[1].interactive = false;
  assert.equal((await policy.decide(next)).action.payload?.reason, 'workflow-recovery-target-unavailable');
  assert.equal((await policy.decide(context())).action.kind, 'type');
});

test('workflow recovery: a popup suspends a declared click or hotkey until a clear observation', async () => {
  for (const action of [{ kind: 'click', label: 'BACK' }, { kind: 'hotkey', keys: ['Esc'] }] as const) {
    const stages = plan();
    stages.stages[0].recoveryActions = [action.kind === 'click' ? action : { ...action, keys: [...action.keys] }];
    const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, stages);
    const ctx = context();
    ctx.snapshot.popups = ['dialog'];
    assert.equal((await policy.decide(ctx)).action.payload?.reason, 'workflow-recovery-occluded');
    assert.equal((await policy.decide(context())).action.kind, action.kind);
  }
});

test('workflow recovery: task-state fallback recovers an attempted stage only after a semantic update', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const ctx = context();
  ctx.workflowStages = { ...ctx.workflowStages!, stale: 0, staleStageIndexes: [] };
  ctx.taskState = {
    revision: 2, unmetCriteria: ['ENTER "BETA" NAME'], activeConstraints: [],
    staleFacts: 0, pendingCheckpoints: 0,
  };
  ctx.history = [{
    action: { kind: 'click', payload: { criterion: 'CLICK NEXT NAME' }, rationale: '', expectedEffect: '', utility: 0.9, riskTier: 'benign' },
    outcome: 'progress',
  }];
  assert.equal(await policy.decide(ctx), delegated);
  ctx.semanticUpdates = [{
    id: 'name-amendment', source: 'host-user', receivedAt: 1_100, goal: 'goal',
    text: 'Change the customer name to BETA.',
    amendments: [{ index: 0, from: 'ENTER "ALPHA" NAME', to: 'ENTER "BETA" NAME' }],
    invalidate: [1],
  }];
  const decision = await policy.decide(ctx);
  assert.equal(decision.action.kind, 'click');
  assert.equal(decision.action.target?.label, 'BACK');
});

test('workflow recovery: dependency roots are repaired before downstream symptoms', async () => {
  const recoveryPlan = plan();
  recoveryPlan.stages = [
    {
      ...recoveryPlan.stages[0]!,
      id: 'downstream',
      title: 'Repair downstream symptom',
      dependsOn: ['root'],
      recoveryActions: [{ kind: 'click', label: 'CHILD', role: 'button' }],
    },
    {
      ...recoveryPlan.stages[0]!,
      id: 'root',
      title: 'Repair root cause',
      dependsOn: [],
      recoveryActions: [{ kind: 'click', label: 'ROOT', role: 'button' }],
    },
  ];
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, recoveryPlan);
  const ctx = context();
  ctx.snapshot.elements = [
    element('ROOT', 'button', 'local', 20),
    element('CHILD', 'button', 'local', 80),
  ];
  ctx.workflowStages = {
    ...ctx.workflowStages!,
    total: 2,
    required: 2,
    stale: 2,
    staleStageIndexes: [0, 1],
    unmetRequiredStageIndexes: [0, 1],
  };
  const root = await policy.decide(ctx);
  assert.equal(root.action.target?.label, 'ROOT');
  // Completing the root stage closes that stage first. The next decision cycle
  // then selects the dependent stage from the still-stale summary.
  assert.equal((await policy.decide(withOutcome(ctx, root.action))).action, delegated.action);
  const child = await policy.decide(withOutcome(ctx, root.action));
  assert.equal(child.action.target?.label, 'CHILD');
  assert.equal((await policy.decide(withOutcome(ctx, child.action))).action, delegated.action);
});

test('workflow recovery: an unrecoverable stale root blocks downstream symptom repair', async () => {
  const recoveryPlan = plan();
  recoveryPlan.stages = [
    {
      ...recoveryPlan.stages[0]!,
      id: 'root',
      title: 'Unrecoverable root',
      dependsOn: [],
      recoveryActions: undefined,
    },
    {
      ...recoveryPlan.stages[0]!,
      id: 'downstream',
      title: 'Downstream symptom',
      dependsOn: ['root'],
      recoveryActions: [{ kind: 'click', label: 'CHILD', role: 'button' }],
    },
  ];
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, recoveryPlan);
  const ctx = context();
  ctx.snapshot.elements = [element('CHILD', 'button', 'local', 80)];
  ctx.workflowStages = {
    ...ctx.workflowStages!, total: 2, required: 2, stale: 2,
    staleStageIndexes: [0, 1], unmetRequiredStageIndexes: [0, 1],
  };
  const blocked = await policy.decide(ctx);
  assert.equal(blocked.action.kind, 'escalate');
  assert.equal(blocked.action.payload?.reason, 'workflow-recovery-root-unavailable');
});

test('workflow recovery: missing target fails closed, task revisions preserve progress, and spec changes reset it', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const ctx = context();
  ctx.snapshot.elements = [];
  const unavailable = await policy.decide(ctx);
  assert.equal(unavailable.action.kind, 'escalate');
  assert.equal(unavailable.action.payload?.reason, 'workflow-recovery-target-unavailable');
  const first = await policy.decide(context());
  assert.equal(first.action.target?.label, 'BACK');
  const wrongInput = withOutcome(context(), first.action);
  wrongInput.snapshot.elements = [element('OTHER', 'input', 'local', 10)];
  const typeUnavailable = await policy.decide(wrongInput);
  assert.equal(typeUnavailable.action.kind, 'escalate');
  assert.equal(typeUnavailable.action.payload?.reason, 'workflow-recovery-target-unavailable');
  const taskRevised = context();
  taskRevised.workflowStages = { ...taskRevised.workflowStages!, taskRevision: 3 };
  const afterTaskRevision = await policy.decide(taskRevised);
  assert.equal(afterTaskRevision.action.kind, 'type');
  assert.equal(afterTaskRevision.action.target?.label, 'NAME');
  const revised = context();
  revised.spec = { ...revised.spec, successCriteria: ['ENTER "GAMMA" NAME', 'CLICK NEXT NAME'] };
  const afterRevision = await policy.decide(revised);
  assert.equal(afterRevision.action.target?.label, 'BACK');
});

test('workflow recovery: failed actions retry once and then fail closed', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const first = await policy.decide(context());
  assert.equal(first.action.target?.label, 'BACK');
  const retry = await policy.decide(withOutcome(context(), first.action, 'no_effect'));
  assert.equal(retry.action.target?.label, 'BACK');
  const failed = await policy.decide(withOutcome(context(), retry.action, 'no_effect'));
  assert.equal(failed.action.kind, 'escalate');
  assert.equal(failed.action.payload?.reason, 'workflow-recovery-action-failed');
  const stillFailed = await policy.decide(withOutcome(context(), retry.action, 'no_effect'));
  assert.equal(stillFailed.action.payload?.reason, 'workflow-recovery-action-failed');
});

test('workflow recovery: missing action outcome fails closed', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const first = await policy.decide(context());
  assert.equal(first.action.target?.label, 'BACK');
  const unavailable = await policy.decide(context());
  assert.equal(unavailable.action.kind, 'escalate');
  assert.equal(unavailable.action.payload?.reason, 'workflow-recovery-outcome-unavailable');
});

test('workflow recovery: an outcome on the same snapshot is stale and cannot chain actions', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const first = await policy.decide(context());
  assert.equal(first.action.target?.label, 'BACK');
  const stale = withOutcome(context(), first.action);
  stale.snapshot = { ...stale.snapshot, takenAt: context().snapshot.takenAt };
  const blocked = await policy.decide(stale);
  assert.equal(blocked.action.kind, 'escalate');
  assert.equal(blocked.action.payload?.reason, 'workflow-recovery-observation-stale');
});

test('workflow recovery: moved target invalidates the pending action before advancing', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const first = await policy.decide(context());
  assert.equal(first.action.target?.label, 'BACK');
  const moved = withOutcome(context(), first.action);
  moved.snapshot.elements = [
    element('BACK', 'button', 'local', 220),
    element('NAME', 'input', 'local', 10),
    element('NEXT NAME', 'button', 'local', 150),
  ];
  const blocked = await policy.decide(moved);
  assert.equal(blocked.action.kind, 'escalate');
  assert.equal(blocked.action.payload?.reason, 'workflow-recovery-target-drift');
});

test('workflow recovery: role drift invalidates an untyped target even when geometry is unchanged', async () => {
  const recoveryPlan = plan();
  recoveryPlan.stages[0]!.recoveryActions = [{ kind: 'click', label: 'BACK' }];
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, recoveryPlan);
  const first = await policy.decide(context());
  assert.equal(first.action.target?.label, 'BACK');
  const changed = withOutcome(context(), first.action);
  changed.snapshot.elements = [
    element('BACK', 'link', 'local', 100),
    element('NAME', 'input', 'local', 10),
    element('NEXT NAME', 'button', 'local', 150),
  ];
  const blocked = await policy.decide(changed);
  assert.equal(blocked.action.kind, 'escalate');
  assert.equal(blocked.action.payload?.reason, 'workflow-recovery-target-drift');
});

test('workflow recovery: duplicate same-label targets fail closed instead of confidence-picking', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const duplicate = context();
  duplicate.snapshot.elements = [
    element('BACK', 'button', 'local', 100),
    element('BACK', 'button', 'local', 220),
    element('NAME', 'input', 'local', 10),
    element('NEXT NAME', 'button', 'local', 150),
  ];
  const blocked = await policy.decide(duplicate);
  assert.equal(blocked.action.kind, 'escalate');
  assert.equal(blocked.action.payload?.reason, 'workflow-recovery-target-unavailable');
});

test('workflow recovery: malformed target geometry fails closed before action construction', async () => {
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const malformed = context();
  malformed.snapshot.elements = [
    { ...element('BACK', 'button', 'local', 100), bbox: { x0: 10, y0: 10, x1: Number.NaN, y1: 20 } },
    element('NAME', 'input', 'local', 10),
    element('NEXT NAME', 'button', 'local', 150),
  ];
  const blocked = await policy.decide(malformed);
  assert.equal(blocked.action.kind, 'escalate');
  assert.equal(blocked.action.payload?.reason, 'workflow-recovery-target-unavailable');
});

test('workflow recovery: exact normalized labels retain symbols, digits, accents and non-Latin scripts', async () => {
  for (const [label, actual, expected] of [
    ['+++', '+++', 'escalate'], ['?', '!', 'escalate'], ['C++', 'C', 'escalate'],
    ['A B', 'AB', 'escalate'], ['A-20', 'A20', 'escalate'], ['01', '1', 'escalate'],
    ['保存 2', '保存 3', 'escalate'], ['Да', 'Нет', 'escalate'], ['Café', 'Caf', 'escalate'],
    ['C++', 'c++', 'click'], ['Café  01', ' CAFE\u0301 01 ', 'click'], ['保存 2', '保存 2', 'click'],
  ]) {
    const p = plan();
    p.stages[0].recoveryActions = [{ kind: 'click', label }];
    const ctx = context();
    ctx.snapshot.elements = [element(actual, 'button', 'local', 100)];
    const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, p);
    assert.equal((await policy.decide(ctx)).action.kind, expected, JSON.stringify([label, actual]));
  }
});

test('workflow recovery: reject invalid extents, degenerate boxes and landings outside the half-open bounds', async () => {
  const back = element('BACK', 'button', 'local', 100);
  const decide = (ctx: PolicyContext) => createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan()).decide(ctx);
  for (const invalid of [
    { bbox: { ...back.bbox, x0: -1 } }, { bbox: { ...back.bbox, x1: 321 } },
    { bbox: { ...back.bbox, y1: 241 } }, { bbox: { ...back.bbox, x0: 140 } },
    { center: { x: 99, y: 30 } }, { center: { x: 140, y: 30 } },
    { center: { x: 120, y: 50 } }, { center: { x: 120, y: Infinity } },
  ]) {
    const ctx = context();
    ctx.snapshot.elements = [{ ...back, ...invalid }];
    assert.equal((await decide(ctx)).action.payload?.reason, 'workflow-recovery-target-unavailable');
  }
  for (const width of [0, -1, 319.5, Infinity, NaN]) {
    const ctx = context();
    ctx.snapshot.width = width;
    assert.equal((await decide(ctx)).action.kind, 'escalate');
  }
  const legacy = context();
  Reflect.deleteProperty(legacy.snapshot, 'width');
  Reflect.deleteProperty(legacy.snapshot, 'height');
  assert.equal((await decide(legacy)).action.kind, 'click');
  const disabled = context();
  disabled.snapshot.elements[0].center.x = 119.7;
  applyDisabledGeometry(disabled.snapshot, [{ x0: 120, x1: 121, y0: 0, y1: 50 }]);
  assert.equal(disabled.snapshot.elements[0].interactive, true);
  assert.equal((await decide(disabled)).action.kind, 'escalate', 'pixel rounding lands on a disabled control');
});

test('workflow recovery: dispatch and retry each scan once, preserve local identity and never alias mutable geometry', async () => {
  const ctx = context();
  const local = { ...element('Back', 'button', 'local', 100), confidence: 0.6 };
  const reports = [element('BACK', 'button', 'vlm', 100), local, element('back', 'button', 'fusion', 100)];
  let visits = 0;
  ctx.snapshot.elements = new Proxy(reports, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) visits++;
      return Reflect.get(target, key, receiver);
    },
  });
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, plan());
  const first = await policy.decide(ctx);
  assert.equal(visits, reports.length);
  assert.equal(first.action.target?.label, 'Back');
  const retry = await policy.decide(withOutcome(ctx, first.action, 'no_effect'));
  assert.equal(visits, 2 * reports.length);
  assert.equal(retry.action.target?.label, 'Back');
  local.center.x = 123;
  assert.equal(retry.action.target?.center.x, 120);
  assert.equal((await policy.decide(withOutcome(ctx, retry.action))).action.kind, 'escalate');
});

test('workflow recovery: type cannot substitute another declared role for an input', async () => {
  const p = plan();
  p.stages[0].recoveryActions = [{ kind: 'type', label: 'NAME', role: 'button', text: 'BETA' }];
  const policy = createWorkflowStageRecoveryPolicy({ decide: async () => delegated }, p);
  assert.equal((await policy.decide(context())).action.payload?.reason, 'workflow-recovery-target-unavailable');
});

test('workflow recovery: production stack wraps default and injected policies only when opted in', () => {
  const base = { now: () => 1_000, sleep: async () => {}, workflowStagePlan: plan() };
  const config = (overrides: Partial<Config> = {}): Config => ({
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: true,
    autonomyWorkflowStages: true,
    autonomyWorkflowStageRecovery: true,
    ...overrides,
  } as Config);
  const off = buildAutonomyStack(config({ autonomyWorkflowStageRecovery: false }), base);
  assert.ok(off.policy instanceof PolicyEngine);
  const on = buildAutonomyStack(config(), base);
  assert.equal(on.policy instanceof PolicyEngine, false);
  const injected = { decide: async () => delegated };
  const wrapped = buildAutonomyStack(config(), { ...base, policy: injected } as never);
  assert.notEqual(wrapped.policy, injected);
  const missing = buildAutonomyStack(config(), { now: () => 1_000, sleep: async () => {} });
  assert.ok(missing.policy instanceof PolicyEngine);
  assert.ok(TaskStateLedger && EvidenceGraph);
});
