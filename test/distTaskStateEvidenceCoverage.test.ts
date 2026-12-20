import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { TaskStateLedger } = require('../dist/autonomy/taskState.js');
const { TaskStateEvidenceProjector } = require('../dist/autonomy/taskStateEvidence.js');

function action() {
  return {
    kind: 'type',
    target: { label: 'Password', bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
    rationale: 'secret', expectedEffect: 'changed', utility: 0.5, riskTier: 'benign',
  };
}

test('dist task-state evidence: revision and action projection is idempotent and secret-safe', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new TaskStateLedger({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  const spec = { goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 };
  ledger.begin({ spec, sessionId: 'p1', surface: 'host:0', at: 100 });
  projector.project(ledger.snapshot());
  const observation = graph.addNode({
    kind: 'observation', subject: 'snapshot:p1:host:0', claim: 'frame-a', source: 'perception',
    sessionId: 'p1', surface: 'host:0', at: 105,
  });
  const finalState = graph.addNode({
    kind: 'final-state', subject: 'final-state:p1:host:0', claim: 'pass', source: 'final-state',
    sessionId: 'p1', surface: 'host:0', at: 106,
  });
  projector.project(ledger.snapshot(), { observationNodeId: observation.id, finalStateNodeId: finalState.id });
  ledger.recordStep({ action: action(), outcome: 'no_effect', at: 110, physicalDispatches: 1 });
  projector.project(ledger.snapshot());
  const before = graph.stats().nodes;
  projector.project(ledger.snapshot());
  assert.equal(graph.stats().nodes, before);
  assert.equal(graph.query({ kinds: ['action'], subjectPrefix: 'task-action:' }).length, 1);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /TOP-SECRET|APR-SECRET|payload/);
});

test('dist task-state evidence: semantic update and checkpoint links are causal', () => {
  const graph = new EvidenceGraph({ now: () => 200 });
  const ledger = new TaskStateLedger({ now: () => 200 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 200 });
  const spec = { goal: 'submit', successCriteria: ['owner:Alice', 'saved:yes'], maxSteps: 2 };
  ledger.begin({ spec, sessionId: 'p1', surface: 'host:0', at: 200 });
  ledger.recordStep({ action: action(), outcome: 'no_effect', at: 210, physicalDispatches: 1 });
  projector.project(ledger.snapshot());
  ledger.applySemanticUpdate({
    id: 'u1', source: 'teamchat', receivedAt: 220, goal: 'submit', text: 'owner changed',
    amendments: [{ index: 0, from: 'owner:Alice', to: 'owner:Bob' }], invalidate: [1],
  });
  projector.project(ledger.snapshot());
  const fact = graph.query({ kinds: ['fact'], subjectPrefix: 'task-fact:' }).at(-1);
  const event = graph.query({ kinds: ['task-state'], sources: ['system'] }).find((node: any) => node.value.type === 'semantic-update');
  assert.ok(fact);
  assert.ok(event);
  assert.ok(graph.snapshot().edges.some((edge: any) => edge.from === event.id && edge.to === fact.id && edge.relation === 'invalidates'));

  ledger.recordFinalState({ status: 'pass', checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }] });
  projector.project(ledger.snapshot());
  const checkpoint = graph.query({ kinds: ['final-state'], subjectPrefix: 'task-checkpoint:' }).at(-1);
  const criterion = graph.query({ subject: 'task-criterion:p1:host:0:0' }).at(-1);
  assert.ok(checkpoint);
  assert.ok(criterion);
  assert.ok(graph.snapshot().edges.some((edge: any) => edge.from === checkpoint.id && edge.to === criterion.id && edge.relation === 'supports'));
});

test('dist task-state evidence: malformed graphs fail soft', () => {
  const throwing = { getNode: () => { throw new Error('offline'); }, addNode: () => { throw new Error('offline'); } };
  const ledger = new TaskStateLedger({ now: () => 300 });
  ledger.begin({ spec: { goal: 'g', successCriteria: ['c'] }, at: 300 });
  assert.doesNotThrow(() => new TaskStateEvidenceProjector(throwing).project(ledger.snapshot()));
});
