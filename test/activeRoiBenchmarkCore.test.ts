import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_ROI_ARMS,
  FOVEA_FOCUS_ARMS,
  activeRoiEvidenceDigest,
  compareActiveRoiArms,
  judgeActiveRoiComparisons,
  summarizeActiveRoiArm,
  summarizeActiveRoiPlan,
  summarizeFoveaFocusReport,
  validateActiveRoiRunRows,
} from '../bench/activeRoiBenchmarkCore.mjs';

const box = { x0: 10, y0: 20, x1: 110, y1: 60 };
const foveaReport = {
  sampleCount: 3,
  usedSampleCount: 3,
  omittedSampleCount: 0,
  clusterCount: 2,
  omittedClusterCount: 0,
  widthCandidates: 2,
  selectedClusterId: 'c1',
  depth: 1,
  maxDepth: 2,
  consistency: 0,
  densityWarp: 1.285,
  roiAreaRatio: 0.12,
  notes: ['coordinate-clusters', 'density-warp', 'fovea-width'],
};
const score = (hit: boolean, targetIou: number, centerErrorPx: number | null, ok = true) => ({
  labelMatched: true,
  hit,
  targetIou,
  centerErrorPx,
  predictionCount: 1,
  matchedPredictionIndex: 0,
  ok,
});

const request = (overrides: Record<string, unknown> = {}) => ({
  width: 800,
  height: 600,
  tokens: 100,
  imageSha256: 'a'.repeat(64),
  promptSha256: 'b'.repeat(64),
  requestSha256: 'e'.repeat(64),
  cacheHit: false,
  ...overrides,
});

function arm(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    passCount: 1,
    requests: [request()],
    cacheHits: 0,
    passes: [{
      index: 1,
      reason: 'initial',
      roi: null,
      ok: true,
      strategy: 'vlm',
      elementCount: 1,
      result: { ok: true },
    }],
    unresolvedLabels: [],
    latencyMs: 10,
    rawScore: score(true, 0.9, 2),
    score: score(true, 0.9, 2),
    rawElements: [{ label: 'Target', role: 'button', bbox: box, confidence: 0.9, source: 'vlm' }],
    elements: [{ label: 'Target', role: 'button', bbox: box, confidence: 0.9, source: 'uia' }],
    ...overrides,
  };
}

function row(run = 1, overrides: Record<string, unknown> = {}) {
  return {
    caseId: 'case-a',
    family: 'edge',
    run,
    arms: Object.fromEntries(ACTIVE_ROI_ARMS.map(name => [name, arm()])),
    ...overrides,
  };
}

test('active ROI benchmark: plan projection is deterministic, label-free and fail-soft', () => {
  const plan = summarizeActiveRoiPlan({
    reason: 'shared-multi-target',
    roi: box,
    targets: [
      { label: 'TOP-SECRET-LABEL', signals: ['missing-label', 'fovea-prior'] },
      { label: 'OTHER-SECRET', signals: ['missing-label'] },
    ],
    score: 2.5,
    informationGain: 1.5,
    cost: 0.6,
    notes: ['shared-roi'],
    payload: 'TOP-SECRET-PAYLOAD',
  });
  assert.deepEqual(plan, {
    reason: 'shared-multi-target',
    roi: box,
    targetCount: 2,
    signals: ['fovea-prior', 'missing-label'],
    score: 2.5,
    informationGain: 1.5,
    cost: 0.6,
    notes: ['shared-roi'],
  });
  assert.doesNotMatch(JSON.stringify(plan), /TOP-SECRET|payload|"label"/);
  assert.equal(summarizeActiveRoiPlan({ reason: 'unknown', roi: box, targets: [] }), null);
  assert.equal(summarizeActiveRoiPlan(null), null);
});

