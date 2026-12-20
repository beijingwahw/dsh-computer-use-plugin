export const PRODUCTION_CROSS_FRAME_ARMS: readonly ['single', 'active', 'fovea', 'fovea-cross-frame'];
export const PRODUCTION_CROSS_FRAME_MAX_REQUESTS: number;
export const PRODUCTION_CROSS_FRAME_LOCAL_EVIDENCE_MODES: readonly ['none', 'uia', 'ocr'];

export interface ProductionCrossFrameScore {
  labelMatched: boolean;
  hit: boolean;
  targetIou: number;
  centerErrorPx: number | null;
  predictionCount: number;
  matchedPredictionIndex: number | null;
  ok: boolean;
}

export interface ProductionCrossFrameRequest {
  width: number;
  height: number;
  tokens: number;
  imageSha256: string;
  promptSha256: string;
  requestSha256: string;
  cacheHit: boolean;
}

export interface ProductionCrossFrameFrame {
  ok: boolean;
  dhash: string | null;
  notes: string[];
  elements: readonly unknown[];
  score: ProductionCrossFrameScore;
  visibleScore?: ProductionCrossFrameScore;
  requests: ProductionCrossFrameRequest[];
}

export interface ProductionCrossFrameArm {
  ok: boolean;
  localEvidenceMode: 'none' | 'uia' | 'ocr';
  localEvidenceInjected: boolean;
  firstFrame: ProductionCrossFrameFrame;
  secondFrame: ProductionCrossFrameFrame;
}

export interface ProductionCrossFrameRow {
  caseId: string;
  family: 'synthetic-dynamic' | 'real-screen-dynamic';
  run: number;
  targetDeltaPx: number;
  priorFrameSha256: string;
  currentFrameSha256: string;
  groundTruthSha256: string;
  localEvidenceMode: 'none' | 'uia' | 'ocr';
  arms: Record<string, ProductionCrossFrameArm>;
}

export interface ProductionCrossFrameSummary {
  observations: number;
  hits: number;
  hitRate: number | null;
  meanTargetIou: number | null;
  meanLabelMatchRate: number | null;
  meanCenterErrorPx: number | null;
  requestFailures: number;
  localEvidenceMode: 'none' | 'uia' | 'ocr' | null;
  localEvidenceInjected: boolean;
  totalRequests: number;
  averageRequests: number | null;
  uncachedRequests: number;
  averageUncachedRequests: number | null;
  cacheHits: number;
  averageCacheHits: number | null;
  averageFirstFrameRequests: number | null;
  averageSecondFrameRequests: number | null;
  totalEstimatedTokens: number;
  averageEstimatedTokens: number | null;
  totalUncachedEstimatedTokens: number;
  averageUncachedEstimatedTokens: number | null;
  visibleHits: number;
  visibleMeanTargetIou: number | null;
  visibleMeanCenterErrorPx: number | null;
  crossFrameStateObservations: number;
  priorObservations: number;
  depthObservations: number;
  maxDepth: number;
  refinements: number;
}

export function validateProductionCrossFrameRows(rows: readonly ProductionCrossFrameRow[], arms?: readonly string[]): boolean;
export function productionCrossFrameEvidenceDigest(rows: readonly ProductionCrossFrameRow[], arms?: readonly string[]): string;
export function summarizeProductionCrossFrameArm(rows: readonly ProductionCrossFrameRow[], arm: string): ProductionCrossFrameSummary;
export function compareProductionCrossFrameArms(baseline: ProductionCrossFrameSummary, candidate: ProductionCrossFrameSummary): {
  baseline: ProductionCrossFrameSummary;
  candidate: ProductionCrossFrameSummary;
  delta: Record<string, number | null>;
  quality: {
    verdict: 'improved' | 'degraded' | 'tie';
    hitRateImproved: boolean | null;
    targetIouNonDecreasing: boolean | null;
    centerErrorNonIncreasing: boolean | null;
  };
  costDelta: Record<'averageRequests' | 'averageSecondFrameRequests' | 'averageEstimatedTokens', number | null>;
  cost: {
    verdict: 'lower' | 'higher' | 'tie' | 'mixed';
    requestsNonDecreasing: boolean | null;
    tokensNonDecreasing: boolean | null;
  };
};
export function assessProductionCrossFrameEvidence(input: {
  summaries: Record<string, ProductionCrossFrameSummary>;
  comparisons: readonly { quality?: { verdict?: string } }[];
  rows: readonly ProductionCrossFrameRow[];
}): {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  benefit: 'mechanism-only' | 'unproven';
  reasonCodes: string[];
  failureFree: boolean;
  bounded: boolean;
  qualityNonDecreasing: boolean;
  stateObserved: boolean;
  priorObserved: boolean;
  depthObserved: boolean;
  productionPath: true;
};
