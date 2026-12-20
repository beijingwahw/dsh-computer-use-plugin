import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHARED_ROI_ARMS,
  SHARED_ROI_ALIAS_CASES,
  SHARED_ROI_CASES,
  benchmarkSharedRoiCenter,
  compareSharedRoiArms,
  filterSharedRoiExactCandidateElements,
  judgeSharedRoiAliasComparisons,
  judgeSharedRoiComparisons,
  judgeSharedRoiRepairComparisons,
  scoreSharedRoiTargets,
  selectSharedRoiTargets,
  sharedRoiEvidenceDigest,
  sharedRoiTargetBox,
  summarizeSharedRoiArm,
  summarizeSharedRoiScores,
  validateSharedRoiCasePlan,
  validateSharedRoiRunRows,
} from '../bench/sharedRoiBenchmarkCore.mjs';

const alphaBox = { x0: 10, y0: 20, x1: 110, y1: 60 };
const betaBox = { x0: 140, y0: 25, x1: 220, y1: 65 };
const targets = [
  { id: 'alpha', label: 'Alpha', bbox: alphaBox },
  { id: 'beta', label: 'Beta', bbox: betaBox },
];

const prediction = (label: string, bbox = alphaBox, confidence = 0.9) => ({
  label,
  bbox,
  confidence,
  role: 'button',
  source: 'vlm',
});

function score(hits: number, falsePositives = 0) {
  const predictions = targets.slice(0, hits).map(target => prediction(target.label, target.bbox));
  for (let index = 0; index < falsePositives; index++) predictions.push(prediction(`Extra ${index}`));
  return scoreSharedRoiTargets(targets, predictions);
}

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

const sharedPlan = {
  reason: 'shared-multi-target',
  roi: { x0: 0, y0: 0, x1: 240, y1: 90 },
  targetCount: 2,
  signals: ['missing-label'],
  score: 2,
  informationGain: 1.5,
  cost: 0.6,
  notes: ['shared-roi'],
};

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
      elementCount: 2,
      result: { ok: true },
    }],
    unresolvedLabels: [],
    latencyMs: 10,
    rawScore: score(2),
    score: score(2),
    rawElements: targets.map(target => prediction(target.label, target.bbox)),
    elements: targets.map(target => prediction(target.label, target.bbox)),
    ...overrides,
  };
}

function row(run = 1, overrides: Record<string, unknown> = {}) {
  return {
    caseId: 'case-a',
    family: 'edge',
    run,
    arms: Object.fromEntries(SHARED_ROI_ARMS.map(name => [name, arm()])),
    ...overrides,
  };
}

test('shared ROI benchmark: case plan and target selection are closed, ordered and defensive', () => {
  assert.equal(validateSharedRoiCasePlan(), true);
  assert.equal(SHARED_ROI_CASES.length, 4);
  assert.ok(SHARED_ROI_CASES.every(item => item.targetIds.length === 2 && item.localEvidence.length > 0));
  assert.throws(() => validateSharedRoiCasePlan([]), /empty/);
  assert.throws(() => validateSharedRoiCasePlan([SHARED_ROI_CASES[0], SHARED_ROI_CASES[0]]), /unique/);
  assert.throws(() => validateSharedRoiCasePlan([{ ...SHARED_ROI_CASES[0], targetIds: ['only-one'] }]), /2\.\.4/);
  assert.throws(() => validateSharedRoiCasePlan([{ ...SHARED_ROI_CASES[0], localEvidence: '' }]), /source metadata/);

  const truth = [...targets].reverse();
  const item = { ...SHARED_ROI_CASES[0], id: 'case-alpha-beta', targetIds: ['alpha', 'beta'] };
  const selected = selectSharedRoiTargets(item, truth);
  assert.deepEqual(selected.map(target => target.id), ['alpha', 'beta']);
  assert.notEqual(selected[0], truth[1]);
  assert.notEqual(selected[0]!.bbox, truth[1]!.bbox);
  assert.deepEqual(sharedRoiTargetBox(selected), { x0: 10, y0: 20, x1: 220, y1: 65 });
  assert.deepEqual(benchmarkSharedRoiCenter(selected, 800, 600), { x: 115 / 800, y: 42.5 / 600 });
  assert.equal(sharedRoiTargetBox([]), null);
  assert.throws(() => benchmarkSharedRoiCenter([], 800, 600), /invalid/);
  assert.throws(() => selectSharedRoiTargets(item, [targets[0]]), /exactly one target beta/);
  assert.throws(() => selectSharedRoiTargets(item, [targets[0], targets[0], targets[1]]), /exactly one target alpha/);
  assert.throws(() => selectSharedRoiTargets(item, [targets[0], { ...targets[1], label: '' }]), /valid ground-truth/);
});

