// Pure validation, metrics and evidence binding for the production-perception
// FoveaFocus cross-frame A/B. No network, clock, filesystem or model calls.
import { createHash } from 'node:crypto';
import {
  compareBenchmarkArmSummaries,
  summarizeBenchmarkScores,
} from './semanticFoveaBenchmarkCore.mjs';

export const PRODUCTION_CROSS_FRAME_ARMS = Object.freeze([
  'single',
  'active',
  'fovea',
  'fovea-cross-frame',
]);
export const PRODUCTION_CROSS_FRAME_MAX_REQUESTS = 6;
export const PRODUCTION_CROSS_FRAME_LOCAL_EVIDENCE_MODES = Object.freeze(['none', 'uia', 'ocr']);

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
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

function validRequest(request) {
  return Boolean(request)
    && Number.isInteger(request.width) && request.width >= 1
    && Number.isInteger(request.height) && request.height >= 1
    && Number.isInteger(request.tokens) && request.tokens >= 0
    && typeof request.imageSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.imageSha256)
    && typeof request.promptSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.promptSha256)
    && typeof request.requestSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.requestSha256)
    && typeof request.cacheHit === 'boolean';
}

function validFrame(frame) {
  return Boolean(frame)
    && typeof frame.ok === 'boolean'
    && (frame.dhash === null || (typeof frame.dhash === 'string' && /^[a-f0-9]{16}$/.test(frame.dhash)))
    && Array.isArray(frame.notes) && frame.notes.length <= 64
    && frame.notes.every(note => typeof note === 'string' && note.length <= 160)
    && Array.isArray(frame.elements)
    && validScore(frame.score)
    && (frame.visibleScore === undefined || validScore(frame.visibleScore))
    && Array.isArray(frame.requests) && frame.requests.length <= 3
    && frame.requests.every(validRequest);
}

function validArm(arm) {
  return Boolean(arm)
    && typeof arm.ok === 'boolean'
    && PRODUCTION_CROSS_FRAME_LOCAL_EVIDENCE_MODES.includes(arm.localEvidenceMode)
    && arm.localEvidenceInjected === (arm.localEvidenceMode !== 'none')
    && validFrame(arm.firstFrame)
    && validFrame(arm.secondFrame)
    && arm.firstFrame.requests.length + arm.secondFrame.requests.length <= PRODUCTION_CROSS_FRAME_MAX_REQUESTS;
}

function normalizeArms(arms) {
  const list = Array.isArray(arms) ? [...arms] : [...PRODUCTION_CROSS_FRAME_ARMS];
  if (list.length === 0 || list.some(arm => !PRODUCTION_CROSS_FRAME_ARMS.includes(arm))
      || new Set(list).size !== list.length) {
    throw new Error('production cross-frame arms must be a nonempty unique subset of the closed arm set');
  }
  return list;
}

