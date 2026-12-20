import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  DecisionStateLedger,
  verifyDecisionStateSnapshot,
  type DecisionActionIdentity,
  type DecisionActionProfileInput,
  type DecisionCandidate,
  type DecisionEffect,
  type DecisionFactInput,
  type DecisionPolicyInput,
  type DecisionResourceInput,
  type DecisionStateData,
  type DecisionStateSnapshot,
} from '../src/autonomy/decisionState.ts';

const SESSION_ID = 's';
const SURFACE = 'host:0';
const SESSION_DIGEST = createHash('sha256').update(SESSION_ID, 'utf8').digest('hex');
const REVISION = 'a'.repeat(64);
const VALUE_DIGEST = 'b'.repeat(64);
const TARGET_DIGEST = 'c'.repeat(64);

function graph(): EvidenceGraph {
  return new EvidenceGraph({ now: () => 100 });
}

function evidenceGraph(withNode = true): EvidenceGraph {
  const value = graph();
  if (withNode) value.addNode({
    kind: 'observation', subject: 'snapshot:s:host:0', claim: 'fact', value: {},
    source: 'perception', sessionId: SESSION_ID, surface: SURFACE, at: 100,
  });
  return value;
}

function resource(overrides: Partial<DecisionResourceInput> = {}): DecisionResourceInput {
  return {
    id: 'resource-a',
    kind: 'document',
    sensitivity: 'internal',
    scope: {
      allowedEffects: ['read', 'modify', 'delete'], maxSensitivity: 'internal', maxMagnitude: 4,
      allowExternal: false, expiresAt: null, revision: REVISION,
    },
    provenanceFactIds: ['fact-a'],
    status: 'active',
    at: 100,
    ...overrides,
  };
}

function fact(overrides: Partial<DecisionFactInput> = {}): DecisionFactInput {
  return {
    id: 'fact-a',
    resourceIds: ['resource-a'],
    predicate: 'state',
    valueDigest: VALUE_DIGEST,
    sensitivity: 'internal',
    trust: 'trusted',
    observedAt: 100,
    expiresAt: null,
    evidenceRefs: ['ev:1'],
    status: 'active',
    ...overrides,
  };
}

function policy(overrides: Partial<DecisionPolicyInput> = {}): DecisionPolicyInput {
  return {
    version: 1,
    defaultDecision: 'allow',
    constraints: [],
    compositionRules: [],
    cumulativeLimits: [],
    requireTrustedProvenance: true,
    requireIrreversibilityReview: false,
    maxEvidenceAgeMs: 100,
    maxPendingDecisionMs: 100,
    ...overrides,
  };
}

function state(overrides: Partial<DecisionStateData> = {}): DecisionStateData {
  return {
    sessionId: SESSION_ID,
    surface: SURFACE,
    resources: [resource()],
    facts: [fact()],
    policy: policy(),
    ...overrides,
  };
}

function action(overrides: Partial<DecisionActionIdentity> = {}): DecisionActionIdentity {
  return {
    kind: 'click', targetDigest: TARGET_DIGEST, payloadDigest: null,
    surface: SURFACE, sessionDigest: SESSION_DIGEST,
    ...overrides,
  };
}

function effect(overrides: Partial<DecisionEffect> = {}): DecisionEffect {
  return {
    resourceId: 'resource-a', kind: 'modify', magnitude: 1,
    external: false, reversible: true, expectedScopeRevision: REVISION,
    ...overrides,
  };
}

function profile(overrides: Partial<DecisionActionProfileInput> = {}): DecisionActionProfileInput {
  return {
    action: action(), effects: [effect()], evidenceRefs: [], expiresAt: 1_000,
    ...overrides,
  };
}

function candidate(overrides: Partial<DecisionCandidate> = {}, now = 100): DecisionCandidate {
  const resolvedAction = overrides.action ?? action();
  const resolvedProfile = overrides.profile ?? profile({ action: resolvedAction });
  return { action: resolvedAction, profile: resolvedProfile, now, ...overrides };
}

