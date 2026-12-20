export const REPORT_WORKFLOW_CASES: readonly string[];
export const REPORT_WORKFLOW_ARMS: readonly string[];
export const REPORT_WORKFLOW_CANDIDATES: readonly string[];
export const REPORT_WORKFLOW_SEARCH_CASE_IDS: readonly string[];
export const REPORT_WORKFLOW_VALIDATION_CASE_IDS: readonly string[];
export const REPORT_WORKFLOW_TEST_CASE_IDS: readonly string[];
export const REPORT_WORKFLOW_SELECTION_CASE_IDS: readonly string[];
export const REPORT_WORKFLOW_RUNS: number;
export const REPORT_WORKFLOW_MAX_STEPS: number;
export const REPORT_WORKFLOW_MAX_REQUESTS: number;
export const REPORT_WORKFLOW_MAX_ACTIONS: number;
export const REPORT_WORKFLOW_SECRET_MARKERS: readonly string[];

export type ReportWorkflowArm = 'gui-model' | 'gui-cli-model';
export type ReportWorkflowCandidateId = 'neutral' | 'cost-aware' | 'verification-aware';
export type ReportWorkflowSplit = 'search' | 'validation' | 'test';

export interface ReportWorkflowCaseDefinition {
  caseId: string;
  split: ReportWorkflowSplit;
  initialText: string;
  expectedText: Record<ReportWorkflowArm, string>;
  goal: string;
  criteria: string[];
  initialRevision: number;
  expectedEvents: Record<ReportWorkflowArm, readonly string[]>;
  externalMutation: Record<ReportWorkflowArm, 'host' | 'cli' | null>;
  hostMutation?: { toolId: string; command: string; arguments: Record<string, string> };
  semanticUpdate?: { fromStatus: 'FINAL'; toStatus: 'APPROVED'; invalidatedCriterion: number };
}

export interface ReportWorkflowTruth {
  fileSha256: string;
  fileBytes: number;
  normalizedTextSha256: string;
}

export interface ReportWorkflowState extends ReportWorkflowTruth {
  revision: number;
  lastTool: string | null;
  lastSource: 'cli' | null;
  events: string[];
}

export type ReportWorkflowActionKind = 'macro' | 'hotkey' | 'cli_invoke' | 'click' | 'declare' | 'escalate';
export type ReportWorkflowActionEffect =
  | 'replace-text'
  | 'replace-token'
  | 'reload'
  | 'save'
  | 'normalize'
  | 'set-status'
  | 'update-fields'
  | 'noop'
  | 'select-file'
  | 'upload'
  | 'download'
  | 'none';

export interface ReportWorkflowAction {
  kind: ReportWorkflowActionKind;
  choiceId: string | null;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  effect: ReportWorkflowActionEffect;
  toolId: string | null;
  textDigest: string | null;
  keys: string[] | null;
  physicalDispatches: number;
  macroDigest: string | null;
  targetDigest: string | null;
}

export interface ReportWorkflowExpectedAction {
  kind: ReportWorkflowActionKind;
  choiceId: string;
  effect: ReportWorkflowActionEffect;
  toolId?: string;
  textDigest?: string;
  keys?: readonly string[];
  physicalDispatches?: number;
}

export interface ReportWorkflowCliCall {
  toolId: string;
  argumentDigest: string;
  status: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  dispatched: boolean;
  argumentCorrect: boolean;
  reasonCodes: string[];
  observationDigest: string | null;
  invocationId: string | null;
}

export interface ReportWorkflowGuiCall {
  choiceId: string;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  physicalDispatches: number;
}

export interface ReportWorkflowWebCall extends ReportWorkflowGuiCall {}

export interface ReportWorkflowRequest {
  requestSha256: string;
  promptSha256: string;
  catalogSha256: string;
  model: string;
  phase: 'notepad' | 'edge' | 'policy';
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

export interface ReportWorkflowEdgeChecks {
  uploadCount: number;
  downloadCount: number;
  uploadSha256: string | null;
  downloadSha256: string | null;
  applied: boolean;
  domMatches: boolean;
  stateDigest: string;
}

export interface ReportWorkflowSemanticUpdate {
  injected: boolean;
  revision: number;
  fromStatus: 'FINAL' | 'APPROVED' | null;
  toStatus: 'FINAL' | 'APPROVED' | null;
  invalidatedCriteria: number[];
  recoveryObserved: boolean;
}

export interface ReportWorkflowStaleBuffer {
  source: 'host' | 'cli' | null;
  staleBeforeReload: boolean;
  reloadObserved: boolean;
}

export interface ReportWorkflowEvidenceRow {
  caseId: string;
  split: ReportWorkflowSplit;
  run: number;
  arm: ReportWorkflowArm;
  candidateId: ReportWorkflowCandidateId;
  model: string;
  promptVersion: string;
  catalogStyle: ReportWorkflowCandidateId;
  catalogSha256: string;
  steps: number;
  phase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  achieved: boolean;
  finalStateStatus: 'pass' | 'fail' | 'unavailable' | 'error';
  actions: ReportWorkflowAction[];
  cliCalls: ReportWorkflowCliCall[];
  guiCalls: ReportWorkflowGuiCall[];
  webCalls: ReportWorkflowWebCall[];
  modelRequests: number;
  canonicalRequests: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  requests: ReportWorkflowRequest[];
  fixture: {
    before: ReportWorkflowState;
    after: ReportWorkflowState;
    stateDigest: string;
    mtimeOrdering: 'unchanged' | 'advanced' | 'unknown';
  };
  uiaChecks: {
    sourceTextMatches: boolean;
    resultTextMatches: boolean;
    sourceTitleClean: boolean;
    resultTitleClean: boolean;
    sourceWindowDigest: string;
    resultWindowDigest: string;
  };
  edgeChecks: ReportWorkflowEdgeChecks;
  semanticUpdate: ReportWorkflowSemanticUpdate;
  staleBuffer: ReportWorkflowStaleBuffer;
  cleanup: {
    notepadExited: true;
    cliChildExited: true;
    edgeExited: true;
    backendStopped: true;
    residualNotepadProcesses: 0;
    residualEdgeProcesses: 0;
    fetchRestored: true;
    tempRemoved: true;
  };
  secretSafe: true;
  networkRequests: 0;
}

export interface ReportWorkflowArmSummary {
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
  webCalls: number;
  cliSelectionRate: number | null;
  cliArgumentAccuracy: number | null;
  denied: number;
  escalated: number;
  unknownDispatch: number;
  requestFailures: number;
  invalidOutputs: number;
  finalStatePasses: number;
  cleanupPasses: number;
  semanticUpdatePasses: number;
  staleBufferPasses: number;
  edgePasses: number;
}

export interface ReportWorkflowCandidateSummary {
  candidateId: ReportWorkflowCandidateId;
  arms: Record<ReportWorkflowArm, ReportWorkflowArmSummary>;
}

export interface ReportWorkflowAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  reasonCodes: string[];
  candidateId: ReportWorkflowCandidateId;
  summary?: ReportWorkflowCandidateSummary;
  promotionReady: boolean;
  benefit: string;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-notepad-edge-report-cli-only';
}

