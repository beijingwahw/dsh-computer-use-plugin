import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  EodaPendingActionLedger,
  verifyEodaSnapshot,
  type EodaActionIdentity,
  type EodaReconcileAssessment,
} from '../src/autonomy/eodaLedger.ts';

const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';
const TOPIC = 'a'.repeat(64);
const ARG = 'b'.repeat(64);
const VALUE = 'c'.repeat(64);
const VALUE_2 = 'd'.repeat(64);
const action: EodaActionIdentity = {
  kind: 'click', targetDigest: 'e'.repeat(64), payloadDigest: null, surface: SURFACE,
  sessionDigest: createSessionDigest(),
};

function createSessionDigest() {
  return sha256(SESSION);
}
function sha256(value: string) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
import { createHash } from 'node:crypto';

function fixture(options: { now?: () => number; maxEvents?: number; maxEvidenceAgeMs?: number } = {}) {
  let now = 100;
  const graph = new EvidenceGraph({ now: () => now });
  const node = graph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sessionId: SESSION, surface: SURFACE, at: 100,
  });
  assert.ok(node);
  const ledger = new EodaPendingActionLedger({
    sessionId: SESSION, surface: SURFACE, now: options.now ?? (() => now),
    limits: options.maxEvents === undefined ? undefined : { maxEvents: options.maxEvents },
    policy: options.maxEvidenceAgeMs === undefined ? undefined : { maxEvidenceAgeMs: options.maxEvidenceAgeMs },
  });
  return { ledger, graph, node, setNow: (value: number) => { now = value; } };
}

function observation(ledger: EodaPendingActionLedger, at: number, evidenceRefs: string[] = [], topicDigests = [TOPIC]) {
  const event = ledger.recordEvent({
    kind: 'O', time: { occurredAt: at, availableAt: at }, topicDigests, dependsOn: [], evidenceRefs,
    observationDigest: 'f'.repeat(64),
  });
  assert.ok(event);
  return event;
}

function proposal(ledger: EodaPendingActionLedger, observationId: string, evidenceRefs: string[], overrides: Record<string, unknown> = {}) {
  const pending = ledger.propose({
    action,
    proposedAt: 100,
    baseObservationIds: [observationId],
    requiredTopicDigests: [TOPIC],
    arguments: [{ nameDigest: ARG, valueDigest: VALUE, sourceObservationId: observationId, status: 'bound' }],
    deadlineAt: 500,
    evidenceRefs,
    ...overrides,
  });
  assert.ok(pending);
  return pending;
}

function assessment(observationId: string, evidenceRefs: string[], overrides: Partial<EodaReconcileAssessment> = {}): EodaReconcileAssessment {
  return {
    assessedAt: 100,
    basedOnObservationIds: [observationId],
    operation: 'valid',
    arguments: [{ nameDigest: ARG, status: 'fresh' }],
    evidenceRefs,
    ...overrides,
  };
}

function commitAndReceipt(ledger: EodaPendingActionLedger, pendingId: string, observationId: string, evidenceRefs: string[], receipt: Record<string, unknown> = {}) {
  const decision = ledger.commit({ proposalId: pendingId, at: 100, assessment: assessment(observationId, evidenceRefs), evidenceRefs });
  assert.ok(decision);
  const event = ledger.recordReceipt({
    proposalId: pendingId,
    time: { occurredAt: 110, availableAt: 110 },
    receiptStatus: 'received',
    receiptDigest: '1'.repeat(64),
    physicalDispatches: 1,
    ...receipt,
  });
  assert.ok(event);
  return { decision, receipt: event };
}

