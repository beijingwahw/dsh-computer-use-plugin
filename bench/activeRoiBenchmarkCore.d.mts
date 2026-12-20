export const ACTIVE_ROI_ARMS: readonly ['single', 'active', 'planned', 'residual'];
export const LEGACY_ACTIVE_ROI_ARMS: readonly ['single', 'active'];
export const FOVEA_FOCUS_ARMS: readonly ['single', 'active', 'planned', 'fovea'];
export const FOVEA_FOCUS_PLAN_REASONS: readonly string[];
export const ACTIVE_ROI_PLAN_REASONS: readonly string[];
export const ACTIVE_ROI_SIGNALS: readonly string[];
export const ACTIVE_ROI_FAILURE_CODES: readonly string[];

export interface ActiveRoiBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ActiveRoiPlanSummary {
  reason: string;
  roi: ActiveRoiBox;
  targetCount: number;
  signals: string[];
  score: number;
  informationGain: number;
  cost: number;
  notes: string[];
}

export interface FoveaFocusReport {
  sampleCount: number;
  usedSampleCount: number;
  omittedSampleCount: number;
  clusterCount: number;
  omittedClusterCount: number;
  widthCandidates: number;
  selectedClusterId: string;
  depth: number;
  maxDepth: number;
  consistency: number;
  densityWarp: number;
  roiAreaRatio: number;
  notes: string[];
}

export interface ActiveRoiPlanInput {
  [key: string]: unknown;
  reason?: unknown;
  roi?: unknown;
  targets?: readonly { label?: unknown; signals?: readonly unknown[] }[];
  score?: unknown;
  informationGain?: unknown;
  cost?: unknown;
  notes?: readonly unknown[];
}

export interface ActiveRoiScore {
  labelMatched: boolean;
  hit: boolean;
  targetIou: number;
  centerErrorPx: number | null;
  predictionCount: number;
  matchedPredictionIndex: number | null;
  ok: boolean;
}

export interface ActiveRoiRequestMetadata {
  width: number;
  height: number;
  tokens: number;
  imageSha256: string;
  promptSha256: string;
  requestSha256: string;
  cacheHit: boolean;
}

export interface ActiveRoiPassRecord {
  index: number;
  reason: string;
  roi: ActiveRoiBox | null;
  ok: boolean;
  strategy: string;
  elementCount: number;
  result: { ok: boolean };
  plan?: ActiveRoiPlanSummary | null;
  fovea?: FoveaFocusReport | null;
}

export interface ActiveMergeReport {
  comparisons: number;
  primaryRetained: number;
  secondaryAdopted: number;
  secondaryAdded: number;
  confidenceImproved: number;
  locallyVerified: number;
}

export interface ActiveRoiArmRecord {
  ok: boolean;
  passCount: number;
  requests: ActiveRoiRequestMetadata[];
  cacheHits: number;
  passes: ActiveRoiPassRecord[];
  unresolvedLabels: string[];
  latencyMs: number;
  rawScore: ActiveRoiScore;
  score: ActiveRoiScore;
  rawElements: readonly unknown[];
  elements: readonly unknown[];
  activeMerge?: ActiveMergeReport | null;
}

export interface ActiveRoiRunRow {
  caseId: string;
  family: string;
  run: number;
  localEvidenceMode?: 'uia' | 'none';
  arms: Record<string, ActiveRoiArmRecord>;
}

export interface ActiveRoiArmSummary {
  observations: number;
  hits: number;
  hitRate: number | null;
  meanTargetIou: number | null;
  meanLabelMatchRate: number | null;
  meanCenterErrorPx: number | null;
  requestFailures: number;
  totalRequests: number;
  averageRequests: number | null;
  uncachedRequests: number;
  averageUncachedRequests: number | null;
  cacheHits: number;
  averageCacheHits: number | null;
  totalPasses: number;
  averagePasses: number | null;
  totalEstimatedTokens: number;
  averageEstimatedTokens: number | null;
  totalUncachedEstimatedTokens: number;
  averageUncachedEstimatedTokens: number | null;
  averageLatencyMs: number | null;
  plannedPasses: number;
  sharedRoiPasses: number;
  predictiveResidualPasses: number;
  foveaFocusPasses: number;
  foveaWidthCandidates: number;
  foveaMaxDepth: number;
  foveaRefinements: number;
  foveaMinConsistency: number | null;
  unresolvedLabelObservations: number;
  planReasons: Record<string, number>;
  foveaReasons: Record<string, number>;
  failureCodes: Record<string, number>;
  activeMerge?: ActiveMergeReport;
}

export function summarizeActiveRoiPlan(plan: ActiveRoiPlanInput | null | undefined): ActiveRoiPlanSummary | null;
export function summarizeFoveaFocusReport(report: Partial<FoveaFocusReport> | null | undefined): FoveaFocusReport | null;
export function summarizeActiveRoiArm(rows: readonly ActiveRoiRunRow[], arm: string): ActiveRoiArmSummary;
export function compareActiveRoiArms(baseline: ActiveRoiArmSummary, candidate: ActiveRoiArmSummary): {
  baseline: ActiveRoiArmSummary;
  candidate: ActiveRoiArmSummary;
  delta: Record<string, number | null>;
  quality: {
    verdict: 'improved' | 'degraded' | 'tie';
    hitRateImproved: boolean | null;
    targetIouNonDecreasing: boolean | null;
    centerErrorNonIncreasing: boolean | null;
  };
  costDelta: Record<'averageRequests' | 'averagePasses' | 'averageEstimatedTokens' | 'averageLatencyMs', number | null>;
  cost: {
    verdict: 'lower' | 'higher' | 'tie' | 'mixed';
    requestsNonDecreasing: boolean | null;
    tokensNonDecreasing: boolean | null;
  };
};
export function validateActiveRoiRunRows(rows: readonly ActiveRoiRunRow[], arms?: readonly string[]): boolean;
export function activeRoiEvidenceDigest(rows: readonly ActiveRoiRunRow[], arms?: readonly string[]): string;
export function judgeActiveRoiComparisons(comparisons: readonly { quality?: { verdict?: string } }[]): 'PASS' | 'FAIL' | 'INCONCLUSIVE';
