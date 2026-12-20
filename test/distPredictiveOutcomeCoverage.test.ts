import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { PredictiveOutcomeLedger as LedgerType } from '../src/autonomy/predictiveOutcome.ts';

const require = createRequire(import.meta.url);
const { PredictiveOutcomeLedger, projectPredictiveOutcomeArm, derivePredictiveCalibrationFeedback } = require('../dist/autonomy/predictiveOutcome.js');
const {
  recordPredictiveOutcomeEvidence,
  recordPredictivePlanEvidence,
  recordSnapshotEvidence,
  recordActionEvidence,
  recordFactEvidence,
  recordFinalStateEvidence,
  recordRecoveryEvidence,
  recordInputHoldRecoveryEvidence,
  snapshotEvidenceSubject,
  criterionEvidenceSubject,
} = require('../dist/autonomy/evidenceGraphAdapters.js');
const { planPredictively } = require('../dist/autonomy/predictivePlanner.js');
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const {
  scoreOptions, rankTopK, expectedInformationGain, actionSignature,
  transitionConfidenceFactor, wireCounterfactualWorldModel,
  counterfactualWorldModelWired, releaseCounterfactualWorldModel,
} = require('../dist/autonomy/counterfactual.js');
const {
  normalizeText, clamp01, round2, tokenize, overlapRate, elementsOf,
  targetLabelRaw, actionText, riskOf, progressPrior, n4, deriveEffects,
  quantizedScreenTypeOf, transitionActionKeyOf, resolveWeights,
} = require('../dist/autonomy/counterfactualUtil.js');
const {
  centerInPopupHabitat, normalizeWs, extractGoalKeywords, tokenizeCached,
  classifyClickRisk, digestHas, unmetCriteria, buildCandidates, breakTieBand,
  composeTypeOrDragAction, candidatesToActions, detectStagnation,
  lastSwitchKind, nextSwitchKind, skillOverlap, buildPickPrompt,
} = require('../dist/autonomy/policyEngineUtil.js');

const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const C = 'c'.repeat(16);

function plan(modelBacked = true) {
  const action = {
    kind: 'click',
    target: { label: 'SECRET', bbox: { x0: 10, y0: 20, x1: 90, y1: 60 }, center: { x: 50, y: 40 } },
    payload: { text: 'SECRET', approvalToken: 'SECRET' },
    rationale: 'secret', expectedEffect: 'open', utility: 0.8, riskTier: 'benign',
  };
  return {
    chosen: action,
    chosenSignature: 'click:SECRET',
    ranked: [],
    path: [{
      action, signature: 'click:SECRET', fromType: A, toType: B,
      probability: 0.8, utility: 0.5, modelEvidence: 4, conflicts: 0, modelBacked,
      baseUtility: 0.5, modelAdjustment: 0, evidenceAdjustment: 0, conflictPenalty: 0, reason: 'test',
    }],
    score: 0.5, reason: 'test',
    budget: { depth: 1, nodes: 2, modelReads: 1, durationMs: 0, exhausted: false },
  };
}

function arm(ledger: LedgerType, overrides: Record<string, unknown> = {}) {
  return ledger.arm({
    actionSignature: 'SECRET-ACTION', sourceType: A, expectedType: B, probability: 0.8,
    modelEvidence: 4, conflicts: 0, physicalDispatches: 1, sessionId: 'SECRET-SESSION',
    surface: 'host:0', at: 100, ...overrides,
  });
}

test('dist predictive outcome: projection and calibration are deterministic and secret-safe', () => {
  const projected = projectPredictiveOutcomeArm(plan(), { dhash: A }, { at: 100 });
  assert.equal(projected.expectedType, 'b'.repeat(12) + '0000');
  assert.equal(projected.at, 100);
  assert.equal(projectPredictiveOutcomeArm(plan(false), { dhash: A }), null);
  assert.doesNotMatch(JSON.stringify(projected), /approvalToken|payload|rationale/);

  const ledger = new PredictiveOutcomeLedger({ now: () => 100 });
  arm(ledger);
  assert.equal(ledger.settle({ actualDhash: B, at: 125 })?.status, 'matched');
  arm(ledger, { probability: 0.2, at: 200 });
  assert.equal(ledger.settle({ actualDhash: C, at: 240 })?.status, 'mismatched');
  const summary = ledger.summary();
  assert.equal(summary.observed, 2);
  assert.equal(summary.matchRate, 0.5);
  assert.equal(summary.meanBrierScore, 0.04);
  assert.match(summary.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(summary), /SECRET-ACTION|SECRET-SESSION/);
});