test('shared ROI benchmark: multi-target scoring and summaries preserve target denominators', () => {
  const perfect = score(2);
  const partial = score(1, 1);
  assert.equal(perfect.groundTruthCount, 2);
  assert.equal(perfect.hitCount, 2);
  assert.equal(perfect.hitRate, 1);
  assert.equal(partial.hitCount, 1);
  assert.equal(partial.hitRate, 0.5);
  assert.equal(partial.falsePositiveCount, 1);
  const summary = summarizeSharedRoiScores([perfect, partial]);
  assert.equal(summary.runs, 2);
  assert.equal(summary.targetObservations, 4);
  assert.equal(summary.targetHits, 3);
  assert.equal(summary.targetHitRate, 0.75);
  assert.equal(summary.hitRate, 0.75);
  assert.equal(summarizeSharedRoiScores([]).targetHitRate, null);
});

test('shared ROI benchmark: arm summary joins target quality, request cost and shared Planner use', () => {
  const planned = arm({
    passCount: 2,
    requests: [
      request(),
      request({ width: 240, height: 90, tokens: 40, imageSha256: 'c'.repeat(64), promptSha256: 'd'.repeat(64), requestSha256: 'f'.repeat(64), cacheHit: true }),
    ],
    cacheHits: 1,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'shared-multi-target', roi: sharedPlan.roi, ok: true, strategy: 'vlm', elementCount: 2, result: { ok: true }, plan: sharedPlan },
    ],
    unresolvedLabels: ['Gamma'],
    latencyMs: 25,
    score: score(1),
  });
  const rows = [row(1, { arms: { ...row().arms, planned } })];
  const summary = summarizeSharedRoiArm(rows, 'planned');
  assert.equal(summary.runs, 1);
  assert.equal(summary.targetObservations, 2);
  assert.equal(summary.targetHits, 1);
  assert.equal(summary.targetHitRate, 0.5);
  assert.equal(summary.totalRequests, 2);
  assert.equal(summary.uncachedRequests, 1);
  assert.equal(summary.cacheHits, 1);
  assert.equal(summary.totalEstimatedTokens, 140);
  assert.equal(summary.totalUncachedEstimatedTokens, 100);
  assert.equal(summary.totalPasses, 2);
  assert.equal(summary.plannedPasses, 1);
  assert.equal(summary.sharedRoiPasses, 1);
  assert.equal(summary.unresolvedLabelObservations, 1);
  assert.deepEqual(summary.planReasons, { 'shared-multi-target': 1 });
  assert.deepEqual(summary.failureCodes, { 'unresolved-label': 1 });
  assert.deepEqual(summarizeSharedRoiArm(rows, 'single').failureCodes, {});
  assert.throws(() => summarizeSharedRoiArm(rows, 'residual'), /unknown shared-ROI arm/);
});

test('shared ROI benchmark: comparison reports quality and cost independently', () => {
  const baseline = summarizeSharedRoiArm([row(1, { arms: { ...row().arms, single: arm({ score: score(0) }) } })], 'single');
  const better = summarizeSharedRoiArm([row(1, { arms: { ...row().arms, single: arm({
    requests: [request(), request({ width: 240, height: 90, tokens: 40, imageSha256: 'c'.repeat(64), promptSha256: 'd'.repeat(64), requestSha256: 'f'.repeat(64) })],
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'shared-multi-target', roi: sharedPlan.roi, ok: true, strategy: 'vlm', elementCount: 2, result: { ok: true }, plan: sharedPlan },
    ],
    score: score(2),
    latencyMs: 20,
  }) } })], 'single');
  const comparison = compareSharedRoiArms(baseline, better);
  assert.equal(comparison.quality.verdict, 'improved');
  assert.equal(comparison.cost.verdict, 'higher');
  assert.equal(comparison.costDelta.averageRequests, 1);
  assert.equal(comparison.delta.targetHitRate, 1);
  assert.equal(compareSharedRoiArms(baseline, baseline).quality.verdict, 'tie');
  const healthy = summarizeSharedRoiArm([row()], 'single');
  assert.equal(compareSharedRoiArms(healthy, { ...healthy, targetHitRate: 0 }).quality.verdict, 'degraded');
});

