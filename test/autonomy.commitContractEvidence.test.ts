import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  CommitContractEvidenceProjector,
  CommitContractLedger,
  verifyCommitContractSnapshot,
  type CommitContractInput,
  type CommitObservationSet,
} from '../src/autonomy/index.ts';

const SESSION = 'a'.repeat(64);
const SURFACE = 'host:0';
const REVISION = 'b'.repeat(64);
const NEXT_REVISION = 'c'.repeat(64);
const STATE = 'd'.repeat(64);
const NEXT_STATE = 'e'.repeat(64);
const TARGET = 'f'.repeat(64);

function contract(): CommitContractInput {
  return {
    version: 1,
    id: 'secret-contract-id',
    action: { kind: 'click', targetDigest: TARGET, payloadDigest: null, surface: SURFACE, sessionDigest: SESSION },
    issuedAt: 100,
    expiresAt: 1_000,
    maxUses: 1,
    maxPhysicalDispatches: 1,
    expectedPreconditionRevision: REVISION,
    maxPreconditionAgeMs: 100,
    preconditions: [{ id: 'ready', channel: 'gui', kind: 'revision-equals', expectedRevision: REVISION, required: true }],
    postconditions: [{ id: 'changed', channel: 'gui', kind: 'changed', required: true }],
    readbackChannels: ['gui'],
    maxReadbackAgeMs: 100,
    evidenceRefs: [],
  };
}

function observations(revision: string, stateDigest: string, evidenceRefs: string[] = []): CommitObservationSet {
  return {
    sessionDigest: SESSION,
    surface: SURFACE,
    observations: [{
      channel: 'gui', surface: SURFACE, sessionDigest: SESSION, revision, stateDigest,
      observedAt: 100, available: true, evidenceRefs,
    }],
  };
}

function verifiedSnapshot() {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new CommitContractLedger({ now: () => 100 });
  const value = contract();
  assert.equal(ledger.register(value).ok, true);
  const prepared = ledger.prepare({ contractId: value.id, action: value.action, observations: observations(REVISION, STATE), now: 100 });
  assert.ok(prepared.commitId);
  assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 100 }).ok, true);
  assert.equal(ledger.settle({
    commitId: prepared.commitId,
    observations: observations(NEXT_REVISION, NEXT_STATE),
    executorOutcome: 'progress',
    physicalDispatches: 1,
    now: 100,
  })?.status, 'verified');
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(verifyCommitContractSnapshot(snapshot), true);
  return { graph, ledger, snapshot };
}

test('commit contract evidence: projects secret-safe intent, boundary, and read-back causality idempotently', () => {
  const { graph, snapshot } = verifiedSnapshot();
  const projector = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  projector.project(snapshot, { sessionId: 's', surface: SURFACE, at: 100 });
  const summary = projector.summary();
  assert.equal(summary.projectedContracts, 1);
  assert.equal(summary.boundaryNodes, 1);
  assert.equal(summary.readbackNodes, 1);
  assert.equal(summary.edges, 2);
  assert.match(summary.digest, /^[0-9a-f]{64}$/);
  const actions = graph.query({ sessionId: 's', surface: SURFACE, kinds: ['action'] });
  const outcomes = graph.query({ sessionId: 's', surface: SURFACE, kinds: ['outcome'] });
  assert.equal(actions.length, 2);
  assert.equal(outcomes.length, 1);
  assert.equal(actions[0]?.subject.startsWith('commit-contract:'), true);
  assert.equal(outcomes[0]?.value.status, 'verified');
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /secret-contract-id|SECRET-TARGET/);
  const before = graph.snapshot();
  projector.project(snapshot, { sessionId: 's', surface: SURFACE, at: 100 });
  assert.deepEqual(graph.snapshot(), before);
  assert.deepEqual(projector.summary(), summary);
});

