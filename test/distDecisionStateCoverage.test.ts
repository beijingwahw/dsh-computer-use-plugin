import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { DecisionStateLedger, verifyDecisionStateSnapshot } = require('../dist/autonomy/decisionState.js');

const SESSION = 'dist-session';
const SURFACE = 'dist-surface';
const SESSION_DIGEST = createHash('sha256').update(SESSION, 'utf8').digest('hex');
const REVISION = 'a'.repeat(64);

function fixture() {
  const evidenceGraph = new EvidenceGraph({ now: () => 100 });
  evidenceGraph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sessionId: SESSION, surface: SURFACE, at: 100,
  });
  const state = {
    sessionId: SESSION,
    surface: SURFACE,
    resources: [{
      id: 'resource-a', kind: 'document', sensitivity: 'internal',
      scope: { allowedEffects: ['modify'], maxSensitivity: 'internal', maxMagnitude: 2, allowExternal: false, expiresAt: null, revision: REVISION },
      provenanceFactIds: ['fact-a'], status: 'active', at: 100,
    }],
    facts: [{
      id: 'fact-a', resourceIds: ['resource-a'], predicate: 'state', valueDigest: 'b'.repeat(64), sensitivity: 'internal',
      trust: 'trusted', observedAt: 100, expiresAt: null, evidenceRefs: ['ev:1'], status: 'active',
    }],
    policy: {
      version: 1, defaultDecision: 'allow', constraints: [], compositionRules: [], cumulativeLimits: [] as Array<Record<string, unknown>>,
      requireTrustedProvenance: true, requireIrreversibilityReview: false, maxEvidenceAgeMs: 100, maxPendingDecisionMs: 100,
    },
  };
  const action = { kind: 'click', targetDigest: 'c'.repeat(64), payloadDigest: null, surface: SURFACE, sessionDigest: SESSION_DIGEST };
  const profile = {
    action,
    effects: [{ resourceId: 'resource-a', kind: 'modify', magnitude: 1, external: false, reversible: true, expectedScopeRevision: REVISION }],
    evidenceRefs: [], expiresAt: 1_000,
  };
  return { evidenceGraph, state, candidate: { action, profile, now: 100 } };
}

test('dist decision state: deterministic, secret-safe, verifiable, and defensive snapshots', () => {
  const { evidenceGraph, state, candidate } = fixture();
  const build = () => {
    const ledger = new DecisionStateLedger({ now: () => 100 });
    assert.ok(ledger.fold({ state, evidenceGraph: evidenceGraph.snapshot(), asOf: 100 }));
    const verdict = ledger.evaluate(candidate);
    assert.equal(verdict.status, 'allow');
    assert.equal(ledger.recordDispatched({ decisionId: verdict.decisionId, physicalDispatches: 1, at: 100 })?.lifecycle, 'dispatched');
    return ledger.snapshot();
  };
  const first = build();
  assert.ok(first);
  assert.equal(verifyDecisionStateSnapshot(first), true);
  assert.deepEqual(first, build());
  assert.equal(first.authority, 'observation-and-enforcement-only');
  assert.doesNotMatch(JSON.stringify(first), /SECRET|dist-session|dist-surface|resource-a|fact-a/);
  first.resources[0].idDigest = '0'.repeat(64);
  assert.notEqual(build().resources[0].idDigest, '0'.repeat(64));
});

test('dist decision state: fail-closed provenance, cumulative unknown dispatch, and tamper detection', () => {
  const { evidenceGraph, state, candidate } = fixture();
  const ledger = new DecisionStateLedger({ now: () => 100 });
  const noProvenance = structuredClone(state);
  noProvenance.resources[0].provenanceFactIds = [];
  assert.ok(ledger.fold({ state: noProvenance, evidenceGraph: evidenceGraph.snapshot(), asOf: 100 }));
  assert.equal(ledger.evaluate(candidate).reasonCodes[0], 'provenance-untrusted');

  const cumulative = structuredClone(state);
  cumulative.policy.cumulativeLimits = [{
    id: 'budget', resourceIds: ['resource-a'], maxMagnitude: 1, windowMs: 100,
    decision: 'deny', reasonCode: 'cumulative-limit',
  }];
  assert.ok(ledger.fold({ state: cumulative, evidenceGraph: evidenceGraph.snapshot(), asOf: 100 }));
  const allowed = ledger.evaluate(candidate);
  assert.equal(allowed.status, 'allow');
  ledger.recordDispatched({ decisionId: allowed.decisionId, physicalDispatches: null, at: 100 });
  assert.equal(ledger.evaluate({ ...candidate, now: 150 }).reasonCodes[0], 'cumulative-limit');
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(verifyDecisionStateSnapshot(snapshot), true);
  const beforeTamper = structuredClone(snapshot);
  snapshot.recentReceipts[0].lifecycle = 'aborted';
  assert.equal(verifyDecisionStateSnapshot(snapshot), false);
  assert.equal(ledger.fold({ state: { ...state, sessionId: '' }, evidenceGraph: evidenceGraph.snapshot(), asOf: 100 }), null);
  const afterRejectedFold = ledger.snapshot();
  assert.ok(afterRejectedFold);
  assert.equal(afterRejectedFold.stateDigest, beforeTamper.stateDigest);
  assert.deepEqual(afterRejectedFold.resources, beforeTamper.resources);
  assert.deepEqual(afterRejectedFold.facts, beforeTamper.facts);
  assert.deepEqual(afterRejectedFold.policy, beforeTamper.policy);
  assert.equal(afterRejectedFold.stats.folds, beforeTamper.stats.folds);
  assert.equal(afterRejectedFold.diagnostics.length, beforeTamper.diagnostics.length + 1);
  ledger.reset();
  assert.equal(ledger.snapshot(), null);
});
