import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type AutonomyDeps,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import type { Config } from '../src/config.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { TaskSemanticUpdate } from '../src/autonomy/semanticUpdates.ts';

function snapshot(): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements: [],
    textDigest: '',
    popups: [],
    focusedRegion: null,
    sceneLabel: '',
    degraded: [],
  };
}

function click(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 }, center: { x: 140, y: 120 } },
    rationale: 'save',
    expectedEffect: 'saved',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function update(overrides: Partial<TaskSemanticUpdate> = {}): TaskSemanticUpdate {
  return {
    id: 'u1',
    source: 'teamchat',
    receivedAt: 1_000,
    goal: 'submit',
    text: 'owner changed',
    amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }],
    ...overrides,
  };
}

function loopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return {
    goal: new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 }, () => 1_000),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: click(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }, { index: 1, status: 'met' }] }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

test('semantic update arbitration: conflicting same-base batch blocks before any mutation or dispatch', async () => {
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 }, () => 1_000);
  let executions = 0;
  let persisted = 0;
  let acknowledged = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal,
    semanticUpdates: {
      drain: async () => [
        update(),
        update({ id: 'u2', text: 'owner changed differently', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] }),
      ],
      acknowledge: async () => { acknowledged++; },
    },
    onSemanticUpdate: () => { persisted++; },
    execute: async () => {
      executions++;
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }, { index: 1, status: 'met' }] };
    },
    semanticUpdateArbitration: true,
  } as Partial<AutonomyDeps> & { semanticUpdateArbitration: boolean }));
  assert.equal(result.phase, 'blocked');
  assert.equal(executions, 0);
  assert.equal(persisted, 0);
  assert.equal(acknowledged, 0);
  assert.deepEqual(goal.spec.successCriteria, ['owner:Alice', 'saved:yes']);
  assert.equal(result.semanticUpdateArbitration?.status, 'block');
  assert.deepEqual(result.semanticUpdateArbitration?.reasonCodes, ['conflicting-base']);
  assert.doesNotMatch(JSON.stringify(result.semanticUpdateArbitration), /owner:Alice|owner:Bob|owner:Carol|teamchat/);
});

test('semantic update arbitration: a post-dispatch conflict records the physical action before blocking', async () => {
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 }, () => 1_000);
  let executed = false;
  let acknowledged = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal,
    semanticUpdates: {
      drain: () => executed
        ? [update(), update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] })]
        : [],
      acknowledge: async () => { acknowledged++; },
    },
    execute: async () => {
      executed = true;
      return { outcome: 'progress', physicalDispatches: 1 };
    },
    semanticUpdateArbitration: true,
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(result.steps, 1);
  assert.equal(result.trajectory[0]?.action.kind, 'click');
  assert.equal(result.trajectory[0]?.physicalDispatches, 1);
  assert.equal(acknowledged, 0);
  assert.deepEqual(goal.spec.successCriteria, ['owner:Alice', 'saved:yes']);
});

test('semantic update arbitration: default off preserves legacy first-wins sequential behavior', async () => {
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 }, () => 1_000);
  let executions = 0;
  let persisted = 0;
  let acknowledged = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal,
    semanticUpdates: {
      drain: async () => [
        update(),
        update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Carol' }] }),
      ],
      acknowledge: async () => { acknowledged++; },
    },
    onSemanticUpdate: () => { persisted++; },
    execute: async () => {
      executions++;
      return { outcome: 'progress', criteriaEvidence: [{ index: 0, status: 'met' }, { index: 1, status: 'met' }] };
    },
  }));
  assert.equal(result.phase, 'achieved');
  assert.equal(executions, 1);
  assert.equal(persisted, 1);
  assert.equal(acknowledged, 2);
  assert.deepEqual(goal.spec.successCriteria, ['owner:Bob', 'saved:yes']);
  assert.equal(result.semanticUpdateArbitration, undefined);
});

test('semantic update arbitration: valid dependency chain is fully applied and persisted before policy', async () => {
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 }, () => 1_000);
  const persisted: string[] = [];
  const acknowledged: string[] = [];
  let policyCriteria: string[] = [];
  let policySummary: unknown;
  const result = await runAutonomousLoop(loopDeps({
    goal,
    semanticUpdates: {
      drain: (() => {
        let pending = [
          update(),
          update({ id: 'u2', amendments: [{ index: 0, from: 'owner:Bob', to: 'owner:Carol' }], invalidate: [1] }),
        ];
        return () => pending.splice(0);
      })(),
      acknowledge: async value => { acknowledged.push(value.id); },
    },
    onSemanticUpdate: value => { persisted.push(goal.spec.successCriteria[0]!); },
    policy: { decide: async ctx => {
      policyCriteria = [...ctx.spec.successCriteria];
      policySummary = ctx.semanticUpdateArbitration;
      return { action: click(), uncertain: false, degraded: false };
    } },
    semanticUpdateArbitration: true,
  }));
  assert.equal(result.phase, 'achieved');
  assert.deepEqual(persisted, ['owner:Bob', 'owner:Carol']);
  assert.deepEqual(acknowledged, ['u1', 'u2']);
  assert.deepEqual(policyCriteria, ['owner:Carol', 'saved:yes']);
  assert.deepEqual(policySummary, result.semanticUpdateArbitration);
  assert.equal(result.semanticUpdateArbitration?.status, 'pass');
  assert.equal(result.semanticUpdateArbitration?.counts.accepted, 2);
});

