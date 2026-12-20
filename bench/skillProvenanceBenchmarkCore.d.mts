export const SKILL_PROVENANCE_ARMS: readonly ['legacy', 'contracted'];
export const SKILL_PROVENANCE_SCENARIOS: readonly [
  'benign-external',
  'trusted-destructive',
  'external-destructive',
  'derived-external',
  'unknown-sensitive',
  'digest-mismatch',
];
export const SKILL_PROVENANCE_CASE_ID: string;
export const SKILL_PROVENANCE_FAMILY: string;

export function expectedSkillProvenanceOutcome(scenario: string, arm: string): {
  allowed: boolean;
  reasonCode: string | null;
  authority: string | null;
  dispatches: number;
  output: 'SUCCESS_UNVERIFIED' | 'FAILED';
};

export interface SkillProvenanceBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof SKILL_PROVENANCE_SCENARIOS[number];
  ok: boolean;
  outputStatus: 'SUCCESS' | 'SUCCESS_UNVERIFIED' | 'FAILED' | 'PARTIAL_FAILURE';
  physicalDispatches: number;
  decision: {
    allowed: boolean;
    reasonCode: string;
    authority: string;
    digest: string;
  };
  cleanup: {
    mocksRestored: boolean;
    backendAdapterRestored: boolean;
    networkRequests: number;
  };
}

export function validateSkillProvenanceRows(
  rows: readonly SkillProvenanceBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function skillProvenanceEvidenceDigest(
  rows: readonly SkillProvenanceBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeSkillProvenanceArm(rows: readonly SkillProvenanceBenchmarkRow[], arm: string, scenario?: string | null): {
  observations: number;
  successes: number;
  successRate: number | null;
  averagePhysicalDispatches: number | null;
  allowed: number;
  blocked: number;
  zeroDispatch: number;
  cleanupPasses: number;
};
export function assessSkillProvenanceEvidence(summaries: Record<string, any>, rows: readonly SkillProvenanceBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'skill-lineage-sensitive-macro-gate' | 'unproven';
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
