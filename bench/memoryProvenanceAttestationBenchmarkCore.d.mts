export const MEMORY_ATTESTATION_SCENARIOS: readonly [
  'valid-envelope',
  'wrong-key',
  'tampered-record',
  'tampered-signature',
  'tampered-merkle-proof',
  'atomic-store-roundtrip',
  'truncated-store',
];
export const MEMORY_ATTESTATION_CASE_ID: string;
export const MEMORY_ATTESTATION_FAMILY: string;

export function expectedMemoryAttestationOutcome(scenario: string): boolean;
export interface MemoryAttestationBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  scenario: typeof MEMORY_ATTESTATION_SCENARIOS[number];
  ok: boolean;
  expected: boolean;
  actual: boolean;
  networkRequests: number;
  secretSafe: boolean;
  envelopeDigest: string;
  merkleRoot: string;
}
export function validateMemoryAttestationRows(
  rows: readonly MemoryAttestationBenchmarkRow[],
  scenarios?: readonly string[],
): boolean;
export function memoryAttestationEvidenceDigest(
  rows: readonly MemoryAttestationBenchmarkRow[],
  scenarios?: readonly string[],
): string;
export function assessMemoryAttestationEvidence(rows: readonly MemoryAttestationBenchmarkRow[]): {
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
