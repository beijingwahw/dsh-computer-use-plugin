// Pure paired-A/B metrics for shared multi-target Active ROI grounding.
// No network, clock, filesystem, credentials, or model calls live here.
import { createHash } from 'node:crypto';
import {
  compareArmSummaries,
  scorePredictions,
  summarizeScores,
} from './groundingBenchmarkCore.mjs';

export const SHARED_ROI_ARMS = Object.freeze(['single', 'active', 'planned']);
export const SHARED_ROI_PLAN_REASONS = Object.freeze([
  'missing-label',
  'ambiguous',
  'low-confidence',
  'local-disagreement',
  'shared-multi-target',
]);
export const SHARED_ROI_CASES = Object.freeze([
  {
    id: 'edge-report-name-owner',
    family: 'edge',
    sourceRun: 6,
    image: 'bench/evidence/edge-grounding-real-screen/run-6-crop.png',
    groundTruth: 'bench/evidence/edge-grounding-real-screen/run-6-ground-truth.json',
    localEvidence: 'bench/evidence/edge-grounding-real-screen/run-6-local-evidence.json',
    targetIds: Object.freeze(['report-name', 'owner']),
    question: 'Find the REPORT NAME and OWNER input fields and return their bounding boxes.',
  },
  {
    id: 'edge-note-apply',
    family: 'edge',
    sourceRun: 6,
    image: 'bench/evidence/edge-grounding-real-screen/run-6-crop.png',
    groundTruth: 'bench/evidence/edge-grounding-real-screen/run-6-ground-truth.json',
    localEvidence: 'bench/evidence/edge-grounding-real-screen/run-6-local-evidence.json',
    targetIds: Object.freeze(['note', 'apply-report']),
    question: 'Find the NOTE input field and APPLY REPORT button and return their bounding boxes.',
  },
  {
    id: 'notepad-file-edit',
    family: 'notepad',
    sourceRun: 1,
    image: 'bench/evidence/notepad-grounding-real-screen/run-1.png',
    groundTruth: 'bench/evidence/notepad-grounding-real-screen/run-1-ground-truth.json',
    localEvidence: 'bench/evidence/notepad-grounding-real-screen/run-1-local-evidence.json',
    targetIds: Object.freeze(['文件', '编辑']),
    question: 'Find the 文件 and 编辑 menu items and return their bounding boxes.',
  },
  {
    id: 'notepad-new-tab-window',
    family: 'notepad',
    sourceRun: 1,
    image: 'bench/evidence/notepad-grounding-real-screen/run-1.png',
    groundTruth: 'bench/evidence/notepad-grounding-real-screen/run-1-ground-truth.json',
    localEvidence: 'bench/evidence/notepad-grounding-real-screen/run-1-local-evidence.json',
    targetIds: Object.freeze(['新建标签页', '新建窗口']),
    question: 'Find the 新建标签页 and 新建窗口 menu items and return their bounding boxes.',
  },
]);

const SHARED_ROI_ALIAS_CANDIDATE_LABELS = Object.freeze({
  'edge-report-name-owner': Object.freeze(['Report Name Field', 'Owner Field']),
  'edge-note-apply': Object.freeze(['Note Field', 'Apply Report Button']),
  'notepad-file-edit': Object.freeze(['File Menu', 'Edit Menu']),
  'notepad-new-tab-window': Object.freeze(['New Tab Menu', 'New Window Menu']),
});

export const SHARED_ROI_ALIAS_CASES = Object.freeze(SHARED_ROI_CASES.map(item => ({
  ...item,
  candidateLabels: SHARED_ROI_ALIAS_CANDIDATE_LABELS[item.id],
})));

function normalizeCandidateLabel(value) {
  return typeof value === 'string'
    ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 256)
    : '';
}

function validCandidateLabels(labels) {
  return Array.isArray(labels) && labels.length >= 2 && labels.length <= 4
    && labels.every(label => typeof label === 'string' && normalizeCandidateLabel(label) !== '')
    && new Set(labels.map(normalizeCandidateLabel)).size === labels.length;
}