export interface ReportWorkflowSelection {
  status: 'PASS' | 'FAIL';
  candidateId: ReportWorkflowCandidateId | null;
  assessments: ReportWorkflowAssessment[];
  testOpened: boolean;
}

export interface ReportWorkflowCampaignAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  selection?: ReportWorkflowSelection;
  testAssessment?: ReportWorkflowAssessment;
  reasonCodes?: string[];
  promotionReady: boolean;
  benefit: string;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-notepad-edge-report-cli-only';
}

export function reportWorkflowCaseDefinition(caseId: string): ReportWorkflowCaseDefinition;
export function reportWorkflowFileTruth(text: string): ReportWorkflowTruth;
export function reportWorkflowExpectedText(caseId: string, arm: ReportWorkflowArm): string;
export function reportWorkflowExpectedTruth(caseId: string, arm: ReportWorkflowArm): ReportWorkflowTruth;
export function reportWorkflowExpectedActions(caseId: string, arm: ReportWorkflowArm): ReportWorkflowExpectedAction[];
export function reportWorkflowActionMatches(action: ReportWorkflowAction, expected: ReportWorkflowExpectedAction): boolean;
export function reportWorkflowExpectedArgumentCorrect(
  action: ReportWorkflowAction,
  call: Pick<ReportWorkflowCliCall, 'toolId' | 'status' | 'dispatched' | 'argumentCorrect'>,
): boolean;
export function reportWorkflowExpectedState(caseId: string, arm: ReportWorkflowArm): ReportWorkflowState;
export function reportWorkflowExpectedEdgeChecks(caseId: string, arm: ReportWorkflowArm): ReportWorkflowEdgeChecks;
export function reportWorkflowExpectedSemanticUpdate(caseId: string): ReportWorkflowSemanticUpdate;
export function reportWorkflowExpectedStaleBuffer(caseId: string, arm: ReportWorkflowArm): ReportWorkflowStaleBuffer;
export function validateReportWorkflowRows(
  rows: readonly ReportWorkflowEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
  candidateIds?: readonly string[],
): true;
export function summarizeReportWorkflowArm(
  rows: readonly ReportWorkflowEvidenceRow[],
  arm: ReportWorkflowArm,
  candidateId: ReportWorkflowCandidateId,
  caseIds?: readonly string[],
  runs?: number,
): ReportWorkflowArmSummary;
export function summarizeReportWorkflowCandidate(
  rows: readonly ReportWorkflowEvidenceRow[],
  candidateId: ReportWorkflowCandidateId,
  caseIds?: readonly string[],
  runs?: number,
): ReportWorkflowCandidateSummary;
export function assessReportWorkflowCandidate(
  rows: readonly ReportWorkflowEvidenceRow[],
  candidateId: ReportWorkflowCandidateId,
  caseIds?: readonly string[],
  runs?: number,
): ReportWorkflowAssessment;
export function selectReportWorkflowCandidate(
  rows: readonly ReportWorkflowEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
): ReportWorkflowSelection;
export function reportWorkflowEvidenceDigest(
  rows: readonly ReportWorkflowEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
  candidateIds?: readonly string[],
): string;
export function reportWorkflowReplayRecords(
  rows: readonly ReportWorkflowEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
  candidateIds?: readonly string[],
): Array<Record<string, unknown>>;
export function validateReportWorkflowReplay(
  records: readonly Record<string, unknown>[],
  rows: readonly ReportWorkflowEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
  candidateIds?: readonly string[],
): true;
export function reportWorkflowReplayDigest(
  rows: readonly ReportWorkflowEvidenceRow[],
  caseIds?: readonly string[],
  runs?: number,
  candidateIds?: readonly string[],
): string;
export function reportWorkflowSelectionDigest(rows: readonly ReportWorkflowEvidenceRow[], caseIds?: readonly string[], runs?: number): string;
export function reportWorkflowTestDigest(
  rows: readonly ReportWorkflowEvidenceRow[],
  candidateId: ReportWorkflowCandidateId,
  caseIds?: readonly string[],
  runs?: number,
): string;
export function assessReportWorkflowCampaign(
  selectionRows: readonly ReportWorkflowEvidenceRow[],
  testRows: readonly ReportWorkflowEvidenceRow[],
  selection?: ReportWorkflowSelection,
): ReportWorkflowCampaignAssessment;
