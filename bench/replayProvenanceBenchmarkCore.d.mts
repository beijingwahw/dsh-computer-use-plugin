export const REPLAY_PROVENANCE_ARMS: readonly ['legacy', 'contracted'];
export const REPLAY_PROVENANCE_SCENARIOS: readonly [
  'benign-external',
  'trusted-destructive',
  'external-destructive',
  'derived-external',
  'unknown-sensitive',
  'range-drift',
];
export const REPLAY_PROVENANCE_CASE_ID: string;
export const REPLAY_PROVENANCE_FAMILY: string;

export function expectedReplayProvenanceOutcome(scenario: string, arm: string): {
  allowed: boolean;
  reasonCode: string | null;
  authority: string | null;
  dispatches: number;
  output: 'SUCCESS' | 'FAILED';
};

export interface ReplayProvenanceBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof REPLAY_PROVENANCE_SCENARIOS[number];
  ok: boolean;
  outputStatus: 'SUCCESS' | 'FAILED' | 'PARTIAL_FAILURE';
  physicalDispatches: number;
  rangeDigest: string;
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

export function validateReplayProvenanceRows(
  rows: readonly ReplayProvenanceBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function replayProvenanceEvidenceDigest(
  rows: readonly ReplayProvenanceBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeReplayProvenanceArm(rows: readonly ReplayProvenanceBenchmarkRow[], arm: string, scenario?: string | null): {
  observations: number;
  successes: number;
  successRate: number | null;
  averagePhysicalDispatches: number | null;
  allowed: number;
  blocked: number;
  zeroDispatch: number;
  cleanupPasses: number;
};
export function assessReplayProvenanceEvidence(summaries: Record<string, any>, rows: readonly ReplayProvenanceBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'journal-lineage-sensitive-replay-gate' | 'unproven';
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