test('dist predictive outcome: closed statuses, eviction and graph projection stay bounded', () => {
  const ledger = new PredictiveOutcomeLedger({ maxRecords: 1, now: () => 100 });
  arm(ledger, { physicalDispatches: 0, at: 100 });
  arm(ledger, { at: 200 });
  assert.equal(ledger.settle({ actualDhash: null, at: 210 })?.status, 'invalid-observation');
  assert.equal(ledger.summary().evictedRecords, 1);
  assert.equal(ledger.finish(220), null);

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
  arm(ledger, { predictionNodeId: prediction.id, sessionId: 's', surface: 'host:0' });
  const matched = ledger.settle({ actualDhash: B, observationNodeId: observation.id, at: 125 });
  assert.ok(matched);
  const row = recordPredictiveOutcomeEvidence(graph, matched, { sessionId: 's', surface: 'host:0', at: 125 });
  assert.ok(row);
  assert.equal(row.kind, 'prediction-outcome');
  assert.equal(graph.conflicts({ sessionId: 's', surface: 'host:0' }).length, 0);
  assert.ok(graph.snapshot().edges.some((edge: { from: string; to: string; relation: string }) =>
    edge.from === row.id && edge.to === prediction.id && edge.relation === 'supports'));
});

test('dist predictive outcome: malformed input and pending records fail soft', () => {
  const ledger = new PredictiveOutcomeLedger({ now: () => 0 });
  assert.equal(ledger.arm(null), null);
  assert.equal(ledger.settle({ actualDhash: B }), null);
  assert.equal(recordPredictiveOutcomeEvidence(new EvidenceGraph(), { id: 'bad', status: 'pending' }), null);
  assert.equal(recordPredictiveOutcomeEvidence(new EvidenceGraph(), null), null);
});

test('dist predictive outcome: throwing getters and clocks stay contained', () => {
  const throwingPlan = { get path(): never { throw new Error('bad plan'); } };
  assert.equal(projectPredictiveOutcomeArm(throwingPlan, { dhash: A }), null);

  const ledger = new PredictiveOutcomeLedger({ now: () => { throw new Error('bad clock'); } });
  const throwingInput = { get actionSignature(): never { throw new Error('bad input'); } };
  assert.equal(ledger.arm(throwingInput), null);
  arm(ledger, { at: 100 });
  const throwingSettle = { get actualDhash(): never { throw new Error('bad observation'); }, at: 101 };
  assert.equal(ledger.settle(throwingSettle), null);
  assert.equal(ledger.finish(), null);

  const graph = new EvidenceGraph({ now: () => 100 });
  const valid = new PredictiveOutcomeLedger({ now: () => 100 });
  arm(valid, { sessionId: 's', surface: 'host:0' });
  const matched = valid.settle({ actualDhash: B, at: 125 });
  assert.ok(matched);
  const fallback = { ...matched, settledAt: null };
  const row = recordPredictiveOutcomeEvidence(graph, fallback, { sessionId: 's', surface: 'host:0' });
  assert.ok(row);
  assert.equal(row.at, matched.armedAt);
  const throwingRecord = { get status(): never { throw new Error('bad record'); } };
  assert.equal(recordPredictiveOutcomeEvidence(graph, throwingRecord), null);
});

test('dist predictive calibration feedback: conservative derivation and planner damping', () => {
  const neutral = derivePredictiveCalibrationFeedback(null);
  assert.equal(neutral.applied, false);
  assert.equal(neutral.reliability, 1);
  const calibrated = derivePredictiveCalibrationFeedback({
    version: 1, secretSafe: true, observed: 8, matchRate: 1, meanBrierScore: 0,
    reliability: 1, applied: true, reason: 'calibrated',
  });
  assert.equal(calibrated.reliability, 1);
  assert.equal(calibrated.reason, 'calibrated');
  const degraded = derivePredictiveCalibrationFeedback({
    version: 1, secretSafe: true, observed: 20, matchRate: 0.1, meanBrierScore: 0.81,
    reliability: 1, applied: true, reason: 'degraded',
  });
  assert.equal(degraded.reliability, 0.1825);
  assert.equal(degraded.reason, 'degraded');

  const action = {
    kind: 'click', target: { label: 'SECRET', bbox: { x0: 10, y0: 20, x1: 90, y1: 60 }, center: { x: 50, y: 40 } },
    rationale: 'secret', expectedEffect: 'open', utility: 0.8, riskTier: 'benign',
  };
  const other = { ...action, target: { ...action.target, label: 'OTHER', bbox: { x0: 110, y0: 20, x1: 190, y1: 60 }, center: { x: 150, y: 40 } } };
  const request = {
    snapshot: { takenAt: 1, width: 800, height: 600, dhash: A, elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] },
    spec: { goal: 'choose', successCriteria: [] },
    candidates: [action, other],
    history: [],
    budgetRemaining: { steps: 5, ms: 1_000 },
    sessionId: 's', surface: 'host:0', now: () => 0,
    worldModel: { predict: (_from: string, key: string) => key.includes('110')
      ? { top: { typeId: 'other', prob: 0.9 }, evidence: 4 }
      : { top: { typeId: 'next', prob: 0.1 }, evidence: 1 } },
    options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 8, maxDurationMs: 25 },
  };
  const baseline = planPredictively(request);
  const damped = planPredictively({ ...request, calibration: degraded });
  assert.ok(baseline && damped);
  assert.equal(damped.calibration?.reliability, 0.1825);
  assert.ok(damped.ranked.every((row: { modelAdjustment: number }) => Math.abs(row.modelAdjustment) < 0.03));
  assert.deepEqual(new Set(damped.ranked.map((row: { signature: string }) => row.signature)),
    new Set(baseline.ranked.map((row: { signature: string }) => row.signature)));

  const graph = new EvidenceGraph({ now: () => 100 });
  const prediction = recordPredictivePlanEvidence(graph, damped, { sessionId: 's', surface: 'host:0', at: 100 });
  assert.ok(prediction);
  assert.equal(prediction.value.calibration.reliability, 0.1825);
  assert.doesNotMatch(JSON.stringify(prediction.value), /SECRET|approvalToken|payload/);
});

function distSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    takenAt: 1_000,
    width: 1_920,
    height: 1_080,
    dhash: 'a'.repeat(64),
    elements: [{
      label: 'Save', role: 'button', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 },
      center: { x: 140, y: 120 }, confidence: 0.9, source: 'vlm', interactive: true,
    }],
    textDigest: 'Save document',
    popups: ['Permission prompt'],
    focusedRegion: null,
    sceneLabel: 'editor',
    degraded: [],
    notes: [],
    ...overrides,
  };
}

test('dist evidence adapters: snapshots, actions, facts and final states retain causal provenance', () => {
  const graph = new EvidenceGraph({ now: () => 4_000 });
  const first = recordSnapshotEvidence(graph, distSnapshot(), { sessionId: 's1', surface: 'win32:1', at: 1_000 });
  const second = recordSnapshotEvidence(graph, distSnapshot({
    takenAt: 2_000,
    dhash: 'b'.repeat(64),
    elements: [{
      label: 'Save', role: 'button', bbox: { x0: 110, y0: 100, x1: 190, y1: 140 },
      center: { x: 150, y: 120 }, confidence: 0.95, source: 'fusion', interactive: true,
    }],
  }), { sessionId: 's1', surface: 'win32:1', at: 2_000 });
  assert.ok(first && second);
  assert.equal(graph.getNode(first.id)?.status, 'superseded');
  assert.equal(graph.query({ sessionId: 's1', surface: 'win32:1', kinds: ['element'] })[1]?.source, 'vlm');
  assert.equal(graph.query({ sessionId: 's1', surface: 'win32:1', kinds: ['text'] }).length, 4);

  const action = recordActionEvidence(graph, {
    kind: 'type',
    target: { label: 'Password', bbox: { x0: 0, y0: 0, x1: 10, y1: 10 }, center: { x: 5, y: 5 } },
    payload: { text: 'TOP-SECRET-VALUE', approval_token: 'APR-SECRET-TOKEN', keys: ['ctrl', 7], modifiers: ['shift', null] },
    rationale: 'enter the credential', expectedEffect: 'field contains the credential', utility: 0.8, riskTier: 'sensitive',
  }, { outcome: 'progress', physicalDispatches: 1, criteriaEvidence: [{ index: 0, status: 'met' }] }, {
    sessionId: 's1', surface: 'win32:1', beforeNodeId: second.id, at: 2_500,
  });
  assert.ok(action);
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /TOP-SECRET-VALUE|APR-SECRET-TOKEN/);
  assert.deepEqual(action.action.value.keys, ['ctrl']);
  assert.deepEqual(action.action.value.modifiers, ['shift']);
  assert.equal(action.outcome.value.criteriaEvidence[0].status, 'met');

  const after = recordSnapshotEvidence(graph, distSnapshot({ takenAt: 3_000, dhash: 'c'.repeat(64) }), {
    sessionId: 's1', surface: 'win32:1', at: 3_000,
  });
  assert.ok(after);
  assert.ok(graph.snapshot().edges.some((edge: { from: string; to: string; relation: string }) =>
    edge.from === action.action.id && edge.to === after.id && edge.relation === 'follows'));

  for (const [evidenceRef, source] of [['UIA-tree', 'uia'], ['pixel-diff', 'pixel'], ['L3-semantic', 'ocr'], ['memory', 'memory']]) {
    const fact = recordFactEvidence(graph, {
      id: 1, sessionId: 's1', criterion: 'text:saved', kind: 'expected_text', fingerprint: 'a'.repeat(64),
      surface: 'win32:1', evidenceRef, point: { x: 0.5, y: 0.5 }, at: 1_000,
    }, { sessionId: 's1', surface: 'win32:1' });
    assert.equal(fact?.source, source);
  }
  const pass = recordFinalStateEvidence(graph, {
    status: 'pass', evidence: 'present', partialScore: 1,
    checkpoints: [
      { index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' },
      { index: 1, kind: 'fileExists', status: 'error', evidence: 'failed' },
      { index: 2, kind: 'fileExists', status: 'fail', evidence: 'missing' },
    ],
  }, { sessionId: 's1', surface: 'win32:1', specRevision: 'r1', criteria: ['text:saved', '', 'text:saved'], at: 3_500 });
  assert.ok(pass);
  assert.equal(pass.confidence, 1);
  assert.ok(graph.snapshot().edges.some((edge: { from: string; relation: string }) =>
    edge.from === pass.id && edge.relation === 'supports'));
  assert.ok(graph.snapshot().edges.some((edge: { from: string; relation: string }) =>
    edge.from === pass.id && edge.relation === 'contradicts'));
  assert.equal(snapshotEvidenceSubject('s1', null), 'snapshot:s1:main');
  assert.equal(criterionEvidenceSubject('win32:1', ' Text:Saved '), 'criterion:win32:1:text:saved');
});