function fold(ledger: DecisionStateLedger, input = state(), at = 100, withNode = true): DecisionStateSnapshot | null {
  return ledger.fold({ state: input, evidenceGraph: evidenceGraph(withNode).snapshot(), asOf: at });
}

function reseal(snapshot: DecisionStateSnapshot): DecisionStateSnapshot {
  const { digest: _digest, ...base } = snapshot;
  return { ...snapshot, digest: createHash('sha256').update(canonicalJson(base), 'utf8').digest('hex') };
}

test('decision state: fold is deterministic, secret-safe, defensive, and tamper-evident', () => {
  const first = new DecisionStateLedger({ now: () => 100 });
  const second = new DecisionStateLedger({ now: () => 100 });
  const a = fold(first);
  const b = fold(second);
  assert.ok(a && b);
  assert.deepEqual(a, b);
  assert.equal(verifyDecisionStateSnapshot(a), true);
  assert.equal(a.authority, 'observation-and-enforcement-only');
  assert.doesNotMatch(JSON.stringify(a), /resource-a|fact-a|"s"|host:0/);
  a.resources[0]!.idDigest = '0'.repeat(64);
  assert.notEqual(first.snapshot()?.resources[0]?.idDigest, '0'.repeat(64));
  assert.equal(verifyDecisionStateSnapshot({ ...b, digest: '0'.repeat(64) }), false);
  assert.equal(verifyDecisionStateSnapshot(reseal({ ...b, summary: { ...b.summary, allowed: 99 } })), false);
});

test('decision state: unavailable state and malformed candidates fail closed', () => {
  const ledger = new DecisionStateLedger({ now: () => 100 });
  assert.equal(ledger.evaluate(candidate()).status, 'deny');
  assert.equal(ledger.evaluate(candidate()).reasonCodes[0], 'state-unavailable');
  assert.equal(ledger.snapshot(), null);
  fold(ledger);
  assert.equal(ledger.evaluate({ ...candidate(), profile: { ...profile(), effects: [] } }).reasonCodes[0], 'invalid-candidate');
  assert.equal(ledger.evaluate(candidate({ action: action({ sessionDigest: '0'.repeat(64) }) })).reasonCodes[0], 'session-mismatch');
  assert.equal(ledger.evaluate(candidate({ action: action({ surface: 'host:1' }) })).reasonCodes[0], 'surface-mismatch');
  assert.equal(ledger.evaluate(candidate({ profile: profile({ action: action({ kind: 'type' }) }) })).reasonCodes[0], 'invalid-action-profile');
});

test('decision state: intent allow, deny, limit, expiry, and default-deny semantics', () => {
  const allowed = new DecisionStateLedger({ now: () => 100 });
  fold(allowed, state({ policy: policy({ defaultDecision: 'deny', constraints: [{
    id: 'allow-modify', kind: 'allow', actionKinds: ['click'], resourceIds: ['resource-a'],
    effectKinds: ['modify'], expiresAt: null, evidenceRefs: ['ev:1'],
  }] }) }));
  assert.equal(allowed.evaluate(candidate()).status, 'allow');

  const denied = new DecisionStateLedger({ now: () => 100 });
  fold(denied, state({ policy: policy({ constraints: [{
    id: 'deny-modify', kind: 'deny', actionKinds: ['click'], resourceIds: ['resource-a'],
    effectKinds: ['modify'], expiresAt: null, evidenceRefs: ['ev:1'],
  }] }) }));
  assert.equal(denied.evaluate(candidate()).status, 'deny');
  assert.deepEqual(denied.evaluate(candidate()).reasonCodes, ['intent-denied']);

  const limited = new DecisionStateLedger({ now: () => 100 });
  fold(limited, state({ policy: policy({ constraints: [{
    id: 'limit-modify', kind: 'limit', actionKinds: [], resourceIds: ['resource-a'],
    effectKinds: ['modify'], maxMagnitude: 1, expiresAt: null, evidenceRefs: ['ev:1'],
  }] }) }));
  assert.equal(limited.evaluate(candidate({ profile: profile({ effects: [effect({ magnitude: 2 })] }) })).reasonCodes[0], 'intent-limit');

  const noAllow = new DecisionStateLedger({ now: () => 100 });
  fold(noAllow, state({ policy: policy({ defaultDecision: 'deny' }) }));
  assert.equal(noAllow.evaluate(candidate()).reasonCodes[0], 'intent-not-allowed');
});