export function validateProductionCrossFrameRows(rows, arms = PRODUCTION_CROSS_FRAME_ARMS) {
  const list = normalizeArms(arms);
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('production cross-frame rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}`;
    if (!row || typeof row.caseId !== 'string' || row.caseId.trim() === ''
        || !Number.isInteger(row.run) || row.run < 1 || seen.has(key)) {
      throw new Error('production cross-frame case ids and runs must be nonempty and unique');
    }
    seen.add(key);
    if (!['synthetic-dynamic', 'real-screen-dynamic'].includes(row.family)) {
      throw new Error(`unsupported production cross-frame family: ${String(row.family)}`);
    }
    if (!Number.isInteger(row.targetDeltaPx) || row.targetDeltaPx < 0) {
      throw new Error(`invalid production cross-frame target delta for ${row.caseId}:${row.run}`);
    }
    if (!PRODUCTION_CROSS_FRAME_LOCAL_EVIDENCE_MODES.includes(row.localEvidenceMode)) {
      throw new Error(`invalid production cross-frame local evidence mode for ${row.caseId}:${row.run}`);
    }
    for (const field of ['priorFrameSha256', 'currentFrameSha256', 'groundTruthSha256']) {
      if (typeof row[field] !== 'string' || !/^[a-f0-9]{64}$/.test(row[field])) {
        throw new Error(`invalid production cross-frame ${field} for ${row.caseId}:${row.run}`);
      }
    }
    for (const arm of list) {
      const candidate = row.arms?.[arm];
      if (!validArm(candidate) || candidate.localEvidenceMode !== row.localEvidenceMode) {
        throw new Error(`invalid production cross-frame arm for ${row.caseId}:${row.run}:${arm}`);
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

export function productionCrossFrameEvidenceDigest(rows, arms = PRODUCTION_CROSS_FRAME_ARMS) {
  validateProductionCrossFrameRows(rows, arms);
  return createHash('sha256').update(JSON.stringify(canonical({
    rows,
    arms: normalizeArms(arms),
  }))).digest('hex');
}

function noteCount(notes, prefix) {
  let total = 0;
  for (const note of notes ?? []) {
    if (note === prefix) total += 1;
    else if (typeof note === 'string' && note.startsWith(`${prefix}:`)) {
      const value = Number(note.slice(prefix.length + 1));
      if (Number.isInteger(value) && value >= 0) total += value;
    }
  }
  return total;
}

function hasNote(notes, note) {
  return Array.isArray(notes) && notes.includes(note);
}

function maxNoteNumber(notes, prefix) {
  let max = 0;
  for (const note of notes ?? []) {
    if (typeof note !== 'string' || !note.startsWith(`${prefix}:`)) continue;
    const value = Number(note.slice(prefix.length + 1));
    if (Number.isInteger(value) && value >= 0) max = Math.max(max, value);
  }
  return max;
}

export function summarizeProductionCrossFrameArm(rows, arm) {
  if (!PRODUCTION_CROSS_FRAME_ARMS.includes(arm)) throw new Error(`unknown production cross-frame arm: ${String(arm)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arms?.[arm]);
  const base = summarizeBenchmarkScores(valid.map(row => row.arms[arm].secondFrame.score));
  const visible = summarizeBenchmarkScores(valid
    .map(row => row.arms[arm].secondFrame.visibleScore)
    .filter(score => score !== undefined));
  const requests = valid.flatMap(row => [
    ...row.arms[arm].firstFrame.requests,
    ...row.arms[arm].secondFrame.requests,
  ]);
  const uncachedRequests = requests.filter(request => request.cacheHit === false);
  const cacheHits = requests.filter(request => request.cacheHit === true).length;
  const totalEstimatedTokens = requests.reduce((sum, request) => sum + request.tokens, 0);
  const totalUncachedEstimatedTokens = uncachedRequests.reduce((sum, request) => sum + request.tokens, 0);
  const firstRequests = valid.map(row => row.arms[arm].firstFrame.requests.length);
  const secondRequests = valid.map(row => row.arms[arm].secondFrame.requests.length);
  return {
    ...base,
    localEvidenceMode: valid[0]?.arms?.[arm]?.localEvidenceMode ?? null,
    localEvidenceInjected: valid[0]?.arms?.[arm]?.localEvidenceInjected === true,
    totalRequests: requests.length,
    averageRequests: valid.length > 0 ? requests.length / valid.length : null,
    uncachedRequests: uncachedRequests.length,
    averageUncachedRequests: valid.length > 0 ? uncachedRequests.length / valid.length : null,
    cacheHits,
    averageCacheHits: valid.length > 0 ? cacheHits / valid.length : null,
    averageFirstFrameRequests: mean(firstRequests),
    averageSecondFrameRequests: mean(secondRequests),
    totalEstimatedTokens,
    averageEstimatedTokens: valid.length > 0 ? totalEstimatedTokens / valid.length : null,
    totalUncachedEstimatedTokens,
    averageUncachedEstimatedTokens: valid.length > 0 ? totalUncachedEstimatedTokens / valid.length : null,
    visibleHits: visible.hits,
    visibleMeanTargetIou: visible.meanTargetIou,
    visibleMeanCenterErrorPx: visible.meanCenterErrorPx,
    crossFrameStateObservations: valid.filter(row => hasNote(row.arms[arm].firstFrame.notes, 'grounding-fovea-cross-frame:1')).length,
    priorObservations: valid.filter(row => hasNote(row.arms[arm].secondFrame.notes, 'grounding-fovea-prior:1')).length,
    depthObservations: valid.filter(row => noteCount(row.arms[arm].secondFrame.notes, 'grounding-fovea-depth') > 0).length,
    maxDepth: valid.reduce((max, row) => Math.max(max, maxNoteNumber(row.arms[arm].secondFrame.notes, 'grounding-fovea-state-depth')), 0),
    refinements: valid.reduce((sum, row) => sum + noteCount(row.arms[arm].secondFrame.notes, 'grounding-fovea-depth'), 0),
    requestFailures: valid.filter(row => row.arms[arm].ok !== true
      || row.arms[arm].firstFrame.ok !== true || row.arms[arm].secondFrame.ok !== true
      || row.arms[arm].firstFrame.score.ok !== true || row.arms[arm].secondFrame.score.ok !== true).length,
  };
}

export function compareProductionCrossFrameArms(baseline, candidate) {
  const quality = compareBenchmarkArmSummaries(baseline, candidate);
  const costKeys = ['averageRequests', 'averageSecondFrameRequests', 'averageEstimatedTokens'];
  const costDelta = Object.fromEntries(costKeys.map(key => [key,
    finite(baseline?.[key]) && finite(candidate?.[key]) ? candidate[key] - baseline[key] : null]));
  const requestsNonDecreasing = finite(costDelta.averageRequests) ? costDelta.averageRequests >= 0 : null;
  const tokensNonDecreasing = finite(costDelta.averageEstimatedTokens) ? costDelta.averageEstimatedTokens >= 0 : null;
  return {
    baseline,
    candidate,
    delta: quality.delta,
    quality: quality.quality,
    costDelta,
    cost: {
      verdict: requestsNonDecreasing === false && tokensNonDecreasing === false
        ? 'lower'
        : requestsNonDecreasing === true && tokensNonDecreasing === true
          ? 'higher'
          : requestsNonDecreasing === false || tokensNonDecreasing === false ? 'mixed' : 'tie',
      requestsNonDecreasing,
      tokensNonDecreasing,
    },
  };
}

export function assessProductionCrossFrameEvidence({ summaries, comparisons, rows }) {
  const cross = summaries?.['fovea-cross-frame'];
  const failureFree = Object.values(summaries ?? {}).every(summary => summary.requestFailures === 0);
  const bounded = Array.isArray(rows) && rows.length > 0 && rows.every(row =>
    PRODUCTION_CROSS_FRAME_ARMS.every(arm =>
      row.arms?.[arm]?.firstFrame?.requests?.length + row.arms?.[arm]?.secondFrame?.requests?.length
      <= PRODUCTION_CROSS_FRAME_MAX_REQUESTS));
  const qualityNonDecreasing = Array.isArray(comparisons) && comparisons.length > 0
    && comparisons.every(comparison => comparison?.quality?.verdict !== 'degraded');
  const stateObserved = Number.isInteger(cross?.crossFrameStateObservations) && cross.crossFrameStateObservations > 0;
  const priorObserved = Number.isInteger(cross?.priorObservations) && cross.priorObservations > 0;
  const depthObserved = Number.isInteger(cross?.maxDepth) && cross.maxDepth >= 2
    && Number.isInteger(cross?.refinements) && cross.refinements > 0;
  const reasonCodes = [];
  if (!failureFree) reasonCodes.push('request-failure');
  if (!bounded) reasonCodes.push('budget-exceeded');
  if (!qualityNonDecreasing) reasonCodes.push('quality-degraded');
  if (!stateObserved) reasonCodes.push('state-not-observed');
  if (!priorObserved) reasonCodes.push('prior-not-observed');
  if (!depthObserved) reasonCodes.push('depth-not-observed');
  const status = reasonCodes.some(code => ['request-failure', 'budget-exceeded', 'quality-degraded'].includes(code))
    ? 'FAIL'
    : depthObserved ? 'PASS' : 'INCONCLUSIVE';
  return {
    status,
    benefit: status === 'PASS' ? 'mechanism-only' : 'unproven',
    reasonCodes,
    failureFree,
    bounded,
    qualityNonDecreasing,
    stateObserved,
    priorObserved,
    depthObserved,
    productionPath: true,
  };
}
