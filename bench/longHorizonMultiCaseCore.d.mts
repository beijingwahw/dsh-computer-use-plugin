export const LONG_HORIZON_MULTI_ARMS: readonly ['baseline', 'stage-aware'];
export const LONG_HORIZON_MULTI_COST_ARMS: readonly ['baseline', 'stage-aware', 'stage-aware-local-grounding'];
export const LONG_HORIZON_MULTI_CASE_IDS: readonly [
  'name-amendment-stage2',
  'amount-amendment-stage3',
  'late-name-amendment-stage3',
  'dual-amendment-stage3',
];
export const LONG_HORIZON_MULTI_SEARCH_CASE_IDS: readonly ['name-amendment-stage2', 'amount-amendment-stage3'];
export const LONG_HORIZON_MULTI_VALIDATION_CASE_IDS: readonly ['late-name-amendment-stage3'];
export const LONG_HORIZON_MULTI_TEST_CASE_IDS: readonly ['dual-amendment-stage3'];
export const LONG_HORIZON_MULTI_FAMILY: string;
export const LONG_HORIZON_MULTI_MAX_STEPS: number;
export const LONG_HORIZON_MULTI_MAX_REQUESTS: number;
export const LONG_HORIZON_MULTI_MAX_RUNS: number;

export type LongHorizonMultiCaseId = typeof LONG_HORIZON_MULTI_CASE_IDS[number];
export type LongHorizonMultiSplit = 'search' | 'validation' | 'test';

export interface LongHorizonMultiCaseDefinition {
  id: LongHorizonMultiCaseId;
  split: LongHorizonMultiSplit;
  injectAtStage: 2 | 3;
  goal: string;
  initialCriteria: string[];
  updatedCriteria: string[];
  stagePlan: {
    version: 1;
    stages: Array<{
      id: 'name' | 'amount' | 'save';
      kind: 'operate' | 'finalize';
      title: string;
      required: boolean;
      dependsOn: string[];
      entryCriteria: number[];
      exitCriteria: number[];
      requiredCheckpointIds: string[];
      evidenceNodeIds: string[];
      requiredEvidenceKinds: string[];
      recoveryActions?: Array<
        | { kind: 'click'; label: string; role?: string; criterionIndex?: number }
        | { kind: 'type'; label: string; text: string; role?: string; criterionIndex?: number }
        | { kind: 'hotkey'; keys: string[]; criterionIndex?: number }
      >;
    }>;
    terminalStageIds: string[];
  };
  expected: { name: string; amount: string; saved: true };
  recoveryStageIds: Array<'name' | 'amount'>;
  updateText: string;
}

export interface LongHorizonMultiCaseUpdate {
  id: LongHorizonMultiCaseId;
  source: 'host-user';
  receivedAt: number;
  goal: string;
  text: string;
  amendments: Array<{ index: number; from: string; to: string }>;
  invalidate: number[];
}

export interface LongHorizonMultiCaseRequest {
  width: number;
  height: number;
  tokens: number;
  imageSha256: string;
  promptSha256: string;
  requestSha256: string;
  cacheHit: boolean;
}

export interface LongHorizonMultiCaseAction {
  kind: string;
  label: string;
  outcome: string;
}

export interface LongHorizonMultiCaseFixture {
  stage: 1 | 2 | 3;
  name: string;
  amount: string;
  saved: boolean;
  resultSha256: string;
}

export interface LongHorizonMultiCaseRow {
  caseId: LongHorizonMultiCaseId;
  family: typeof LONG_HORIZON_MULTI_FAMILY;
  run: number;
  arm: 'baseline' | 'stage-aware' | 'stage-aware-local-grounding';
  ok: boolean;
  stepCount: number;
  requestFailures: number;
  actions: LongHorizonMultiCaseAction[];
  requests: LongHorizonMultiCaseRequest[];
  semanticUpdate: { applied: boolean; observedAtStep: number | null };
  localGrounding?: {
    assessedFrames: number;
    sufficientFrames: number;
    skippedFrames: number;
  };
  recoveredStages: Array<'name' | 'amount'>;
  repeatedCompletedStage: boolean;
  finalState: {
    status: 'pass' | 'fail' | 'unavailable' | 'error';
    partialScore?: { passed: number; total: number; score: number } | null;
  };
  fixture: LongHorizonMultiCaseFixture;
  cleanup: {
    fixtureExited: boolean;
    residualFixtureWindows: number;
    backendStopped: boolean;
    fetchRestored: boolean;
    tempRemoved: boolean;
  };
}

