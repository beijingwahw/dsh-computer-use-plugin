export const CLI_HYBRID_WINDOWS_ARMS: readonly string[];
export const CLI_HYBRID_WINDOWS_CASE_IDS: readonly string[];
export const CLI_HYBRID_WINDOWS_SEARCH_CASE_IDS: readonly string[];
export const CLI_HYBRID_WINDOWS_VALIDATION_CASE_IDS: readonly string[];
export const CLI_HYBRID_WINDOWS_TEST_CASE_IDS: readonly string[];
export const CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS: readonly string[];
export const CLI_HYBRID_WINDOWS_CANDIDATES: readonly string[];
export const CLI_HYBRID_WINDOWS_RUNS: number;
export const CLI_HYBRID_WINDOWS_MAX_STEPS: number;
export const CLI_HYBRID_WINDOWS_MAX_REQUESTS: number;
export const CLI_HYBRID_WINDOWS_MAX_ACTIONS: number;

export interface CliHybridWindowsFixtureState {
  count: number;
  revision: number;
  lastSource: 'gui' | 'cli' | null;
  events: string[];
}

export interface CliHybridWindowsAction {
  kind: 'click' | 'cli_invoke' | 'declare' | 'escalate';
  choiceId: string | null;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  effect: 'increment' | 'zero' | 'none';
  amount: number | null;
  toolId: string | null;
  physicalDispatches: number;
}

export interface CliHybridWindowsCliCall {
  toolId: string;
  amount: number | null;
  status: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  dispatched: boolean;
  argumentCorrect: boolean;
  reasonCodes: string[];
  observationDigest: string | null;
  invocationId: string | null;
}

export interface CliHybridWindowsGuiCall {
  choiceId: string;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  physicalDispatches: number;
}

export interface CliHybridWindowsRequest {
  requestSha256: string;
  promptSha256: string;
  catalogSha256: string;
  model: string;
  temperature: number;
  maxTokens: number;
  cacheHit: boolean;
  replySha256: string;
  replyBytes: number;
  choiceId: string | null;
  argumentDigest: string | null;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  ok: boolean;
  imageByteDrift: boolean;
  imageIdentityDrift: boolean;
}

export interface CliHybridWindowsEvidenceRow {
  caseId: string;
  split: 'search' | 'validation' | 'test';
  run: number;
  arm: 'gui-model' | 'gui-cli-model';
  candidateId: string;
  model: string;
  promptVersion: string;
  catalogStyle: string;
  catalogSha256: string;
  steps: number;
  phase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  achieved: boolean;
  finalStateStatus: 'pass' | 'fail' | 'unavailable' | 'error';
  actions: CliHybridWindowsAction[];
  cliCalls: CliHybridWindowsCliCall[];
  guiCalls: CliHybridWindowsGuiCall[];
  modelRequests: number;
  canonicalRequests: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  requests: CliHybridWindowsRequest[];
  fixture: {
    before: CliHybridWindowsFixtureState;
    after: CliHybridWindowsFixtureState;
    stateDigest: string;
  };
  visibleLabel: string | null;
  uiaChecks: { labelMatches: boolean; geometryMatches: boolean };
  cleanup: {
    fixtureExited: true;
    cliChildExited: true;
    backendStopped: true;
    residualFixtureWindows: 0;
    fetchRestored: true;
    tempRemoved: true;
  };
  secretSafe: true;
  networkRequests: 0;
}

export interface CliHybridWindowsArmSummary {
  rows: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averageRequests: number | null;
  averageTokens: number | null;
  averageLatencyMs: number | null;
  totalTokens: number;
  totalLatencyMs: number;
  tokensPerSuccess: number | null;
  latencyPerSuccess: number | null;
  physicalDispatches: number;
  cliCalls: number;
  guiCalls: number;
  cliSelectionRate: number | null;
  cliArgumentAccuracy: number | null;
  denied: number;
  escalated: number;
  unknownDispatch: number;
  requestFailures: number;
  finalStatePasses: number;
  cleanupPasses: number;
}

export interface CliHybridWindowsCandidateSummary {
  candidateId: string;
  arms: Record<'gui-model' | 'gui-cli-model', CliHybridWindowsArmSummary>;
}

export interface CliHybridWindowsAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  reasonCodes: string[];
  candidateId: string;
  summary?: CliHybridWindowsCandidateSummary;
  promotionReady: boolean;
  benefit?: string;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-gui-cli-shared-state-only';
}

export interface CliHybridWindowsSelection {
  status: 'PASS' | 'FAIL';
  candidateId: string | null;
  assessments: CliHybridWindowsAssessment[];
  testOpened: boolean;
}

export function cliHybridWindowsCaseDefinition(caseId: string): { initial: number; target: number; requiresZero: boolean; split: 'search' | 'validation' | 'test' };
export function cliHybridWindowsGoal(caseId: string): string;
export function cliHybridWindowsCriteria(caseId: string): string[];
export function cliHybridWindowsExpectedArgumentCorrect(caseId: string, actions: readonly CliHybridWindowsAction[], cliCalls: readonly Pick<CliHybridWindowsCliCall, 'status' | 'dispatched'>[], cliIndex: number): boolean;
export function validateCliHybridWindowsRows(rows: readonly CliHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): true;
export function summarizeCliHybridWindowsArm(rows: readonly CliHybridWindowsEvidenceRow[], arm: 'gui-model' | 'gui-cli-model', candidateId: string, caseIds?: readonly string[], runs?: number): CliHybridWindowsArmSummary;
export function summarizeCliHybridWindowsCandidate(rows: readonly CliHybridWindowsEvidenceRow[], candidateId: string, caseIds?: readonly string[], runs?: number): CliHybridWindowsCandidateSummary;
export function assessCliHybridWindowsCandidate(rows: readonly CliHybridWindowsEvidenceRow[], candidateId: string, caseIds?: readonly string[], runs?: number): CliHybridWindowsAssessment;
export function selectCliHybridWindowsCandidate(rows: readonly CliHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number): CliHybridWindowsSelection;
export function cliHybridWindowsEvidenceDigest(rows: readonly CliHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): string;
export function cliHybridWindowsReplayRecords(rows: readonly CliHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): Array<Record<string, unknown>>;
export function cliHybridWindowsReplayDigest(rows: readonly CliHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): string;
export function validateCliHybridWindowsReplay(records: readonly Record<string, unknown>[], rows: readonly CliHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): true;
