import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { TaskStateLedger } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import { GoalStateMachine } from '../src/autonomy/goalState.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(): PolicyAction {
  return {
    kind: 'type',
    target: { label: 'Password', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    payload: { text: 'TOP-SECRET-VALUE', approval_token: 'APR-SECRET-TOKEN' },
    rationale: 'secret', expectedEffect: 'changed', utility: 0.5, riskTier: 'benign',
  };
}

function ledger(): TaskStateLedger {
  return new TaskStateLedger({ now: () => 100 });
}

test('task-state evidence: revisions, actions, and idempotent projection stay secret-safe', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const state = ledger();
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  const spec = { goal: 'submit report', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 4 };
  state.begin({ spec, sessionId: 'pilot-a', surface: 'win32:1', at: 100 });
  projector.project(state.snapshot());
  assert.equal(graph.query({ kinds: ['task-state'], subjectPrefix: 'task-state:' }).length, 1);
  assert.equal(graph.query({ kinds: ['fact'], subjectPrefix: 'task-criterion:' }).length, 2);

  state.recordStep({ action: action(), outcome: 'no_effect', at: 110, physicalDispatches: 1 });
  projector.project(state.snapshot());
  const actions = graph.query({ kinds: ['action'], subjectPrefix: 'task-action:' });
  assert.equal(actions.length, 1);
  assert.equal(actions[0]?.value.targetLabel, 'Password');
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /TOP-SECRET-VALUE|APR-SECRET-TOKEN|payload/);
  const roots = graph.query({ kinds: ['task-state'], subjectPrefix: 'task-state:' });
  assert.equal(roots.length, 2);
  assert.equal(roots[0]?.status, 'superseded');

  const before = graph.stats().nodes;
  projector.project(state.snapshot());
  assert.equal(graph.stats().nodes, before);
});

test('task-state evidence: semantic amendments invalidate derived facts with a causal event edge', () => {
  const graph = new EvidenceGraph({ now: () => 200 });
  const state = ledger();
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 200 });
  const spec = { goal: 'submit report', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 4 };
  state.begin({ spec, sessionId: 'pilot-a', surface: 'win32:1', at: 200 });
  state.recordStep({ action: action(), outcome: 'no_effect', at: 210, physicalDispatches: 1 });
  projector.project(state.snapshot());
  state.applySemanticUpdate({
    id: 'u1', source: 'teamchat', receivedAt: 220, goal: 'submit report', text: 'owner changed',
    amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }], invalidate: [1],
  });
  projector.project(state.snapshot());

  const criteria = graph.query({ subject: 'task-criterion:pilot-a:win32:1:0', includeExpired: true });
  assert.equal(criteria.length, 2);
  assert.equal(criteria[0]?.status, 'superseded');
  assert.equal(criteria[1]?.value.text, 'owner:Bob');
  const facts = graph.query({ kinds: ['fact'], subjectPrefix: 'task-fact:' });
  assert.equal(facts.at(-1)?.value.status, 'stale');
  const event = graph.query({ kinds: ['task-state'], sources: ['system'] }).find(node => node.value.type === 'semantic-update');
  assert.ok(event);
  assert.ok(graph.snapshot().edges.some(edge => edge.from === event.id && edge.to === facts.at(-1)?.id && edge.relation === 'invalidates'));
});

test('task-state evidence: final-state checkpoints support or contradict the current criterion node', () => {
  const graph = new EvidenceGraph({ now: () => 300 });
  const state = ledger();
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 300 });
  const spec = { goal: 'save', successCriteria: ['file:saved'], maxSteps: 2 };
  const goal = new GoalStateMachine(spec, () => 300);
  state.begin({ spec, sessionId: 'pilot-a', surface: 'host:0', at: 300 });
  goal.recordCriterion(0, 'met');
  state.sync({ spec, progress: goal.progress, specRevision: 'revision:0', at: 310 });
  projector.project(state.snapshot());
  state.recordFinalState({
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
    partialScore: { passed: 1, total: 1, score: 1 },
  });
  projector.project(state.snapshot());
  const checkpoint = graph.query({ kinds: ['final-state'], subjectPrefix: 'task-checkpoint:' }).at(-1);
  const criterion = graph.query({ subject: 'task-criterion:pilot-a:host:0:0' }).at(-1);
  assert.ok(checkpoint);
  assert.ok(criterion);
  assert.ok(graph.snapshot().edges.some(edge => edge.from === checkpoint.id && edge.to === criterion.id && edge.relation === 'supports'));
});

test('task-state evidence: explicit context links and entity recovery preserve causal history', () => {
  const graph = new EvidenceGraph({ now: () => 450 });
  const state = ledger();
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 450 });
  const spec = { goal: 'save', successCriteria: ['file:saved'], maxSteps: 2 };
  state.begin({ spec, sessionId: 'pilot-a', surface: 'host:0', at: 450 });
  projector.project(state.snapshot());
  const observation = graph.addNode({
    kind: 'observation', subject: 'snapshot:pilot-a:host:0', claim: 'frame-a', source: 'perception',
    sessionId: 'pilot-a', surface: 'host:0', at: 460,
  })!;
  const finalState = graph.addNode({
    kind: 'final-state', subject: 'final-state:pilot-a:host:0', claim: 'pass', source: 'final-state',
    sessionId: 'pilot-a', surface: 'host:0', at: 470,
  })!;
  projector.project(state.snapshot(), { observationNodeId: observation.id, finalStateNodeId: finalState.id });
  const root = graph.query({ kinds: ['task-state'], subjectPrefix: 'task-state:' }).at(-1)!;
  assert.ok(graph.snapshot().edges.some(edge => edge.from === root.id && edge.to === observation.id && edge.relation === 'derived-from'));
  assert.ok(graph.snapshot().edges.some(edge => edge.from === root.id && edge.to === finalState.id && edge.relation === 'derived-from'));

  state.recordStep({ action: action(), outcome: 'no_effect', at: 480, physicalDispatches: 1 });
  projector.project(state.snapshot());
  const stale = state.snapshot();
  stale.facts[0]!.status = 'stale';
  projector.project(stale);
  const recovered = state.snapshot();
  recovered.facts[0]!.status = 'active';
  projector.project(recovered);
  const superseded = state.snapshot();
  superseded.facts[0]!.status = 'superseded';
  projector.project(superseded);
  assert.ok(graph.snapshot().edges.some(edge => edge.reason === 'task state entity recovered'));
  assert.ok(graph.snapshot().edges.some(edge => edge.reason === 'task state entity superseded'));
});

test('task-state evidence: session isolation, capacity eviction, and graph failures are fail-soft', () => {
  const graph = new EvidenceGraph({ now: () => 400, maxNodes: 2, maxEdges: 2 });
  const state = ledger();
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 400 });
  state.begin({ spec: { goal: 'a', successCriteria: ['c'] }, sessionId: 'pilot-a', surface: 'host:0', at: 400 });
  projector.project(state.snapshot());
  projector.project(state.snapshot());
  assert.ok(graph.stats().nodes <= 2);

  state.begin({ spec: { goal: 'b', successCriteria: ['d'] }, sessionId: 'pilot-b', surface: 'host:0', at: 500 });
  projector.project(state.snapshot());
  assert.ok(graph.query({ sessionId: 'pilot-b', kinds: ['task-state'] }).length >= 1);

  const throwing = { getNode: () => { throw new Error('offline'); }, addNode: () => { throw new Error('offline'); } } as unknown as EvidenceGraph;
  assert.doesNotThrow(() => new TaskStateEvidenceProjector(throwing).project(state.snapshot()));
});
