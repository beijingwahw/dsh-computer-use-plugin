export const REPORT_CLI_HYBRID_CASES: readonly string[];
export const REPORT_CLI_HYBRID_ARMS: readonly string[];
export const REPORT_CLI_HYBRID_SECRET_MARKERS: readonly string[];

export interface ReportCliHybridCaseDefinition {
  caseId: string;
  initialText: string;
  expectedText: string;
  goal: string;
  criteria: string[];
  hostMutation: { toolId: string; command: string; arguments: Record<string, string> } | null;
}

export interface ReportCliHybridTruth {
  fileSha256: string;
  fileBytes: number;
  normalizedTextSha256: string;
}

export type ReportCliHybridActionKind = 'type' | 'hotkey' | 'macro' | 'cli_invoke' | 'declare' | 'escalate';
export type ReportCliHybridActionEffect = 'replace-text' | 'reload' | 'save' | 'normalize' | 'set-status' | 'none';

export interface ReportCliHybridAction {
  kind: ReportCliHybridActionKind;
  choiceId: string | null;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  effect: ReportCliHybridActionEffect;
  toolId: string | null;
  textDigest: string | null;
  keys: string[] | null;
  physicalDispatches: number;
  macroDigest: string | null;
}

export interface ReportCliHybridExpectedAction {
  kind: ReportCliHybridActionKind;
  choiceId: string;
  effect: ReportCliHybridActionEffect;
  toolId?: string;
  textDigest?: string;
  keys?: string[];
  physicalDispatches?: number;
}

export interface ReportCliHybridCliCall {
  toolId: string;
  status: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  dispatched: boolean;
  argumentCorrect: boolean;
  reasonCodes: string[];
  observationDigest: string | null;
  invocationId: string | null;
}

export interface ReportCliHybridGuiCall {
  choiceId: string;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  physicalDispatches: number;
}

export interface ReportCliHybridRequest {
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

export interface ReportCliHybridEvidenceRow {
  caseId: string;
  run: number;
  arm: 'gui-model' | 'gui-cli-model';
  model: string;
  promptVersion: string;
  catalogSha256: string;
  steps: number;
  phase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  achieved: boolean;
  finalStateStatus: 'pass' | 'fail' | 'unavailable' | 'error';
  actions: ReportCliHybridAction[];
  cliCalls: ReportCliHybridCliCall[];
  guiCalls: ReportCliHybridGuiCall[];
  modelRequests: number;
  canonicalRequests: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  requests: ReportCliHybridRequest[];
  fixture: { before: ReportCliHybridTruth; after: ReportCliHybridTruth; stateDigest: string };
  uiaChecks: { textMatches: boolean; titleClean: boolean };
  staleBuffer: { hostMutated: boolean; staleBeforeReload: boolean; reloadObserved: boolean };
  cleanup: {
    notepadExited: true;
    cliChildExited: true;
    backendStopped: true;
    residualNotepadProcesses: 0;
    fetchRestored: true;
    tempRemoved: true;
  };
  secretSafe: true;
  networkRequests: 0;
}

export interface ReportCliHybridArmSummary {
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
  cliCalls: number;
  guiCalls: number;
  cliArgumentAccuracy: number | null;
  finalStatePasses: number;
  cleanupPasses: number;
}

export interface ReportCliHybridAssessment {
  status: 'PASS' | 'FAIL';
  rows: number;
  runs: number;
  summaries: Record<'gui-model' | 'gui-cli-model', ReportCliHybridArmSummary>;
  promotionReady: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-notepad-report-cli-smoke-only';
}

export function reportCliHybridCaseDefinition(caseId: string): ReportCliHybridCaseDefinition;
export function reportCliHybridFileTruth(text: string): ReportCliHybridTruth;
export function reportCliHybridExpectedText(caseId: string, arm: 'gui-model' | 'gui-cli-model'): string;
export function reportCliHybridExpectedTruth(caseId: string, arm: 'gui-model' | 'gui-cli-model'): ReportCliHybridTruth;
export function reportCliHybridExpectedActions(caseId: string, arm: 'gui-model' | 'gui-cli-model'): ReportCliHybridExpectedAction[];
export function reportCliHybridActionMatches(action: ReportCliHybridAction, expected: ReportCliHybridExpectedAction): boolean;
export function reportCliHybridExpectedArgumentCorrect(
  caseId: string,
  actions: readonly ReportCliHybridAction[],
  calls: readonly Pick<ReportCliHybridCliCall, 'toolId' | 'status' | 'dispatched'>[],
  index: number,
): boolean;
export function validateReportCliHybridRows(
  rows: readonly ReportCliHybridEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
): true;
export function reportCliHybridEvidenceDigest(
  rows: readonly ReportCliHybridEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
): string;
export function reportCliHybridReplayRecords(
  rows: readonly ReportCliHybridEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
): Array<Record<string, unknown>>;
export function validateReportCliHybridReplay(
  records: readonly Record<string, unknown>[],
  rows: readonly ReportCliHybridEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
): true;
export function reportCliHybridReplayDigest(
  rows: readonly ReportCliHybridEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
): string;
export function summarizeReportCliHybridArm(
  rows: readonly ReportCliHybridEvidenceRow[],
  arm: 'gui-model' | 'gui-cli-model',
  caseIds?: readonly string[],
  runs?: number,
): ReportCliHybridArmSummary;
export function assessReportCliHybridSmoke(
  rows: readonly ReportCliHybridEvidenceRow[],
  runs?: number,
): ReportCliHybridAssessment;
