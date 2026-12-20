import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { canonicalJson } = require('../dist/dialects/canonical.js');
const { DecisionStateLedger, verifyDecisionStateSnapshot } = require('../dist/autonomy/decisionState.js');
const { DecisionStateRuntime, DecisionStateRejection } = require('../dist/autonomy/decisionStateRuntime.js');

const SESSION = 'dist-runtime-session';
const SURFACE = 'dist-runtime-surface';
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
      version: 1, defaultDecision: 'allow', constraints: [], compositionRules: [], cumulativeLimits: [],
      requireTrustedProvenance: true, requireIrreversibilityReview: false, maxEvidenceAgeMs: 100, maxPendingDecisionMs: 100,
    },
  };
  const action = {
    kind: 'click',
    target: { label: 'SECRET-TARGET', bbox: { x0: 1, y0: 2, x1: 3, y2: 4 }, center: { x: 2, y: 3 } },
    payload: {}, rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
  const profile = {
    action: {
      kind: 'click',
      targetDigest: createHash('sha256').update(canonicalJson({
        label: action.target.label, bbox: action.target.bbox, center: action.target.center,
      }), 'utf8').digest('hex'),
      payloadDigest: createHash('sha256').update(canonicalJson(action.payload), 'utf8').digest('hex'),
      surface: SURFACE,
      sessionDigest: SESSION_DIGEST,
    },
    effects: [{ resourceId: 'resource-a', kind: 'modify', magnitude: 1, external: false, reversible: true, expectedScopeRevision: REVISION }],
    evidenceRefs: [], expiresAt: 1_000,
  };
  return { evidenceGraph, state, action, profile };
}

function runtimeFor(overrides: Record<string, unknown> = {}) {
  const value = fixture();
  const ledger = new DecisionStateLedger({ now: () => 100 });
  const runtime = new DecisionStateRuntime({
    ledger,
    source: { snapshot: () => value.state },
    registry: { resolve: () => value.profile },
    evidenceGraph: value.evidenceGraph,
    sessionId: SESSION,
    now: () => 100,
    snapshotDhash: () => null,
    ...overrides,
  });
  return { ...value, ledger, runtime };
}

test('dist decision runtime: allow records real dispatch and produces a verifiable secret-safe snapshot', async () => {
  const { action, ledger, runtime } = runtimeFor();
  const verdict = await runtime.prepare(action, SURFACE);
  assert.equal(verdict.status, 'allow');
  runtime.markDispatchAttempted();
  runtime.markDispatched();
  const out = await runtime.settle({ outcome: 'progress' }, 1);
  assert.equal(out.outcome, 'progress');
  assert.equal(out.physicalDispatches, 1);
  assert.equal(out.decisionEvidence?.status, 'allow');
  const snapshot = ledger.snapshot();
  assert.ok(snapshot);
  assert.equal(snapshot.recentReceipts[0]?.lifecycle, 'dispatched');
  assert.equal(verifyDecisionStateSnapshot(snapshot), true);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET|dist-runtime-session|dist-runtime-surface|resource-a|fact-a/);
});

test('dist decision runtime: deny, missing source, abort, and unknown dispatch fail closed', async () => {
  const denied = runtimeFor();
  denied.state.policy.defaultDecision = 'deny';
  await assert.rejects(() => denied.runtime.prepare(denied.action, SURFACE), DecisionStateRejection);

  const missing = runtimeFor({ source: undefined });
  await assert.rejects(() => missing.runtime.prepare(missing.action, SURFACE), /state-unavailable/);

  const aborted = runtimeFor();
  await aborted.runtime.prepare(aborted.action, SURFACE);
  const abortOut = await aborted.runtime.settle({ outcome: 'no_effect' }, 0);
  assert.equal(abortOut.outcome, 'no_effect');
  assert.equal(aborted.ledger.snapshot()?.recentReceipts[0]?.lifecycle, 'aborted');

  const unknown = runtimeFor();
  await unknown.runtime.prepare(unknown.action, SURFACE);
  unknown.runtime.markDispatchAttempted();
  const unknownOut = await unknown.runtime.settle({ outcome: 'error' }, 0);
  assert.equal(unknownOut.outcome, 'error');
  assert.equal(unknown.ledger.snapshot()?.recentReceipts[0]?.lifecycle, 'dispatch-unknown');
});