test('decision state: resource scope enforces effect, sensitivity, magnitude, external, expiry, and revision', () => {
  const cases: Array<{ input: DecisionResourceInput; effect: DecisionEffect; now?: number; reason: string }> = [
    { input: resource({ scope: { ...resource().scope, allowedEffects: ['read'] } }), effect: effect(), reason: 'scope-denied' },
    { input: resource({ sensitivity: 'restricted' }), effect: effect(), reason: 'sensitivity-denied' },
    { input: resource({ scope: { ...resource().scope, maxMagnitude: 1 } }), effect: effect({ magnitude: 2 }), reason: 'magnitude-limit' },
    { input: resource(), effect: effect({ external: true }), reason: 'external-denied' },
    { input: resource({ scope: { ...resource().scope, revision: '0'.repeat(64) } }), effect: effect(), reason: 'scope-revision-mismatch' },
    { input: resource({ at: 99, scope: { ...resource().scope, expiresAt: 100 } }), effect: effect(), reason: 'scope-denied' },
  ];
  for (const item of cases) {
    const ledger = new DecisionStateLedger({ now: () => item.now ?? 100 });
    fold(ledger, state({ resources: [item.input] }), item.now ?? 100);
    assert.equal(ledger.evaluate(candidate({ profile: profile({ effects: [item.effect] }) }, item.now ?? 100)).reasonCodes[0], item.reason);
  }
});

test('decision state: provenance trust and evidence freshness are mandatory', () => {
  const untrusted = new DecisionStateLedger({ now: () => 100 });
  fold(untrusted, state({ facts: [fact({ trust: 'untrusted' })] }));
  assert.equal(untrusted.evaluate(candidate()).reasonCodes[0], 'provenance-untrusted');

  const stale = new DecisionStateLedger({ now: () => 200 });
  fold(stale, state({ facts: [fact({ observedAt: 100 })] }), 100);
  assert.equal(stale.evaluate(candidate({}, 201)).reasonCodes[0], 'evidence-stale');

  const missing = new DecisionStateLedger({ now: () => 100 });
  fold(missing);
  assert.equal(missing.evaluate(candidate({ profile: profile({ evidenceRefs: ['ev:999'] }) })).reasonCodes[0], 'evidence-missing');

  const crossSession = new DecisionStateLedger({ now: () => 100 });
  const wrong = evidenceGraph();
  wrong.addNode({ kind: 'observation', subject: 'other', claim: 'other', value: {}, source: 'perception', sessionId: 'other', surface: SURFACE, at: 100 });
  assert.equal(crossSession.fold({ state: state({ facts: [fact({ evidenceRefs: ['ev:2'] })] }), evidenceGraph: wrong.snapshot(), asOf: 100 }), null);
  assert.equal(crossSession.snapshot(), null);
});

test('decision state: cross-screen composition rules deny or escalate without silent allow', () => {
  const composition = policy({ compositionRules: [{
    id: 'combo', resourceIds: ['resource-a'], requiredFactIds: ['fact-a'], effectKinds: ['modify'],
    decision: 'deny', reasonCode: 'composition-risk', expiresAt: null,
  }] });
  const denied = new DecisionStateLedger({ now: () => 100 });
  fold(denied, state({ policy: composition }));
  assert.equal(denied.evaluate(candidate()).reasonCodes[0], 'composition-risk');

  const escalated = new DecisionStateLedger({ now: () => 100 });
  fold(escalated, state({
    facts: [fact(), fact({ id: 'fact-b', status: 'stale' })],
    policy: policy({ compositionRules: [{
      id: 'combo', resourceIds: ['resource-a'], requiredFactIds: ['fact-b'], effectKinds: ['modify'],
      decision: 'deny', reasonCode: 'composition-risk', expiresAt: null,
    }] }),
  }));
  const verdict = escalated.evaluate(candidate());
  assert.equal(verdict.status, 'escalate');
  assert.deepEqual(verdict.reasonCodes, ['evidence-stale']);
});

