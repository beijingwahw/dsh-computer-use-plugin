export const HARNESS_REPLAY_ARMS: readonly ['baseline', 'stage-aware'];
export const HARNESS_REPLAY_CASE_ID: string;
export const HARNESS_REPLAY_FAMILY: string;
export const HARNESS_REPLAY_SOURCE_DIGEST: string;

export interface HarnessReplayRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'baseline' | 'stage-aware';
  ok: boolean;
  stepCount: number;
  requestCount: number;
  tokens: number;
  finalState: 'pass' | 'fail' | 'unavailable' | 'error';
  patternCodes: string[];
  proposalDigest: string;
  evaluationDigest: string;
  evaluationVerdict: 'pass' | 'warn' | 'fail' | 'inconclusive';
  predictionsPass: boolean;
  networkRequests: number;
  secretSafe: boolean;
}

export function validateHarnessReplayRows(rows: readonly HarnessReplayRow[], arms?: readonly string[]): boolean;
export function harnessReplayEvidenceDigest(rows: readonly HarnessReplayRow[], arms?: readonly string[]): string;
export function assessHarnessReplayEvidence(rows: readonly HarnessReplayRow[]): {
  status: 'PASS' | 'FAIL';
  reasonCodes: string[];
  observations: number;
  baselineFailures: number;
  candidateSuccesses: number;
  networkRequests: number;
  realArtifactReplay: true;
  heldOut: false;
  newTaskSuccessEvidence: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