export function filterSharedRoiExactCandidateElements(rawElements, candidateLabels) {
  if (!Array.isArray(rawElements) || !validCandidateLabels(candidateLabels)) {
    throw new Error('shared-ROI exact candidate filter has invalid inputs');
  }
  const keys = new Set(candidateLabels.map(normalizeCandidateLabel));
  const elements = rawElements.filter(element => keys.has(normalizeCandidateLabel(element?.label)))
    .map(element => ({
      ...element,
      ...(validBox(element?.bbox) ? { bbox: { ...element.bbox } } : {}),
    }));
  return {
    elements,
    filter: {
      candidateLabelCount: candidateLabels.length,
      inputCount: rawElements.length,
      outputCount: elements.length,
      removedCount: rawElements.length - elements.length,
    },
  };
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function validBox(box) {
  return Boolean(box)
    && ['x0', 'y0', 'x1', 'y1'].every(key => finite(box[key]))
    && box.x1 > box.x0 && box.y1 > box.y0;
}

function validScore(score) {
  return Boolean(score)
    && Number.isInteger(score.groundTruthCount) && score.groundTruthCount > 0
    && Number.isInteger(score.predictionCount) && score.predictionCount >= 0
    && Number.isInteger(score.hitCount) && score.hitCount >= 0
    && finite(score.hitRate) && score.hitRate >= 0 && score.hitRate <= 1
    && finite(score.labelMatchRate) && score.labelMatchRate >= 0 && score.labelMatchRate <= 1
    && (score.meanMatchedIou === null || finite(score.meanMatchedIou))
    && (score.meanMatchedCenterErrorPx === null || finite(score.meanMatchedCenterErrorPx))
    && (score.meanHitCenterErrorPx === null || finite(score.meanHitCenterErrorPx))
    && Number.isInteger(score.falsePositiveCount) && score.falsePositiveCount >= 0
    && finite(score.falsePositiveRate) && score.falsePositiveRate >= 0 && score.falsePositiveRate <= 1
    && Number.isInteger(score.highConfidencePredictionCount) && score.highConfidencePredictionCount >= 0
    && Number.isInteger(score.highConfidenceFalsePositiveCount) && score.highConfidenceFalsePositiveCount >= 0
    && finite(score.highConfidenceFalsePositiveRate) && score.highConfidenceFalsePositiveRate >= 0 && score.highConfidenceFalsePositiveRate <= 1
    && Array.isArray(score.hits) && Array.isArray(score.misses) && Array.isArray(score.falsePositives);
}

function validCandidateFilter(filter) {
  return Boolean(filter)
    && Number.isInteger(filter.candidateLabelCount) && filter.candidateLabelCount > 0
    && Number.isInteger(filter.inputCount) && filter.inputCount >= 0
    && Number.isInteger(filter.outputCount) && filter.outputCount >= 0
    && Number.isInteger(filter.removedCount) && filter.removedCount >= 0
    && filter.outputCount <= filter.inputCount
    && filter.removedCount === filter.inputCount - filter.outputCount;
}

function validLocalSufficiency(report) {
  return Boolean(report)
    && Number.isInteger(report.candidateLabelCount) && report.candidateLabelCount > 0
    && Number.isInteger(report.uniqueVlmLabelCount) && report.uniqueVlmLabelCount >= 0
    && Number.isInteger(report.uniqueLocalLabelCount) && report.uniqueLocalLabelCount >= 0
    && report.uniqueVlmLabelCount <= report.candidateLabelCount
    && report.uniqueLocalLabelCount <= report.candidateLabelCount
    && typeof report.sufficient === 'boolean'
    && report.sufficient === (report.uniqueVlmLabelCount === report.candidateLabelCount
      && report.uniqueLocalLabelCount === report.candidateLabelCount)
    && Number.isInteger(report.skippedPasses) && report.skippedPasses >= 0
    && (report.sufficient || report.skippedPasses === 0);
}

function validCandidateAliasReport(report) {
  return Boolean(report)
    && Number.isInteger(report.groupCount) && report.groupCount >= 0 && report.groupCount <= 64
    && Number.isInteger(report.aliasCount) && report.aliasCount >= 0 && report.aliasCount <= 1024
    && Number.isInteger(report.resolvedCandidateCount) && report.resolvedCandidateCount >= 0
    && Number.isInteger(report.ambiguousCandidateCount) && report.ambiguousCandidateCount >= 0
    && typeof report.applied === 'boolean'
    && (!report.applied || report.ambiguousCandidateCount === 0)
    && typeof report.digest === 'string' && /^[a-f0-9]{64}$/.test(report.digest);
}

function validLocalRefineReport(report) {
  if (!report) return false;
  const required = ['refined', 'rolePromoted', 'unmatchedVlm', 'unmatchedLocal', 'ambiguous'];
  if (!required.every(key => Number.isInteger(report[key]) && report[key] >= 0)) return false;
  const optional = ['duplicateGroups', 'consolidatedGroups', 'consolidatedElements', 'ambiguousDuplicateGroups'];
  return optional.every(key => report[key] === undefined || (Number.isInteger(report[key]) && report[key] >= 0));
}

function validPlanSummary(plan) {
  return Boolean(plan)
    && SHARED_ROI_PLAN_REASONS.includes(plan.reason)
    && validBox(plan.roi)
    && Number.isInteger(plan.targetCount) && plan.targetCount > 0 && plan.targetCount <= 8
    && Array.isArray(plan.signals) && plan.signals.length <= 8
    && plan.signals.every(signal => typeof signal === 'string')
    && finite(plan.score) && plan.score >= 0
    && finite(plan.informationGain) && plan.informationGain >= 0
    && finite(plan.cost) && plan.cost >= 0
    && Array.isArray(plan.notes) && plan.notes.length <= 8
    && plan.notes.every(note => typeof note === 'string');
}

function normalizeArms(arms) {
  const list = Array.isArray(arms) ? [...arms] : [...SHARED_ROI_ARMS];
  if (list.length === 0 || list.some(arm => !SHARED_ROI_ARMS.includes(arm)) || new Set(list).size !== list.length) {
    throw new Error('shared-ROI arms must be a nonempty unique subset of the closed arm set');
  }
  return list;
}

export function validateSharedRoiCasePlan(cases = SHARED_ROI_CASES) {
  if (!Array.isArray(cases) || cases.length === 0) throw new Error('shared-ROI case plan is empty');
  const ids = new Set();
  for (const item of cases) {
    if (!item || typeof item.id !== 'string' || item.id.trim() === '' || ids.has(item.id)) {
      throw new Error('shared-ROI case ids must be nonempty and unique');
    }
    ids.add(item.id);
    if (!['edge', 'notepad'].includes(item.family)) throw new Error(`unsupported shared-ROI family: ${item.family}`);
    if (!Number.isInteger(item.sourceRun) || item.sourceRun < 1
        || typeof item.image !== 'string' || item.image === ''
        || typeof item.groundTruth !== 'string' || item.groundTruth === ''
        || typeof item.localEvidence !== 'string' || item.localEvidence === ''
        || typeof item.question !== 'string' || item.question === '') {
      throw new Error(`shared-ROI case ${item.id} has invalid source metadata`);
    }
    if (!Array.isArray(item.targetIds) || item.targetIds.length < 2 || item.targetIds.length > 4
        || item.targetIds.some(id => typeof id !== 'string' || id === '')
        || new Set(item.targetIds).size !== item.targetIds.length) {
      throw new Error(`shared-ROI case ${item.id} must have 2..4 unique target ids`);
    }
    if (item.candidateLabels !== undefined && !validCandidateLabels(item.candidateLabels)) {
      throw new Error(`shared-ROI case ${item.id} has invalid candidate labels`);
    }
  }
  return true;
}

export function selectSharedRoiTargets(item, truth) {
  if (!Array.isArray(truth)) throw new Error('shared-ROI ground truth must be an array');
  if (!item || !Array.isArray(item.targetIds) || item.targetIds.length === 0) {
    throw new Error('shared-ROI target selection has invalid case metadata');
  }
  const targets = item.targetIds.map(id => {
    const matches = truth.filter(target => target?.id === id);
    if (matches.length !== 1) throw new Error(`shared-ROI case ${item.id} must have exactly one target ${id}`);
    return matches[0];
  });
  if (targets.some(target => !validBox(target?.bbox) || typeof target.label !== 'string' || target.label.trim() === '')) {
    throw new Error(`shared-ROI case ${item.id} is missing a valid ground-truth target`);
  }
  return targets.map(target => ({ ...target, bbox: { ...target.bbox } }));
}

export function sharedRoiTargetBox(targets) {
  if (!Array.isArray(targets) || targets.length === 0 || targets.some(target => !validBox(target?.bbox))) return null;
  return {
    x0: Math.min(...targets.map(target => target.bbox.x0)),
    y0: Math.min(...targets.map(target => target.bbox.y0)),
    x1: Math.max(...targets.map(target => target.bbox.x1)),
    y1: Math.max(...targets.map(target => target.bbox.y1)),
  };
}

export function benchmarkSharedRoiCenter(targets, width, height) {
  const box = sharedRoiTargetBox(targets);
  if (!box || !finite(width) || !finite(height) || width <= 0 || height <= 0) {
    throw new Error('shared-ROI target or image dimensions are invalid');
  }
  return { x: (box.x0 + box.x1) / 2 / width, y: (box.y0 + box.y1) / 2 / height };
}

export function scoreSharedRoiTargets(targets, predictions) {
  return scorePredictions(targets, predictions);
}

export function summarizeSharedRoiScores(scores) {
  const rows = Array.isArray(scores) ? scores : [];
  const base = summarizeScores(rows);
  const targetObservations = rows.reduce((sum, row) => sum + (Number.isInteger(row?.groundTruthCount) ? row.groundTruthCount : 0), 0);
  const targetHits = rows.reduce((sum, row) => sum + (Number.isInteger(row?.hitCount) ? row.hitCount : 0), 0);
  return {
    ...base,
    targetObservations,
    targetHits,
    targetHitRate: targetObservations > 0 ? targetHits / targetObservations : null,
  };
}

function failureCodesFor(arm, armName) {
  const codes = [];
  if (arm?.ok !== true || !validScore(arm?.score)) codes.push('request-failure');
  if ((arm?.passes ?? []).some(pass => pass?.result?.ok === false)) codes.push('optional-pass-failure');
  if (Array.isArray(arm?.unresolvedLabels) && arm.unresolvedLabels.length > 0) codes.push('unresolved-label');
  const plans = (arm?.passes ?? []).map(pass => pass?.plan).filter(Boolean);
  if (plans.some(plan => !validPlanSummary(plan))) codes.push('invalid-plan');
  if (armName === 'planned' && arm?.passCount > 1 && plans.length === 0) codes.push('missing-plan');
  return [...new Set(codes)].sort();
}

function countBy(values) {
  const out = {};
  for (const value of [...values].sort()) out[value] = (out[value] ?? 0) + 1;
  return out;
}

export function summarizeSharedRoiArm(rows, arm, scoreKey = 'score') {
  if (!SHARED_ROI_ARMS.includes(arm)) throw new Error(`unknown shared-ROI arm: ${String(arm)}`);
  if (!['score', 'rawScore', 'candidateScore', 'exactCandidateScore'].includes(scoreKey)) {
    throw new Error(`unknown shared-ROI score layer: ${String(scoreKey)}`);
  }
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arms?.[arm]);
  const requests = valid.flatMap(row => Array.isArray(row.arms[arm].requests) ? row.arms[arm].requests : []);
  const uncachedRequests = requests.filter(request => request?.cacheHit === false);
  const cacheHits = requests.filter(request => request?.cacheHit === true).length;
  const passes = valid.flatMap(row => Array.isArray(row.arms[arm].passes) ? row.arms[arm].passes : []);
  const plans = passes.map(pass => pass.plan).filter(Boolean);
  const totalEstimatedTokens = requests.reduce((sum, request) => sum + (finite(request?.tokens) ? request.tokens : 0), 0);
  const totalUncachedEstimatedTokens = uncachedRequests.reduce((sum, request) => sum + (finite(request?.tokens) ? request.tokens : 0), 0);
  return {
    ...summarizeSharedRoiScores(valid.map(row => row.arms[arm][scoreKey])),
    totalRequests: requests.length,
    averageRequests: valid.length > 0 ? requests.length / valid.length : null,
    uncachedRequests: uncachedRequests.length,
    averageUncachedRequests: valid.length > 0 ? uncachedRequests.length / valid.length : null,
    cacheHits,
    averageCacheHits: valid.length > 0 ? cacheHits / valid.length : null,
    totalPasses: passes.length,
    averagePasses: valid.length > 0 ? passes.length / valid.length : null,
    totalEstimatedTokens,
    averageEstimatedTokens: valid.length > 0 ? totalEstimatedTokens / valid.length : null,
    totalUncachedEstimatedTokens,
    averageUncachedEstimatedTokens: valid.length > 0 ? totalUncachedEstimatedTokens / valid.length : null,
    averageLatencyMs: mean(valid.map(row => row.arms[arm].latencyMs).filter(finite)),
    localSufficiencyObservations: valid.filter(row => row.arms[arm].localSufficiency !== undefined).length,
    localSufficiencyPasses: valid.filter(row => row.arms[arm].localSufficiency?.sufficient === true).length,
    localSufficiencySkippedPasses: valid.reduce((sum, row) => sum + (row.arms[arm].localSufficiency?.skippedPasses ?? 0), 0),
    exactCandidateObservations: valid.filter(row => row.arms[arm].exactCandidateScore !== undefined).length,
    exactCandidateRemovedElements: valid.reduce((sum, row) => sum + (row.arms[arm].exactCandidateFilter?.removedCount ?? 0), 0),
    candidateRemovedElements: valid.reduce((sum, row) => sum + (row.arms[arm].candidateFilter?.removedCount ?? 0), 0),
    candidateAliasObservations: valid.filter(row => row.arms[arm].candidateAlias !== undefined).length,
    candidateAliasApplied: valid.filter(row => row.arms[arm].candidateAlias?.applied === true).length,
    candidateAliasGroups: valid.reduce((sum, row) => sum + (row.arms[arm].candidateAlias?.groupCount ?? 0), 0),
    candidateAliasAliases: valid.reduce((sum, row) => sum + (row.arms[arm].candidateAlias?.aliasCount ?? 0), 0),
    candidateAliasResolvedCandidates: valid.reduce((sum, row) => sum + (row.arms[arm].candidateAlias?.resolvedCandidateCount ?? 0), 0),
    candidateAliasAmbiguousCandidates: valid.reduce((sum, row) => sum + (row.arms[arm].candidateAlias?.ambiguousCandidateCount ?? 0), 0),
    localRefineObservations: valid.filter(row => row.arms[arm].localRefine !== undefined).length,
    localRefineRefined: valid.reduce((sum, row) => sum + (row.arms[arm].localRefine?.refined ?? 0), 0),
    localRefineDuplicateGroups: valid.reduce((sum, row) => sum + (row.arms[arm].localRefine?.duplicateGroups ?? 0), 0),
    localRefineConsolidatedGroups: valid.reduce((sum, row) => sum + (row.arms[arm].localRefine?.consolidatedGroups ?? 0), 0),
    localRefineConsolidatedElements: valid.reduce((sum, row) => sum + (row.arms[arm].localRefine?.consolidatedElements ?? 0), 0),
    localRefineAmbiguousDuplicateGroups: valid.reduce((sum, row) => sum + (row.arms[arm].localRefine?.ambiguousDuplicateGroups ?? 0), 0),
    localRefineAmbiguous: valid.reduce((sum, row) => sum + (row.arms[arm].localRefine?.ambiguous ?? 0), 0),
    plannedPasses: plans.length,
    sharedRoiPasses: plans.filter(plan => plan.targetCount > 1).length,
    unresolvedLabelObservations: valid.filter(row => Array.isArray(row.arms[arm].unresolvedLabels)
      && row.arms[arm].unresolvedLabels.length > 0).length,
    planReasons: countBy(plans.map(plan => plan.reason)),
    failureCodes: countBy(valid.flatMap(row => failureCodesFor(row.arms[arm], arm))),
  };
}