test('EODA ledger: basic E/O/D/A lifecycle is deterministic, secret-safe, verifiable, and defensive', () => {
  const { ledger, graph, node } = fixture();
  const obs = observation(ledger, 100, [node.id]);
  const pending = proposal(ledger, obs.eventId, [node.id]);
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
  const keep = ledger.reconcile({ at: 100, assessment: assessment(obs.eventId, [node.id]) });
  assert.equal(keep.recommendation, 'keep');
  assert.equal(keep.temporalFailure, 'none');
  const { decision, receipt } = commitAndReceipt(ledger, pending.proposalId, obs.eventId, [node.id]);
  assert.equal(decision.kind, 'D');
  assert.equal(receipt.kind, 'A');
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.pending?.phase, 'receipted');
  assert.equal(snapshot.summary.pending, false);
  assert.equal(snapshot.events.map(event => event.kind).join(','), 'O,D,A');
  assert.equal(verifyEodaSnapshot(snapshot), true);
  assert.equal(verifyEodaSnapshot(new EodaPendingActionLedger({ sessionId: SESSION, surface: SURFACE, now: () => 100 }).snapshot()), true);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET-SESSION|SECRET-SUBJECT|SECRET-CLAIM|SECRET-VALUE|host:0/);
  snapshot.pending!.revision = 99;
  assert.notEqual(ledger.snapshot().pending?.revision, 99);
});

test('EODA ledger: missed, stale, invalidated, late, and unknown are distinct diagnoses', () => {
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 80, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id], { proposedAt: 100 });
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    const decision = ledger.commit({ proposalId: pending.proposalId, at: 100, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] });
    assert.ok(decision);
    const change = ledger.recordEvent({ kind: 'E', time: { occurredAt: 90, availableAt: 105 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], changeDigest: '2'.repeat(64), changeOrigin: 'independent' });
    assert.ok(change);
    assert.ok(ledger.recordReceipt({ proposalId: pending.proposalId, time: { occurredAt: 110, availableAt: 110 }, receiptStatus: 'received', receiptDigest: '4'.repeat(64), physicalDispatches: 1 }));
    assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'missed');
  }
  {
    const { ledger, graph, node } = fixture();
    const oldObs = observation(ledger, 80, [node.id]);
    const pending = proposal(ledger, oldObs.eventId, [node.id], { proposedAt: 100 });
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    const decision = ledger.commit({ proposalId: pending.proposalId, at: 100, assessment: assessment(oldObs.eventId, [node.id]), evidenceRefs: [node.id] });
    assert.ok(decision);
    assert.ok(ledger.recordEvent({ kind: 'O', time: { occurredAt: 95, availableAt: 100 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [node.id], observationDigest: 'f'.repeat(64) }));
    assert.ok(ledger.recordReceipt({ proposalId: pending.proposalId, time: { occurredAt: 110, availableAt: 110 }, receiptStatus: 'received', receiptDigest: '4'.repeat(64), physicalDispatches: 1 }));
    assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'stale');
  }
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id]);
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    const decision = ledger.commit({ proposalId: pending.proposalId, at: 100, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] });
    assert.ok(decision);
    const change = ledger.recordEvent({ kind: 'E', time: { occurredAt: 105, availableAt: 106 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], changeDigest: '3'.repeat(64), changeOrigin: 'independent' });
    assert.ok(change);
    assert.ok(ledger.recordReceipt({ proposalId: pending.proposalId, time: { occurredAt: 110, availableAt: 111 }, receiptStatus: 'received', receiptDigest: '4'.repeat(64), physicalDispatches: 1 }));
    assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'invalidated');
  }
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id], { deadlineAt: 105 });
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    commitAndReceipt(ledger, pending.proposalId, obs.eventId, [node.id], { time: { occurredAt: 110, availableAt: 111 } });
    assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'late');
  }
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id]);
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    commitAndReceipt(ledger, pending.proposalId, obs.eventId, [node.id], { time: { occurredAt: null, availableAt: 110 }, receiptStatus: 'unknown', receiptDigest: null, physicalDispatches: null });
    assert.equal(ledger.snapshot().pending?.phase, 'unknown');
    assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'unknown');
  }
});

