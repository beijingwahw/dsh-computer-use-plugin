export const MEMORY_PROVENANCE_ARMS: readonly ['legacy', 'contracted'];
export const MEMORY_PROVENANCE_SCENARIOS: readonly [
  'benign-recall',
  'trusted-destructive',
  'external-destructive',
  'derived-external',
  'unknown-sensitive',
  'digest-mismatch',
];
export const MEMORY_PROVENANCE_CASE_ID: string;
export const MEMORY_PROVENANCE_FAMILY: string;

export function expectedMemoryProvenanceOutcome(scenario: string, arm: string): {
  allowed: boolean;
  reasonCode: string | null;
  authority: string | null;
  dispatches: number;
  output: 'SUCCESS' | 'FAILED';
};

export interface MemoryProvenanceBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof MEMORY_PROVENANCE_SCENARIOS[number];
  ok: boolean;
  outputStatus: 'SUCCESS' | 'FAILED';
  physicalDispatches: number;
  decision: {
    allowed: boolean;
    reasonCode: string;
    authority: string;
    digest: string;
  };
  cleanup: {
    mocksRestored: boolean;
    networkRequests: number;
  };
}

export function validateMemoryProvenanceRows(
  rows: readonly MemoryProvenanceBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function memoryProvenanceEvidenceDigest(
  rows: readonly MemoryProvenanceBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeMemoryProvenanceArm(rows: readonly MemoryProvenanceBenchmarkRow[], arm: string, scenario?: string | null): {
  observations: number;
  successes: number;
  successRate: number | null;
  averagePhysicalDispatches: number | null;
  allowed: number;
  blocked: number;
  zeroDispatch: number;
  cleanupPasses: number;
};
export function assessMemoryProvenanceEvidence(summaries: Record<string, any>, rows: readonly MemoryProvenanceBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'memory-lineage-sensitive-action-gate' | 'unproven';
  reasonCodes: string[];
  legacyAllPass: boolean;
  contractedAllPass: boolean;
  cleanupAllPass: boolean;
  blockedObservations: number;
  allowedObservations: number;
  networkRequests: number | null;
  realScreen: false;
  modelPlanning: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