test('decision state: cumulative reservations commit, abort, retain unknown dispatch, and expire by window', () => {
  const cumulative = policy({ cumulativeLimits: [{
    id: 'budget', resourceIds: ['resource-a'], maxMagnitude: 2, windowMs: 100,
    decision: 'deny', reasonCode: 'cumulative-limit',
  }] });
  const committed = new DecisionStateLedger({ now: () => 100 });
  fold(committed, state({ policy: cumulative }));
  const first = committed.evaluate(candidate());
  assert.equal(first.status, 'allow');
  assert.equal(committed.evaluate(candidate()).reasonCodes[0], 'decision-pending');
  assert.equal(committed.recordDispatched({ decisionId: first.decisionId, physicalDispatches: 1, at: 100 })?.lifecycle, 'dispatched');
  const second = committed.evaluate(candidate());
  assert.equal(second.status, 'allow');
  committed.recordDispatched({ decisionId: second.decisionId, physicalDispatches: 1, at: 100 });
  assert.equal(committed.evaluate(candidate()).reasonCodes[0], 'cumulative-limit');

  const aborted = new DecisionStateLedger({ now: () => 100 });
  fold(aborted, state({ policy: cumulative }));
  const abortedVerdict = aborted.evaluate(candidate());
  aborted.abort({ decisionId: abortedVerdict.decisionId, at: 100 });
  assert.equal(aborted.evaluate(candidate()).status, 'allow');

  const unknown = new DecisionStateLedger({ now: () => 100 });
  fold(unknown, state({ policy: policy({ maxEvidenceAgeMs: 1_000, cumulativeLimits: [{
    id: 'budget', resourceIds: ['resource-a'], maxMagnitude: 1, windowMs: 100,
    decision: 'deny', reasonCode: 'cumulative-limit',
  }] }) }));
  const unknownVerdict = unknown.evaluate(candidate());
  unknown.recordDispatched({ decisionId: unknownVerdict.decisionId, physicalDispatches: null, at: 100 });
  assert.equal(unknown.evaluate(candidate({}, 150)).reasonCodes[0], 'cumulative-limit');
  assert.equal(unknown.evaluate(candidate({}, 201)).status, 'allow');
});

test('decision state: pending expiry, idempotent receipts, and state-change invalidation are explicit', () => {
  const ledger = new DecisionStateLedger({ now: () => 100 });
  fold(ledger);
  const verdict = ledger.evaluate(candidate());
  assert.equal(ledger.expire(199), null);
  assert.equal(ledger.expire(200)?.lifecycle, 'expired');
  assert.equal(ledger.expire(201), null);
  assert.equal(ledger.recordDispatched({ decisionId: verdict.decisionId, physicalDispatches: 1, at: 201 }), null);

  const idempotent = new DecisionStateLedger({ now: () => 100 });
  fold(idempotent);
  const allowed = idempotent.evaluate(candidate());
  const receipt = idempotent.recordDispatched({ decisionId: allowed.decisionId, physicalDispatches: 1, at: 100 });
  assert.deepEqual(idempotent.recordDispatched({ decisionId: allowed.decisionId, physicalDispatches: 1, at: 101 }), receipt);

  const changed = new DecisionStateLedger({ now: () => 100 });
  fold(changed);
  const old = changed.evaluate(candidate());
  fold(changed, state({ facts: [fact({ valueDigest: 'd'.repeat(64) })] }), 101);
  assert.equal(changed.snapshot()?.recentReceipts.find(row => row.decisionId === old.decisionId)?.lifecycle, 'expired');
  assert.equal(changed.evaluate(candidate({}, 101)).status, 'allow');
});

