// Pure paired-A/B metrics for Active ROI and predictive-residual grounding.
// No network, clock, filesystem, credentials, or model calls live here.
import { createHash } from 'node:crypto';
import {
  compareBenchmarkArmSummaries,
  summarizeBenchmarkScores,
} from './semanticFoveaBenchmarkCore.mjs';

export const ACTIVE_ROI_ARMS = Object.freeze(['single', 'active', 'planned', 'residual']);
export const LEGACY_ACTIVE_ROI_ARMS = Object.freeze(['single', 'active']);
export const FOVEA_FOCUS_ARMS = Object.freeze(['single', 'active', 'planned', 'fovea']);
export const FOVEA_FOCUS_PLAN_REASONS = Object.freeze(['fovea-width', 'fovea-depth', 'fovea-consistency']);
export const ACTIVE_ROI_PLAN_REASONS = Object.freeze([
  'missing-label',
  'ambiguous',
  'low-confidence',
  'local-disagreement',
  'shared-multi-target',
  'predictive-residual',
]);
export const ACTIVE_ROI_SIGNALS = Object.freeze([
  'missing-label',
  'ambiguous',
  'low-confidence',
  'local-disagreement',
  'predictive-residual',
  'fovea-prior',
]);
export const ACTIVE_ROI_FAILURE_CODES = Object.freeze([
  'request-failure',
  'optional-pass-failure',
  'unresolved-label',
  'missing-plan',
  'residual-not-used',
  'invalid-plan',
  'missing-fovea-plan',
  'invalid-fovea-report',
]);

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
    && typeof score.hit === 'boolean'
    && typeof score.labelMatched === 'boolean'
    && typeof score.ok === 'boolean'
    && finite(score.targetIou) && score.targetIou >= 0 && score.targetIou <= 1
    && (score.centerErrorPx === null || (finite(score.centerErrorPx) && score.centerErrorPx >= 0))
    && Number.isInteger(score.predictionCount) && score.predictionCount >= 0
    && (score.matchedPredictionIndex === null
      || (Number.isInteger(score.matchedPredictionIndex) && score.matchedPredictionIndex >= 0));
}

function validPlanSummary(plan) {
  return Boolean(plan)
    && ACTIVE_ROI_PLAN_REASONS.includes(plan.reason)
    && validBox(plan.roi)
    && Number.isInteger(plan.targetCount) && plan.targetCount >= 1 && plan.targetCount <= 8
    && Array.isArray(plan.signals) && plan.signals.length <= 8
    && plan.signals.every(signal => ACTIVE_ROI_SIGNALS.includes(signal))
    && finite(plan.score) && plan.score >= 0
    && finite(plan.informationGain) && plan.informationGain >= 0
    && finite(plan.cost) && plan.cost >= 0
    && Array.isArray(plan.notes) && plan.notes.length <= 8
    && plan.notes.every(note => typeof note === 'string');
}

function validActiveMergeReport(report) {
  const keys = ['comparisons', 'primaryRetained', 'secondaryAdopted', 'secondaryAdded', 'confidenceImproved', 'locallyVerified'];
  return Boolean(report)
    && keys.every(key => Number.isInteger(report[key]) && report[key] >= 0)
    && report.comparisons === report.primaryRetained + report.secondaryAdopted
    && report.secondaryAdopted <= report.confidenceImproved + report.locallyVerified;
}

function validFoveaFocusReport(report) {
  return Boolean(report)
    && Number.isInteger(report.sampleCount) && report.sampleCount >= 1
    && Number.isInteger(report.usedSampleCount) && report.usedSampleCount >= 1 && report.usedSampleCount <= 64
    && Number.isInteger(report.omittedSampleCount) && report.omittedSampleCount >= 0
    && report.sampleCount === report.usedSampleCount + report.omittedSampleCount
    && Number.isInteger(report.clusterCount) && report.clusterCount >= 1
    && Number.isInteger(report.omittedClusterCount) && report.omittedClusterCount >= 0
    && Number.isInteger(report.widthCandidates) && report.widthCandidates >= 1 && report.widthCandidates <= 8
    && typeof report.selectedClusterId === 'string' && /^c[1-8]$/.test(report.selectedClusterId)
    && Number.isInteger(report.depth) && report.depth >= 1
    && Number.isInteger(report.maxDepth) && report.maxDepth >= report.depth && report.maxDepth <= 3
    && finite(report.consistency) && report.consistency >= 0 && report.consistency <= 1
    && finite(report.densityWarp) && report.densityWarp >= 1 && report.densityWarp <= 1.8
    && finite(report.roiAreaRatio) && report.roiAreaRatio > 0 && report.roiAreaRatio <= 1
    && Array.isArray(report.notes) && report.notes.length <= 8
    && report.notes.every(note => typeof note === 'string');
}

