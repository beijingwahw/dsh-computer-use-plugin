import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autonomyConfig as config } from './lib/autonomyConfig.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  buildAutonomyStack,
  GoalStateMachine,
  runAutonomousLoop,
  type RuntimeDeps,
} from '../src/autonomy/index.ts';
import { TaskStateLedger, type TaskStateLedgerPort } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector, type TaskStateEvidenceProjectorPort } from '../src/autonomy/taskStateEvidence.ts';
import { saveLoopDeps as loopDeps } from './lib/autonomyLoop.ts';

test('autonomy task-state evidence: default off, dependency gating, construction, and explicit injection', () => {
  const offDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const off = buildAutonomyStack(config({ autonomyTaskStateEvidence: false }), offDeps);
  assert.equal(off.taskStateEvidence, undefined);

  const missingDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const missing = buildAutonomyStack(config({
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: true,
    autonomyTaskStateEvidence: true,
  }), missingDeps);
  // Ledger and graph are constructed before the projector, so all three share one stack.
  assert.ok(missing.taskStateEvidence instanceof TaskStateEvidenceProjector);
  assert.equal(missingDeps.taskStateEvidence, missing.taskStateEvidence);

  const noGraph: RuntimeDeps = { now: () => 1_000, sleep: async () => {} };
  const noGraphStack = buildAutonomyStack(config({
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: false,
    autonomyTaskStateEvidence: true,
  }), noGraph);
  assert.equal(noGraphStack.taskStateEvidence, undefined);

  const graph = new EvidenceGraph({ now: () => 1_000 });
  const injected = new TaskStateEvidenceProjector(graph, { now: () => 1_000 });
  const explicitDeps: RuntimeDeps = { now: () => 1_000, sleep: async () => {}, taskStateEvidence: injected };
  const explicit = buildAutonomyStack(config({
    autonomyTaskStateLedger: true,
    autonomyEvidenceGraph: true,
    autonomyTaskStateEvidence: true,
  }), explicitDeps);
  assert.equal(explicit.taskStateEvidence, injected);
});

test('autonomy task-state evidence: the loop projects revisions, actions, and semantic invalidations', async () => {
  const graph = new EvidenceGraph({ now: () => 1_000 });
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 1_000 });
  const result = await runAutonomousLoop(loopDeps({
    goal: new GoalStateMachine({ goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 1 }, () => 1_000),
    taskState: ledger,
    evidenceGraph: graph,
    taskStateEvidence: projector,
    semanticUpdates: {
      drain: async () => [{
        id: 'u1', source: 'teamchat', receivedAt: 1_000, goal: 'submit', text: 'owner changed to Bob',
        amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }], invalidate: [1],
      }],
      acknowledge: async () => {},
    },
  }));
  assert.equal(result.phase, 'aborted');
  assert.ok(graph.query({ kinds: ['task-state'], subjectPrefix: 'task-state:' }).length >= 1);
  assert.equal(graph.query({ kinds: ['action'], subjectPrefix: 'task-action:' }).length, 1);
  const criterion = graph.query({ subject: 'task-criterion:_anon:main:0' }).at(-1);
  assert.equal(criterion?.value.text, 'owner:Bob');
  assert.ok(graph.query({ kinds: ['task-state'], sources: ['system'] }).some(node => node.value.type === 'semantic-update'));
});

test('autonomy task-state evidence: projector failures never block the autonomous run', async () => {
  const throwing = {
    reset: () => { throw new Error('offline'); },
    project: () => { throw new Error('offline'); },
  } as TaskStateEvidenceProjectorPort;
  const ledger = new TaskStateLedger({ now: () => 1_000 });
  const result = await runAutonomousLoop(loopDeps({ taskState: ledger, taskStateEvidence: throwing }));
  assert.equal(result.phase, 'aborted');
  assert.equal(result.steps, 1);
});