export function compareSharedRoiArms(baseline, candidate) {
  const quality = compareArmSummaries(baseline, candidate);
  quality.delta.targetHitRate = finite(baseline?.targetHitRate) && finite(candidate?.targetHitRate)
    ? candidate.targetHitRate - baseline.targetHitRate
    : null;
  const degraded = (finite(quality.delta.hitRate) && quality.delta.hitRate < 0)
    || (finite(quality.delta.targetHitRate) && quality.delta.targetHitRate < 0)
    || (finite(quality.delta.meanMatchedIou) && quality.delta.meanMatchedIou < 0)
    || (finite(quality.delta.falsePositiveRate) && quality.delta.falsePositiveRate > 0)
    || (finite(quality.delta.highConfidenceFalsePositiveRate) && quality.delta.highConfidenceFalsePositiveRate > 0);
  const improved = (finite(quality.delta.hitRate) && quality.delta.hitRate > 0)
    || (finite(quality.delta.targetHitRate) && quality.delta.targetHitRate > 0)
    || (finite(quality.delta.meanMatchedIou) && quality.delta.meanMatchedIou > 0)
    || (finite(quality.delta.falsePositiveRate) && quality.delta.falsePositiveRate < 0)
    || (finite(quality.delta.highConfidenceFalsePositiveRate) && quality.delta.highConfidenceFalsePositiveRate < 0);
  quality.quality.verdict = degraded ? 'degraded' : improved ? 'improved' : 'tie';
  const costKeys = ['averageRequests', 'averagePasses', 'averageEstimatedTokens', 'averageLatencyMs'];
  const costDelta = Object.fromEntries(costKeys.map(key => [key,
    finite(baseline?.[key]) && finite(candidate?.[key]) ? candidate[key] - baseline[key] : null,
  ]));
  const comparable = costKeys.filter(key => finite(costDelta[key]));
  const lower = comparable.length > 0 && comparable.every(key => costDelta[key] < 0);
  const higher = comparable.length > 0 && comparable.every(key => costDelta[key] > 0);
  const tie = comparable.length > 0 && comparable.every(key => Math.abs(costDelta[key]) < 1e-12);
  return {
    ...quality,
    costDelta,
    cost: {
      verdict: lower ? 'lower' : higher ? 'higher' : tie ? 'tie' : 'mixed',
      requestsNonDecreasing: finite(costDelta.averageRequests) ? costDelta.averageRequests >= 0 : null,
      tokensNonDecreasing: finite(costDelta.averageEstimatedTokens) ? costDelta.averageEstimatedTokens >= 0 : null,
    },
  };
}