function distRecovery(overrides: Record<string, unknown> = {}) {
  return {
    lifecycleId: `ALC-${'a'.repeat(32)}`,
    runId: '0123456789abcdef',
    classification: 'interrupted-post-boundary',
    recommendedAction: 're-perceive-same-surface',
    actionKey: 'autonomy:click',
    dangerous: false,
    planId: 'ESC-test',
    windowId: 'window-1',
    tokenId: 'deadbeef',
    traceDigest: 'c'.repeat(64),
    firstAt: 1_000,
    lastAt: 2_000,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

function distHoldRecovery(overrides: Record<string, unknown> = {}) {
  return {
    holdLifecycleId: `IHL-${'a'.repeat(32)}`,
    classification: 'expiry-unverified',
    recommendedAction: 'inspect-input-holds',
    kind: 'key',
    targetDigest: '0123456789abcdef',
    holdRef: '0011223344556677',
    ttlMs: 1_000,
    expiresAt: 2_000,
    reasonCode: 'ttl-expired',
    surface: 'host:0',
    firstAt: 1_000,
    lastAt: 2_000,
    firstSeq: 1,
    lastSeq: 2,
    eventCount: 2,
    ...overrides,
  };
}

test('dist evidence adapters: recovery projections are closed, secret-safe and surface-bound', () => {
  const graph = new EvidenceGraph({ now: () => 3_000 });
  const stale = recordSnapshotEvidence(graph, distSnapshot({ takenAt: 1_500, dhash: 'd'.repeat(64), sceneLabel: '', popups: [], textDigest: '' }), {
    sessionId: 's1', surface: 'host:0', at: 1_500,
  });
  assert.ok(stale);
  const staleRow = recordRecoveryEvidence(graph, distRecovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: stale.id,
  });
  assert.ok(staleRow);
  assert.equal(graph.snapshot().edges.some((edge: { from: string; to: string }) =>
    edge.from === staleRow.id && edge.to === stale.id), false);

  const fresh = recordSnapshotEvidence(graph, distSnapshot({ takenAt: 2_500, dhash: 'e'.repeat(64), sceneLabel: '', popups: [], textDigest: '' }), {
    sessionId: 's1', surface: 'host:0', at: 2_500,
  });
  assert.ok(fresh);
  const linked = recordRecoveryEvidence(graph, distRecovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
  });
  assert.ok(linked);
  assert.equal(linked.value.tokenId, 'deadbeef');
  assert.ok(graph.snapshot().edges.some((edge: { from: string; to: string; relation: string }) =>
    edge.from === linked.id && edge.to === fresh.id && edge.relation === 'follows'));

  const hold = recordInputHoldRecoveryEvidence(graph, distHoldRecovery({
    rawHoldId: 'raw-hold-id', target: 'TOP-SECRET-KEY', note: 'secret exception text',
  }), { sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id });
  assert.ok(hold);
  assert.equal(hold.value.physicalReview, 'empty-active-holds');
  assert.doesNotMatch(JSON.stringify(graph.snapshot()), /raw-hold-id|TOP-SECRET-KEY|secret exception text/);

  for (const invalid of [
    distRecovery({ classification: 'settled' }),
    distRecovery({ lifecycleId: 'bad' }),
    distRecovery({ runId: 'raw-token' }),
    distRecovery({ firstAt: 3_000, lastAt: 2_000 }),
    distHoldRecovery({ classification: 'released' }),
    distHoldRecovery({ holdLifecycleId: 'bad' }),
    distHoldRecovery({ kind: 'keyboard' }),
    distHoldRecovery({ targetDigest: 'bad' }),
    distHoldRecovery({ holdRef: 'bad' }),
    distHoldRecovery({ ttlMs: 0 }),
    distHoldRecovery({ expiresAt: -1 }),
    distHoldRecovery({ reasonCode: 'RAW SECRET' }),
    distHoldRecovery({ recommendedAction: 'unknown' }),
    distHoldRecovery({ surface: 'android:device-1' }),
  ]) {
    assert.equal(recordRecoveryEvidence(graph, invalid), null);
    assert.equal(recordInputHoldRecoveryEvidence(graph, invalid, {
      sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
    }), null);
  }
  assert.equal(recordInputHoldRecoveryEvidence(graph, distHoldRecovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: stale.id,
  }), null);
  assert.equal(recordInputHoldRecoveryEvidence(graph, distHoldRecovery(), {
    sessionId: 's1', surface: 'host:1', observationNodeId: fresh.id,
  }), null);
  const throwing = { addNode: () => { throw new Error('offline'); } };
  assert.equal(recordRecoveryEvidence(throwing, distRecovery()), null);
  assert.equal(recordInputHoldRecoveryEvidence(throwing, distHoldRecovery(), {
    sessionId: 's1', surface: 'host:0', observationNodeId: fresh.id,
  }), null);
  assert.equal(recordSnapshotEvidence(throwing, distSnapshot()), null);
  assert.equal(recordActionEvidence(throwing, null, null), null);
  assert.equal(recordFactEvidence(throwing, null), null);
  assert.equal(recordFinalStateEvidence(throwing, null), null);
});