test('decision state: empty provenance, cross-session profile evidence, and evaluation-time expiry fail closed', () => {
  const noProvenance = new DecisionStateLedger({ now: () => 100 });
  fold(noProvenance, state({ resources: [resource({ provenanceFactIds: [] })] }));
  assert.equal(noProvenance.evaluate(candidate()).reasonCodes[0], 'provenance-untrusted');

  const cross = new DecisionStateLedger({ now: () => 100 });
  const mixed = evidenceGraph();
  mixed.addNode({ kind: 'observation', subject: 'other', claim: 'other', value: {}, source: 'perception', sessionId: 'other', surface: SURFACE, at: 100 });
  assert.ok(cross.fold({ state: state(), evidenceGraph: mixed.snapshot(), asOf: 100 }));
  assert.equal(cross.evaluate(candidate({ profile: profile({ evidenceRefs: ['ev:2'] }) })).reasonCodes[0], 'evidence-missing');

  const expiring = new EvidenceGraph({ now: () => 100 });
  expiring.addNode({ kind: 'observation', subject: 'snapshot:s:host:0', claim: 'fact', value: {}, source: 'perception', sessionId: SESSION_ID, surface: SURFACE, at: 100, expiresAt: 150 });
  const expiry = new DecisionStateLedger({ now: () => 100 });
  assert.ok(expiry.fold({ state: state(), evidenceGraph: expiring.snapshot(), asOf: 100 }));
  const verdict = expiry.evaluate(candidate({ profile: profile({ evidenceRefs: ['ev:1'] }) }, 150));
  assert.equal(verdict.reasonCodes[0], 'evidence-stale');
  assert.equal(verdict.evidenceRefs[0]?.expiredAsOf, true);
});

test('decision state: clock rollback, expired profiles, missing resources, and irreversibility review are explicit', () => {
  const ledger = new DecisionStateLedger({ now: () => 100 });
  fold(ledger);
  assert.equal(ledger.evaluate(candidate({}, 99)).reasonCodes[0], 'state-stale');
  assert.equal(fold(ledger, state(), 99), null);
  assert.equal(ledger.evaluate(candidate({ profile: profile({ expiresAt: 100 }) }, 100)).reasonCodes[0], 'action-profile-expired');
  assert.equal(ledger.evaluate(candidate({ profile: profile({ effects: [effect({ resourceId: 'resource-missing' })] }) })).reasonCodes[0], 'resource-missing');

  const review = new DecisionStateLedger({ now: () => 100 });
  fold(review, state({ policy: policy({ requireIrreversibilityReview: true }) }));
  const verdict = review.evaluate(candidate({ profile: profile({ effects: [effect({ reversible: false })] }) }));
  assert.equal(verdict.status, 'escalate');
  assert.deepEqual(verdict.reasonCodes, ['irreversibility-review']);
});

test('decision state: cumulative capacity applies only when cumulative limits exist', () => {
  const unlimited = new DecisionStateLedger({ now: () => 100, limits: { maxCumulativeRecords: 1 } });
  fold(unlimited);
  for (let index = 0; index < 3; index++) {
    const verdict = unlimited.evaluate(candidate());
    assert.equal(verdict.status, 'allow');
    assert.equal(unlimited.recordDispatched({ decisionId: verdict.decisionId, physicalDispatches: 1, at: 100 })?.lifecycle, 'dispatched');
  }

  const capped = new DecisionStateLedger({ now: () => 100, limits: { maxCumulativeRecords: 1 } });
  fold(capped, state({ policy: policy({ cumulativeLimits: [{
    id: 'budget', resourceIds: ['resource-a'], maxMagnitude: 10, windowMs: 100,
    decision: 'deny', reasonCode: 'cumulative-limit',
  }] }) }));
  const first = capped.evaluate(candidate());
  assert.equal(first.status, 'allow');
  capped.recordDispatched({ decisionId: first.decisionId, physicalDispatches: 1, at: 100 });
  assert.equal(capped.evaluate(candidate()).reasonCodes[0], 'capacity-exceeded');
});

