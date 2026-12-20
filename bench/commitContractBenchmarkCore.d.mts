export const COMMIT_CONTRACT_ARMS: readonly ['legacy', 'contracted'];
export const COMMIT_CONTRACT_SCENARIOS: readonly [
  'version-drift',
  'precondition-rejection',
  'independent-readback',
  'postcondition-failure',
  'no-rollback',
];
export const COMMIT_CONTRACT_CASE_ID: string;
export const COMMIT_CONTRACT_FAMILY: string;
export const COMMIT_CONTRACT_MAX_STEPS: number;

export function commitContractExpectedResultSha256(): string;
export function commitContractTargetFromState(state: any, snapshot: { width?: number; height?: number } | null, screenSize: { width: number; height: number }): {
  label: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  center: { x: number; y: number };
} | null;
export function expectedCommitContractOutcome(scenario: string, arm: string): {
  status: string | null;
  reasonCode: string | null;
  dispatches: number;
  saved: boolean;
  output: 'SUCCESS' | 'FAILED' | 'ACTION_REQUIRED';
  finalState: 'pass' | 'fail' | 'unavailable' | 'error';
};

export interface CommitContractBenchmarkAction {
  kind: string;
  label: string;
  outcome: string;
}

export interface CommitContractBenchmarkCommit {
  status: 'verified' | 'failed' | 'unverified' | 'aborted' | 'expired' | 'replayed';
  reasonCode: string;
  physicalDispatches: number | null;
  boundaryCrossed: boolean;
  preconditionRevision: string | null;
  readbackRevisions: Array<{ channel: string; revision: string }>;
}

export interface CommitContractBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof COMMIT_CONTRACT_SCENARIOS[number];
  ok: boolean;
  stepCount: number;
  actions: CommitContractBenchmarkAction[];
  physicalDispatches: number;
  saveDispatches: number;
  commit: CommitContractBenchmarkCommit | null;
  outputStatus: 'SUCCESS' | 'FAILED' | 'ACTION_REQUIRED';
  fixture: {
    revision: number;
    ready: boolean;
    saved: boolean;
    resultSha256: string;
    events: string[];
  };
  finalState: {
    status: 'pass' | 'fail' | 'unavailable' | 'error';
    partialScore?: { passed: number; total: number; score: number };
  };
  cleanup: {
    fixtureExited: boolean;
    residualFixtureWindows: number | null;
    backendStopped: boolean;
    fetchRestored: boolean;
    tempRemoved: boolean;
  };
}

export function validateCommitContractRows(
  rows: readonly CommitContractBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function commitContractEvidenceDigest(
  rows: readonly CommitContractBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeCommitContractArm(rows: readonly CommitContractBenchmarkRow[], arm: string, scenario?: string | null): {
  observations: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averagePhysicalDispatches: number | null;
  verified: number;
  failed: number;
  unverified: number;
  zeroDispatch: number;
  finalStatePasses: number;
  cleanupPasses: number;
};
export function assessCommitContractEvidence(summaries: Record<string, any>, rows: readonly CommitContractBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'transactional-commit-enforcement' | 'unproven';
  reasonCodes: string[];
  legacyAllPass: boolean;
  contractedAllPass: boolean;
  cleanupAllPass: boolean;
  zeroDispatchBlocks: number;
  independentReadbackPasses: number;
  postconditionFailurePasses: number;
  noRollbackPasses: number;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
