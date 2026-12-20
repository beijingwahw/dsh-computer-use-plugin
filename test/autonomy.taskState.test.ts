import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { TaskStateLedger, type TaskStateLedgerPort } from '../src/autonomy/taskState.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { saveLoopDeps as loopDeps, clickSave as click } from './lib/autonomyLoop.ts';

test('autonomy task state: default off, opt-in construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyTaskStateLedger: false }), offDeps);
  assert.equal(off.taskState, undefined);
  assert.equal(offDeps.taskState, undefined);

  const onDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const on = buildAutonomyStack(config({ autonomyTaskStateLedger: true }), onDeps);
  assert.ok(on.taskState instanceof TaskStateLedger);
  assert.equal(onDeps.taskState, on.taskState);

  const injected = new TaskStateLedger({ now: () => 1_000 });
  const explicitDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, taskState: injected };
  const explicit = buildAutonomyStack(config({ autonomyTaskStateLedger: true }), explicitDeps);
  assert.equal(explicit.taskState, injected);
});

test('autonomy task state: policy receives pending summary and result carries a bounded snapshot', async () => {
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  let seen: PolicyContext['taskState'];
  const result = await runAutonomousLoop(loopDeps({
    taskState: ledger,
    policy: { decide: async ctx => { seen = ctx.taskState; return { action: click(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(result.phase, 'aborted');
  assert.equal(seen?.revision, 2);
  assert.deepEqual(seen?.unmetCriteria, ['text:saved']);
  assert.equal(result.taskState?.recentActions.length, 1);
  assert.equal(result.taskState?.recentActions[0]?.physicalDispatches, 1);
  assert.equal(result.taskState?.criteria[0]?.status, 'unverified');
});

test('autonomy task state: criterion evidence is synced before the next policy decision', async () => {
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  const goal = new GoalStateMachine({ goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 }, () => 1_000);
  const seen: Array<string[] | undefined> = [];
  const result = await runAutonomousLoop(loopDeps({
    goal,
    taskState: ledger,
    policy: { decide: async ctx => { seen.push(ctx.taskState?.unmetCriteria); return { action: click(), uncertain: false, degraded: false }; } },
    execute: async () => ({
      outcome: 'progress',
      physicalDispatches: 1,
      criteriaEvidence: [{ index: 0, status: 'met' }],
    }),
    criteriaRecheck: async () => 'text:saved',
  }));
  assert.equal(result.phase, 'achieved');
  assert.equal(result.taskState?.criteria[0]?.status, 'met');
  assert.deepEqual(seen[0], ['text:saved']);
});

test('autonomy task state: accepted semantic updates invalidate derived state before policy runs', async () => {
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  const goal = new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 1 }, () => 1_000);
  let seen: PolicyContext['taskState'];
  const result = await runAutonomousLoop(loopDeps({
    goal,
    taskState: ledger,
    semanticUpdates: {
      drain: async () => [{
        id: 'u1', source: 'teamchat', receivedAt: 1_000, goal: 'submit', text: 'owner changed to Bob',
        amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }],
        invalidate: [1],
      }],
      acknowledge: async () => {},
    },
    policy: { decide: async ctx => { seen = ctx.taskState; return { action: click(), uncertain: false, degraded: false }; } },
  }));
  assert.equal(result.phase, 'aborted');
  assert.deepEqual(seen?.activeConstraints, ['owner changed to Bob']);
  assert.equal(result.taskState?.criteria[0]?.text, 'owner:Bob');
  assert.equal(result.taskState?.criteria[1]?.status, 'unverified');
});

test('autonomy task state: throwing sidecar methods never block the autonomous run', async () => {
  const throwing = {
    begin: () => { throw new Error('offline'); },
    sync: () => { throw new Error('offline'); },
    applySemanticUpdate: () => { throw new Error('offline'); },
    recordStep: () => { throw new Error('offline'); },
    recordFinalState: () => { throw new Error('offline'); },
    pending: () => { throw new Error('offline'); },
    snapshot: () => { throw new Error('offline'); },
    importSnapshot: () => { throw new Error('offline'); },
    reset: () => { throw new Error('offline'); },
  } as TaskStateLedgerPort;
  const result = await runAutonomousLoop(loopDeps({ taskState: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
  assert.equal(result.taskState, undefined);
});