/** Project a FoveaFocus report to a secret-safe, label-free audit summary. */
export function summarizeFoveaFocusReport(report) {
  if (!report || typeof report !== 'object') return null;
  const summary = {
    sampleCount: report.sampleCount,
    usedSampleCount: report.usedSampleCount,
    omittedSampleCount: report.omittedSampleCount,
    clusterCount: report.clusterCount,
    omittedClusterCount: report.omittedClusterCount,
    widthCandidates: report.widthCandidates,
    selectedClusterId: report.selectedClusterId,
    depth: report.depth,
    maxDepth: report.maxDepth,
    consistency: report.consistency,
    densityWarp: report.densityWarp,
    roiAreaRatio: report.roiAreaRatio,
    notes: Array.isArray(report.notes) ? report.notes.filter(note => typeof note === 'string').slice(0, 8) : [],
  };
  return validFoveaFocusReport(summary) ? summary : null;
}

function normalizeArms(arms) {
  const list = Array.isArray(arms) ? [...arms] : [...ACTIVE_ROI_ARMS];
  const allowed = new Set([...ACTIVE_ROI_ARMS, ...FOVEA_FOCUS_ARMS]);
  if (list.length === 0 || list.some(arm => !allowed.has(arm)) || new Set(list).size !== list.length) {
    throw new Error('active-ROI/FoveaFocus arms must be a nonempty unique subset of the closed arm set');
  }
  return list;
}

/** Project a planner result to a secret-safe, label-free audit summary. */
export function summarizeActiveRoiPlan(plan) {
  if (!plan || typeof plan !== 'object') return null;
  const reason = ACTIVE_ROI_PLAN_REASONS.includes(plan.reason) ? plan.reason : null;
  const roi = validBox(plan.roi) ? { ...plan.roi } : null;
  const targets = Array.isArray(plan.targets) ? plan.targets : [];
  const signals = [...new Set(targets.flatMap(target => Array.isArray(target?.signals) ? target.signals : []))]
    .filter(signal => ACTIVE_ROI_SIGNALS.includes(signal))
    .sort();
  const notes = Array.isArray(plan.notes) ? plan.notes.filter(note => typeof note === 'string').slice(0, 8) : [];
  const summary = {
    reason,
    roi,
    targetCount: targets.length,
    signals,
    score: finite(plan.score) ? plan.score : null,
    informationGain: finite(plan.informationGain) ? plan.informationGain : null,
    cost: finite(plan.cost) ? plan.cost : null,
    notes,
  };
  return validPlanSummary(summary) ? summary : null;
}

function failureCodesFor(arm, armName) {
  const codes = [];
  if (arm?.ok !== true || arm?.score?.ok !== true) codes.push('request-failure');
  if ((arm?.passes ?? []).some(pass => pass?.result?.ok === false)) codes.push('optional-pass-failure');
  if (Array.isArray(arm?.unresolvedLabels) && arm.unresolvedLabels.length > 0) codes.push('unresolved-label');
  const plans = (arm?.passes ?? []).map(pass => pass?.plan).filter(Boolean);
  if (plans.some(plan => !validPlanSummary(plan))) codes.push('invalid-plan');
  if ((armName === 'planned' || armName === 'residual') && arm?.passCount > 1 && plans.length === 0) codes.push('missing-plan');
  if (armName === 'residual' && !(arm?.passes ?? []).some(pass =>
    pass?.plan?.signals?.includes('predictive-residual'))) codes.push('residual-not-used');
  const foveaReports = (arm?.passes ?? []).map(pass => pass?.fovea).filter(Boolean);
  if (foveaReports.some(report => !validFoveaFocusReport(report))) codes.push('invalid-fovea-report');
  if (armName === 'fovea' && arm?.passCount > 1 && foveaReports.length === 0) codes.push('missing-fovea-plan');
  return [...new Set(codes)].sort();
}

function countBy(values) {
  const out = {};
  for (const value of [...values].sort()) out[value] = (out[value] ?? 0) + 1;
  return out;
}