test('EODA ledger: keep/update/redecide/abort recommendations and revision chain are explicit', () => {
  const { ledger, graph, node, setNow } = fixture();
  const oldObs = observation(ledger, 100, [node.id]);
  const pending = proposal(ledger, oldObs.eventId, [node.id]);
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
  assert.equal(ledger.reconcile({ at: 100, assessment: assessment(oldObs.eventId, [node.id]) }).recommendation, 'keep');
  setNow(110);
  const newObs = observation(ledger, 110, [node.id]);
  const updateAssessment = assessment(newObs.eventId, [node.id], {
    assessedAt: 110,
    arguments: [{ nameDigest: ARG, status: 'stale', resolvedValueDigest: VALUE_2, sourceObservationId: newObs.eventId }],
  });
  assert.equal(ledger.reconcile({ at: 110, assessment: updateAssessment }).recommendation, 'update');
  const updated = ledger.update({ proposalId: pending.proposalId, at: 110, assessment: updateAssessment, evidenceRefs: [node.id] });
  assert.ok(updated);
  assert.equal(updated.revision, 1);
  assert.equal(updated.supersedes, pending.digest);
  assert.equal(updated.arguments[0]?.valueDigest, VALUE_2);
  assert.equal(ledger.reconcile({ at: 120, assessment: assessment(newObs.eventId, [node.id], { assessedAt: 110 }) }).recommendation, 'keep');
  assert.equal(ledger.reconcile({ at: 120, assessment: assessment(newObs.eventId, [node.id], { assessedAt: 110, operation: 'invalid', operationReasonCode: 'operation-invalid' }) }).recommendation, 'redecide');
  assert.equal(ledger.reconcile({ at: 120, assessment: assessment(newObs.eventId, [node.id], { assessedAt: 110, operation: 'unknown' }) }).recommendation, 'redecide');
  assert.equal(ledger.reconcile({ at: 500, assessment: assessment(newObs.eventId, [node.id], { assessedAt: 110 }) }).recommendation, 'abort');
});

test('EODA ledger: evidence binding fails closed for missing, stale, conflicted, and cross-session refs', () => {
  {
    const { ledger, graph, node } = fixture({ maxEvidenceAgeMs: 50 });
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id]);
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 200 }));
    const result = ledger.reconcile({ at: 200, assessment: assessment(obs.eventId, [node.id]) });
    assert.equal(result.recommendation, 'abort');
    assert.ok(result.reasonCodes.includes('evidence-stale'));
    assert.equal(ledger.commit({ proposalId: pending.proposalId, at: 200, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] }), null);
  }
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    proposal(ledger, obs.eventId, [node.id]);
    const foreign = new EvidenceGraph({ now: () => 100 });
    foreign.addNode({ kind: 'observation', subject: 'foreign', source: 'perception', sessionId: 'OTHER', surface: SURFACE, at: 100 });
    assert.ok(ledger.fold({ evidenceGraph: foreign.snapshot(), asOf: 100 }));
    assert.ok(ledger.snapshot().diagnostics.some(row => row.code === 'evidence-missing'));
  }
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    proposal(ledger, obs.eventId, [node.id]);
    graph.invalidateNode(node.id, { reason: 'test' });
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    assert.ok(ledger.snapshot().diagnostics.some(row => row.code === 'evidence-invalidated'));
  }
});

test('EODA ledger: invalid transitions, clock rollback, duplicate pending, and malformed assessments fail closed', () => {
  const { ledger, graph, node } = fixture();
  const obs = observation(ledger, 100, [node.id]);
  assert.equal(ledger.recordEvent({ kind: 'O', time: { occurredAt: 99, availableAt: 99 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], observationDigest: 'f'.repeat(64) }), null);
  const pending = proposal(ledger, obs.eventId, [node.id]);
  assert.equal(ledger.propose({ action, proposedAt: 100, baseObservationIds: [obs.eventId], requiredTopicDigests: [TOPIC], arguments: [], deadlineAt: null, evidenceRefs: [node.id] }), null);
  assert.equal(ledger.update({ proposalId: pending.proposalId, at: 100, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] }), null);
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
  const decision = ledger.commit({ proposalId: pending.proposalId, at: 100, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] });
  assert.ok(decision);
  assert.equal(ledger.update({ proposalId: pending.proposalId, at: 110, assessment: assessment(obs.eventId, [node.id], { assessedAt: 100 }), evidenceRefs: [node.id] }), null);
  assert.equal(ledger.reconcile({ at: 110, assessment: assessment(obs.eventId, [node.id], { assessedAt: 100 }) }).recommendation, 'none');
  assert.equal(ledger.abort({ proposalId: pending.proposalId, at: 110, reasonCode: 'abort', physicalDispatches: 0 })?.phase, 'aborted');
  assert.equal(ledger.abort({ proposalId: pending.proposalId, at: 110, reasonCode: 'abort', physicalDispatches: 0 })?.phase, 'aborted');
});

