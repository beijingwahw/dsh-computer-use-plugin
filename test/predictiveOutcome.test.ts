import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PredictiveOutcomeLedger, derivePredictiveCalibrationFeedback, projectPredictiveOutcomeArm, type PredictiveOutcomeSummary } from '../src/autonomy/predictiveOutcome.ts';
import { recordPredictiveOutcomeEvidence } from '../src/autonomy/evidenceGraphAdapters.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import type { PredictivePlannerResult } from '../src/autonomy/predictivePlanner.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const C = 'c'.repeat(16);

function click(label: string): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 10, y0: 20, x1: 90, y1: 60 }, center: { x: 50, y: 40 } },
    rationale: `click ${label}`,
    expectedEffect: `${label} activated`,
    utility: 0.8,
    riskTier: 'benign',
  };
}

function plan(chosen: PolicyAction, modelBacked = true, toType = B): PredictivePlannerResult {
  return {
    chosen,
    chosenSignature: `sig:${chosen.target?.label ?? 'none'}`,
    ranked: [],
    path: [{
      action: chosen,
      signature: `sig:${chosen.target?.label ?? 'none'}`,
      fromType: A,
      toType,
      probability: 0.8,
      utility: 0.7,
      modelEvidence: 4,
      conflicts: 0,
      modelBacked,
      baseUtility: 0.7,
      modelAdjustment: 0,
      evidenceAdjustment: 0,
      conflictPenalty: 0,
      reason: 'test transition',
    }],
    score: 0.7,
    reason: 'test plan',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 0, exhausted: false },
  };
}

function arm(ledger: PredictiveOutcomeLedger, overrides: Record<string, unknown> = {}) {
  return ledger.arm({
    actionSignature: 'secret-target-label',
    sourceType: A,
    expectedType: B,
    probability: 0.8,
    modelEvidence: 4,
    conflicts: 0,
    physicalDispatches: 1,
    sessionId: 'session-secret',
    surface: 'host:0',
    at: 100,
    ...overrides,
  });
}

test('predictive outcome: empty summary is deterministic and secret-safe', () => {
  const ledger = new PredictiveOutcomeLedger({ now: () => 100 });
  const left = ledger.summary();
  const right = ledger.summary();
  assert.deepEqual(left, right);
  assert.equal(left.secretSafe, true);
  assert.equal(left.totalRecords, 0);
  assert.equal(left.observed, 0);
  assert.equal(left.matchRate, null);
  assert.equal(left.meanBrierScore, null);
  assert.equal(left.bins.length, 5);
  assert.ok(!JSON.stringify(left).includes('secret-target-label'));
  assert.ok(!JSON.stringify(left).includes('session-secret'));
});

function calibrationSummary(overrides: Partial<PredictiveOutcomeSummary> = {}): PredictiveOutcomeSummary {
  return {
    version: 1,
    secretSafe: true,
    totalRecords: 0,
    pending: 0,
    evictedRecords: 0,
    byStatus: { pending: 0, matched: 0, mismatched: 0, 'not-dispatched': 0, unobserved: 0, 'invalid-observation': 0 },
    observed: 0,
    matchRate: null,
    meanBrierScore: null,
    bins: [],
    recent: [],
    digest: 'a'.repeat(64),
    ...overrides,
  };
}

test('predictive calibration feedback: cold start and malformed summaries stay neutral', () => {
  assert.deepEqual(derivePredictiveCalibrationFeedback(null), {
    version: 1, secretSafe: true, observed: 0, matchRate: null, meanBrierScore: null,
    reliability: 1, applied: false, reason: 'insufficient-observations',
  });
  const cold = derivePredictiveCalibrationFeedback(calibrationSummary({ observed: 3, matchRate: 0.5, meanBrierScore: 0.25 }));
  assert.equal(cold.observed, 3);
  assert.equal(cold.applied, false);
  assert.equal(cold.reliability, 1);
  const malformed = derivePredictiveCalibrationFeedback(calibrationSummary({ observed: 4, matchRate: Number.NaN, meanBrierScore: 0.25 }));
  assert.equal(malformed.applied, false);
  assert.equal(malformed.reliability, 1);
});

