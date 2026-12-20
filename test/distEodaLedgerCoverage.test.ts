import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { EodaPendingActionLedger, verifyEodaSnapshot } = require('../dist/autonomy/eodaLedger.js');

const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';
const SESSION_DIGEST = createHash('sha256').update(SESSION, 'utf8').digest('hex');
const TOPIC = 'a'.repeat(64);
const ARG = 'b'.repeat(64);
const VALUE = 'c'.repeat(64);

function fixture() {
  const graph = new EvidenceGraph({ now: () => 100 });
  const node = graph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sessionId: SESSION, surface: SURFACE, at: 100,
  });
  assert.ok(node);
  const ledger = new EodaPendingActionLedger({ sessionId: SESSION, surface: SURFACE, now: () => 100 });
  const observation = ledger.recordEvent({
    kind: 'O', time: { occurredAt: 100, availableAt: 100 }, topicDigests: [TOPIC],
    dependsOn: [], evidenceRefs: [node.id], observationDigest: 'f'.repeat(64),
  });
  assert.ok(observation);
  const pending = ledger.propose({
    action: { kind: 'click', targetDigest: 'd'.repeat(64), payloadDigest: null, surface: SURFACE, sessionDigest: SESSION_DIGEST },
    proposedAt: 100, baseObservationIds: [observation.eventId], requiredTopicDigests: [TOPIC],
    arguments: [{ nameDigest: ARG, valueDigest: VALUE, sourceObservationId: observation.eventId, status: 'bound' }],
    deadlineAt: 500, evidenceRefs: [node.id],
  });
  assert.ok(pending);
  assert.ok(ledger.fold({ evidenceGraph: graph.snapshot(), asOf: 100 }));
  const assessment = {
    assessedAt: 100, basedOnObservationIds: [observation.eventId], operation: 'valid',
    arguments: [{ nameDigest: ARG, status: 'fresh' }], evidenceRefs: [node.id],
  };
  return { ledger, pending, assessment, evidenceRefs: [node.id] };
}

test('dist EODA ledger: lifecycle is deterministic, secret-safe, verifiable, and defensive', () => {
  const { ledger, pending, assessment, evidenceRefs } = fixture();
  assert.equal(ledger.reconcile({ at: 100, assessment }).recommendation, 'keep');
  assert.ok(ledger.commit({ proposalId: pending.proposalId, at: 100, assessment, evidenceRefs }));
  assert.ok(ledger.recordReceipt({
    proposalId: pending.proposalId, time: { occurredAt: 110, availableAt: 110 },
    receiptStatus: 'received', receiptDigest: '1'.repeat(64), physicalDispatches: 1,
  }));
  const snapshot = ledger.snapshot();
  assert.equal(verifyEodaSnapshot(snapshot), true);
  assert.equal(snapshot.pending?.phase, 'receipted');
  assert.equal(snapshot.authority, 'observation-and-planning-only');
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET-SESSION|SECRET-SUBJECT|SECRET-CLAIM|SECRET-VALUE|host:0/);
  snapshot.pending!.revision = 99;
  assert.notEqual(ledger.snapshot().pending?.revision, 99);
});

test('dist EODA ledger: invalid transitions and semantic snapshot tampering fail closed', () => {
  const { ledger, pending, assessment, evidenceRefs } = fixture();
  assert.equal(ledger.update({ proposalId: pending.proposalId, at: 100, assessment, evidenceRefs }), null);
  assert.ok(ledger.commit({ proposalId: pending.proposalId, at: 100, assessment, evidenceRefs }));
  assert.equal(ledger.update({ proposalId: pending.proposalId, at: 110, assessment, evidenceRefs }), null);
  assert.ok(ledger.recordReceipt({
    proposalId: pending.proposalId, time: { occurredAt: 110, availableAt: 110 },
    receiptStatus: 'received', receiptDigest: '1'.repeat(64), physicalDispatches: 1,
  }));
  const snapshot = ledger.snapshot();
  assert.equal(verifyEodaSnapshot(snapshot), true);
  const tampered = structuredClone(snapshot);
  tampered.summary.events = 99;
  assert.equal(verifyEodaSnapshot(tampered), false);
  const eventTampered = structuredClone(snapshot);
  eventTampered.events[0].digest = '0'.repeat(64);
  assert.equal(verifyEodaSnapshot(eventTampered), false);
  assert.equal(verifyEodaSnapshot({ ...snapshot, secret: 'SECRET' }), false);
  ledger.reset();
  assert.equal(ledger.snapshot().pending, null);
});