test('shared ROI benchmark: row validation rejects missing arms, duplicates, bad requests and bad plans', () => {
  assert.equal(validateSharedRoiRunRows([row()]), true);
  assert.throws(() => validateSharedRoiRunRows([]), /empty/);
  assert.throws(() => validateSharedRoiRunRows([row(), row()]), /duplicate/);
  assert.throws(() => validateSharedRoiRunRows([row(1, { arms: { single: arm() } })]), /missing shared-ROI arm active/);
  assert.throws(() => validateSharedRoiRunRows([row(1, { arms: { ...row().arms, single: arm({
    requests: [request({ width: 0, height: 600, tokens: 1 })],
  }) } })]), /request metadata/);
  assert.throws(() => validateSharedRoiRunRows([row(1, { arms: { ...row().arms, single: arm({
    requests: [request({ requestSha256: '' })],
  }) } })]), /request metadata/);
  assert.throws(() => validateSharedRoiRunRows([row(1, { arms: { ...row().arms, single: arm({ cacheHits: 1 }) } })]), /cache-hit count mismatch/);
  assert.throws(() => validateSharedRoiRunRows([row(1, { arms: { ...row().arms, planned: arm({
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'shared-multi-target', roi: sharedPlan.roi, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true }, plan: { reason: 'bad' } },
    ],
  }) } })]), /invalid shared-ROI pass/);
});

test('shared ROI benchmark: candidate layer is optional, summarized separately and bound into digest', () => {
  const candidateArm = arm({
    rawScore: score(1, 1),
    candidateScore: score(1),
    candidateFilter: { candidateLabelCount: 2, inputCount: 2, outputCount: 1, removedCount: 1 },
    candidateElements: [prediction('Alpha', alphaBox)],
    rawElements: [prediction('Alpha', alphaBox), prediction('Extra')],
    elements: [prediction('Alpha', alphaBox)],
  });
  const rows = [row(1, { arms: { ...row().arms, single: candidateArm } })];
  assert.equal(validateSharedRoiRunRows(rows), true);
  const candidate = summarizeSharedRoiArm(rows, 'single', 'candidateScore');
  const raw = summarizeSharedRoiArm(rows, 'single', 'rawScore');
  assert.equal(candidate.targetHits, 1);
  assert.equal(candidate.falsePositiveRate, 0);
  assert.equal(raw.targetHits, 1);
  assert.equal(raw.falsePositiveRate, 0.5);
  const digest = sharedRoiEvidenceDigest(rows);
  const changed = [row(1, { arms: { ...row().arms, single: {
    ...candidateArm,
    candidateFilter: { candidateLabelCount: 2, inputCount: 2, outputCount: 1, removedCount: 0 },
  } } })];
  assert.throws(() => sharedRoiEvidenceDigest(changed), /candidate layer/);
  const changedPrediction = prediction('Beta', betaBox);
  const changedScore = [row(1, { arms: { ...row().arms, single: {
    ...candidateArm,
    candidateScore: scoreSharedRoiTargets(targets, [changedPrediction]),
    candidateElements: [changedPrediction],
  } } })];
  assert.notEqual(sharedRoiEvidenceDigest(changedScore), digest);
  assert.throws(() => summarizeSharedRoiArm(rows, 'single', 'bad' as never), /score layer/);
});