export function validateSharedRoiRunRows(rows, arms = SHARED_ROI_ARMS) {
  const expectedArms = normalizeArms(arms);
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('shared-ROI run rows are empty');
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.caseId !== 'string' || row.caseId.trim() === ''
        || !Number.isInteger(row.run) || row.run < 1 || !row.arms || typeof row.arms !== 'object') {
      throw new Error('shared-ROI row identity is invalid');
    }
    const key = `${row.caseId}\u0000${row.run}`;
    if (seen.has(key)) throw new Error(`duplicate shared-ROI row: ${row.caseId}:${row.run}`);
    seen.add(key);
    const hasCandidateLabels = row.candidateLabels !== undefined;
    const hasAliasSource = row.candidateAliasSourceSha256 !== undefined;
    const aliasMetadataValid = !hasCandidateLabels || (
      validCandidateLabels(row.candidateLabels)
      && typeof row.candidateAliasSourceSha256 === 'string'
      && /^[a-f0-9]{64}$/.test(row.candidateAliasSourceSha256)
    );
    if (hasCandidateLabels !== hasAliasSource || !aliasMetadataValid) {
      throw new Error(`invalid shared-ROI candidate alias metadata for ${row.caseId}:${row.run}`);
    }
    for (const armName of expectedArms) {
      const arm = row.arms[armName];
      if (!arm || typeof arm !== 'object') throw new Error(`missing shared-ROI arm ${armName} for ${row.caseId}:${row.run}`);
      if (typeof arm.ok !== 'boolean' || !Number.isInteger(arm.passCount) || arm.passCount < 0
          || !Array.isArray(arm.passes) || arm.passes.length !== arm.passCount
          || !Array.isArray(arm.requests) || !Array.isArray(arm.unresolvedLabels)
          || !Number.isInteger(arm.cacheHits) || arm.cacheHits < 0
          || !validScore(arm.score) || !validScore(arm.rawScore)) {
        throw new Error(`malformed shared-ROI arm ${armName} for ${row.caseId}:${row.run}`);
      }
      const hasCandidateLayer = arm.candidateScore !== undefined || arm.candidateElements !== undefined || arm.candidateFilter !== undefined;
      if (hasCandidateLayer && (!validScore(arm.candidateScore) || !Array.isArray(arm.candidateElements)
          || !validCandidateFilter(arm.candidateFilter)
          || arm.candidateFilter.outputCount !== arm.candidateElements.length
          || arm.candidateScore.predictionCount !== arm.candidateElements.length)) {
        throw new Error(`invalid shared-ROI candidate layer for ${row.caseId}:${row.run}:${armName}`);
      }
      const hasExactCandidateLayer = arm.exactCandidateScore !== undefined
        || arm.exactCandidateElements !== undefined || arm.exactCandidateFilter !== undefined;
      if (hasExactCandidateLayer && (!validScore(arm.exactCandidateScore) || !Array.isArray(arm.exactCandidateElements)
          || !validCandidateFilter(arm.exactCandidateFilter)
          || arm.exactCandidateFilter.outputCount !== arm.exactCandidateElements.length
          || arm.exactCandidateScore.predictionCount !== arm.exactCandidateElements.length
          || !Array.isArray(arm.rawElements) || arm.exactCandidateFilter.inputCount !== arm.rawElements.length
          || !hasCandidateLabels || arm.exactCandidateFilter.candidateLabelCount !== row.candidateLabels.length)) {
        throw new Error(`invalid shared-ROI exact candidate layer for ${row.caseId}:${row.run}:${armName}`);
      }
      if (arm.candidateAlias !== undefined && (!validCandidateAliasReport(arm.candidateAlias)
          || !hasCandidateLayer || !hasExactCandidateLayer || !hasCandidateLabels
          || arm.candidateAlias.resolvedCandidateCount + arm.candidateAlias.ambiguousCandidateCount > row.candidateLabels.length)) {
        throw new Error(`invalid shared-ROI candidate alias report for ${row.caseId}:${row.run}:${armName}`);
      }
      if (arm.localRefine !== undefined && !validLocalRefineReport(arm.localRefine)) {
        throw new Error(`invalid shared-ROI local refinement report for ${row.caseId}:${row.run}:${armName}`);
      }
      if (arm.localSufficiency !== undefined && (!validLocalSufficiency(arm.localSufficiency)
          || arm.localSufficiency.candidateLabelCount !== arm.score.groundTruthCount)) {
        throw new Error(`invalid shared-ROI local sufficiency for ${row.caseId}:${row.run}:${armName}`);
      }
      if (!finite(arm.latencyMs) || arm.latencyMs < 0) throw new Error(`invalid shared-ROI latency for ${row.caseId}:${row.run}:${armName}`);
      let observedCacheHits = 0;
      for (const request of arm.requests) {
        if (!request || !Number.isInteger(request.width) || request.width < 1
            || !Number.isInteger(request.height) || request.height < 1
            || !Number.isInteger(request.tokens) || request.tokens < 0
            || typeof request.imageSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.imageSha256)
            || typeof request.promptSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.promptSha256)
            || typeof request.requestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.requestSha256)
            || typeof request.cacheHit !== 'boolean') {
          throw new Error(`invalid shared-ROI request metadata for ${row.caseId}:${row.run}:${armName}`);
        }
        if (request.cacheHit) observedCacheHits++;
      }
      if (observedCacheHits !== arm.cacheHits) throw new Error(`shared-ROI cache-hit count mismatch for ${row.caseId}:${row.run}:${armName}`);
      for (const pass of arm.passes) {
        if (!pass || !Number.isInteger(pass.index) || pass.index < 1
            || typeof pass.reason !== 'string' || pass.reason === ''
            || !(pass.roi === null || validBox(pass.roi))
            || typeof pass.ok !== 'boolean' || typeof pass.strategy !== 'string'
            || !Number.isInteger(pass.elementCount) || pass.elementCount < 0
            || !pass.result || typeof pass.result.ok !== 'boolean'
            || (pass.plan !== undefined && pass.plan !== null && !validPlanSummary(pass.plan))) {
          throw new Error(`invalid shared-ROI pass for ${row.caseId}:${row.run}:${armName}`);
        }
      }
    }
  }
  return true;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function elementProjection(element) {
  if (!element || typeof element !== 'object') return null;
  return {
    label: typeof element.label === 'string' ? element.label : '',
    role: typeof element.role === 'string' ? element.role : '',
    bbox: validBox(element.bbox) ? { ...element.bbox } : null,
    confidence: finite(element.confidence) ? element.confidence : null,
    source: typeof element.source === 'string' ? element.source : '',
  };
}

