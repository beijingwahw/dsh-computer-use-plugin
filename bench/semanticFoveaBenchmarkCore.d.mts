export interface SemanticFoveaBenchmarkCase {
  id: string;
  family: 'edge' | 'notepad';
  sourceRun: number;
  image: string;
  groundTruth: string;
  targetId: string;
  question: string;
}

export interface SemanticFoveaTarget {
  id: string;
  label: string;
  role?: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface SemanticFoveaPrediction {
  label?: string;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

export interface SemanticFoveaTargetScore {
  labelMatched: boolean;
  hit: boolean;
  targetIou: number;
  centerErrorPx: number | null;
  predictionCount: number;
  matchedPredictionIndex: number | null;
  ok?: boolean;
}

export interface SemanticFoveaArmSummary {
  observations: number;
  hits: number;
  hitRate: number | null;
  meanTargetIou: number | null;
  meanLabelMatchRate: number | null;
  meanCenterErrorPx: number | null;
  requestFailures: number;
}

export const HIT_IOU_MIN: number;
export const SEMANTIC_FOVEA_CASES: readonly SemanticFoveaBenchmarkCase[];
export function benchmarkTargetCenter(target: SemanticFoveaTarget, width: number, height: number): { x: number; y: number };
export function benchmarkEnvelopeAt(center: { x: number; y: number }): Array<{ x: number; y: number; weight: number }>;
export function scoreBenchmarkTarget(target: SemanticFoveaTarget, predictions: readonly SemanticFoveaPrediction[]): SemanticFoveaTargetScore;
export function summarizeBenchmarkScores(rows: readonly SemanticFoveaTargetScore[]): SemanticFoveaArmSummary;
export function compareBenchmarkArmSummaries(baseline: SemanticFoveaArmSummary, candidate: SemanticFoveaArmSummary): {
  baseline: SemanticFoveaArmSummary;
  candidate: SemanticFoveaArmSummary;
  delta: Record<'hitRate' | 'meanTargetIou' | 'meanLabelMatchRate' | 'meanCenterErrorPx' | 'requestFailures', number | null>;
  quality: {
    verdict: 'improved' | 'degraded' | 'tie';
    hitRateImproved: boolean | null;
    targetIouNonDecreasing: boolean | null;
    centerErrorNonIncreasing: boolean | null;
  };
};
export function benchmarkPairBudgetMatches(
  geometric: { width: number; height: number; tokens: number } | null | undefined,
  semantic: { width: number; height: number; tokens: number } | null | undefined,
): boolean;
export function validateSemanticFoveaCasePlan(cases?: readonly SemanticFoveaBenchmarkCase[]): boolean;