test('shared ROI benchmark: explicit alias layer preserves raw evidence and binds exact/alias/final digests', () => {
  assert.equal(validateSharedRoiCasePlan(SHARED_ROI_ALIAS_CASES), true);
  assert.ok(SHARED_ROI_ALIAS_CASES.every(item => item.candidateLabels?.length === 2));
  const exact = filterSharedRoiExactCandidateElements(
    [prediction('Alpha', alphaBox), prediction('Beta', betaBox)],
    ['Alpha Field', 'Beta Field'],
  );
  assert.deepEqual(exact.elements, []);
  assert.deepEqual(exact.filter, { candidateLabelCount: 2, inputCount: 2, outputCount: 0, removedCount: 2 });

  const candidateAliasReport = {
    groupCount: 2,
    aliasCount: 2,
    resolvedCandidateCount: 2,
    ambiguousCandidateCount: 0,
    applied: true,
    digest: 'c'.repeat(64),
  };
  const aliasArm = arm({
    rawScore: score(2),
    candidateScore: score(2),
    candidateFilter: { candidateLabelCount: 2, inputCount: 2, outputCount: 2, removedCount: 0 },
    candidateElements: [prediction('Alpha', alphaBox), prediction('Beta', betaBox)],
    exactCandidateScore: score(0),
    exactCandidateFilter: exact.filter,
    exactCandidateElements: exact.elements,
    candidateAlias: candidateAliasReport,
  });
  const rows = [row(1, {
    candidateLabels: ['Alpha Field', 'Beta Field'],
    candidateAliasSourceSha256: 'd'.repeat(64),
    arms: { ...row().arms, single: aliasArm },
  })];
  assert.equal(validateSharedRoiRunRows(rows), true);
  const summary = summarizeSharedRoiArm(rows, 'single');
  assert.equal(summary.exactCandidateObservations, 1);
  assert.equal(summary.exactCandidateRemovedElements, 2);
  assert.equal(summary.candidateAliasObservations, 1);
  assert.equal(summary.candidateAliasApplied, 1);
  assert.equal(summary.candidateAliasResolvedCandidates, 2);
  const digest = sharedRoiEvidenceDigest(rows);
  const changedSource = [row(1, {
    candidateLabels: ['Alpha Field', 'Beta Field'],
    candidateAliasSourceSha256: 'e'.repeat(64),
    arms: { ...row().arms, single: aliasArm },
  })];
  assert.notEqual(sharedRoiEvidenceDigest(changedSource), digest);
  const changedAlias = [row(1, {
    candidateLabels: ['Alpha Field', 'Beta Field'],
    candidateAliasSourceSha256: 'd'.repeat(64),
    arms: { ...row().arms, single: {
      ...aliasArm,
      candidateAlias: { ...candidateAliasReport, resolvedCandidateCount: 1 },
    } },
  })];
  assert.notEqual(sharedRoiEvidenceDigest(changedAlias), digest);
  assert.throws(() => validateSharedRoiRunRows([row(1, {
    candidateLabels: ['Alpha Field', 'Beta Field'],
    arms: { ...row().arms, single: aliasArm },
  })]), /candidate alias metadata/);
  assert.throws(() => validateSharedRoiRunRows([row(1, {
    candidateLabels: ['Alpha Field', 'Beta Field'],
    candidateAliasSourceSha256: 'd'.repeat(64),
    arms: { ...row().arms, single: { ...aliasArm, candidateAlias: { ...candidateAliasReport, ambiguousCandidateCount: 1 } } },
  })]), /candidate alias report/);
});

test('shared ROI benchmark: alias judging requires applied observations and no exact/alias/final regression', () => {
  const improved = { quality: { verdict: 'improved' } };
  const tie = { quality: { verdict: 'tie' } };
  const degraded = { quality: { verdict: 'degraded' } };
  assert.equal(judgeSharedRoiAliasComparisons([improved], [tie], 1, 1), 'PASS');
  assert.equal(judgeSharedRoiAliasComparisons([tie], [tie], 1, 1), 'INCONCLUSIVE');
  assert.equal(judgeSharedRoiAliasComparisons([degraded], [tie], 1, 1), 'FAIL');
  assert.equal(judgeSharedRoiAliasComparisons([improved], [degraded], 1, 1), 'FAIL');
  assert.equal(judgeSharedRoiAliasComparisons([improved], [tie], 0, 1), 'FAIL');
  assert.equal(judgeSharedRoiAliasComparisons([], [], 0, 0), 'INCONCLUSIVE');
});

test('shared ROI benchmark: local sufficiency is optional, summarized and bound into digest', () => {
  const sufficientArm = arm({
    localSufficiency: { candidateLabelCount: 2, uniqueVlmLabelCount: 2, uniqueLocalLabelCount: 2, sufficient: true, skippedPasses: 1 },
  });
  const rows = [row(1, { arms: { ...row().arms, single: sufficientArm } })];
  assert.equal(validateSharedRoiRunRows(rows), true);
  const summary = summarizeSharedRoiArm(rows, 'single');
  assert.equal(summary.localSufficiencyObservations, 1);
  assert.equal(summary.localSufficiencyPasses, 1);
  assert.equal(summary.localSufficiencySkippedPasses, 1);
  const digest = sharedRoiEvidenceDigest(rows);
  const changed = [row(1, { arms: { ...row().arms, single: {
    ...sufficientArm,
    localSufficiency: { candidateLabelCount: 2, uniqueVlmLabelCount: 2, uniqueLocalLabelCount: 2, sufficient: true, skippedPasses: 2 },
  } } })];
  assert.notEqual(sharedRoiEvidenceDigest(changed), digest);
  const invalid = [row(1, { arms: { ...row().arms, single: {
    ...sufficientArm,
    localSufficiency: { candidateLabelCount: 2, uniqueVlmLabelCount: 1, uniqueLocalLabelCount: 2, sufficient: true, skippedPasses: 1 },
  } } })];
  assert.throws(() => validateSharedRoiRunRows(invalid), /local sufficiency/);
});

