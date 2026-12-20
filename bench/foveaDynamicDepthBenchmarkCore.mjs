// Pure validation and evidence binding for the two-frame FoveaFocus depth A/B.
// No network, clock, filesystem, credentials, or model calls live here.
import { createHash } from 'node:crypto';
import {
  FOVEA_FOCUS_ARMS,
  activeRoiEvidenceDigest,
} from './activeRoiBenchmarkCore.mjs';
import {
  FOVEA_DEPTH_MAX_PASSES,
  assessFoveaDepthEvidence,
  validateFoveaDepthRows,
} from './foveaDepthBenchmarkCore.mjs';

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validBox(box) {
  return Boolean(box)
    && ['x0', 'y0', 'x1', 'y1'].every(key => finite(box[key]))
    && box.x1 > box.x0 && box.y1 > box.y0;
}

function validPrior(prior) {
  const plan = prior?.state?.plan;
  return Boolean(prior)
    && prior.sourceKind === 'vlm-frame-1'
    && prior.groundTruthUsedForPrior === false
    && typeof prior.priorFrameSha256 === 'string' && /^[a-f0-9]{64}$/.test(prior.priorFrameSha256)
    && typeof prior.currentFrameSha256 === 'string' && /^[a-f0-9]{64}$/.test(prior.currentFrameSha256)
    && typeof prior.priorRequestSha256 === 'string' && /^[a-f0-9]{64}$/.test(prior.priorRequestSha256)
    && typeof prior.priorRequestCacheHit === 'boolean'
    && finite(prior.targetDeltaPx) && prior.targetDeltaPx >= 0
    && plan
    && ['fovea-width', 'fovea-depth', 'fovea-consistency'].includes(plan.reason)
    && validBox(plan.roi)
    && finite(plan.center?.x) && finite(plan.center?.y)
    && Number.isInteger(plan.depth) && plan.depth >= 1 && plan.depth <= FOVEA_DEPTH_MAX_PASSES
    && finite(plan.consistency) && plan.consistency >= 0 && plan.consistency <= 1
    && Array.isArray(plan.notes) && plan.notes.length <= 8
    && plan.notes.every(note => typeof note === 'string');
}

export function validateFoveaDynamicDepthRows(rows, arms = FOVEA_FOCUS_ARMS) {
  validateFoveaDepthRows(rows, arms);
  for (const row of rows) {
    if (!validPrior(row.prior)) throw new Error(`invalid FoveaFocus dynamic prior for ${row.caseId}:${row.run}`);
    for (const arm of arms) {
      if (row.arms[arm].passCount > FOVEA_DEPTH_MAX_PASSES || row.arms[arm].requests.length > FOVEA_DEPTH_MAX_PASSES) {
        throw new Error(`FoveaFocus dynamic probe exceeded the bounded pass/request budget: ${row.caseId}:${arm}`);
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

export function foveaDynamicDepthEvidenceDigest(rows, arms = FOVEA_FOCUS_ARMS) {
  validateFoveaDynamicDepthRows(rows, arms);
  const priors = [...rows].sort((a, b) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : a.run - b.run)
    .map(row => ({
      caseId: row.caseId,
      run: row.run,
      sourceKind: row.prior.sourceKind,
      groundTruthUsedForPrior: row.prior.groundTruthUsedForPrior,
      priorFrameSha256: row.prior.priorFrameSha256,
      currentFrameSha256: row.prior.currentFrameSha256,
      priorRequestSha256: row.prior.priorRequestSha256,
      priorRequestCacheHit: row.prior.priorRequestCacheHit,
      targetDeltaPx: row.prior.targetDeltaPx,
      state: row.prior.state,
      report: row.prior.report ?? null,
    }));
  return createHash('sha256').update(JSON.stringify(canonical({
    rowsDigest: activeRoiEvidenceDigest(rows, arms),
    priors,
  }))).digest('hex');
}

export function assessFoveaDynamicDepthEvidence(input) {
  // The second frame intentionally removes OCCLUDED to create the active-perception
  // signal. Its unresolved label is expected fixture state, not a probe failure.
  // A high-consistency stop may also correctly fall back to the legacy planner;
  // missing-fovea-plan records that control flow but is not itself a probe fault.
  const fovea = input.summaries?.fovea;
  const failureCodes = Object.fromEntries(Object.entries(fovea?.failureCodes ?? {})
    .filter(([code]) => code !== 'unresolved-label' && code !== 'missing-fovea-plan'));
  const base = assessFoveaDepthEvidence({
    ...input,
    summaries: fovea ? { ...input.summaries, fovea: { ...fovea, failureCodes } } : input.summaries,
  });
  const priorBound = Array.isArray(input.rows) && input.rows.length > 0 && input.rows.every(row => validPrior(row.prior));
  const reasonCodes = [...base.reasonCodes];
  if (!priorBound) reasonCodes.push('prior-not-bound');
  const status = !priorBound || base.status === 'FAIL' ? 'FAIL' : base.status;
  return {
    ...base,
    status,
    benefit: status === 'PASS' ? 'mechanism-only' : 'unproven',
    reasonCodes,
    priorBound,
  };
}