test('predictive calibration feedback: calibrated, mixed and degraded signals are conservative', () => {
  const calibrated = derivePredictiveCalibrationFeedback(calibrationSummary({ observed: 8, matchRate: 1, meanBrierScore: 0 }));
  assert.equal(calibrated.applied, true);
  assert.equal(calibrated.reliability, 1);
  assert.equal(calibrated.reason, 'calibrated');

  const mixed = derivePredictiveCalibrationFeedback(calibrationSummary({ observed: 4, matchRate: 0.6, meanBrierScore: 0.2 }));
  assert.equal(mixed.applied, true);
  assert.equal(mixed.reliability, 0.74);
  assert.equal(mixed.reason, 'mixed');

  const degraded = derivePredictiveCalibrationFeedback(calibrationSummary({ observed: 20, matchRate: 0.1, meanBrierScore: 0.81 }));
  assert.equal(degraded.applied, true);
  assert.equal(degraded.reliability, 0.1825);
  assert.equal(degraded.reason, 'degraded');
  assert.doesNotMatch(JSON.stringify(degraded), /secret-target|session-secret/i);
});

test('predictive outcome: match, mismatch, invalid, not-dispatched and unobserved calibrate honestly', () => {
  const ledger = new PredictiveOutcomeLedger({ now: () => 100 });
  assert.equal(arm(ledger)?.status, 'pending');
  assert.equal(ledger.settle({ actualDhash: B, at: 125 })?.status, 'matched');
  arm(ledger, { probability: 0.2, at: 200 });
  assert.equal(ledger.settle({ actualDhash: C, at: 240 })?.status, 'mismatched');
  arm(ledger, { physicalDispatches: 0, at: 300 });
  arm(ledger, { at: 400 });
  assert.equal(ledger.settle({ actualDhash: null, at: 410 })?.status, 'invalid-observation');
  arm(ledger, { at: 500 });
  assert.equal(ledger.finish(550)?.status, 'unobserved');

  const summary = ledger.summary();
  assert.equal(summary.totalRecords, 5);
  assert.equal(summary.byStatus.matched, 1);
  assert.equal(summary.byStatus.mismatched, 1);
  assert.equal(summary.byStatus['not-dispatched'], 1);
  assert.equal(summary.byStatus['invalid-observation'], 1);
  assert.equal(summary.byStatus.unobserved, 1);
  assert.equal(summary.observed, 2);
  assert.equal(summary.matchRate, 0.5);
  assert.equal(summary.meanBrierScore, 0.04);
  assert.equal(summary.bins[4].count, 1);
  assert.equal(summary.bins[4].observedRate, 1);
  assert.equal(summary.bins[1].count, 1);
  assert.equal(summary.bins[1].observedRate, 0);
  assert.equal(summary.recent[0]?.latencyMs, 25);
  assert.equal(summary.recent[1]?.latencyMs, 40);
  assert.ok(!JSON.stringify(summary).includes('secret-target-label'));
});

test('predictive outcome: bounds, eviction, reset and defensive snapshots', () => {
  const ledger = new PredictiveOutcomeLedger({ maxRecords: 2, now: () => 0 });
  for (let index = 0; index < 3; index++) {
    arm(ledger, { physicalDispatches: 0, at: index + 1 });
  }
  const snapshot = ledger.snapshot();
  assert.equal(snapshot.records.length, 2);
  assert.equal(snapshot.evictedRecords, 1);
  snapshot.records[0]!.status = 'matched';
  assert.equal(ledger.snapshot().records[0]!.status, 'not-dispatched');
  ledger.reset();
  assert.equal(ledger.summary().totalRecords, 0);
  assert.equal(ledger.summary().evictedRecords, 0);
});

test('predictive outcome: projection accepts only the first model-backed chosen transition', () => {
  const chosen = click('Alpha');
  const projected = projectPredictiveOutcomeArm(plan(chosen), { dhash: A }, {
    sessionId: 's', surface: 'host:0', predictionNodeId: 'ev:9', at: 123,
  });
  assert.ok(projected);
  assert.equal(projected.expectedType, 'b'.repeat(12) + '0000');
  assert.equal(projected.predictionNodeId, 'ev:9');
  assert.equal(projected.at, 123);
  assert.equal(projectPredictiveOutcomeArm(plan(chosen, false), { dhash: A }), null);
  assert.equal(projectPredictiveOutcomeArm(plan(chosen), { dhash: '' }), null);
  const malformed = plan(chosen);
  malformed.path[0]!.action = click('Beta');
  assert.equal(projectPredictiveOutcomeArm(malformed, { dhash: A }), null);
});

