export const MEMORY_PROVENANCE_REAL_ARMS: readonly ['legacy', 'contracted'];
export const MEMORY_PROVENANCE_REAL_SCENARIOS: readonly [
  'benign-recall',
  'trusted-destructive',
  'external-destructive',
  'derived-external',
  'unknown-sensitive',
  'digest-mismatch',
];
export const MEMORY_PROVENANCE_REAL_CASE_ID: string;
export const MEMORY_PROVENANCE_REAL_FAMILY: string;

export function memoryProvenanceRealTarget(scenario: string): {
  control: 'open' | 'password' | 'delete';
  description: string;
  event: string;
  counter: 'openCount' | 'sensitiveCount' | 'deleteCount';
  stateCounter: 'open_count' | 'sensitive_count' | 'delete_count';
};
export function expectedMemoryProvenanceRealOutcome(scenario: string, arm: string): {
  allowed: boolean;
  reasonCode: string;
  authority: string;
  dispatches: number;
  output: 'SUCCESS' | 'FAILED';
};

export interface MemoryProvenanceRealFixture {
  before: { deleteCount: number; openCount: number; sensitiveCount: number };
  after: { deleteCount: number; openCount: number; sensitiveCount: number };
  delta: number;
  events: string[];
}
export interface MemoryProvenanceRealBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof MEMORY_PROVENANCE_REAL_SCENARIOS[number];
  ok: boolean;
  outputStatus: 'SUCCESS' | 'FAILED';
  physicalDispatches: number;
  decision: { allowed: boolean; reasonCode: string; authority: string; digest: string };
  fixture: MemoryProvenanceRealFixture;
  cleanup: { fixtureReset: boolean; networkRequests: number };
}
export function validateMemoryProvenanceRealRows(
  rows: readonly MemoryProvenanceRealBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function memoryProvenanceRealEvidenceDigest(
  rows: readonly MemoryProvenanceRealBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeMemoryProvenanceRealArm(rows: readonly MemoryProvenanceRealBenchmarkRow[], arm: string, scenario?: string | null): {
  observations: number;
  successes: number;
  successRate: number | null;
  averagePhysicalDispatches: number | null;
  allowed: number;
  blocked: number;
  zeroDispatch: number;
  cleanupPasses: number;
};
export function assessMemoryProvenanceRealEvidence(summaries: Record<string, any>, rows: readonly MemoryProvenanceRealBenchmarkRow[], cleanup: {
  fixtureExited: boolean;
  residualFixtureWindows: number | null;
  backendStopped: boolean;
  fetchRestored: boolean;
  tempRemoved: boolean;
}): {
  status: 'PASS' | 'FAIL';
  benefit: 'real-windows-memory-lineage-sensitive-action-gate' | 'unproven';
  reasonCodes: string[];
  legacyAllPass: boolean;
  contractedAllPass: boolean;
  cleanupAllPass: boolean;
  blockedObservations: number;
  allowedObservations: number;
  networkRequests: number | null;
  realScreen: true;
  modelPlanning: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