export function sharedRoiEvidenceDigest(rows, arms = SHARED_ROI_ARMS) {
  const expectedArms = normalizeArms(arms);
  validateSharedRoiRunRows(rows, expectedArms);
  const projection = [...rows].sort((a, b) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : a.run - b.run)
    .map(row => ({
      caseId: row.caseId,
      family: row.family,
      run: row.run,
      ...(row.candidateLabels !== undefined ? {
        candidateLabels: [...row.candidateLabels],
        candidateAliasSourceSha256: row.candidateAliasSourceSha256,
      } : {}),
      arms: Object.fromEntries(expectedArms.map(armName => [armName, {
        ok: row.arms[armName].ok,
        passCount: row.arms[armName].passCount,
        cacheHits: row.arms[armName].cacheHits,
        requests: row.arms[armName].requests.map(request => ({
          width: request.width,
          height: request.height,
          tokens: request.tokens,
          imageSha256: request.imageSha256,
          promptSha256: request.promptSha256,
          requestSha256: request.requestSha256,
          cacheHit: request.cacheHit,
        })),
        passes: row.arms[armName].passes.map(pass => ({
          index: pass.index,
          reason: pass.reason,
          roi: pass.roi,
          ok: pass.ok,
          strategy: pass.strategy,
          elementCount: pass.elementCount,
          plan: pass.plan ?? null,
        })),
        unresolvedLabels: [...row.arms[armName].unresolvedLabels].sort(),
        rawScore: row.arms[armName].rawScore,
        score: row.arms[armName].score,
        ...(row.arms[armName].candidateScore !== undefined ? {
          candidateScore: row.arms[armName].candidateScore,
          candidateFilter: row.arms[armName].candidateFilter,
          candidateElements: (Array.isArray(row.arms[armName].candidateElements) ? row.arms[armName].candidateElements : []).map(elementProjection),
        } : {}),
        ...(row.arms[armName].exactCandidateScore !== undefined ? {
          exactCandidateScore: row.arms[armName].exactCandidateScore,
          exactCandidateFilter: row.arms[armName].exactCandidateFilter,
          exactCandidateElements: (Array.isArray(row.arms[armName].exactCandidateElements) ? row.arms[armName].exactCandidateElements : []).map(elementProjection),
        } : {}),
        ...(row.arms[armName].candidateAlias !== undefined ? { candidateAlias: row.arms[armName].candidateAlias } : {}),
        ...(row.arms[armName].localRefine !== undefined ? { localRefine: row.arms[armName].localRefine } : {}),
        ...(row.arms[armName].localSufficiency !== undefined ? { localSufficiency: row.arms[armName].localSufficiency } : {}),
        rawElements: (Array.isArray(row.arms[armName].rawElements) ? row.arms[armName].rawElements : []).map(elementProjection),
        elements: (Array.isArray(row.arms[armName].elements) ? row.arms[armName].elements : []).map(elementProjection),
      }])),
    }));
  return createHash('sha256').update(JSON.stringify(canonical(projection))).digest('hex');
}