test('semantic update arbitration: wrong-goal updates are acknowledged without mutation or persistence', async () => {
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 }, () => 1_000);
  let persisted = 0;
  let acknowledged = 0;
  let policyCriteria: string[] = [];
  const result = await runAutonomousLoop(loopDeps({
    goal,
    semanticUpdates: {
      drain: (() => {
        let pending = [update({ id: 'foreign', goal: 'other task' })];
        return () => pending.splice(0);
      })(),
      acknowledge: async () => { acknowledged++; },
    },
    onSemanticUpdate: () => { persisted++; },
    policy: { decide: async ctx => {
      policyCriteria = [...ctx.spec.successCriteria];
      return { action: click(), uncertain: false, degraded: false };
    } },
    semanticUpdateArbitration: true,
  }));
  assert.equal(result.phase, 'achieved');
  assert.equal(persisted, 0);
  assert.equal(acknowledged, 1);
  assert.deepEqual(policyCriteria, ['owner:Alice', 'saved:yes']);
  assert.equal(result.semanticUpdateArbitration?.counts.goalMismatchedUpdates, 1);
});

test('semantic update arbitration: malformed batch blocks without acknowledgement or dispatch', async () => {
  let executions = 0;
  let acknowledged = 0;
  const result = await runAutonomousLoop(loopDeps({
    semanticUpdates: {
      drain: async () => [{ id: 'broken' }],
      acknowledge: async () => { acknowledged++; },
    },
    execute: async () => { executions++; return { outcome: 'progress' }; },
    semanticUpdateArbitration: true,
  }));
  assert.equal(result.phase, 'blocked');
  assert.equal(executions, 0);
  assert.equal(acknowledged, 0);
  assert.deepEqual(result.semanticUpdateArbitration?.reasonCodes, ['invalid-update']);
});

test('semantic update arbitration: exact seen redelivery is acknowledged without reapplying', async () => {
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Bob', 'saved:yes'], maxSteps: 2 }, () => 1_000);
  let persisted = 0;
  let acknowledged = 0;
  const result = await runAutonomousLoop(loopDeps({
    goal,
    semanticUpdates: {
      drain: (() => {
        let pending = [update()];
        return () => pending.splice(0);
      })(),
      acknowledge: async () => { acknowledged++; },
    },
    onSemanticUpdate: () => { persisted++; },
    semanticUpdateArbitration: true,
  }), {
    initialSemanticUpdates: [update()],
    initialSemanticSeenIds: ['u1'],
  });
  assert.equal(result.phase, 'achieved');
  assert.equal(persisted, 0);
  assert.equal(acknowledged, 1);
  assert.deepEqual(goal.spec.successCriteria, ['owner:Bob', 'saved:yes']);
  assert.equal(result.semanticUpdateArbitration?.counts.seenUpdates, 1);
});

test('semantic update arbitration: production stack defaults off, requires a port, and preserves explicit injection', () => {
  const port = { drain: () => [] };
  const off: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, semanticUpdates: port };
  buildAutonomyStack({ autonomyEnabled: true, autonomySemanticUpdateArbitration: false } as Config, off);
  assert.equal(off.semanticUpdateArbitration, undefined);

  const on: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, semanticUpdates: port };
  buildAutonomyStack({ autonomyEnabled: true, autonomySemanticUpdateArbitration: true } as Config, on);
  assert.equal(on.semanticUpdateArbitration, true);

  assert.throws(() => buildAutonomyStack(
    { autonomyEnabled: true, autonomySemanticUpdateArbitration: true } as Config,
    { now: () => 1_000, sleep: async () => {} },
  ), /requires a semantic update port/);

  const explicit: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, semanticUpdates: port, semanticUpdateArbitration: false };
  buildAutonomyStack({ autonomyEnabled: true, autonomySemanticUpdateArbitration: true } as Config, explicit);
  assert.equal(explicit.semanticUpdateArbitration, false);
});