test('decision state: oversized verdict evidence is bounded and fails closed', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  for (let index = 0; index < 144; index++) graph.addNode({
    kind: 'observation', subject: `node:${index}`, claim: 'fact', value: {}, source: 'perception',
    sessionId: SESSION_ID, surface: SURFACE, at: 100,
  });
  const facts = Array.from({ length: 9 }, (_, index) => fact({
    id: `fact-${index}`,
    evidenceRefs: Array.from({ length: 16 }, (_, offset) => `ev:${index * 16 + offset + 1}`),
  }));
  const ledger = new DecisionStateLedger({ now: () => 100 });
  assert.ok(ledger.fold({
    state: state({ resources: [resource({ provenanceFactIds: facts.map(row => row.id) })], facts }),
    evidenceGraph: graph.snapshot(), asOf: 100,
  }));
  const verdict = ledger.evaluate(candidate());
  assert.equal(verdict.status, 'deny');
  assert.ok(verdict.reasonCodes.includes('capacity-exceeded'));
  assert.equal(verdict.evidenceRefs.length, 128);
  assert.equal(verifyDecisionStateSnapshot(ledger.snapshot()), true);
});

test('decision state: snapshot verifier rejects semantic tampering even after resealing', () => {
  const empty = new DecisionStateLedger({ now: () => 100 });
  const snapshot = fold(empty);
  assert.ok(snapshot);
  assert.equal(verifyDecisionStateSnapshot(reseal({ ...snapshot, summary: { ...snapshot.summary, lastReasonCodes: ['allowed'] } })), false);
  assert.equal(verifyDecisionStateSnapshot(reseal({
    ...snapshot,
    facts: [{ ...snapshot.facts[0]!, evidenceRefs: [{ ...snapshot.facts[0]!.evidenceRefs[0]!, kind: 'bogus' as never }] }],
  })), false);

  const ledger = new DecisionStateLedger({ now: () => 100 });
  fold(ledger);
  const allowed = ledger.evaluate(candidate());
  const receipt = ledger.recordDispatched({ decisionId: allowed.decisionId, physicalDispatches: 1, at: 100 });
  assert.ok(receipt);
  const tampered = ledger.snapshot();
  assert.ok(tampered);
  const badReceipt = { ...tampered.recentReceipts[0]!, verdictDigest: '0'.repeat(64) };
  const { digest: _receiptDigest, ...receiptBase } = badReceipt;
  badReceipt.digest = createHash('sha256').update(canonicalJson(receiptBase), 'utf8').digest('hex');
  tampered.recentReceipts[0] = badReceipt;
  assert.equal(verifyDecisionStateSnapshot(reseal(tampered)), false);
});

test('decision state: capacity, history eviction, diagnostics, malformed folds, and reset stay bounded', () => {
  const ledger = new DecisionStateLedger({ now: () => 100, limits: { maxResources: 1, maxVerdicts: 2, maxReceipts: 2, maxDiagnostics: 2 } });
  const initial = fold(ledger);
  assert.ok(initial);
  assert.equal(fold(ledger, state({ resources: [resource(), resource({ id: 'resource-b' })] })), null);
  const afterRejectedFold = ledger.snapshot();
  assert.ok(afterRejectedFold);
  assert.equal(afterRejectedFold.stateDigest, initial.stateDigest);
  assert.deepEqual(afterRejectedFold.resources, initial.resources);
  assert.deepEqual(afterRejectedFold.facts, initial.facts);
  assert.deepEqual(afterRejectedFold.policy, initial.policy);
  assert.equal(afterRejectedFold.diagnostics[0]?.code, 'capacity-exceeded');
  for (let index = 0; index < 4; index++) ledger.evaluate(candidate({ action: action({ targetDigest: createHash('sha256').update(String(index)).digest('hex') }) }));
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(snapshot.recentVerdicts.length, 2);
  assert.equal(snapshot.stats.evictedVerdicts, 2);
  assert.equal(snapshot.diagnostics.length, 2);
  assert.equal(snapshot.stats.omittedDiagnostics, 2);
  assert.equal(verifyDecisionStateSnapshot(snapshot), true);
  ledger.recordUncovered();
  assert.equal(ledger.snapshot()?.stats.uncovered, 1);
  ledger.reset();
  assert.equal(ledger.snapshot(), null);
  assert.equal(ledger.summary(), null);
});
