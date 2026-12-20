import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { ObservationActionLedger, type ObservationActionInput } from '../src/autonomy/observationAction.ts';
import { ObservationActionEvidenceProjector } from '../src/autonomy/observationActionEvidence.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function input(kind: PolicyAction['kind'], at: number, dhash: string | null, outcome: ObservationActionInput['outcome'] = 'progress'): ObservationActionInput {
  return {
    action: { kind, target: { label: 'PRIVATE TARGET', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } } },
    outcome,
    snapshotDhash: dhash,
    at,
    physicalDispatches: kind === 'scroll' ? 1 : 0,
  };
}

function graphWithFrames(): EvidenceGraph {
  const graph = new EvidenceGraph({ now: () => 100 });
  for (const [at, frameId] of [[1, 'a'], [10, 'b'], [20, 'c']] as const) {
    graph.addNode({
      kind: 'observation',
      subject: 'snapshot:s:host:0',
      claim: `dhash:${frameId}`,
      value: { dhash: frameId },
      source: 'perception',
      sessionId: 's',
      surface: 'host:0',
      frameId,
      scope: `frame:${frameId}`,
      at,
    });
  }
  return graph;
}

function ledgerWithRecords(): ObservationActionLedger {
  const ledger = new ObservationActionLedger();
  ledger.record(input('click', 0, 'a'));
  ledger.record(input('scroll', 10, 'b'));
  ledger.record(input('inspect', 20, 'b', 'no_effect'));
  ledger.record(input('ask_vlm', 30, 'c'));
  return ledger;
}

test('observation action evidence: projects action/outcome nodes and exact frame edges', () => {
  const graph = graphWithFrames();
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledgerWithRecords().snapshot(), { sessionId: 's', surface: 'host:0', at: 30 });
  const summary = projector.summary();
  assert.equal(summary.projectedRecords, 3);
  assert.equal(summary.actionNodes, 3);
  assert.equal(summary.outcomeNodes, 3);
  assert.equal(summary.edges, 11);
  assert.match(summary.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /PRIVATE TARGET/);

  const actions = graph.query({ sessionId: 's', surface: 'host:0', kinds: ['action'], limit: 10 });
  const outcomes = graph.query({ sessionId: 's', surface: 'host:0', kinds: ['outcome'], limit: 10 });
  assert.equal(actions.length, 3);
  assert.equal(outcomes.length, 3);
  assert.deepEqual(actions.map(node => node.value.kind), ['scroll', 'inspect', 'ask_vlm']);
  assert.deepEqual(actions.map(node => node.frameId), ['b', 'b', 'c']);
  assert.equal(actions[0].value.beforeDigest, 'a');
  assert.equal(actions[0].value.afterDigest, 'b');
});

test('observation action evidence: repeated projection is idempotent', () => {
  const graph = graphWithFrames();
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  const snapshot = ledgerWithRecords().snapshot();
  projector.project(snapshot, { sessionId: 's', surface: 'host:0', at: 30 });
  const before = graph.snapshot();
  const summary = projector.summary();
  projector.project(snapshot, { sessionId: 's', surface: 'host:0', at: 30 });
  assert.deepEqual(graph.snapshot(), before);
  assert.deepEqual(projector.summary(), summary);
});

test('observation action evidence: missing frame observations omit links instead of fabricating nodes', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledgerWithRecords().snapshot(), { sessionId: 's', surface: 'host:0', at: 30 });
  const summary = projector.summary();
  assert.equal(summary.projectedRecords, 3);
  assert.equal(summary.actionNodes, 3);
  assert.equal(summary.outcomeNodes, 3);
  assert.equal(summary.edges, 5);
  assert.equal(graph.query({ kinds: ['observation'] }).length, 0);
});

test('observation action evidence: session changes reset cursors and isolate subjects', () => {
  const graph = graphWithFrames();
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  const snapshot = ledgerWithRecords().snapshot();
  projector.project(snapshot, { sessionId: 's', surface: 'host:0', at: 30 });
  projector.project(snapshot, { sessionId: 's2', surface: 'host:0', at: 30 });
  assert.equal(projector.summary().projectedRecords, 3);
  const subjects = graph.query({ kinds: ['action'], limit: 10 }).map(node => node.subject);
  assert.equal(subjects.some(subject => subject.includes(':s:')), true);
  assert.equal(subjects.some(subject => subject.includes(':s2:')), true);
});

test('observation action evidence: zoom and switch records project secret-safe domain evidence', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new ObservationActionLedger();
  ledger.record({
    action: { kind: 'zoom_inspect', payload: { x: 0.5, y: 0.5 } },
    outcome: 'no_effect', snapshotDhash: null, at: 10, physicalDispatches: 0,
    observationEvidence: { domain: 'roi', observationDigest: 'a'.repeat(64) },
  });
  ledger.record({
    action: { kind: 'switch_window', payload: { windowId: 'win32:2' } },
    outcome: 'progress', snapshotDhash: 'b'.repeat(64), at: 20, physicalDispatches: 1,
    observationEvidence: { domain: 'full-screen', beforeWindowDigest: '1'.repeat(64), afterWindowDigest: '2'.repeat(64), handoff: 'verified' },
  });
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledger.snapshot(), { sessionId: 's', surface: 'host:0', at: 20 });
  const actions = graph.query({ sessionId: 's', surface: 'host:0', kinds: ['action'], limit: 10 });
  assert.deepEqual(actions.map(node => node.value.kind), ['zoom_inspect', 'switch_window']);
  assert.deepEqual(actions[0].value.observationEvidence, { domain: 'roi', observationDigest: 'a'.repeat(64) });
  assert.deepEqual(actions[1].value.observationEvidence, {
    domain: 'full-screen', beforeWindowDigest: '1'.repeat(64), afterWindowDigest: '2'.repeat(64), handoff: 'verified',
  });
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /win32:2|PRIVATE TARGET/);
});

test('observation action evidence: malformed snapshots fail soft and reset clears summary', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new ObservationActionEvidenceProjector(graph, { now: () => 100 });
  projector.project(null as unknown as ReturnType<ObservationActionLedger['snapshot']>);
  projector.project({ ...ledgerWithRecords().snapshot(), records: [{ seq: 0 }] } as unknown as ReturnType<ObservationActionLedger['snapshot']>);
  assert.equal(projector.summary().projectedRecords, 0);
  projector.project(ledgerWithRecords().snapshot(), { sessionId: 's', surface: 'host:0', at: 30 });
  assert.equal(projector.summary().projectedRecords, 3);
  projector.reset();
  assert.equal(projector.summary().projectedRecords, 0);
  assert.equal(projector.summary().digest, new ObservationActionEvidenceProjector(graph, { now: () => 100 }).summary().digest);
});