test('active ROI benchmark: FoveaFocus reports are label-free, summarized and bound into evidence', () => {
  const projected = summarizeFoveaFocusReport({ ...foveaReport, label: 'TOP-SECRET', payload: 'SECRET' } as never);
  assert.deepEqual(projected, foveaReport);
  assert.doesNotMatch(JSON.stringify(projected), /TOP-SECRET|SECRET|"label"/);
  assert.equal(summarizeFoveaFocusReport({ ...foveaReport, depth: 0 }), null);

  const fovea = arm({
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'fovea-width', roi: box, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true }, fovea: foveaReport },
    ],
  });
  const rows = [row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name, name === 'fovea' ? fovea : arm()])) })];
  assert.equal(validateActiveRoiRunRows(rows, FOVEA_FOCUS_ARMS), true);
  const summary = summarizeActiveRoiArm(rows, 'fovea');
  assert.equal(summary.foveaFocusPasses, 1);
  assert.equal(summary.foveaWidthCandidates, 2);
  assert.equal(summary.foveaMaxDepth, 1);
  assert.equal(summary.foveaRefinements, 0);
  assert.deepEqual(summary.foveaReasons, { 'fovea-width': 1 });
  assert.deepEqual(summary.failureCodes, {});

  const digest = activeRoiEvidenceDigest(rows, FOVEA_FOCUS_ARMS);
  const changed = [row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name,
    name === 'fovea' ? { ...fovea, passes: fovea.passes.map((pass: unknown, index: number) => index === 1 ? { ...(pass as object), fovea: { ...foveaReport, depth: 2 } } : pass) } : arm(),
  ])) })];
  assert.notEqual(activeRoiEvidenceDigest(changed, FOVEA_FOCUS_ARMS), digest);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name,
    name === 'fovea' ? { ...fovea, passes: fovea.passes.map((pass: unknown, index: number) => index === 1 ? { ...(pass as object), fovea: { ...foveaReport, depth: 0 } } : pass) } : arm(),
  ])) })], FOVEA_FOCUS_ARMS), /invalid active-ROI pass/);
  const missing = summarizeActiveRoiArm([row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name,
    name === 'fovea' ? arm({ passCount: 2, passes: [fovea.passes[0], fovea.passes[0]] }) : arm(),
  ])) })], 'fovea');
  assert.deepEqual(missing.failureCodes, { 'missing-fovea-plan': 1 });
});

test('active ROI benchmark: conservative merge reports are validated, summarized and digest-bound', () => {
  const activeMerge = {
    comparisons: 2, primaryRetained: 1, secondaryAdopted: 1, secondaryAdded: 1,
    confidenceImproved: 1, locallyVerified: 0,
  };
  const merged = arm({ activeMerge });
  const rows = [row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name, name === 'fovea' ? merged : arm()])) })];
  assert.equal(validateActiveRoiRunRows(rows, FOVEA_FOCUS_ARMS), true);
  assert.deepEqual(summarizeActiveRoiArm(rows, 'fovea').activeMerge, activeMerge);
  const digest = activeRoiEvidenceDigest(rows, FOVEA_FOCUS_ARMS);
  const changed = [row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name,
    name === 'fovea' ? { ...merged, activeMerge: { ...activeMerge, primaryRetained: 2, secondaryAdopted: 0, confidenceImproved: 0 } } : arm(),
  ])) })];
  assert.notEqual(activeRoiEvidenceDigest(changed, FOVEA_FOCUS_ARMS), digest);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(name => [name,
    name === 'fovea' ? { ...merged, activeMerge: { ...activeMerge, comparisons: 3 } } : arm(),
  ])) })], FOVEA_FOCUS_ARMS), /invalid active-ROI merge report/);
});

test('active ROI benchmark: arm summary joins quality, request cost, planner use and failure codes', () => {
  const planned = arm({
    passCount: 2,
    requests: [
      request(),
      request({ width: 200, height: 120, tokens: 40, imageSha256: 'c'.repeat(64), promptSha256: 'd'.repeat(64), requestSha256: 'f'.repeat(64), cacheHit: true }),
    ],
    cacheHits: 1,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      {
        index: 2, reason: 'shared-multi-target', roi: box, ok: true, strategy: 'vlm', elementCount: 2,
        result: { ok: true },
        plan: { reason: 'shared-multi-target', roi: box, targetCount: 2, signals: ['missing-label'], score: 2, informationGain: 1.5, cost: 0.6, notes: ['shared-roi'] },
      },
    ],
    unresolvedLabels: ['Missing'],
    latencyMs: 25,
    score: score(false, 0.2, 30),
  });
  const residual = arm({
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      {
        index: 2, reason: 'predictive-residual', roi: box, ok: true, strategy: 'vlm', elementCount: 1,
        result: { ok: true },
        plan: { reason: 'predictive-residual', roi: box, targetCount: 1, signals: ['predictive-residual'], score: 1, informationGain: 0.8, cost: 0.2, notes: ['predictive-residual'] },
      },
    ],
  });
  const rows = [row(1, { arms: { ...row().arms, planned, residual } })];
  const summary = summarizeActiveRoiArm(rows, 'planned');
  assert.equal(summary.observations, 1);
  assert.equal(summary.hits, 0);
  assert.equal(summary.totalRequests, 2);
  assert.equal(summary.uncachedRequests, 1);
  assert.equal(summary.cacheHits, 1);
  assert.equal(summary.totalEstimatedTokens, 140);
  assert.equal(summary.totalUncachedEstimatedTokens, 100);
  assert.equal(summary.plannedPasses, 1);
  assert.equal(summary.sharedRoiPasses, 1);
  assert.equal(summary.unresolvedLabelObservations, 1);
  assert.deepEqual(summary.planReasons, { 'shared-multi-target': 1 });
  assert.deepEqual(summary.failureCodes, { 'unresolved-label': 1 });
  assert.equal(summarizeActiveRoiArm(rows, 'residual').predictiveResidualPasses, 1);
  assert.deepEqual(summarizeActiveRoiArm(rows, 'single').failureCodes, {});
});