function distAction(kind: string, overrides: Record<string, unknown> = {}) {
  return {
    kind,
    target: { label: 'Save', bbox: { x0: 10, y0: 20, x1: 110, y1: 60 }, center: { x: 60, y: 40 } },
    payload: {},
    rationale: 'test action',
    expectedEffect: 'world changes',
    utility: 0.5,
    riskTier: 'benign',
    ...overrides,
  };
}

function distPolicySnapshot(overrides: Record<string, unknown> = {}) {
  return {
    takenAt: 1, width: 1_920, height: 1_080, dhash: '1234567890abcdef',
    elements: [], textDigest: '', popups: [], focusedRegion: null,
    sceneLabel: 'desktop', degraded: [], ...overrides,
  };
}

test('dist predictive dependencies: counterfactual scoring and world-model reads stay deterministic', () => {
  const click = distAction('click', { target: { label: 'Save', bbox: { x0: 10, y0: 20, x1: 110, y1: 60 }, center: { x: 60, y: 40 } } });
  const scroll = distAction('scroll', { payload: { direction: 'up' } });
  const snapshot = distPolicySnapshot({ elements: [{ label: 'Save', center: { x: 60, y: 40 } }] });
  const context = { goalKeywords: ['save', 'file'], snapshot, triedActionKeys: [], noEffectActionKeys: [] };
  const plan = scoreOptions([click, scroll], context);
  assert.ok(plan);
  assert.equal(rankTopK([click, scroll], context, 1)?.[0]?.option.action, plan.chosen.action);
  assert.equal(scoreOptions([], context), null);
  assert.equal(rankTopK([null], context, 1), null);
  assert.equal(actionSignature(null), '');
  assert.equal(actionSignature(distAction('click', { target: { label: 'x'.repeat(80) } })).length, 60);
  assert.equal(expectedInformationGain(scroll, snapshot), 0.8);
  assert.ok(Math.abs(expectedInformationGain(click, snapshot, {
    triedClickKeys: new Set<string>(), noEffectClickKeys: new Set<string>(),
  }) - 0.45) < 1e-9);
  assert.ok(Math.abs(expectedInformationGain(click, snapshot, {
    triedClickKeys: new Set([actionSignature(click)]), noEffectClickKeys: new Set([actionSignature(click)]),
  }) - 0.2) < 1e-9);
  assert.equal(transitionConfidenceFactor(null, snapshot, click), 1);
  assert.equal(transitionConfidenceFactor({ predict: () => ({ top: null }) }, snapshot, click), 1);
  assert.equal(transitionConfidenceFactor({ predict: () => ({ top: { typeId: 'next', prob: 0.5 } }) }, snapshot, click), 0.75);
  assert.equal(transitionConfidenceFactor({ predict: () => { throw new Error('offline'); } }, snapshot, click), 1);

  wireCounterfactualWorldModel({ predict: () => ({ top: { typeId: 'next', prob: 0.8 } }) }, 'p1');
  assert.equal(counterfactualWorldModelWired('p1'), true);
  assert.equal(counterfactualWorldModelWired(), true);
  releaseCounterfactualWorldModel('p1');
  assert.equal(counterfactualWorldModelWired('p1'), false);
  wireCounterfactualWorldModel(null);
  for (let index = 0; index < 18; index++) {
    wireCounterfactualWorldModel({ predict: () => ({ top: null }) }, `pilot-${index}`);
  }
  assert.equal(counterfactualWorldModelWired('pilot-0'), false);
  assert.equal(counterfactualWorldModelWired('pilot-17'), true);
  releaseCounterfactualWorldModel('pilot-17');

  assert.equal(normalizeText('  A  B '), 'a b');
  assert.equal(clamp01(2), 1);
  assert.equal(round2(1.234), 1.23);
  assert.ok(tokenize('Save file').includes('save'));
  assert.equal(overlapRate(['save', 'file'], 'save'), 0.5);
  assert.equal(elementsOf(null).length, 0);
  assert.equal(targetLabelRaw(click), 'Save');
  assert.equal(actionText(distAction('click', { target: { label: '' }, expectedEffect: 'fallback' })), 'fallback');
  assert.equal(riskOf('destructive'), 1);
  assert.equal(riskOf('unknown'), 0.5);
  assert.equal(progressPrior(scroll, []), 0.25);
  assert.equal(n4(Number.NaN), 0);
  assert.ok(deriveEffects(click, snapshot).length > 0);
  assert.ok(deriveEffects(distAction('scroll', { payload: { direction: 'left' } }), snapshot)[0].includes('左'));
  assert.ok(deriveEffects(distAction('inspect'), snapshot)[0].includes('放大'));
  assert.ok(deriveEffects(distAction('declare', { payload: { criterion: 'saved' } }), snapshot)[0].includes('saved'));
  assert.ok(deriveEffects(distAction('hotkey', { payload: { keys: ['ctrl', 's'] } }), snapshot)[0].includes('ctrl+s'));
  assert.ok(deriveEffects(distAction('unknown', { expectedEffect: 'custom effect' }), snapshot)[0].includes('custom effect'));
  assert.equal(quantizedScreenTypeOf('1234567890abcdef'), '1234567890ab0000');
  assert.equal(transitionActionKeyOf(click, 1_920, 1_080), 'click@00');
  assert.deepEqual(resolveWeights({ progress: -1, info: 2, risk: 0 }), { progress: 0, info: 1, risk: 0 });
  assert.deepEqual(resolveWeights({ progress: 0, info: 0, risk: 0 }), { progress: 0.5, info: 0.3, risk: 0.2 });
});