test('predictive outcome: evidence projection is secret-safe and never creates a conflict', () => {
  const graph = new EvidenceGraph({ now: () => 100 });
  const prediction = graph.addNode({
    kind: 'prediction', subject: 'prediction:s:host:0', claim: 'forecast', source: 'model',
    sessionId: 's', surface: 'host:0', at: 90,
  });
  const observation = graph.addNode({
    kind: 'observation', subject: 'snapshot:s:host:0', claim: 'frame', source: 'perception',
    sessionId: 's', surface: 'host:0', frameId: B, at: 125,
  });
  assert.ok(prediction && observation);
  const ledger = new PredictiveOutcomeLedger({ now: () => 100 });
  arm(ledger, { predictionNodeId: prediction.id, sessionId: 's', surface: 'host:0' });
  const matched = ledger.settle({ actualDhash: B, observationNodeId: observation.id, at: 125 });
  assert.ok(matched);
  const row = recordPredictiveOutcomeEvidence(graph, matched, { sessionId: 's', surface: 'host:0', at: 125 });
  assert.ok(row);
  assert.equal(row.kind, 'prediction-outcome');
  assert.equal(row.value.actionDigest, matched.actionDigest);
  assert.ok(!JSON.stringify(row.value).includes('secret-target-label'));
  assert.equal(graph.conflicts({ sessionId: 's', surface: 'host:0' }).length, 0);
  assert.ok(graph.snapshot().edges.some(edge => edge.from === row.id && edge.to === prediction.id && edge.relation === 'supports'));

  arm(ledger, { predictionNodeId: prediction.id, sessionId: 's', surface: 'host:0', at: 200 });
  const mismatched = ledger.settle({ actualDhash: C, observationNodeId: observation.id, at: 225 });
  assert.ok(mismatched);
  const mismatchRow = recordPredictiveOutcomeEvidence(graph, mismatched, { sessionId: 's', surface: 'host:0', at: 225 });
  assert.ok(mismatchRow);
  assert.ok(graph.snapshot().edges.some(edge => edge.from === mismatchRow.id && edge.to === prediction.id && edge.relation === 'refines'));
  assert.equal(graph.conflicts({ sessionId: 's', surface: 'host:0' }).length, 0);
});

test('predictive outcome: defensive catches contain throwing getters and clocks', () => {
  const throwingPlan = {
    get path(): never { throw new Error('bad plan'); },
  } as unknown as PredictivePlannerResult;
  assert.equal(projectPredictiveOutcomeArm(throwingPlan, { dhash: A }), null);

  const ledger = new PredictiveOutcomeLedger({ now: () => { throw new Error('bad clock'); } });
  const throwingInput = {
    get actionSignature(): never { throw new Error('bad input'); },
    sourceType: A,
    expectedType: B,
    probability: 0.5,
  } as unknown as Parameters<PredictiveOutcomeLedger['arm']>[0];
  assert.equal(ledger.arm(throwingInput), null);
  arm(ledger, { at: 100 });
  const throwingSettle = {
    get actualDhash(): never { throw new Error('bad observation'); },
    at: 101,
  } as unknown as Parameters<PredictiveOutcomeLedger['settle']>[0];
  assert.equal(ledger.settle(throwingSettle), null);
  assert.equal(ledger.finish(), null);

  const graph = new EvidenceGraph({ now: () => 100 });
  const validLedger = new PredictiveOutcomeLedger({ now: () => 100 });
  arm(validLedger, { sessionId: 's', surface: 'host:0' });
  const matched = validLedger.settle({ actualDhash: B, at: 125 });
  assert.ok(matched);
  const fallback = { ...matched, settledAt: null } as unknown as typeof matched;
  const row = recordPredictiveOutcomeEvidence(graph, fallback, { sessionId: 's', surface: 'host:0' });
  assert.ok(row);
  assert.equal(row.at, matched.armedAt);
  const throwingRecord = {
    get status(): never { throw new Error('bad record'); },
  } as never;
  assert.equal(recordPredictiveOutcomeEvidence(graph, throwingRecord), null);
});

test('predictive outcome: malformed inputs fail soft', () => {
  const ledger = new PredictiveOutcomeLedger({ now: () => 0 });
  assert.equal(ledger.arm(null as never), null);
  assert.equal(ledger.arm({ actionSignature: '', sourceType: A, expectedType: B, probability: 0.5 }), null);
  assert.equal(ledger.settle({ actualDhash: B }), null);
  assert.equal(recordPredictiveOutcomeEvidence(new EvidenceGraph(), {
    id: 'bad', status: 'matched',
  } as never), null);
});