test('shared ROI benchmark: local refinement repair counts are optional, summarized and bound into digest', () => {
  const localRefineReport = {
    refined: 1,
    rolePromoted: 0,
    unmatchedVlm: 0,
    unmatchedLocal: 0,
    ambiguous: 0,
    duplicateGroups: 1,
    consolidatedGroups: 1,
    consolidatedElements: 1,
    ambiguousDuplicateGroups: 0,
  };
  const repairedArm = arm({
    localRefine: localRefineReport,
  });
  const rows = [row(1, { arms: { ...row().arms, single: repairedArm } })];
  assert.equal(validateSharedRoiRunRows(rows), true);
  const summary = summarizeSharedRoiArm(rows, 'single');
  assert.equal(summary.localRefineObservations, 1);
  assert.equal(summary.localRefineRefined, 1);
  assert.equal(summary.localRefineDuplicateGroups, 1);
  assert.equal(summary.localRefineConsolidatedGroups, 1);
  assert.equal(summary.localRefineConsolidatedElements, 1);
  const digest = sharedRoiEvidenceDigest(rows);
  const changed = [row(1, { arms: { ...row().arms, single: {
    ...repairedArm,
    localRefine: { ...localRefineReport, consolidatedElements: 2 },
  } } })];
  assert.notEqual(sharedRoiEvidenceDigest(changed), digest);
  assert.throws(() => validateSharedRoiRunRows([row(1, { arms: { ...row().arms, single: {
    ...repairedArm,
    localRefine: { ...localRefineReport, refined: -1 },
  } } })]), /local refinement report/);
  assert.equal(judgeSharedRoiRepairComparisons([{ quality: { verdict: 'improved' } }]), 'PASS');
  assert.equal(judgeSharedRoiRepairComparisons([{ quality: { verdict: 'tie' } }]), 'INCONCLUSIVE');
  assert.equal(judgeSharedRoiRepairComparisons([{ quality: { verdict: 'degraded' } }]), 'FAIL');
});

test('shared ROI benchmark: evidence digest is canonical and sensitive to request, plan or element changes', () => {
  const rows = [row(2), row(1)];
  const digest = sharedRoiEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(sharedRoiEvidenceDigest([row(1), row(2)]), digest);
  const changedRequest = [row(1), row(2)];
  changedRequest[1]!.arms.single.requests[0]!.tokens = 101;
  assert.notEqual(sharedRoiEvidenceDigest(changedRequest), digest);
  const changedPlan = [row(1), row(2, { arms: { ...row(2).arms, planned: arm({
    passCount: 2,
    passes: [
      { index: 1, reason: 'initial', roi: null, ok: true, strategy: 'vlm', elementCount: 0, result: { ok: true } },
      { index: 2, reason: 'shared-multi-target', roi: sharedPlan.roi, ok: true, strategy: 'vlm', elementCount: 2, result: { ok: true }, plan: { ...sharedPlan, targetCount: 1 } },
    ],
  }) } })];
  assert.notEqual(sharedRoiEvidenceDigest(changedPlan), digest);
  const changedElement = [row(1), row(2)];
  changedElement[1]!.arms.single.elements[0]!.bbox = { x0: 1, y0: 2, x1: 3, y1: 4 };
  assert.notEqual(sharedRoiEvidenceDigest(changedElement), digest);
  assert.equal(judgeSharedRoiComparisons([]), 'INCONCLUSIVE');
  assert.equal(judgeSharedRoiComparisons([{ quality: { verdict: 'tie' } }], 1), 'INCONCLUSIVE');
  assert.equal(judgeSharedRoiComparisons([{ quality: { verdict: 'improved' } }], 0), 'INCONCLUSIVE');
  assert.equal(judgeSharedRoiComparisons([{ quality: { verdict: 'improved' } }], 1), 'PASS');
  assert.equal(judgeSharedRoiComparisons([{ quality: { verdict: 'improved' } }, { quality: { verdict: 'degraded' } }], 1), 'FAIL');
});
