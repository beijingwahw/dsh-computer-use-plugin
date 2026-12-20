import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { CommitContractLedger, verifyCommitContractSnapshot } = require('../dist/autonomy/commitContracts.js');
const { CommitContractRuntime, CommitContractRejection } = require('../dist/autonomy/commitContractRuntime.js');
const { CommitContractEvidenceProjector } = require('../dist/autonomy/commitContractEvidence.js');

const SESSION = 'a'.repeat(64);
const REVISION = 'b'.repeat(64);
const NEXT_REVISION = 'c'.repeat(64);
const STATE = 'd'.repeat(64);
const NEXT_STATE = 'e'.repeat(64);

function action() {
  return {
    kind: 'click', target: { label: 'SECRET-TARGET', bbox: { x0: 1, y0: 2, x1: 3, y2: 4 }, center: { x: 2, y: 3 } },
    payload: {}, rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
}

function contract(value = action()) {
  return {
    version: 1, id: 'save-file',
    action: { kind: value.kind, targetDigest: 'f'.repeat(64), payloadDigest: null, surface: 'host:0', sessionDigest: SESSION },
    issuedAt: 100, expiresAt: 1_000, maxUses: 1, maxPhysicalDispatches: 1,
    expectedPreconditionRevision: REVISION, maxPreconditionAgeMs: 100,
    preconditions: [{ id: 'ready', channel: 'gui', kind: 'revision-equals', expectedRevision: REVISION, required: true }],
    postconditions: [{ id: 'changed', channel: 'gui', kind: 'changed', required: true }],
    readbackChannels: ['gui'], maxReadbackAgeMs: 100, evidenceRefs: [],
  };
}

function observations(revision: string, stateDigest: string) {
  return {
    sessionDigest: SESSION, surface: 'host:0', observations: [{
      channel: 'gui', surface: 'host:0', sessionDigest: SESSION, revision, stateDigest,
      observedAt: 100, available: true, evidenceRefs: [],
    }],
  };
}

test('dist commit contracts: core snapshots are deterministic, secret-safe, verifiable, and defensive', () => {
  const build = () => {
    const ledger = new CommitContractLedger({ now: () => 100 });
    const value = contract();
    assert.equal(ledger.register(value).ok, true);
    const prepared = ledger.prepare({ contractId: value.id, action: value.action, observations: observations(REVISION, STATE), now: 100 });
    assert.ok(prepared.commitId);
    assert.equal(ledger.markDispatched({ commitId: prepared.commitId, at: 100 }).ok, true);
    assert.equal(ledger.settle({
      commitId: prepared.commitId, observations: observations(NEXT_REVISION, NEXT_STATE),
      executorOutcome: 'progress', physicalDispatches: 1, now: 100,
    })?.status, 'verified');
    return ledger.snapshot();
  };
  const first = build();
  assert.ok(first);
  assert.equal(verifyCommitContractSnapshot(first), true);
  assert.deepEqual(first, build());
  assert.equal(first.authority, 'observation-and-planning-only');
  assert.doesNotMatch(JSON.stringify(first), /SECRET|host:0/);
  first.receipts[0].status = 'failed';
  assert.equal(verifyCommitContractSnapshot(first), false);
});

test('dist commit contracts: runtime adapter fails closed and never upgrades executor failure', async () => {
  const value = contract();
  const ledger = new CommitContractLedger({ now: () => 100 });
  const runtime = new CommitContractRuntime({
    ledger,
    registry: { resolve: () => value },
    observer: { observe: (input: { phase: string }) => input.phase === 'precondition' ? observations(REVISION, STATE) : observations(NEXT_REVISION, NEXT_STATE) },
    sessionDigest: SESSION,
    now: () => 100,
    snapshotDhash: () => null,
  });
  // The public action digest differs from the contract fixture, so preparation must reject.
  await assert.rejects(() => runtime.prepare(action(), 'host:0'), CommitContractRejection);
  const rejected = new CommitContractRuntime({
    ledger,
    registry: { resolve: () => null },
    observer: { observe: () => observations(REVISION, STATE) },
    sessionDigest: SESSION,
    now: () => 100,
    snapshotDhash: () => null,
  });
  assert.equal((await rejected.prepare(action(), 'host:0')).allowed, true);
  assert.equal((await rejected.settle({ outcome: 'error' }, 0)).outcome, 'error');
});

test('dist commit contracts: evidence projection is idempotent and secret-safe', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new CommitContractLedger({ now: () => 100 });
  const value = contract();
  assert.equal(ledger.register(value).ok, true);
  const prepared = ledger.prepare({ contractId: value.id, action: value.action, observations: observations(REVISION, STATE), now: 100 });
  assert.ok(prepared.commitId);
  ledger.markDispatched({ commitId: prepared.commitId, at: 100 });
  ledger.settle({
    commitId: prepared.commitId, observations: observations(NEXT_REVISION, NEXT_STATE),
    executorOutcome: 'progress', physicalDispatches: 1, now: 100,
  });
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  const projector = new CommitContractEvidenceProjector(graph, { now: () => 100 });
  projector.project(snapshot, { sessionId: 's', surface: 'host:0', at: 100 });
  assert.equal(projector.summary().projectedContracts, 1);
  assert.equal(projector.summary().boundaryNodes, 1);
  assert.equal(projector.summary().readbackNodes, 1);
  assert.equal(projector.summary().edges, 2);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT/);
  const before = graph.snapshot();
  projector.project(snapshot, { sessionId: 's', surface: 'host:0', at: 100 });
  assert.deepEqual(graph.snapshot(), before);
});