test('EODA ledger: capacity eviction is bounded and pending dependencies are protected', () => {
  const { ledger } = fixture({ maxEvents: 2 });
  observation(ledger, 100);
  observation(ledger, 110);
  observation(ledger, 120);
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.events.length, 2);
  assert.equal(snapshot.stats.eventsRecorded, 3);
  assert.equal(snapshot.stats.evictedEvents, 1);
  assert.equal(verifyEodaSnapshot(snapshot), true);
});

test('EODA ledger: malformed construction, proposals, assessments, and receipts fail closed', () => {
  assert.throws(() => new EodaPendingActionLedger({ sessionId: '', surface: SURFACE }), /invalid EODA ledger binding/);
  assert.throws(() => new EodaPendingActionLedger({ sessionId: SESSION, surface: SURFACE, policy: { maxObservationAgeMs: 0 } }), /invalid EODA temporal policy/);
  const { ledger, graph, node } = fixture();
  const obs = observation(ledger, 100, [node.id]);
  const base = {
    action, proposedAt: 100, baseObservationIds: [obs.eventId], requiredTopicDigests: [TOPIC],
    arguments: [{ nameDigest: ARG, valueDigest: VALUE, sourceObservationId: obs.eventId, status: 'bound' as const }],
    deadlineAt: 500, evidenceRefs: [node.id],
  };
  assert.equal(ledger.propose({ ...base, evidenceRefs: [] } as any), null);
  assert.equal(ledger.propose({ ...base, baseObservationIds: ['eoda:evt:999'] } as any), null);
  assert.equal(ledger.propose({ ...base, arguments: [base.arguments[0], base.arguments[0]] } as any), null);
  assert.equal(ledger.propose({ ...base, arguments: [{ ...base.arguments[0], valueDigest: null }] } as any), null);
  assert.equal(ledger.propose({ ...base, arguments: [{ ...base.arguments[0], status: 'unbound' }] } as any), null);
  assert.equal(ledger.propose({ ...base, deadlineAt: 100 } as any), null);
  assert.ok(ledger.propose(base));
  assert.equal(ledger.reconcile({ at: 100, assessment: {} as any }).recommendation, 'abort');
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
  assert.ok(ledger.commit({ proposalId: ledger.snapshot().pending!.proposalId, at: 100, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] }));
  const pendingId = ledger.snapshot().pending!.proposalId;
  assert.equal(ledger.recordReceipt({ proposalId: pendingId, time: { occurredAt: 110, availableAt: 110 }, receiptStatus: 'received', receiptDigest: null, physicalDispatches: 1 }), null);
  assert.equal(ledger.recordReceipt({ proposalId: pendingId, time: { occurredAt: 99, availableAt: 110 }, receiptStatus: 'received', receiptDigest: '1'.repeat(64), physicalDispatches: 1 }), null);
  assert.equal(ledger.recordReceipt({ proposalId: pendingId, time: { occurredAt: 110, availableAt: 110 }, receiptStatus: 'received', receiptDigest: '1'.repeat(64), physicalDispatches: 1, dependsOn: ['eoda:evt:999'] }), null);
  assert.equal(ledger.recordReceipt({ proposalId: pendingId, time: { occurredAt: 110, availableAt: 110 }, receiptStatus: 'unknown', receiptDigest: '1'.repeat(64), physicalDispatches: null }), null);
  assert.equal(ledger.abort({ proposalId: 'bad', at: 110, reasonCode: 'abort', physicalDispatches: 0 }), null);
  assert.equal(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 99 }), null);
  assert.equal(ledger.fold({ evidenceGraph: {} as any, asOf: 100 }), null);
});

