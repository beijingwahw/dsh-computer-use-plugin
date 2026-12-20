import type { ActiveRoiArmSummary, ActiveRoiRunRow } from './activeRoiBenchmarkCore.mjs';

export const FOVEA_DEPTH_MAX_PASSES: 3;
export const FOVEA_DEPTH_REASONS: readonly string[];

export function validateFoveaDepthRows(rows: readonly ActiveRoiRunRow[], arms?: readonly string[]): boolean;
export function foveaDepthEvidenceDigest(rows: readonly ActiveRoiRunRow[], arms?: readonly string[]): string;
export function assessFoveaDepthEvidence(input: {
  summaries: Record<string, ActiveRoiArmSummary>;
  comparisons: readonly { quality?: { verdict?: string } }[];
  rows: readonly ActiveRoiRunRow[];
}): {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  benefit: 'mechanism-only' | 'unproven';
  reasonCodes: string[];
  depthObserved: boolean;
  bounded: boolean;
  failureFree: boolean;
  qualityNonDecreasing: boolean;
  maxDepth: number;
  refinements: number;
  reasons: Record<string, number>;
};
