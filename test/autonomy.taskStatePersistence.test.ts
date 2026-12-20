import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { TaskStateStore, type TaskStateStorePort } from '../src/autonomy/taskStatePersistence.ts';
import { PilotStore } from '../src/autonomy/pilotStore.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import { saveLoopDeps as loopDeps, clickSave as click } from './lib/autonomyLoop.ts';

async function withTempDir(run: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'autonomy-task-state-store-'));
  try { await run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function savedLedger(): TaskStateLedger {
  const ledger = new TaskStateLedger({ now: () => 900 });
  ledger.begin({ spec: { goal: 'save', successCriteria: ['text:saved'] }, sessionId: 'p1', surface: 'host:0', at: 900 });
  ledger.recordStep({ action: click(), outcome: 'no_effect', at: 950, physicalDispatches: 1 });
  ledger.recordFinalState({ status: 'fail', checkpoints: [{ index: 0, kind: 'fileExists', status: 'fail', evidence: 'missing' }] });
  return ledger;
}

test('autonomy task state persistence: default off, opt-in load, and explicit injection', async () => {
  await withTempDir(dir => {
    const file = path.join(dir, 'task-state.json');
    new TaskStateStore(savedLedger(), file, { now: () => 1_000 }).save();

    const offDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
    const off = buildAutonomyStack(config({ autonomyTaskStateLedger: true, autonomyTaskStatePersistence: false }), offDeps);
    assert.equal(off.taskStateStore, undefined);

    const onDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
    const on = buildAutonomyStack(config({
      autonomyTaskStateLedger: true,
      autonomyTaskStatePersistence: true,
      autonomyTaskStatePath: file,
    }), onDeps);
    assert.ok(on.taskStateStore instanceof TaskStateStore);
    assert.equal(onDeps.taskStateStore, on.taskStateStore);
    assert.equal(on.taskState?.snapshot().sessionId, 'p1');
    assert.equal(on.taskState?.snapshot().recentActions.length, 1);

    const injected: TaskStateStorePort = { load: () => ({ ok: true, loaded: false }), save: () => ({ ok: true }) };
    const explicitDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, taskStateStore: injected };
    const explicit = buildAutonomyStack(config({
      autonomyTaskStateLedger: true,
      autonomyTaskStatePersistence: true,
      autonomyTaskStatePath: file,
    }), explicitDeps);
    assert.equal(explicit.taskStateStore, injected);
  });
});

test('autonomy task state persistence: run end saves the current ledger', async () => {
  await withTempDir(async dir => {
    const file = path.join(dir, 'task-state.json');
    const ledger = new TaskStateLedger({ now: () => 1_000 });
    const store = new TaskStateStore(ledger, file, { now: () => 1_000 });
    const result = await runAutonomousLoop(loopDeps({ taskState: ledger, taskStateStore: store, pilotId: 'p1' }));
    assert.equal(result.phase, 'aborted');
    const restored = new TaskStateLedger({ now: () => 1_000 });
    assert.deepEqual(new TaskStateStore(restored, file, { now: () => 1_000 }).load(), { ok: true, loaded: true });
    assert.equal(restored.snapshot().sessionId, 'p1');
    assert.equal(restored.snapshot().recentActions.length, 1);
    assert.equal(restored.snapshot().recentActions[0]?.physicalDispatches, 1);
  });
});

test('autonomy task state persistence: explicit resume restores history but not completion state', async () => {
  const prior = savedLedger().snapshot();
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  const result = await runAutonomousLoop(loopDeps({
    taskState: ledger,
    pilotId: 'p1',
    evidenceSurface: () => 'host:0',
  }), { initialTaskState: prior });
  assert.equal(result.phase, 'aborted');
  assert.equal(result.taskState?.sessionId, 'p1');
  assert.equal(result.taskState?.finalStatus, null);
  assert.deepEqual(result.taskState?.checkpoints, []);
  assert.equal(result.taskState?.recentActions.length, 2);
  assert.ok(result.taskState?.recentEvents.some(event => event.type === 'resume'));
});

test('autonomy task state persistence: mismatched resume identity leaves fresh state intact', async () => {
  const prior = savedLedger().snapshot();
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  const result = await runAutonomousLoop(loopDeps({
    taskState: ledger,
    pilotId: 'other-token',
    evidenceSurface: () => 'host:0',
  }), { initialTaskState: prior });
  assert.equal(result.taskState?.sessionId, 'other-token');
  assert.equal(result.taskState?.recentActions.length, 1);
  assert.equal(result.taskState?.recentEvents.some(event => event.type === 'resume'), false);
});

test('autonomy task state persistence: save failures never block the autonomous run', async () => {
  const throwing: TaskStateStorePort = {
    load: () => ({ ok: true, loaded: false }),
    save: () => { throw new Error('disk offline'); },
  };
  const result = await runAutonomousLoop(loopDeps({ taskState: new TaskStateLedger({ now: () => 1_000 }), taskStateStore: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
});

test('autonomy task state persistence: only autonomy_resume loads and binds the saved snapshot', async () => {
  const spec = { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
  const store = new PilotStore();
  const token = store.begin(spec, 1_000)!;
  const prior = new TaskStateLedger({ now: () => 900 });
  prior.begin({ spec, sessionId: token, surface: 'host:0', at: 900 });
  prior.recordStep({ action: click(), outcome: 'no_effect', at: 950, physicalDispatches: 1 });
  const priorSnapshot = prior.snapshot();
  let loads = 0;
  const taskStateStore: TaskStateStorePort = {
    load: () => { loads++; prior.importSnapshot(priorSnapshot); return { ok: true, loaded: true }; },
    save: () => ({ ok: true }),
  };
  const cfg = config({ autonomyTaskStateLedger: true, autonomyTaskStatePersistence: true, autonomyTaskStatePath: 'unused.json' });
  const deps = {
    now: () => 1_000,
    sleep: async () => {},
    taskState: prior,
    taskStateStore,
    evidenceSurface: () => 'host:0',
  };
  const firstGoal = new GoalStateMachine(spec, () => 1_000);
  firstGoal.addBlocker('stop');
  const first = JSON.parse(String(await runPilotLoop({
    toolName: 'autonomous_run', config: cfg, deps, spec, goalMachine: firstGoal, store, token,
  })));
  assert.equal(loads, 0);
  assert.equal(first.state_anchor.task_state.recentEvents.some((event: { type: string }) => event.type === 'resume'), false);

  const resumeGoal = new GoalStateMachine(spec, () => 1_000);
  resumeGoal.addBlocker('stop');
  const resumed = JSON.parse(String(await runPilotLoop({
    toolName: 'autonomy_resume', config: cfg, deps, spec, goalMachine: resumeGoal, store, token,
  })));
  assert.equal(loads, 1);
  assert.equal(resumed.state_anchor.task_state.sessionId, token);
  assert.equal(resumed.state_anchor.task_state.recentActions.length, 1);
  assert.equal(resumed.state_anchor.task_state.recentEvents.some((event: { type: string }) => event.type === 'resume'), true);
});
