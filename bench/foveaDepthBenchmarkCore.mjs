// Pure depth-specific assessment for the deterministic FoveaFocus A/B probe.
// No network, clock, filesystem, credentials, or model calls live here.
import {
  FOVEA_FOCUS_ARMS,
  activeRoiEvidenceDigest,
  validateActiveRoiRunRows,
} from './activeRoiBenchmarkCore.mjs';

export const FOVEA_DEPTH_MAX_PASSES = 3;
export const FOVEA_DEPTH_REASONS = Object.freeze(['fovea-width', 'fovea-depth', 'fovea-consistency']);

export function validateFoveaDepthRows(rows, arms = FOVEA_FOCUS_ARMS) {
  validateActiveRoiRunRows(rows, arms);
  for (const row of rows) {
    for (const arm of arms) {
      const value = row.arms[arm];
      if (value.passCount > FOVEA_DEPTH_MAX_PASSES || value.requests.length > FOVEA_DEPTH_MAX_PASSES) {
        throw new Error(`FoveaFocus depth probe exceeded the bounded pass/request budget: ${row.caseId}:${arm}`);
      }
    }
  }
  return true;
}

export function foveaDepthEvidenceDigest(rows, arms = FOVEA_FOCUS_ARMS) {
  validateFoveaDepthRows(rows, arms);
  return activeRoiEvidenceDigest(rows, arms);
}

export function assessFoveaDepthEvidence({ summaries, comparisons, rows }) {
  const fovea = summaries?.fovea;
  const reasons = fovea?.foveaReasons ?? {};
  const depthObserved = Number.isInteger(fovea?.foveaMaxDepth) && fovea.foveaMaxDepth >= 2
    && Number.isInteger(fovea?.foveaRefinements) && fovea.foveaRefinements >= 1;
  const bounded = Array.isArray(rows) && rows.every(row =>
    FOVEA_FOCUS_ARMS.every(arm => row?.arms?.[arm]?.passCount <= FOVEA_DEPTH_MAX_PASSES
      && row?.arms?.[arm]?.requests?.length <= FOVEA_DEPTH_MAX_PASSES));
  const failureFree = Object.keys(fovea?.failureCodes ?? {}).length === 0;
  const qualityNonDecreasing = Array.isArray(comparisons) && comparisons.length > 0
    && comparisons.every(item => item?.quality?.verdict !== 'degraded');
  const reasonCodes = [];
  if (!depthObserved) reasonCodes.push('depth-not-observed');
  if (!bounded) reasonCodes.push('budget-exceeded');
  if (!failureFree) reasonCodes.push('probe-failure');
  if (!qualityNonDecreasing) reasonCodes.push('quality-degraded');
  const status = reasonCodes.includes('quality-degraded') || reasonCodes.includes('budget-exceeded')
    || reasonCodes.includes('probe-failure')
    ? 'FAIL'
    : depthObserved && bounded && failureFree && qualityNonDecreasing ? 'PASS' : 'INCONCLUSIVE';
  return {
    status,
    benefit: status === 'PASS' ? 'mechanism-only' : 'unproven',
    reasonCodes,
    depthObserved,
    bounded,
    failureFree,
    qualityNonDecreasing,
    maxDepth: fovea?.foveaMaxDepth ?? 0,
    refinements: fovea?.foveaRefinements ?? 0,
    reasons: { ...reasons },
  };
}
