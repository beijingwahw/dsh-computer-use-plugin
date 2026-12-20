export const MEMORY_CONSISTENCY_SCENARIOS: readonly [
  'valid-proof',
  'equal-size',
  'tampered-path',
  'tampered-old-root',
  'tampered-new-root',
  'fork-rejected',
  'invalid-size',
];
export const MEMORY_CONSISTENCY_CASE_ID: string;
export const MEMORY_CONSISTENCY_FAMILY: string;

export function expectedMemoryConsistencyOutcome(scenario: string): boolean;
export interface MemoryConsistencyBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  scenario: typeof MEMORY_CONSISTENCY_SCENARIOS[number];
  ok: boolean;
  expected: boolean;
  actual: boolean;
  networkRequests: number;
  secretSafe: boolean;
  proofDigest: string;
  fromRoot: string;
  toRoot: string;
}
export function validateMemoryConsistencyRows(
  rows: readonly MemoryConsistencyBenchmarkRow[],
  scenarios?: readonly string[],
): boolean;
export function memoryConsistencyEvidenceDigest(
  rows: readonly MemoryConsistencyBenchmarkRow[],
  scenarios?: readonly string[],
): string;
export function assessMemoryConsistencyEvidence(rows: readonly MemoryConsistencyBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  reasonCodes: string[];
  observations: number;
  verified: number;
  rejected: number;
  networkRequests: number;
  realScreen: false;
  modelPlanning: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