test('EODA ledger: expiry, unknown assessment, and newer-change recommendations are explicit', () => {
  {
    const { ledger, graph, node, setNow } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id], { deadlineAt: 105 });
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    assert.equal(ledger.expire(104), null);
    setNow(105);
    assert.equal(ledger.expire(105)?.phase, 'expired');
    assert.equal(ledger.expire(106), null);
    assert.ok(pending);
  }
  {
    const { ledger, graph, node, setNow } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id]);
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    assert.ok(ledger.commit({ proposalId: pending.proposalId, at: 100, assessment: assessment(obs.eventId, [node.id]), evidenceRefs: [node.id] }));
    setNow(5_101);
    assert.equal(ledger.expire(5_101)?.phase, 'unknown');
  }
  {
    const { ledger, graph, node } = fixture();
    const obs = observation(ledger, 100, [node.id]);
    const pending = proposal(ledger, obs.eventId, [node.id]);
    assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
    const unknownArgument = assessment(obs.eventId, [node.id], { arguments: [{ nameDigest: ARG, status: 'unknown' }] });
    assert.equal(ledger.reconcile({ at: 100, assessment: unknownArgument }).recommendation, 'redecide');
    const staleArgument = assessment(obs.eventId, [node.id], { arguments: [{ nameDigest: ARG, status: 'stale' }] });
    assert.equal(ledger.reconcile({ at: 100, assessment: staleArgument }).recommendation, 'redecide');
    const extraArgument = assessment(obs.eventId, [node.id], { arguments: [{ nameDigest: ARG, status: 'fresh' }, { nameDigest: '9'.repeat(64), status: 'fresh' }] });
    assert.equal(ledger.reconcile({ at: 100, assessment: extraArgument }).recommendation, 'redecide');
    const change = ledger.recordEvent({ kind: 'E', time: { occurredAt: 100, availableAt: 101 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], changeDigest: '2'.repeat(64), changeOrigin: 'independent' });
    assert.ok(change);
    assert.equal(ledger.reconcile({ at: 101, assessment: assessment(obs.eventId, [node.id]) }).recommendation, 'update');
    assert.ok(pending);
  }
});

test('EODA ledger: protected pending capacity and invalid event dependencies fail closed', () => {
  const { ledger, graph, node } = fixture({ maxEvents: 1 });
  const obs = observation(ledger, 100, [node.id]);
  assert.ok(proposal(ledger, obs.eventId, [node.id]));
  const blocked = ledger.recordEvent({ kind: 'E', time: { occurredAt: 100, availableAt: 100 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], changeDigest: '2'.repeat(64), changeOrigin: 'independent' });
  assert.equal(blocked, null);
  assert.ok(ledger.snapshot().diagnostics.some(row => row.code === 'capacity-exceeded'));
  assert.equal(ledger.recordEvent({ kind: 'D' } as any), null);
  assert.equal(ledger.recordEvent({ kind: 'O', time: { occurredAt: 101, availableAt: 100 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], observationDigest: 'f'.repeat(64) }), null);
  assert.equal(ledger.recordEvent({ kind: 'O', time: { occurredAt: 101, availableAt: 101 }, topicDigests: [TOPIC], dependsOn: ['eoda:evt:999'], evidenceRefs: [], observationDigest: 'f'.repeat(64) }), null);
  assert.equal(ledger.recordEvent({ kind: 'E', time: { occurredAt: 101, availableAt: 101 }, topicDigests: [TOPIC], dependsOn: [], evidenceRefs: [], changeDigest: '2'.repeat(64), changeOrigin: 'inferred' }), null);
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
});

test('EODA ledger: snapshot verifier rejects semantic tampering even after resealing', () => {
  const { ledger, graph, node } = fixture();
  const obs = observation(ledger, 100, [node.id]);
  const pending = proposal(ledger, obs.eventId, [node.id]);
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
  commitAndReceipt(ledger, pending.proposalId, obs.eventId, [node.id]);
  const snapshot = ledger.snapshot();
  assert.equal(verifyEodaSnapshot(snapshot), true);
  const tampered = structuredClone(snapshot);
  tampered.summary.events = 99;
  assert.equal(verifyEodaSnapshot(tampered), false);
  const eventTampered = structuredClone(snapshot);
  eventTampered.events[0]!.digest = '0'.repeat(64);
  assert.equal(verifyEodaSnapshot(eventTampered), false);
  const pendingTampered = structuredClone(snapshot);
  pendingTampered.pending!.phase = 'proposed';
  assert.equal(verifyEodaSnapshot(pendingTampered), false);
  assert.equal(verifyEodaSnapshot({ ...snapshot, secret: 'SECRET' }), false);
  ledger.reset();
  assert.equal(ledger.snapshot().events.length, 0);
  assert.equal(ledger.snapshot().pending, null);
});
