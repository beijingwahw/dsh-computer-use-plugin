export const MEMORY_ATTESTATION_LOG_SCENARIOS: readonly [
  'valid-chain',
  'valid-merkle-proof',
  'tampered-entry',
  'wrong-key',
  'rollback-detected',
  'record-revocation',
  'key-rotation',
  'truncated-store',
];
export const MEMORY_ATTESTATION_LOG_CASE_ID: string;
export const MEMORY_ATTESTATION_LOG_FAMILY: string;

export function expectedMemoryAttestationLogOutcome(scenario: string): boolean;
export interface MemoryAttestationLogBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  scenario: typeof MEMORY_ATTESTATION_LOG_SCENARIOS[number];
  ok: boolean;
  expected: boolean;
  actual: boolean;
  networkRequests: number;
  secretSafe: boolean;
  logDigest: string;
  headHash: string;
  merkleRoot: string;
}
export function validateMemoryAttestationLogRows(
  rows: readonly MemoryAttestationLogBenchmarkRow[],
  scenarios?: readonly string[],
): boolean;
export function memoryAttestationLogEvidenceDigest(
  rows: readonly MemoryAttestationLogBenchmarkRow[],
  scenarios?: readonly string[],
): string;
export function assessMemoryAttestationLogEvidence(rows: readonly MemoryAttestationLogBenchmarkRow[]): {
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
