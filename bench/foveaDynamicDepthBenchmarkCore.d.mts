import type { ActiveRoiArmSummary, ActiveRoiBox, ActiveRoiRunRow, FoveaFocusReport } from './activeRoiBenchmarkCore.mjs';

export const FOVEA_DYNAMIC_DEPTH_MAX_PASSES: 3;

export interface FoveaDynamicPrior {
  sourceKind: 'vlm-frame-1';
  groundTruthUsedForPrior: false;
  priorFrameSha256: string;
  currentFrameSha256: string;
  priorRequestSha256: string;
  priorRequestCacheHit: boolean;
  targetDeltaPx: number;
  state: {
    plan: {
      reason: 'fovea-width' | 'fovea-depth' | 'fovea-consistency';
      roi: ActiveRoiBox;
      clusterId: string;
      center: { x: number; y: number };
      densityWarp: number;
      depth: number;
      consistency: number;
      score: number;
      notes: string[];
    };
  };
  report?: FoveaFocusReport | null;
}

export type FoveaDynamicDepthRunRow = ActiveRoiRunRow & { prior: FoveaDynamicPrior };

export function validateFoveaDynamicDepthRows(rows: readonly FoveaDynamicDepthRunRow[], arms?: readonly string[]): boolean;
export function foveaDynamicDepthEvidenceDigest(rows: readonly FoveaDynamicDepthRunRow[], arms?: readonly string[]): string;
export function assessFoveaDynamicDepthEvidence(input: {
  summaries: Record<string, ActiveRoiArmSummary>;
  comparisons: readonly { quality?: { verdict?: string } }[];
  rows: readonly FoveaDynamicDepthRunRow[];
}): {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  benefit: 'mechanism-only' | 'unproven';
  reasonCodes: string[];
  depthObserved: boolean;
  bounded: boolean;
  failureFree: boolean;
  qualityNonDecreasing: boolean;
  priorBound: boolean;
  maxDepth: number;
  refinements: number;
  reasons: Record<string, number>;
};