test('active ROI benchmark: comparison reports quality and cost independently', () => {
  const baseline = summarizeActiveRoiArm([row(1, { arms: { ...row().arms, single: arm({
    score: score(false, 0.2, 30),
  }) } })], 'single');
  const better = summarizeActiveRoiArm([row(1, { arms: { ...row().arms, single: arm({
    requests: [
      request(),
      request({ width: 200, height: 120, tokens: 40, imageSha256: 'c'.repeat(64), promptSha256: 'd'.repeat(64), requestSha256: 'f'.repeat(64) }),
    ],
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'missing-label', roi: box, ok: true, strategy: 'vlm', elementCount: 1, result: { ok: true } },
    ],
    score: score(true, 0.95, 1),
    latencyMs: 20,
  }) } })], 'single');
  const comparison = compareActiveRoiArms(baseline, better);
  assert.equal(comparison.quality.verdict, 'improved');
  assert.equal(comparison.cost.verdict, 'higher');
  assert.equal(comparison.costDelta.averageRequests, 1);
  assert.equal(compareActiveRoiArms(baseline, baseline).quality.verdict, 'tie');
  const healthy = summarizeActiveRoiArm([row()], 'single');
  assert.equal(compareActiveRoiArms(healthy, { ...healthy, hitRate: 0 }).quality.verdict, 'degraded');
});

test('active ROI benchmark: row validation rejects missing arms, duplicates, bad requests and bad plans', () => {
  assert.equal(validateActiveRoiRunRows([row()]), true);
  assert.throws(() => validateActiveRoiRunRows([]), /empty/);
  assert.throws(() => validateActiveRoiRunRows([row(), row()]), /duplicate/);
  assert.throws(() => validateActiveRoiRunRows([row(1, { localEvidenceMode: 'bad' })]), /row identity/);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: { single: arm() } })]), /missing active-ROI arm/);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: { ...row().arms, single: arm({
    requests: [request({ width: 0, height: 600, tokens: 1 })],
  }) } })]), /request metadata/);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: { ...row().arms, single: arm({
    requests: [request({ requestSha256: '' })],
  }) } })]), /request metadata/);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: { ...row().arms, single: arm({
    cacheHits: 1,
  }) } })]), /cache-hit count mismatch/);
  assert.throws(() => validateActiveRoiRunRows([row(1, { arms: { ...row().arms, planned: arm({
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'missing-label', roi: box, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true }, plan: { reason: 'bad' } },
    ],
  }) } })]), /invalid active-ROI pass/);
});

test('active ROI benchmark: evidence digest is canonical and sensitive to request or plan changes', () => {
  const rows = [row(2), row(1)];
  const digest = activeRoiEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(activeRoiEvidenceDigest([row(1), row(2)]), digest);
  const changed = [row(1), row(2)];
  changed[1]!.arms.single.requests[0]!.tokens = 101;
  assert.notEqual(activeRoiEvidenceDigest(changed), digest);
  assert.notEqual(activeRoiEvidenceDigest([row(1, { localEvidenceMode: 'none' }), row(2)]), digest);
  assert.equal(judgeActiveRoiComparisons([]), 'INCONCLUSIVE');
  assert.equal(judgeActiveRoiComparisons([{ quality: { verdict: 'tie' } }]), 'INCONCLUSIVE');
  assert.equal(judgeActiveRoiComparisons([{ quality: { verdict: 'improved' } }]), 'PASS');
  assert.equal(judgeActiveRoiComparisons([{ quality: { verdict: 'improved' } }, { quality: { verdict: 'degraded' } }]), 'FAIL');
});
