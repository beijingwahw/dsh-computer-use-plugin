export const LONG_HORIZON_ARMS: readonly ['baseline', 'stage-aware'];
export const LONG_HORIZON_MAX_STEPS: number;
export const LONG_HORIZON_MAX_REQUESTS: number;
export const LONG_HORIZON_GOAL: string;
export const LONG_HORIZON_CRITERIA: readonly [string, string, string, string, string];
export const LONG_HORIZON_UPDATED_CRITERIA: readonly [string, string, string, string, string];
export const LONG_HORIZON_STAGE_PLAN: {
  version: 1;
  stages: readonly {
    id: string;
    kind: 'prepare' | 'operate' | 'verify' | 'finalize' | 'custom';
    title: string;
    required: boolean;
    dependsOn: readonly string[];
    entryCriteria: readonly number[];
    exitCriteria: readonly number[];
    requiredCheckpointIds: readonly string[];
    evidenceNodeIds: readonly string[];
    requiredEvidenceKinds: readonly string[];
    recoveryActions?: readonly Array<
      | { kind: 'click'; label: string; role?: string; criterionIndex?: number }
      | { kind: 'type'; label: string; text: string; role?: string; criterionIndex?: number }
      | { kind: 'hotkey'; keys: readonly string[]; criterionIndex?: number }
    >;
  }[];
  terminalStageIds: readonly string[];
};

export interface LongHorizonSemanticUpdate {
  id: string;
  source: string;
  receivedAt: number;
  goal: string;
  text: string;
  amendments: Array<{ index: number; from: string; to: string }>;
  invalidate: number[];
}

export interface LongHorizonRequest {
  width: number;
  height: number;
  tokens: number;
  imageSha256: string;
  promptSha256: string;
  requestSha256: string;
  cacheHit: boolean;
}

export interface LongHorizonAction {
  kind: string;
  label: string;
  outcome: string;
}

export interface LongHorizonFixtureTruth {
  stage: 1 | 2 | 3;
  name: string;
  amount: string;
  saved: boolean;
  resultSha256: string;
}

export interface LongHorizonRow {
  caseId: string;
  family: 'win32-long-horizon-dynamic';
  run: number;
  arm: 'baseline' | 'stage-aware';
  ok: boolean;
  stepCount: number;
  requestFailures: number;
  actions: LongHorizonAction[];
  requests: LongHorizonRequest[];
  semanticUpdate: { applied: boolean; observedAtStep: number | null };
  staleStageRecovered: boolean;
  repeatedCompletedStage: boolean;
  finalState: {
    status: 'pass' | 'fail' | 'unavailable' | 'error';
    partialScore?: { passed: number; total: number; score: number } | null;
  };
  fixture: LongHorizonFixtureTruth;
  cleanup: {
    fixtureExited: boolean;
    residualFixtureWindows: number;
    backendStopped: boolean;
    fetchRestored: boolean;
    tempRemoved: boolean;
  };
}

export interface LongHorizonSummary {
  observations: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averageRequests: number | null;
  averageTokens: number | null;
  staleStageRecoveries: number;
  repeatedCompletedStages: number;
  finalStatePasses: number;
  semanticUpdateObservations: number;
  cleanupPasses: number;
  requestFailures: number;
}

export function makeLongHorizonSemanticUpdate(receivedAt: number): LongHorizonSemanticUpdate;
export function expectedLongHorizonResult(): { name: string; amount: string; saved: boolean };
export function longHorizonResultBytes(): Buffer;
export function longHorizonResultSha256(): string;
export function longHorizonResultIsExact(value: LongHorizonFixtureTruth): boolean;
export function validateLongHorizonRows(rows: readonly LongHorizonRow[], arms?: readonly string[]): boolean;
export function longHorizonEvidenceDigest(rows: readonly LongHorizonRow[], arms?: readonly string[]): string;
export function summarizeLongHorizonArm(rows: readonly LongHorizonRow[], arm: string): LongHorizonSummary;
export function assessLongHorizonEvidence(summaries: Record<string, LongHorizonSummary>, rows: readonly LongHorizonRow[]): {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  benefit: 'long-horizon-dynamic-update' | 'unproven';
  reasonCodes: string[];
  baselineSuccess: boolean;
  candidateSuccess: boolean;
  candidateAllPass: boolean;
  candidateUpdateObserved: boolean;
  cleanupAllPass: boolean;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