export function summarizeActiveRoiArm(rows, arm) {
  if (![...ACTIVE_ROI_ARMS, ...FOVEA_FOCUS_ARMS].includes(arm)) throw new Error(`unknown active-ROI arm: ${String(arm)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arms?.[arm]);
  const base = summarizeBenchmarkScores(valid.map(row => row.arms[arm].score));
  const requests = valid.flatMap(row => Array.isArray(row.arms[arm].requests) ? row.arms[arm].requests : []);
  const uncachedRequests = requests.filter(request => request?.cacheHit === false);
  const cacheHits = requests.filter(request => request?.cacheHit === true).length;
  const passes = valid.flatMap(row => Array.isArray(row.arms[arm].passes) ? row.arms[arm].passes : []);
  const plans = passes.map(pass => pass.plan).filter(Boolean);
  const foveaReports = passes.map(pass => pass.fovea).filter(Boolean);
  const mergeReports = valid.map(row => row.arms[arm].activeMerge).filter(Boolean);
  const activeMerge = mergeReports.length > 0 ? {
    comparisons: mergeReports.reduce((sum, report) => sum + report.comparisons, 0),
    primaryRetained: mergeReports.reduce((sum, report) => sum + report.primaryRetained, 0),
    secondaryAdopted: mergeReports.reduce((sum, report) => sum + report.secondaryAdopted, 0),
    secondaryAdded: mergeReports.reduce((sum, report) => sum + report.secondaryAdded, 0),
    confidenceImproved: mergeReports.reduce((sum, report) => sum + report.confidenceImproved, 0),
    locallyVerified: mergeReports.reduce((sum, report) => sum + report.locallyVerified, 0),
  } : undefined;
  const latencies = valid.map(row => row.arms[arm].latencyMs).filter(finite);
  const totalEstimatedTokens = requests.reduce((sum, request) => sum + (finite(request?.tokens) ? request.tokens : 0), 0);
  const totalUncachedEstimatedTokens = uncachedRequests.reduce((sum, request) => sum + (finite(request?.tokens) ? request.tokens : 0), 0);
  return {
    ...base,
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
    averageLatencyMs: mean(latencies),
    plannedPasses: plans.length,
    sharedRoiPasses: plans.filter(plan => plan.targetCount > 1).length,
    predictiveResidualPasses: plans.filter(plan => plan.signals.includes('predictive-residual')).length,
    foveaFocusPasses: foveaReports.length,
    foveaWidthCandidates: foveaReports.reduce((sum, report) => sum + report.widthCandidates, 0),
    foveaMaxDepth: foveaReports.reduce((max, report) => Math.max(max, report.depth), 0),
    foveaRefinements: foveaReports.filter(report => report.depth > 1).length,
    foveaMinConsistency: foveaReports.length > 0 ? Math.min(...foveaReports.map(report => report.consistency)) : null,
    unresolvedLabelObservations: valid.filter(row => Array.isArray(row.arms[arm].unresolvedLabels)
      && row.arms[arm].unresolvedLabels.length > 0).length,
    planReasons: countBy(plans.map(plan => plan.reason)),
    foveaReasons: countBy(passes.filter(pass => pass.fovea).map(pass => pass.reason)),
    failureCodes: countBy(valid.flatMap(row => failureCodesFor(row.arms[arm], arm))),
    ...(activeMerge ? { activeMerge } : {}),
  };
}

export function compareActiveRoiArms(baseline, candidate) {
  const quality = compareBenchmarkArmSummaries(baseline, candidate);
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

export function validateActiveRoiRunRows(rows, arms = ACTIVE_ROI_ARMS) {
  const expectedArms = normalizeArms(arms);
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('active-ROI run rows are empty');
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.caseId !== 'string' || row.caseId.trim() === ''
        || !Number.isInteger(row.run) || row.run < 1 || !row.arms || typeof row.arms !== 'object'
        || (row.localEvidenceMode !== undefined && !['uia', 'none'].includes(row.localEvidenceMode))) {
      throw new Error('active-ROI row identity is invalid');
    }
    const key = `${row.caseId}\u0000${row.run}`;
    if (seen.has(key)) throw new Error(`duplicate active-ROI row: ${row.caseId}:${row.run}`);
    seen.add(key);
    for (const armName of expectedArms) {
      const arm = row.arms[armName];
      if (!arm || typeof arm !== 'object') throw new Error(`missing active-ROI arm ${armName} for ${row.caseId}:${row.run}`);
      if (typeof arm.ok !== 'boolean' || !Number.isInteger(arm.passCount) || arm.passCount < 0
          || !Array.isArray(arm.passes) || arm.passes.length !== arm.passCount
          || !Array.isArray(arm.requests) || !Array.isArray(arm.unresolvedLabels)
          || !Number.isInteger(arm.cacheHits) || arm.cacheHits < 0
          || !validScore(arm.score) || !validScore(arm.rawScore)) {
        throw new Error(`malformed active-ROI arm ${armName} for ${row.caseId}:${row.run}`);
      }
      if (finite(arm.latencyMs) === false || arm.latencyMs < 0) {
        throw new Error(`invalid active-ROI latency for ${row.caseId}:${row.run}:${armName}`);
      }
      if (arm.activeMerge !== undefined && arm.activeMerge !== null && !validActiveMergeReport(arm.activeMerge)) {
        throw new Error(`invalid active-ROI merge report for ${row.caseId}:${row.run}:${armName}`);
      }
      let observedCacheHits = 0;
      for (const request of arm.requests) {
        if (!request || !Number.isInteger(request.width) || request.width < 1
            || !Number.isInteger(request.height) || request.height < 1
            || !Number.isInteger(request.tokens) || request.tokens < 0
            || typeof request.imageSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.imageSha256)
            || typeof request.promptSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.promptSha256)
            || typeof request.requestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.requestSha256)
            || typeof request.cacheHit !== 'boolean') {
          throw new Error(`invalid active-ROI request metadata for ${row.caseId}:${row.run}:${armName}`);
        }
        if (request.cacheHit) observedCacheHits++;
      }
      if (observedCacheHits !== arm.cacheHits) {
        throw new Error(`active-ROI cache-hit count mismatch for ${row.caseId}:${row.run}:${armName}`);
      }
      for (const pass of arm.passes) {
        if (!pass || !Number.isInteger(pass.index) || pass.index < 1
            || typeof pass.reason !== 'string' || pass.reason === ''
            || !(pass.roi === null || validBox(pass.roi))
            || typeof pass.ok !== 'boolean' || typeof pass.strategy !== 'string'
            || !Number.isInteger(pass.elementCount) || pass.elementCount < 0
            || !pass.result || typeof pass.result.ok !== 'boolean'
            || (pass.plan !== undefined && pass.plan !== null && !validPlanSummary(pass.plan))
            || (pass.fovea !== undefined && pass.fovea !== null
              && (!FOVEA_FOCUS_PLAN_REASONS.includes(pass.reason) || !validFoveaFocusReport(pass.fovea)))) {
          throw new Error(`invalid active-ROI pass for ${row.caseId}:${row.run}:${armName}`);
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

export function activeRoiEvidenceDigest(rows, arms = ACTIVE_ROI_ARMS) {
  const expectedArms = normalizeArms(arms);
  validateActiveRoiRunRows(rows, expectedArms);
  const projection = [...rows].sort((a, b) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : a.run - b.run)
    .map(row => ({
      caseId: row.caseId,
      family: row.family,
      run: row.run,
      ...(row.localEvidenceMode !== undefined ? { localEvidenceMode: row.localEvidenceMode } : {}),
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
          fovea: pass.fovea ?? null,
        })),
        unresolvedLabels: [...row.arms[armName].unresolvedLabels].sort(),
        rawScore: row.arms[armName].rawScore,
        score: row.arms[armName].score,
        rawElements: (Array.isArray(row.arms[armName].rawElements) ? row.arms[armName].rawElements : []).map(elementProjection),
        elements: (Array.isArray(row.arms[armName].elements) ? row.arms[armName].elements : []).map(elementProjection),
        ...(row.arms[armName].activeMerge ? { activeMerge: row.arms[armName].activeMerge } : {}),
      }])),
    }));
  return createHash('sha256').update(JSON.stringify(canonical(projection))).digest('hex');
}

export function judgeActiveRoiComparisons(comparisons) {
  const list = Array.isArray(comparisons) ? comparisons.filter(Boolean) : [];
  if (list.length === 0) return 'INCONCLUSIVE';
  if (list.some(item => item?.quality?.verdict === 'degraded')) return 'FAIL';
  if (list.some(item => item?.quality?.verdict === 'improved')) return 'PASS';
  return 'INCONCLUSIVE';
}
