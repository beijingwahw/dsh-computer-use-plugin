export const SHARED_ROI_ARMS: readonly ['single', 'active', 'planned'];
export const SHARED_ROI_PLAN_REASONS: readonly [
  'missing-label',
  'ambiguous',
  'low-confidence',
  'local-disagreement',
  'shared-multi-target',
];

export interface SharedRoiCase {
  id: string;
  family: 'edge' | 'notepad';
  sourceRun: number;
  image: string;
  groundTruth: string;
  localEvidence: string;
  targetIds: readonly string[];
  candidateLabels?: readonly string[];
  question: string;
}

export interface SharedRoiTarget {
  id: string;
  label: string;
  role?: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence?: number;
  source?: string;
}

export interface SharedRoiPrediction {
  label?: string;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

export interface SharedRoiScore {
  groundTruthCount: number;
  predictionCount: number;
  hitCount: number;
  hitRate: number;
  labelMatchRate: number;
  meanMatchedIou: number | null;
  meanMatchedCenterErrorPx: number | null;
  meanHitCenterErrorPx: number | null;
  falsePositiveCount: number;
  falsePositiveRate: number;
  highConfidencePredictionCount: number;
  highConfidenceFalsePositiveCount: number;
  highConfidenceFalsePositiveRate: number;
  hits: string[];
  misses: unknown[];
  falsePositives: unknown[];
}

export interface SharedRoiPlanSummary {
  reason: string;
  roi: { x0: number; y0: number; x1: number; y1: number };
  targetCount: number;
  signals: string[];
  score: number;
  informationGain: number;
  cost: number;
  notes: string[];
}

export interface SharedRoiRequestMetadata {
  width: number;
  height: number;
  tokens: number;
  imageSha256: string;
  promptSha256: string;
  requestSha256: string;
  cacheHit: boolean;
}

export interface SharedRoiPassRecord {
  index: number;
  reason: string;
  roi: { x0: number; y0: number; x1: number; y1: number } | null;
  ok: boolean;
  strategy: string;
  elementCount: number;
  result: { ok: boolean };
  plan?: SharedRoiPlanSummary | null;
}

export interface SharedRoiCandidateFilter {
  candidateLabelCount: number;
  inputCount: number;
  outputCount: number;
  removedCount: number;
}

export interface SharedRoiCandidateAliasReport {
  groupCount: number;
  aliasCount: number;
  resolvedCandidateCount: number;
  ambiguousCandidateCount: number;
  applied: boolean;
  digest: string;
}

export interface SharedRoiLocalRefineReport {
  refined: number;
  rolePromoted: number;
  unmatchedVlm: number;
  unmatchedLocal: number;
  ambiguous: number;
  duplicateGroups?: number;
  consolidatedGroups?: number;
  consolidatedElements?: number;
  ambiguousDuplicateGroups?: number;
}

export interface SharedRoiLocalSufficiency {
  candidateLabelCount: number;
  uniqueVlmLabelCount: number;
  uniqueLocalLabelCount: number;
  sufficient: boolean;
  skippedPasses: number;
}

export interface SharedRoiArmRecord {
  ok: boolean;
  passCount: number;
  requests: SharedRoiRequestMetadata[];
  cacheHits: number;
  passes: SharedRoiPassRecord[];
  unresolvedLabels: string[];
  latencyMs: number;
  rawScore: SharedRoiScore;
  score: SharedRoiScore;
  candidateScore?: SharedRoiScore;
  candidateFilter?: SharedRoiCandidateFilter;
  candidateElements?: readonly unknown[];
  exactCandidateScore?: SharedRoiScore;
  exactCandidateFilter?: SharedRoiCandidateFilter;
  exactCandidateElements?: readonly unknown[];
  candidateAlias?: SharedRoiCandidateAliasReport;
  localRefine?: SharedRoiLocalRefineReport;
  localSufficiency?: SharedRoiLocalSufficiency;
  rawElements: readonly unknown[];
  elements: readonly unknown[];
}

export interface SharedRoiRunRow {
  caseId: string;
  family: string;
  run: number;
  candidateLabels?: readonly string[];
  candidateAliasSourceSha256?: string;
  arms: Record<string, SharedRoiArmRecord>;
}

export interface SharedRoiScoreSummary {
  runs: number;
  groundTruthCount: number | null;
  predictionCount: number | null;
  hitCount: number | null;
  hitRate: number | null;
  labelMatchRate: number | null;
  meanMatchedIou: number | null;
  meanMatchedCenterErrorPx: number | null;
  meanHitCenterErrorPx: number | null;
  falsePositiveCount: number | null;
  falsePositiveRate: number | null;
  highConfidencePredictionCount: number | null;
  highConfidenceFalsePositiveCount: number | null;
  highConfidenceFalsePositiveRate: number | null;
  missLabels: string[];
  falsePositiveLabels: string[];
  targetObservations: number;
  targetHits: number;
  targetHitRate: number | null;
}

export interface SharedRoiArmSummary extends SharedRoiScoreSummary {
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
  localSufficiencyObservations: number;
  localSufficiencyPasses: number;
  localSufficiencySkippedPasses: number;
  exactCandidateObservations: number;
  exactCandidateRemovedElements: number;
  candidateRemovedElements: number;
  candidateAliasObservations: number;
  candidateAliasApplied: number;
  candidateAliasGroups: number;
  candidateAliasAliases: number;
  candidateAliasResolvedCandidates: number;
  candidateAliasAmbiguousCandidates: number;
  localRefineObservations: number;
  localRefineRefined: number;
  localRefineDuplicateGroups: number;
  localRefineConsolidatedGroups: number;
  localRefineConsolidatedElements: number;
  localRefineAmbiguousDuplicateGroups: number;
  localRefineAmbiguous: number;
  plannedPasses: number;
  sharedRoiPasses: number;
  unresolvedLabelObservations: number;
  planReasons: Record<string, number>;
  failureCodes: Record<string, number>;
}

export const SHARED_ROI_CASES: readonly SharedRoiCase[];
export const SHARED_ROI_ALIAS_CASES: readonly SharedRoiCase[];
export function validateSharedRoiCasePlan(cases?: readonly SharedRoiCase[]): boolean;
export function filterSharedRoiExactCandidateElements(
  rawElements: readonly unknown[],
  candidateLabels: readonly string[],
): { elements: readonly unknown[]; filter: SharedRoiCandidateFilter };
export function selectSharedRoiTargets(item: SharedRoiCase, truth: readonly unknown[]): SharedRoiTarget[];
export function sharedRoiTargetBox(targets: readonly SharedRoiTarget[]): { x0: number; y0: number; x1: number; y1: number } | null;
export function benchmarkSharedRoiCenter(targets: readonly SharedRoiTarget[], width: number, height: number): { x: number; y: number };
export function scoreSharedRoiTargets(targets: readonly SharedRoiTarget[], predictions: readonly SharedRoiPrediction[]): SharedRoiScore;
export function summarizeSharedRoiScores(scores: readonly SharedRoiScore[]): SharedRoiScoreSummary;
export function summarizeSharedRoiArm(
  rows: readonly SharedRoiRunRow[],
  arm: string,
  scoreKey?: 'score' | 'rawScore' | 'candidateScore' | 'exactCandidateScore',
): SharedRoiArmSummary;
export function compareSharedRoiArms(baseline: SharedRoiArmSummary, candidate: SharedRoiArmSummary): {
  baseline: SharedRoiArmSummary;
  candidate: SharedRoiArmSummary;
  delta: Record<string, number | null>;
  quality: {
    verdict: 'improved' | 'degraded' | 'tie';
    hitRateNonDecreasing: boolean | null;
    falsePositiveRateNonIncreasing: boolean | null;
    highConfidenceFalsePositiveRateNonIncreasing: boolean | null;
  };
  costDelta: Record<'averageRequests' | 'averagePasses' | 'averageEstimatedTokens' | 'averageLatencyMs', number | null>;
  cost: {
    verdict: 'lower' | 'higher' | 'tie' | 'mixed';
    requestsNonDecreasing: boolean | null;
    tokensNonDecreasing: boolean | null;
  };
};
export function validateSharedRoiRunRows(rows: readonly SharedRoiRunRow[], arms?: readonly string[]): boolean;
export function sharedRoiEvidenceDigest(rows: readonly SharedRoiRunRow[], arms?: readonly string[]): string;
export function judgeSharedRoiComparisons(
  comparisons: readonly { quality?: { verdict?: string } }[],
  sharedRoiPasses?: number,
): 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export function judgeSharedRoiAliasComparisons(
  exactToAliasComparisons: readonly { quality?: { verdict?: string } }[],
  aliasToFinalComparisons: readonly { quality?: { verdict?: string } }[],
  aliasAppliedObservations?: number,
  totalObservations?: number,
): 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export function judgeSharedRoiRepairComparisons(
  comparisons: readonly { quality?: { verdict?: string } }[],
): 'PASS' | 'FAIL' | 'INCONCLUSIVE';