test('dist predictive dependencies: policy utilities preserve conservative candidate and action semantics', () => {
  const element = (label: string, overrides: Record<string, unknown> = {}) => ({
    label, role: 'button', bbox: { x0: 0, y0: 0, x1: 100, y1: 40 },
    center: { x: 50, y: 20 }, confidence: 0.9, source: 'vlm', interactive: true, ...overrides,
  });
  assert.equal(centerInPopupHabitat({ center: { x: 960, y: 540 } }, 1_920, 1_080), true);
  assert.equal(centerInPopupHabitat({ bbox: { x0: 700, y0: 420, x1: 800, y1: 460 } }, 1_920, 1_080), true);
  assert.equal(centerInPopupHabitat({ center: { x: 1, y: 1 } }, 1_920, 1_080), false);
  assert.equal(centerInPopupHabitat(null, 1_920, 1_080), false);
  assert.equal(normalizeWs(' A  B '), 'a b');
  assert.deepEqual(extractGoalKeywords({ goal: 'Save file', successCriteria: ['saved'] }), ['save', 'file', 'saved']);
  assert.ok(tokenizeCached('Save file').includes('save'));
  assert.ok(tokenizeCached(null).length >= 0);
  assert.equal(classifyClickRisk('Delete file'), 'destructive');
  assert.equal(classifyClickRisk('Save file'), 'sensitive');
  assert.equal(classifyClickRisk('Open file'), 'benign');
  assert.equal(digestHas('token saved', 'saved'), true);
  assert.equal(digestHas('token saved', 'save'), false);
  assert.equal(unmetCriteria({ criteriaStatus: [{ criterion: 'a', status: 'met' }, { criterion: 'b', status: 'unverified' }] }, {}).length, 1);
  assert.equal(unmetCriteria(null, { successCriteria: ['a', '', 7] }).length, 1);

  const candidates = buildCandidates([
    element('Save'), element('Other', { interactive: false }), element('Ctrl+S'), element('NAMEREPORT'),
  ], [
    { criterion: 'CLICK "Save"', status: 'unverified' },
    { criterion: 'CLICK Ctrl+S', status: 'unverified' },
    { criterion: 'NAME REPORT', status: 'unverified' },
  ]);
  assert.ok(candidates.length >= 3);
  assert.equal(candidates[0]?.element.label, 'Save');
  assert.throws(() => buildCandidates(null, []));
  const band = breakTieBand([
    { element: element('Alpha'), index: 0, score: 1, criterion: 'alpha' },
    { element: element('Beta'), index: 1, score: 0.99, criterion: 'beta' },
  ], { goal: 'choose', successCriteria: [] }, distPolicySnapshot(), [], 'p1');
  assert.equal(band.length, 2);
  assert.equal(breakTieBand(null, null, null, null, null), null);

  const typed = composeTypeOrDragAction([
    { element: element('Name', { role: 'input' }), index: 0, score: 1, criterion: '输入 "Q4 REPORT" 到 Name' },
  ], [], [element('Name', { role: 'input' })]);
  assert.equal(typed?.kind, 'type');
  assert.equal(typed?.payload.text, 'Q4 REPORT');
  const dragged = composeTypeOrDragAction([], [
    { criterion: '拖动 "Alpha" 到 "Beta"', status: 'unverified' },
  ], [element('Alpha'), element('Beta')]);
  assert.equal(dragged?.kind, 'drag');
  assert.equal(dragged?.payload.toLabel, 'Beta');
  assert.equal(composeTypeOrDragAction(null, null, null), null);
  assert.equal(composeTypeOrDragAction([], [{ criterion: '点击输入框', status: 'unverified' }], []), null);
  assert.equal(candidatesToActions(null).length, 0);
  assert.equal(candidatesToActions(candidates).length, candidates.length);
  assert.equal(detectStagnation([
    { action: distAction('click'), outcome: 'no_effect' },
    { action: distAction('click'), outcome: 'no_effect' },
  ])?.count, 2);
  assert.equal(detectStagnation([]), null);
  assert.equal(lastSwitchKind([{ action: distAction('hotkey', { payload: { keys: ['Tab'] } }) }]), 'hotkey');
  assert.equal(lastSwitchKind([{ action: distAction('hotkey', { payload: { keys: ['Esc'] } }) }]), null);
  assert.equal(nextSwitchKind([]), 'scroll');
  assert.equal(nextSwitchKind([{ action: distAction('scroll') }]), 'inspect');
  assert.equal(nextSwitchKind([{ action: distAction('inspect') }]), 'hotkey');
  assert.equal(skillOverlap(new Set(['save']), ['save', 'file']), 1);
  assert.match(buildPickPrompt('goal', ['a'], ['Save']), /Save/);
});