test('commit contract evidence: exact session/surface evidence references support read-back only', () => {
  const { graph, ledger, snapshot } = verifiedSnapshot();
  const matching = graph.addNode({
    kind: 'observation', subject: 'snapshot:s:host:0', claim: 'matching', value: {},
    source: 'perception', sessionId: 's', surface: SURFACE, at: 1,
  });
  const wrongSession = graph.addNode({
    kind: 'observation', subject: 'snapshot:other:host:0', claim: 'wrong session', value: {},
    source: 'perception', sessionId: 'other', surface: SURFACE, at: 1,
  });
  const wrongSurface = graph.addNode({
    kind: 'observation', subject: 'snapshot:s:host:1', claim: 'wrong surface', value: {},
    source: 'perception', sessionId: 's', surface: 'host:1', at: 1,
  });
  assert.ok(matching && wrongSession && wrongSurface);
  const value = contract();
  value.evidenceRefs = [matching.id, wrongSession.id, wrongSurface.id];
  const second = new CommitContractLedger({ now: () => 100 });
  assert.equal(second.register(value).ok, true);
  const prepared = second.prepare({ contractId: value.id, action: value.action, observations: observations(REVISION, STATE), now: 100 });
  assert.ok(prepared.commitId);
  second.markDispatched({ commitId: prepared.commitId, at: 100 });
  second.settle({
    commitId: prepared.commitId,
    observations: observations(NEXT_REVISION, NEXT_STATE, [matching.id, wrongSession.id, wrongSurface.id]),
    executorOutcome: 'progress', physicalDispatches: 1, now: 100,
  });
  const projector = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  projector.project(second.snapshot(), { sessionId: 's', surface: SURFACE, at: 100 });
  assert.equal(projector.summary().edges, 3);
  const readback = graph.query({ sessionId: 's', surface: SURFACE, kinds: ['outcome'] })[0];
  assert.ok(readback);
  const supported = graph.snapshot().edges.filter(edge => edge.from === readback.id && edge.relation === 'supports');
  assert.deepEqual(supported.map(edge => edge.to), [matching.id]);
  assert.equal(ledger.summary()?.verified, 1);
  assert.equal(snapshot.receipts.length, 1);
});

test('commit contract evidence: malformed snapshots, context changes, updates, and reset stay fail-soft', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new CommitContractLedger({ now: () => 100 });
  const value = contract();
  assert.equal(ledger.register(value).ok, true);
  const prepared = ledger.prepare({ contractId: value.id, action: value.action, observations: observations(REVISION, STATE), now: 100 });
  assert.ok(prepared.commitId);
  assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 100 }).ok, true);
  const dispatched = ledger.snapshot();
  assert.ok(dispatched);
  const projector = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  projector.project(null);
  projector.project({ ...dispatched, digest: '0'.repeat(64) });
  assert.equal(projector.summary().projectedContracts, 0);
  projector.project(dispatched, { sessionId: 's', surface: SURFACE, at: 100 });
  const firstNodes = graph.query({ sessionId: 's', surface: SURFACE }).length;
  projector.project(dispatched, { sessionId: 'other', surface: SURFACE, at: 100 });
  assert.equal(graph.query({ sessionId: 'other', surface: SURFACE }).length, firstNodes);
  assert.equal(ledger.settle({
    commitId: prepared.commitId,
    observations: observations(NEXT_REVISION, NEXT_STATE),
    executorOutcome: 'progress', physicalDispatches: 1, now: 100,
  })?.status, 'verified');
  const settled = ledger.snapshot();
  assert.ok(settled);
  projector.project(settled, { sessionId: 'other', surface: SURFACE, at: 100 });
  assert.equal(projector.summary().projectedContracts, 1);
  assert.equal(projector.summary().boundaryNodes, 2);
  assert.equal(projector.summary().readbackNodes, 1);
  const oldBoundary = graph.query({ sessionId: 'other', surface: SURFACE, kinds: ['action'] })
    .find(node => node.subject.includes(':boundary:') && node.status === 'superseded');
  assert.ok(oldBoundary);
  projector.reset();
  assert.equal(projector.summary().projectedContracts, 0);
  assert.equal(projector.summary().edges, 0);
});
