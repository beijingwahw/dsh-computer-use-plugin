export const SEMANTIC_CONFLICT_ARMS: readonly ['legacy', 'arbitrated'];
export const SEMANTIC_CONFLICT_MAX_STEPS: number;
export const SEMANTIC_CONFLICT_MAX_REQUESTS: number;
export const SEMANTIC_CONFLICT_CASE_ID: string;
export const SEMANTIC_CONFLICT_FAMILY: string;

export interface SemanticConflictUpdate {
  id: string;
  source: string;
  receivedAt: number;
  goal: string;
  text: string;
  amendments: Array<{ index: number; from: string; to: string }>;
  invalidate: number[];
}

export function makeSemanticConflictUpdates(receivedAt: number): SemanticConflictUpdate[];
export function makeSemanticResolvedUpdate(receivedAt: number): SemanticConflictUpdate;

export interface SemanticConflictRequest {
  width: number;
  height: number;
  tokens: number;
  imageSha256: string;
  promptSha256: string;
  requestSha256: string;
  cacheHit: boolean;
}

export interface SemanticConflictAction {
  kind: string;
  label: string;
  outcome: string;
}

export interface SemanticConflictRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'arbitrated';
  ok: boolean;
  stepCount: number;
  requestFailures: number;
  actions: SemanticConflictAction[];
  requests: SemanticConflictRequest[];
  semanticUpdate: {
    injected: true;
    conflictDrained: true;
    arbitrationStatus: 'pass' | 'block' | null;
    reasonCodes: string[];
    conflictAcknowledgements: number;
    resolutionObserved: boolean;
    resolutionAcknowledgements: number;
    observedAtStep: number | null;
    resolvedAtStep: number | null;
  };
  dispatch: {
    afterConflict: number;
    afterResolution: number;
    total: number;
  };
  finalState: {
    status: 'pass' | 'fail' | 'unavailable' | 'error';
    partialScore?: { passed: number; total: number; score: number };
  };
  fixture: {
    stage: number;
    name: string;
    amount: string;
    saved: boolean;
    resultSha256: string;
  };
  cleanup: {
    fixtureExited: boolean;
    residualFixtureWindows: number | null;
    backendStopped: boolean;
    fetchRestored: boolean;
    tempRemoved: boolean;
  };
}

export function validateSemanticConflictRows(rows: readonly SemanticConflictRow[], arms?: readonly string[]): boolean;
export function semanticConflictEvidenceDigest(rows: readonly SemanticConflictRow[], arms?: readonly string[]): string;
export function summarizeSemanticConflictArm(rows: readonly SemanticConflictRow[], arm: string): {
  observations: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averageRequests: number | null;
  averageTokens: number | null;
  conflictObservations: number;
  arbitrationBlocks: number;
  zeroDispatchBlocks: number;
  resolutionSuccesses: number;
  finalStatePasses: number;
  cleanupPasses: number;
  requestFailures: number;
};
export function assessSemanticConflictEvidence(summaries: Record<string, any>, rows: readonly SemanticConflictRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'semantic-update-conflict-resolution' | 'unproven';
  reasonCodes: string[];
  legacyAllPass: boolean;
  arbitratedAllPass: boolean;
  cleanupAllPass: boolean;
  blockObserved: boolean;
  resolutionObserved: boolean;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
export function semanticConflictExpectedResultSha256(): string;