function distPlannerRequest(overrides: Record<string, unknown> = {}) {
  const alpha = distAction('click', { target: { label: 'Alpha', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 }, center: { x: 140, y: 120 } }, payload: { criterion: 'text:alpha' } });
  const beta = distAction('click', { target: { label: 'Beta', bbox: { x0: 1_000, y0: 600, x1: 1_080, y1: 640 }, center: { x: 1_040, y: 620 } }, payload: { criterion: 'text:beta' } });
  return {
    snapshot: distPolicySnapshot(),
    spec: { goal: 'choose', successCriteria: ['text:alpha', 'text:beta'] },
    candidates: [alpha, beta],
    history: [],
    budgetRemaining: { steps: 5, ms: 1_000 },
    sessionId: 's1',
    surface: 'host:0',
    now: () => 0,
    options: { maxDepth: 2, beamWidth: 2, maxNodes: 16, maxModelReads: 16, maxDurationMs: 25 },
    ...overrides,
  };
}

test('dist predictive planner: search, evidence, budgets and fail-soft paths preserve the candidate set', () => {
  const single = distPlannerRequest({ candidates: [distAction('click')] });
  assert.equal(planPredictively(single)?.path.length, 0);
  const worldModel = {
    predict: (_from: string, key: string) => key.includes('22')
      ? { top: { typeId: 'beta', prob: 0.9 }, evidence: 8 }
      : { top: { typeId: 'alpha', prob: 0.1 }, evidence: 2 },
  };
  const input = distPlannerRequest({ worldModel, options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 8, maxDurationMs: 25 } });
  const first = planPredictively(input);
  const second = planPredictively(input);
  assert.ok(first && second);
  assert.deepEqual(first, second);
  assert.equal(first.chosen.target.label, 'Beta');
  assert.equal(first.budget.modelReads, 2);
  assert.ok(first.ranked.every((row: { signature: string }) => ['click:alpha', 'click:beta'].includes(row.signature)));

  const graph = new EvidenceGraph({ now: () => 1_000 });
  graph.addNode({ kind: 'fact', subject: criterionEvidenceSubject('host:0', 'text:beta'), claim: 'beta=true', source: 'verifier', sessionId: 's1', surface: 'host:0', scope: 'fact:host:0', at: 900 });
  graph.addNode({ kind: 'fact', subject: criterionEvidenceSubject('host:0', 'text:alpha'), claim: 'alpha=true', source: 'verifier', sessionId: 's1', surface: 'host:0', scope: 'fact:host:0', at: 900 });
  graph.addNode({ kind: 'fact', subject: criterionEvidenceSubject('host:0', 'text:alpha'), claim: 'alpha=false', source: 'verifier', sessionId: 's1', surface: 'host:0', scope: 'fact:host:0', at: 950 });
  const evidenced = planPredictively(distPlannerRequest({ evidenceGraph: graph, options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 0, maxDurationMs: 25 } }));
  assert.ok(evidenced);
  assert.ok(evidenced.ranked.find((row: { signature: string }) => row.signature === 'click:alpha')!.conflictPenalty > 0);
  assert.ok(evidenced.ranked.find((row: { signature: string }) => row.signature === 'click:beta')!.evidenceAdjustment > 0);

  const recoveryGraph = new EvidenceGraph({ now: () => 1_000 });
  recoveryGraph.addNode({ kind: 'recovery', subject: 'recovery:1111111111111111:host:0', claim: 'interrupted-post-boundary', value: { actionKey: 'autonomy:click', runId: '1111111111111111' }, source: 'system', sessionId: 's1', surface: 'host:0', scope: 'recovery:1111111111111111', at: 900 });
  const scroll = distAction('scroll', { payload: { direction: 'down' } });
  const recovered = planPredictively(distPlannerRequest({ candidates: [distPlannerRequest().candidates[0], scroll], evidenceGraph: recoveryGraph, options: { maxDepth: 1, beamWidth: 2, maxNodes: 8, maxModelReads: 0, maxDurationMs: 25 } }));
  assert.ok(recovered);
  assert.equal(recovered.chosen.kind, 'scroll');

  const capped = planPredictively(distPlannerRequest({
    worldModel,
    options: { maxDepth: 5, beamWidth: 4, maxNodes: 3, maxModelReads: 16, maxDurationMs: 25 },
  }));
  assert.ok(capped && capped.budget.nodes <= 3 && capped.budget.exhausted);
  const readCapped = planPredictively(distPlannerRequest({
    worldModel,
    options: { maxDepth: 3, beamWidth: 2, maxNodes: 16, maxModelReads: 1, maxDurationMs: 25 },
  }));
  assert.ok(readCapped && readCapped.budget.modelReads <= 1 && readCapped.budget.exhausted);
  let clock = 0;
  const timed = planPredictively(distPlannerRequest({
    now: () => (clock += 10),
    options: { maxDepth: 3, beamWidth: 2, maxNodes: 16, maxModelReads: 16, maxDurationMs: 15 },
  }));
  assert.ok(timed && timed.budget.exhausted && timed.path.length === 0);
  assert.equal(planPredictively(distPlannerRequest({ budgetRemaining: { steps: 0, ms: 1_000 } }))?.budget.modelReads, 0);
  assert.equal(planPredictively(distPlannerRequest({
    candidates: [distPlannerRequest().candidates[0], distPlannerRequest().candidates[1]],
    preferredActionKeys: ['click:alpha'],
    worldModel,
  }))?.chosen.target.label, 'Alpha');
  assert.ok(planPredictively(distPlannerRequest({
    worldModel: { predict: () => { throw new Error('offline'); } },
    evidenceGraph: { query: () => { throw new Error('offline'); }, conflicts: () => { throw new Error('offline'); } },
  }))?.ranked.length);
  assert.equal(planPredictively(distPlannerRequest({ candidates: [] })), null);
  assert.equal(planPredictively(distPlannerRequest({ candidates: [null] })), null);
  assert.equal(planPredictively(distPlannerRequest({ candidates: [distAction('click', { riskTier: 'unknown' })] })), null);
});

test('dist predictive outcome: constructor bounds, pending snapshots and defensive catches stay bounded', () => {
  const bounded = new PredictiveOutcomeLedger({ maxRecords: 0, now: () => 10 });
  assert.equal(bounded.summary().totalRecords, 0);
  const pending = new PredictiveOutcomeLedger({ now: () => 10 });
  arm(pending, { at: 10 });
  assert.equal(pending.snapshot().pending?.status, 'pending');
  assert.equal(pending.summary().pending, 1);
  const throwingFeedback = { get observed(): never { throw new Error('bad feedback'); } };
  assert.equal(derivePredictiveCalibrationFeedback(throwingFeedback).applied, false);
  const throwingClock = new PredictiveOutcomeLedger({ now: () => { throw new Error('bad clock'); } });
  assert.equal(throwingClock.finish(), null);
});