export interface LongHorizonMultiCaseSummary {
  observations: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averageRequests: number | null;
  averageTokens: number | null;
  updateObservations: number;
  recoveryObservations: number;
  finalStatePasses: number;
  cleanupPasses: number;
  requestFailures: number;
  localGroundingAssessedFrames: number;
  localGroundingSufficientFrames: number;
  localGroundingSkippedFrames: number;
}

export interface LongHorizonMultiCaseAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  benefit: 'multi-case-long-horizon-dynamic-update' | 'unproven';
  reasonCodes: string[];
  baselineAllPass: boolean;
  candidateAllPass: boolean;
  updateObserved: boolean;
  recoveryObserved: boolean;
  cleanupAllPass: boolean;
  baselineSuccesses: number;
  candidateSuccesses: number;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
}

export interface LongHorizonMultiCaseCostAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  benefit: 'local-grounding-cost-reduction' | 'unproven';
  reasonCodes: string[];
  referenceAllPass: boolean;
  candidateAllPass: boolean;
  updateObserved: boolean;
  recoveryObserved: boolean;
  localGroundingObserved: boolean;
  cleanupAllPass: boolean;
  requestFailures: number;
  requestsReduced: boolean;
  tokensReduced: boolean;
  referenceAverageRequests: number | null;
  candidateAverageRequests: number | null;
  referenceAverageTokens: number | null;
  candidateAverageTokens: number | null;
  requestDelta: number | null;
  tokenDelta: number | null;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
}

export function getLongHorizonMultiCaseDefinition(caseId: string): LongHorizonMultiCaseDefinition;
export function makeLongHorizonMultiCaseUpdate(caseId: string, receivedAt: number): LongHorizonMultiCaseUpdate;
export function expectedLongHorizonMultiCaseResult(caseId: string): { name: string; amount: string; saved: true };
export function longHorizonMultiCaseResultBytes(caseId: string): Buffer;
export function longHorizonMultiCaseResultSha256(caseId: string): string;
export function longHorizonMultiCaseResultIsExact(caseId: string, value: LongHorizonMultiCaseFixture): boolean;
export function validateLongHorizonMultiCaseRows(
  rows: readonly LongHorizonMultiCaseRow[],
  arms?: readonly string[],
  caseIds?: readonly string[],
  runs?: number | null,
): boolean;
export function longHorizonMultiCaseEvidenceDigest(
  rows: readonly LongHorizonMultiCaseRow[],
  arms?: readonly string[],
  caseIds?: readonly string[],
  runs?: number | null,
): string;
export function summarizeLongHorizonMultiCaseArm(
  rows: readonly LongHorizonMultiCaseRow[],
  arm: string,
  caseId?: string | null,
): LongHorizonMultiCaseSummary;
export function assessLongHorizonMultiCaseEvidence(
  summaries: Record<string, LongHorizonMultiCaseSummary>,
  rows: readonly LongHorizonMultiCaseRow[],
  caseIds?: readonly string[],
): LongHorizonMultiCaseAssessment;
export function assessLongHorizonMultiCaseCampaign(
  summaries: Record<string, LongHorizonMultiCaseSummary>,
  rows: readonly LongHorizonMultiCaseRow[],
): {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  selectionStatus: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  search: LongHorizonMultiCaseAssessment;
  validation: LongHorizonMultiCaseAssessment;
  test: LongHorizonMultiCaseAssessment;
  reasonCodes: string[];
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
export function assessLongHorizonMultiCaseCostEvidence(
  summaries: Record<string, LongHorizonMultiCaseSummary>,
  rows: readonly LongHorizonMultiCaseRow[],
  caseIds?: readonly string[],
): LongHorizonMultiCaseCostAssessment;
export function assessLongHorizonMultiCaseCostCampaign(
  summaries: Record<string, LongHorizonMultiCaseSummary>,
  rows: readonly LongHorizonMultiCaseRow[],
): {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  selectionStatus: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  stageAware: ReturnType<typeof assessLongHorizonMultiCaseCampaign>;
  cost: {
    overall: LongHorizonMultiCaseCostAssessment;
    search: LongHorizonMultiCaseCostAssessment;
    validation: LongHorizonMultiCaseCostAssessment;
    test: LongHorizonMultiCaseCostAssessment;
  };
  reasonCodes: string[];
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