export function judgeSharedRoiComparisons(comparisons, sharedRoiPasses = 0) {
  const list = Array.isArray(comparisons) ? comparisons.filter(Boolean) : [];
  if (list.length === 0) return 'INCONCLUSIVE';
  if (list.some(item => item?.quality?.verdict === 'degraded')) return 'FAIL';
  if (!Number.isInteger(sharedRoiPasses) || sharedRoiPasses < 1) return 'INCONCLUSIVE';
  if (list.some(item => item?.quality?.verdict === 'improved')) return 'PASS';
  return 'INCONCLUSIVE';
}

export function judgeSharedRoiAliasComparisons(
  exactToAliasComparisons,
  aliasToFinalComparisons,
  aliasAppliedObservations = 0,
  totalObservations = 0,
) {
  if (!Number.isInteger(totalObservations) || totalObservations < 1) return 'INCONCLUSIVE';
  if (!Number.isInteger(aliasAppliedObservations) || aliasAppliedObservations !== totalObservations) return 'FAIL';
  const candidate = Array.isArray(exactToAliasComparisons) ? exactToAliasComparisons.filter(Boolean) : [];
  const final = Array.isArray(aliasToFinalComparisons) ? aliasToFinalComparisons.filter(Boolean) : [];
  if (candidate.length === 0 || final.length === 0) return 'INCONCLUSIVE';
  if (candidate.some(item => item?.quality?.verdict === 'degraded')
      || final.some(item => item?.quality?.verdict === 'degraded')) return 'FAIL';
  if (candidate.some(item => item?.quality?.verdict === 'improved')) return 'PASS';
  return 'INCONCLUSIVE';
}

export function judgeSharedRoiRepairComparisons(comparisons) {
  const list = Array.isArray(comparisons) ? comparisons.filter(Boolean) : [];
  if (list.length === 0) return 'INCONCLUSIVE';
  if (list.some(item => item?.quality?.verdict === 'degraded')) return 'FAIL';
  if (list.some(item => item?.quality?.verdict === 'improved')) return 'PASS';
  return 'INCONCLUSIVE';
}
